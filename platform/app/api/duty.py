"""值班交接与叫应台账。

值班安排、交接班和叫应结果都由人员登记；短信/语音发送成功只代表通知发出，
不代表对方应答，叫应率以人工登记的应答结果为准。
"""

from __future__ import annotations

from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import platform_now, to_platform_naive
from ..db import get_db
from ..models import Alarm, CalloutRecord, DutyShift, Site, User
from ..schemas import (
    CalloutAnswer,
    CalloutCreate,
    CalloutOut,
    DutyShiftCreate,
    DutyShiftHandover,
    DutyShiftOut,
)
from ..security import ensure_site_access, get_current_user, require_roles

router = APIRouter(prefix="/api/duty", tags=["duty"])


def _site(db: Session, user: User, site_id: int) -> Site:
    ensure_site_access(user, site_id)
    site = db.get(Site, site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    return site


def _shift_or_404(db: Session, shift_id: int, user: User) -> DutyShift:
    shift = db.get(DutyShift, shift_id)
    if shift is None:
        raise HTTPException(status_code=404, detail="值班记录不存在")
    ensure_site_access(user, shift.site_id)
    return shift


def _callout_or_404(db: Session, callout_id: int, user: User) -> CalloutRecord:
    record = db.get(CalloutRecord, callout_id)
    if record is None:
        raise HTTPException(status_code=404, detail="叫应记录不存在")
    ensure_site_access(user, record.site_id)
    return record


@router.get("/shifts", response_model=list[DutyShiftOut])
def list_shifts(
    site_id: int,
    limit: int = Query(default=60, ge=1, le=200),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _site(db, user, site_id)
    return db.scalars(
        select(DutyShift)
        .where(DutyShift.site_id == site_id)
        .order_by(DutyShift.shift_date.desc(), DutyShift.id.desc())
        .limit(limit)
    ).all()


@router.post("/shifts", response_model=DutyShiftOut, status_code=201)
def create_shift(
    payload: DutyShiftCreate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
):
    _site(db, user, payload.site_id)
    if not payload.leader.strip():
        raise HTTPException(status_code=422, detail="请填写带班领导")
    now = platform_now()
    if payload.status == "on_duty":
        active = db.scalars(
            select(DutyShift).where(
                DutyShift.site_id == payload.site_id, DutyShift.status == "on_duty"
            )
        ).first()
        if active is not None:
            raise HTTPException(
                status_code=409,
                detail=f"{active.shift_date} {active.leader} 的班次仍在岗，请先完成交接班再安排新班次",
            )
    shift = DutyShift(
        **payload.model_dump(),
        created_by=user.full_name or user.username,
        started_at=now if payload.status == "on_duty" else None,
        created_at=now,
        updated_at=now,
    )
    db.add(shift)
    db.commit()
    db.refresh(shift)
    return shift


@router.post("/shifts/{shift_id}/handover", response_model=DutyShiftOut)
def handover_shift(
    shift_id: int,
    payload: DutyShiftHandover,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
):
    shift = _shift_or_404(db, shift_id, user)
    if shift.status == "handed_over":
        raise HTTPException(status_code=409, detail="该班次已完成交接")
    if not payload.handover_note.strip():
        raise HTTPException(status_code=422, detail="请填写本班交接事项")
    now = platform_now()
    shift.status = "handed_over"
    shift.handover_note = payload.handover_note.strip()
    shift.incoming_note = payload.incoming_note.strip()
    shift.ended_at = now
    shift.updated_at = now
    db.commit()
    db.refresh(shift)
    return shift


@router.get("/callouts", response_model=list[CalloutOut])
def list_callouts(
    site_id: int,
    days: int = Query(default=30, ge=1, le=90),
    answered: bool | None = Query(default=None),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _site(db, user, site_id)
    since = platform_now() - timedelta(days=days)
    stmt = select(CalloutRecord).where(
        CalloutRecord.site_id == site_id, CalloutRecord.notified_at >= since
    )
    if answered is not None:
        stmt = stmt.where(CalloutRecord.answered.is_(answered))
    return db.scalars(
        stmt.order_by(CalloutRecord.notified_at.desc(), CalloutRecord.id.desc()).limit(200)
    ).all()


@router.post("/callouts", response_model=CalloutOut, status_code=201)
def create_callout(
    payload: CalloutCreate,
    user: User = Depends(require_roles("admin", "manager", "inspector")),
    db: Session = Depends(get_db),
):
    _site(db, user, payload.site_id)
    if payload.alarm_id is not None:
        alarm = db.get(Alarm, payload.alarm_id)
        if alarm is None or alarm.site_id != payload.site_id:
            raise HTTPException(status_code=422, detail="预警不存在或不属于该水库")
    now = platform_now()
    record = CalloutRecord(
        **payload.model_dump(exclude={"notified_at"}),
        notified_at=to_platform_naive(payload.notified_at) or now,
        recorded_by=user.full_name or user.username,
        created_at=now,
    )
    db.add(record)
    db.commit()
    db.refresh(record)
    return record


@router.post("/callouts/{callout_id}/answer", response_model=CalloutOut)
def answer_callout(
    callout_id: int,
    payload: CalloutAnswer,
    user: User = Depends(require_roles("admin", "manager", "inspector")),
    db: Session = Depends(get_db),
):
    record = _callout_or_404(db, callout_id, user)
    if record.answered:
        raise HTTPException(status_code=409, detail="该叫应已登记应答")
    record.answered = True
    record.answered_at = payload.answered_at or platform_now()
    record.answer_method = payload.answer_method.strip()
    if payload.note:
        record.note = f"{record.note}；应答记录：{payload.note}" if record.note else payload.note
    db.commit()
    db.refresh(record)
    return record


@router.get("/summary")
def summary(
    site_id: int,
    days: int = Query(default=30, ge=1, le=90),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _site(db, user, site_id)
    today = platform_now().date()
    today_shifts = db.scalars(
        select(DutyShift)
        .where(DutyShift.site_id == site_id, DutyShift.shift_date == today)
        .order_by(DutyShift.id.desc())
    ).all()
    on_duty = db.scalars(
        select(DutyShift).where(DutyShift.site_id == site_id, DutyShift.status == "on_duty")
    ).all()
    since = platform_now() - timedelta(days=days)
    callouts = db.scalars(
        select(CalloutRecord).where(
            CalloutRecord.site_id == site_id, CalloutRecord.notified_at >= since
        )
    ).all()
    notified = len(callouts)
    answered = sum(1 for item in callouts if item.answered)
    return {
        "today_shifts": [DutyShiftOut.model_validate(item) for item in today_shifts],
        "on_duty": [DutyShiftOut.model_validate(item) for item in on_duty],
        "callout_notified": notified,
        "callout_answered": answered,
        "callout_rate": round(answered / notified, 4) if notified else None,
        "callout_days": days,
        "note": "叫应率＝人工登记已应答条数 ÷ 已通知条数；通知发送成功不计为应答。",
    }
