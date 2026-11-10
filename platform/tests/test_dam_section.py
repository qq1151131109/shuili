"""大坝安全：断面归属、浸润线换算与渗压—库水位相关分析。"""

from __future__ import annotations

import uuid
from datetime import timedelta

from sqlalchemy import delete, select

from app.config import platform_now
from app.db import SessionLocal
from app.models import DamSection, Measurement, Site, Station

G = 9.80665


def _drop_site(site_id: int) -> None:
    with SessionLocal() as db:
        db.execute(delete(Measurement).where(Measurement.site_id == site_id))
        # stations.section_id 外键先断开，再删断面
        for station in db.scalars(select(Station).where(Station.site_id == site_id)).all():
            station.section_id = None
        db.flush()
        db.execute(delete(Station).where(Station.site_id == site_id))
        db.execute(delete(DamSection).where(DamSection.site_id == site_id))
        db.execute(delete(Site).where(Site.id == site_id))
        db.commit()


def _make_site() -> tuple[int, int, list[int]]:
    """返回 (site_id, 水位站 id, 两个渗压站 id)。渗压与水位严格线性：每 1 m 水位对应 5 kPa。"""
    now = platform_now().replace(microsecond=0)
    code = f"PYTEST-DM-{uuid.uuid4().hex[:6]}"
    with SessionLocal() as db:
        site = Site(
            code=code,
            name="断面测试库",
            region="测试",
            reservoir_type="small2",
            flood_limit_level=185.0,
            crest_elevation=188.0,
        )
        db.add(site)
        db.flush()
        level = Station(
            site_id=site.id,
            code=f"{code}-WL",
            name="测试水位站",
            type="water_level",
            metric="water_level",
            unit="m",
            status="online",
        )
        pressure_a = Station(
            site_id=site.id,
            code=f"{code}-PZ1",
            name="测试渗压计1",
            type="piezometer",
            metric="pore_pressure",
            unit="kPa",
            elevation=173.0,
            section_offset_m=8.0,
            status="online",
        )
        pressure_b = Station(
            site_id=site.id,
            code=f"{code}-PZ2",
            name="测试渗压计2",
            type="piezometer",
            metric="pore_pressure",
            unit="kPa",
            elevation=172.0,
            section_offset_m=16.0,
            status="online",
        )
        db.add_all([level, pressure_a, pressure_b])
        db.flush()
        for hour in range(1, 25):
            ts = now - timedelta(hours=hour)
            water = 184.0 + 0.01 * hour
            db.add(Measurement(site_id=site.id, station_id=level.id, metric="water_level", ts=ts, value=round(water, 3), quality="ok", source="pytest"))
            for index, station in enumerate((pressure_a, pressure_b)):
                # 50 kPa 基线 + 每米 5 kPa，两站整体相差 2 kPa，保持与库水位的严格线性关系
                value = 950.0 - 2.0 * index + 5.0 * (water - 184.0)
                db.add(Measurement(site_id=site.id, station_id=station.id, metric="pore_pressure", ts=ts, value=round(value, 3), quality="ok", source="pytest"))
        db.commit()
        return site.id, level.id, [pressure_a.id, pressure_b.id]


def _section_payload(site_id: int, station_ids: list[int]) -> dict:
    assignments = [
        {"station_id": station_id, "section_offset_m": 8.0 + index * 8.0, "elevation": 173.0 - index}
        for index, station_id in enumerate(station_ids)
    ]
    return {
        "site_id": site_id,
        "code": "DM-1",
        "name": "测试断面",
        "chainage_m": 120.0,
        "crest_elevation": 188.0,
        "design_phreatic": [
            {"offset_m": 0.0, "elevation": 184.0},
            {"offset_m": 8.0, "elevation": 182.0},
            {"offset_m": 16.0, "elevation": 180.0},
        ],
        "note": "测试断面",
        "stations": assignments,
    }


def test_section_assignment_and_phreatic(client, admin_headers, viewer_headers):
    site_id, _, pressure_ids = _make_site()
    try:
        payload = _section_payload(site_id, pressure_ids)
        assert client.post("/api/safety/sections", json=payload, headers=viewer_headers).status_code == 403
        created = client.post("/api/safety/sections", json=payload, headers=admin_headers)
        assert created.status_code == 201, created.text
        assert created.json()["stations"][0]["section_offset_m"] == 8.0

        duplicate = client.post("/api/safety/sections", json=payload, headers=admin_headers)
        assert duplicate.status_code == 409

        sections = client.get(f"/api/safety/sections?site_id={site_id}", headers=admin_headers).json()
        assert len(sections) == 1
        assert sections[0]["design_phreatic"][1]["elevation"] == 182.0

        phreatic = client.get(f"/api/safety/phreatic?site_id={site_id}", headers=admin_headers).json()
        assert phreatic["available"] is True
        point = phreatic["points"][0]
        # 测压管水位 = 测点高程 173.0 + 压力水头 (kPa / 9.80665)
        assert abs(point["water_elevation"] - (173.0 + point["pressure_kpa"] / G)) < 0.01
        # 设计浸润线在该位置为 182.0，差值 = 实测 - 设计
        assert point["design_elevation"] == 182.0
        assert abs(point["delta_m"] - (point["water_elevation"] - 182.0)) < 0.01
        assert phreatic["reservoir_level"] is not None
    finally:
        _drop_site(site_id)


def test_phreatic_requires_two_points(client, admin_headers):
    site_id, _, pressure_ids = _make_site()
    try:
        payload = _section_payload(site_id, pressure_ids[:1])
        client.post("/api/safety/sections", json=payload, headers=admin_headers)
        phreatic = client.get(f"/api/safety/phreatic?site_id={site_id}", headers=admin_headers).json()
        assert phreatic["available"] is False
        assert "少于 2 个" in phreatic["reason"]
        assert len(phreatic["points"]) == 1
    finally:
        _drop_site(site_id)


def test_phreatic_reports_sections_missing(client, admin_headers):
    site_id, _, _ = _make_site()
    try:
        phreatic = client.get(f"/api/safety/phreatic?site_id={site_id}", headers=admin_headers).json()
        assert phreatic["available"] is False
        assert "还没有登记安全监测断面" in phreatic["reason"]
    finally:
        _drop_site(site_id)


def test_correlation_detects_linear_pressure_response(client, admin_headers):
    site_id, _, pressure_ids = _make_site()
    pressure_id = pressure_ids[0]
    try:
        body = client.get(
            f"/api/safety/correlation?site_id={site_id}&station_id={pressure_id}&days=7",
            headers=admin_headers,
        ).json()
        assert body["available"] is True
        assert body["samples"] >= 20
        # 每 1 m 库水位对应 5 kPa，样本完全线性，相关系数应接近 1
        assert 0.99 <= body["pearson_r"] <= 1.0
        assert abs(body["slope_kpa_per_m"] - 5.0) < 0.05
        assert "相关系数参考价值有限" in body["note"]
    finally:
        _drop_site(site_id)


def test_correlation_rejects_water_level_station(client, admin_headers):
    site_id, level_id, _ = _make_site()
    try:
        body = client.get(
            f"/api/safety/correlation?site_id={site_id}&station_id={level_id}&days=7",
            headers=admin_headers,
        ).json()
        assert body["available"] is False
        assert "渗压测点" in body["reason"]
    finally:
        _drop_site(site_id)


def test_integrity_report_includes_safety_chapter(client, admin_headers):
    """整编报告要出安全监测专章：断面、特征值、浸润线快照与相关摘要。"""
    site_id, _, pressure_ids = _make_site()
    try:
        client.post("/api/safety/sections", json=_section_payload(site_id, pressure_ids), headers=admin_headers)
        now = platform_now()
        html = client.get(
            f"/api/reports/integrity.html?site_id={site_id}&year={now.year}&month={now.month}",
            headers=admin_headers,
        ).text
        assert "六、安全监测" in html
        assert "6.1 渗压测点本期特征值" in html
        assert "6.2 月末浸润线快照" in html
        assert "6.3 渗压—库水位相关摘要" in html
        assert "测试断面" in html
        assert "测压管水位" in html
        assert "浸润线由同一断面渗压计" in html
        docx = client.get(
            f"/api/reports/integrity.docx?site_id={site_id}&year={now.year}&month={now.month}",
            headers=admin_headers,
        )
        assert docx.status_code == 200
        assert len(docx.content) > 5000
    finally:
        _drop_site(site_id)


def test_integrity_report_without_section_states_reason(client, admin_headers):
    site_id, _, _ = _make_site()
    try:
        now = platform_now()
        html = client.get(
            f"/api/reports/integrity.html?site_id={site_id}&year={now.year}&month={now.month}",
            headers=admin_headers,
        ).text
        assert "六、安全监测" in html
        assert "本期未登记安全监测断面" in html
    finally:
        _drop_site(site_id)
