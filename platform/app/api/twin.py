"""数字孪生只读快照：一次返回水库、测站最新值、过程线和未闭环预警。

三维插件（TvT.js）通过该接口取数，避免逐站 N+1 请求。所有数据按水库隔离。
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..config import platform_now
from ..db import get_db
from ..models import Alarm, Measurement, Site, Station, User
from ..security import decode_token, ensure_site_access, get_current_user
from ..services.metrics import label_for, unit_for

router = APIRouter(prefix="/api/twin", tags=["twin"])

DECIMALS = {
    "m": 2,
    "mm": 2,
    "mm/h": 1,
    "kPa": 1,
    "L/s": 2,
    "%": 0,
    "m³/s": 0,
}


@router.get("/snapshot")
def snapshot(
    site_id: int,
    request: Request,
    points: int = Query(default=60, ge=2, le=500),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    now = platform_now()
    site = db.get(Site, site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    ensure_site_access(user, site_id)
    authorization = request.headers.get("Authorization", "")
    if authorization.lower().startswith("bearer "):
        claims = decode_token(authorization[7:].strip())
        if claims.get("scope") == "twin" and int(claims.get("site_id", 0)) != site_id:
            raise HTTPException(status_code=403, detail="孪生令牌与水库不匹配")

    stations = db.scalars(select(Station).where(Station.site_id == site_id).order_by(Station.id)).all()
    alarms = db.scalars(
        select(Alarm)
        .where(Alarm.site_id == site_id, Alarm.status.in_(["open", "acked"]))
        .order_by(Alarm.triggered_at.desc())
    ).all()

    highest_level: dict[int, int] = {}
    for alarm in alarms:
        current = highest_level.get(alarm.station_id)
        if current is None or alarm.level < current:
            highest_level[alarm.station_id] = alarm.level

    station_ids = [station.id for station in stations]
    by_station: dict[int, list[Measurement]] = {station.id: [] for station in stations}
    latest_any: dict[int, Measurement] = {}
    if station_ids:
        ranked = (
            select(
                Measurement.id.label("id"),
                func.row_number()
                .over(
                    partition_by=Measurement.station_id,
                    order_by=(Measurement.ts.desc(), Measurement.id.desc()),
                )
                .label("rn"),
            )
            .join(Station, Station.id == Measurement.station_id)
            .where(
                Measurement.site_id == site_id,
                Measurement.station_id.in_(station_ids),
                Measurement.metric == Station.metric,
                Measurement.quality == "ok",
            )
            .subquery()
        )
        measurement_ids = db.scalars(select(ranked.c.id).where(ranked.c.rn <= points)).all()
        if measurement_ids:
            rows = db.scalars(
                select(Measurement)
                .where(Measurement.id.in_(measurement_ids))
                .order_by(Measurement.station_id, Measurement.ts)
            ).all()
            for row in rows:
                by_station.setdefault(row.station_id, []).append(row)

        # 最新一条不限质量，用于说明“当前值是否是历史回退”。
        latest_ranked = (
            select(
                Measurement.id.label("id"),
                func.row_number()
                .over(
                    partition_by=Measurement.station_id,
                    order_by=(Measurement.ts.desc(), Measurement.id.desc()),
                )
                .label("rn"),
            )
            .join(Station, Station.id == Measurement.station_id)
            .where(
                Measurement.site_id == site_id,
                Measurement.station_id.in_(station_ids),
                Measurement.metric == Station.metric,
            )
            .subquery()
        )
        latest_ids = db.scalars(select(latest_ranked.c.id).where(latest_ranked.c.rn == 1)).all()
        if latest_ids:
            for row in db.scalars(select(Measurement).where(Measurement.id.in_(latest_ids))).all():
                latest_any[row.station_id] = row

    payload_stations = []
    for station in stations:
        rows = by_station.get(station.id, [])
        latest = rows[-1] if rows else None
        newest = latest_any.get(station.id)
        quality_note = None
        if newest is not None and newest.quality != "ok":
            quality_label = {"suspect": "可疑", "bad": "剔除"}.get(newest.quality, newest.quality)
            quality_note = f"最新上报数据被标记为{quality_label}，当前展示上一有效值"
        level = highest_level.get(station.id)
        tone = "danger" if level is not None and level <= 2 else "warn" if level is not None else "normal"
        payload_stations.append(
            {
                "id": station.id,
                "code": station.code,
                "telemetry_code": station.telemetry_code,
                "name": station.name,
                "type": station.type,
                "metric": station.metric,
                "metric_label": label_for(station.metric),
                "unit": unit_for(station.metric, station.unit),
                "decimals": DECIMALS.get(station.unit, 2),
                "value": latest.value if latest else None,
                "ts": latest.ts.isoformat() if latest else None,
                "data_age_minutes": (
                    max(0, int((now - latest.ts).total_seconds() // 60)) if latest else None
                ),
                "status": station.status,
                "last_seen_at": station.last_seen_at.isoformat() if station.last_seen_at else None,
                "expected_interval_minutes": station.expected_interval_minutes,
                "quality": latest.quality if latest else None,
                "latest_sample_ts": newest.ts.isoformat() if newest else None,
                "latest_sample_value": newest.value if newest else None,
                "latest_sample_quality": newest.quality if newest else None,
                "quality_note": quality_note,
                "tone": tone,
                "source": "平台实时" if latest else "平台（暂无数据）",
                "series": [{"ts": row.ts.isoformat(), "value": row.value} for row in rows],
            }
        )

    return {
        "site": {
            "id": site.id,
            "code": site.code,
            "name": site.name,
            "region": site.region,
            "flood_limit_level": site.flood_limit_level,
            "crest_elevation": site.crest_elevation,
        },
        "generated_at": platform_now().isoformat(),
        "stations": payload_stations,
        "alarms": [
            {
                "id": alarm.id,
                "station_id": alarm.station_id,
                "level": alarm.level,
                "value": alarm.value,
                "message": alarm.message,
                "status": alarm.status,
                "triggered_at": alarm.triggered_at.isoformat(),
            }
            for alarm in alarms
        ],
    }
