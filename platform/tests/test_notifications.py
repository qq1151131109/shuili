from __future__ import annotations

from sqlalchemy import select

from app.config import platform_now
from app.db import SessionLocal
from app.models import Alarm, Site, Station
from app.services.notifications import notify_alarm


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
