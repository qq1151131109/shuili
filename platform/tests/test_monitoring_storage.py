"""水情感知页的蓄量/蓄满率接口：缺曲线或缺水位时只报原因，不伪造蓄量。"""

from __future__ import annotations

import uuid
from datetime import timedelta

from sqlalchemy import delete

from app.config import platform_now
from app.db import SessionLocal
from app.models import CapacityCurve, Measurement, Site, Station


def _drop_site(site_id: int) -> None:
    with SessionLocal() as db:
        db.execute(delete(CapacityCurve).where(CapacityCurve.site_id == site_id))
        db.execute(delete(Measurement).where(Measurement.site_id == site_id))
        db.execute(delete(Station).where(Station.site_id == site_id))
        db.execute(delete(Site).where(Site.id == site_id))
        db.commit()


def _make_site(*, with_curve: bool, with_level: bool = True) -> int:
    now = platform_now().replace(microsecond=0)
    code = f"PYTEST-STORAGE-{uuid.uuid4().hex[:6]}"
    with SessionLocal() as db:
        site = Site(
            code=code,
            name="蓄量测试库",
            region="测试",
            reservoir_type="small2",
            total_capacity=1200.0,
            normal_level=185.0,
            flood_limit_level=183.0,
            crest_elevation=188.0,
            dead_level=175.0,
            surface_area_km2=0.42,
            catchment_area_km2=18.5,
        )
        db.add(site)
        db.flush()
        station = Station(
            site_id=site.id,
            code=f"{code}-WL",
            name="测试水位站",
            type="water_level",
            metric="water_level",
            unit="m",
            status="online",
        )
        db.add(station)
        db.flush()
        if with_level:
            db.add(
                Measurement(
                    site_id=site.id,
                    station_id=station.id,
                    metric="water_level",
                    ts=now - timedelta(minutes=10),
                    value=184.0,
                    quality="ok",
                    source="pytest",
                )
            )
        if with_curve:
            db.add(
                CapacityCurve(
                    site_id=site.id,
                    name="测试水位—库容曲线",
                    points=[
                        {"level": 175.0, "storage_wan_m3": 0.0},
                        {"level": 180.0, "storage_wan_m3": 300.0},
                        {"level": 185.0, "storage_wan_m3": 1000.0},
                        {"level": 188.0, "storage_wan_m3": 1400.0},
                    ],
                    calibrated=True,
                    source="manual",
                )
            )
        db.commit()
        return site.id


def test_storage_uses_capacity_curve(client, admin_headers):
    site_id = _make_site(with_curve=True)
    try:
        response = client.get(f"/api/dashboard/storage?site_id={site_id}", headers=admin_headers)
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["available"] is True
        assert body["current_level"] == 184.0
        assert body["curve_available"] is True
        assert body["curve_calibrated"] is True
        # 184 m 位于 180–185 段：300 + (1000-300) * 4/5 = 860 万 m³
        assert abs(body["current_storage_wan_m3"] - 860.0) < 0.1
        assert abs(body["fill_ratio_pct"] - 86.0) < 0.1
        assert body["fill_ratio_reference"] == "正常蓄水位对应库容"
        # 汛限 183 m 对应 720 万 m³，当前已高于汛限，剩余调蓄按 0 计
        assert body["over_flood_limit_m"] == 1.0
        assert body["remaining_storage_wan_m3"] == 0.0
    finally:
        _drop_site(site_id)


def test_storage_without_curve_reports_reason_not_zero(client, admin_headers):
    site_id = _make_site(with_curve=False)
    try:
        response = client.get(f"/api/dashboard/storage?site_id={site_id}", headers=admin_headers)
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["available"] is False
        assert body["current_level"] == 184.0
        assert body["current_storage_wan_m3"] is None
        assert body["fill_ratio_pct"] is None
        assert "库容曲线" in body["reason"]
    finally:
        _drop_site(site_id)


def test_storage_without_water_level_reports_reason(client, admin_headers):
    site_id = _make_site(with_curve=True, with_level=False)
    try:
        response = client.get(f"/api/dashboard/storage?site_id={site_id}", headers=admin_headers)
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["available"] is False
        assert body["current_level"] is None
        assert "水位观测" in body["reason"]
    finally:
        _drop_site(site_id)
