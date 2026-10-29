"""数据接入服务：批量落库、去重、更新测站状态、触发预警。"""

from __future__ import annotations

from collections import Counter
from datetime import datetime, timedelta

from sqlalchemy import insert, or_, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from ..config import platform_now, settings, to_platform_naive
from ..models import Alarm, Measurement, Station
from . import observability
from .alarm_engine import evaluate_readings


class AmbiguousStation(Exception):
    """同一测站编码在多个水库存在，且调用方没有限定水库。"""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


def resolve_station(
    db: Session, code: str, site_ids: list[int] | None = None
) -> Station | None:
    stmt = select(Station).where(or_(Station.telemetry_code == code, Station.code == code))
    if site_ids is not None:
        stmt = stmt.where(Station.site_id.in_(site_ids))
    rows = db.scalars(stmt.limit(2)).all()
    if len(rows) > 1:
        # 失败关闭：宁可拒绝写入，也不要把数据写到另一座水库。
        raise AmbiguousStation(code)
    return rows[0] if rows else None


def resolve_stations(
    db: Session, codes: list[str], site_ids: list[int] | None = None
) -> dict[str, Station]:
    """一次查询解析多个测站编码，供批量接入使用。"""
    codes = [code for code in {code for code in codes if code}]
    if not codes:
        return {}
    stmt = select(Station).where(
        or_(Station.telemetry_code.in_(codes), Station.code.in_(codes))
    )
    if site_ids is not None:
        stmt = stmt.where(Station.site_id.in_(site_ids))
    rows = db.scalars(stmt).all()
    mapping: dict[str, Station] = {}
    for station in rows:
        for key in (station.code, station.telemetry_code):
            if not key:
                continue
            existing = mapping.get(key)
            if existing is not None and existing.id != station.id:
                raise AmbiguousStation(key)
            mapping[key] = station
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

    rows: list[dict] = []
    for metric, value, ts, quality, raw, item_source in normalized:
        if (metric, ts) in existing:
            duplicates += 1
            continue
        rows.append(
            {
                "site_id": station.site_id,
                "station_id": station.id,
                "metric": metric,
                "ts": ts,
                "value": value,
                "quality": quality,
                "source": item_source,
                "raw": raw,
            }
        )

    if duplicates:
        observability.inc(
            "ros_ingest_points_total",
            {"source": source, "result": "duplicate"},
            duplicates,
        )
    if not rows:
        return 0, duplicates, []

    table = Measurement.__table__
    dialect = db.get_bind().dialect.name
    if dialect == "sqlite":
        statement = sqlite_insert(table).values(rows)
    elif dialect in {"postgresql", "postgres"}:
        statement = pg_insert(table).values(rows)
    else:
        statement = insert(table).values(rows)
    if dialect in {"sqlite", "postgresql", "postgres"}:
        statement = statement.on_conflict_do_nothing(
            index_elements=["station_id", "metric", "ts"]
        )
    inserted = db.execute(
        statement.returning(Measurement.station_id, Measurement.metric, Measurement.ts)
    ).all()
    inserted_keys = {(row.metric, row.ts) for row in inserted}
    accepted = len(inserted_keys)
    duplicates += len(rows) - accepted
    if duplicates:
        observability.inc(
            "ros_ingest_points_total",
            {"source": source, "result": "duplicate"},
            len(rows) - accepted,
        )

    for row_source, count in Counter(
        row["source"] for row in rows if (row["metric"], row["ts"]) in inserted_keys
    ).items():
        observability.inc(
            "ros_ingest_points_total",
            {"source": row_source, "result": "accepted"},
            count,
        )

    now = platform_now()
    latest_ts = max_ts
    if latest_ts <= now + timedelta(minutes=5):
        station.last_seen_at = max(station.last_seen_at or latest_ts, latest_ts)
        interval = max(60, station.expected_interval_minutes or 60)
        if (now - latest_ts).total_seconds() <= interval * 120:
            station.status = "online"
    db.flush()

    # 可疑/剔除数据入库留痕，但不参与预警判断；补传历史数据不改变当前报警状态。
    # 只评估本次真正插入的观测，避免并发重复写入重复触发预警。
    max_age = timedelta(hours=max(1, settings.alarm_eval_max_age_hours))
    fresh = [
        row
        for row in rows
        if (row["metric"], row["ts"]) in inserted_keys
        and row["quality"] == "ok"
        and timedelta(0) <= now - row["ts"] <= max_age
    ]
    alarms = evaluate_readings(
        db,
        station,
        [(row["metric"], row["value"], row["ts"]) for row in fresh],
    )
    return accepted, duplicates, alarms


def mark_stale_stations(db: Session, now: datetime | None = None) -> int:
    """把超过两个采样周期未上报的测站标为离线。"""
    now = now or platform_now()
    changed = 0
    for station in db.scalars(select(Station).where(Station.status == "online")).all():
        interval = max(60, station.expected_interval_minutes or 60)
        if station.last_seen_at is None or (now - station.last_seen_at).total_seconds() > interval * 120:
            station.status = "offline"
            changed += 1
    return changed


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
