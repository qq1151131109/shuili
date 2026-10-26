from __future__ import annotations

from datetime import timedelta

import pytest

from app.config import platform_now
from app.db import SessionLocal
from app.models import Alarm
from app.services.alarm_engine import escalate_unacked

BASE = platform_now().replace(second=0, microsecond=0) - timedelta(days=1)


@pytest.fixture(scope="module")
def lab_site(client, admin_headers):
    res = client.post(
        "/api/sites",
        json={"code": "LAB001", "name": "算法验证水库", "reservoir_type": "small2"},
        headers=admin_headers,
    )
    assert res.status_code == 201, res.text
    return res.json()


def _station(client, headers, site_id: int, code: str, metric: str, unit: str = "m") -> dict:
    res = client.post(
        "/api/stations",
        json={
            "site_id": site_id,
            "code": code,
            "telemetry_code": code,
            "name": f"{code} 测试站",
            "type": "water_level" if metric == "water_level" else metric,
            "metric": metric,
            "unit": unit,
            "range_min": 0,
            "range_max": 1000,
            "status": "online",
        },
        headers=headers,
    )
    assert res.status_code == 201, res.text
    return res.json()


def _rule(client, headers, site_id: int, station_id: int, **overrides) -> dict:
    payload = {
        "site_id": site_id,
        "station_id": station_id,
        "metric": "water_level",
        "operator": "ge",
        "threshold_a": 10.0,
        "level": 3,
        "name": "测试规则",
        "cooldown_minutes": 0,
    }
    payload.update(overrides)
    res = client.post("/api/alarm-rules", json=payload, headers=headers)
    assert res.status_code == 201, res.text
    return res.json()


def _ingest(client, ingest_headers, station_code: str, points: list[tuple[float, timedelta]]) -> list[dict]:
    items = [
        {
            "station_code": station_code,
            "metric": "water_level",
            "value": value,
            "ts": (BASE + offset).isoformat(),
        }
        for value, offset in points
    ]
    res = client.post("/api/ingest/measurements/batch", json={"items": items}, headers=ingest_headers)
    assert res.status_code == 200, res.text
    return res.json()["alarms"]


def test_bulk_ingest_deduplicates_and_indexes(client, admin_headers, ingest_headers, lab_site):
    station = _station(client, admin_headers, lab_site["id"], "LAB-BULK", "water_level")
    items = [
        {
            "station_code": station["code"],
            "metric": "water_level",
            "value": 10 + index / 1000,
            "ts": (BASE + timedelta(minutes=index)).isoformat(),
        }
        for index in range(600)
    ]
    first = client.post("/api/ingest/measurements/batch", json={"items": items}, headers=ingest_headers)
    assert first.status_code == 200, first.text
    assert first.json()["ingested"] == 600
    assert first.json()["duplicates"] == 0

    second = client.post("/api/ingest/measurements/batch", json={"items": items}, headers=ingest_headers)
    assert second.status_code == 200, second.text
    assert second.json()["ingested"] == 0
    assert second.json()["duplicates"] == 600


def test_rate_rule_triggers_on_rising_water(client, admin_headers, ingest_headers, lab_site):
    station = _station(client, admin_headers, lab_site["id"], "LAB-RATE", "water_level")
    _rule(
        client,
        admin_headers,
        lab_site["id"],
        station["id"],
        name="水位快速上涨",
        rule_type="rate",
        threshold_a=0.3,
        window_minutes=60,
        level=2,
    )
    alarms = _ingest(
        client,
        ingest_headers,
        station["code"],
        [(10.0, timedelta(0)), (10.2, timedelta(minutes=30)), (10.4, timedelta(minutes=60))],
    )
    assert any(item["trigger_kind"] == "rate" and item["level"] == 2 for item in alarms), alarms


def test_trend_rule_triggers_on_slope(client, admin_headers, ingest_headers, lab_site):
    station = _station(client, admin_headers, lab_site["id"], "LAB-TREND", "water_level")
    _rule(
        client,
        admin_headers,
        lab_site["id"],
        station["id"],
        name="水位持续上涨",
        rule_type="trend",
        threshold_a=0.2,
        trend_points=3,
        level=3,
    )
    alarms = _ingest(
        client,
        ingest_headers,
        station["code"],
        [(10.0, timedelta(0)), (10.3, timedelta(minutes=30)), (10.6, timedelta(minutes=60))],
    )
    assert any(item["trigger_kind"] == "trend" for item in alarms), alarms
    assert any(item["trend_slope"] and item["trend_slope"] > 0.2 for item in alarms), alarms


def test_forecast_rule_warns_before_threshold(client, admin_headers, ingest_headers, lab_site):
    station = _station(client, admin_headers, lab_site["id"], "LAB-FC", "water_level")
    _rule(
        client,
        admin_headers,
        lab_site["id"],
        station["id"],
        name="外推接近坝顶",
        rule_type="forecast",
        threshold_a=10.5,
        window_minutes=60,
        lead_minutes=30,
        level=2,
    )
    alarms = _ingest(
        client,
        ingest_headers,
        station["code"],
        [(9.6, timedelta(0)), (10.2, timedelta(minutes=60))],
    )
    forecast = [item for item in alarms if item["trigger_kind"] == "forecast"]
    assert forecast, alarms
    assert forecast[0]["projected_value"] >= 10.5
    assert forecast[0]["projected_at"] is not None

    # 预测兑现后不自动关闭，留给人工处置
    alarm_id = forecast[0]["id"]
    _ingest(client, ingest_headers, station["code"], [(10.6, timedelta(minutes=90))])
    open_alarms = client.get("/api/alarms?status=open&limit=200", headers=admin_headers).json()
    assert any(item["id"] == alarm_id and item["status"] == "open" for item in open_alarms)


def test_compound_rule_requires_threshold_and_rate(client, admin_headers, ingest_headers, lab_site):
    station = _station(client, admin_headers, lab_site["id"], "LAB-COMP", "rainfall", "mm")
    _rule(
        client,
        admin_headers,
        lab_site["id"],
        station["id"],
        metric="rainfall",
        name="强降雨快速累积",
        rule_type="compound",
        threshold_a=30,
        window_minutes=60,
        rate_operator="ge",
        rate_threshold=5,
        level=2,
    )
    items = [
        {"station_code": station["code"], "metric": "rainfall", "value": 0, "ts": BASE.isoformat()},
        {
            "station_code": station["code"],
            "metric": "rainfall",
            "value": 35,
            "ts": (BASE + timedelta(minutes=60)).isoformat(),
        },
    ]
    res = client.post("/api/ingest/measurements/batch", json={"items": items}, headers=ingest_headers)
    assert res.status_code == 200, res.text
    assert any(item["trigger_kind"] == "compound" for item in res.json()["alarms"]), res.json()


def test_higher_level_alarm_suppresses_lower(client, admin_headers, ingest_headers, lab_site):
    station = _station(client, admin_headers, lab_site["id"], "LAB-SUP", "water_level")
    _rule(
        client,
        admin_headers,
        lab_site["id"],
        station["id"],
        name="高级别",
        threshold_a=10.0,
        level=1,
    )
    _rule(
        client,
        admin_headers,
        lab_site["id"],
        station["id"],
        name="低级别",
        threshold_a=10.5,
        level=3,
    )
    alarms = _ingest(client, ingest_headers, station["code"], [(10.6, timedelta(0))])
    assert [item["level"] for item in alarms] == [1], alarms


def test_unacked_alarm_escalates(client, admin_headers, ingest_headers, lab_site, monkeypatch):
    class SentLog:
        status = "sent"

    monkeypatch.setattr(
        "app.services.alarm_engine.notify_channels",
        lambda *args, **kwargs: [SentLog()],
    )
    station = _station(client, admin_headers, lab_site["id"], "LAB-ESC", "water_level")
    _rule(
        client,
        admin_headers,
        lab_site["id"],
        station["id"],
        name="升级叫应测试",
        threshold_a=10.0,
        level=1,
        escalate_minutes=1,
    )
    alarms = _ingest(client, ingest_headers, station["code"], [(11.0, timedelta(0))])
    assert alarms, "应产生预警"
    alarm_id = alarms[0]["id"]

    with SessionLocal() as db:
        alarm = db.get(Alarm, alarm_id)
        alarm.triggered_at = platform_now() - timedelta(minutes=5)
        db.commit()
        escalated = escalate_unacked(db)
        db.commit()
        assert any(item.id == alarm_id for item in escalated)
        db.refresh(alarm)
        assert alarm.escalation_count == 1
        assert alarm.escalated_at is not None


def test_rule_validation_rejects_invalid_compound(client, admin_headers, lab_site):
    station = _station(client, admin_headers, lab_site["id"], "LAB-VALID", "water_level")
    res = client.post(
        "/api/alarm-rules",
        json={
            "site_id": lab_site["id"],
            "station_id": station["id"],
            "metric": "water_level",
            "operator": "ge",
            "threshold_a": 10,
            "level": 3,
            "name": "缺少变化率",
            "rule_type": "compound",
        },
        headers=admin_headers,
    )
    assert res.status_code == 422

    res = client.post(
        "/api/alarm-rules",
        json={
            "site_id": lab_site["id"],
            "station_id": station["id"],
            "metric": "water_level",
            "operator": "ge",
            "threshold_a": 10,
            "level": 3,
            "name": "未知类型",
            "rule_type": "magic",
        },
        headers=admin_headers,
    )
    assert res.status_code == 422


def test_metrics_endpoint_and_request_id(client):
    res = client.get("/api/health")
    assert res.status_code == 200
    assert res.headers.get("X-Request-ID")
    assert res.headers.get("X-Process-Time-Ms")

    metrics = client.get("/api/metrics")
    assert metrics.status_code == 200
    text = metrics.text
    assert "ros_http_requests_total" in text
    assert "ros_ingest_points_total" in text
    assert "ros_open_alarms" in text
    assert "ros_database_up 1" in text
