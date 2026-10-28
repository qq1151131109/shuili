from __future__ import annotations

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import ManagementRecord, Site, User
from ..schemas import ManagementRecordCreate, ManagementRecordOut
from ..security import ensure_site_access, get_current_user, require_roles
from ..services.attachments import save_attachment
from ..services.patch import apply_patch

router = APIRouter(prefix="/api/management-records", tags=["management"])

CATEGORIES = {"system", "training", "funding", "plan", "drill", "review"}
STATUSES = {"registered", "expired", "missing"}


def _validate(payload: ManagementRecordCreate) -> None:
    if payload.category not in CATEGORIES:
        raise HTTPException(status_code=422, detail="台账类别不合法")
    if payload.status not in STATUSES:
        raise HTTPException(status_code=422, detail="台账状态不合法")


@router.get("", response_model=list[ManagementRecordOut])
def list_records(
    site_id: int,
    category: str | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[ManagementRecordOut]:
    ensure_site_access(user, site_id)
    stmt = select(ManagementRecord).where(ManagementRecord.site_id == site_id).order_by(ManagementRecord.created_at.desc())
    if category:
        stmt = stmt.where(ManagementRecord.category == category)
    return [ManagementRecordOut.model_validate(row) for row in db.scalars(stmt).all()]


@router.post("", response_model=ManagementRecordOut, status_code=201)
def create_record(
    payload: ManagementRecordCreate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> ManagementRecordOut:
    _validate(payload)
    if db.get(Site, payload.site_id) is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    ensure_site_access(user, payload.site_id)
    record = ManagementRecord(**payload.model_dump())
    db.add(record)
    db.commit()
    db.refresh(record)
    return ManagementRecordOut.model_validate(record)


@router.patch("/{record_id}", response_model=ManagementRecordOut)
def update_record(
    record_id: int,
    payload: dict,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> ManagementRecordOut:
    record = db.get(ManagementRecord, record_id)
    if record is None:
        raise HTTPException(status_code=404, detail="台账不存在")
    ensure_site_access(user, record.site_id)
    if payload.get("category") and payload["category"] not in CATEGORIES:
        raise HTTPException(status_code=422, detail="台账类别不合法")
    if payload.get("status") and payload["status"] not in STATUSES:
        raise HTTPException(status_code=422, detail="台账状态不合法")
    try:
        apply_patch(
            record,
            payload,
            {"category", "title", "status", "occurred_on", "note", "file_url"},
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    db.commit()
    db.refresh(record)
    return ManagementRecordOut.model_validate(record)


@router.post("/{record_id}/attachment")
async def upload_record_attachment(
    record_id: int,
    file: UploadFile = File(...),
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> dict:
    """上传制度、预案、培训、资金等台账原件。"""
    record = db.get(ManagementRecord, record_id)
    if record is None:
        raise HTTPException(status_code=404, detail="台账不存在")
    ensure_site_access(user, record.site_id)
    saved = await save_attachment(file, "management", record.site_id)
    record.file_url = saved["url"]
    record.file_name = saved["name"]
    db.commit()
    return saved


@router.delete("/{record_id}")
def delete_record(
    record_id: int,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> dict:
    record = db.get(ManagementRecord, record_id)
    if record is None:
        raise HTTPException(status_code=404, detail="台账不存在")
    ensure_site_access(user, record.site_id)
    db.delete(record)
    db.commit()
    return {"deleted": record_id}
