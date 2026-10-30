"""调度运用：调度计划、调度指令与指令闭环。

平台只登记管理单位编制/批准的调度计划和有权人员下达的调度指令，
不根据预报结果自动生成指令，也不自动执行闸门操作。
"""

from __future__ import annotations

from datetime import timedelta

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..config import platform_now, to_platform_naive
from ..db import get_db
from ..models import DamBreakTarget, DispatchNotice, DispatchOrder, DispatchPlan, GateOperation, Site, User
from ..schemas import (
    DispatchNoticeIn,
    DispatchNoticeOut,
    DispatchOrderAction,
    DispatchOrderClose,
    DispatchOrderCreate,
    DispatchOrderOut,
    DispatchPlanCreate,
    DispatchPlanOut,
    DispatchPlanUpdate,
)
from ..security import ensure_site_access, get_current_user, require_roles
from ..services.attachments import save_attachment

router = APIRouter(prefix="/api/dispatch", tags=["dispatch"])

PLAN_TYPES = {"annual", "flood", "benefit", "emergency"}
ORDER_TRANSITIONS = {
    "draft": {"issued", "cancelled"},
    "issued": {"acknowledged", "closed", "cancelled"},
    "acknowledged": {"closed", "cancelled"},
}


def _site(db: Session, user: User, site_id: int) -> Site:
    ensure_site_access(user, site_id)
    site = db.get(Site, site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    return site


def _plan_or_404(db: Session, plan_id: int, user: User) -> DispatchPlan:
    plan = db.get(DispatchPlan, plan_id)
    if plan is None:
        raise HTTPException(status_code=404, detail="调度计划不存在")
    ensure_site_access(user, plan.site_id)
    return plan


def _order_or_404(db: Session, order_id: int, user: User) -> DispatchOrder:
    order = db.get(DispatchOrder, order_id)
    if order is None:
        raise HTTPException(status_code=404, detail="调度指令不存在")
    ensure_site_access(user, order.site_id)
    return order


def _archive_other_active(db: Session, plan: DispatchPlan) -> None:
    if plan.status != "active":
        return
    others = db.scalars(
        select(DispatchPlan).where(
            DispatchPlan.site_id == plan.site_id,
            DispatchPlan.plan_type == plan.plan_type,
            DispatchPlan.id != plan.id,
            DispatchPlan.status == "active",
        )
    ).all()
    for other in others:
        other.status = "archived"
        other.updated_at = platform_now()


@router.get("/plans", response_model=list[DispatchPlanOut])
def list_plans(
    site_id: int,
    plan_year: int | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _site(db, user, site_id)
    stmt = select(DispatchPlan).where(DispatchPlan.site_id == site_id)
    if plan_year is not None:
        stmt = stmt.where(DispatchPlan.plan_year == plan_year)
    return db.scalars(
        stmt.order_by(DispatchPlan.plan_year.desc(), DispatchPlan.id.desc())
    ).all()


@router.post("/plans", response_model=DispatchPlanOut, status_code=201)
def create_plan(
    payload: DispatchPlanCreate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
):
    _site(db, user, payload.site_id)
    if not payload.title.strip():
        raise HTTPException(status_code=422, detail="请填写计划名称")
    if payload.plan_type not in PLAN_TYPES:
        raise HTTPException(status_code=422, detail="计划类型不合法")
    if payload.status == "active" and (not payload.approved_by.strip() or payload.approved_on is None):
        raise HTTPException(status_code=422, detail="计划生效前请填写批准单位和批准日期")
    now = platform_now()
    plan = DispatchPlan(
        **payload.model_dump(exclude={"title"}),
        title=payload.title.strip(),
        created_at=now,
        updated_at=now,
    )
    db.add(plan)
    db.flush()
    _archive_other_active(db, plan)
    db.commit()
    db.refresh(plan)
    return plan


@router.patch("/plans/{plan_id}", response_model=DispatchPlanOut)
def update_plan(
    plan_id: int,
    payload: DispatchPlanUpdate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
):
    plan = _plan_or_404(db, plan_id, user)
    updates = payload.model_dump(exclude_unset=True)
    if "title" in updates:
        title = str(updates["title"] or "").strip()
        if not title:
            raise HTTPException(status_code=422, detail="请填写计划名称")
        updates["title"] = title
    if updates.get("plan_type") and updates["plan_type"] not in PLAN_TYPES:
        raise HTTPException(status_code=422, detail="计划类型不合法")
    for key, value in updates.items():
        setattr(plan, key, value)
    if plan.status == "active" and (not (plan.approved_by or "").strip() or plan.approved_on is None):
        raise HTTPException(status_code=422, detail="计划生效前请填写批准单位和批准日期")
    plan.updated_at = platform_now()
    _archive_other_active(db, plan)
    db.commit()
    db.refresh(plan)
    return plan


@router.post("/plans/{plan_id}/attachment", response_model=DispatchPlanOut)
async def upload_plan_attachment(
    plan_id: int,
    file: UploadFile = File(...),
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
):
    """上传调度计划批复文件；生效计划必须能追溯到批准单位与批复件。"""
    plan = _plan_or_404(db, plan_id, user)
    saved = await save_attachment(file, "dispatch", plan.site_id)
    plan.file_url = saved["url"]
    plan.file_name = saved["name"]
    plan.updated_at = platform_now()
    db.commit()
    db.refresh(plan)
    return plan


def _next_order_no(db: Session, site_id: int) -> str:
    year = platform_now().year
    count = db.scalar(
        select(func.count())
        .select_from(DispatchOrder)
        .where(DispatchOrder.site_id == site_id, DispatchOrder.order_no.like(f"DD-{year}-%"))
    ) or 0
    return f"DD-{year}-{count + 1:03d}"


@router.get("/orders", response_model=list[DispatchOrderOut])
def list_orders(
    site_id: int,
    status: str | None = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _site(db, user, site_id)
    stmt = select(DispatchOrder).where(DispatchOrder.site_id == site_id)
    if status:
        statuses = [item.strip() for item in status.split(",") if item.strip()]
        if not statuses:
            raise HTTPException(status_code=422, detail="状态筛选不合法")
        stmt = stmt.where(DispatchOrder.status.in_(statuses))
    return db.scalars(
        stmt.order_by(DispatchOrder.created_at.desc(), DispatchOrder.id.desc()).limit(limit)
    ).all()


@router.post("/orders", response_model=DispatchOrderOut, status_code=201)
def create_order(
    payload: DispatchOrderCreate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
):
    _site(db, user, payload.site_id)
    if not payload.title.strip():
        raise HTTPException(status_code=422, detail="请填写指令标题")
    if not payload.instruction.strip():
        raise HTTPException(status_code=422, detail="请填写指令内容")
    if payload.target_level is None and payload.target_opening_pct is None:
        raise HTTPException(status_code=422, detail="请至少填写目标水位或目标开度之一")
    now = platform_now()
    order = DispatchOrder(
        site_id=payload.site_id,
        order_no=_next_order_no(db, payload.site_id),
        title=payload.title.strip(),
        instruction=payload.instruction.strip(),
        basis=payload.basis,
        target_level=payload.target_level,
        target_opening_pct=payload.target_opening_pct,
        downstream_notice_required=payload.downstream_notice_required,
        status="draft",
        drafted_by=user.full_name or user.username,
        created_at=now,
        updated_at=now,
    )
    db.add(order)
    db.commit()
    db.refresh(order)
    return order


ORDER_STATUS_LABEL = {"draft": "草稿", "issued": "已下达", "acknowledged": "已回令", "closed": "已关闭", "cancelled": "已取消"}


def _require_transition(order: DispatchOrder, target: str, action: str) -> None:
    """状态流转只认 ORDER_TRANSITIONS 这一份定义。

    以前每个端点各写一套允许集合，而常量放在旁边没人用，两边只改一处就会
    出现「常量说能、实现说不能」的漂移。
    """
    if target not in ORDER_TRANSITIONS.get(order.status, set()):
        raise HTTPException(
            status_code=409,
            detail=f"当前状态「{ORDER_STATUS_LABEL.get(order.status, order.status)}」不能{action}",
        )


@router.post("/orders/{order_id}/issue", response_model=DispatchOrderOut)
def issue_order(
    order_id: int,
    payload: DispatchOrderAction,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
):
    order = _order_or_404(db, order_id, user)
    _require_transition(order, "issued", "下达")
    now = platform_now()
    order.status = "issued"
    order.issued_by = user.full_name or user.username
    order.issued_at = now
    order.updated_at = now
    if payload.note:
        order.basis = f"{order.basis}；下达说明：{payload.note}" if order.basis else f"下达说明：{payload.note}"
    db.commit()
    db.refresh(order)
    return order


@router.post("/orders/{order_id}/acknowledge", response_model=DispatchOrderOut)
def acknowledge_order(
    order_id: int,
    payload: DispatchOrderAction,
    user: User = Depends(require_roles("admin", "manager", "inspector")),
    db: Session = Depends(get_db),
):
    order = _order_or_404(db, order_id, user)
    _require_transition(order, "acknowledged", "回令")
    now = platform_now()
    order.status = "acknowledged"
    order.acknowledged_by = user.full_name or user.username
    order.acknowledged_at = now
    order.updated_at = now
    if payload.note:
        order.feedback = f"回令：{payload.note}"
    db.commit()
    db.refresh(order)
    return order


@router.post("/orders/{order_id}/close", response_model=DispatchOrderOut)
def close_order(
    order_id: int,
    payload: DispatchOrderClose,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
):
    order = _order_or_404(db, order_id, user)
    _require_transition(order, "closed", "关闭")
    feedback = payload.feedback.strip()
    if not feedback:
        raise HTTPException(status_code=422, detail="请填写执行结果与复盘说明")
    now = platform_now()
    order.status = "closed"
    order.closed_by = user.full_name or user.username
    order.closed_at = now
    order.feedback = feedback
    order.updated_at = now
    db.commit()
    db.refresh(order)
    return order


@router.post("/orders/{order_id}/cancel", response_model=DispatchOrderOut)
def cancel_order(
    order_id: int,
    payload: DispatchOrderAction,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
):
    order = _order_or_404(db, order_id, user)
    _require_transition(order, "cancelled", "取消")
    note = payload.note.strip() or "未填写原因"
    order.status = "cancelled"
    order.feedback = f"已取消：{note}"
    order.updated_at = platform_now()
    db.commit()
    db.refresh(order)
    return order


@router.get("/orders/{order_id}/notices", response_model=list[DispatchNoticeOut])
def list_notices(
    order_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[DispatchNoticeOut]:
    """下游通知记录：督查与事故调查时按指令查「通知了谁、几点、对方是否确认」。"""
    order = _order_or_404(db, order_id, user)
    rows = db.scalars(
        select(DispatchNotice)
        .where(DispatchNotice.order_id == order.id)
        .order_by(DispatchNotice.notified_at)
    ).all()
    return [DispatchNoticeOut.model_validate(row) for row in rows]


@router.post("/orders/{order_id}/notices", response_model=DispatchNoticeOut, status_code=201)
def create_notice(
    order_id: int,
    payload: DispatchNoticeIn,
    user: User = Depends(require_roles("admin", "manager", "inspector")),
    db: Session = Depends(get_db),
):
    """登记一次下游通知。

    平台不自动发送：现实中的电话、广播、上门通知完成后在此补登，因此允许在指令
    任何状态（含已关闭）补登，便于事后追溯；通知时间不能晚于当前时间。
    """
    order = _order_or_404(db, order_id, user)
    target_id = payload.target_id
    target_name = payload.target_name.strip()
    if target_id is not None:
        target = db.get(DamBreakTarget, target_id)
        if target is None or target.site_id != order.site_id:
            raise HTTPException(status_code=422, detail="下游对象不存在或不属于该水库")
        target_name = target_name or target.name
    if not target_name:
        raise HTTPException(status_code=422, detail="请选择下游对象或填写通知对象名称")

    notified_at = to_platform_naive(payload.notified_at) or platform_now()
    if notified_at > platform_now() + timedelta(minutes=5):
        raise HTTPException(status_code=422, detail="通知时间不能晚于当前时间")

    now = platform_now()
    notice = DispatchNotice(
        site_id=order.site_id,
        order_id=order.id,
        target_id=target_id,
        target_name=target_name,
        channel=payload.channel,
        contact=payload.contact,
        notified_at=notified_at,
        notified_by=user.full_name or user.username,
        acknowledged=payload.acknowledged,
        acknowledged_at=notified_at if payload.acknowledged else None,
        note=payload.note,
        created_at=now,
    )
    db.add(notice)
    db.commit()
    db.refresh(notice)
    return DispatchNoticeOut.model_validate(notice)


@router.get("/summary")
def summary(
    site_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _site(db, user, site_id)
    active_plan = db.scalars(
        select(DispatchPlan)
        .where(DispatchPlan.site_id == site_id, DispatchPlan.status == "active")
        .order_by(DispatchPlan.plan_year.desc(), DispatchPlan.id.desc())
    ).first()
    orders = db.scalars(select(DispatchOrder).where(DispatchOrder.site_id == site_id)).all()
    since = platform_now() - timedelta(days=30)
    linked_operations = db.scalar(
        select(func.count())
        .select_from(GateOperation)
        .where(
            GateOperation.site_id == site_id,
            GateOperation.dispatch_order_id.is_not(None),
            GateOperation.status == "executed",
        )
    ) or 0
    return {
        "active_plan": DispatchPlanOut.model_validate(active_plan) if active_plan else None,
        "open_orders": sum(1 for item in orders if item.status in {"issued", "acknowledged"}),
        "awaiting_ack": sum(1 for item in orders if item.status == "issued"),
        "closed_30d": sum(1 for item in orders if item.closed_at is not None and item.closed_at >= since),
        "linked_operations": linked_operations,
        "note": "调度指令由有权限人员下达和关闭；平台不自动生成、不自动执行指令。",
    }
