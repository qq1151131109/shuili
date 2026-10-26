"""堤防运管专题：分段台账、风险等级、巡查责任与超期提醒。"""

from __future__ import annotations

from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import platform_now
from ..db import get_db
from ..models import DikeSegment, Hazard, InspectionPoint, InspectionRecord, RiskSource, Site, User
from ..schemas import DikeSegmentCreate, DikeSegmentOut
from ..security import ensure_site_access, get_current_user, require_roles
from ..services.patch import apply_patch

router = APIRouter(prefix="/api/dike", tags=["dike"])

RISK_LEVELS = {"low", "medium", "high", "major"}
SEGMENT_STATUSES = {"normal", "watch", "abnormal"}


def _validate(payload: DikeSegmentCreate) -> None:
    if payload.risk_level not in RISK_LEVELS:
        raise HTTPException(status_code=422, detail="堤防风险等级不合法")
    if payload.status not in SEGMENT_STATUSES:
        raise HTTPException(status_code=422, detail="堤防状态不合法")
    if payload.length_km < 0:
        raise HTTPException(status_code=422, detail="堤防长度不能为负")


def _validate_point(db: Session, site_id: int, point_id: int | None) -> None:
    if point_id is None:
        return
    point = db.get(InspectionPoint, point_id)
    if point is None or point.site_id != site_id:
        raise HTTPException(status_code=422, detail="巡查点不存在或不属于该水库")


@router.get("/segments", response_model=list[DikeSegmentOut])
def list_segments(
    site_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[DikeSegmentOut]:
    ensure_site_access(user, site_id)
    rows = db.scalars(
        select(DikeSegment).where(DikeSegment.site_id == site_id).order_by(DikeSegment.code)
    ).all()
    return [DikeSegmentOut.model_validate(row) for row in rows]


@router.post("/segments", response_model=DikeSegmentOut, status_code=201)
def create_segment(
    payload: DikeSegmentCreate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> DikeSegmentOut:
    _validate(payload)
    if db.get(Site, payload.site_id) is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    ensure_site_access(user, payload.site_id)
    _validate_point(db, payload.site_id, payload.inspection_point_id)
    exists = db.scalars(
        select(DikeSegment).where(
            DikeSegment.site_id == payload.site_id, DikeSegment.code == payload.code
        )
    ).first()
    if exists:
        raise HTTPException(status_code=409, detail="堤防分段编码已存在")
    segment = DikeSegment(**payload.model_dump())
    db.add(segment)
    db.commit()
    db.refresh(segment)
    return DikeSegmentOut.model_validate(segment)


@router.patch("/segments/{segment_id}", response_model=DikeSegmentOut)
def update_segment(
    segment_id: int,
    payload: dict,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> DikeSegmentOut:
    segment = db.get(DikeSegment, segment_id)
    if segment is None:
        raise HTTPException(status_code=404, detail="堤防分段不存在")
    ensure_site_access(user, segment.site_id)
    if payload.get("risk_level") and payload["risk_level"] not in RISK_LEVELS:
        raise HTTPException(status_code=422, detail="堤防风险等级不合法")
    if payload.get("status") and payload["status"] not in SEGMENT_STATUSES:
        raise HTTPException(status_code=422, detail="堤防状态不合法")
    if "inspection_point_id" in payload:
        _validate_point(db, segment.site_id, payload["inspection_point_id"])
    allowed = {
        "name", "start_station", "end_station", "length_km", "dike_type", "grade",
        "crest_elevation", "design_level", "risk_level", "status", "responsible",
        "phone", "inspection_point_id", "last_inspection_at", "next_inspection_at",
        "lon", "lat", "notes",
    }
    try:
        apply_patch(segment, payload, allowed)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    db.commit()
    db.refresh(segment)
    return DikeSegmentOut.model_validate(segment)


@router.delete("/segments/{segment_id}")
def delete_segment(
    segment_id: int,
    user: User = Depends(require_roles("admin")),
    db: Session = Depends(get_db),
) -> dict:
    segment = db.get(DikeSegment, segment_id)
    if segment is None:
        raise HTTPException(status_code=404, detail="堤防分段不存在")
    ensure_site_access(user, segment.site_id)
    db.delete(segment)
    db.commit()
    return {"deleted": segment_id}


@router.get("/summary")
def summary(
    site_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    ensure_site_access(user, site_id)
    segments = db.scalars(select(DikeSegment).where(DikeSegment.site_id == site_id)).all()
    risks = db.scalars(
        select(RiskSource).where(RiskSource.site_id == site_id, RiskSource.category == "dike")
    ).all()
    point_ids = [s.inspection_point_id for s in segments if s.inspection_point_id]
    hazards = db.scalars(
        select(Hazard).where(
            Hazard.site_id == site_id,
            Hazard.status != "closed",
            Hazard.point_id.in_(point_ids) if point_ids else Hazard.id == -1,
        )
    ).all()
    now = platform_now()
    records = (
        db.scalars(
            select(InspectionRecord).where(
                InspectionRecord.point_id.in_(point_ids),
                InspectionRecord.recorded_at >= now - timedelta(days=30),
            )
        ).all()
        if point_ids
        else []
    )
    latest_by_point: dict[int, object] = {}
    for record in records:
        current = latest_by_point.get(record.point_id)
        if current is None or record.recorded_at > current:
            latest_by_point[record.point_id] = record.recorded_at

    def last_inspection(segment: DikeSegment):
        candidates = [
            value
            for value in (
                segment.last_inspection_at,
                latest_by_point.get(segment.inspection_point_id),
            )
            if value is not None
        ]
        return max(candidates) if candidates else None

    def is_overdue(segment: DikeSegment) -> bool:
        if segment.next_inspection_at is not None:
            return segment.next_inspection_at < now
        last = last_inspection(segment)
        return last is None or last < now - timedelta(days=7)

    overdue = [segment for segment in segments if is_overdue(segment)]
    missing_owner = [segment for segment in segments if not segment.responsible or not segment.phone]
    by_risk = {level: 0 for level in ("low", "medium", "high", "major")}
    by_status = {status: 0 for status in ("normal", "watch", "abnormal")}
    for segment in segments:
        by_risk[segment.risk_level] = by_risk.get(segment.risk_level, 0) + 1
        by_status[segment.status] = by_status.get(segment.status, 0) + 1
    risk_open = [risk for risk in risks if risk.status != "closed"]
    major_open = [risk for risk in risk_open if risk.risk_level in {"high", "major"}]
    recent_cutoff = now - timedelta(days=7)
    recently_inspected = [
        segment
        for segment in segments
        if last_inspection(segment) and last_inspection(segment) >= recent_cutoff
    ]
    gaps = []
    if not segments:
        gaps.append("堤防分段台账未建立")
    if missing_owner:
        gaps.append(f"{len(missing_owner)} 段堤防未登记责任人/电话")
    if overdue:
        gaps.append(f"{len(overdue)} 段堤防巡查超期")
    if major_open:
        gaps.append(f"{len(major_open)} 项较大以上堤防危险源未闭环")
    if segments and not risks:
        gaps.append("堤防危险源清单未建立")
    return {
        "segment_count": len(segments),
        "total_length_km": round(sum(segment.length_km for segment in segments), 3),
        "by_risk": by_risk,
        "by_status": by_status,
        "risk_source_open": len(risk_open),
        "risk_source_major": len(major_open),
        "open_hazards": len(hazards),
        "inspection_overdue": len(overdue),
        "missing_owner": len(missing_owner),
        "recently_inspected": len(recently_inspected),
        "coverage_rate": round(len(recently_inspected) / len(segments), 3) if segments else 0.0,
        "gaps": gaps,
    }
