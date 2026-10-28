from __future__ import annotations

from dataclasses import replace
from datetime import timedelta
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import select

from app.config import platform_now, settings
from app.db import SessionLocal
from app.models import Alarm, AlarmRule, NotificationLog, Site, Station, User
from app.security import create_access_token
from app.services.alarm_engine import evaluate_measurement
from app.services.notifications import send_sms, send_voice


@pytest.fixture
def alarm_scope(client):
    """每例使用独立水库，保留共享临时测试库和其他用例数据。"""
    tag = uuid4().hex[:10]
    with SessionLocal() as db:
        sites = [Site(code=f"AL-{tag}-{i}", name=f"预警回归水库{i}") for i in range(2)]
        db.add_all(sites)
        db.flush()
        stations = [Station(site_id=site.id, code=f"AL-ST-{tag}-{i}", name=f"回归测站{i}", metric="water_level") for i, site in enumerate(sites)]
        db.add_all(stations)
        user = User(username=f"al-{tag}", password_hash="unused", role="manager", site_ids=[sites[0].id])
        empty = User(username=f"al-empty-{tag}", password_hash="unused", role="manager", site_ids=[])
        db.add_all([user, empty])
        db.commit()
        return SimpleNamespace(
            sites=[site.id for site in sites], stations=[station.id for station in stations],
            code=stations[0].code, name=stations[0].name,
            headers={"Authorization": f"Bearer {create_access_token(user)}"},
            empty_headers={"Authorization": f"Bearer {create_access_token(empty)}"},
        )


def add_alarm(scope, index=0, **kwargs):
    with SessionLocal() as db:
        values = dict(site_id=scope.sites[index], station_id=scope.stations[index], metric="water_level", level=1, value=11, message="历史预警", triggered_at=platform_now())
        values.update(kwargs)
        alarm = Alarm(**values)
        db.add(alarm)
        db.commit()
        return alarm.id


def add_log(scope, alarm_id, channel, index=0, **kwargs):
    with SessionLocal() as db:
        values = dict(alarm_id=alarm_id, site_id=scope.sites[index], station_id=scope.stations[index], level=1, channel=channel, target="13800000000", status="failed", error="原发送失败")
        values.update(kwargs)
        log = NotificationLog(**values)
        db.add(log)
        db.commit()
        return log.id


def test_filtered_cursor_over_100_and_history_detail(client, alarm_scope):
    scope = alarm_scope
    base = platform_now().replace(microsecond=0) - timedelta(days=3)
    with SessionLocal() as db:
        matches = [Alarm(site_id=scope.sites[0], station_id=scope.stations[0], metric="water_level", value=11, level=1 if i % 2 else 2, status="open" if i % 2 else "acked", message="检索%_字面值", triggered_at=base + timedelta(minutes=i)) for i in range(125)]
        db.add_all(matches)
        db.flush()
        expected = sorted([alarm.id for alarm in matches], reverse=True)
        # 这些较新的行会占满未经筛选的首页；筛选必须发生在 limit 之前。
        db.add_all([Alarm(site_id=scope.sites[i % 2], station_id=scope.stations[i % 2], metric="water_level", value=0, level=4, status="closed", message="无关记录", triggered_at=base + timedelta(days=1)) for i in range(150)])
        db.commit()
    params = dict(station_id=scope.stations[0], status="open,acked", level="1,2", q="%_", start=base.isoformat(), end=(base + timedelta(minutes=124)).isoformat())
    rows = []
    while True:
        res = client.get("/api/alarms", params=params, headers=scope.headers)
        assert res.status_code == 200, res.text
        page = res.json()
        if not page:
            break
        rows.extend(page)
        params["before_id"] = page[-1]["id"]
    assert [row["id"] for row in rows] == expected
    latest = client.get("/api/alarms", headers=scope.headers).json()
    assert expected[-1] not in {row["id"] for row in latest}
    detail = client.get(f"/api/alarms/{expected[-1]}", headers=scope.headers)
    assert detail.status_code == 200
    assert detail.json() == rows[-1]
    assert client.get("/api/alarms/999999999", headers=scope.headers).status_code == 404
    assert client.get("/api/alarms/stats", headers=scope.headers).status_code == 200
    for search in (scope.code, scope.name):
        result = client.get("/api/alarms", params={"keyword": search, "limit": 1000}, headers=scope.headers)
        assert result.status_code == 200
        assert set(expected) <= {row["id"] for row in result.json()}


def test_alarm_permissions_and_filter_validation(client, alarm_scope):
    scope = alarm_scope
    mine, other = add_alarm(scope), add_alarm(scope, index=1)
    for path in (f"/api/alarms/{other}", f"/api/alarms?site_id={scope.sites[1]}", f"/api/alarms?station_id={scope.stations[1]}", f"/api/alarms/stats?site_id={scope.sites[1]}"):
        assert client.get(path, headers=scope.headers).status_code == 403
    assert {row["id"] for row in client.get("/api/alarms", headers=scope.headers).json()} == {mine}
    assert client.get("/api/alarms", headers=scope.empty_headers).json() == []
    assert client.get("/api/alarms/stats", headers=scope.empty_headers).json()["total_alarms"] == 0
    for params in ({"level": "0"}, {"level": "1,no"}, {"status": "unclosed"}, {"start": "2026-10-28", "end": "2026-10-27"}):
        assert client.get("/api/alarms", params=params, headers=scope.headers).status_code == 422
    assert client.get("/api/alarms?station_id=999999999", headers=scope.headers).status_code == 404


def test_alarm_time_filter_normalizes_timezone(client, alarm_scope):
    scope = alarm_scope
    alarm_id = add_alarm(scope, triggered_at=platform_now().replace(hour=8, minute=0, second=0, microsecond=0))
    with SessionLocal() as db:
        date = db.get(Alarm, alarm_id).triggered_at.date().isoformat()
    res = client.get("/api/alarms", params={"start": f"{date}T00:00:00Z", "end": f"{date}T00:00:00Z"}, headers=scope.headers)
    assert res.status_code == 200
    assert [row["id"] for row in res.json()] == [alarm_id]


def test_stats_confirmation_evidence_and_automatic_recovery(client, alarm_scope, monkeypatch):
    scope = alarm_scope
    monkeypatch.setattr("app.services.alarm_engine.notify_channels", lambda *a, **kw: [])
    now = platform_now().replace(microsecond=0)
    with SessionLocal() as db:
        rule = AlarmRule(site_id=scope.sites[0], station_id=scope.stations[0], metric="water_level", threshold_a=10, operator="ge", level=1, name="恢复测试", cooldown_minutes=0)
        db.add(rule)
        db.flush()
        station = db.get(Station, scope.stations[0])
        triggered = evaluate_measurement(db, station, "water_level", 11, now)
        assert len(triggered) == 1
        recovered_id = triggered[0].id
        evaluate_measurement(db, station, "water_level", 5, now + timedelta(minutes=1))
        db.commit()
        assert db.get(Alarm, recovered_id).status == "closed"
        assert db.get(Alarm, recovered_id).acked_at is None
    add_alarm(scope, status="closed", acked_at=now, acked_by="值班员")
    add_alarm(scope, status="acked", acked_at=now, acked_by="值班员")
    add_alarm(scope, status="open")
    add_alarm(scope, status="acked")  # 旧状态本身不构成确认证据。
    add_alarm(scope, index=1, status="closed", acked_at=now)
    result = client.get("/api/alarms/stats", headers=scope.headers).json()
    assert result["total_alarms"] == 5
    assert result["acknowledged_alarms"] == 2
    assert result["acknowledged_rate"] == result["call_rate"] == 0.4
    assert result["unclosed"] == result["open_alarms"] == 3
    assert result["open_only"] == 1
    assert result["acked_alarms"] == 2
    assert result["closed_alarms"] == 2
    assert sum(result["alarms_by_level"].values()) == 3
    assert result["scope"]["record_range"] == "all_history"
    assert result["scope"]["site_ids"] == [scope.sites[0]]


@pytest.mark.parametrize("payload", [{}, {"note": ""}, {"note": " \n\t　"}, {"note": None}, {"note": "x" * 256}])
def test_manual_close_requires_note(client, alarm_scope, payload):
    alarm_id = add_alarm(alarm_scope)
    res = client.post(f"/api/alarms/{alarm_id}/close", json=payload, headers=alarm_scope.headers)
    assert res.status_code == 422, res.text
    assert client.get(f"/api/alarms/{alarm_id}", headers=alarm_scope.headers).json()["status"] == "open"


def test_manual_close_without_ack(client, alarm_scope):
    alarm_id = add_alarm(alarm_scope)
    res = client.post(f"/api/alarms/{alarm_id}/close", json={"note": "  现场处置完成  "}, headers=alarm_scope.headers)
    assert res.status_code == 200, res.text
    assert res.json()["status"] == "closed"
    assert res.json()["acked_at"] is None
    assert res.json()["close_note"] == "现场处置完成"


@pytest.fixture
def configured_notifications(monkeypatch):
    configured = replace(settings, alarm_webhook_url="http://webhook.test/send?secret=key", alarm_webhook_type="wecom", alarm_notify_min_level=2, sms_provider="generic", sms_webhook_url="http://sms.test/send", sms_receivers="13900000000", voice_provider="generic", voice_webhook_url="http://voice.test/send", voice_receivers="13900000000")
    monkeypatch.setattr("app.services.notifications.settings", configured)
    return configured


@pytest.mark.parametrize("channel,url,payload_key", [("wecom", "http://webhook.test/send?secret=key", "msgtype"), ("sms:generic", "http://sms.test/send", "content"), ("voice:generic", "http://voice.test/send", "text")])
@pytest.mark.parametrize("outcome", ["sent", "failed", "skipped"])
def test_notification_retry_original_channel(client, alarm_scope, configured_notifications, monkeypatch, channel, url, payload_key, outcome):
    scope = alarm_scope
    alarm_id = add_alarm(scope)
    original_id = add_log(scope, alarm_id, channel)
    calls = []
    def post(url, **kwargs):
        calls.append((url, kwargs))
        if outcome == "failed":
            return httpx.Response(502, text="gateway failed")
        return httpx.Response(200, json={"errcode": 0})
    monkeypatch.setattr("app.services.notifications.httpx.post", post)
    if outcome == "skipped":
        key = "alarm_webhook_url" if channel == "wecom" else ("sms_webhook_url" if channel.startswith("sms") else "voice_webhook_url")
        monkeypatch.setattr("app.services.notifications.settings", replace(configured_notifications, **{key: ""}))
    res = client.post(f"/api/notifications/{original_id}/retry", headers=scope.headers)
    assert res.status_code == 200, res.text
    result = res.json()
    assert result["status"] == outcome
    assert result["channel"] == channel
    assert result["id"] != original_id
    if outcome == "skipped":
        assert calls == []
        assert "未配置" in result["error"]
        assert result["response_code"] is None
    else:
        assert len(calls) == 1 and calls[0][0] == url
        assert payload_key in calls[0][1]["json"]
        if channel != "wecom":
            assert calls[0][1]["json"]["phones"] == ["13800000000"]
        assert result["response_code"] == (200 if outcome == "sent" else 502)
        assert bool(result["error"]) == (outcome == "failed")
    with SessionLocal() as db:
        assert db.get(NotificationLog, original_id).status == "failed"
        retried = db.get(NotificationLog, result["id"])
        assert retried.site_id == scope.sites[0]
        assert retried.alarm_id == alarm_id
    logs = client.get("/api/notifications", params={"alarm_id": alarm_id, "limit": 1}, headers=scope.headers)
    assert logs.status_code == 200
    assert logs.json()[0]["id"] == result["id"]
    older = client.get("/api/notifications", params={"alarm_id": alarm_id, "before_id": result["id"]}, headers=scope.headers)
    assert [row["id"] for row in older.json()] == [original_id]


def test_notification_permissions_and_invalid_retry(client, alarm_scope, monkeypatch):
    scope = alarm_scope
    mine, other = add_alarm(scope), add_alarm(scope, index=1)
    other_log = add_log(scope, other, "sms:generic", index=1)
    skipped_log = add_log(scope, mine, "voice", status="skipped")
    inconsistent = add_log(scope, other, "wecom")
    unsupported = add_log(scope, mine, "fax")
    monkeypatch.setattr("app.services.notifications.httpx.post", lambda *a, **kw: pytest.fail("拒绝的请求不能发送通知"))
    assert client.get(f"/api/notifications?alarm_id={other}", headers=scope.headers).status_code == 403
    assert client.post(f"/api/notifications/{other_log}/retry", headers=scope.headers).status_code == 403
    assert client.post(f"/api/notifications/{inconsistent}/retry", headers=scope.headers).status_code == 403
    assert client.post(f"/api/notifications/{skipped_log}/retry", headers=scope.headers).status_code == 409
    assert client.post(f"/api/notifications/{unsupported}/retry", headers=scope.headers).status_code == 422
    assert client.get("/api/notifications", headers=scope.empty_headers).json() == []
    listed = client.get("/api/notifications", headers=scope.headers).json()
    assert other_log not in {row["id"] for row in listed}


@pytest.mark.parametrize("sender", [send_sms, send_voice])
def test_gateway_empty_http_error_is_failed(client, alarm_scope, configured_notifications, monkeypatch, sender):
    monkeypatch.setattr("app.services.notifications.httpx.post", lambda *a, **kw: httpx.Response(503, text=""))
    with SessionLocal() as db:
        log = sender(db, site=db.get(Site, alarm_scope.sites[0]), text="测试", phones=["13800000000"])
        assert log.status == "failed"
        assert log.response_code == 503
        assert log.error == "HTTP 503"


@pytest.mark.parametrize("payload,status", [({}, "failed"), ({"Code": "isv.BUSINESS_LIMIT_CONTROL"}, "failed"), ({"Code": "OK"}, "sent")])
def test_aliyun_requires_success_evidence(client, alarm_scope, configured_notifications, monkeypatch, payload, status):
    configured = replace(configured_notifications, sms_provider="aliyun", aliyun_sms_access_key_id="test", aliyun_sms_access_key_secret="test", sms_sign_name="test", sms_template_code="test")
    monkeypatch.setattr("app.services.notifications.settings", configured)
    monkeypatch.setattr("app.services.notifications.httpx.get", lambda *a, **kw: httpx.Response(200, json=payload))
    with SessionLocal() as db:
        log = send_sms(db, site=db.get(Site, alarm_scope.sites[0]), text="测试", phones=["13800000000"])
        assert log.status == status
        assert bool(log.error) == (status == "failed")


def test_notification_provider_changed_skips_original_channel(client, alarm_scope, configured_notifications, monkeypatch):
    alarm_id = add_alarm(alarm_scope)
    log_id = add_log(alarm_scope, alarm_id, "sms:aliyun")
    monkeypatch.setattr("app.services.notifications.httpx.post", lambda *a, **kw: pytest.fail("通道已改配不应补发到其他通道"))
    res = client.post(f"/api/notifications/{log_id}/retry", headers=alarm_scope.headers)
    assert res.status_code == 200
    assert res.json()["status"] == "skipped"
    assert res.json()["channel"] == "sms:aliyun"
    assert "改配" in res.json()["error"]


def test_rule_patch_validation_and_immutable_metric(client, alarm_scope):
    scope = alarm_scope
    payload = dict(site_id=scope.sites[0], station_id=scope.stations[0], metric="water_level", threshold_a=10, name="规则校验")
    created = client.post("/api/alarm-rules", json=payload, headers=scope.headers)
    assert created.status_code == 201, created.text
    rule_id = created.json()["id"]
    for patch in ({"metric": "rainfall"}, {"station_id": scope.stations[1]}, {"threshold_a": None}, {"window_minutes": "oops"}, {"name": "  "}, {"enabled": None}, {"operator": "outside"}, {"operator": "inside", "threshold_b": 9}, {"rule_type": "compound"}, {"level": 5}, {"threshold_a": "Infinity"}, {"escalation_minutes": 5}):
        res = client.patch(f"/api/alarm-rules/{rule_id}", json=patch, headers=scope.headers)
        assert res.status_code == 422, (patch, res.text)
    full_form = {key: value for key, value in created.json().items() if key != "id"}
    full_form.update(name="改名", escalate_minutes=5, operator="outside", threshold_b=20)
    updated = client.patch(f"/api/alarm-rules/{rule_id}", json=full_form, headers=scope.headers)
    assert updated.status_code == 200, updated.text
    assert updated.json()["metric"] == "water_level"
    assert updated.json()["escalate_minutes"] == 5
    for changes in ({"metric": " "}, {"threshold_a": "NaN"}, {"trend_points": 2}, {"station_id": scope.stations[1]}, {"operator": "inside", "threshold_b": 9}):
        res = client.post("/api/alarm-rules", json={**payload, **changes}, headers=scope.headers)
        assert res.status_code == 422, res.text
    with SessionLocal() as db:
        assert db.get(AlarmRule, rule_id).name == "改名"
