from __future__ import annotations

from datetime import timedelta

from sqlalchemy import delete, select

from app.config import platform_now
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
from app.services import forecast_jobs
from app.services.capacity import seed_demo_capacity_curve


def _make_flat_site(level: float = 184.0) -> int:
    now = platform_now()
    with SessionLocal() as db:
        site = Site(
            code="PYTEST-JOB",
            name="自动预报测试库",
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
            code="PYTEST-JOB-WL",
            name="自动预报测试水位站",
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


def _insert_forecast(db, site: Site, total_mm: float = 120.0) -> None:
    issued = platform_now().replace(microsecond=0)
    for hour in range(12):
        db.add(
            RainfallForecast(
                site_id=site.id,
                issued_at=issued,
                valid_at=issued + timedelta(hours=hour),
                interval_minutes=60,
                mm=round(total_mm / 12, 2),
                source="pytest",
                method="areal",
                is_demo=False,
                note="pytest 自动预报",
                created_by="pytest",
            )
        )
    db.commit()


def test_forecast_job_records_run_and_syncs_warning(client):
    site_id = _make_flat_site()
    try:
        with SessionLocal() as db:
            site = db.get(Site, site_id)
            _insert_forecast(db, site)
            first = forecast_jobs.run_site_forecast(db, site, auto_weather=False)
            assert first["recorded"] is True, first
            assert first["alert"]["created"] is True, first
            second = forecast_jobs.run_site_forecast(db, site, auto_weather=False)
            assert second["recorded"] is False, second
            assert second["alert"]["updated"] is True, second
            runs = list(db.scalars(select(ForecastRun).where(ForecastRun.site_id == site.id)).all())
            assert len(runs) == 1
            alarms = list(
                db.scalars(
                    select(Alarm).where(
                        Alarm.site_id == site.id,
                        Alarm.trigger_kind == "forecast-rainfall",
                        Alarm.status == "open",
                    )
                ).all()
            )
            assert len(alarms) == 1
    finally:
        _drop_site(site_id)


def test_forecast_job_skips_without_rainfall_forecast(client):
    site_id = _make_flat_site()
    try:
        with SessionLocal() as db:
            site = db.get(Site, site_id)
            result = forecast_jobs.run_site_forecast(db, site, auto_weather=False)
            assert result["skipped"] == "no_rainfall_forecast", result
            assert not db.scalars(select(ForecastRun).where(ForecastRun.site_id == site.id)).all()
    finally:
        _drop_site(site_id)
