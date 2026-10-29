"""入侵检测告警：视频智能分析结果接入与现场处置。

口径：
- 视频智能分析未接入时，页面只显示「未接入」；事件支持视频平台按设备密钥推送
  （source=vms）与现场人工上报（source=manual），两者在列表里分开标注。
- 平台不生成任何模拟告警；没有事件就是空列表。
- 处置只做知悉/关闭与留痕，不联动门禁或广播。
"""

from __future__ import annotations

from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import platform_now, to_platform_naive
from ..db import get_db
from ..models import IntrusionEvent, Site, User, VideoChannel
from ..schemas import IntrusionEventAction, IntrusionEventCreate, IntrusionEventOut
from ..security import ensure_site_access, get_current_user, require_ingest_key, require_roles

router = APIRouter(prefix="/api/intrusion", tags=["intrusion"])

OPEN_STATUSES = ("open", "acked")


def _site(db: Session, user: User, site_id: int) -> Site:
    ensure_site_access(user, site_id)
    site = db.get(Site, site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    return site


def _event_or_404(db: Session, event_id: int, user: User) -> IntrusionEvent:
    event = db.get(IntrusionEvent, event_id)
    if event is None:
        raise HTTPException(status_code=404, detail="事件不存在")
    ensure_site_access(user, event.site_id)
    return event


@router.get("/events", response_model=list[IntrusionEventOut])
def list_events(
    site_id: int,
    status: str | None = Query(default=None, pattern="^(open|acked|closed)$"),
    limit: int = Query(default=100, ge=1, le=300),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[IntrusionEvent]:
    _site(db, user, site_id)
    query = select(IntrusionEvent).where(IntrusionEvent.site_id == site_id)
    if status:
        query = query.where(IntrusionEvent.status == status)
    return list(db.scalars(query.order_by(IntrusionEvent.occurred_at.desc()).limit(limit)).all())


@router.post("/events", response_model=IntrusionEventOut, status_code=201)
def create_event(
    payload: IntrusionEventCreate,
    user: User = Depends(require_roles("admin", "manager", "inspector")),
    db: Session = Depends(get_db),
) -> IntrusionEvent:
    """现场人工上报：source 固定 manual，锚点时间按平台业务时区落库。"""
    _site(db, user, payload.site_id)
    if payload.channel_id is not None:
        channel = db.get(VideoChannel, payload.channel_id)
        if channel is None or channel.site_id != payload.site_id:
            raise HTTPException(status_code=422, detail="视频通道不存在或不属于该水库")
    occurred_at = to_platform_naive(payload.occurred_at) or platform_now()
    event = IntrusionEvent(
        site_id=payload.site_id,
        channel_id=payload.channel_id,
        event_type=payload.event_type,
        occurred_at=occurred_at,
        confidence=payload.confidence,
        snapshot_url=payload.snapshot_url,
        status="open",
        source="manual",
        note=payload.note,
        created_at=platform_now(),
    )
    db.add(event)
    db.commit()
    db.refresh(event)
    return event


@router.post("/ingest", response_model=IntrusionEventOut, status_code=201)
def ingest_event(
    payload: IntrusionEventCreate,
    scope: list[int] | None = Depends(require_ingest_key),
    db: Session = Depends(get_db),
) -> IntrusionEvent:
    """视频平台推送：使用设备密钥，source 固定 vms，不参与用户权限。"""
    if scope is not None and payload.site_id not in scope:
        raise HTTPException(status_code=403, detail="该设备密钥无权向此水库推送事件")
    site = db.get(Site, payload.site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    if payload.channel_id is not None:
        channel = db.get(VideoChannel, payload.channel_id)
        if channel is None or channel.site_id != payload.site_id:
            raise HTTPException(status_code=422, detail="视频通道不存在或不属于该水库")
    occurred_at = to_platform_naive(payload.occurred_at) or platform_now()
    event = IntrusionEvent(
        site_id=payload.site_id,
        channel_id=payload.channel_id,
        event_type=payload.event_type,
        occurred_at=occurred_at,
        confidence=payload.confidence,
        snapshot_url=payload.snapshot_url,
        status="open",
        source="vms",
        note=payload.note,
        created_at=platform_now(),
    )
    db.add(event)
    db.commit()
    db.refresh(event)
    return event


@router.post("/events/{event_id}/action", response_model=IntrusionEventOut)
def act_on_event(
    event_id: int,
    payload: IntrusionEventAction,
    user: User = Depends(require_roles("admin", "manager", "inspector")),
    db: Session = Depends(get_db),
) -> IntrusionEvent:
    event = _event_or_404(db, event_id, user)
    if payload.status == "acked" and event.status != "open":
        raise HTTPException(status_code=409, detail="只有未处置事件可以确认知悉")
    event.status = payload.status
    if payload.note.strip():
        event.note = f"{event.note}\n{payload.note.strip()}".strip() if event.note else payload.note.strip()
    event.handled_by = user.full_name or user.username
    event.handled_at = platform_now()
    db.commit()
    db.refresh(event)
    return event


@router.get("/summary")
def summary(
    site_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    _site(db, user, site_id)
    events = list(
        db.scalars(
            select(IntrusionEvent)
            .where(IntrusionEvent.site_id == site_id)
            .order_by(IntrusionEvent.occurred_at.desc())
            .limit(500)
        ).all()
    )
    now = platform_now()
    open_events = [event for event in events if event.status in OPEN_STATUSES]
    recent = [event for event in events if event.occurred_at >= now - timedelta(days=7)]
    by_type: dict[str, int] = {}
    for event in open_events:
        by_type[event.event_type] = by_type.get(event.event_type, 0) + 1
    last_vms = next((event for event in events if event.source == "vms"), None)
    return {
        "event_total": len(events),
        "open_total": len(open_events),
        "recent_7d": len(recent),
        "by_type": by_type,
        "last_occurred_at": events[0].occurred_at.isoformat() if events else None,
        "last_vms_at": last_vms.occurred_at.isoformat() if last_vms else None,
        # 数据驱动：真的收到过视频平台推送才算链路打通
        "vms_feed": "receiving" if last_vms is not None else "not_connected",
        "note": "视频智能分析（闯入/越界/徘徊）未接入时不会生成告警；列表中的「接口推送」来自视频平台按设备密钥上报，「人工上报」由现场人员登记。",
    }
