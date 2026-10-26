"""数据接入服务：批量落库、去重、更新测站状态、触发预警。"""

from __future__ import annotations

from collections import Counter
from datetime import datetime

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from ..config import platform_now, to_platform_naive
from ..models import Alarm, Measurement, Station
from . import observability
from .alarm_engine import evaluate_readings


def resolve_station(db: Session, code: str) -> Station | None:
    return db.scalars(
        select(Station).where(or_(Station.telemetry_code == code, Station.code == code))
    ).first()


def resolve_stations(db: Session, codes: list[str]) -> dict[str, Station]:
    """一次查询解析多个测站编码，供批量接入使用。"""
    codes = [code for code in {code for code in codes if code}]
    if not codes:
        return {}
    rows = db.scalars(
        select(Station).where(
            or_(Station.telemetry_code.in_(codes), Station.code.in_(codes))
        )
    ).all()
    mapping: dict[str, Station] = {}
    for station in rows:
        if station.code:
            mapping[station.code] = station
        if station.telemetry_code:
            mapping[station.telemetry_code] = station
    return mapping


def ingest_many(
    db: Session,
    station: Station,
    items: list[dict],
    *,
    source: str = "api",
) -> tuple[int, int, list[Alarm]]:
    """批量写入同一测站的观测。

    items 支持 value/metric/ts/quality/raw/source 字段。
    返回 (新增条数, 重复条数, 新建预警)。调用方负责 commit。
    """
    normalized: list[tuple[str, float, datetime, str, dict | None, str]] = []
    seen: set[tuple[str, datetime]] = set()
    duplicates = 0
    for item in items:
        ts = to_platform_naive(item.get("ts")) or platform_now()
        metric = item.get("metric") or station.metric
        key = (metric, ts)
        if key in seen:
            duplicates += 1
            continue
        seen.add(key)
        normalized.append(
            (
                metric,
                float(item["value"]),
                ts,
                item.get("quality") or "ok",
                item.get("raw"),
                item.get("source") or source,
            )
        )

    if not normalized:
        return 0, duplicates, []

    metrics = {metric for metric, _, _, _, _, _ in normalized}
    min_ts = min(ts for _, _, ts, _, _, _ in normalized)
    max_ts = max(ts for _, _, ts, _, _, _ in normalized)
    existing = {
        (metric, ts)
        for metric, ts in db.execute(
            select(Measurement.metric, Measurement.ts).where(
                Measurement.station_id == station.id,
                Measurement.metric.in_(metrics),
                Measurement.ts >= min_ts,
                Measurement.ts <= max_ts,
            )
        ).all()
    }

    rows: list[Measurement] = []
    for metric, value, ts, quality, raw, item_source in normalized:
        if (metric, ts) in existing:
            duplicates += 1
            continue
        rows.append(
            Measurement(
                site_id=station.site_id,
                station_id=station.id,
                metric=metric,
                ts=ts,
                value=value,
                quality=quality,
                source=item_source,
                raw=raw,
            )
        )

    if duplicates:
        observability.inc(
            "ros_ingest_points_total",
            {"source": source, "result": "duplicate"},
            duplicates,
        )
    if not rows:
        return 0, duplicates, []

    for row_source, count in Counter(row.source for row in rows).items():
        observability.inc(
            "ros_ingest_points_total",
            {"source": row_source, "result": "accepted"},
            count,
        )
    db.add_all(rows)
    station.last_seen_at = max(station.last_seen_at or max_ts, max_ts)
    station.status = "online"
    db.flush()

    # 可疑/剔除数据入库留痕，但不参与预警判断
    alarms = evaluate_readings(
        db,
        station,
        [(row.metric, row.value, row.ts) for row in rows if row.quality == "ok"],
    )
    return len(rows), duplicates, alarms


def ingest_one(
    db: Session,
    station: Station,
    *,
    value: float,
    metric: str | None = None,
    ts: datetime | None = None,
    quality: str = "ok",
    source: str = "api",
    raw: dict | None = None,
) -> list[Alarm] | None:
    """写入一条观测；重复数据返回 None，不重复触发预警。"""
    accepted, _, alarms = ingest_many(
        db,
        station,
        [
            {
                "value": value,
                "metric": metric,
                "ts": ts,
                "quality": quality,
                "source": source,
                "raw": raw,
            }
        ],
    )
    return alarms if accepted else None
