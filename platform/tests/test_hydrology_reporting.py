"""面雨量、实测出库、水情月报/简报与省报水情块。"""

from __future__ import annotations

from datetime import timedelta

from sqlalchemy import delete, select

from app.config import platform_now, settings
from app.db import SessionLocal
from app.models import (
    Alarm,
    CapacityCurve,
    DischargeCurve,
    ForecastRun,
    Measurement,
    NotificationLog,
    RainfallForecast,
    Site,
    Station,
)
from app.services import reporting


def _drop_site(site_id: int) -> None:
    with SessionLocal() as db:
        db.execute(delete(NotificationLog).where(NotificationLog.site_id == site_id))
        db.execute(delete(Alarm).where(Alarm.site_id == site_id))
        db.execute(delete(ForecastRun).where(ForecastRun.site_id == site_id))
        db.execute(delete(RainfallForecast).where(RainfallForecast.site_id == site_id))
        db.execute(delete(CapacityCurve).where(CapacityCurve.site_id == site_id))
        db.execute(delete(DischargeCurve).where(DischargeCurve.site_id == site_id))
        db.execute(delete(Measurement).where(Measurement.site_id == site_id))
        db.execute(delete(Station).where(Station.site_id == site_id))
        db.execute(delete(Site).where(Site.id == site_id))
        db.commit()


def _make_hydrology_site(*, with_flow: bool = True, rain_stations: int = 2) -> int:
    now = platform_now().replace(microsecond=0)
    with SessionLocal() as db:
        site = Site(
            code="PYTEST-HYD",
            name="水情测试库",
            region="测试",
            reservoir_type="small2",
            total_capacity=1200.0,
            normal_level=185.0,
            flood_limit_level=185.0,
            crest_elevation=188.0,
            dead_level=175.0,
            surface_area_km2=0.42,
            catchment_area_km2=18.5,
            lon=119.798611,
            lat=30.2475,
        )
        db.add(site)
        db.flush()
        water = Station(
            site_id=site.id,
            code="PYTEST-WL",
            name="水情测试水位站",
            type="water_level",
            metric="water_level",
            unit="m",
            lon=site.lon,
            lat=site.lat,
            status="online",
        )
        db.add(water)
        db.flush()
        db.add(
            DischargeCurve(
                site_id=site.id,
                station_id=water.id,
                name="测试水位-流量曲线",
                h0=183.0,
                a=2.0,
                b=1.2,
                min_level=183.0,
                max_level=188.0,
                calibrated=False,
            )
        )
        for index in range(25):
            db.add(
                Measurement(
                    site_id=site.id,
                    station_id=water.id,
                    metric="water_level",
                    ts=now - timedelta(hours=24 - index),
                    value=round(183.8 + 0.01 * index, 3),
                    quality="ok",
                    source="pytest",
                )
            )
        for index, total in enumerate([10.0, 30.0][:rain_stations]):
            rain = Station(
                site_id=site.id,
                code=f"PYTEST-RG-{index}",
                name=f"测试雨量站{index + 1}",
                type="rainfall",
                metric="rainfall",
                unit="mm",
                lon=site.lon + (-0.004 if index == 0 else 0.004),
                lat=site.lat + (0.003 if index == 0 else -0.003),
                status="online",
            )
            db.add(rain)
            db.flush()
            for step in range(10):
                db.add(
                    Measurement(
                        site_id=site.id,
                        station_id=rain.id,
                        metric="rainfall",
                        ts=now - timedelta(hours=10 - step),
                        value=round(total / 10, 2),
                        quality="ok",
                        source="pytest",
                    )
                )
        if with_flow:
            flow = Station(
                site_id=site.id,
                code="PYTEST-FLOW",
                name="测试出库流量站",
                type="flow",
                metric="flow",
                unit="m³/s",
                status="online",
            )
            db.add(flow)
            db.flush()
            for index in range(25):
                db.add(
                    Measurement(
                        site_id=site.id,
                        station_id=flow.id,
                        metric="flow",
                        ts=now - timedelta(hours=24 - index),
                        value=5.0,
                        quality="ok",
                        source="pytest",
                    )
                )
        db.commit()
        return site.id


def test_areal_rainfall_thiessen_weights_and_grid(client, admin_headers):
    site_id = _make_hydrology_site()
    try:
        res = client.get(
            "/api/dashboard/areal-rainfall",
            params={"site_id": site_id, "hours": 24, "method": "thiessen"},
            headers=admin_headers,
        )
        assert res.status_code == 200, res.text
        data = res.json()
        assert data["available"] is True
        assert "泰森" in data["method_label"]
        assert data["fallback_reason"] is None
        weights = [row["weight"] for row in data["stations"]]
        assert abs(sum(weights) - 1.0) < 0.01
        assert all(weight > 0 for weight in weights)
        assert 10.0 <= data["mean_mm"] <= 30.0
        assert len(data["grid"]) == 24 * 24
        assert data["bbox"]["max_lon"] > data["bbox"]["min_lon"]
        assert data["window_totals"]["24h"] == data["mean_mm"]
    finally:
        _drop_site(site_id)


def test_areal_rainfall_uses_selected_window_not_longer_load(client, admin_headers):
    """6 小时窗口不能把装载到的 24 小时雨量当成面雨量。

    历史缺陷：站点累计用的是“装载窗口”（max(hours, 24)）的总量，
    hours=6 时面雨量显示 24 小时值，与“近 1/3 小时 0 mm”自相矛盾。
    """
    site_id = _make_hydrology_site()
    try:
        with SessionLocal() as db:
            now = platform_now().replace(microsecond=0)
            rain_ids = [
                station.id
                for station in db.scalars(
                    select(Station).where(Station.site_id == site_id, Station.metric == "rainfall")
                ).all()
            ]
            db.execute(delete(Measurement).where(Measurement.station_id.in_(rain_ids)))
            for station_id in rain_ids:
                db.add(
                    Measurement(
                        site_id=site_id,
                        station_id=station_id,
                        metric="rainfall",
                        ts=now - timedelta(hours=8),
                        value=6.0,
                        quality="ok",
                        source="pytest",
                    )
                )
            db.commit()

        short = client.get(
            "/api/dashboard/areal-rainfall",
            params={"site_id": site_id, "hours": 6},
            headers=admin_headers,
        ).json()
        assert short["available"] is True
        assert short["mean_mm"] is None
        assert short["window_empty"] is True
        assert "所选时段" in short["reason"]
        # 6 小时窗口内确实没有观测，但 24 小时窗口行仍要保留真实值
        assert short["window_totals"]["6h"] is None
        assert short["window_totals"]["24h"] == 6.0
        assert all(row["samples"] == 0 and row["no_data"] is True for row in short["stations"])

        long = client.get(
            "/api/dashboard/areal-rainfall",
            params={"site_id": site_id, "hours": 24},
            headers=admin_headers,
        ).json()
        assert long["mean_mm"] == 6.0
        assert long["window_empty"] is False
        assert all(row["samples"] == 1 and row["total_mm"] == 6.0 for row in long["stations"])
    finally:
        _drop_site(site_id)


def test_areal_rainfall_single_station_falls_back(client, admin_headers):
    site_id = _make_hydrology_site(rain_stations=1)
    try:
        res = client.get(
            "/api/dashboard/areal-rainfall",
            params={"site_id": site_id, "hours": 24, "method": "thiessen"},
            headers=admin_headers,
        )
        assert res.status_code == 200, res.text
        data = res.json()
        assert data["available"] is True
        assert data["method_label"] == "算术平均"
        assert data["fallback_reason"]
    finally:
        _drop_site(site_id)


def test_inflow_uses_measured_outflow(client, admin_headers):
    site_id = _make_hydrology_site()
    try:
        res = client.get(
            "/api/forecast/inflow",
            params={"site_id": site_id, "hours": 24},
            headers=admin_headers,
        )
        assert res.status_code == 200, res.text
        data = res.json()
        assert data["available"] is True
        assert "实测" in data["outflow_source"]
        assert data["outflow_station"] == "测试出库流量站"
        assert data["outflow_measured_intervals"] > 0
        assert data["outflow_compare"]["measured_mean_m3s"] == 5.0
        assert any(point["outflow_measured_m3s"] == 5.0 for point in data["points"])

        forecast_res = client.get(
            "/api/forecast/reservoir",
            params={"site_id": site_id, "hours": 24, "rain_mm": 0},
            headers=admin_headers,
        )
        assert forecast_res.status_code == 200, forecast_res.text
        assumptions = forecast_res.json()["assumptions"]
        assert "实测" in assumptions["outflow_source"]
        assert assumptions["outflow_measured_m3s"] == 5.0
    finally:
        _drop_site(site_id)


def test_hydrology_monthly_report(client, admin_headers, site_id):
    now = platform_now()
    res = client.get(
        "/api/reports/hydrology.html",
        params={"site_id": site_id, "year": now.year, "month": now.month},
        headers=admin_headers,
    )
    assert res.status_code == 200, res.text
    assert "水情月报" in res.text
    assert "纳雨能力" in res.text
    assert "预报与误差" in res.text
    assert "不是专业洪水预报" not in res.text

    docx = client.get(
        "/api/reports/hydrology.docx",
        params={"site_id": site_id, "year": now.year, "month": now.month},
        headers=admin_headers,
    )
    assert docx.status_code == 200, docx.text
    assert docx.content[:2] == b"PK"


def test_hydrology_briefing(client, admin_headers, site_id):
    res = client.get(
        "/api/reports/briefing.html",
        params={"site_id": site_id, "hours": 24},
        headers=admin_headers,
    )
    assert res.status_code == 200, res.text
    assert "值班一页纸" in res.text
    assert "值班结论" in res.text
    assert "五、值班与叫应" in res.text
    assert "六、调度与应急" in res.text
    assert "不得作为调度依据" not in res.text
    assert "签批" in res.text


def test_province_payload_contains_hydrology(client, site_id):
    with SessionLocal() as db:
        site = db.get(Site, site_id)
        payload = reporting.build_payload(db, site)
    assert payload["version"] == "1.1"
    hydrology = payload["hydrology"]
    assert hydrology["areal_rainfall"]["available"] is True
    assert hydrology["areal_rainfall"]["hours"] == 24
    assert "rainfall_forecast" in hydrology
    assert "forecast" in hydrology
    assert "accuracy" in hydrology
    assert "rain_capacity" in hydrology
    assert hydrology["disclaimer"] == ""


def test_weather_endpoint_reports_unconfigured(client, admin_headers, site_id):
    original = settings.weather_provider
    object.__setattr__(settings, "weather_provider", "none")
    try:
        res = client.get("/api/forecast/weather", params={"site_id": site_id}, headers=admin_headers)
        assert res.status_code == 200, res.text
        data = res.json()
        assert data["configured"] is False
        assert "未配置" in data["note"]
        assert data["provider"]["configured"] is False
    finally:
        object.__setattr__(settings, "weather_provider", original)
