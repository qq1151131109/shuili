from __future__ import annotations

from sqlalchemy import select

from app.api import twin as twin_api


def test_twin_context_returns_history_levels_and_derived(client, admin_headers, site_id):
    res = client.get(f"/api/twin/context?site_id={site_id}&hours=24&points=120", headers=admin_headers)
    assert res.status_code == 200, res.text
    data = res.json()

    site = data["site"]
    assert site["name"] == "青山水库"
    assert site["flood_limit_level"] == 185.0
    assert site["crest_elevation"] == 188.0
    assert site["dead_level"] is not None

    history = data["history"]
    assert history["from"] and history["to"]
    water = history["series"]["water_level"]
    assert water["name"] and water["unit"] == "m"
    assert len(water["points"]) >= 2
    assert all("ts" in point and "value" in point for point in water["points"])
    # 抽取后的点按时间升序，且不超出窗口
    stamps = [point["ts"] for point in water["points"]]
    assert stamps == sorted(stamps)
    assert len(water["points"]) <= 120
    # 多指标：雨量和闸门也应有历史
    assert "rainfall" in history["series"]
    assert "gate" in history["series"]

    derived = data["derived"]
    assert derived["level"] is not None
    assert derived["storage_wan_m3"] is not None
    assert derived["flood_limit_margin_m"] is not None
    assert derived["rain_capacity_method"] == "库容曲线"
    assert "概化估算" in derived["note"]

    # 特征水位逐级库容：水位弹窗的数据源，按水位升序且含汛限
    refs = derived["reference_levels"]
    levels_asc = [row["level"] for row in refs]
    assert levels_asc == sorted(levels_asc)
    by_key = {row["key"]: row for row in refs}
    assert "flood_limit_level" in by_key
    assert by_key["flood_limit_level"]["label"] == "汛限水位"
    for row in refs:
        assert row["storage_wan_m3"] is not None
        assert row["storage_diff_wan_m3"] is not None
    # 汛限库容与派生量口径一致：当前蓄量 + 剩余调蓄 = 汛限对应蓄量
    flood_row = by_key["flood_limit_level"]
    assert flood_row["storage_wan_m3"] == derived["storage_wan_m3"] + derived["remaining_storage_wan_m3"]


def test_twin_reference_levels_without_curve_are_honest(client, admin_headers, site_id):
    """未配置库容曲线时：水位照常给出，库容必须是 null 加说明，不得编数。"""
    from sqlalchemy import delete

    from app.db import SessionLocal
    from app.models import CapacityCurve

    # 测试库是共享的：先把原曲线整行读出来，测完原样恢复，不靠重建猜点。
    with SessionLocal() as db:
        original = db.scalars(select(CapacityCurve).where(CapacityCurve.site_id == site_id)).first()
        assert original is not None
        snapshot = {
            "points": original.points,
            "source": original.source,
            "calibrated": original.calibrated,
        }
        db.execute(delete(CapacityCurve).where(CapacityCurve.site_id == site_id))
        db.commit()
    try:
        data = client.get(f"/api/twin/context?site_id={site_id}", headers=admin_headers).json()
        derived = data["derived"]
        assert derived["rain_capacity_method"] == "未配置库容曲线"
        assert derived["storage_wan_m3"] is None
        refs = derived["reference_levels"]
        assert refs, "特征水位来自水库档案，与曲线无关，仍应逐级给出"
        for row in refs:
            assert row["level"] is not None
            assert row["storage_wan_m3"] is None
            assert row["storage_diff_wan_m3"] is None
        assert "未配置库容曲线" in derived["reference_levels_note"]
    finally:
        with SessionLocal() as db:
            db.add(CapacityCurve(site_id=site_id, **snapshot))
            db.commit()
        data = client.get(f"/api/twin/context?site_id={site_id}", headers=admin_headers).json()
        assert data["derived"]["storage_wan_m3"] is not None


def test_twin_context_carries_phreatic_sections(client, admin_headers, site_id):
    """渗压站详情卡的浸润线下钻数据：断面、测点水位与设计对比、免责口径。"""
    data = client.get(f"/api/twin/context?site_id={site_id}", headers=admin_headers).json()
    safety = data["safety"]
    assert safety["available"] is True
    assert safety["sections"], "演示库应带主坝断面"
    section = safety["sections"][0]
    assert section["section"]["name"]
    assert section["section"]["crest_elevation"] is not None
    assert len(section["points"]) >= 2, "3 支渗压计都应连成浸润线"
    for point in section["points"]:
        assert point["water_elevation"] is not None
        assert point["design_elevation"] is not None
        assert point["delta_m"] is not None
    assert "浸润线由同一断面渗压计" in safety["note"]


def test_twin_context_objects_are_located(client, admin_headers, site_id):
    data = client.get(f"/api/twin/context?site_id={site_id}", headers=admin_headers).json()
    objects = data["objects"]
    kinds = {item["kind"] for item in objects}
    assert {"inspection", "risk", "dike", "video"} <= kinds
    located = [item for item in objects if item["lon"] is not None and item["lat"] is not None]
    assert len(located) >= 15
    inspection = next(item for item in objects if item["kind"] == "inspection")
    assert inspection["code"] and inspection["name"] and inspection["status"]


def test_twin_context_forecast_is_explicit_when_missing(client, admin_headers, site_id):
    data = client.get(f"/api/twin/context?site_id={site_id}", headers=admin_headers).json()
    forecast = data["forecast"]
    assert "仅展示最近一次预报留痕" in forecast["note"]
    if not forecast["available"]:
        assert forecast["reason"]
        assert forecast["predicted"] == []


def test_twin_context_accepts_scoped_twin_token(client, admin_headers, site_id):
    issued = client.get(f"/api/auth/twin-token?site_id={site_id}", headers=admin_headers)
    assert issued.status_code == 200, issued.text
    token = issued.json()["token"]
    headers = {"Authorization": f"Bearer {token}"}
    ok = client.get(f"/api/twin/context?site_id={site_id}&hours=6", headers=headers)
    assert ok.status_code == 200, ok.text

    # 令牌与水库不匹配时必须拒绝，不能读到别的水库
    from app.db import SessionLocal
    from app.models import User
    from app.security import create_twin_token

    db = SessionLocal()
    try:
        user = db.query(User).first()
        wrong = create_twin_token(user, site_id + 999)
    finally:
        db.close()
    denied = client.get(
        f"/api/twin/context?site_id={site_id}",
        headers={"Authorization": f"Bearer {wrong}"},
    )
    assert denied.status_code == 403


def test_twin_history_stride_keeps_points_under_budget(client, admin_headers, site_id):
    # 直接调用内部函数，验证大步长时点数受控且仍然升序
    from sqlalchemy.orm import Session

    from app.db import SessionLocal

    db = SessionLocal()
    try:
        site = db.get(twin_api.Site, site_id)
        payloads = twin_api._station_payloads(db, site, 500)
        from app.config import platform_now

        now = platform_now()
        history = twin_api._history(
            db, site_id, payloads, now.replace(year=now.year - 1), now, max_points=10
        )
        points = history["series"]["water_level"]["points"]
        assert len(points) <= 10
        assert [p["ts"] for p in points] == sorted(p["ts"] for p in points)
    finally:
        db.close()


def test_twin_context_video_gauge_comparison(client, admin_headers, site_id):
    data = client.get(f"/api/twin/context?site_id={site_id}", headers=admin_headers).json()
    items = data["video_gauge"]
    assert isinstance(items, list)
    if items:
        item = items[0]
        assert {
            "station_id",
            "station_code",
            "station_name",
            "calibration_status",
            "comparable",
            "raw_level_m",
            "converted_level_m",
            "is_sample",
            "note",
        } <= set(item)
        # 未配置基值或未标定时不能换算，避免把尺面读数当水位
        if not item["comparable"]:
            assert item["converted_level_m"] is None
        assert "不代表现场" in item["note"]


def test_twin_context_inspection_and_dispatch(client, admin_headers, site_id):
    data = client.get(f"/api/twin/context?site_id={site_id}", headers=admin_headers).json()
    inspection = data["inspection"]
    assert isinstance(inspection["hazards"], list)
    assert isinstance(inspection["points"], list)
    assert isinstance(inspection["track"], list)
    assert "经纬度配准" in inspection["note"]
    for hazard in inspection["hazards"]:
        assert hazard["title"] and hazard["severity"] and hazard["status"]
        assert hazard["status"] in {"open", "rectifying"}
    for point in inspection["points"]:
        assert point["point_id"] and point["code"] and point["name"]

    dispatch = data["dispatch"]
    assert dispatch["note"].startswith("只做方案回放推演")
    if dispatch["plan"]:
        assert dispatch["plan"]["title"]
    if dispatch["order"]:
        assert dispatch["order"]["order_no"]


def test_twin_context_sites_and_assimilation(client, admin_headers, site_id):
    data = client.get(f"/api/twin/context?site_id={site_id}", headers=admin_headers).json()
    sites = data["sites"]
    assert any(item["id"] == site_id for item in sites)
    assert all(item["name"] for item in sites)

    fusion = data["assimilation"]
    assert "专业数据同化" in fusion["note"]
    level = fusion["water_level"]
    assert level["available"] is True
    assert level["stations"] >= 1
    assert level["spread"] >= 0
    assert 0 <= level["confidence"] <= 1
    assert level["unit"] == "m"
    assert len(level["series"]) == level["stations"]
    assert all(item["weight"] > 0 for item in level["series"])



def test_twin_context_stations_carry_lineage(client, admin_headers, site_id):
    data = client.get(f"/api/twin/context?site_id={site_id}", headers=admin_headers).json()
    water = next(item for item in data["stations"] if item["metric"] == "water_level")
    lineage = water["lineage"]
    assert lineage["site_code"] and lineage["station_code"]
    assert lineage["unit"] == "m"
    assert lineage["source"]
    assert "datum" in lineage and "data_age_minutes" in lineage
    # 仪器履历按需给出，没有登记时明确为 None，不编造序列号
    assert "instrument" in water


def test_twin_forecast_summary_and_uncertainty(client, admin_headers, site_id):
    forecast = client.get(f"/api/twin/context?site_id={site_id}", headers=admin_headers).json()["forecast"]
    if not forecast["available"]:
        assert forecast["summary"] is None
        assert forecast["uncertainty"]["available"] is False
        return
    summary = forecast["summary"]
    assert summary["peak_level"] >= max(point["level"] for point in forecast["predicted"])
    assert summary["flood_limit_level"] is not None
    assert "未做插值" in summary["note"]
    uncertainty = forecast["uncertainty"]
    if uncertainty["available"]:
        assert len(uncertainty["lower"]) == len(forecast["predicted"])
        assert all(lo <= hi for lo, hi in zip(uncertainty["lower"], uncertainty["upper"]))


def test_twin_assimilation_exposes_robust_fields(client, admin_headers, site_id):
    level = client.get(f"/api/twin/context?site_id={site_id}", headers=admin_headers).json()["assimilation"]["water_level"]
    assert level["estimator"] == "robust-weighted-mean-v1"
    assert level["sigma"] >= 0
    assert len(level["ci95"]) == 2 and level["ci95"][0] <= level["ci95"][1]
    assert 0 <= level["outliers"] <= level["stations"]
    assert abs(sum(item["weight"] for item in level["series"]) - 1) < 0.2
    for item in level["series"]:
        assert "residual" in item and "outlier" in item and "sigma" in item


def test_twin_video_gauge_compares_sensor(client, admin_headers, site_id):
    items = client.get(f"/api/twin/context?site_id={site_id}", headers=admin_headers).json()["video_gauge"]
    for item in items:
        assert item["compare_tone"] in {"ok", "warn", "alert", "no-sensor", "uncomparable"}
        assert item["tolerance_m"] > 0
        if not item["comparable"]:
            # 未标定/未配置基值时不换算，也不给差值
            assert item["converted_level_m"] is None
            assert item["diff_m"] is None
            assert item["compare_tone"] == "uncomparable"
        elif item["sensor_level_m"] is None:
            assert item["compare_tone"] == "no-sensor"
        else:
            assert abs(item["diff_m"] - (item["converted_level_m"] - item["sensor_level_m"])) < 0.002
        assert "不代表现场" in item["note"]


def test_twin_context_assets_models_metadata(client, admin_headers, site_id):
    data = client.get(f"/api/twin/context?site_id={site_id}", headers=admin_headers).json()

    assets = data["assets"]
    assert isinstance(assets, list)
    for asset in assets:
        assert asset["code"] and asset["name"] and asset["category"]
        assert asset["located"] is False  # 资产表没有经纬度，不臆造坐标

    model_ids = {item["id"] for item in data["models"]["models"]}
    assert {"runoff", "capacity-curve", "discharge-curve", "forecast", "assimilation", "video-gauge"} <= model_ids
    for item in data["models"]["models"]:
        assert item["status"] in {"ready", "calibrated", "manual", "unconfigured", "no-data"}

    metadata = data["metadata"]
    assert metadata["coordinate"]["transform"].startswith("geoAnchor")
    assert any(item["code"] == "SL/T 855—2025" for item in metadata["standards"])
    assert metadata["base_layer"]["configured_by"]
    assert any("示意" in line for line in metadata["honesty"])


def test_twin_scenarios_endpoint(client, admin_headers, site_id):
    res = client.get(f"/api/twin/scenarios?site_id={site_id}&hours=6", headers=admin_headers)
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["generated_at"]
    assert "情景对比只改雨量总量" in body["note"]
    if body["available"]:
        assert [item["key"] for item in body["scenarios"]] == ["forecast", "wetter", "drier"]
        assert all(item["rain_multiplier"] > 0 for item in body["scenarios"])

    issued = client.get(f"/api/auth/twin-token?site_id={site_id}", headers=admin_headers).json()["token"]
    ok = client.get(
        f"/api/twin/scenarios?site_id={site_id}",
        headers={"Authorization": f"Bearer {issued}"},
    )
    assert ok.status_code == 200, ok.text
