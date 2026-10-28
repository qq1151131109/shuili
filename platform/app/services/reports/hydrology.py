"""水情月报：雨情、水情、预报误差与纳雨能力。

月报只汇总平台已落库的观测、预报留痕和估算结果；预报部分明确标注模型与
数据来源，不能作为调度依据，也不替代水文部门正式预报成果。
"""

from __future__ import annotations

import base64
from collections import defaultdict
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from ...config import platform_now
from ...models import Alarm, ForecastRun, Measurement, Site, Station
from .. import capacity, forecast_runs
from .common import _chart_png, _daily_values, _month_bounds
from .templates import HYDROLOGY_TEMPLATE

WATER_METRICS = {"water_level", "water_level_up", "water_level_down"}
DISCLAIMER = (
    "预报成果由平台简化水量平衡模型计算，不是专业洪水预报，不得作为调度依据，"
    "不得以水文机构名义对外发布。"
)


def _hydrology_context(db: Session, site: Site, year: int, month: int) -> dict:
    start, end = _month_bounds(year, month)
    now = platform_now()
    effective_end = min(end, now)
    generated_at = now.strftime("%Y-%m-%d %H:%M")
    stations = list(
        db.scalars(select(Station).where(Station.site_id == site.id).order_by(Station.id)).all()
    )
    water_stations = [station for station in stations if station.metric in WATER_METRICS]
    rain_stations = [station for station in stations if station.metric == "rainfall"]

    water_rows = []
    for station in water_stations:
        values = [
            row.value
            for row in db.scalars(
                select(Measurement)
                .where(
                    Measurement.station_id == station.id,
                    Measurement.metric == station.metric,
                    Measurement.ts >= start,
                    Measurement.ts <= effective_end,
                    Measurement.quality == "ok",
                )
                .order_by(Measurement.ts)
            ).all()
        ]
        if not values:
            continue
        water_rows.append(
            {
                "name": station.name,
                "min": round(min(values), 3),
                "max": round(max(values), 3),
                "avg": round(sum(values) / len(values), 3),
                "last": round(values[-1], 3),
                "count": len(values),
            }
        )

    water_chart_rows: list[tuple[str, float]] = []
    if water_stations:
        grouped = _daily_values(db, water_stations[0].id, water_stations[0].metric, start, effective_end)
        water_chart_rows = [
            (day.isoformat(), round(sum(values) / len(values), 2))
            for day, values in sorted(grouped.items())
        ]

    rain_rows = []
    daily_by_station: dict = defaultdict(list)
    for station in rain_stations:
        grouped = _daily_values(db, station.id, station.metric, start, effective_end)
        totals = {day: sum(values) for day, values in grouped.items()}
        if not totals:
            continue
        total_mm = round(sum(totals.values()), 1)
        rain_rows.append(
            {
                "name": station.name,
                "total_mm": total_mm,
                "max_daily_mm": round(max(totals.values()), 1),
                "rain_days": sum(1 for value in totals.values() if value >= 0.1),
                "max_day": max(totals, key=totals.get).isoformat(),
                "samples": sum(len(values) for values in grouped.values()),
            }
        )
        for day, value in totals.items():
            daily_by_station[day].append(value)
    daily_rain_rows = [
        (day.isoformat(), round(sum(values) / len(values), 1))
        for day, values in sorted(daily_by_station.items())
    ]
    areal_total = round(sum(row["total_mm"] for row in rain_rows) / len(rain_rows), 1) if rain_rows else None
    max_daily = max((row["max_daily_mm"] for row in rain_rows), default=None)

    curve = capacity.curve_for_site(db, site.id)
    current_level = water_rows[0]["last"] if water_rows else None
    current_storage = capacity.storage_at(curve, current_level) if current_level is not None else None
    storage_pct = (
        round(current_storage / site.total_capacity * 100, 1)
        if current_storage is not None and site.total_capacity
        else None
    )

    runs = list(
        db.scalars(
            select(ForecastRun)
            .where(
                ForecastRun.site_id == site.id,
                ForecastRun.issued_at >= start,
                ForecastRun.issued_at <= effective_end,
            )
            .order_by(ForecastRun.issued_at.desc(), ForecastRun.id.desc())
        ).all()
    )
    run_rows = []
    for run in runs[:20]:
        predicted = run.predicted or []
        peak = max(
            (point for point in predicted if isinstance(point.get("level"), (int, float))),
            key=lambda point: point["level"],
            default=None,
        )
        run_rows.append(
            {
                "issued_at": run.issued_at.strftime("%m-%d %H:%M"),
                "hours": run.hours,
                "rain_source": run.rain_source or "-",
                "rain_is_demo": run.rain_is_demo,
                "total_rain_mm": round(run.total_rain_mm or 0, 1),
                "current_level": round(run.current_level or 0, 2),
                "peak_level": round(peak["level"], 3) if peak else None,
                "peak_ts": datetime.fromisoformat(peak["ts"]).strftime("%m-%d %H:%M") if peak and peak.get("ts") else "-",
            }
        )

    accuracy = forecast_runs.accuracy(db, site.id, limit=50)
    month_accuracy = [
        row
        for row in accuracy.get("runs", [])
        if row.get("mae_m") is not None
        and start <= datetime.fromisoformat(row["issued_at"]) <= effective_end
    ]
    accuracy_summary = None
    if month_accuracy:
        weights = [max(1, int(row.get("matched") or 1)) for row in month_accuracy]
        weight_sum = sum(weights)
        accuracy_summary = {
            "runs": len(month_accuracy),
            "mae_m": round(sum(row["mae_m"] * weight for row, weight in zip(month_accuracy, weights)) / weight_sum, 3),
            "rmse_m": round(sum(row["rmse_m"] * weight for row, weight in zip(month_accuracy, weights)) / weight_sum, 3),
            "bias_m": round(sum(row["bias_m"] * weight for row, weight in zip(month_accuracy, weights)) / weight_sum, 3),
            "samples": sum(int(row.get("matched") or 0) for row in month_accuracy),
        }

    rain_capacity = None
    if current_level is not None and site.flood_limit_level is not None:
        rain_capacity = capacity.rain_capacity(
            site, curve, current_level, site.flood_limit_level, 0.35
        )

    alarms = list(
        db.scalars(
            select(Alarm)
            .where(
                Alarm.site_id == site.id,
                Alarm.triggered_at >= start,
                Alarm.triggered_at <= effective_end,
            )
            .order_by(Alarm.triggered_at.desc())
        ).all()
    )
    alarm_counts = {
        "total": len(alarms),
        "level1": sum(1 for alarm in alarms if alarm.level == 1),
        "forecast": sum(1 for alarm in alarms if alarm.trigger_kind == "forecast-rainfall"),
        "open": sum(1 for alarm in alarms if alarm.status in {"open", "acked"}),
    }

    charts = []
    if water_chart_rows:
        charts.append(
            {
                "title": "库水位过程线（日均）",
                "unit": "m",
                "b64": base64.b64encode(_chart_png(water_chart_rows, "m")).decode(),
            }
        )
    if daily_rain_rows:
        charts.append(
            {
                "title": "日雨量（各雨量站平均）",
                "unit": "mm",
                "b64": base64.b64encode(_chart_png(daily_rain_rows, "mm", "bar")).decode(),
            }
        )

    return {
        "site": site,
        "year": year,
        "month": month,
        "generated_at": generated_at,
        "water_rows": water_rows,
        "rain_rows": rain_rows,
        "areal_total_mm": areal_total,
        "max_daily_mm": max_daily,
        "current_level": current_level,
        "current_storage_wan_m3": round(current_storage, 1) if current_storage is not None else None,
        "storage_pct": storage_pct,
        "capacity_curve": curve,
        "rain_capacity": rain_capacity,
        "run_rows": run_rows,
        "run_count": len(runs),
        "accuracy": accuracy_summary,
        "accuracy_note": accuracy.get("note"),
        "alarm_counts": alarm_counts,
        "alarms": alarms[:20],
        "charts": charts,
        "disclaimer": DISCLAIMER,
    }


def hydrology_report_html(db: Session, site: Site, year: int, month: int) -> str:
    return HYDROLOGY_TEMPLATE.render(**_hydrology_context(db, site, year, month))
