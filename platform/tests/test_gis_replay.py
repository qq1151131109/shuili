"""一张图历史回放接口：某时刻读数、窗口外如实报无数据。"""

from __future__ import annotations

import uuid
from datetime import timedelta

from sqlalchemy import delete

from app.config import platform_now
from app.db import SessionLocal
from app.models import Measurement, Site, Station


def _drop_site(site_id: int) -> None:
    with SessionLocal() as db:
        db.execute(delete(Measurement).where(Measurement.site_id == site_id))
        db.execute(delete(Station).where(Station.site_id == site_id))
        db.execute(delete(Site).where(Site.id == site_id))
        db.commit()


def _make_site() -> tuple[int, int]:
    now = platform_now().replace(microsecond=0)
    code = f"PYTEST-GIS-{uuid.uuid4().hex[:6]}"
    with SessionLocal() as db:
        site = Site(code=code, name="回放测试库", region="测试", reservoir_type="small2")
        db.add(site)
        db.flush()
        station = Station(
            site_id=site.id,
            code=f"{code}-WL",
            name="回放测试水位站",
            type="water_level",
            metric="water_level",
            unit="m",
            status="online",
        )
        db.add(station)
        db.flush()
        # 10 小时前一条、2 小时前一条；另外写一条副指标，回放不应混入。
        for hours_ago, value in ((10, 183.5), (2, 184.1)):
            db.add(
                Measurement(
                    site_id=site.id,
                    station_id=station.id,
                    metric="water_level",
                    ts=now - timedelta(hours=hours_ago),
                    value=value,
                    quality="ok",
                    source="pytest",
                )
            )
        db.add(
            Measurement(
                site_id=site.id,
                station_id=station.id,
                metric="rainfall",
                ts=now - timedelta(hours=1),
                value=9.9,
                quality="ok",
                source="pytest",
            )
        )
        db.commit()
        return site.id, station.id


def test_gis_state_replays_nearest_past_observation(client, admin_headers):
    site_id, _ = _make_site()
    try:
        now = platform_now()
        at = (now - timedelta(hours=5)).isoformat()
        body = client.get(f"/api/gis/state?site_id={site_id}&at={at}", headers=admin_headers).json()
        assert body["available"] is True
        row = body["stations"][0]
        assert row["found"] is True
        # 5 小时前：最近的历史观测是 10 小时前那条（2 小时前那条发生在该时刻之后）
        assert row["value"] == 183.5
        assert row["lag_minutes"] == 300
        assert "回放" in body["note"]
    finally:
        _drop_site(site_id)


def test_gis_state_reports_missing_outside_window(client, admin_headers):
    site_id, _ = _make_site()
    try:
        far = (platform_now() - timedelta(days=10)).isoformat()
        body = client.get(f"/api/gis/state?site_id={site_id}&at={far}", headers=admin_headers).json()
        assert body["available"] is False
        assert "没有任何有效观测" in body["reason"]
        assert body["stations"][0]["value"] is None
        assert body["stations"][0]["found"] is False
    finally:
        _drop_site(site_id)


def test_gis_state_clamps_future_time_and_requires_access(client, admin_headers):
    site_id, _ = _make_site()
    try:
        future = (platform_now() + timedelta(days=2)).isoformat()
        body = client.get(f"/api/gis/state?site_id={site_id}&at={future}", headers=admin_headers).json()
        assert body["at"] <= platform_now().isoformat()
        assert body["stations"][0]["value"] == 184.1
        missing = client.get("/api/gis/state?site_id=99999&at=2026-01-01T00:00:00", headers=admin_headers)
        assert missing.status_code == 404
    finally:
        _drop_site(site_id)
