"""监测数据异常识别：量程越界、突跳、长时间不变。"""

from __future__ import annotations

from datetime import timedelta
from statistics import median

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import platform_now
from ..models import Measurement, Site, Station
from .metrics import unit_for


def _reasons_for_series(station: Station, metric: str, points: list[Measurement]) -> list[dict]:
    issues: list[dict] = []
    is_rain = metric.startswith("rainfall")
    diffs: list[float] = []
    previous_value = None
    previous_out_of_range = False
    flat_run = 1
    for measurement in points:
        value = measurement.value
        reasons: list[str] = []
        out_of_range = False
        if metric == station.metric:
            if station.range_min is not None and value < station.range_min:
                reasons.append(f"低于量程下限 {station.range_min}")
                out_of_range = True
            if station.range_max is not None and value > station.range_max:
                reasons.append(f"高于量程上限 {station.range_max}")
                out_of_range = True
        if not is_rain:
            if previous_value is not None:
                diff = abs(value - previous_value)
                diffs.append(diff)
                window = diffs[-21:-1]
                if len(window) >= 5 and not previous_out_of_range:
                    center = median(window)
                    mad = median(abs(item - center) for item in window)
                    span = (
                        (station.range_max - station.range_min)
                        if station.range_min is not None and station.range_max is not None
                        else max(1.0, abs(value) * 0.05)
                    )
                    threshold = max(6 * mad, span * 0.08, abs(value) * 0.02 + 0.1)
                    if diff > threshold:
                        reasons.append(f"相邻值突跳 {diff:.3g}")
                if round(value, 3) == round(previous_value, 3):
                    flat_run += 1
                    if flat_run == 6:
                        reasons.append("连续 6 个采样值不变")
                else:
                    flat_run = 1
        previous_value = value
        previous_out_of_range = out_of_range
        if reasons:
            issues.append(
                {
                    "measurement_id": measurement.id,
                    "station_id": station.id,
                    "station_name": station.name,
                    "station_code": station.code,
                    "metric": metric,
                    "ts": measurement.ts.isoformat(),
                    "value": value,
                    "unit": unit_for(metric, station.unit),
                    "quality": measurement.quality,
                    "reasons": reasons,
                    "severity": "high" if any("量程" in item for item in reasons) else "medium",
                }
            )
    return issues


def scan(db: Session, site: Site, hours: int = 24) -> dict:
    cutoff = platform_now() - timedelta(hours=max(1, hours))
    rows = db.execute(
        select(Measurement, Station)
        .join(Station, Station.id == Measurement.station_id)
        .where(Measurement.site_id == site.id, Measurement.ts >= cutoff)
        .order_by(Measurement.station_id, Measurement.metric, Measurement.ts)
    ).all()
    grouped: dict[tuple[int, str], list[Measurement]] = {}
    stations: dict[int, Station] = {}
    for measurement, station in rows:
        stations[station.id] = station
        grouped.setdefault((station.id, measurement.metric), []).append(measurement)
    issues: list[dict] = []
    for (station_id, metric), points in grouped.items():
        issues.extend(_reasons_for_series(stations[station_id], metric, points))
    issues.sort(key=lambda item: item["ts"], reverse=True)
    return {
        "site_id": site.id,
        "hours": max(1, hours),
        "scanned": len(rows),
        "issue_count": len(issues),
        "issues": issues,
        "rule": "量程越界；非雨量指标相邻值突跳（6×MAD 或量程 8%）；非雨量指标连续 6 点不变。",
    }
