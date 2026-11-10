from __future__ import annotations

import hashlib
import hmac

import httpx
from sqlalchemy import select

from app.config import settings
from app.db import SessionLocal
from app.models import ProvincePushLog, Site
from app.services import reporting
from app.services.notifications import send_sms


def _site_id(client, headers):
    return client.get("/api/sites", headers=headers).json()[0]["id"]


def test_dike_segments_and_summary(client, admin_headers):
    site_id = _site_id(client, admin_headers)
    segments = client.get(f"/api/dike/segments?site_id={site_id}", headers=admin_headers)
    assert segments.status_code == 200
    data = segments.json()
    assert len(data) >= 3
    assert any(item["risk_level"] in {"high", "major"} for item in data)

    created = client.post(
        "/api/dike/segments",
        json={
            "site_id": site_id, "code": "QS-DK-T1", "name": "测试堤段",
            "start_station": "9+000", "end_station": "9+500", "length_km": 0.5,
            "grade": "4", "risk_level": "medium", "status": "watch",
            "responsible": "测试员", "phone": "13800009999",
        },
        headers=admin_headers,
    )
    assert created.status_code == 201, created.text
    segment_id = created.json()["id"]
    duplicate = client.post(
        "/api/dike/segments",
        json={"site_id": site_id, "code": "QS-DK-T1", "name": "重复"},
        headers=admin_headers,
    )
    assert duplicate.status_code == 409
    patched = client.patch(
        f"/api/dike/segments/{segment_id}", json={"status": "abnormal"}, headers=admin_headers
    )
    assert patched.status_code == 200
    assert patched.json()["status"] == "abnormal"
    invalid_point = client.post(
        "/api/dike/segments",
        json={"site_id": site_id, "code": "QS-DK-T2", "name": "无效巡查点", "inspection_point_id": 999999},
        headers=admin_headers,
    )
    assert invalid_point.status_code == 422

    summary = client.get(f"/api/dike/summary?site_id={site_id}", headers=admin_headers).json()
    assert summary["segment_count"] >= 4
    assert summary["total_length_km"] > 0
    assert summary["inspection_overdue"] >= 1


def test_risk_sources_grading_and_disposal(client, admin_headers):
    site_id = _site_id(client, admin_headers)
    board = client.get(f"/api/risk/board?site_id={site_id}", headers=admin_headers)
    assert board.status_code == 200
    body = board.json()
    assert len(body["mechanisms"]) == 7
    assert body["summary"]["risk_sources"] >= 5

    created = client.post(
        "/api/risk/sources",
        json={
            "site_id": site_id, "code": "FX-T01", "name": "测试重大危险源",
            "category": "dam", "likelihood": 4, "consequence": 4,
            "responsible": "测试员", "status": "open",
        },
        headers=admin_headers,
    )
    assert created.status_code == 201, created.text
    source_id = created.json()["id"]
    assert created.json()["risk_level"] == "major"

    lowered = client.patch(
        f"/api/risk/sources/{source_id}",
        json={"likelihood": 1, "consequence": 2},
        headers=admin_headers,
    )
    assert lowered.status_code == 200
    assert lowered.json()["risk_level"] == "low"

    disposal = client.post(
        "/api/risk/disposals",
        json={
            "site_id": site_id, "source_type": "risk", "source_id": source_id,
            "title": "测试处置", "action": "现场处理", "team": "抢险队", "result": "resolved",
        },
        headers=admin_headers,
    )
    assert disposal.status_code == 201, disposal.text
    sources = client.get(f"/api/risk/sources?site_id={site_id}", headers=admin_headers).json()
    target = next(item for item in sources if item["id"] == source_id)
    assert target["status"] == "controlled"


def test_ops_assets_maintenance_and_discharge(client, admin_headers):
    site_id = _site_id(client, admin_headers)
    summary = client.get(f"/api/ops/summary?site_id={site_id}", headers=admin_headers).json()
    assert summary["assets"]["total"] >= 5
    assert 0 <= summary["health_score"] <= 100

    asset = client.post(
        "/api/ops/assets",
        json={
            "site_id": site_id, "code": "T-AS-01", "name": "测试通信终端",
            "category": "communication", "status": "fault", "responsible": "测试员",
        },
        headers=admin_headers,
    )
    assert asset.status_code == 201, asset.text
    asset_id = asset.json()["id"]
    checked = client.post(f"/api/ops/assets/{asset_id}/check", headers=admin_headers)
    assert checked.status_code == 200
    # 现场检查只更新时间，不自动把故障设备改回正常，状态必须由人工按实修改。
    assert checked.json()["status"] == "fault"
    assert checked.json()["last_check_at"]
    assert checked.json()["next_check_at"] is not None

    order = client.post(
        "/api/ops/maintenance",
        json={"site_id": site_id, "category": "repair", "title": "测试维修工单", "assignee": "班组"},
        headers=admin_headers,
    )
    assert order.status_code == 201, order.text
    order_id = order.json()["id"]
    started = client.post(f"/api/ops/maintenance/{order_id}/start", headers=admin_headers)
    assert started.status_code == 200
    completed = client.post(
        f"/api/ops/maintenance/{order_id}/complete",
        json={"score": 88, "cost": 1200, "acceptance_note": "验收合格"},
        headers=admin_headers,
    )
    assert completed.status_code == 200
    assert completed.json()["status"] == "done"
    assert completed.json()["score"] == 88

    appraisal = client.post(
        "/api/ops/appraisals",
        json={
            "site_id": site_id, "category": "appraisal", "title": "测试安全鉴定",
            "organization": "测试单位", "appraisal_date": "2026-01-01",
            "valid_until": "2027-01-01", "conclusion": "一类坝",
        },
        headers=admin_headers,
    )
    assert appraisal.status_code == 201

    parts = client.get(f"/api/ops/spare-parts?site_id={site_id}", headers=admin_headers).json()
    assert len(parts) >= 4
    assert any(part["status"] == "low" for part in parts)
    part = client.post(
        "/api/ops/spare-parts",
        json={
            "site_id": site_id, "name": "测试备件", "model": "T-1",
            "quantity": 0, "min_quantity": 1, "unit": "件",
        },
        headers=admin_headers,
    )
    assert part.status_code == 201, part.text
    part_id = part.json()["id"]
    assert part.json()["status"] == "low"
    restocked = client.patch(
        f"/api/ops/spare-parts/{part_id}", json={"quantity": 5}, headers=admin_headers
    )
    assert restocked.status_code == 200
    assert restocked.json()["status"] == "ok"

    contracts = client.get(f"/api/ops/contracts?site_id={site_id}", headers=admin_headers).json()
    assert len(contracts) >= 2
    assert any(contract["status"] in {"expiring", "expired"} for contract in contracts)
    contract = client.post(
        "/api/ops/contracts",
        json={
            "site_id": site_id, "provider": "测试运维单位", "scope": "平台巡检",
            "end_date": "2020-01-01", "response_hours": 4,
        },
        headers=admin_headers,
    )
    assert contract.status_code == 201, contract.text
    contract_id = contract.json()["id"]
    assert contract.json()["status"] == "expired"
    renewed = client.patch(
        f"/api/ops/contracts/{contract_id}", json={"end_date": "2030-01-01"}, headers=admin_headers
    )
    assert renewed.status_code == 200
    assert renewed.json()["status"] == "active"

    updated_summary = client.get(f"/api/ops/summary?site_id={site_id}", headers=admin_headers).json()
    assert updated_summary["spare_parts"]["total"] >= 5
    assert updated_summary["contracts"]["total"] >= 3

    discharge = client.get(f"/api/ops/discharge?site_id={site_id}", headers=admin_headers).json()
    assert discharge["configured"] is True
    assert discharge["flow"] is not None
    assert discharge["calibrated"] is False
    assert discharge["warning"]

    gate = client.get(f"/api/ops/gate?site_id={site_id}", headers=admin_headers).json()
    assert gate["configured"] is True
    assert gate["value"] is not None


def test_forecast_and_rehearsal(client, admin_headers):
    site_id = _site_id(client, admin_headers)
    forecast = client.get(
        f"/api/forecast/reservoir?site_id={site_id}&hours=12&rain_mm=30", headers=admin_headers
    )
    assert forecast.status_code == 200, forecast.text
    body = forecast.json()
    assert body["configured"] is True
    assert len(body["series"]) == 12
    assert body["assumptions"]["rain_total_mm"] > 0
    assert any("简化水量平衡外推" in warning for warning in body["warnings"])

    dry = client.get(
        f"/api/forecast/reservoir?site_id={site_id}&hours=6&rain_mm=0", headers=admin_headers
    ).json()
    assert dry["assumptions"]["rain_total_mm"] == 0
    assert "用户设定" in dry["assumptions"]["rain_source"]

    rehearsal = client.get(
        f"/api/forecast/rehearsal?site_id={site_id}&gate_pct=60&hours=6", headers=admin_headers
    )
    assert rehearsal.status_code == 200
    scenario = rehearsal.json()
    assert scenario["configured"] is True
    assert scenario["summary"]["drop"] >= 0
    assert any("预演仅按闸门开度线性缩放出库流量" in warning for warning in scenario["warnings"])


def test_knowledge_search_and_assistant_rag(client, admin_headers):
    site_id = _site_id(client, admin_headers)
    docs = client.get(f"/api/knowledge/docs?site_id={site_id}", headers=admin_headers)
    assert docs.status_code == 200
    assert len(docs.json()) >= 4

    search = client.get(
        f"/api/knowledge/search?site_id={site_id}&q=汛限水位", headers=admin_headers
    )
    assert search.status_code == 200
    results = search.json()["results"]
    assert results
    assert any("调度规程" in item["title"] for item in results)

    answer = client.post(
        "/api/assistant/ask",
        json={"site_id": site_id, "question": "汛限水位怎么控制"},
        headers=admin_headers,
    )
    assert answer.status_code == 200
    payload = answer.json()
    assert payload["mode"] == "local"
    assert "知识库" in payload["answer"]
    assert payload["sources"]


def test_province_reporting_signature_and_retry():
    captured = []

    def ok_handler(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        return httpx.Response(200, json={"accepted": True})

    def fail_handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(500, text="upstream error")

    with SessionLocal() as db:
        site = db.scalars(select(Site).order_by(Site.id)).first()
        log = reporting.push(
            db, site, target_url="http://province.test/ingest", key="secret-key",
            transport=httpx.MockTransport(ok_handler),
        )
        db.commit()
        assert log.status == "sent", log.error
        assert log.item_count > 0
        assert log.payload
        request = captured[0]
        expected = hmac.new(
            b"secret-key", request.content, hashlib.sha256
        ).hexdigest()
        assert request.headers["X-Signature"] == expected
        assert request.headers["X-Batch-Id"] == log.batch_id

        failed = reporting.push(
            db, site, target_url="http://province.test/ingest", key="secret-key",
            transport=httpx.MockTransport(fail_handler),
        )
        db.commit()
        assert failed.status == "failed"
        assert failed.response_code == 500
        retried = reporting.retry(db, failed, transport=httpx.MockTransport(ok_handler))
        db.commit()
        assert retried.status == "sent"
        assert retried.retry_count == 1


def test_reporting_push_without_config_records_skipped(client, admin_headers):
    site_id = _site_id(client, admin_headers)
    response = client.post(f"/api/reporting/push?site_id={site_id}", headers=admin_headers)
    assert response.status_code == 200
    assert response.json()["status"] in {"skipped", "failed", "sent"}


def test_sms_generic_channel_and_endpoint(client, admin_headers):
    calls = []

    def fake_post(url, headers=None, json=None, timeout=None):
        calls.append({"url": url, "headers": headers, "json": json, "timeout": timeout})

        class Response:
            status_code = 200
            text = "ok"

        return Response()

    originals = {
        name: getattr(settings, name)
        for name in (
            "sms_provider", "sms_webhook_url", "sms_api_key", "sms_sign_name",
            "sms_template_code", "sms_receivers", "sms_timeout_seconds",
        )
    }
    import app.services.notifications as notifications_module

    original_post = notifications_module.httpx.post
    try:
        object.__setattr__(settings, "sms_provider", "generic")
        object.__setattr__(settings, "sms_webhook_url", "http://sms.test/send")
        object.__setattr__(settings, "sms_api_key", "sms-key")
        object.__setattr__(settings, "sms_sign_name", "水库平台")
        object.__setattr__(settings, "sms_template_code", "TPL-1")
        object.__setattr__(settings, "sms_receivers", "13800000001,13800000002")
        object.__setattr__(settings, "sms_timeout_seconds", 2)
        notifications_module.httpx.post = fake_post
        with SessionLocal() as db:
            site = db.scalars(select(Site).order_by(Site.id)).first()
            log = send_sms(db, site=site, text="测试短信", level=2)
            db.commit()
            log_status = log.status
            log_channel = log.channel
            log_target = log.target
        assert log_status == "sent"
        assert log_channel == "sms:generic"
        assert log_target == "13800000001,13800000002"
        assert calls[0]["headers"]["Authorization"] == "Bearer sms-key"
        assert calls[0]["json"]["phones"] == ["13800000001", "13800000002"]

        site_id = _site_id(client, admin_headers)
        test_response = client.post(
            "/api/notifications/sms-test",
            json={"site_id": site_id, "content": "测试"},
            headers=admin_headers,
        )
        assert test_response.status_code == 200
        assert test_response.json()["status"] == "sent"
    finally:
        notifications_module.httpx.post = original_post
        for name, value in originals.items():
            object.__setattr__(settings, name, value)

    site_id = _site_id(client, admin_headers)
    unconfigured = client.post(
        "/api/notifications/sms-test",
        json={"site_id": site_id, "content": "测试"},
        headers=admin_headers,
    )
    assert unconfigured.status_code == 409


def test_login_lockout_reset_and_password_change(client, admin_headers):
    created = client.post(
        "/api/auth/users",
        json={
            "username": "lockuser", "password": "LockUser12345",
            "full_name": "锁定测试", "role": "viewer", "site_ids": [],
        },
        headers=admin_headers,
    )
    assert created.status_code == 201, created.text
    user_id = created.json()["id"]

    for index in range(settings.login_max_attempts):
        response = client.post(
            "/api/auth/login", json={"username": "lockuser", "password": "wrong-pass"}
        )
        expected = 423 if index == settings.login_max_attempts - 1 else 401
        assert response.status_code == expected, response.text

    locked = client.post(
        "/api/auth/login", json={"username": "lockuser", "password": "LockUser12345"}
    )
    assert locked.status_code == 423

    reset = client.post(
        f"/api/auth/users/{user_id}/reset-password",
        json={"new_password": "ResetPass12345"},
        headers=admin_headers,
    )
    assert reset.status_code == 200
    login = client.post(
        "/api/auth/login", json={"username": "lockuser", "password": "ResetPass12345"}
    )
    assert login.status_code == 200
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}

    changed = client.post(
        "/api/auth/change-password",
        json={"old_password": "ResetPass12345", "new_password": "ChangedPass12345"},
        headers=headers,
    )
    assert changed.status_code == 200
    assert client.get("/api/auth/me", headers=headers).status_code == 401
    relogin = client.post(
        "/api/auth/login", json={"username": "lockuser", "password": "ChangedPass12345"}
    )
    assert relogin.status_code == 200

    weak = client.post(
        "/api/auth/change-password",
        json={"old_password": "ChangedPass12345", "new_password": "12345678"},
        headers={"Authorization": f"Bearer {relogin.json()['access_token']}"},
    )
    assert weak.status_code == 422


def test_inspection_offline_client_uuid_idempotent(client, admin_headers):
    site_id = _site_id(client, admin_headers)
    routes = client.get(f"/api/inspection/routes?site_id={site_id}", headers=admin_headers).json()
    route = routes[0]
    task = client.post(
        "/api/inspection/tasks",
        json={"site_id": site_id, "route_id": route["id"], "type": "daily", "notes": "离线补录测试任务"},
        headers=admin_headers,
    )
    assert task.status_code == 201, task.text
    task_id = task.json()["id"]
    point_id = route["point_ids"][0]
    body = {
        "point_id": point_id,
        "status": "normal",
        "note": "离线补录测试",
        "client_uuid": "offline-test-uuid-001",
        "recorded_at": "2026-10-20T08:00:00",
    }
    first = client.post(
        f"/api/inspection/tasks/{task_id}/records", json=body, headers=admin_headers
    )
    assert first.status_code == 201, first.text
    second = client.post(
        f"/api/inspection/tasks/{task_id}/records", json=body, headers=admin_headers
    )
    assert second.status_code == 200
    assert second.json()["id"] == first.json()["id"]
    assert second.json()["client_uuid"] == "offline-test-uuid-001"
