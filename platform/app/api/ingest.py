from __future__ import annotations

from datetime import datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import platform_now, to_platform_naive
from ..db import get_db
from ..models import IngestBatch, Measurement, Station, User
from ..schemas import BackfillIn, IngestBatchOut, MeasurementBatchIn, MeasurementIn, Sl651In
from ..security import ensure_site_access, get_current_user, require_ingest_key, visible_site_ids
from ..services import sl651
from ..services.ingest import (
    AmbiguousStation,
    ingest_many,
    ingest_one,
    resolve_station,
    resolve_stations,
)
from ..services.metrics import unit_for

router = APIRouter(prefix="/api/ingest", tags=["ingest"])


def _resolve_or_409(db: Session, code: str, scope: list[int] | None):
    try:
        return resolve_station(db, code, site_ids=scope)
    except AmbiguousStation as exc:
        raise HTTPException(
            status_code=409,
            detail=f"测站编码 {exc.code} 在多个水库重复，请为该站配置按库设备密钥（INGEST_SITE_KEYS）",
        ) from exc


def _alarm_brief(alarms) -> list[dict]:
    return [
        {
            "id": a.id,
            "level": a.level,
            "message": a.message,
            "status": a.status,
            "triggered_at": a.triggered_at.isoformat(),
            "trigger_kind": a.trigger_kind,
            "projected_value": a.projected_value,
            "projected_at": a.projected_at.isoformat() if a.projected_at else None,
            "trend_slope": a.trend_slope,
        }
        for a in alarms
    ]


@router.post("/measurements")
def ingest_measurement(
    payload: MeasurementIn,
    scope: list[int] | None = Depends(require_ingest_key),
    db: Session = Depends(get_db),
) -> dict:
    station = _resolve_or_409(db, payload.station_code, scope)
    if station is None:
        raise HTTPException(status_code=404, detail=f"测站不存在: {payload.station_code}")
    result = ingest_one(
        db,
        station,
        value=payload.value,
        metric=payload.metric,
        ts=payload.ts,
        quality=payload.quality,
        source=payload.source,
    )
    db.commit()
    return {
        "ingested": 0 if result is None else 1,
        "duplicate": result is None,
        "station": station.name,
        "alarms": _alarm_brief(result or []),
    }


@router.post("/measurements/batch")
def ingest_batch(
    payload: MeasurementBatchIn,
    scope: list[int] | None = Depends(require_ingest_key),
    db: Session = Depends(get_db),
) -> dict:
    ingested = 0
    duplicates = 0
    all_alarms = []
    errors = []
    # 先一次性解析测站，再按测站分组批量写入，避免逐条查询
    try:
        stations = resolve_stations(db, [item.station_code for item in payload.items], site_ids=scope)
    except AmbiguousStation as exc:
        raise HTTPException(
            status_code=409,
            detail=f"测站编码 {exc.code} 在多个水库重复，请为该站配置按库设备密钥（INGEST_SITE_KEYS）",
        ) from exc
    grouped: dict[int, tuple[Station, list[dict]]] = {}
    for item in payload.items:
        station = stations.get(item.station_code)
        if station is None:
            errors.append({"station_code": item.station_code, "error": "测站不存在"})
            continue
        grouped.setdefault(station.id, (station, []))[1].append(
            {
                "value": item.value,
                "metric": item.metric,
                "ts": item.ts,
                "quality": item.quality,
                "source": item.source,
            }
        )
    for station, items in grouped.values():
        accepted, repeated, alarms = ingest_many(db, station, items, source="api")
        ingested += accepted
        duplicates += repeated
        all_alarms.extend(alarms)
    db.commit()
    return {
        "ingested": ingested,
        "duplicates": duplicates,
        "errors": errors,
        "alarms": _alarm_brief(all_alarms),
    }


@router.post("/backfill")
def backfill(
    payload: BackfillIn,
    scope: list[int] | None = Depends(require_ingest_key),
    db: Session = Depends(get_db),
) -> dict:
    if not payload.items:
        raise HTTPException(status_code=422, detail="补传批次不能为空")
    existing = db.scalars(select(IngestBatch).where(IngestBatch.batch_id == payload.batch_id)).first()
    if existing is not None:
        return {
            "batch_id": existing.batch_id,
            "idempotent": True,
            "accepted": existing.accepted,
            "duplicates": existing.duplicates,
            "rejected": existing.rejected,
            "station": None,
            "alarms": [],
        }

    station = _resolve_or_409(db, payload.station_code, scope)
    if station is None:
        raise HTTPException(status_code=404, detail=f"测站不存在: {payload.station_code}")

    accepted = duplicates = rejected = 0
    alarms = []
    ts_list = [to_platform_naive(item.ts) for item in payload.items]
    accepted, duplicates, alarms = ingest_many(
        db,
        station,
        [
            {
                "value": item.value,
                "metric": item.metric,
                "ts": item.ts,
                "quality": item.quality,
                "source": payload.source,
                "raw": {"batch_id": payload.batch_id},
            }
            for item in payload.items
        ],
        source=payload.source,
    )

    batch = IngestBatch(
        batch_id=payload.batch_id,
        site_id=station.site_id,
        station_id=station.id,
        source=payload.source,
        accepted=accepted,
        duplicates=duplicates,
        rejected=rejected,
        first_ts=min(ts_list) if ts_list else None,
        last_ts=max(ts_list) if ts_list else None,
    )
    db.add(batch)
    db.commit()
    db.refresh(batch)
    return {
        "batch_id": batch.batch_id,
        "idempotent": False,
        "accepted": accepted,
        "duplicates": duplicates,
        "rejected": rejected,
        "station": station.name,
        "alarms": _alarm_brief(alarms),
    }


@router.get("/batches", response_model=list[IngestBatchOut])
def list_batches(
    site_id: int | None = None,
    limit: int = Query(default=100, ge=1, le=1000),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[IngestBatchOut]:
    stmt = select(IngestBatch).order_by(IngestBatch.created_at.desc()).limit(limit)
    if site_id is not None:
        ensure_site_access(user, site_id)
        stmt = stmt.where(IngestBatch.site_id == site_id)
    else:
        visible = visible_site_ids(user)
        if visible is not None:
            stmt = stmt.where(IngestBatch.site_id.in_(visible))
    return [IngestBatchOut.model_validate(batch) for batch in db.scalars(stmt).all()]


@router.get("/quality")
def data_quality(
    station_id: int,
    metric: str | None = None,
    hours: int = Query(default=24, ge=1, le=720),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    station = db.get(Station, station_id)
    if station is None:
        raise HTTPException(status_code=404, detail="测站不存在")
    ensure_site_access(user, station.site_id)
    selected_metric = metric or station.metric
    end = platform_now()
    start = end - timedelta(hours=hours)
    rows = db.scalars(
        select(Measurement)
        .where(
            Measurement.station_id == station_id,
            Measurement.metric == selected_metric,
            Measurement.ts >= start,
            Measurement.ts <= end,
            Measurement.quality != "bad",
        )
        .order_by(Measurement.ts)
    ).all()
    timestamps = [row.ts for row in rows]
    if len(timestamps) < 2:
        return {
            "station_id": station.id,
            "station_name": station.name,
            "metric": selected_metric,
            "unit": unit_for(selected_metric, station.unit),
            "count": len(timestamps),
            "expected": len(timestamps),
            "missing": 0,
            "extra": 0,
            "expected_interval_minutes": station.expected_interval_minutes,
            "median_interval_minutes": None,
            "gaps": [],
            "last_ts": timestamps[-1].isoformat() if timestamps else None,
        }
    intervals = [
        (timestamps[index + 1] - timestamps[index]).total_seconds() / 60
        for index in range(len(timestamps) - 1)
    ]
    median = sorted(intervals)[len(intervals) // 2]
    configured = station.expected_interval_minutes or median
    span_minutes = (timestamps[-1] - timestamps[0]).total_seconds() / 60
    expected = int(span_minutes // max(configured, 0.001)) + 1
    missing = max(0, expected - len(timestamps))
    extra = max(0, len(timestamps) - expected)
    gaps = []
    threshold = max(configured * 2.5, 10)
    for index, minutes in enumerate(intervals):
        if minutes > threshold:
            gaps.append(
                {
                    "from": timestamps[index].isoformat(),
                    "to": timestamps[index + 1].isoformat(),
                    "minutes": round(minutes, 1),
                }
            )
    return {
        "station_id": station.id,
        "station_name": station.name,
        "metric": selected_metric,
        "count": len(timestamps),
        "expected": expected,
        "missing": missing,
        "extra": extra,
        "expected_interval_minutes": round(configured, 1),
        "median_interval_minutes": round(median, 1),
        "gaps": gaps[:20],
        "last_ts": timestamps[-1].isoformat(),
    }


@router.post("/sl651")
def ingest_sl651(
    payload: Sl651In,
    scope: list[int] | None = Depends(require_ingest_key),
    db: Session = Depends(get_db),
) -> dict:
    try:
        frame = sl651.parse_frame(payload.hex)
    except sl651.Sl651Error as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    station = _resolve_or_409(db, frame.station_code, scope)
    if station is None:
        raise HTTPException(status_code=404, detail=f"帧内测站编码未登记: {frame.station_code}")
    quality = "ok" if frame.crc_ok else "suspect"
    ingested, _, alarms = ingest_many(
        db,
        station,
        [
            {
                "value": value,
                "metric": metric,
                "ts": frame.obs_time,
                "quality": quality,
                "source": "sl651",
                "raw": {"frame": frame.raw_hex, "crc_ok": frame.crc_ok},
            }
            for metric, value in sl651.decode_to_measurements(frame)
        ],
        source="sl651",
    )
    db.commit()
    return {
        "station_code": frame.station_code,
        "station": station.name,
        "function_code": f"0x{frame.function_code:02X}",
        "obs_time": frame.obs_time.isoformat() if frame.obs_time else None,
        "crc_ok": frame.crc_ok,
        "ingested": ingested,
        "elements": [{"metric": e.metric, "value": e.value} for e in frame.elements],
        "alarms": _alarm_brief(alarms),
    }


@router.get("/sl651/sample", dependencies=[Depends(require_ingest_key)])
def sl651_sample(
    station_code: str = Query(..., description="10 位测站编码"),
    water_level: float = Query(default=185.2),
    rainfall: float = Query(default=12.5),
    obs_time: datetime | None = None,
) -> dict:
    frame = sl651.encode_frame(
        station_code,
        obs_time=obs_time,
        elements=[
            (0x39, water_level, 3, 2),
            (0x20, rainfall, 2, 1),
        ],
    )
    decoded = sl651.parse_frame(frame)
    return {
        "hex": frame.hex().upper(),
        "crc_ok": decoded.crc_ok,
        "station_code": decoded.station_code,
        "obs_time": decoded.obs_time.isoformat() if decoded.obs_time else None,
        "elements": [{"metric": e.metric, "value": e.value} for e in decoded.elements],
    }
