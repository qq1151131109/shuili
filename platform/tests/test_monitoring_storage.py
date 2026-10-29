"""水情感知页的蓄量/蓄满率接口：缺曲线或缺水位时只报原因，不伪造蓄量。"""

from __future__ import annotations

import uuid
from datetime import timedelta

from sqlalchemy import delete, select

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


def test_storage_reports_24h_change_and_outflow_source(client, admin_headers):
    """24 小时变化必须来自同一测站的历史观测，出库要标明实测或曲线推算。"""
    site_id = _make_site(with_curve=True)
    try:
        with SessionLocal() as db:
            station = db.scalars(select(Station).where(Station.site_id == site_id)).first()
            now = platform_now().replace(microsecond=0)
            # 24 小时前 183.0 m（720 万 m³），当前 184.0 m（860 万 m³），变化 +140 万 m³
            db.add(
                Measurement(
                    site_id=site_id,
                    station_id=station.id,
                    metric="water_level",
                    ts=now - timedelta(hours=25),
                    value=183.0,
                    quality="ok",
                    source="pytest",
                )
            )
            flow_station = Station(
                site_id=site_id,
                code=f"PYTEST-STORAGE-{site_id}-FLOW",
                name="测试出库流量站",
                type="flow",
                metric="flow",
                unit="m³/s",
                status="online",
            )
            db.add(flow_station)
            db.flush()
            db.add(
                Measurement(
                    site_id=site_id,
                    station_id=flow_station.id,
                    metric="flow",
                    ts=now - timedelta(minutes=20),
                    value=4.25,
                    quality="ok",
                    source="pytest",
                )
            )
            db.commit()
        body = client.get(f"/api/dashboard/storage?site_id={site_id}", headers=admin_headers).json()
        assert body["level_change_24h_m"] == 1.0
        assert abs(body["storage_change_24h_wan_m3"] - 140.0) < 0.1
        assert body["outflow_m3s"] == 4.25
        assert body["outflow_source"] == "measured"
        assert "出库流量站" in body["outflow_source_label"]
    finally:
        _drop_site(site_id)


def test_monitoring_export_can_scope_to_one_station(client, admin_headers):
    """单站分析下导出必须只含该站，口径与页面统计一致。"""
    site_id = _make_site(with_curve=True)
    try:
        with SessionLocal() as db:
            picked = db.scalars(select(Station).where(Station.site_id == site_id)).first()
            other = Station(
                site_id=site_id,
                code=f"{picked.code}-RAIN",
                name="测试雨量站",
                type="rainfall",
                metric="rainfall",
                unit="mm",
            )
            db.add(other)
            db.commit()
            db.refresh(other)
            now = platform_now().replace(microsecond=0)
            for station in (picked, other):
                db.add(
                    Measurement(
                        site_id=site_id,
                        station_id=station.id,
                        metric="water_level",
                        ts=now - timedelta(minutes=20),
                        value=101.5,
                        quality="ok",
                        source="pytest",
                    )
                )
            db.commit()
            picked_code, other_code = picked.code, other.code

        whole = client.get(f"/api/monitoring/export?site_id={site_id}&hours=24", headers=admin_headers)
        assert picked_code in whole.text and other_code in whole.text

        scoped = client.get(
            f"/api/monitoring/export?site_id={site_id}&hours=24&station_id={picked.id}",
            headers=admin_headers,
        )
        assert scoped.status_code == 200, scoped.text
        assert picked_code in scoped.text
        assert other_code not in scoped.text, "单站导出里出现了其他测站"

        stranger = client.get(
            f"/api/monitoring/export?site_id={site_id}&hours=24&station_id=999999",
            headers=admin_headers,
        )
        assert stranger.status_code == 422
    finally:
        _drop_site(site_id)


def test_monitoring_export_keeps_quality_column_and_reports_truncation(client, admin_headers):
    site_id = _make_site(with_curve=True)
    try:
        with SessionLocal() as db:
            station = db.scalars(select(Station).where(Station.site_id == site_id)).first()
            now = platform_now().replace(microsecond=0)
            db.add(
                Measurement(
                    site_id=site_id,
                    station_id=station.id,
                    metric="water_level",
                    ts=now - timedelta(minutes=30),
                    value=999.9,
                    quality="bad",
                    source="pytest",
                )
            )
            db.commit()
        response = client.get(f"/api/monitoring/export?site_id={site_id}&hours=24", headers=admin_headers)
        assert response.status_code == 200, response.text
        assert response.headers["content-type"].startswith("text/csv")
        text = response.text
        header = text.splitlines()[0].lstrip("\ufeff")
        assert header == "时间,测站编码,测站名称,指标,单位,数值,质量,来源"
        # 已剔除的异常值也要导出并保留质量标记，不能静默丢弃
        assert '"bad"' in text
        assert response.headers["x-export-truncated"] == "0"
        assert int(response.headers["x-export-rows"]) >= 2

        capped = client.get(f"/api/monitoring/export?site_id={site_id}&hours=24&limit=1", headers=admin_headers)
        assert capped.headers["x-export-truncated"] == "1"
        assert int(capped.headers["x-export-rows"]) == 1
    finally:
        _drop_site(site_id)


def test_job_health_distinguishes_lease_from_output(client, admin_headers):
    """任务健康以租约和留痕为依据：未启用只报未启用，不把租约存活当成正常。"""
    response = client.get("/api/system/jobs", headers=admin_headers)
    assert response.status_code == 200, response.text
    body = response.json()
    names = {job["name"] for job in body["jobs"]}
    assert {"forecast_job", "alarm_escalation", "province_report"} <= names
    for job in body["jobs"]:
        assert job["status"] in {"ok", "stale", "expired", "missing", "idle", "disabled"}
        if job["status"] == "disabled":
            assert job["disabled_reason"]
    assert "租约" in body["note"]

