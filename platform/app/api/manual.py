"""人工观测录入接口。

技术人员按规程实测的观测项（浸润线、渗流量、表面变形、人工水尺读数等）
经此接口写入 measurements 主链，与遥测数据同一口径参与过程线与预警，
但计入独立来源，不参与设备到报率考核。
"""

from __future__ import annotations

from datetime import datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..config import platform_now, to_platform_naive
from ..db import get_db
from ..models import MANUAL_SOURCE, Measurement, Site, Station, User
from ..schemas import ManualObservationCreatedOut, ManualObservationIn, ManualObservationOut
from ..security import ensure_site_access, get_current_user, require_roles
from ..services import manual

router = APIRouter(prefix="/api/manual-observations", tags=["manual-observations"])

# 一线作业角色都可以录：技术员（manager）和巡查员（inspector）都会实测。
MANUAL_ROLES = ("admin", "manager", "inspector")


@router.get("/options")
def metric_options(user: User = Depends(get_current_user)) -> dict:
    """可人工录入的指标与单位，供前端下拉使用，避免前后端各写一份白名单。"""
    return {
        "metrics": manual.manual_metric_options(),
        "note": "只收人工能实测的物理量；闸门开度、荷重、电池电压等设备状态量不允许人工录入。",
    }


@router.post("", response_model=ManualObservationCreatedOut)
def create_observation(
    payload: ManualObservationIn,
    user: User = Depends(require_roles(*MANUAL_ROLES)),
    db: Session = Depends(get_db),
) -> dict:
    site = db.get(Site, payload.site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    ensure_site_access(user, payload.site_id)

    station = db.get(Station, payload.station_id)
    if station is None:
        raise HTTPException(status_code=404, detail="测站不存在")
    if station.site_id != payload.site_id:
        raise HTTPException(status_code=422, detail="测站不属于该水库")

    if payload.metric not in manual.MANUAL_METRICS:
        raise HTTPException(
            status_code=422,
            detail=f"指标 {payload.metric} 不支持人工录入，可选：{'、'.join(manual.MANUAL_METRICS)}",
        )

    when = to_platform_naive(payload.ts)
    if when is not None and when > platform_now() + timedelta(minutes=5):
        raise HTTPException(status_code=422, detail="观测时间不能晚于当前时间")

    try:
        record, alarms = manual.record(
            db,
            station=station,
            metric=payload.metric,
            value=payload.value,
            ts=when,
            observer=user.username,
            weather=payload.weather,
            note=payload.note,
            photo_url=payload.photo_url,
        )
    except manual.DuplicateObservation as exc:
        raise HTTPException(
            status_code=409,
            detail=(
                f"该测站在 {exc.existing.ts:%Y-%m-%d %H:%M} 已有 {manual.describe(exc.existing, station)['metric_label']} 观测，"
                "请核对时间，或先剔除原记录再重新录入"
            ),
        ) from exc
    try:
        db.commit()
    except IntegrityError as exc:
        # 并发重复提交时上面的预检会同时通过，靠唯一索引兜底；
        # 这里翻译成和串行一样的 409，不要漏成 500。
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="该测站在此时间点已有同指标观测，请核对时间，或先剔除原记录再重新录入",
        ) from exc
    db.refresh(record)
    body = manual.describe(record, station)
    body["alarms"] = [
        {"id": alarm.id, "level": alarm.level, "message": alarm.message} for alarm in alarms
    ]
    return body


@router.get("", response_model=list[ManualObservationOut])
def list_observations(
    site_id: int,
    station_id: int | None = None,
    limit: int = Query(default=50, ge=1, le=500),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    ensure_site_access(user, site_id)
    stmt = (
        select(Measurement, Station)
        .join(Station, Station.id == Measurement.station_id)
        .where(Measurement.site_id == site_id, Measurement.source == MANUAL_SOURCE)
        .order_by(Measurement.ts.desc())
        .limit(limit)
    )
    if station_id is not None:
        stmt = stmt.where(Measurement.station_id == station_id)
    return [manual.describe(row, station) for row, station in db.execute(stmt).all()]
