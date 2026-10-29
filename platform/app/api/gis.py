"""一张图历史回放：取某一时刻各测站的读数，用于时间轴回看。

与 `/api/twin/snapshot` 的口径一致：只认测站主指标的 `ok` 观测，
在该时刻之前 `window_hours` 内找不到观测就如实标为“该时刻无数据”，
不拿更早的值或 0 顶替。
"""

from __future__ import annotations

from datetime import datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..config import platform_now, to_platform_naive
from ..db import get_db
from ..models import Measurement, Site, Station, User
from ..security import ensure_site_access, get_current_user

router = APIRouter(prefix="/api/gis", tags=["gis"])


@router.get("/state")
def historical_state(
    site_id: int,
    at: datetime,
    window_hours: float = Query(default=6.0, ge=0.5, le=72),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    site = db.get(Site, site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    ensure_site_access(user, site_id)
    at = to_platform_naive(at)
    now = platform_now()
    if at is None:
        at = now
    if at > now:
        at = now
    cutoff = at - timedelta(hours=window_hours)
    stations = list(db.scalars(select(Station).where(Station.site_id == site.id).order_by(Station.id)).all())
    station_ids = [station.id for station in stations]
    latest: dict[int, Measurement] = {}
    if station_ids:
        # 每个测站取该时刻之前最近的一条有效观测（按测站主指标过滤，避免混入副指标）。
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
                Measurement.site_id == site.id,
                Measurement.station_id.in_(station_ids),
                Measurement.metric == Station.metric,
                Measurement.quality == "ok",
                Measurement.ts >= cutoff,
                Measurement.ts <= at,
            )
            .subquery()
        )
        ids = db.scalars(select(ranked.c.id).where(ranked.c.rn == 1)).all()
        if ids:
            for row in db.scalars(select(Measurement).where(Measurement.id.in_(ids))).all():
                latest[row.station_id] = row
    rows = []
    for station in stations:
        hit = latest.get(station.id)
        rows.append(
            {
                "station_id": station.id,
                "code": station.code,
                "name": station.name,
                "metric": station.metric,
                "unit": station.unit,
                "value": hit.value if hit else None,
                "ts": hit.ts.isoformat() if hit else None,
                "quality": hit.quality if hit else None,
                "found": hit is not None,
                "lag_minutes": round((at - hit.ts).total_seconds() / 60) if hit else None,
            }
        )
    return {
        "site_id": site.id,
        "at": at.isoformat(),
        "window_hours": window_hours,
        "available": any(row["found"] for row in rows),
        "stations": rows,
        "reason": None
        if any(row["found"] for row in rows)
        else f"该时刻前 {window_hours:g} 小时内没有任何有效观测",
        "note": (
            "回放取每个测站在该时刻之前最近一条有效观测，超过窗口视为该时刻无数据；"
            "回放只反映历史读数，不代表当前设备在线状态和报警状态。"
        ),
    }
