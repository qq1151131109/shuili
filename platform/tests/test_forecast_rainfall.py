from __future__ import annotations

from datetime import timedelta

from sqlalchemy import delete

from app.config import platform_now
from app.db import SessionLocal
from app.models import Alarm, CapacityCurve, DischargeCurve, ForecastRun, Measurement, NotificationLog, RainfallForecast, Site, Station
from app.services import weather
from app.services.capacity import seed_demo_capacity_curve
from app.services.rainfall_forecast import seed_demo_forecast


def _points(start, values, interval_minutes: int = 60):
    return [
        {
            "valid_at": (start + timedelta(minutes=index * interval_minutes)).isoformat(),
            "mm": value,
            "interval_minutes": interval_minutes,
        }
        for index, value in enumerate(values)
    ]


def _import(client, headers, site_id, *, issued, values, source="import", note="pytest 预报"):
    payload = {
        "site_id": site_id,
        "issued_at": issued.isoformat(),
        "source": source,
        "method": "areal",
        "note": note,
        "points": _points(issued, values),
    }
    return client.post("/api/forecast/rainfall", json=payload, headers=headers)


def _make_flat_site(level: float = 184.0) -> int:
    """独立测试库：当前水位平稳，避免其他用例写入的观测影响阈值判断。"""
    now = platform_now()
    with SessionLocal() as db:
        site = Site(
            code="PYTEST-FC",
            name="预报测试库",
            region="测试",
            reservoir_type="small2",
            total_capacity=1200.0,
            normal_level=185.0,
            flood_limit_level=185.0,
            crest_elevation=188.0,
            dead_level=175.0,
            surface_area_km2=0.42,
            catchment_area_km2=18.5,
        )
        db.add(site)
        db.flush()
        station = Station(
            site_id=site.id,
            code="PYTEST-WL",
            name="预报测试水位站",
            type="water_level",
            metric="water_level",
            unit="m",
        )
        db.add(station)
        db.flush()
        for index in range(37):
            db.add(
                Measurement(
                    site_id=site.id,
                    station_id=station.id,
                    metric="water_level",
                    ts=now - timedelta(minutes=10 * index),
                    value=level,
                    quality="ok",
                    source="pytest",
                )
            )
        seed_demo_capacity_curve(db, site)
        db.commit()
        return site.id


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


def test_demo_forecast_is_available_and_labeled(client, admin_headers, site_id):
    res = client.get(
        "/api/forecast/rainfall",
        params={"site_id": site_id, "hours": 48},
        headers=admin_headers,
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["available"] is True, body
    assert body["source"] == "demo"
    assert body["is_demo"] is True
    assert "演示预报" in body["source_label"]
    assert len(body["points"]) >= 24
    assert body["totals"]["24h"] >= 24.0
    assert body["total_mm"] > 0


def test_import_forecast_drives_water_level_and_forecast_warning(client, admin_headers):
    """导入预报 -> 用预报雨量算水位 -> 生成并更新预报预警。"""
    test_site = _make_flat_site()
    try:
        now = platform_now()
        # 从当前时刻开始发布，避免“本小时已过去的部分”让累计雨量出现小数误差。
        issued = now.replace(microsecond=0)
        res = _import(client, admin_headers, test_site, issued=issued, values=[10.0] * 12)
        assert res.status_code == 201, res.text
        assert res.json()["imported"] == 12

        res = client.get(
            "/api/forecast/rainfall",
            params={"site_id": test_site, "hours": 24},
            headers=admin_headers,
        )
        body = res.json()
        assert body["available"] is True, body
        assert body["source"] == "import"
        assert body["source_label"] == "外部导入预报"
        assert body["is_demo"] is False
        assert abs(body["totals"]["12h"] - 120.0) < 1.0

        res = client.get(
            "/api/forecast/reservoir",
            params={"site_id": test_site, "hours": 24, "use_forecast_rain": True},
            headers=admin_headers,
        )
        result = res.json()
        assert result["configured"] is True, result
        assert result["assumptions"]["rain_source"] == "外部导入预报"
        assert abs(result["assumptions"]["rain_total_mm"] - 120.0) < 1.0
        assert result["summary"]["max_level"] > result["thresholds"]["flood_limit_level"]

        res = client.post(
            "/api/forecast/warning",
            params={"site_id": test_site, "hours": 24},
            headers=admin_headers,
        )
        assert res.status_code == 200, res.text
        warning = res.json()
        assert warning["created"] is True, warning
        assert warning["level"] in (1, 2)
        assert warning["projected_value"] is not None
        assert "外部导入预报" in warning["message"]
        alarm_id = warning["alarm_id"]

        alarms = client.get(
            "/api/alarms",
            params={"site_id": test_site, "status": "open", "limit": 1000},
            headers=admin_headers,
        ).json()
        match = [alarm for alarm in alarms if alarm["id"] == alarm_id]
        assert match, "预报预警应进入统一预警列表"
        assert match[0]["trigger_kind"] == "forecast-rainfall"
        assert match[0]["projected_value"] is not None

        # 同一份预报再次生成：更新而不是重复创建
        res = client.post(
            "/api/forecast/warning",
            params={"site_id": test_site, "hours": 24},
            headers=admin_headers,
        )
        assert res.status_code == 200, res.text
        again = res.json()
        assert again["created"] is False and again["updated"] is True
        assert again["alarm_id"] == alarm_id
        alarms = client.get(
            "/api/alarms",
            params={"site_id": test_site, "status": "open", "limit": 1000},
            headers=admin_headers,
        ).json()
        assert len([alarm for alarm in alarms if alarm["id"] == alarm_id]) == 1
    finally:
        _drop_site(test_site)

def test_dry_forecast_closes_previous_warning(client, admin_headers):
    """当前水位低于汛限时，改报无雨并加大出库，原预报预警应自动关闭。"""
    test_site = _make_flat_site()
    try:
        now = platform_now().replace(microsecond=0)
        res = _import(client, admin_headers, test_site, issued=now, values=[10.0] * 12)
        assert res.status_code == 201, res.text
        res = client.post(
            "/api/forecast/warning",
            params={"site_id": test_site, "hours": 24},
            headers=admin_headers,
        )
        assert res.status_code == 200, res.text
        created = res.json()
        assert created["created"] is True, created
        alarm_id = created["alarm_id"]

        dry_issued = now + timedelta(minutes=1)
        res = _import(client, admin_headers, test_site, issued=dry_issued, values=[0.0] * 12, note="pytest 无雨预报")
        assert res.status_code == 201, res.text
        res = client.post(
            "/api/forecast/warning",
            params={"site_id": test_site, "hours": 24, "outflow_m3s": 50},
            headers=admin_headers,
        )
        assert res.status_code == 200, res.text
        closed = res.json()
        assert closed["created"] is False and closed["closed"] is True, closed
        assert closed["alarm_id"] == alarm_id

        alarms = client.get(
            "/api/alarms",
            params={"site_id": test_site, "status": "closed", "limit": 100},
            headers=admin_headers,
        ).json()
        assert any(alarm["id"] == alarm_id for alarm in alarms)
    finally:
        _drop_site(test_site)


def test_forecast_rainfall_rejects_mixed_inputs(client, admin_headers, site_id):
    res = client.get(
        "/api/forecast/reservoir",
        params={"site_id": site_id, "hours": 24, "use_forecast_rain": True, "rain_mm": 30},
        headers=admin_headers,
    )
    assert res.status_code == 422


def test_forecast_import_validates_points(client, admin_headers, site_id):
    now = platform_now()
    res = client.post(
        "/api/forecast/rainfall",
        json={"site_id": site_id, "points": []},
        headers=admin_headers,
    )
    assert res.status_code == 422
    res = client.post(
        "/api/forecast/rainfall",
        json={
            "site_id": site_id,
            "points": [{"valid_at": now.isoformat(), "mm": -1}],
        },
        headers=admin_headers,
    )
    assert res.status_code == 422


def test_viewer_cannot_import_forecast(client, viewer_headers, site_id):
    now = platform_now()
    res = _import(client, viewer_headers, site_id, issued=now, values=[1.0])
    assert res.status_code == 403


def test_capacity_curve_and_rain_capacity(client, admin_headers):
    test_site = _make_flat_site()
    try:
        res = client.get("/api/forecast/capacity-curve", params={"site_id": test_site}, headers=admin_headers)
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["available"] is True
        assert len(body["curve"]["points"]) >= 2
        assert body["rain_capacity"]["capacity_mm"] > 0

        res = client.put(
            "/api/forecast/capacity-curve",
            json={
                "site_id": test_site,
                "name": "pytest 曲线",
                "calibrated": True,
                "source": "test",
                "points": [
                    {"level": 175.0, "storage_wan_m3": 0.0},
                    {"level": 188.0, "storage_wan_m3": 2000.0},
                ],
            },
            headers=admin_headers,
        )
        assert res.status_code == 200, res.text
        body = client.get("/api/forecast/capacity-curve", params={"site_id": test_site}, headers=admin_headers).json()
        assert body["curve"]["calibrated"] is True
        assert len(body["curve"]["points"]) == 2

        res = client.get("/api/forecast/rain-capacity", params={"site_id": test_site, "runoff_coeff": 0.55}, headers=admin_headers)
        assert res.status_code == 200, res.text
        assert res.json()["method"] == "库容曲线"
    finally:
        _drop_site(test_site)


def test_inflow_reverse_and_reverse_target(client, admin_headers, site_id):
    res = client.get("/api/forecast/inflow", params={"site_id": site_id, "hours": 24}, headers=admin_headers)
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["available"] is True, body
    assert body["summary"]["samples"] > 0
    assert len(body["points"]) > 10
    assert "库容曲线" in body["storage_model"]

    res = client.post(
        "/api/forecast/reverse",
        params={"site_id": site_id, "target_level": 184.5, "hours": 12, "rain_mm": 30},
        headers=admin_headers,
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["available"] is True, body
    assert body["average_outflow_m3s"] >= 0


def test_forecast_run_and_accuracy(client, admin_headers):
    test_site = _make_flat_site()
    try:
        now = platform_now().replace(microsecond=0)
        res = _import(client, admin_headers, test_site, issued=now, values=[5.0] * 12)
        assert res.status_code == 201, res.text
        res = client.post("/api/forecast/run", params={"site_id": test_site, "hours": 24}, headers=admin_headers)
        assert res.status_code == 201, res.text
        run_id = res.json()["run_id"]

        runs = client.get("/api/forecast/runs", params={"site_id": test_site}, headers=admin_headers).json()["runs"]
        assert any(run["id"] == run_id for run in runs)

        accuracy = client.get("/api/forecast/accuracy", params={"site_id": test_site}, headers=admin_headers).json()
        assert any(run["id"] == run_id for run in accuracy["runs"])
        assert "note" in accuracy
    finally:
        _drop_site(test_site)


def test_discharge_curve_put(client, admin_headers):
    test_site = _make_flat_site()
    try:
        res = client.get("/api/forecast/discharge-curve", params={"site_id": test_site}, headers=admin_headers)
        assert res.status_code == 200, res.text
        assert res.json()["available"] is False

        res = client.put(
            "/api/forecast/discharge-curve",
            json={
                "site_id": test_site,
                "h0": 183.5,
                "a": 2.0,
                "b": 1.5,
                "calibrated": True,
                "note": "pytest 曲线",
            },
            headers=admin_headers,
        )
        assert res.status_code == 200, res.text
        body = client.get("/api/forecast/discharge-curve", params={"site_id": test_site}, headers=admin_headers).json()
        assert body["available"] is True
        assert body["curve"]["calibrated"] is True
    finally:
        _drop_site(test_site)


def test_alarm_trigger_kind_filter(client, admin_headers, site_id):
    res = client.get(
        "/api/alarms",
        params={"site_id": site_id, "trigger_kind": "forecast-rainfall", "limit": 100},
        headers=admin_headers,
    )
    assert res.status_code == 200, res.text
    assert all(alarm["trigger_kind"] == "forecast-rainfall" for alarm in res.json())


def test_weather_fetch_stores_open_meteo_forecast(client, admin_headers, site_id, monkeypatch):
    now = platform_now().replace(minute=0, second=0, microsecond=0)
    points = [{"valid_at": now + timedelta(hours=index), "mm": 1.0} for index in range(1, 25)]
    monkeypatch.setattr(weather, "fetch_open_meteo", lambda site: points)

    res = client.post(
        "/api/forecast/rainfall/fetch",
        params={"site_id": site_id, "force": True},
        headers=admin_headers,
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["fetched"] is True
    assert body["provider"] == "open-meteo"
    assert body["total_mm"] == 24.0

    data = client.get("/api/forecast/rainfall", params={"site_id": site_id}, headers=admin_headers).json()
    assert data["available"] is True
    assert data["source"] == "open-meteo"
    assert data["is_demo"] is False
    assert "Open-Meteo" in data["source_label"]
    assert data["provider"]["configured"] is True
    assert data["weather_status"]["available"] is True
    assert data["weather_status"]["consecutive_failures"] == 0
    assert len(data["points"]) >= 24

    cached = client.post(
        "/api/forecast/rainfall/fetch",
        params={"site_id": site_id},
        headers=admin_headers,
    )
    assert cached.status_code == 200, cached.text
    assert cached.json()["cached"] is True


def test_weather_fetch_failure_is_explicit(client, admin_headers, site_id, monkeypatch):
    def fail(site):
        raise weather.WeatherError("上游超时")

    monkeypatch.setattr(weather, "fetch_open_meteo", fail)
    res = client.post(
        "/api/forecast/rainfall/fetch",
        params={"site_id": site_id, "force": True},
        headers=admin_headers,
    )
    assert res.status_code == 502
    assert "上游超时" in res.json()["detail"]
    status = client.get("/api/forecast/rainfall", params={"site_id": site_id}, headers=admin_headers).json()["weather_status"]
    assert status["consecutive_failures"] >= 1
    assert "上游超时" in status["last_error"]


def test_viewer_cannot_fetch_weather(client, viewer_headers, site_id):
    res = client.post("/api/forecast/rainfall/fetch", params={"site_id": site_id}, headers=viewer_headers)
    assert res.status_code == 403


def test_demo_seed_does_not_override_external_forecast(client, admin_headers, site_id, monkeypatch):
    now = platform_now().replace(minute=0, second=0, microsecond=0)
    monkeypatch.setattr(
        weather,
        "fetch_open_meteo",
        lambda site: [{"valid_at": now + timedelta(hours=1), "mm": 2.0}],
    )
    res = client.post(
        "/api/forecast/rainfall/fetch",
        params={"site_id": site_id, "force": True},
        headers=admin_headers,
    )
    assert res.status_code == 200, res.text

    with SessionLocal() as db:
        site = db.get(Site, site_id)
        assert seed_demo_forecast(db, site, force=False) == 0
        db.commit()

    data = client.get("/api/forecast/rainfall", params={"site_id": site_id}, headers=admin_headers).json()
    assert data["source"] == "open-meteo"
