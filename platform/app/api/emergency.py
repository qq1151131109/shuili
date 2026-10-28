"""应急响应：响应启动、处置、结束与复盘留痕。

平台只记录响应过程，不替代属地政府或防汛指挥机构的决策，也不自动启动响应。
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import platform_now
from ..db import get_db
from ..models import Alarm, EmergencyEvent, Site, User
from ..schemas import (
    EmergencyEventClose,
    EmergencyEventCreate,
    EmergencyEventOut,
    EmergencyEventUpdate,
)
from ..security import ensure_site_access, get_current_user, require_roles
from ..services import emergency as emergency_service

router = APIRouter(prefix="/api/emergency", tags=["emergency"])

LEVELS = {"I", "II", "III", "IV"}
EVENT_TYPES = {"flood", "landslide", "seepage", "damage", "power", "other"}


def _site(db: Session, user: User, site_id: int) -> Site:
    ensure_site_access(user, site_id)
    site = db.get(Site, site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    return site


def _event_or_404(db: Session, event_id: int, user: User) -> EmergencyEvent:
    event = db.get(EmergencyEvent, event_id)
    if event is None:
        raise HTTPException(status_code=404, detail="应急事件不存在")
    ensure_site_access(user, event.site_id)
    return event


@router.get("/events", response_model=list[EmergencyEventOut])
def list_events(
    site_id: int,
    status: str | None = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _site(db, user, site_id)
    stmt = select(EmergencyEvent).where(EmergencyEvent.site_id == site_id)
    if status:
        statuses = [item.strip() for item in status.split(",") if item.strip()]
        if not statuses or any(item not in {"active", "closed"} for item in statuses):
            raise HTTPException(status_code=422, detail="状态筛选不合法")
        stmt = stmt.where(EmergencyEvent.status.in_(statuses))
    return db.scalars(
        stmt.order_by(EmergencyEvent.started_at.desc(), EmergencyEvent.id.desc()).limit(limit)
    ).all()


@router.post("/events", response_model=EmergencyEventOut, status_code=201)
def start_event(
    payload: EmergencyEventCreate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
):
    _site(db, user, payload.site_id)
    if payload.event_type not in EVENT_TYPES:
        raise HTTPException(status_code=422, detail="事件类型不合法")
    if payload.level not in LEVELS:
        raise HTTPException(status_code=422, detail="响应级别不合法")
    if payload.alarm_id is not None:
        alarm = db.get(Alarm, payload.alarm_id)
        if alarm is None or alarm.site_id != payload.site_id:
            raise HTTPException(status_code=422, detail="预警不存在或不属于该水库")
    now = platform_now()
    event = EmergencyEvent(
        **payload.model_dump(exclude={"started_at", "title"}),
        title=payload.title.strip(),
        started_at=payload.started_at or now,
        status="active",
        started_by=user.full_name or user.username,
        created_at=now,
        updated_at=now,
    )
    db.add(event)
    db.commit()
    db.refresh(event)
    return event


@router.patch("/events/{event_id}", response_model=EmergencyEventOut)
def update_event(
    event_id: int,
    payload: EmergencyEventUpdate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
):
    event = _event_or_404(db, event_id, user)
    if event.status != "active":
        raise HTTPException(status_code=409, detail="已结束的响应不能修改")
    updates = payload.model_dump(exclude_unset=True)
    for key, value in updates.items():
        setattr(event, key, value)
    event.updated_at = platform_now()
    db.commit()
    db.refresh(event)
    return event


@router.post("/events/{event_id}/close", response_model=EmergencyEventOut)
def close_event(
    event_id: int,
    payload: EmergencyEventClose,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
):
    event = _event_or_404(db, event_id, user)
    if event.status == "closed":
        raise HTTPException(status_code=409, detail="该响应已结束")
    review = payload.review.strip()
    if not review:
        raise HTTPException(status_code=422, detail="请填写响应结束说明与复盘")
    now = platform_now()
    event.status = "closed"
    event.closed_by = user.full_name or user.username
    event.closed_at = now
    event.review = review
    event.updated_at = now
    db.commit()
    db.refresh(event)
    return event


@router.get("/summary")
def summary(
    site_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _site(db, user, site_id)
    data = emergency_service.summary_for_site(db, site_id)
    return {**data, "active": [EmergencyEventOut.model_validate(item) for item in data["active"]]}
