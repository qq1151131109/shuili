from __future__ import annotations

import pytest
from sqlalchemy import select

from app.config import platform_now
from app.db import SessionLocal
from app.models import Alarm, Site, Station
from app.services.notifications import notify_alarm, send_voice


@pytest.fixture(autouse=True)
def _initialize_database(client):
    """单独运行本文件时也触发 app lifespan 建库/种子。"""
    yield


class FakeResponse:
    status_code = 200
    text = "ok"

    def json(self):
        return {"errcode": 0, "errmsg": "ok"}


def test_notification_skipped_without_channel():
    with SessionLocal() as db:
        station = db.scalars(select(Station).order_by(Station.id)).first()
        site = db.get(Site, station.site_id)
        alarm = Alarm(
            site_id=station.site_id,
            station_id=station.id,
            metric=station.metric,
            level=1,
            value=185.9,
            message="测试预警",
            status="open",
            triggered_at=platform_now(),
        )
        log = notify_alarm(db, alarm, station, site, webhook_url="", min_level=2)
        db.commit()
        assert log.status == "skipped"
        assert "未配置" in log.error
        assert log.target == ""


def test_notification_level_threshold(monkeypatch):
    calls = []

    def fake_post(url, json=None, timeout=None):
        calls.append({"url": url, "json": json, "timeout": timeout})
        return FakeResponse()

    monkeypatch.setattr("app.services.notifications.httpx.post", fake_post)
    with SessionLocal() as db:
        station = db.scalars(select(Station).order_by(Station.id)).first()
        site = db.get(Site, station.site_id)
        alarm = Alarm(
            site_id=station.site_id,
            station_id=station.id,
            metric=station.metric,
            level=1,
            value=185.9,
            message="测试红色预警",
            status="open",
            triggered_at=platform_now(),
        )
        sent = notify_alarm(
            db,
            alarm,
            station,
            site,
            webhook_url="http://example.test/hook?key=secret",
            webhook_type="wecom",
            min_level=2,
            timeout=2,
        )
        db.commit()
        assert sent.status == "sent"
        assert sent.response_code == 200
        assert sent.target == "http://example.test/hook"
        assert calls and calls[0]["json"]["msgtype"] == "text"
        assert "测试红色预警" in calls[0]["json"]["text"]["content"]

        low = Alarm(
            site_id=station.site_id,
            station_id=station.id,
            metric=station.metric,
            level=3,
            value=170,
            message="测试黄色预警",
            status="open",
            triggered_at=platform_now(),
        )
        skipped = notify_alarm(db, low, station, site, webhook_url="http://example.test/hook", min_level=2)
        db.commit()
        assert skipped.status == "skipped"
        assert "高于通知阈值" in skipped.error


def test_notification_channels_expose_voice_status(client, admin_headers, site_id):
    response = client.get(f"/api/notifications/channels?site_id={site_id}", headers=admin_headers)
    assert response.status_code == 200, response.text
    voice = response.json()["voice"]
    assert voice["configured"] is False
    assert "未配置" in voice["reason"]


def test_generic_voice_gateway_sends_and_logs(monkeypatch):
    calls = []

    def fake_post(url, headers=None, json=None, timeout=None):
        calls.append({"url": url, "headers": headers, "json": json, "timeout": timeout})
        return FakeResponse()

    monkeypatch.setattr("app.services.notifications.httpx.post", fake_post)
    with SessionLocal() as db:
        site = db.scalars(select(Site).order_by(Site.id)).first()
        log = send_voice(
            db,
            site=site,
            text="测试语音叫应",
            phones=["13800000000"],
            webhook_url="http://voice.test/call",
            api_key="voice-key",
            caller_id="0571-12345678",
            template_id="TPL-1",
            timeout=2,
        )
        db.commit()
        assert log.status == "sent"
        assert log.channel == "voice:generic"
        assert log.response_code == 200
        assert calls and calls[0]["headers"]["Authorization"] == "Bearer voice-key"
        assert calls[0]["json"]["phones"] == ["13800000000"]
        assert calls[0]["json"]["caller_id"] == "0571-12345678"
        assert calls[0]["json"]["template_id"] == "TPL-1"
        assert "测试语音叫应" in calls[0]["json"]["text"]


def test_generic_voice_gateway_unconfigured_is_skipped():
    with SessionLocal() as db:
        site = db.scalars(select(Site).order_by(Site.id)).first()
        log = send_voice(db, site=site, text="测试", phones=["13800000000"], webhook_url="")
        db.commit()
        assert log.status == "skipped"
        assert log.channel == "voice"
        assert "未配置" in log.error


def test_generic_voice_gateway_failure_is_not_reported_as_success(monkeypatch):
    class FailedResponse:
        status_code = 502
        text = "bad gateway"

        def json(self):
            return {}

    monkeypatch.setattr("app.services.notifications.httpx.post", lambda *args, **kwargs: FailedResponse())
    with SessionLocal() as db:
        site = db.scalars(select(Site).order_by(Site.id)).first()
        log = send_voice(
            db,
            site=site,
            text="测试",
            phones=["13800000000"],
            webhook_url="http://voice.test/call",
            api_key="voice-key",
            caller_id="0571-12345678",
            timeout=2,
        )
        db.commit()
        assert log.status == "failed"
        assert log.response_code == 502
        assert "bad gateway" in log.error
