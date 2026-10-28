"""自动预报任务：拉气象、算水位、留痕、同步预报预警。

由后台定时任务调用；手工接口仍保留，便于值班员立即重算。
任务失败只记录并跳过，不影响其他水库和主服务。
"""

from __future__ import annotations

from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import platform_now, settings
from ..models import ForecastRun, Site
from . import forecast, forecast_alerts, forecast_runs, rainfall_forecast, weather


def run_site_forecast(
    db: Session,
    site: Site,
    *,
    hours: int = 24,
    runoff_coeff: float = 0.55,
    outflow_m3s: float | None = None,
    auto_weather: bool | None = None,
    auto_warning: bool | None = None,
) -> dict:
    auto_weather = settings.weather_auto_fetch if auto_weather is None else auto_weather
    auto_warning = settings.forecast_auto_warning if auto_warning is None else auto_warning

    weather_result = None
    if auto_weather and weather.provider_info()["configured"]:
        try:
            weather_result = weather.fetch_and_store(db, site)
        except weather.WeatherError as exc:
            weather_result = {"error": str(exc)}

    profile, meta = rainfall_forecast.build_hourly_profile(db, site.id, hours)
    if profile is None:
        db.commit()
        return {
            "site_id": site.id,
            "skipped": "no_rainfall_forecast",
            "reason": meta.get("reason"),
            "weather": weather_result,
        }
    result = forecast.build_forecast(
        db,
        site,
        hours=hours,
        runoff_coeff=runoff_coeff,
        outflow_m3s=outflow_m3s,
        rain_profile=profile,
        rain_meta=meta,
    )
    if not result.get("configured"):
        db.commit()
        return {
            "site_id": site.id,
            "skipped": "no_water_series",
            "warning": result.get("warning"),
            "weather": weather_result,
        }

    last_run = db.scalars(
        select(ForecastRun)
        .where(ForecastRun.site_id == site.id)
        .order_by(ForecastRun.issued_at.desc(), ForecastRun.id.desc())
        .limit(1)
    ).first()
    recorded = False
    if last_run is None or platform_now() - last_run.issued_at >= timedelta(
        minutes=settings.forecast_run_min_interval_minutes
    ):
        forecast_runs.record_run(db, site, result, user_name="system")
        recorded = True

    alert = None
    if auto_warning:
        alert = forecast_alerts.sync_forecast_warning(db, site, result, meta, hours=hours)
    db.commit()
    return {
        "site_id": site.id,
        "recorded": recorded,
        "alert": alert,
        "summary": result["summary"],
        "rain_source": meta.get("source_short"),
        "is_demo": bool(meta.get("is_demo")),
        "weather": weather_result,
    }


def run_all_sites(db: Session, **kwargs) -> list[dict]:
    results: list[dict] = []
    for site in db.scalars(select(Site).order_by(Site.id)).all():
        try:
            results.append(run_site_forecast(db, site, **kwargs))
        except Exception as exc:  # 单个水库失败不能阻断其他水库
            db.rollback()
            results.append({"site_id": site.id, "error": str(exc)})
    return results
