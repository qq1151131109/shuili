"""历史相似降雨过程：按累计雨量和时长匹配历史窗口，回看随后水位变化。

只做统计相似，不是水文模型；样本不足或没有接近的窗口时明确返回不可用。
"""

from __future__ import annotations

from datetime import datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import platform_now
from ..models import Measurement, Site, Station
from . import forecast

NOTE = "历史相似只用于参考：按累计雨量和时长匹配，不保证相似降雨会产生相同水位变化。"


def _hourly_rain(db: Session, site_id: int) -> list[tuple[datetime, float]]:
    cutoff = platform_now() - timedelta(days=60)
    rows = db.execute(
        select(Measurement.station_id, Measurement.ts, Measurement.value)
        .join(Station, Station.id == Measurement.station_id)
        .where(
            Measurement.site_id == site_id,
            Station.metric == "rainfall",
            Measurement.quality == "ok",
            Measurement.ts >= cutoff,
        )
        .order_by(Measurement.ts)
    ).all()
    per_hour: dict[datetime, dict[int, float]] = {}
    for station_id, ts, value in rows:
        hour = ts.replace(minute=0, second=0, microsecond=0)
        bucket = per_hour.setdefault(hour, {})
        bucket[station_id] = bucket.get(station_id, 0.0) + float(value or 0)
    return [(hour, round(sum(bucket.values()) / len(bucket), 2)) for hour, bucket in sorted(per_hour.items())]


def _level_at(db: Session, site_id: int, target: datetime) -> tuple | None:
    station = forecast.water_station(db, site_id)
    if station is None:
        return None
    before = db.execute(
        select(Measurement.ts, Measurement.value)
        .where(
            Measurement.site_id == site_id,
            Measurement.station_id == station.id,
            Measurement.metric == "water_level",
            Measurement.quality == "ok",
            Measurement.ts <= target,
        )
        .order_by(Measurement.ts.desc())
        .limit(1)
    ).first()
    after = db.execute(
        select(Measurement.ts, Measurement.value)
        .where(
            Measurement.site_id == site_id,
            Measurement.station_id == station.id,
            Measurement.metric == "water_level",
            Measurement.quality == "ok",
            Measurement.ts >= target,
        )
        .order_by(Measurement.ts.asc())
        .limit(1)
    ).first()
    candidates = [row for row in (before, after) if row is not None and abs((row[0] - target).total_seconds()) <= 3600]
    if not candidates:
        return None
    return min(candidates, key=lambda row: abs((row[0] - target).total_seconds()))


def find_analogs(
    db: Session,
    site: Site,
    *,
    rain_mm: float,
    hours: int = 24,
    limit: int = 3,
) -> dict:
    hours = max(3, min(72, hours))
    limit = max(1, min(5, limit))
    target = max(0.1, float(rain_mm))
    hourly = _hourly_rain(db, site.id)
    if len(hourly) < hours + 2:
        return {
            "available": False,
            "rain_mm": target,
            "hours": hours,
            "reason": "历史雨量样本不足，至少需要覆盖一个完整窗口",
            "note": NOTE,
        }
    now = platform_now()
    candidates = []
    for index in range(hours - 1, len(hourly) - 1):
        end_hour = hourly[index][0]
        if end_hour + timedelta(hours=hours) > now - timedelta(minutes=30):
            continue
        window = hourly[index - hours + 1 : index + 1]
        total = round(sum(value for _, value in window), 1)
        if total < 1 or abs(total - target) > max(5.0, target * 0.35):
            continue
        start_level = _level_at(db, site.id, window[0][0])
        end_level = _level_at(db, site.id, end_hour + timedelta(hours=hours))
        if start_level is None or end_level is None:
            continue
        candidates.append(
            {
                "start": window[0][0].isoformat(),
                "end": end_hour.isoformat(),
                "total_rain_mm": total,
                "start_level": round(float(start_level[1]), 3),
                "end_level": round(float(end_level[1]), 3),
                "change_m": round(float(end_level[1]) - float(start_level[1]), 3),
                "diff_mm": round(abs(total - target), 1),
            }
        )
    candidates.sort(key=lambda item: (item["diff_mm"], -item["total_rain_mm"]))
    picked = []
    for item in candidates:
        start = datetime.fromisoformat(item["start"])
        if all(abs((start - datetime.fromisoformat(other["start"])).total_seconds()) > hours * 1800 for other in picked):
            picked.append(item)
        if len(picked) >= limit:
            break
    if not picked:
        return {
            "available": False,
            "rain_mm": target,
            "hours": hours,
            "reason": "没有找到累计雨量接近的历史窗口",
            "note": NOTE,
        }
    return {
        "available": True,
        "rain_mm": target,
        "hours": hours,
        "analogs": picked,
        "note": NOTE,
    }
