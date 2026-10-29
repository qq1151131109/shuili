"""整编报告数据上下文与 HTML 输出。"""

from __future__ import annotations

import base64
import calendar

from jinja2 import Environment
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ...config import platform_now
from ...models import (
    Alarm,
    DikeSegment,
    Hazard,
    InspectionTask,
    MANUAL_SOURCE,
    Measurement,
    RiskSource,
    Site,
    Station,
)
from .. import safety
from .common import _chart_png, _daily_values, _month_bounds
from .templates import INTEGRITY_TEMPLATE

def _safety_context(db: Session, site: Site, start, end, days: int) -> dict:
    """安全监测专章：断面与测点、本期特征值、浸润线快照与渗压—库水位相关摘要。

    浸润线取月末快照（at=end），相关分析只用本期数据，避免报告月份与数据错位。
    """
    sections = safety.sections_for_site(db, site.id)
    if not sections:
        return {
            "has_safety": False,
            "safety_sections": [],
            "safety_station_rows": [],
            "safety_phreatic_rows": [],
            "safety_correlation_rows": [],
            "safety_note": (
                "本期未登记安全监测断面，报告不输出浸润线与相关分析；"
                "断面、测点高程与沿断面位置在“大坝安全”页登记后可自动纳入。"
            ),
        }
    section_rows: list[dict] = []
    station_rows: list[dict] = []
    phreatic_rows: list[dict] = []
    correlation_rows: list[dict] = []
    for section in sections:
        stations = safety.section_stations(db, section)
        section_rows.append(
            {
                "name": section.name,
                "code": section.code or "-",
                "chainage": section.chainage_m,
                "crest": section.crest_elevation,
                "station_count": len(stations),
                "design_points": len(section.design_phreatic or []),
                "note": section.note,
            }
        )
        snapshot = safety.phreatic(db, site, section, hours=days * 24, at=end)
        for point in snapshot["points"]:
            phreatic_rows.append({"section": section.name, **point})
        for station in stations:
            if station.metric != "pore_pressure":
                continue
            stats = db.execute(
                select(
                    func.count(Measurement.id),
                    func.min(Measurement.value),
                    func.max(Measurement.value),
                    func.avg(Measurement.value),
                ).where(
                    Measurement.station_id == station.id,
                    Measurement.metric == station.metric,
                    Measurement.quality == "ok",
                    Measurement.ts >= start,
                    Measurement.ts <= end,
                )
            ).one()
            alarm_count = db.scalar(
                select(func.count(Alarm.id)).where(
                    Alarm.site_id == site.id,
                    Alarm.station_id == station.id,
                    Alarm.triggered_at >= start,
                    Alarm.triggered_at <= end,
                )
            ) or 0
            station_rows.append(
                {
                    "section": section.name,
                    "name": station.name,
                    "offset": station.section_offset_m,
                    "elevation": station.elevation,
                    "count": stats[0] or 0,
                    "min": round(stats[1], 3) if stats[1] is not None else "-",
                    "max": round(stats[2], 3) if stats[2] is not None else "-",
                    "avg": round(stats[3], 3) if stats[3] is not None else "-",
                    "alarms": alarm_count,
                }
            )
            result = safety.correlation(db, site, station, days=days, end=end)
            correlation_rows.append(
                {
                    "section": section.name,
                    "name": station.name,
                    "samples": result.get("samples"),
                    "r": result.get("pearson_r"),
                    "slope": result.get("slope_kpa_per_m"),
                    "available": result["available"],
                    "reason": result.get("reason"),
                }
            )
    return {
        "has_safety": bool(station_rows),
        "safety_sections": section_rows,
        "safety_station_rows": station_rows,
        "safety_phreatic_rows": phreatic_rows,
        "safety_correlation_rows": correlation_rows,
        "safety_note": safety.NOTE,
    }


def _integrity_context(db: Session, site: Site, year: int, month: int) -> dict:
    start, end = _month_bounds(year, month)
    now = platform_now()
    if (year, month) == (now.year, now.month):
        days = max(1, now.day)
    else:
        days = calendar.monthrange(year, month)[1]
    stations = db.scalars(select(Station).where(Station.site_id == site.id)).all()
    station_stats = []
    measurement_count = 0
    quality_rows = []
    charts = []
    for station in stations:
        # 统计量（最值/均值）含人工观测；到报率只算遥测，避免人工补数虚增完整率。
        rows_all = db.execute(
            select(Measurement.value, Measurement.source).where(
                Measurement.station_id == station.id,
                Measurement.ts >= start,
                Measurement.ts <= end,
                Measurement.quality == "ok",
            )
        ).all()
        values = [row.value for row in rows_all]
        remote_count = sum(1 for row in rows_all if row.source != MANUAL_SOURCE)
        measurement_count += len(values)
        station_stats.append(
            {
                "name": station.name,
                "metric": station.metric,
                "unit": station.unit,
                "min": round(min(values), 3) if values else "-",
                "max": round(max(values), 3) if values else "-",
                "avg": round(sum(values) / len(values), 3) if values else "-",
                "count": len(values),
            }
        )
        interval = max(1, station.expected_interval_minutes or 60)
        expected = max(1, int(days * 24 * 60 / interval))
        completeness = round(remote_count / expected, 4) if expected else 0.0
        quality_rows.append(
            {
                "name": station.name,
                "metric": station.metric,
                "interval": interval,
                "expected": expected,
                "actual": remote_count,
                "missing": max(0, expected - remote_count),
                "completeness": completeness,
            }
        )
        if station.metric == "video":
            continue
        grouped = _daily_values(db, station.id, station.metric, start, end)
        if not grouped or len(charts) >= 6:
            continue
        is_rain = station.metric.startswith("rainfall")
        rows = []
        for day in sorted(grouped):
            day_values = grouped[day]
            value = sum(day_values) if is_rain else sum(day_values) / len(day_values)
            rows.append((day.strftime("%m-%d"), round(value, 3)))
        png = _chart_png(rows, station.unit or "", kind="bar" if is_rain else "line")
        charts.append(
            {
                "name": station.name,
                "metric": station.metric,
                "unit": station.unit,
                "kind": "雨量" if is_rain else "水位",
                "png": png,
                "b64": base64.b64encode(png).decode(),
            }
        )

    alarms = db.scalars(
        select(Alarm).where(Alarm.site_id == site.id, Alarm.triggered_at >= start, Alarm.triggered_at <= end)
    ).all()
    tasks = db.scalars(
        select(InspectionTask).where(
            InspectionTask.site_id == site.id,
            InspectionTask.created_at >= start,
            InspectionTask.created_at <= end,
        )
    ).all()
    hazards = db.scalars(
        select(Hazard).where(Hazard.site_id == site.id)
    ).all()
    risks = db.scalars(
        select(RiskSource).where(RiskSource.site_id == site.id)
    ).all()
    dikes = db.scalars(
        select(DikeSegment).where(DikeSegment.site_id == site.id).order_by(DikeSegment.code)
    ).all()
    station_names = {station.id: station.name for station in stations}
    quality_issues = db.scalars(
        select(Measurement)
        .where(
            Measurement.site_id == site.id,
            Measurement.ts >= start,
            Measurement.ts <= end,
            Measurement.quality != "ok",
        )
        .order_by(Measurement.ts.desc())
        .limit(200)
    ).all()
    quality_suspect = db.scalar(
        select(func.count()).select_from(Measurement).where(
            Measurement.site_id == site.id,
            Measurement.ts >= start,
            Measurement.ts <= end,
            Measurement.quality == "suspect",
        )
    ) or 0
    quality_bad = db.scalar(
        select(func.count()).select_from(Measurement).where(
            Measurement.site_id == site.id,
            Measurement.ts >= start,
            Measurement.ts <= end,
            Measurement.quality == "bad",
        )
    ) or 0
    quality_issue_rows = [
        {
            "ts": item.ts.strftime("%Y-%m-%d %H:%M"),
            "station_name": station_names.get(item.station_id, str(item.station_id)),
            "metric": item.metric,
            "value": item.value,
            "quality": item.quality,
            "note": item.quality_note,
        }
        for item in quality_issues
    ]
    risk_level_labels = {"major": "重大", "high": "较大", "medium": "一般", "low": "低"}
    status_labels = {"open": "未闭环", "controlled": "已管控", "closed": "已关闭"}

    return {
        "site": site,
        "year": year,
        "month": month,
        "generated_at": platform_now().strftime("%Y-%m-%d %H:%M"),
        "station_count": len(stations),
        "stations": stations,
        "start": start,
        "end": end,
        "measurement_count": measurement_count,
        "has_measurements": measurement_count > 0,
        "alarm_count": len(alarms),
        "hazard_count": sum(1 for hazard in hazards if hazard.status != "closed"),
        "station_stats": station_stats,
        "quality_rows": quality_rows,
        "charts": charts,
        "alarms": alarms,
        "inspection_total": len(tasks),
        "inspection_done": sum(1 for t in tasks if t.status == "done"),
        "inspection_overdue": sum(1 for t in tasks if t.status == "overdue"),
        "hazards": hazards,
        "risks": risks,
        "dikes": dikes,
        "quality_issue_rows": quality_issue_rows,
        "quality_suspect": quality_suspect,
        "quality_bad": quality_bad,
        "risk_level_labels": risk_level_labels,
        "status_labels": status_labels,
        "risk_major": sum(1 for risk in risks if risk.risk_level == "major" and risk.status != "closed"),
        "dike_length": round(sum(dike.length_km for dike in dikes), 2),
        "quality_average": round(
            sum(row["completeness"] for row in quality_rows) / len(quality_rows), 4
        ) if quality_rows else 0.0,
        **_safety_context(db, site, start, end, days),
    }


def integrity_report_html(db: Session, site: Site, year: int, month: int) -> str:
    return INTEGRITY_TEMPLATE.render(**_integrity_context(db, site, year, month))
