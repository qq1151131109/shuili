from __future__ import annotations

import io
from datetime import datetime, timedelta

from PIL import Image

from app.services import sl651
from app.config import platform_now
from app.db import SessionLocal
from app.models import Measurement, Station


def test_health(client):
    res = client.get("/api/health")
    assert res.status_code == 200
    assert res.json()["status"] == "ok"


def test_login_failure(client):
    res = client.post("/api/auth/login", json={"username": "admin", "password": "wrong"})
    assert res.status_code == 401


def test_viewer_cannot_write(client, viewer_headers):
    res = client.post(
        "/api/sites",
        json={"code": "X001", "name": "越权水库"},
        headers=viewer_headers,
    )
    assert res.status_code == 403


def test_sl651_ingest_triggers_level1_alarm(client, admin_headers, ingest_headers):
    sample = client.get(
        "/api/ingest/sl651/sample",
        params={"station_code": "3120010001", "water_level": 185.62, "rainfall": 5.2},
        headers=ingest_headers,
    )
    assert sample.status_code == 200
    assert sample.json()["crc_ok"] is True

    res = client.post("/api/ingest/sl651", json={"hex": sample.json()["hex"]}, headers=ingest_headers)
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["station"] == "上游水位站"
    assert body["crc_ok"] is True
    assert any(a["level"] == 1 for a in body["alarms"])

    alarms = client.get("/api/alarms?status=open&limit=50", headers=admin_headers).json()
    assert any(a["level"] == 1 and "已超警戒值" in a["message"] for a in alarms)


def test_alarm_ack_and_close(client, admin_headers, manager_headers, ingest_headers):
    alarms = client.get("/api/alarms?status=open&level=1", headers=admin_headers).json()
    if not alarms:
        sample = client.get(
            "/api/ingest/sl651/sample",
            params={"station_code": "3120010001", "water_level": 185.62, "rainfall": 0},
            headers=ingest_headers,
        ).json()
        client.post("/api/ingest/sl651", json={"hex": sample["hex"]}, headers=ingest_headers)
        alarms = client.get("/api/alarms?status=open&level=1", headers=admin_headers).json()
    assert alarms, "应存在 1 级预警"
    alarm_id = alarms[0]["id"]

    ack = client.post(f"/api/alarms/{alarm_id}/ack", headers=manager_headers)
    assert ack.status_code == 200
    assert ack.json()["status"] == "acked"
    # 确认与关闭、下达/回令统一用姓名留痕，同一张台账里不混登录名
    assert ack.json()["acked_by"] == "水库管理员"

    closed = client.post(
        f"/api/alarms/{alarm_id}/close",
        json={"note": "现场复核正常"},
        headers=manager_headers,
    )
    assert closed.status_code == 200
    assert closed.json()["status"] == "closed"


def test_alarm_status_multi_value_filter(client, admin_headers):
    open_alarms = client.get("/api/alarms?status=open&limit=1000", headers=admin_headers).json()
    acked_alarms = client.get("/api/alarms?status=acked&limit=1000", headers=admin_headers).json()
    unclosed = client.get("/api/alarms?status=open,acked&limit=1000", headers=admin_headers).json()
    assert len(unclosed) == len(open_alarms) + len(acked_alarms)
    assert {alarm["status"] for alarm in unclosed} <= {"open", "acked"}
    single = client.get("/api/alarms?status=open&limit=1000", headers=admin_headers).json()
    assert [alarm["id"] for alarm in single] == [alarm["id"] for alarm in open_alarms]


def test_inspection_task_closes_when_all_points_recorded(client, admin_headers, inspector_headers, site_id):
    tasks = client.get(f"/api/inspection/tasks?site_id={site_id}", headers=admin_headers).json()
    task = next(t for t in tasks if t["status"] in {"pending", "in_progress"})
    routes = client.get(f"/api/inspection/routes?site_id={site_id}", headers=admin_headers).json()
    route = next(r for r in routes if r["id"] == task["route_id"])
    points = client.get(f"/api/inspection/points?site_id={site_id}", headers=admin_headers).json()
    point_names = {p["id"]: p["name"] for p in points}

    start = client.post(f"/api/inspection/tasks/{task['id']}/start", headers=inspector_headers)
    assert start.status_code == 200

    for point_id in route["point_ids"]:
        res = client.post(
            f"/api/inspection/tasks/{task['id']}/records",
            json={"point_id": point_id, "status": "normal", "note": f"{point_names[point_id]}检查正常"},
            headers=inspector_headers,
        )
        assert res.status_code == 201, res.text

    tasks = client.get(f"/api/inspection/tasks?site_id={site_id}", headers=admin_headers).json()
    done = next(t for t in tasks if t["id"] == task["id"])
    assert done["status"] == "done"
    assert done["completed_at"] is not None

    records = client.get(f"/api/inspection/tasks/{task['id']}/records", headers=admin_headers).json()
    assert len(records) == len(route["point_ids"])


def test_inspection_tracks_return_located_records(client, admin_headers, inspector_headers, site_id):
    routes = client.get(f"/api/inspection/routes?site_id={site_id}", headers=admin_headers).json()
    points = client.get(f"/api/inspection/points?site_id={site_id}", headers=admin_headers).json()
    located = next(p for p in points if p["lon"] is not None and p["lat"] is not None)
    task = client.post(
        "/api/inspection/tasks",
        json={
            "site_id": site_id,
            "route_id": routes[0]["id"],
            "type": "daily",
            "assignee": "inspector",
            "notes": "轨迹接口测试",
        },
        headers=admin_headers,
    )
    assert task.status_code == 201
    task_id = task.json()["id"]
    started = client.post(f"/api/inspection/tasks/{task_id}/start", headers=inspector_headers)
    assert started.status_code == 200
    record = client.post(
        f"/api/inspection/tasks/{task_id}/records",
        json={
            "point_id": located["id"],
            "status": "normal",
            "note": "轨迹测试",
            "lon": located["lon"],
            "lat": located["lat"],
            "client_uuid": f"track-test-{task_id}",
        },
        headers=inspector_headers,
    )
    assert record.status_code == 201, record.text

    tracks = client.get(f"/api/inspection/tracks?site_id={site_id}&days=7", headers=admin_headers)
    assert tracks.status_code == 200
    rows = tracks.json()
    row = next(item for item in rows if item["task_id"] == task_id)
    assert row["point_id"] == located["id"]
    assert row["point_name"] == located["name"]
    assert row["lon"] == located["lon"]
    assert row["lat"] == located["lat"]
    assert row["recorded_by"] == "inspector"


def test_hazard_create_and_close(client, admin_headers, inspector_headers, site_id):
    created = client.post(
        "/api/inspection/hazards",
        json={
            "site_id": site_id,
            "title": "下游坝坡渗水",
            "severity": "high",
            "description": "坝脚发现湿润带",
        },
        headers=inspector_headers,
    )
    assert created.status_code == 201
    hazard = created.json()
    assert hazard["status"] == "open"

    patched = client.patch(
        f"/api/inspection/hazards/{hazard['id']}",
        json={"rectification": "开挖导渗沟并回填反滤料"},
        headers=admin_headers,
    )
    assert patched.status_code == 200, patched.text

    closed = client.post(
        f"/api/inspection/hazards/{hazard['id']}/close",
        json={"note": "完成导渗处理"},
        headers=admin_headers,
    )
    assert closed.status_code == 200
    assert closed.json()["status"] == "closed"


def test_duplicate_measurement_is_deduplicated(client, admin_headers, ingest_headers, site_id):
    stations = client.get(f"/api/stations?site_id={site_id}", headers=admin_headers).json()
    station = next(s for s in stations if s["metric"] == "water_level")
    ts = "2026-10-01T10:00:00"
    payload = {
        "station_code": station["telemetry_code"],
        "ts": ts,
        "value": 184.11,
        "metric": "water_level",
    }
    first = client.post("/api/ingest/measurements", json=payload, headers=ingest_headers)
    assert first.status_code == 200
    assert first.json()["ingested"] == 1
    assert first.json()["duplicate"] is False

    second = client.post("/api/ingest/measurements", json=payload, headers=ingest_headers)
    assert second.status_code == 200
    assert second.json()["ingested"] == 0
    assert second.json()["duplicate"] is True

    rows = client.get(
        f"/api/measurements?station_id={station['id']}&metric=water_level&start={ts}&end={ts}",
        headers=admin_headers,
    ).json()
    assert len(rows) == 1


def test_twin_snapshot(client, admin_headers, site_id):
    res = client.get(f"/api/twin/snapshot?site_id={site_id}&points=5", headers=admin_headers)
    assert res.status_code == 200
    data = res.json()
    assert data["site"]["name"] == "青山水库"
    assert data["generated_at"]
    water = next(s for s in data["stations"] if s["metric"] == "water_level")
    assert water["value"] is not None
    assert water["source"] == "平台实时"
    assert 1 <= len(water["series"]) <= 5
    assert water["decimals"] == 2
    assert water["status"] in {"online", "offline"}
    assert water["last_seen_at"]
    assert isinstance(water["data_age_minutes"], int)
    assert water["expected_interval_minutes"] >= 1
    assert water["latest_sample_quality"] in {"ok", "suspect", "bad"}
    assert water["quality_note"] is None


def test_twin_snapshot_explains_quality_fallback(client, admin_headers, site_id):
    db = SessionLocal()
    try:
        station = db.query(Station).filter(Station.site_id == site_id, Station.metric == "water_level").first()
        rejected = Measurement(
            site_id=site_id,
            station_id=station.id,
            metric="water_level",
            ts=platform_now() + timedelta(minutes=5),
            value=999,
            quality="bad",
            source="test",
        )
        db.add(rejected)
        db.commit()
        db.refresh(rejected)
        try:
            data = client.get(
                f"/api/twin/snapshot?site_id={site_id}&points=5", headers=admin_headers
            ).json()
            water = next(s for s in data["stations"] if s["id"] == station.id)
            assert water["latest_sample_quality"] == "bad"
            assert water["latest_sample_value"] == 999
            assert water["value"] != 999
            assert "剔除" in water["quality_note"]
        finally:
            db.delete(rejected)
            db.commit()
    finally:
        db.close()


def test_backfill_is_idempotent_and_quality_reports_gaps(client, admin_headers, ingest_headers, site_id):
    created = client.post(
        "/api/stations",
        json={
            "site_id": site_id,
            "code": "T-BF-01",
            "telemetry_code": "9990000001",
            "name": "补传测试站",
            "type": "water_level",
            "metric": "water_level",
            "unit": "m",
            "expected_interval_minutes": 10,
        },
        headers=admin_headers,
    )
    assert created.status_code == 201, created.text
    station = created.json()

    # 相对当前时间取两天前（整点对齐），别用固定日期：下面的质量窗口按
    # now 往回数 720 小时，固定日期一过 30 天数据就落窗外，测试变成定时炸弹。
    base = (datetime.now() - timedelta(days=2)).replace(minute=0, second=0, microsecond=0)
    items = [
        {"ts": (base + timedelta(minutes=10 * index)).isoformat(), "value": 184.0 + index * 0.01, "metric": "water_level"}
        for index in range(6)
    ]
    payload = {"station_code": "9990000001", "batch_id": "bf-test-001", "items": items}
    first = client.post("/api/ingest/backfill", json=payload, headers=ingest_headers)
    assert first.status_code == 200, first.text
    assert first.json()["accepted"] == 6
    assert first.json()["idempotent"] is False

    again = client.post("/api/ingest/backfill", json=payload, headers=ingest_headers)
    assert again.status_code == 200
    assert again.json()["idempotent"] is True
    assert again.json()["accepted"] == 6

    quality = client.get(
        f"/api/ingest/quality?station_id={station['id']}&hours=720",
        headers=admin_headers,
    ).json()
    assert quality["count"] == 6
    assert quality["expected"] == 6
    assert quality["missing"] == 0
    assert quality["gaps"] == []

    # 新批次重放同一批时间戳：全部判重
    replay = client.post(
        "/api/ingest/backfill",
        json={**payload, "batch_id": "bf-test-002"},
        headers=ingest_headers,
    )
    assert replay.status_code == 200
    assert replay.json()["accepted"] == 0
    assert replay.json()["duplicates"] == 6

    # 三小时后继续补传：质量检查应报告一个缺口
    later = [
        {"ts": (base + timedelta(hours=3, minutes=10 * index)).isoformat(), "value": 184.1, "metric": "water_level"}
        for index in range(3)
    ]
    client.post(
        "/api/ingest/backfill",
        json={"station_code": "9990000001", "batch_id": "bf-test-003", "items": later},
        headers=ingest_headers,
    )
    quality = client.get(
        f"/api/ingest/quality?station_id={station['id']}&hours=720",
        headers=admin_headers,
    ).json()
    assert quality["count"] == 9
    assert len(quality["gaps"]) == 1
    assert quality["gaps"][0]["minutes"] >= 120

    batches = client.get(f"/api/ingest/batches?site_id={site_id}", headers=admin_headers).json()
    assert any(batch["batch_id"] == "bf-test-001" for batch in batches)


def test_inspection_photo_keeps_exif_timestamp(client, admin_headers, inspector_headers, site_id):
    """上传会重新编码，但拍摄时间必须留住——「照片与填报时间偏离」就靠这条 EXIF。"""
    tasks = client.get(f"/api/inspection/tasks?site_id={site_id}", headers=admin_headers).json()
    task_id = tasks[0]["id"]

    exif = Image.Exif()
    exif[36867] = "2026:10:01 08:30:00"  # DateTimeOriginal
    buffer = io.BytesIO()
    Image.new("RGB", (48, 32), (60, 90, 120)).save(buffer, "JPEG", exif=exif)
    uploaded = client.post(
        f"/api/inspection/tasks/{task_id}/photos",
        files={"file": ("camera.jpg", buffer.getvalue(), "image/jpeg")},
        headers=inspector_headers,
    )
    assert uploaded.status_code == 200, uploaded.text
    stored = client.get(uploaded.json()["url"])
    assert stored.status_code == 200
    taken = Image.open(io.BytesIO(stored.content)).getexif().get(36867)
    assert taken == "2026:10:01 08:30:00", "重新编码后拍摄时间丢失，防作弊标记永远不会触发"


def test_inspection_photo_upload(client, admin_headers, inspector_headers, viewer_headers, site_id):
    tasks = client.get(f"/api/inspection/tasks?site_id={site_id}", headers=admin_headers).json()
    task_id = tasks[0]["id"]

    buffer = io.BytesIO()
    Image.new("RGB", (64, 48), (30, 120, 180)).save(buffer, "PNG")
    png = buffer.getvalue()

    uploaded = client.post(
        f"/api/inspection/tasks/{task_id}/photos",
        files={"file": ("site.png", png, "image/png")},
        headers=inspector_headers,
    )
    assert uploaded.status_code == 200, uploaded.text
    body = uploaded.json()
    assert body["url"].startswith("/uploads/inspections/")
    assert body["width"] == 64 and body["height"] == 48

    served = client.get(body["url"])
    assert served.status_code == 200
    assert served.headers["content-type"].startswith("image/jpeg")

    bad = client.post(
        f"/api/inspection/tasks/{task_id}/photos",
        files={"file": ("not-image.txt", b"not an image", "text/plain")},
        headers=inspector_headers,
    )
    assert bad.status_code == 422

    forbidden = client.post(
        f"/api/inspection/tasks/{task_id}/photos",
        files={"file": ("site.png", png, "image/png")},
        headers=viewer_headers,
    )
    assert forbidden.status_code == 403


def test_multi_metric_station(client, admin_headers, ingest_headers, site_id):
    stations = client.get(f"/api/stations?site_id={site_id}", headers=admin_headers).json()
    station = next(s for s in stations if s["metric"] == "water_level")
    ts = "2026-12-31T10:00:00"
    ingested = client.post(
        "/api/ingest/measurements",
        json={"station_code": station["telemetry_code"], "ts": ts, "value": 12.5, "metric": "rainfall"},
        headers=ingest_headers,
    )
    assert ingested.status_code == 200
    assert ingested.json()["ingested"] == 1

    metrics = client.get(f"/api/stations/{station['id']}/metrics", headers=admin_headers).json()
    by_metric = {item["metric"]: item for item in metrics}
    assert "water_level" in by_metric
    assert "rainfall" in by_metric
    assert by_metric["rainfall"]["unit"] == "mm"
    assert by_metric["rainfall"]["label"] == "雨量"
    assert by_metric["rainfall"]["latest_value"] == 12.5

    series = client.get(
        f"/api/dashboard/timeseries?station_id={station['id']}&metric=rainfall&start=2026-12-31T00:00:00&end=2026-12-31T23:59:59",
        headers=admin_headers,
    ).json()
    assert series["metric"] == "rainfall"
    assert series["unit"] == "mm"
    assert any(point["value"] == 12.5 for point in series["points"])


def test_matrix_overview(client, admin_headers, site_id):
    res = client.get(f"/api/matrix/overview?site_id={site_id}", headers=admin_headers)
    assert res.status_code == 200
    data = res.json()
    assert data["site"]["name"] == "青山水库"
    assert data["summary"]["station_total"] >= 7
    assert set(data["siquan"]) == {"coverage", "elements", "process", "all_weather"}
    assert set(data["siyu"]) == {"forecast", "warning", "rehearsal", "plan"}
    assert set(data["siguan"]) == {"project", "resource", "fund", "team"}
    assert len(data["mechanisms"]) == 7
    assert any(item["status"] != "ok" for item in data["mechanisms"])
    assert data["sizhi"]["responsibilities"][0]["name"] != "未登记"
    assert data["gaps"]


def test_assistant_answers_from_platform_data(client, admin_headers, site_id):
    water = client.post(
        "/api/assistant/ask",
        json={"site_id": site_id, "question": "当前水位是多少"},
        headers=admin_headers,
    )
    assert water.status_code == 200
    body = water.json()
    assert body["mode"] == "local"
    assert "水位" in body["answer"]
    assert "m" in body["answer"]

    alarms = client.post(
        "/api/assistant/ask",
        json={"site_id": site_id, "question": "现在有哪些预警"},
        headers=admin_headers,
    )
    assert alarms.status_code == 200
    assert "预警" in alarms.json()["answer"]

    empty = client.post(
        "/api/assistant/ask",
        json={"site_id": site_id, "question": "   "},
        headers=admin_headers,
    )
    assert empty.status_code == 422


def test_reports_download(client, admin_headers, site_id):
    now = datetime.now()
    stations = client.get(f"/api/stations?site_id={site_id}", headers=admin_headers).json()
    water = next(s for s in stations if s["metric"] == "water_level")
    rain = next(s for s in stations if s["metric"] == "rainfall")

    water_report = client.get(
        f"/api/reports/water-level.xlsx?site_id={site_id}&station_id={water['id']}&year={now.year}&month={now.month}",
        headers=admin_headers,
    )
    assert water_report.status_code == 200
    assert "spreadsheetml" in water_report.headers["content-type"]
    assert len(water_report.content) > 1000

    rain_report = client.get(
        f"/api/reports/rainfall.xlsx?site_id={site_id}&station_id={rain['id']}&year={now.year}&month={now.month}",
        headers=admin_headers,
    )
    assert rain_report.status_code == 200
    assert len(rain_report.content) > 1000

    safety = client.get(f"/api/reports/safety.xlsx?site_id={site_id}", headers=admin_headers)
    assert safety.status_code == 200
    assert len(safety.content) > 1000

    integrity = client.get(
        f"/api/reports/integrity.html?site_id={site_id}&year={now.year}&month={now.month}",
        headers=admin_headers,
    )
    assert integrity.status_code == 200
    assert "青山水库" in integrity.text
    assert "整编报告" in integrity.text

    docx = client.get(
        f"/api/reports/integrity.docx?site_id={site_id}&year={now.year}&month={now.month}",
        headers=admin_headers,
    )
    assert docx.status_code == 200
    assert "wordprocessingml" in docx.headers["content-type"]
    assert len(docx.content) > 5000
    import zipfile

    with zipfile.ZipFile(io.BytesIO(docx.content)) as archive:
        document_xml = archive.read("word/document.xml").decode("utf-8")
    assert "青山水库" in document_xml
    assert "监测资料整编报告" in document_xml
    assert "测点考证表" in document_xml
    assert "签署" in document_xml


def test_audit_log_records_writes(client, admin_headers):
    logs = client.get("/api/audit-logs?limit=200", headers=admin_headers).json()
    assert len(logs) > 0
    assert any(log["method"] in {"POST", "PATCH", "PUT", "DELETE"} for log in logs)


def test_site_isolation(client, admin_headers, site_id):
    existing_site = site_id
    created = client.post(
        "/api/sites",
        json={"code": "T002", "name": "隔离测试水库"},
        headers=admin_headers,
    )
    assert created.status_code == 201
    site2 = created.json()["id"]

    user = client.post(
        "/api/auth/users",
        json={
            "username": "tenant",
            "password": "tenant12345",
            "full_name": "租户用户",
            "role": "manager",
            "site_ids": [site2],
        },
        headers=admin_headers,
    )
    assert user.status_code == 201

    login = client.post("/api/auth/login", json={"username": "tenant", "password": "tenant12345"})
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}

    sites = client.get("/api/sites", headers=headers).json()
    assert [s["id"] for s in sites] == [site2]

    forbidden = client.get(f"/api/sites/{existing_site}", headers=headers)
    assert forbidden.status_code == 403

    allowed = client.get(f"/api/sites/{site2}", headers=headers)
    assert allowed.status_code == 200


def test_overview_uses_rain_station_and_counts_overdue(client, admin_headers, site_id):
    res = client.get(f"/api/dashboard/overview?site_id={site_id}", headers=admin_headers)
    assert res.status_code == 200
    body = res.json()
    assert body["latest_rainfall"] is not None
    assert body["latest_rainfall"]["unit"] == "mm"
    assert "雨量" in body["latest_rainfall"]["station_name"]
    assert body["inspection_open_tasks"] >= body["inspection_overdue_tasks"]
    assert isinstance(body["rainfall_24h"], (int, float))
    assert body["rainfall_24h"] >= 0


def test_rain_capacity_estimate(client, admin_headers, site_id):
    res = client.get(f"/api/forecast/rain-capacity?site_id={site_id}", headers=admin_headers)
    assert res.status_code == 200
    body = res.json()
    assert body["available"] is True
    assert body["status"] in {"under_limit", "over_limit"}
    assert body["capacity_mm"] >= 0
    assert "非专业洪水预报" in body["note"]
    assert body["assumptions"]


def test_alarm_stats_include_call_rate(client, admin_headers, site_id):
    res = client.get(f"/api/alarms/stats?site_id={site_id}", headers=admin_headers)
    assert res.status_code == 200
    body = res.json()
    assert body["total_alarms"] >= body["open_only"]
    assert 0 <= body["call_rate"] <= 1


def test_alarm_can_be_converted_to_inspection_task(client, admin_headers, site_id):
    alarms = client.get(f"/api/alarms?site_id={site_id}&status=open", headers=admin_headers).json()
    assert alarms
    alarm_id = alarms[0]["id"]
    first = client.post(f"/api/alarms/{alarm_id}/inspection-task", headers=admin_headers)
    assert first.status_code == 200, first.text
    body = first.json()
    assert body["created"] is True
    second = client.post(f"/api/alarms/{alarm_id}/inspection-task", headers=admin_headers)
    assert second.status_code == 200
    assert second.json()["task_id"] == body["task_id"]
    assert second.json()["created"] is False


def test_quality_scan_can_create_data_inspection_task(client, admin_headers, ingest_headers, site_id):
    ingested = client.post(
        "/api/ingest/measurements",
        json={"station_code": "3120010001", "value": 250.0, "metric": "water_level"},
        headers=ingest_headers,
    )
    assert ingested.status_code == 200, ingested.text
    first = client.post(f"/api/quality/inspection-task?site_id={site_id}&hours=24", headers=admin_headers)
    assert first.status_code == 200, first.text
    body = first.json()
    assert body["created"] is True
    assert body["counts"]["threshold"] >= 1
    second = client.post(f"/api/quality/inspection-task?site_id={site_id}&hours=24", headers=admin_headers)
    assert second.status_code == 200
    assert second.json()["task_id"] == body["task_id"]
    assert second.json()["created"] is False


def test_twin_app_is_served_with_platform_meta(client):
    meta = client.get("/api/meta").json()
    assert meta["twin_app"] is True
    assert meta["twin_app_url"] == "/twin-app/"
    assert isinstance(meta["cesium_preview"], bool)
    if meta["cesium_preview"]:
        preview = client.get("/cesium-preview/")
        assert preview.status_code == 200
        assert "text/html" in preview.headers["content-type"]
    page = client.get("/twin-app/")
    assert page.status_code == 200
    assert "text/html" in page.headers["content-type"]
    assert 'id="app"' in page.text
    assert "no-cache" in page.headers["cache-control"]
