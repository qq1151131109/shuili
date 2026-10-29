"""工程运管：工情资产、物业化管护、档案/安全鉴定、流量推算与运维体检。"""

from __future__ import annotations

import uuid
from datetime import date, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..config import platform_now, to_platform_naive
from ..db import get_db
from ..models import (
    Asset,
    AssetEvent,
    DischargeCurve,
    DispatchNotice,
    DispatchOrder,
    GateOperation,
    Hazard,
    InspectionTask,
    MaintenanceOrder,
    MaintenancePlan,
    Measurement,
    PlatformCheckPlan,
    PlatformCheckRun,
    SafetyAppraisal,
    ServiceContract,
    Site,
    SparePart,
    Station,
    User,
)
from ..services import station_status
from ..schemas import (
    MaintenanceOrderUpdate,
    AssetCreate,
    AssetEventCreate,
    AssetEventDecision,
    AssetEventOut,
    AssetOut,
    DischargeCurveCreate,
    DischargeCurveOut,
    GateOperationApprove,
    GateOperationCancel,
    GateOperationCreate,
    GateOperationExecute,
    GateOperationOut,
    MaintenanceComplete,
    MaintenanceOrderCreate,
    MaintenanceOrderOut,
    MaintenancePlanIn,
    MaintenancePlanOut,
    MaintenancePlanUpdate,
    PlatformCheckPlanCreate,
    PlatformCheckPlanOut,
    PlatformCheckRunIn,
    PlatformCheckRunOut,
    SafetyAppraisalCreate,
    SafetyAppraisalOut,
    SafetyAppraisalPatch,
    ServiceContractCreate,
    ServiceContractOut,
    SparePartCreate,
    SparePartOut,
)
from ..security import ensure_site_access, get_current_user, require_roles
from ..services import gate_ops, maintenance_plan
from ..services.patch import apply_patch

router = APIRouter(prefix="/api/ops", tags=["operations"])

ASSET_CATEGORIES = {"gate", "power", "communication", "lightning", "video", "termite", "civil", "other"}
ASSET_STATUSES = {"normal", "fault", "maintenance", "retired", "in_stock", "out_stock"}
# 设备全生命周期：申请类型 -> 审批通过后的资产状态
ASSET_EVENT_TRANSITIONS = {
    "in_stock": "in_stock",
    "out_stock": "out_stock",
    "recycle": "in_stock",
    "repair": "maintenance",
    "scrap": "retired",
}
ORDER_CATEGORIES = {"repair", "clean", "mow", "duty", "termite", "inspection", "other"}
ORDER_STATUSES = {"pending", "in_progress", "done", "overdue", "cancelled"}
APPRAISAL_CATEGORIES = {"registration", "appraisal", "identification", "reinforcement", "archive"}


def _site(db: Session, user: User, site_id: int) -> Site:
    site = db.get(Site, site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    ensure_site_access(user, site_id)
    return site


@router.get("/assets", response_model=list[AssetOut])
def list_assets(
    site_id: int,
    category: str | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[AssetOut]:
    ensure_site_access(user, site_id)
    stmt = select(Asset).where(Asset.site_id == site_id)
    if category:
        stmt = stmt.where(Asset.category == category)
    rows = db.scalars(stmt.order_by(Asset.category, Asset.code)).all()
    return [AssetOut.model_validate(row) for row in rows]


@router.post("/assets", response_model=AssetOut, status_code=201)
def create_asset(
    payload: AssetCreate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> AssetOut:
    if payload.category not in ASSET_CATEGORIES:
        raise HTTPException(status_code=422, detail="资产类别不合法")
    if payload.status not in ASSET_STATUSES:
        raise HTTPException(status_code=422, detail="资产状态不合法")
    _site(db, user, payload.site_id)
    exists = db.scalars(
        select(Asset).where(Asset.site_id == payload.site_id, Asset.code == payload.code)
    ).first()
    if exists:
        raise HTTPException(status_code=409, detail="资产编码已存在")
    asset = Asset(**payload.model_dump())
    db.add(asset)
    db.commit()
    db.refresh(asset)
    return AssetOut.model_validate(asset)


@router.patch("/assets/{asset_id}", response_model=AssetOut)
def update_asset(
    asset_id: int,
    payload: dict,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> AssetOut:
    asset = db.get(Asset, asset_id)
    if asset is None:
        raise HTTPException(status_code=404, detail="资产不存在")
    ensure_site_access(user, asset.site_id)
    if payload.get("status") and payload["status"] not in ASSET_STATUSES:
        raise HTTPException(status_code=422, detail="资产状态不合法")
    allowed = {
        "name", "category", "model", "manufacturer", "install_date", "location", "status",
        "last_check_at", "next_check_at", "responsible", "phone", "stream_url",
        "monthly_fee", "sim_number", "fee_expires_on", "doc_name", "doc_url", "manual_url",
        "notes",
    }
    try:
        apply_patch(asset, payload, allowed)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    db.commit()
    db.refresh(asset)
    return AssetOut.model_validate(asset)


@router.post("/assets/{asset_id}/check", response_model=AssetOut)
def check_asset(
    asset_id: int,
    user: User = Depends(require_roles("admin", "manager", "inspector")),
    db: Session = Depends(get_db),
) -> AssetOut:
    asset = db.get(Asset, asset_id)
    if asset is None:
        raise HTTPException(status_code=404, detail="资产不存在")
    ensure_site_access(user, asset.site_id)
    now = platform_now()
    asset.last_check_at = now
    asset.next_check_at = now + timedelta(days=30)
    db.commit()
    db.refresh(asset)
    return AssetOut.model_validate(asset)


def _asset_event_out(event: AssetEvent, asset: Asset) -> AssetEventOut:
    return AssetEventOut.model_validate(event).model_copy(
        update={"asset_code": asset.code, "asset_name": asset.name}
    )


@router.get("/asset-events", response_model=list[AssetEventOut])
def list_asset_events(
    site_id: int,
    asset_id: int | None = None,
    status: str | None = None,
    limit: int = Query(default=200, ge=1, le=500),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[AssetEventOut]:
    ensure_site_access(user, site_id)
    stmt = (
        select(AssetEvent, Asset)
        .join(Asset, Asset.id == AssetEvent.asset_id)
        .where(AssetEvent.site_id == site_id)
        .order_by(AssetEvent.created_at.desc(), AssetEvent.id.desc())
        .limit(limit)
    )
    if asset_id is not None:
        stmt = stmt.where(AssetEvent.asset_id == asset_id)
    if status:
        stmt = stmt.where(AssetEvent.status == status)
    return [_asset_event_out(event, asset) for event, asset in db.execute(stmt).all()]


@router.post("/asset-events", response_model=AssetEventOut, status_code=201)
def create_asset_event(
    payload: AssetEventCreate,
    user: User = Depends(require_roles("admin", "manager", "inspector")),
    db: Session = Depends(get_db),
) -> AssetEventOut:
    if payload.event_type not in ASSET_EVENT_TRANSITIONS:
        raise HTTPException(status_code=422, detail="设备流转类型不合法")
    _site(db, user, payload.site_id)
    asset = db.get(Asset, payload.asset_id)
    if asset is None or asset.site_id != payload.site_id:
        raise HTTPException(status_code=422, detail="资产不存在或不属于该水库")
    pending = db.scalars(
        select(AssetEvent).where(
            AssetEvent.asset_id == asset.id, AssetEvent.status == "pending"
        )
    ).first()
    if pending is not None:
        raise HTTPException(status_code=409, detail="该资产已有待审批流转申请")
    event = AssetEvent(
        site_id=payload.site_id,
        asset_id=asset.id,
        event_type=payload.event_type,
        from_status=asset.status,
        to_status=ASSET_EVENT_TRANSITIONS[payload.event_type],
        status="pending",
        applicant=user.username,
        note=payload.note,
        applied_at=platform_now(),
    )
    db.add(event)
    db.commit()
    db.refresh(event)
    return _asset_event_out(event, asset)


@router.post("/asset-events/{event_id}/approve", response_model=AssetEventOut)
def approve_asset_event(
    event_id: int,
    payload: AssetEventDecision,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> AssetEventOut:
    event = db.get(AssetEvent, event_id)
    if event is None:
        raise HTTPException(status_code=404, detail="流转申请不存在")
    ensure_site_access(user, event.site_id)
    if event.status != "pending":
        raise HTTPException(status_code=409, detail="该申请已处理")
    asset = db.get(Asset, event.asset_id)
    if asset is None:
        raise HTTPException(status_code=422, detail="关联资产不存在")
    now = platform_now()
    asset.status = event.to_status
    if event.event_type == "out_stock" and asset.install_date is None:
        asset.install_date = now.date()
    event.status = "approved"
    event.approver = user.username
    event.approval_note = payload.note
    event.approved_at = now
    db.commit()
    db.refresh(event)
    return _asset_event_out(event, asset)


@router.post("/asset-events/{event_id}/reject", response_model=AssetEventOut)
def reject_asset_event(
    event_id: int,
    payload: AssetEventDecision,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> AssetEventOut:
    event = db.get(AssetEvent, event_id)
    if event is None:
        raise HTTPException(status_code=404, detail="流转申请不存在")
    ensure_site_access(user, event.site_id)
    if event.status != "pending":
        raise HTTPException(status_code=409, detail="该申请已处理")
    asset = db.get(Asset, event.asset_id)
    if asset is None:
        raise HTTPException(status_code=422, detail="关联资产不存在")
    event.status = "rejected"
    event.approver = user.username
    event.approval_note = payload.note
    event.approved_at = platform_now()
    db.commit()
    db.refresh(event)
    return _asset_event_out(event, asset)


@router.post("/asset-events/{event_id}/cancel", response_model=AssetEventOut)
def cancel_asset_event(
    event_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> AssetEventOut:
    event = db.get(AssetEvent, event_id)
    if event is None:
        raise HTTPException(status_code=404, detail="流转申请不存在")
    ensure_site_access(user, event.site_id)
    if event.status != "pending":
        raise HTTPException(status_code=409, detail="该申请已处理")
    if user.role not in {"admin", "manager"} and event.applicant != user.username:
        raise HTTPException(status_code=403, detail="只能撤销自己提交的申请")
    asset = db.get(Asset, event.asset_id)
    if asset is None:
        raise HTTPException(status_code=422, detail="关联资产不存在")
    event.status = "cancelled"
    event.approver = user.username
    event.approved_at = platform_now()
    db.commit()
    db.refresh(event)
    return _asset_event_out(event, asset)


@router.get("/maintenance", response_model=list[MaintenanceOrderOut])
def list_orders(
    site_id: int,
    status: str | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[MaintenanceOrderOut]:
    ensure_site_access(user, site_id)
    stmt = select(MaintenanceOrder).where(MaintenanceOrder.site_id == site_id)
    if status:
        stmt = stmt.where(MaintenanceOrder.status == status)
    rows = db.scalars(stmt.order_by(MaintenanceOrder.created_at.desc())).all()
    now = platform_now()
    changed = False
    for order in rows:
        if order.status in {"pending", "in_progress"} and order.planned_at and order.planned_at < now:
            order.status = "overdue"
            changed = True
    if changed:
        db.commit()
    return [MaintenanceOrderOut.model_validate(row) for row in rows]


@router.post("/maintenance", response_model=MaintenanceOrderOut, status_code=201)
def create_order(
    payload: MaintenanceOrderCreate,
    user: User = Depends(require_roles("admin", "manager", "inspector")),
    db: Session = Depends(get_db),
) -> MaintenanceOrderOut:
    if payload.category not in ORDER_CATEGORIES:
        raise HTTPException(status_code=422, detail="管护类别不合法")
    _site(db, user, payload.site_id)
    now = platform_now()
    data = payload.model_dump()
    data["planned_at"] = to_platform_naive(data.get("planned_at"))
    order = MaintenanceOrder(
        **data,
        code=f"WX-{now:%Y%m%d}-{uuid.uuid4().hex[:6].upper()}",
    )
    db.add(order)
    db.commit()
    db.refresh(order)
    return MaintenanceOrderOut.model_validate(order)


@router.patch("/maintenance/{order_id}", response_model=MaintenanceOrderOut)
def update_order(
    order_id: int,
    payload: MaintenanceOrderUpdate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> MaintenanceOrderOut:
    """改派、调整计划时间或补充说明；已完成/已取消工单不能再改。"""
    order = db.get(MaintenanceOrder, order_id)
    if order is None:
        raise HTTPException(status_code=404, detail="管护工单不存在")
    ensure_site_access(user, order.site_id)
    if order.status in {"done", "cancelled"}:
        raise HTTPException(status_code=409, detail="已完成或已取消的工单不能再修改")
    updates = payload.model_dump(exclude_unset=True)
    if "category" in updates and updates["category"] not in ORDER_CATEGORIES:
        raise HTTPException(status_code=422, detail="管护类别不合法")
    if "planned_at" in updates:
        updates["planned_at"] = to_platform_naive(updates["planned_at"])
    for key, value in updates.items():
        setattr(order, key, value)
    db.commit()
    db.refresh(order)
    return MaintenanceOrderOut.model_validate(order)


@router.post("/maintenance/{order_id}/cancel", response_model=MaintenanceOrderOut)
def cancel_order(
    order_id: int,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> MaintenanceOrderOut:
    order = db.get(MaintenanceOrder, order_id)
    if order is None:
        raise HTTPException(status_code=404, detail="管护工单不存在")
    ensure_site_access(user, order.site_id)
    if order.status == "done":
        raise HTTPException(status_code=409, detail="已完成的工单不能取消")
    if order.status == "cancelled":
        raise HTTPException(status_code=409, detail="工单已取消")
    order.status = "cancelled"
    db.commit()
    db.refresh(order)
    return MaintenanceOrderOut.model_validate(order)


@router.post("/maintenance/{order_id}/start", response_model=MaintenanceOrderOut)
def start_order(
    order_id: int,
    user: User = Depends(require_roles("admin", "manager", "inspector")),
    db: Session = Depends(get_db),
) -> MaintenanceOrderOut:
    order = db.get(MaintenanceOrder, order_id)
    if order is None:
        raise HTTPException(status_code=404, detail="管护工单不存在")
    ensure_site_access(user, order.site_id)
    if order.status == "done":
        raise HTTPException(status_code=409, detail="工单已完成")
    if order.status == "cancelled":
        raise HTTPException(status_code=409, detail="工单已取消，不能重新开始")
    order.status = "in_progress"
    if order.responded_at is None:
        order.responded_at = platform_now()
    db.commit()
    db.refresh(order)
    return MaintenanceOrderOut.model_validate(order)


@router.post("/maintenance/{order_id}/complete", response_model=MaintenanceOrderOut)
def complete_order(
    order_id: int,
    payload: MaintenanceComplete,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> MaintenanceOrderOut:
    order = db.get(MaintenanceOrder, order_id)
    if order is None:
        raise HTTPException(status_code=404, detail="管护工单不存在")
    ensure_site_access(user, order.site_id)
    if order.status == "done":
        raise HTTPException(status_code=409, detail="工单已完成，不能重复验收")
    if order.status == "cancelled":
        raise HTTPException(status_code=409, detail="工单已取消，不能验收")
    order.status = "done"
    order.completed_at = platform_now()
    if order.responded_at is None:
        order.responded_at = order.completed_at
    order.score = payload.score
    order.cost = payload.cost
    order.acceptance_note = payload.acceptance_note
    db.commit()
    db.refresh(order)
    return MaintenanceOrderOut.model_validate(order)


@router.get("/appraisals", response_model=list[SafetyAppraisalOut])
def list_appraisals(
    site_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[SafetyAppraisalOut]:
    ensure_site_access(user, site_id)
    rows = db.scalars(
        select(SafetyAppraisal)
        .where(SafetyAppraisal.site_id == site_id)
        .order_by(SafetyAppraisal.appraisal_date.desc())
    ).all()
    return [SafetyAppraisalOut.model_validate(row) for row in rows]


@router.post("/appraisals", response_model=SafetyAppraisalOut, status_code=201)
def create_appraisal(
    payload: SafetyAppraisalCreate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> SafetyAppraisalOut:
    if payload.category not in APPRAISAL_CATEGORIES:
        raise HTTPException(status_code=422, detail="档案类别不合法")
    if payload.valid_until and payload.appraisal_date and payload.valid_until < payload.appraisal_date:
        raise HTTPException(status_code=422, detail="有效期不能早于鉴定日期")
    _site(db, user, payload.site_id)
    appraisal = SafetyAppraisal(**payload.model_dump())
    db.add(appraisal)
    db.commit()
    db.refresh(appraisal)
    return SafetyAppraisalOut.model_validate(appraisal)


@router.patch("/appraisals/{appraisal_id}", response_model=SafetyAppraisalOut)
def update_appraisal(
    appraisal_id: int,
    payload: SafetyAppraisalPatch,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> SafetyAppraisalOut:
    appraisal = db.get(SafetyAppraisal, appraisal_id)
    if appraisal is None:
        raise HTTPException(status_code=404, detail="档案记录不存在")
    ensure_site_access(user, appraisal.site_id)
    updates = payload.model_dump(exclude_unset=True)
    if "category" in updates and updates["category"] not in APPRAISAL_CATEGORIES:
        raise HTTPException(status_code=422, detail="档案类别不合法")
    for key in ("title", "organization", "conclusion", "issues", "file_url"):
        if key in updates and updates[key] is None:
            raise HTTPException(status_code=422, detail="文本字段不能为空值")
    apply_patch(
        appraisal,
        updates,
        {"category", "title", "organization", "appraisal_date", "valid_until", "conclusion", "issues", "file_url"},
    )
    if appraisal.valid_until and appraisal.appraisal_date and appraisal.valid_until < appraisal.appraisal_date:
        db.rollback()
        raise HTTPException(status_code=422, detail="有效期不能早于鉴定日期")
    db.commit()
    db.refresh(appraisal)
    return SafetyAppraisalOut.model_validate(appraisal)


@router.get("/spare-parts", response_model=list[SparePartOut])
def list_spare_parts(
    site_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[SparePartOut]:
    ensure_site_access(user, site_id)
    rows = db.scalars(
        select(SparePart).where(SparePart.site_id == site_id).order_by(SparePart.name)
    ).all()
    changed = False
    for part in rows:
        status = "low" if part.quantity <= part.min_quantity else "ok"
        if part.status != status:
            part.status = status
            changed = True
    if changed:
        db.commit()
    return [SparePartOut.model_validate(row) for row in rows]


@router.post("/spare-parts", response_model=SparePartOut, status_code=201)
def create_spare_part(
    payload: SparePartCreate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> SparePartOut:
    _site(db, user, payload.site_id)
    part = SparePart(**payload.model_dump())
    part.status = "low" if part.quantity <= part.min_quantity else "ok"
    db.add(part)
    db.commit()
    db.refresh(part)
    return SparePartOut.model_validate(part)


@router.patch("/spare-parts/{part_id}", response_model=SparePartOut)
def update_spare_part(
    part_id: int,
    payload: dict,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> SparePartOut:
    part = db.get(SparePart, part_id)
    if part is None:
        raise HTTPException(status_code=404, detail="备件不存在")
    ensure_site_access(user, part.site_id)
    for key in ("name", "model", "quantity", "min_quantity", "unit", "location", "note"):
        if key in payload:
            setattr(part, key, payload[key])
    part.status = "low" if part.quantity <= part.min_quantity else "ok"
    part.updated_at = platform_now()
    db.commit()
    db.refresh(part)
    return SparePartOut.model_validate(part)


def _contract_status(end_date) -> str:
    if end_date is None:
        return "active"
    today = platform_now().date()
    if end_date < today:
        return "expired"
    if end_date <= today + timedelta(days=30):
        return "expiring"
    return "active"


@router.get("/contracts", response_model=list[ServiceContractOut])
def list_contracts(
    site_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[ServiceContractOut]:
    ensure_site_access(user, site_id)
    rows = db.scalars(
        select(ServiceContract).where(ServiceContract.site_id == site_id).order_by(ServiceContract.end_date)
    ).all()
    changed = False
    for contract in rows:
        status = _contract_status(contract.end_date)
        if contract.status != status:
            contract.status = status
            changed = True
    if changed:
        db.commit()
    return [ServiceContractOut.model_validate(row) for row in rows]


@router.post("/contracts", response_model=ServiceContractOut, status_code=201)
def create_contract(
    payload: ServiceContractCreate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> ServiceContractOut:
    _site(db, user, payload.site_id)
    values = payload.model_dump()
    values["status"] = _contract_status(payload.end_date)
    contract = ServiceContract(**values)
    db.add(contract)
    db.commit()
    db.refresh(contract)
    return ServiceContractOut.model_validate(contract)


@router.patch("/contracts/{contract_id}", response_model=ServiceContractOut)
def update_contract(
    contract_id: int,
    payload: dict,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> ServiceContractOut:
    contract = db.get(ServiceContract, contract_id)
    if contract is None:
        raise HTTPException(status_code=404, detail="运维合同不存在")
    ensure_site_access(user, contract.site_id)
    try:
        apply_patch(
            contract,
            payload,
            {"provider", "scope", "contact", "phone", "start_date", "end_date", "response_hours", "note"},
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    contract.status = _contract_status(contract.end_date)
    db.commit()
    db.refresh(contract)
    return ServiceContractOut.model_validate(contract)


def _plan_payload(db: Session, plan: MaintenancePlan) -> dict:
    preview = maintenance_plan.due_preview(plan)
    generated = db.scalar(
        select(func.count())
        .select_from(MaintenanceOrder)
        .where(MaintenanceOrder.plan_id == plan.id)
    ) or 0
    return {
        "id": plan.id,
        "site_id": plan.site_id,
        "title": plan.title,
        "category": plan.category,
        "cycle": plan.cycle,
        "standard": plan.standard,
        "assignee": plan.assignee,
        "next_due_at": plan.next_due_at,
        "last_generated_at": plan.last_generated_at,
        "enabled": plan.enabled,
        "note": plan.note,
        "created_at": plan.created_at,
        "overdue_days": preview["overdue_days"],
        "due_now": preview["due_now"],
        "generated_count": generated,
    }


@router.get("/maintenance-plans", response_model=list[MaintenancePlanOut])
def list_maintenance_plans(
    site_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    """周期养护计划：割草、清淤、闸门保养、汛前试运行等到期自动生成工单。"""
    ensure_site_access(user, site_id)
    rows = db.scalars(
        select(MaintenancePlan)
        .where(MaintenancePlan.site_id == site_id)
        .order_by(MaintenancePlan.next_due_at)
    ).all()
    return [_plan_payload(db, plan) for plan in rows]


@router.post("/maintenance-plans", response_model=MaintenancePlanOut, status_code=201)
def create_maintenance_plan(
    payload: MaintenancePlanIn,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> dict:
    ensure_site_access(user, payload.site_id)
    if payload.category not in maintenance_plan.CATEGORIES:
        raise HTTPException(status_code=422, detail="养护类别不合法")
    plan = MaintenancePlan(
        site_id=payload.site_id,
        title=payload.title.strip(),
        category=payload.category,
        cycle=payload.cycle,
        standard=payload.standard,
        assignee=payload.assignee,
        next_due_at=to_platform_naive(payload.next_due_at) or platform_now(),
        enabled=payload.enabled,
        note=payload.note,
        created_at=platform_now(),
    )
    db.add(plan)
    db.commit()
    db.refresh(plan)
    return _plan_payload(db, plan)


@router.patch("/maintenance-plans/{plan_id}", response_model=MaintenancePlanOut)
def update_maintenance_plan(
    plan_id: int,
    payload: MaintenancePlanUpdate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> dict:
    plan = db.get(MaintenancePlan, plan_id)
    if plan is None:
        raise HTTPException(status_code=404, detail="养护计划不存在")
    ensure_site_access(user, plan.site_id)
    data = payload.model_dump(exclude_unset=True)
    if "category" in data and data["category"] not in maintenance_plan.CATEGORIES:
        raise HTTPException(status_code=422, detail="养护类别不合法")
    if "title" in data and not (data["title"] or "").strip():
        raise HTTPException(status_code=422, detail="请填写计划名称")
    if "next_due_at" in data:
        data["next_due_at"] = to_platform_naive(data["next_due_at"]) or plan.next_due_at
    apply_patch(plan, data)
    db.commit()
    db.refresh(plan)
    return _plan_payload(db, plan)


@router.post("/maintenance-plans/{plan_id}/run")
def run_maintenance_plan(
    plan_id: int,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> dict:
    """立即按到期时间生成工单（用于补齐演示数据或人工催办），不改计划周期。"""
    plan = db.get(MaintenancePlan, plan_id)
    if plan is None:
        raise HTTPException(status_code=404, detail="养护计划不存在")
    ensure_site_access(user, plan.site_id)
    created = maintenance_plan.generate_due(db, site_id=plan.site_id, plan_id=plan.id)
    db.commit()
    return {"created": created, "plan_id": plan.id, "next_due_at": plan.next_due_at.isoformat()}


@router.get("/platform-checks", response_model=list[PlatformCheckPlanOut])
def list_platform_checks(
    site_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[PlatformCheckPlanOut]:
    ensure_site_access(user, site_id)
    rows = db.scalars(
        select(PlatformCheckPlan)
        .where(PlatformCheckPlan.site_id == site_id)
        .order_by(PlatformCheckPlan.next_run_at)
    ).all()
    return [PlatformCheckPlanOut.model_validate(row) for row in rows]


@router.post("/platform-checks", response_model=PlatformCheckPlanOut, status_code=201)
def create_platform_check(
    payload: PlatformCheckPlanCreate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> PlatformCheckPlanOut:
    if payload.frequency not in {"daily", "weekly", "monthly"}:
        raise HTTPException(status_code=422, detail="巡检频率必须为 daily/weekly/monthly")
    _site(db, user, payload.site_id)
    values = payload.model_dump()
    if values.get("next_run_at") is None:
        values["next_run_at"] = platform_now() + timedelta(days=7)
    plan = PlatformCheckPlan(**values)
    db.add(plan)
    db.commit()
    db.refresh(plan)
    return PlatformCheckPlanOut.model_validate(plan)


@router.patch("/platform-checks/{plan_id}", response_model=PlatformCheckPlanOut)
def update_platform_check(
    plan_id: int,
    payload: dict,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> PlatformCheckPlanOut:
    plan = db.get(PlatformCheckPlan, plan_id)
    if plan is None:
        raise HTTPException(status_code=404, detail="平台巡检计划不存在")
    ensure_site_access(user, plan.site_id)
    if payload.get("frequency") and payload["frequency"] not in {"daily", "weekly", "monthly"}:
        raise HTTPException(status_code=422, detail="巡检频率不合法")
    try:
        apply_patch(
            plan,
            payload,
            {"name", "frequency", "checklist", "assignee", "next_run_at", "status", "note"},
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    db.commit()
    db.refresh(plan)
    return PlatformCheckPlanOut.model_validate(plan)


@router.post("/platform-checks/{plan_id}/run", response_model=PlatformCheckRunOut, status_code=201)
def run_platform_check(
    plan_id: int,
    payload: PlatformCheckRunIn,
    user: User = Depends(require_roles("admin", "manager", "inspector")),
    db: Session = Depends(get_db),
) -> PlatformCheckRunOut:
    plan = db.get(PlatformCheckPlan, plan_id)
    if plan is None:
        raise HTTPException(status_code=404, detail="平台巡检计划不存在")
    ensure_site_access(user, plan.site_id)
    if payload.result not in {"ok", "issue"}:
        raise HTTPException(status_code=422, detail="巡检结果必须为 ok/issue")
    now = platform_now()
    run = PlatformCheckRun(
        plan_id=plan.id,
        site_id=plan.site_id,
        run_at=now,
        result=payload.result,
        findings=payload.findings,
        duration_minutes=payload.duration_minutes,
        created_by=user.username,
    )
    db.add(run)
    plan.last_run_at = now
    days = {"daily": 1, "weekly": 7, "monthly": 30}.get(plan.frequency, 7)
    plan.next_run_at = now + timedelta(days=days)
    db.commit()
    db.refresh(run)
    return PlatformCheckRunOut.model_validate(run)


@router.get("/platform-check-runs", response_model=list[PlatformCheckRunOut])
def list_platform_check_runs(
    site_id: int,
    limit: int = Query(default=50, ge=1, le=200),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[PlatformCheckRunOut]:
    ensure_site_access(user, site_id)
    rows = db.scalars(
        select(PlatformCheckRun)
        .where(PlatformCheckRun.site_id == site_id)
        .order_by(PlatformCheckRun.run_at.desc())
        .limit(limit)
    ).all()
    return [PlatformCheckRunOut.model_validate(row) for row in rows]


@router.get("/curves", response_model=list[DischargeCurveOut])
def list_curves(
    site_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[DischargeCurveOut]:
    ensure_site_access(user, site_id)
    rows = db.scalars(select(DischargeCurve).where(DischargeCurve.site_id == site_id)).all()
    return [DischargeCurveOut.model_validate(row) for row in rows]


@router.post("/curves", response_model=DischargeCurveOut, status_code=201)
def create_curve(
    payload: DischargeCurveCreate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> DischargeCurveOut:
    _site(db, user, payload.site_id)
    station = db.get(Station, payload.station_id)
    if station is None or station.site_id != payload.site_id:
        raise HTTPException(status_code=404, detail="测站不存在")
    if payload.b <= 0:
        raise HTTPException(status_code=422, detail="指数 b 必须大于 0")
    curve = DischargeCurve(**payload.model_dump())
    db.add(curve)
    db.commit()
    db.refresh(curve)
    return DischargeCurveOut.model_validate(curve)


def _latest_level(db: Session, site_id: int, station_id: int) -> Measurement | None:
    return db.scalars(
        select(Measurement)
        .where(
            Measurement.site_id == site_id,
            Measurement.station_id == station_id,
            Measurement.metric.in_(["water_level", "water_level_down"]),
        )
        .order_by(Measurement.ts.desc())
        .limit(1)
    ).first()


def _compute_flow(curve: DischargeCurve, level: float) -> dict:
    depth = level - curve.h0
    flow = curve.a * depth ** curve.b if depth > 0 else 0.0
    in_range = True
    if curve.min_level is not None and level < curve.min_level:
        in_range = False
    if curve.max_level is not None and level > curve.max_level:
        in_range = False
    return {
        "level": round(level, 3),
        "flow": round(flow, 3),
        "depth": round(depth, 3),
        "in_range": in_range,
        "calibrated": curve.calibrated,
        "formula": f"Q = {curve.a} × (H - {curve.h0})^{curve.b}",
        "note": curve.note,
        "warning": "" if curve.calibrated else "曲线未率定，流量为推算值，不得直接用于水资源计量或调度决策",
    }


@router.get("/discharge")
def discharge(
    site_id: int,
    curve_id: int | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    ensure_site_access(user, site_id)
    stmt = select(DischargeCurve).where(DischargeCurve.site_id == site_id)
    if curve_id is not None:
        stmt = stmt.where(DischargeCurve.id == curve_id)
    curve = db.scalars(stmt.order_by(DischargeCurve.id)).first()
    if curve is None:
        return {"configured": False, "warning": "未配置水位-流量关系曲线，流量监测未启用"}
    measurement = _latest_level(db, site_id, curve.station_id)
    if measurement is None:
        return {"configured": True, "curve_id": curve.id, "level": None, "flow": None, "warning": "测站暂无水位数据"}
    result = _compute_flow(curve, measurement.value)
    if not result["in_range"]:
        result["warning"] = "当前水位超出曲线适用范围，流量推算不可靠，请人工复核"
    result.update(
        {
            "configured": True,
            "curve_id": curve.id,
            "curve_name": curve.name,
            "station_id": curve.station_id,
            "ts": measurement.ts.isoformat(),
            "unit": "m³/s",
            "level_unit": "m",
        }
    )
    return result


@router.get("/gate")
def gate_state(
    site_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """多闸孔运行状态：开度、荷重、启闭状态、限位、电源与新鲜度。"""
    ensure_site_access(user, site_id)
    snapshot = gate_ops.gate_snapshot(db, site_id)
    primary = snapshot.get("primary") or {}
    # 兼容旧字段：单孔调用方仍按顶层 value/ts/unit 读取
    for key in ("station_id", "station_name", "unit", "value", "ts", "source"):
        snapshot[key] = primary.get(key)
    return snapshot


@router.get("/gate/sequence-hint")
def gate_sequence_hint(
    site_id: int,
    station_id: int,
    operation_type: str = Query(default="adjust", pattern="^(open|close|adjust)$"),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """多孔闸门启闭顺序提示；只提示不阻断。"""
    ensure_site_access(user, site_id)
    gates = gate_ops.gate_stations(db, site_id)
    station = next((item for item in gates if item.id == station_id), None)
    if station is None:
        raise HTTPException(status_code=422, detail="闸门测点不存在或不属于该水库")
    active = db.scalars(
        select(GateOperation).where(
            GateOperation.site_id == site_id,
            GateOperation.status.in_(("pending", "approved")),
        )
    ).all()
    return gate_ops.sequence_hint(gates, station, operation_type, active_count=len(active))


@router.get("/gate/health")
def gate_health(
    site_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """工情体检：数据新鲜度、票超时、登记与遥测对账、资产检查与汛前试运行。"""
    ensure_site_access(user, site_id)
    return gate_ops.health(db, site_id)


@router.get("/gate/ledger")
def gate_ledger(
    site_id: int,
    month: str | None = Query(default=None, pattern=r"^\d{4}-\d{2}$"),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """按月运行操作台账，含票号、依据、上下游水位、监护人与签字。"""
    ensure_site_access(user, site_id)
    try:
        data = gate_ops.ledger(db, site_id, month)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    data["rows"] = [GateOperationOut.model_validate(row) for row in data["rows"]]
    data["site_id"] = site_id
    return data


@router.get("/gate/operations", response_model=list[GateOperationOut])
def list_gate_operations(
    site_id: int,
    status: str | None = Query(default=None),
    station_id: int | None = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    ensure_site_access(user, site_id)
    stmt = select(GateOperation).where(GateOperation.site_id == site_id)
    if status:
        stmt = stmt.where(GateOperation.status == status)
    if station_id is not None:
        stmt = stmt.where(GateOperation.station_id == station_id)
    return db.scalars(
        stmt.order_by(GateOperation.applied_at.desc(), GateOperation.id.desc()).limit(limit)
    ).all()


def _resolve_gate_station(db: Session, site_id: int, station_id: int | None) -> Station:
    gates = gate_ops.gate_stations(db, site_id)
    if station_id is not None:
        station = next((item for item in gates if item.id == station_id), None)
        if station is None:
            raise HTTPException(status_code=422, detail="闸门测点不存在或不属于该水库")
        return station
    if not gates:
        raise HTTPException(status_code=422, detail="未接入闸门开度测点")
    if len(gates) > 1:
        codes = "、".join(f"{gate.name}（{gate.code}）" for gate in gates)
        raise HTTPException(status_code=422, detail=f"该水库有多孔闸门，请指定闸孔：{codes}")
    return gates[0]


def _gate_opening(db: Session, station: Station) -> tuple[float | None, datetime | None]:
    measurement = gate_ops.latest_ok(db, station.id, gate_ops.OPENING_METRIC)
    if measurement is None:
        return None, None
    return measurement.value, measurement.ts


@router.post("/gate/operations", response_model=GateOperationOut, status_code=201)
def create_gate_operation(
    payload: GateOperationCreate,
    user: User = Depends(require_roles("admin", "manager", "inspector")),
    db: Session = Depends(get_db),
):
    ensure_site_access(user, payload.site_id)
    station = _resolve_gate_station(db, payload.site_id, payload.station_id)
    if payload.operation_type not in {"open", "close", "adjust"}:
        raise HTTPException(status_code=422, detail="操作类型不合法")
    dispatch_order_id = payload.dispatch_order_id
    if dispatch_order_id is not None:
        order = db.get(DispatchOrder, dispatch_order_id)
        if order is None or order.site_id != payload.site_id:
            raise HTTPException(status_code=422, detail="调度指令不存在或不属于该水库")
        if order.status not in {"issued", "acknowledged"}:
            raise HTTPException(status_code=409, detail="只有已下达的调度指令可以关联操作票")
        # 开闸/调整开度前必须先完成下游通知并留痕；关闸不需要。
        if order.downstream_notice_required and payload.operation_type in {"open", "adjust"}:
            notice_count = db.scalar(
                select(func.count())
                .select_from(DispatchNotice)
                .where(DispatchNotice.order_id == order.id)
            ) or 0
            if notice_count == 0:
                raise HTTPException(
                    status_code=409,
                    detail="该指令要求开闸前通知下游：请先在调度指令下登记下游通知记录，再建操作票",
                )
    now = platform_now()
    before_value, before_ts = _gate_opening(db, station)
    record = GateOperation(
        site_id=payload.site_id,
        station_id=station.id,
        op_no=gate_ops.next_op_no(db, payload.site_id, now),
        gate_name=station.name,
        gate_no=station.gate_no or "",
        dispatch_order_id=dispatch_order_id,
        operation_type=payload.operation_type,
        before_opening_pct=before_value,
        before_opening_at=before_ts,
        target_opening_pct=payload.target_opening_pct,
        planned_at=to_platform_naive(payload.planned_at),
        reason=payload.reason,
        status="pending",
        applicant=user.full_name or user.username,
        monitor=payload.monitor,
        applied_at=now,
        note=payload.note,
        created_at=now,
        updated_at=now,
    )
    db.add(record)
    db.commit()
    db.refresh(record)
    return record


def _operation_or_404(db: Session, operation_id: int, user: User) -> GateOperation:
    record = db.get(GateOperation, operation_id)
    if record is None:
        raise HTTPException(status_code=404, detail="操作票不存在")
    ensure_site_access(user, record.site_id)
    return record


@router.post("/gate/operations/{operation_id}/approve", response_model=GateOperationOut)
def approve_gate_operation(
    operation_id: int,
    payload: GateOperationApprove,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
):
    record = _operation_or_404(db, operation_id, user)
    if record.status != "pending":
        raise HTTPException(status_code=409, detail="只有待批准的操作票可以批准")
    actor = user.full_name or user.username
    if record.applicant == actor and user.role != "admin":
        raise HTTPException(status_code=403, detail="不能批准自己提交的操作票，请由其他管理员批准")
    record.status = "approved"
    record.approver = actor
    record.approval_note = payload.note
    record.approved_at = platform_now()
    record.updated_at = record.approved_at
    db.commit()
    db.refresh(record)
    return record


@router.post("/gate/operations/{operation_id}/execute", response_model=GateOperationOut)
def execute_gate_operation(
    operation_id: int,
    payload: GateOperationExecute,
    user: User = Depends(require_roles("admin", "manager", "inspector")),
    db: Session = Depends(get_db),
):
    record = _operation_or_404(db, operation_id, user)
    if record.status != "approved":
        raise HTTPException(status_code=409, detail="操作票批准后才能登记执行")
    if record.dispatch_order_id is not None:
        order = db.get(DispatchOrder, record.dispatch_order_id)
        if order is None or order.status not in {"issued", "acknowledged"}:
            raise HTTPException(
                status_code=409,
                detail="关联的调度指令已关闭或取消，操作票不能继续执行；请先重新下达指令",
            )
    unknown_items = [item for item in payload.checklist if item not in gate_ops.CHECKLIST_LABELS]
    if unknown_items:
        raise HTTPException(status_code=422, detail=f"检查清单项不合法：{unknown_items}")
    if payload.device_before == "abnormal" or payload.device_after == "abnormal":
        if not payload.abnormal.strip():
            raise HTTPException(status_code=422, detail="设备状况异常时请填写异常情况")
    if payload.abnormal.strip() and not payload.measures.strip():
        raise HTTPException(status_code=422, detail="填写异常情况时必须填写采取的措施")

    now = platform_now()
    finished = to_platform_naive(payload.exec_finished_at) or now
    started = to_platform_naive(payload.exec_started_at) or finished
    if started > finished:
        raise HTTPException(status_code=422, detail="操作开始时间不能晚于结束时间")
    if finished > now + timedelta(minutes=5):
        raise HTTPException(status_code=422, detail="操作结束时间不能晚于当前时间")

    levels_before = gate_ops.level_snapshot(db, record.site_id, at=started)
    levels_after = gate_ops.level_snapshot(db, record.site_id, at=finished)
    measured, measured_at = gate_ops.measured_opening(db, db.get(Station, record.station_id), at=finished)

    record.status = "executed"
    record.after_opening_pct = payload.after_opening_pct
    record.executor = user.full_name or user.username
    record.monitor = payload.monitor or record.monitor
    record.exec_started_at = started
    record.exec_finished_at = finished
    record.executed_at = now
    record.level_up_before = payload.level_up_before if payload.level_up_before is not None else levels_before["up"]
    record.level_down_before = (
        payload.level_down_before if payload.level_down_before is not None else levels_before["down"]
    )
    record.level_up_after = payload.level_up_after if payload.level_up_after is not None else levels_after["up"]
    record.level_down_after = payload.level_down_after if payload.level_down_after is not None else levels_after["down"]
    record.flow_regime = payload.flow_regime
    record.device_before = payload.device_before
    record.device_after = payload.device_after
    record.abnormal = payload.abnormal
    record.measures = payload.measures
    record.checklist = payload.checklist
    record.signature = payload.signature
    record.signed_at = now
    record.measured_opening_pct = measured
    record.measured_at = measured_at
    record.updated_at = now
    if payload.note:
        record.note = f"{record.note}；{payload.note}" if record.note else payload.note
    db.commit()
    db.refresh(record)
    return record


@router.post("/gate/operations/{operation_id}/cancel", response_model=GateOperationOut)
def cancel_gate_operation(
    operation_id: int,
    payload: GateOperationCancel,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
):
    record = _operation_or_404(db, operation_id, user)
    if record.status not in {"pending", "approved"}:
        raise HTTPException(status_code=409, detail="已执行或已取消的操作票不能取消")
    record.status = "cancelled"
    record.note = f"{record.note}；取消：{payload.note}" if payload.note else f"{record.note}；已取消"
    record.updated_at = platform_now()
    db.commit()
    db.refresh(record)
    return record


@router.get("/summary")
def summary(
    site_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    site = _site(db, user, site_id)
    now = platform_now()
    assets = db.scalars(select(Asset).where(Asset.site_id == site_id)).all()
    orders = db.scalars(select(MaintenanceOrder).where(MaintenanceOrder.site_id == site_id)).all()
    appraisals = db.scalars(select(SafetyAppraisal).where(SafetyAppraisal.site_id == site_id)).all()
    spare_parts = db.scalars(select(SparePart).where(SparePart.site_id == site_id)).all()
    contracts = db.scalars(select(ServiceContract).where(ServiceContract.site_id == site_id)).all()
    platform_checks = db.scalars(
        select(PlatformCheckPlan)
        .where(PlatformCheckPlan.site_id == site_id)
        .order_by(PlatformCheckPlan.next_run_at)
    ).all()
    check_runs = db.scalars(
        select(PlatformCheckRun)
        .where(PlatformCheckRun.site_id == site_id)
        .order_by(PlatformCheckRun.run_at.desc())
        .limit(10)
    ).all()
    stations = db.scalars(select(Station).where(Station.site_id == site_id)).all()
    tasks = db.scalars(select(InspectionTask).where(InspectionTask.site_id == site_id)).all()
    hazards = db.scalars(
        select(Hazard).where(Hazard.site_id == site_id, Hazard.status != "closed")
    ).all()

    asset_by_category: dict[str, int] = {}
    asset_by_status: dict[str, int] = {}
    for asset in assets:
        asset_by_category[asset.category] = asset_by_category.get(asset.category, 0) + 1
        asset_by_status[asset.status] = asset_by_status.get(asset.status, 0) + 1

    pending_orders = [order for order in orders if order.status in {"pending", "in_progress"}]
    overdue_orders = [
        order
        for order in orders
        if order.status != "done" and order.planned_at and order.planned_at < now
    ]
    done_orders = [order for order in orders if order.status == "done"]
    scored = [order.score for order in done_orders if order.score is not None]
    average_score = round(sum(scored) / len(scored), 1) if scored else None

    asset_due = [
        asset
        for asset in assets
        if asset.status != "retired" and asset.next_check_at and asset.next_check_at < now
    ]
    appraisal_expiring = [
        appraisal
        for appraisal in appraisals
        if appraisal.valid_until and appraisal.valid_until < (now + timedelta(days=90)).date()
    ]
    low_parts = [part for part in spare_parts if part.quantity <= part.min_quantity]
    expiring_contracts = [
        contract
        for contract in contracts
        if contract.end_date and contract.end_date <= (now + timedelta(days=30)).date()
    ]
    platform_overdue = [
        plan
        for plan in platform_checks
        if plan.status == "active" and plan.next_run_at and plan.next_run_at < now
    ]
    active_contracts = [contract for contract in contracts if contract.status in {"active", "expiring"}]
    sla_target_hours = min((contract.response_hours for contract in active_contracts), default=None)
    responded_orders = [order for order in orders if order.responded_at is not None]
    response_minutes = [
        max(0.0, (order.responded_at - order.created_at).total_seconds() / 60)
        for order in responded_orders
    ]
    average_response_minutes = round(sum(response_minutes) / len(response_minutes), 1) if response_minutes else None
    sla_compliant = (
        sum(1 for minutes in response_minutes if minutes <= sla_target_hours * 60)
        if sla_target_hours is not None
        else None
    )
    sla_rate = (
        round(sla_compliant / len(response_minutes), 3)
        if sla_compliant is not None and response_minutes
        else None
    )
    offline = [station for station in stations if not station_status.station_is_online(station, now)]
    overdue_tasks = [task for task in tasks if task.status == "overdue"]

    issues = []
    if offline:
        issues.append(f"{len(offline)} 个测站离线或超时未上报")
    if asset_due:
        issues.append(f"{len(asset_due)} 项资产检查超期")
    if overdue_orders:
        issues.append(f"{len(overdue_orders)} 个管护工单逾期")
    if appraisal_expiring:
        issues.append(f"{len(appraisal_expiring)} 项安全鉴定/注册登记临近到期或已过期")
    if low_parts:
        issues.append(f"{len(low_parts)} 项备件低于最低库存")
    if expiring_contracts:
        issues.append(f"{len(expiring_contracts)} 项运维/SLA 合同临近到期或已过期")
    if platform_overdue:
        issues.append(f"{len(platform_overdue)} 项平台巡检计划逾期")
    if sla_target_hours is not None and sla_compliant is not None and sla_compliant < len(response_minutes):
        issues.append(f"{len(response_minutes) - sla_compliant} 个工单响应超出 SLA {sla_target_hours} 小时")
    if overdue_tasks:
        issues.append(f"{len(overdue_tasks)} 个巡检任务逾期")
    if hazards:
        issues.append(f"{len(hazards)} 项隐患未闭环")

    score = 100
    score -= min(30, len(offline) * 6)
    score -= min(20, len(asset_due) * 6)
    score -= min(20, len(overdue_orders) * 6)
    score -= min(15, len(appraisal_expiring) * 8)
    score -= min(12, len(low_parts) * 4)
    score -= min(12, len(expiring_contracts) * 4)
    score -= min(10, len(platform_overdue) * 5)
    score -= min(10, (len(response_minutes) - sla_compliant) * 3 if sla_compliant is not None else 0)
    score -= min(15, len(overdue_tasks) * 5)
    score = max(0, score)

    return {
        "site": {"id": site.id, "name": site.name},
        "generated_at": now.isoformat(),
        "health_score": score,
        "health_level": "good" if score >= 85 else "watch" if score >= 65 else "risk",
        "issues": issues,
        "assets": {
            "total": len(assets),
            "by_category": asset_by_category,
            "by_status": asset_by_status,
            "check_due": len(asset_due),
        },
        "maintenance": {
            "total": len(orders),
            "pending": len(pending_orders),
            "overdue": len(overdue_orders),
            "done": len(done_orders),
            "average_score": average_score,
            "cost_total": round(sum(order.cost or 0 for order in orders), 2),
        },
        "appraisals": {
            "total": len(appraisals),
            "expiring": len(appraisal_expiring),
            "latest": appraisals[0].title if appraisals else None,
        },
        "spare_parts": {
            "total": len(spare_parts),
            "low": len(low_parts),
            "items": [
                {
                    "name": part.name,
                    "quantity": part.quantity,
                    "min_quantity": part.min_quantity,
                    "unit": part.unit,
                    "status": "low" if part.quantity <= part.min_quantity else "ok",
                }
                for part in low_parts[:8]
            ],
        },
        "contracts": {
            "total": len(contracts),
            "expiring": len(expiring_contracts),
            "items": [
                {
                    "provider": contract.provider,
                    "end_date": contract.end_date.isoformat() if contract.end_date else None,
                    "response_hours": contract.response_hours,
                }
                for contract in expiring_contracts[:8]
            ],
        },
        "platform_checks": {
            "total": len(platform_checks),
            "overdue": len(platform_overdue),
            "items": [
                {
                    "id": plan.id,
                    "name": plan.name,
                    "frequency": plan.frequency,
                    "next_run_at": plan.next_run_at.isoformat() if plan.next_run_at else None,
                    "last_run_at": plan.last_run_at.isoformat() if plan.last_run_at else None,
                    "status": plan.status,
                }
                for plan in platform_checks
            ],
            "recent_runs": [
                {
                    "plan_id": run.plan_id,
                    "run_at": run.run_at.isoformat(),
                    "result": run.result,
                    "findings": run.findings,
                    "duration_minutes": run.duration_minutes,
                }
                for run in check_runs
            ],
        },
        "sla": {
            "target_hours": sla_target_hours,
            "responded_orders": len(response_minutes),
            "average_response_minutes": average_response_minutes,
            "compliant": sla_compliant,
            "compliance_rate": sla_rate,
        },
        "stations": {
            "total": len(stations),
            "offline": len(offline),
            "offline_names": [station.name for station in offline][:8],
        },
        "inspection": {"overdue": len(overdue_tasks)},
        "hazards_open": len(hazards),
    }
