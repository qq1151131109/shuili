from __future__ import annotations

from datetime import timedelta
from pathlib import Path

from PIL import Image

from app.config import platform_now, settings

BASE = platform_now().replace(second=0, microsecond=0)


def _site(client, headers, code: str, name: str) -> dict:
    res = client.post("/api/sites", json={"code": code, "name": name}, headers=headers)
    assert res.status_code in (201, 409), res.text
    if res.status_code == 409:
        for site in client.get("/api/sites", headers=headers).json():
            if site["code"] == code:
                return site
    return res.json()


def _station(client, headers, site_id: int, code: str, metric: str = "water_level") -> dict:
    res = client.post(
        "/api/stations",
        json={
            "site_id": site_id,
            "code": code,
            "telemetry_code": code,
            "name": f"{code} 测试站",
            "type": metric,
            "metric": metric,
            "unit": "m" if metric == "water_level" else "mm",
            "range_min": 0,
            "range_max": 1000,
        },
        headers=headers,
    )
    assert res.status_code in (201, 409), res.text
    return res.json() if res.status_code == 201 else next(
        item for item in client.get(
            f"/api/stations?site_id={site_id}", headers=headers
        ).json() if item["code"] == code
    )


def _rule(client, headers, site_id: int, station_id: int, **overrides) -> dict:
    payload = {
        "site_id": site_id,
        "station_id": station_id,
        "metric": "water_level",
        "operator": "ge",
        "threshold_a": 10,
        "level": 3,
        "name": "审查修复规则",
        "cooldown_minutes": 0,
    }
    payload.update(overrides)
    res = client.post("/api/alarm-rules", json=payload, headers=headers)
    assert res.status_code == 201, res.text
    return res.json()


def _ingest(client, headers, station_code: str, value: float, ts, metric="water_level"):
    res = client.post(
        "/api/ingest/measurements",
        json={"station_code": station_code, "metric": metric, "value": value, "ts": ts.isoformat()},
        headers=headers,
    )
    assert res.status_code == 200, res.text
    return res.json()


def test_cross_tenant_site_update_forbidden(client, admin_headers):
    mine = _site(client, admin_headers, "RVF-A", "权限测试水库A")
    other = _site(client, admin_headers, "RVF-B", "权限测试水库B")
    user = client.post(
        "/api/auth/users",
        json={"username": "rvf_manager", "password": "manager12345", "role": "manager", "site_ids": [mine["id"]]},
        headers=admin_headers,
    )
    assert user.status_code in (201, 409), user.text
    token = client.post("/api/auth/login", json={"username": "rvf_manager", "password": "manager12345"}).json()["access_token"]
    denied = client.patch(
        f"/api/sites/{other['id']}",
        json={"name": "越权改名"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert denied.status_code == 403
    allowed = client.patch(
        f"/api/sites/{mine['id']}",
        json={"region": "允许修改"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert allowed.status_code == 200


def test_knowledge_search_cannot_see_other_site(client, admin_headers):
    mine = _site(client, admin_headers, "RVF-K1", "知识库测试水库1")
    other = _site(client, admin_headers, "RVF-K2", "知识库测试水库2")
    doc = client.post(
        "/api/knowledge/docs",
        json={"site_id": other["id"], "title": "其他水库机密制度", "content": "机密内容只属于其他水库"},
        headers=admin_headers,
    )
    assert doc.status_code == 201, doc.text
    client.post(
        "/api/auth/users",
        json={"username": "rvf_kmanager", "password": "manager12345", "role": "manager", "site_ids": [mine["id"]]},
        headers=admin_headers,
    )
    token = client.post("/api/auth/login", json={"username": "rvf_kmanager", "password": "manager12345"}).json()["access_token"]
    results = client.get(
        "/api/knowledge/search?q=机密",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert results.status_code == 200
    assert all(item["title"] != "其他水库机密制度" for item in results.json()["results"])


def test_uploads_require_auth_and_site_scope(client, admin_headers):
    site = _site(client, admin_headers, "RVF-U1", "附件测试水库")
    folder = Path(settings.upload_dir) / "inspections" / str(site["id"])
    folder.mkdir(parents=True, exist_ok=True)
    image_path = folder / "review-fix.jpg"
    Image.new("RGB", (8, 8), (30, 120, 160)).save(image_path, "JPEG")
    url = f"/uploads/inspections/{site['id']}/review-fix.jpg"

    client.cookies.clear()
    anonymous = client.get(url)
    assert anonymous.status_code == 401
    authorized = client.get(url, headers=admin_headers)
    assert authorized.status_code == 200
    # 恢复浏览器登录 Cookie，避免影响后续附件/页面测试
    client.post("/api/auth/login", json={"username": "admin", "password": "admin123"})


def test_report_html_escapes_site_name(client, admin_headers):
    site = _site(client, admin_headers, "RVF-X1", '<img src=x onerror=alert(1)>')
    report = client.get(
        f"/api/reports/integrity.html?site_id={site['id']}&year=2026&month=10",
        headers=admin_headers,
    )
    assert report.status_code == 200
    assert "<img src=x onerror=alert(1)>" not in report.text
    assert "&lt;img src=x onerror=alert(1)&gt;" in report.text


def test_backfill_does_not_close_current_alarm(client, admin_headers, ingest_headers):
    site = _site(client, admin_headers, "RVF-BF", "回填测试水库")
    station = _station(client, admin_headers, site["id"], "RVF-BF-WL")
    _rule(client, admin_headers, site["id"], station["id"], threshold_a=10, name="回填状态规则")
    now = platform_now().replace(second=0, microsecond=0)
    _ingest(client, ingest_headers, station["code"], 11, now)
    open_alarms = client.get("/api/alarms?status=open&limit=200", headers=admin_headers).json()
    current = next(item for item in open_alarms if item["station_id"] == station["id"])

    backfill = client.post(
        "/api/ingest/backfill",
        json={
            "station_code": station["code"],
            "batch_id": "rvf-backfill-old",
            "items": [
                {"ts": (now - timedelta(days=5)).isoformat(), "value": 5},
                {"ts": (now - timedelta(days=5) + timedelta(minutes=10)).isoformat(), "value": 5},
            ],
        },
        headers=ingest_headers,
    )
    assert backfill.status_code == 200, backfill.text
    still = client.get("/api/alarms?status=open&limit=200", headers=admin_headers).json()
    assert any(item["id"] == current["id"] and item["status"] == "open" for item in still)


def test_acked_alarm_recovers_and_can_retrigger(client, admin_headers, ingest_headers):
    site = _site(client, admin_headers, "RVF-ACK", "确认恢复测试水库")
    station = _station(client, admin_headers, site["id"], "RVF-ACK-WL")
    _rule(client, admin_headers, site["id"], station["id"], threshold_a=10, name="确认恢复规则")
    now = platform_now().replace(second=0, microsecond=0)
    first = _ingest(client, ingest_headers, station["code"], 11, now - timedelta(minutes=10))
    assert first["alarms"]
    alarm_id = first["alarms"][0]["id"]
    ack = client.post(f"/api/alarms/{alarm_id}/ack", headers=admin_headers)
    assert ack.status_code == 200

    _ingest(client, ingest_headers, station["code"], 5, now - timedelta(minutes=5))
    closed = client.get("/api/alarms?status=closed&limit=200", headers=admin_headers).json()
    assert any(item["id"] == alarm_id and item["status"] == "closed" for item in closed)

    second = _ingest(client, ingest_headers, station["code"], 11, now - timedelta(minutes=1))
    assert second["alarms"], "恢复后再次越限应重新触发"


def test_timeseries_returns_latest_points(client, admin_headers, ingest_headers):
    site = _site(client, admin_headers, "RVF-TS", "时序截断测试水库")
    station = _station(client, admin_headers, site["id"], "RVF-TS-WL")
    end = platform_now().replace(second=0, microsecond=0)
    items = [
        {
            "station_code": station["code"],
            "metric": "water_level",
            "value": 10 + index / 1000,
            "ts": (end - timedelta(minutes=1200 - index)).isoformat(),
        }
        for index in range(1200)
    ]
    res = client.post("/api/ingest/measurements/batch", json={"items": items}, headers=ingest_headers)
    assert res.status_code == 200, res.text
    series = client.get(
        f"/api/dashboard/timeseries?station_id={station['id']}&limit=1000",
        headers=admin_headers,
    )
    assert series.status_code == 200
    points = series.json()["points"]
    assert len(points) == 1000
    assert abs(points[-1]["value"] - 11.199) < 0.001


def test_abnormal_record_creates_hazard_server_side(client, admin_headers, inspector_headers, site_id):
    routes = client.get(f"/api/inspection/routes?site_id={site_id}", headers=admin_headers).json()
    assert routes
    route = routes[0]
    point_id = route["point_ids"][0]
    task = client.post(
        "/api/inspection/tasks",
        json={"site_id": site_id, "route_id": route["id"], "type": "daily"},
        headers=admin_headers,
    )
    assert task.status_code == 201, task.text
    task_id = task.json()["id"]
    record = client.post(
        f"/api/inspection/tasks/{task_id}/records",
        json={
            "point_id": point_id,
            "status": "abnormal",
            "note": "服务端生成隐患测试",
            "client_uuid": "rvf-hazard-1",
            "create_hazard": True,
        },
        headers=inspector_headers,
    )
    assert record.status_code == 201, record.text
    hazards = client.get(f"/api/inspection/hazards?site_id={site_id}", headers=admin_headers).json()
    assert any(item["task_id"] == task_id and "服务端生成隐患测试" in item["description"] for item in hazards)


def test_patch_rejects_invalid_date_instead_of_500(client, admin_headers, site_id):
    segments = client.get(f"/api/dike/segments?site_id={site_id}", headers=admin_headers).json()
    assert segments
    res = client.patch(
        f"/api/dike/segments/{segments[0]['id']}",
        json={"last_inspection_at": "not-a-date"},
        headers=admin_headers,
    )
    assert res.status_code == 422


def test_service_lease_prevents_duplicate_workers():
    from app.db import SessionLocal
    from app.services.leases import acquire

    with SessionLocal() as db:
        assert acquire(db, "review-test-lease", "worker-a", ttl_seconds=60)
        assert not acquire(db, "review-test-lease", "worker-b", ttl_seconds=60)
        assert acquire(db, "review-test-lease", "worker-a", ttl_seconds=60)


def test_security_headers_include_csp(client):
    res = client.get("/api/health")
    assert "Content-Security-Policy" in res.headers


def test_twin_token_is_scoped(client, admin_headers, site_id):
    other = _site(client, admin_headers, "RVF-TWIN", "孪生令牌测试水库")
    issued = client.get(f"/api/auth/twin-token?site_id={site_id}", headers=admin_headers)
    assert issued.status_code == 200
    twin_headers = {"Authorization": f"Bearer {issued.json()['token']}"}
    snapshot = client.get(f"/api/twin/snapshot?site_id={site_id}", headers=twin_headers)
    assert snapshot.status_code == 200
    denied = client.get("/api/sites", headers=twin_headers)
    assert denied.status_code == 403
    wrong_site = client.get(f"/api/twin/snapshot?site_id={other['id']}", headers=twin_headers)
    assert wrong_site.status_code == 403


def test_forecast_rain_total_is_not_inflated(client, admin_headers, site_id):
    res = client.get(
        f"/api/forecast/reservoir?site_id={site_id}&hours=24&rain_mm=30",
        headers=admin_headers,
    )
    assert res.status_code == 200
    assert abs(res.json()["assumptions"]["rain_total_mm"] - 30) < 0.2
