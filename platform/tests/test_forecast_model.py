"""产汇流参数、率定曲线与预报精度指标。"""

from __future__ import annotations

import uuid
from datetime import timedelta

from sqlalchemy import delete

from app.config import platform_now
from app.db import SessionLocal
from app.models import (
    CapacityCurve,
    DischargeCurve,
    ForecastParameter,
    ForecastRun,
    Measurement,
    RainfallForecast,
    Site,
    Station,
    WeatherFetchStatus,
)
from app.services import runoff, weather
from app.services.capacity import seed_demo_capacity_curve


def _drop_site(site_id: int) -> None:
    with SessionLocal() as db:
        db.execute(delete(ForecastRun).where(ForecastRun.site_id == site_id))
        db.execute(delete(RainfallForecast).where(RainfallForecast.site_id == site_id))
        db.execute(delete(WeatherFetchStatus).where(WeatherFetchStatus.site_id == site_id))
        db.execute(delete(ForecastParameter).where(ForecastParameter.site_id == site_id))
        db.execute(delete(CapacityCurve).where(CapacityCurve.site_id == site_id))
        db.execute(delete(DischargeCurve).where(DischargeCurve.site_id == site_id))
        db.execute(delete(Measurement).where(Measurement.site_id == site_id))
        db.execute(delete(Station).where(Station.site_id == site_id))
        db.execute(delete(Site).where(Site.id == site_id))
        db.commit()


def _make_site(*, with_flow: bool = False, rain: bool = True) -> int:
    now = platform_now().replace(microsecond=0)
    code = f"PYTEST-MODEL-{uuid.uuid4().hex[:6]}"
    with SessionLocal() as db:
        site = Site(
            code=code,
            name="产汇流测试库",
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
            code=f"{code}-WL",
            name="测试水位站",
            type="water_level",
            metric="water_level",
            unit="m",
            status="online",
        )
        db.add(water)
        db.flush()
        for index in range(31 * 24):
            db.add(
                Measurement(
                    site_id=site.id,
                    station_id=water.id,
                    metric="water_level",
                    ts=now - timedelta(hours=31 * 24 - index),
                    value=round(183.9 + 0.0005 * index, 4),
                    quality="ok",
                    source="pytest",
                )
            )
        db.add(
            DischargeCurve(
                site_id=site.id,
                station_id=water.id,
                name="测试出库曲线",
                h0=183.0,
                a=2.0,
                b=1.5,
                min_level=183.0,
                max_level=188.0,
                calibrated=False,
            )
        )
        if rain:
            rain_station = Station(
                site_id=site.id,
                code=f"{code}-RG",
                name="测试雨量站",
                type="rainfall",
                metric="rainfall",
                unit="mm",
                status="online",
            )
            db.add(rain_station)
            db.flush()
            for index in range(30 * 24):
                hour = now - timedelta(hours=30 * 24 - index)
                value = 2.0 if 30 * 24 - 30 <= index < 30 * 24 - 24 else 0.0
                db.add(
                    Measurement(
                        site_id=site.id,
                        station_id=rain_station.id,
                        metric="rainfall",
                        ts=hour,
                        value=value,
                        quality="ok",
                        source="pytest",
                    )
                )
        if with_flow:
            flow = Station(
                site_id=site.id,
                code=f"{code}-Q",
                name="测试流量站",
                type="flow",
                metric="flow",
                unit="m³/s",
                status="online",
            )
            db.add(flow)
            db.flush()
            for index in range(31 * 24):
                db.add(
                    Measurement(
                        site_id=site.id,
                        station_id=flow.id,
                        metric="flow",
                        ts=now - timedelta(hours=31 * 24 - index),
                        value=1.5,
                        quality="ok",
                        source="pytest",
                    )
                )
        seed_demo_capacity_curve(db, site)
        db.commit()
        return site.id


def test_parameters_crud_and_role(client, admin_headers, viewer_headers):
    site_id = _make_site(rain=False)
    try:
        initial = client.get(
            "/api/forecast/parameters", params={"site_id": site_id}, headers=admin_headers
        )
        assert initial.status_code == 200, initial.text
        assert initial.json()["model"] == "linear"
        assert initial.json()["source"] == "default"

        payload = {
            "site_id": site_id,
            "model": "scs_cn",
            "runoff_coeff": 0.6,
            "curve_number": 84,
            "initial_abstraction_ratio": 0.2,
            "pa_max_mm": 70,
            "pa_decay_k": 0.92,
            "baseflow_m3s": 1.1,
            "note": "pytest 参数",
        }
        updated = client.put("/api/forecast/parameters", json=payload, headers=admin_headers)
        assert updated.status_code == 200, updated.text
        assert updated.json()["parameters"]["curve_number"] == 84
        assert updated.json()["parameters"]["calibrated"] is False

        forbidden = client.put("/api/forecast/parameters", json=payload, headers=viewer_headers)
        assert forbidden.status_code == 403
    finally:
        _drop_site(site_id)


def test_scs_runoff_uses_antecedent_moisture():
    dry = {
        "model": "scs_cn",
        "curve_number": 80,
        "initial_abstraction_ratio": 0.2,
        "pa_max_mm": 60,
        "pa_decay_k": 0.9,
    }
    wet = dict(dry)
    dry_runoff = runoff.scs_cumulative_runoff(40.0, 0.0, dry)
    wet_runoff = runoff.scs_cumulative_runoff(40.0, 55.0, wet)
    assert wet_runoff > dry_runoff > 0
    higher_cn = dict(dry, curve_number=90)
    assert runoff.scs_cumulative_runoff(40.0, 0.0, higher_cn) > dry_runoff

    profile = [0.0, 10.0, 20.0, 0.0]
    series = runoff.runoff_series(profile, dry, 0.0)
    assert len(series) == 4
    assert abs(sum(series) - runoff.scs_cumulative_runoff(30.0, 0.0, dry)) < 0.001


def test_forecast_uses_scs_parameters_and_pa(client, admin_headers):
    site_id = _make_site()
    try:
        client.put(
            "/api/forecast/parameters",
            headers=admin_headers,
            json={
                "site_id": site_id,
                "model": "scs_cn",
                "runoff_coeff": 0.55,
                "curve_number": 85,
                "initial_abstraction_ratio": 0.2,
                "pa_max_mm": 60,
                "pa_decay_k": 0.9,
                "baseflow_m3s": 0.0,
                "note": "",
            },
        )
        res = client.get(
            "/api/forecast/reservoir",
            params={"site_id": site_id, "hours": 24, "rain_mm": 30},
            headers=admin_headers,
        )
        assert res.status_code == 200, res.text
        body = res.json()
        assumptions = body["assumptions"]
        assert assumptions["runoff_model"] == "scs_cn"
        assert assumptions["curve_number"] == 85
        assert assumptions["pa_mm"] > 0
        assert assumptions["runoff_calibrated"] is False
        assert any("未率定" in warning for warning in body["warnings"])

        capacity = client.get(
            "/api/forecast/rain-capacity", params={"site_id": site_id}, headers=admin_headers
        ).json()
        assert capacity["runoff_model"] == "scs_cn"
        assert capacity["capacity_mm"] is not None
        assert capacity["capacity_mm"] > 0
    finally:
        _drop_site(site_id)


def test_discharge_curve_calibration_and_apply(client, admin_headers):
    site_id = _make_site(rain=False)
    try:
        points = [
            {"level": 184.2, "flow": 2.5},
            {"level": 184.6, "flow": 4.1},
            {"level": 185.0, "flow": 6.8},
            {"level": 185.4, "flow": 10.2},
            {"level": 185.8, "flow": 14.5},
            {"level": 186.2, "flow": 19.8},
        ]
        res = client.post(
            "/api/forecast/discharge-curve/calibrate",
            headers=admin_headers,
            json={"site_id": site_id, "points": points, "apply": True},
        )
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["available"] is True
        assert body["r2"] > 0.95
        assert body["applied"] is True
        assert body["curve"]["calibrated"] is True
        assert body["curve"]["r2"] > 0.95
        assert len(body["curve"]["points"]) == len(points)
    finally:
        _drop_site(site_id)


def test_capacity_curve_calibration_reports_difference(client, admin_headers):
    site_id = _make_site(rain=False)
    try:
        res = client.post(
            "/api/forecast/capacity-curve/calibrate",
            headers=admin_headers,
            json={
                "site_id": site_id,
                "points": [
                    {"level": 183.0, "storage_wan_m3": 900},
                    {"level": 184.0, "storage_wan_m3": 1050},
                    {"level": 185.0, "storage_wan_m3": 1150},
                ],
                "apply": True,
            },
        )
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["available"] is True
        assert body["comparison"]
        assert body["siltation_wan_m3"] is not None
        assert body["applied"] is True
        curve = client.get(
            "/api/forecast/capacity-curve", params={"site_id": site_id}, headers=admin_headers
        ).json()["curve"]
        assert curve["calibrated"] is True
        assert curve["source"] == "实测断面"
    finally:
        _drop_site(site_id)


def test_accuracy_reports_peak_nse_and_runoff_depth(client, admin_headers):
    site_id = _make_site(rain=False)
    try:
        now = platform_now().replace(microsecond=0)
        issued = now - timedelta(hours=26)
        with SessionLocal() as db:
            site = db.get(Site, site_id)
            station = db.scalars(
                Station.__table__.select()
                .with_only_columns(Station.id)
                .where(Station.site_id == site_id, Station.metric == "water_level")
            ).first()
            # 实测：从 184.00 起每小时 +0.01 m，覆盖整个预见期。
            db.execute(delete(Measurement).where(Measurement.station_id == station))
            for index in range(31 * 12):
                db.add(
                    Measurement(
                        site_id=site_id,
                        station_id=station,
                        metric="water_level",
                        ts=issued + timedelta(minutes=5 * index),
                        value=round(184.0 + 0.01 * (5 * index / 60), 4),
                        quality="ok",
                        source="pytest",
                    )
                )
            db.add(
                ForecastRun(
                    site_id=site_id,
                    issued_at=issued,
                    hours=24,
                    current_level=184.0,
                    rain_source="pytest",
                    rain_is_demo=False,
                    total_rain_mm=10.0,
                    predicted=[
                        {
                            "hour": hour + 1,
                            "ts": (issued + timedelta(hours=hour + 1)).isoformat(),
                            "level": round(184.0 + 0.01 * (hour + 1), 3),
                        }
                        for hour in range(24)
                    ],
                    model="pytest",
                    created_by="pytest",
                )
            )
            db.commit()
        res = client.get(
            "/api/forecast/accuracy",
            params={"site_id": site_id, "threshold_m": 0.05},
            headers=admin_headers,
        )
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["available"] is True
        run = body["runs"][0]
        assert run["complete"] is True
        assert run["peak_error_m"] is not None
        assert abs(run["peak_error_m"]) < 0.01
        assert run["peak_time_error_h"] is not None
        assert abs(run["peak_time_error_h"]) <= 1.0
        assert run["nse"] is not None and run["nse"] > 0.99
        assert run["qualified_rate"] == 1.0
        assert run["runoff_depth_error_mm"] is not None
        summary = body["summary"]
        assert summary["qualified_rate"] == 1.0
        assert summary["mean_abs_peak_error_m"] < 0.01
    finally:
        _drop_site(site_id)


def test_weather_grid_weights_and_meta():
    with SessionLocal() as db:
        site = db.get(Site, 1)
        grid, radius = weather._forecast_grid(site)
    assert len(grid) == 9
    assert abs(sum(weight for *_, weight in grid) - 1.0) < 1e-9
    assert radius >= 3.0


def test_weather_grid_marks_areal_forecast(client, admin_headers, monkeypatch):
    site_id = _make_site(rain=False)
    try:
        now = platform_now().replace(minute=0, second=0, microsecond=0)
        points = weather.ForecastPoints(
            [{"valid_at": now + timedelta(hours=hour), "mm": 1.0} for hour in range(1, 25)],
            {"grid_points": 9, "grid_radius_km": 3.0, "note": "9 个格网点面积加权"},
        )
        monkeypatch.setattr(weather, "fetch_open_meteo", lambda site: points)
        res = client.post(
            "/api/forecast/rainfall/fetch",
            params={"site_id": site_id, "force": True},
            headers=admin_headers,
        )
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["method"] == "areal"
        assert body["grid_points"] == 9
        data = client.get(
            "/api/forecast/rainfall", params={"site_id": site_id}, headers=admin_headers
        ).json()
        assert data["method_label"] == "面雨量"
    finally:
        _drop_site(site_id)
