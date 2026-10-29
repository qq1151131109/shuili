"""病险水库认定与降等报废：登记主管部门结论、限制运用措施与整改销号。

口径：
- 病险等级与认定结论只登记主管部门的认定结果，平台不自行判定。
- 限制运用措施必须由管理单位填写并生效，平台不据此自动调整调度参数。
- 降等报废批复后只做记录，水库名录（Site）由人工维护，避免误改基础档案。
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import platform_now
from ..db import get_db
from ..models import DamDefectRecord, DecommissionRequest, Site, User
from ..schemas import (
    DamDefectCreate,
    DamDefectOut,
    DamDefectUpdate,
    DecommissionCreate,
    DecommissionOut,
    DecommissionUpdate,
)
from ..security import ensure_site_access, get_current_user, require_roles

router = APIRouter(prefix="/api/dam-condition", tags=["dam-condition"])


def _site(db: Session, user: User, site_id: int) -> Site:
    ensure_site_access(user, site_id)
    site = db.get(Site, site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    return site


def _defect_or_404(db: Session, record_id: int, user: User) -> DamDefectRecord:
    record = db.get(DamDefectRecord, record_id)
    if record is None:
        raise HTTPException(status_code=404, detail="病险认定记录不存在")
    ensure_site_access(user, record.site_id)
    return record


def _decommission_or_404(db: Session, request_id: int, user: User) -> DecommissionRequest:
    record = db.get(DecommissionRequest, request_id)
    if record is None:
        raise HTTPException(status_code=404, detail="降等报废申请不存在")
    ensure_site_access(user, record.site_id)
    return record


@router.get("/defects", response_model=list[DamDefectOut])
def list_defects(
    site_id: int,
    limit: int = Query(default=50, ge=1, le=200),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[DamDefectRecord]:
    _site(db, user, site_id)
    return list(
        db.scalars(
            select(DamDefectRecord)
            .where(DamDefectRecord.site_id == site_id)
            .order_by(DamDefectRecord.identified_on.desc(), DamDefectRecord.id.desc())
            .limit(limit)
        ).all()
    )


@router.post("/defects", response_model=DamDefectOut, status_code=201)
def create_defect(
    payload: DamDefectCreate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> DamDefectRecord:
    _site(db, user, payload.site_id)
    if payload.status != "closed" and not payload.restriction.strip():
        raise HTTPException(status_code=422, detail="病险认定必须填写限制运用措施")
    data = payload.model_dump()
    if data["status"] == "closed" and data.get("closed_on") is None:
        data["closed_on"] = platform_now().date()
    record = DamDefectRecord(
        **data,
        created_by=user.full_name or user.username,
        created_at=platform_now(),
    )
    db.add(record)
    db.commit()
    db.refresh(record)
    return record


@router.patch("/defects/{record_id}", response_model=DamDefectOut)
def update_defect(
    record_id: int,
    payload: DamDefectUpdate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> DamDefectRecord:
    record = _defect_or_404(db, record_id, user)
    previous_status = record.status
    data = payload.model_dump(exclude_unset=True)
    for field, value in data.items():
        setattr(record, field, value)
    # 销号日期只跟随状态迁移：重开清空，重新销号才写当天；编辑其它字段不得改写历史销号日期
    if record.status == "closed":
        if previous_status != "closed" and record.closed_on is None:
            record.closed_on = platform_now().date()
    else:
        record.closed_on = None
    db.commit()
    db.refresh(record)
    return record


@router.get("/decommissions", response_model=list[DecommissionOut])
def list_decommissions(
    site_id: int,
    limit: int = Query(default=50, ge=1, le=200),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[DecommissionRequest]:
    _site(db, user, site_id)
    return list(
        db.scalars(
            select(DecommissionRequest)
            .where(DecommissionRequest.site_id == site_id)
            .order_by(DecommissionRequest.id.desc())
            .limit(limit)
        ).all()
    )


@router.post("/decommissions", response_model=DecommissionOut, status_code=201)
def create_decommission(
    payload: DecommissionCreate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> DecommissionRequest:
    _site(db, user, payload.site_id)
    if payload.status in {"approved", "effective"} and (
        not payload.approval_no.strip() or payload.approved_on is None
    ):
        raise HTTPException(status_code=422, detail="批复类状态需要填写批复文号与批复日期")
    now = platform_now()
    record = DecommissionRequest(
        **payload.model_dump(),
        created_by=user.full_name or user.username,
        created_at=now,
        updated_at=now,
    )
    db.add(record)
    db.commit()
    db.refresh(record)
    return record


@router.patch("/decommissions/{request_id}", response_model=DecommissionOut)
def update_decommission(
    request_id: int,
    payload: DecommissionUpdate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> DecommissionRequest:
    record = _decommission_or_404(db, request_id, user)
    data = payload.model_dump(exclude_unset=True)
    if data.get("status") in {"approved", "effective"}:
        approval_no = data.get("approval_no") or record.approval_no
        approved_on = data.get("approved_on") or record.approved_on
        if not approval_no.strip() or approved_on is None:
            raise HTTPException(status_code=422, detail="批复类状态需要填写批复文号与批复日期")
    previous_status = record.status
    for field, value in data.items():
        setattr(record, field, value)
    if record.status == "effective":
        if previous_status != "effective" and record.effective_on is None:
            record.effective_on = platform_now().date()
    else:
        record.effective_on = None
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
    defects = list(
        db.scalars(
            select(DamDefectRecord)
            .where(DamDefectRecord.site_id == site_id)
            .order_by(DamDefectRecord.identified_on.desc(), DamDefectRecord.id.desc())
        ).all()
    )
    decommissions = list(
        db.scalars(
            select(DecommissionRequest).where(DecommissionRequest.site_id == site_id).order_by(DecommissionRequest.id.desc())
        ).all()
    )
    latest = defects[0] if defects else None
    open_defect = next((record for record in defects if record.status != "closed"), None)
    return {
        "site_name": site.name,
        "safety_category": site.safety_category or "",
        "is_defect": open_defect is not None,
        "defect_level": open_defect.level if open_defect else "",
        "defect_since": open_defect.identified_on.isoformat() if open_defect and open_defect.identified_on else None,
        "restriction": open_defect.restriction if open_defect else "",
        "defect_status": open_defect.status if open_defect else "",
        "defect_count": len(defects),
        "latest_identified_on": latest.identified_on.isoformat() if latest and latest.identified_on else None,
        "decommission_total": len(decommissions),
        "decommission_open": len([record for record in decommissions if record.status in {"draft", "submitted", "approved"}]),
        "decommission_effective": len([record for record in decommissions if record.status == "effective"]),
        "note": "病险等级与降等报废结论以主管部门认定/批复为准；平台只登记与留痕，不自动调整调度参数或水库名录。",
    }
