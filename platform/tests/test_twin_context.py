from __future__ import annotations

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
    assert "不得作为调度依据" in derived["note"]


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
    assert "不得作为调度依据" in forecast["note"]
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
