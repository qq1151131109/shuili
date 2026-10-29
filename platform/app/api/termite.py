"""白蚁危害监测：监测桩/诱杀装置台账、检查记录与防治工单联动。

口径：
- 白蚁监测桩设备数据未接入时，页面显示「未接入」，检查记录只来自人工登记。
- 检查发现危害后可直接转管护工单（category=termite），工单进度回到运维页闭环。
- 危害等级只登记现场判定结果，平台不做自动识别。
"""

from __future__ import annotations

from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import platform_now
from ..db import get_db
from ..models import MaintenanceOrder, Site, TermiteCheck, TermitePoint, User
from ..schemas import (
    TermiteCheckCreate,
    TermiteCheckOut,
    TermitePointCreate,
    TermitePointOut,
    TermitePointUpdate,
)
from ..security import ensure_site_access, get_current_user, require_roles

router = APIRouter(prefix="/api/termite", tags=["termite"])

HAZARD_ORDER = {"none": 0, "light": 1, "moderate": 2, "severe": 3}


def _site(db: Session, user: User, site_id: int) -> Site:
    ensure_site_access(user, site_id)
    site = db.get(Site, site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    return site


def _point_or_404(db: Session, point_id: int, user: User) -> TermitePoint:
    point = db.get(TermitePoint, point_id)
    if point is None:
        raise HTTPException(status_code=404, detail="白蚁监测点不存在")
    ensure_site_access(user, point.site_id)
    return point


@router.get("/points", response_model=list[TermitePointOut])
def list_points(
    site_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[TermitePoint]:
    _site(db, user, site_id)
    return list(
        db.scalars(
            select(TermitePoint)
            .where(TermitePoint.site_id == site_id)
            .order_by(TermitePoint.code)
        ).all()
    )


@router.post("/points", response_model=TermitePointOut, status_code=201)
def create_point(
    payload: TermitePointCreate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> TermitePoint:
    _site(db, user, payload.site_id)
    exists = db.scalars(
        select(TermitePoint).where(TermitePoint.site_id == payload.site_id, TermitePoint.code == payload.code)
    ).first()
    if exists is not None:
        raise HTTPException(status_code=409, detail="该水库已有同编号的监测点")
    point = TermitePoint(**payload.model_dump(), created_at=platform_now())
    db.add(point)
    db.commit()
    db.refresh(point)
    return point


@router.patch("/points/{point_id}", response_model=TermitePointOut)
def update_point(
    point_id: int,
    payload: TermitePointUpdate,
    user: User = Depends(require_roles("admin", "manager", "inspector")),
    db: Session = Depends(get_db),
) -> TermitePoint:
    point = _point_or_404(db, point_id, user)
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(point, field, value)
    db.commit()
    db.refresh(point)
    return point


@router.get("/checks", response_model=list[TermiteCheckOut])
def list_checks(
    site_id: int,
    point_id: int | None = None,
    limit: int = Query(default=100, ge=1, le=300),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[TermiteCheck]:
    _site(db, user, site_id)
    query = select(TermiteCheck).where(TermiteCheck.site_id == site_id)
    if point_id is not None:
        query = query.where(TermiteCheck.point_id == point_id)
    return list(db.scalars(query.order_by(TermiteCheck.checked_on.desc(), TermiteCheck.id.desc()).limit(limit)).all())


@router.post("/checks", response_model=TermiteCheckOut, status_code=201)
def create_check(
    payload: TermiteCheckCreate,
    user: User = Depends(require_roles("admin", "manager", "inspector")),
    db: Session = Depends(get_db),
) -> TermiteCheck:
    _site(db, user, payload.site_id)
    point = _point_or_404(db, payload.point_id, user)
    if point.site_id != payload.site_id:
        raise HTTPException(status_code=422, detail="监测点不属于该水库")
    if payload.result != "normal" and payload.severity == "none":
        raise HTTPException(status_code=422, detail="发现白蚁或装置损坏时必须填写危害等级")
    # 检查结果正常时危害等级必须归零，避免出现「正常 + 轻度危害」的自相矛盾记录
    severity = "none" if payload.result == "normal" else payload.severity
    check = TermiteCheck(
        site_id=payload.site_id,
        point_id=payload.point_id,
        checked_on=payload.checked_on,
        result=payload.result,
        severity=severity,
        action=payload.action,
        note=payload.note,
        photo_url=payload.photo_url,
        recorded_by=user.full_name or user.username,
        created_at=platform_now(),
    )
    db.add(check)
    db.flush()
    # 装置状态与危害状态分开：检查结论只改危害等级；装置损坏才改装置状态，
    # 人工检查不能把「离线」装置改回正常（离线是装置事实，不是检查结论）。
    point.last_checked_on = payload.checked_on
    point.hazard_level = severity
    if payload.result == "damaged":
        point.device_status = "damaged"
    if payload.create_order and payload.result != "normal":
        point_name = point.name
        db.add(
            MaintenanceOrder(
                site_id=payload.site_id,
                # 带上检查记录 id，同点位同一天多次检查不会生成重复工单号
                code=f"BY-{platform_now():%Y%m%d}-{point.id}-{check.id}",
                category="termite",
                title=f"白蚁防治 · {point_name}",
                description=payload.action or payload.note or "检查发现白蚁危害，需现场防治。",
                assignee="",
                planned_at=platform_now(),
                status="pending",
                created_at=platform_now(),
            )
        )
    db.commit()
    db.refresh(check)
    return check


@router.get("/summary")
def summary(
    site_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    _site(db, user, site_id)
    points = list(db.scalars(select(TermitePoint).where(TermitePoint.site_id == site_id)).all())
    checks = list(
        db.scalars(
            select(TermiteCheck)
            .where(TermiteCheck.site_id == site_id)
            .order_by(TermiteCheck.checked_on.desc(), TermiteCheck.id.desc())
            .limit(200)
        ).all()
    )
    today = platform_now().date()
    unchecked_days = [
        point
        for point in points
        if point.last_checked_on is None or (today - point.last_checked_on).days > 30
    ]
    worst = max(points, key=lambda point: HAZARD_ORDER.get(point.hazard_level, 0), default=None)
    open_orders = list(
        db.scalars(
            select(MaintenanceOrder).where(
                MaintenanceOrder.site_id == site_id,
                MaintenanceOrder.category == "termite",
                MaintenanceOrder.status.in_(("pending", "in_progress", "overdue")),
            )
        ).all()
    )
    return {
        "point_total": len(points),
        # 需关注＝检查发现危害（等级非 none），与装置是否离线无关
        "point_attention": len([point for point in points if point.hazard_level != "none"]),
        "point_offline": len([point for point in points if point.device_status == "offline"]),
        "device_damaged": len([point for point in points if point.device_status == "damaged"]),
        "severe_total": len([point for point in points if point.hazard_level in {"moderate", "severe"}]),
        "unchecked_overdue": len(unchecked_days),
        "check_total": len(checks),
        "last_checked_on": checks[0].checked_on.isoformat() if checks else None,
        "worst_hazard": worst.hazard_level if worst else "none",
        "open_orders": len(open_orders),
        "device_feed": "not_connected",
        "note": "白蚁监测桩设备数据尚未接入，检查结论来自人工登记；发现危害可转管护工单跟进防治。",
    }
