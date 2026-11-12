"""派生量小时快照。

每小时把蓄量、特征水位库容、区间库容固化一条记录；报表和历史回放按时间取快照，
避免库容曲线、特征水位或产汇流参数修改后，历史数字被重算成另一套值。
"""

from __future__ import annotations

from datetime import datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import platform_now
from ..models import DerivedSnapshot, Measurement, Site, Station
from . import derived


def _floor_hour(value: datetime) -> datetime:
    return value.replace(minute=0, second=0, microsecond=0)


def _latest_level(db: Session, site: Site, at: datetime) -> float | None:
    station = db.scalars(
        select(Station)
        .where(Station.site_id == site.id, Station.metric == "water_level")
        .order_by(Station.id)
    ).first()
    if station is None:
        return None
    value = db.scalars(
        select(Measurement.value)
        .where(
            Measurement.station_id == station.id,
            Measurement.metric == station.metric,
            Measurement.quality == "ok",
            Measurement.ts <= at,
        )
        .order_by(Measurement.ts.desc())
        .limit(1)
    ).first()
    return float(value) if value is not None else None


def capture(db: Session, site: Site, at: datetime | None = None, *, include_rain_capacity: bool = True) -> DerivedSnapshot | None:
    """写入/更新一个小时的派生快照；没有水位时不写空记录。"""
    moment = _floor_hour(at or platform_now())
    level = _latest_level(db, site, moment)
    if level is None:
        return None
    payload = derived.compute(db, site, level, include_rain_capacity=include_rain_capacity)
    snapshot = db.scalars(
        select(DerivedSnapshot).where(
            DerivedSnapshot.site_id == site.id,
            DerivedSnapshot.ts == moment,
        )
    ).first()
    fields = {
        "level": payload["level"],
        "storage_wan_m3": payload["storage_wan_m3"],
        "total_capacity_wan_m3": payload["total_capacity_wan_m3"],
        "storage_ratio": payload["storage_ratio"],
        "flood_limit_margin_m": payload["flood_limit_margin_m"],
        "remaining_storage_wan_m3": payload["remaining_storage_wan_m3"],
        "rain_capacity_mm": payload["rain_capacity_mm"],
        "rain_capacity_pa_mm": payload["rain_capacity_pa_mm"],
        "reference_levels": payload["reference_levels"],
        "capacity_layers": payload["capacity_layers"],
        "note": payload["note"],
    }
    if snapshot is None:
        snapshot = DerivedSnapshot(site_id=site.id, ts=moment, **fields)
        db.add(snapshot)
    else:
        for key, value in fields.items():
            setattr(snapshot, key, value)
    db.flush()
    return snapshot


def backfill(db: Session, site: Site, days: int = 30) -> int:
    """按历史水位逐小时回填快照（不重算纳雨能力，避免用当前雨情倒推历史）。"""
    end = _floor_hour(platform_now())
    start = end - timedelta(days=max(1, days))
    rows = db.execute(
        select(Measurement.ts, Measurement.value)
        .join(Station, Station.id == Measurement.station_id)
        .where(
            Station.site_id == site.id,
            Station.metric == "water_level",
            Measurement.metric == "water_level",
            Measurement.quality == "ok",
            Measurement.ts >= start,
            Measurement.ts <= end,
        )
        .order_by(Measurement.ts)
    ).all()
    if not rows:
        return 0
    # 每个小时取该小时内最后一条水位，保持“小时快照”口径。
    hourly: dict[datetime, float] = {}
    for ts, value in rows:
        hourly[_floor_hour(ts)] = float(value)
    written = 0
    for moment, level in sorted(hourly.items()):
        payload = derived.compute(db, site, level, include_rain_capacity=False)
        snapshot = db.scalars(
            select(DerivedSnapshot).where(
                DerivedSnapshot.site_id == site.id,
                DerivedSnapshot.ts == moment,
            )
        ).first()
        fields = {
            "level": payload["level"],
            "storage_wan_m3": payload["storage_wan_m3"],
            "total_capacity_wan_m3": payload["total_capacity_wan_m3"],
            "storage_ratio": payload["storage_ratio"],
            "flood_limit_margin_m": payload["flood_limit_margin_m"],
            "remaining_storage_wan_m3": payload["remaining_storage_wan_m3"],
            "rain_capacity_mm": None,
            "rain_capacity_pa_mm": None,
            "reference_levels": payload["reference_levels"],
            "capacity_layers": payload["capacity_layers"],
            "note": payload["note"],
        }
        if snapshot is None:
            db.add(DerivedSnapshot(site_id=site.id, ts=moment, **fields))
        else:
            for key, value in fields.items():
                setattr(snapshot, key, value)
        written += 1
    db.flush()
    return written


def history(db: Session, site_id: int, start: datetime, end: datetime, limit: int = 2000) -> list[DerivedSnapshot]:
    return list(
        db.scalars(
            select(DerivedSnapshot)
            .where(
                DerivedSnapshot.site_id == site_id,
                DerivedSnapshot.ts >= start,
                DerivedSnapshot.ts <= end,
            )
            .order_by(DerivedSnapshot.ts.desc())
            .limit(limit)
        ).all()
    )[::-1]


def nearest(db: Session, site_id: int, at: datetime) -> DerivedSnapshot | None:
    return db.scalars(
        select(DerivedSnapshot)
        .where(DerivedSnapshot.site_id == site_id, DerivedSnapshot.ts <= at)
        .order_by(DerivedSnapshot.ts.desc())
        .limit(1)
    ).first()
