from __future__ import annotations

from datetime import datetime, timedelta
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.api.core import router
from app.config import platform_now
from app.db import Base, get_db
from app.models import Measurement, Site, Station, User
from app.security import get_current_user


@pytest.fixture
def dashboard():
    """独立内存库和实际 core 路由，不改共享演示数据或其他用例的权限。"""
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        actor = User(username="rainfall-viewer", role="admin", site_ids=[])
        app = FastAPI()
        app.include_router(router)
        app.dependency_overrides[get_db] = lambda: db
        app.dependency_overrides[get_current_user] = lambda: actor
        with TestClient(app) as client:
            yield db, actor, client
    engine.dispose()


def _site(db: Session) -> Site:
    site = Site(code=f"RAIN-{uuid4().hex}", name="面雨量回归水库")
    db.add(site)
    db.flush()
    return site


def _station(db: Session, site: Site, *, metric="rainfall") -> Station:
    station = Station(site_id=site.id, code=uuid4().hex, name="回归测站", metric=metric, unit="mm")
    db.add(station)
    db.flush()
    return station


def _sample(db: Session, station: Station, value: float, *, hours=1, quality="ok", metric="rainfall"):
    db.add(Measurement(
        site_id=station.site_id, station_id=station.id, metric=metric,
        ts=platform_now() - timedelta(hours=hours), value=value, quality=quality,
    ))


def _overview(client: TestClient, site_id: int | None = None) -> dict:
    response = client.get("/api/dashboard/overview", params={} if site_id is None else {"site_id": site_id})
    assert response.status_code == 200, response.text
    return response.json()


def _multi(client: TestClient) -> list[dict]:
    response = client.get("/api/dashboard/multi-site")
    assert response.status_code == 200, response.text
    return response.json()["sites"]


def _assert_rain(body: dict, value: float | None, active: int, site_id: int | None):
    assert body["rainfall_24h"] == value
    assert body["rainfall_24h_method"] == "arithmetic"
    assert body["rainfall_24h_active_stations"] == active
    assert body["rainfall_24h_site_id"] == site_id
    assert (body["rainfall_24h_reason"] is None) == (value is not None)


def test_overview_and_multi_site_match_arithmetic_areal_mean(dashboard):
    db, _, client = dashboard
    site = _site(db)
    for total in (18.3, 26.8, 21.2):
        station = _station(db, site)
        # 每站先累计再等权平均，不按样本个数加权。
        _sample(db, station, total - 3.0)
        _sample(db, station, 3.0, hours=2)
    db.commit()

    areal = client.get("/api/dashboard/areal-rainfall", params={"site_id": site.id, "method": "arithmetic"}).json()
    assert areal["mean_mm"] == 22.1
    assert areal["active_stations"] == 3
    for body in (_overview(client, site.id), _overview(client), _multi(client)[0]):
        _assert_rain(body, areal["mean_mm"], areal["active_stations"], site.id)


def test_only_valid_stations_participate_and_station_sums_are_not_sample_means(dashboard):
    db, _, client = dashboard
    site = _site(db)
    rain = _station(db, site)
    _sample(db, rain, 8)
    _sample(db, rain, 12, hours=2)
    zero = _station(db, site)
    _sample(db, zero, 0)
    _station(db, site)  # 完全无观测不能充作零值站。
    stale = _station(db, site)
    _sample(db, stale, 1000, hours=25)
    suspect = _station(db, site)
    _sample(db, suspect, 1000, quality="suspect")
    bad = _station(db, site)
    _sample(db, bad, 1000, quality="bad")
    water = _station(db, site, metric="water_level")
    _sample(db, water, 1000)  # 非雨量站不能改变面雨量，与 areal 的站点筛选一致。
    db.commit()

    areal = client.get("/api/dashboard/areal-rainfall", params={"site_id": site.id}).json()
    assert areal["mean_mm"] == 10
    for body in (_overview(client, site.id), _multi(client)[0]):
        _assert_rain(body, areal["mean_mm"], 2, site.id)


@pytest.mark.parametrize("observations, expected, active", [
    ("no_station", None, 0),
    ("no_samples", None, 0),
    ("invalid_only", None, 0),
    ("zero", 0.0, 1),
])
def test_no_rainfall_data_is_distinct_from_observed_zero(dashboard, observations, expected, active):
    db, _, client = dashboard
    site = _site(db)
    if observations != "no_station":
        station = _station(db, site)
        if observations == "invalid_only":
            _sample(db, station, 9, quality="bad")
            _sample(db, station, 8, hours=2, quality="suspect")
        elif observations == "zero":
            _sample(db, station, 0)
    db.commit()
    for body in (_overview(client, site.id), _overview(client), _multi(client)[0]):
        _assert_rain(body, expected, active, site.id)


def test_global_and_multi_site_respect_visible_scope_and_never_mix_reservoirs(dashboard):
    db, actor, client = dashboard
    first = _site(db)
    second = _site(db)
    _sample(db, _station(db, first), 18.3)
    _sample(db, _station(db, second), 900)
    db.commit()
    actor.role = "viewer"
    actor.site_ids = [first.id]

    _assert_rain(_overview(client), 18.3, 1, first.id)
    assert _overview(client)["site_count"] == 1
    rows = _multi(client)
    assert [row["site_id"] for row in rows] == [first.id]
    _assert_rain(rows[0], 18.3, 1, first.id)
    for route in ("overview", "areal-rainfall"):
        assert client.get(f"/api/dashboard/{route}", params={"site_id": second.id}).status_code == 403

    actor.site_ids = [first.id, second.id]
    body = _overview(client)
    _assert_rain(body, None, 0, None)
    assert "不跨库汇总" in body["rainfall_24h_reason"]
    assert [row["rainfall_24h"] for row in _multi(client)] == [18.3, 900]

    actor.role = "admin"
    _assert_rain(_overview(client), None, 0, None)
    _assert_rain(_overview(client, second.id), 900, 1, second.id)


def test_no_visible_sites_returns_no_rainfall_even_when_other_sites_have_data(dashboard):
    db, actor, client = dashboard
    site = _site(db)
    _sample(db, _station(db, site), 99)
    db.commit()
    actor.role = "viewer"
    actor.site_ids = []
    body = _overview(client)
    _assert_rain(body, None, 0, None)
    assert body["site_count"] == 0
    assert "没有可见水库" in body["rainfall_24h_reason"]
    assert _multi(client) == []
    assert client.get("/api/dashboard/overview", params={"site_id": site.id}).status_code == 403


def test_global_overview_on_empty_database_is_nullable(dashboard):
    _, _, client = dashboard
    body = _overview(client)
    _assert_rain(body, None, 0, None)
    assert body["site_count"] == 0
    assert _multi(client) == []


def test_areal_and_dashboards_do_not_mix_metrics_from_one_rain_station(dashboard):
    db, _, client = dashboard
    site = _site(db)
    rain = _station(db, site)
    _sample(db, rain, 18.3)
    _sample(db, rain, 185.6, metric="water_level")
    _sample(db, rain, 99, metric="rainfall_1h")
    other_only = _station(db, site)
    _sample(db, other_only, 190, metric="water_level")
    db.commit()
    for method in ("arithmetic", "thiessen"):
        response = client.get("/api/dashboard/areal-rainfall", params={"site_id": site.id, "method": method})
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["mean_mm"] == 18.3
        assert body["window_totals"]["24h"] == 18.3
        assert body["active_stations"] == 1
        assert body["stations"][1]["no_data"] is True
    for body in (_overview(client, site.id), _multi(client)[0]):
        _assert_rain(body, 18.3, 1, site.id)


def _series(client, station_id, **params):
    response = client.get("/api/dashboard/timeseries", params={"station_id": station_id, **params})
    assert response.status_code == 200, response.text
    return response.json()


def test_timeseries_full_window_metadata_is_independent_of_limit_and_metric(dashboard):
    db, _, client = dashboard
    site = _site(db)
    rain = _station(db, site)
    other = _station(db, site)
    start = datetime(2026, 10, 1)
    end = start + timedelta(hours=5)
    for index in range(6):
        db.add(Measurement(site_id=site.id, station_id=rain.id, metric="rainfall",
                           ts=start + timedelta(hours=index), value=index + 1, quality="ok", source="regression"))
    # 同站不同指标、不同站、窗外样本均不能污染统计。
    for station, metric, ts, value in (
        (rain, "water_level", end, 190), (other, "rainfall", end, 999),
        (rain, "rainfall", start - timedelta(seconds=1), 999),
        (rain, "rainfall", end + timedelta(seconds=1), 999),
    ):
        db.add(Measurement(site_id=site.id, station_id=station.id, metric=metric, ts=ts, value=value, quality="ok"))
    db.commit()
    params = {"start": start.isoformat(), "end": end.isoformat()}
    limited = _series(client, rain.id, limit=2, **params)
    assert limited["sample_count"] == 6
    assert limited["truncated"] is True
    assert limited["window_total"] == 21
    assert limited["window_start"] == start.isoformat()
    assert limited["window_end"] == end.isoformat()
    assert limited["points"] == [
        {"ts": (start + timedelta(hours=4)).isoformat(), "value": 5, "source": "regression"},
        {"ts": end.isoformat(), "value": 6, "source": "regression"},
    ]
    full = _series(client, rain.id, limit=10, **params)
    assert full["sample_count"] == 6
    assert full["truncated"] is False
    assert full["window_total"] == limited["window_total"]
    water = _series(client, rain.id, metric="water_level", **params)
    assert water["sample_count"] == 1
    assert water["window_total"] is None
    assert water["points"][0]["value"] == 190
    assert water["unit"] == "m"
    assert water["truncated"] is False


def test_timeseries_quality_filter_preserves_latest_raw_limit_and_reports_omitted_valid_points(dashboard):
    db, _, client = dashboard
    site = _site(db)
    rain = _station(db, site)
    start = datetime(2026, 10, 1)
    for index, (value, quality) in enumerate(((2, "ok"), (3, "ok"), (999, "suspect"), (999, "bad"))):
        db.add(Measurement(site_id=site.id, station_id=rain.id, metric="rainfall",
                           ts=start + timedelta(hours=index), value=value, quality=quality))
    db.commit()
    params = {"start": start.isoformat(), "end": (start + timedelta(hours=4)).isoformat()}
    # 保留先取最新N条再剔除异常的行为，最新两条均异常时points为空但窗口仍有有效数据。
    limited = _series(client, rain.id, limit=2, **params)
    assert limited["points"] == []
    assert limited["sample_count"] == 2
    assert limited["window_total"] == 5
    assert limited["truncated"] is True
    full = _series(client, rain.id, limit=4, **params)
    assert [point["value"] for point in full["points"]] == [2, 3]
    assert full["sample_count"] == 2
    assert full["window_total"] == 5
    assert full["truncated"] is False


@pytest.mark.parametrize("kind,total,count", [("none", None, 0), ("bad", None, 0), ("zero", 0, 1)])
def test_timeseries_distinguishes_missing_rain_from_zero(dashboard, kind, total, count):
    db, _, client = dashboard
    site = _site(db)
    station = _station(db, site)
    if kind != "none":
        _sample(db, station, 0 if kind == "zero" else 999, quality="ok" if kind == "zero" else "bad")
    db.commit()
    result = _series(client, station.id)
    assert result["window_total"] == total
    assert result["sample_count"] == count
    assert len(result["points"]) == count
    assert result["truncated"] is False
    assert datetime.fromisoformat(result["window_end"]) - datetime.fromisoformat(result["window_start"]) == timedelta(days=7)


def test_timeseries_keeps_permission_checks(dashboard):
    db, actor, client = dashboard
    site = _site(db)
    station = _station(db, site)
    _sample(db, station, 8)
    db.commit()
    actor.role = "viewer"
    actor.site_ids = []
    assert client.get("/api/dashboard/timeseries", params={"station_id": station.id}).status_code == 403
    actor.site_ids = [site.id]
    assert _series(client, station.id)["window_total"] == 8
    assert client.get("/api/dashboard/timeseries", params={"station_id": station.id + 100}).status_code == 404
