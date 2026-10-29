"""演示数据保活、设备密钥按库绑定、孪生令牌边界与专题台账报表。"""

from __future__ import annotations

import json
from io import BytesIO

import httpx
from fastapi.testclient import TestClient

from app.config import settings
from app.services import demo_heartbeat, reporting


def test_ingest_site_key_limits_station_scope(client: TestClient, site_id: int) -> None:
    """按库密钥只能写自己水库；跨库测站编码必须拒绝，不能落到别的水库。"""
    from sqlalchemy import delete, select

    from app.config import platform_now
    from app.db import SessionLocal
    from app.models import Measurement, Station

    original = settings.ingest_site_keys
    started = platform_now()
    try:
        object.__setattr__(settings, "ingest_site_keys", json.dumps({"QS001": "site-key-qingshan"}))
        payload = {"station_code": "QS-WL-UP", "value": 184.2, "metric": "water_level"}
        wrong = client.post("/api/ingest/measurements", json=payload, headers={"X-API-Key": "site-key-other"})
        assert wrong.status_code == 401
        ok = client.post("/api/ingest/measurements", json=payload, headers={"X-API-Key": "site-key-qingshan"})
        assert ok.status_code == 200, ok.text

        # 用别库的密钥访问本库测站：站不在该密钥范围内，按“测站不存在”拒绝
        other_payload = {"station_code": "DEMO-LF-WL", "value": 120.4, "metric": "water_level"}
        cross = client.post("/api/ingest/measurements", json=other_payload, headers={"X-API-Key": "site-key-qingshan"})
        assert cross.status_code == 404
    finally:
        object.__setattr__(settings, "ingest_site_keys", original)
        # 本用例写入的观测会改变后续“当前水位”，用例结束后清掉，避免污染共享测试库
        with SessionLocal() as db:
            station = db.scalars(select(Station).where(Station.code == "QS-WL-UP")).first()
            if station is not None:
                db.execute(delete(Measurement).where(Measurement.station_id == station.id, Measurement.ts >= started))
                db.commit()


def test_twin_token_cannot_call_business_api(client: TestClient, admin_headers: dict, site_id: int) -> None:
    issued = client.get(f"/api/auth/twin-token?site_id={site_id}", headers=admin_headers)
    assert issued.status_code == 200, issued.text
    headers = {"Authorization": f"Bearer {issued.json()['token']}"}
    allowed = client.get(f"/api/twin/snapshot?site_id={site_id}", headers=headers)
    assert allowed.status_code == 200, allowed.text
    blocked = client.get(f"/api/alarms?site_id={site_id}", headers=headers)
    # 中间件已限制孪生令牌只能访问 /api/twin/*；返回 403，鉴权层兜底返回 401
    assert blocked.status_code in {401, 403}


def test_province_receipt_business_error_is_not_success() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"code": 500, "message": "参数校验失败"})

    transport = httpx.MockTransport(handler)
    code, error = reporting._post("http://province.test/push", "{}", "", "batch-1", 3, transport)
    assert code == 200
    assert "参数校验失败" in error

    def ok_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"code": 0, "message": "ok"})

    code, error = reporting._post("http://province.test/push", "{}", "", "batch-2", 3, httpx.MockTransport(ok_handler))
    assert code == 200
    assert error == ""


def test_topics_report_contains_all_sheets(client: TestClient, admin_headers: dict, site_id: int) -> None:
    from openpyxl import load_workbook

    response = client.get(f"/api/reports/topics.xlsx?site_id={site_id}", headers=admin_headers)
    assert response.status_code == 200, response.text
    workbook = load_workbook(BytesIO(response.content))
    assert {
        "督查问题",
        "病险认定",
        "降等报废",
        "白蚁检查",
        "入侵告警",
        "溃坝下游对象",
    }.issubset(set(workbook.sheetnames))


def test_demo_heartbeat_disabled_outside_demo() -> None:
    original = settings.seed_demo
    try:
        object.__setattr__(settings, "seed_demo", False)
        from app.db import SessionLocal

        with SessionLocal() as db:
            assert demo_heartbeat.tick(db) == 0
    finally:
        object.__setattr__(settings, "seed_demo", original)
