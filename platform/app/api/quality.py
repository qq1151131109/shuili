"""数据质量扫描与人工标记。"""

from __future__ import annotations

from datetime import timedelta
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..config import platform_now
from ..db import get_db
from ..models import InspectionRoute, InspectionTask, Measurement, Site, Station, User
from ..schemas import MeasurementQualityUpdate
from ..security import ensure_site_access, get_current_user, require_roles
from ..services import quality as quality_service
from ..services import station_status

router = APIRouter(prefix="/api", tags=["quality"])

QUALITY_VALUES = {"ok", "suspect", "bad"}


@router.post("/quality/scan")
def scan_quality(
    site_id: int,
    hours: int = Query(default=24, ge=1, le=24 * 90),
    apply: bool = Query(default=False),
    user: User = Depends(require_roles("admin", "manager", "inspector")),
    db: Session = Depends(get_db),
) -> dict:
    site = db.get(Site, site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    ensure_site_access(user, site_id)
    result = quality_service.scan(db, site, hours=hours)
    if apply and result["issues"]:
        applied = 0
        for issue in result["issues"]:
            measurement = db.get(Measurement, issue["measurement_id"])
            if measurement is None or measurement.quality == "bad":
                continue
            measurement.quality = "suspect"
            measurement.quality_note = "自动扫描：" + "；".join(issue["reasons"])[:240]
            measurement.quality_updated_by = user.username
            measurement.quality_updated_at = platform_now()
            applied += 1
        db.commit()
        result["applied"] = applied
    else:
        result["applied"] = 0
    return result


@router.get("/quality/issues")
def list_quality_issues(
    site_id: int,
    limit: int = Query(default=200, ge=1, le=1000),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    ensure_site_access(user, site_id)
    measures = db.scalars(
        select(Measurement)
        .where(Measurement.site_id == site_id, Measurement.quality != "ok")
        .order_by(Measurement.ts.desc())
        .limit(limit)
    ).all()
    stations = {
        station.id: station
        for station in db.scalars(select(Station).where(Station.site_id == site_id)).all()
    }
    return [
        {
            "measurement_id": item.id,
            "station_id": item.station_id,
            "station_name": stations[item.station_id].name if item.station_id in stations else str(item.station_id),
            "metric": item.metric,
            "ts": item.ts.isoformat(),
            "value": item.value,
            "quality": item.quality,
            "note": item.quality_note,
            "updated_by": item.quality_updated_by,
            "updated_at": item.quality_updated_at.isoformat() if item.quality_updated_at else None,
        }
        for item in measures
    ]


@router.post("/quality/inspection-task")
def create_quality_inspection(
    site_id: int,
    hours: int = Query(default=24, ge=1, le=24 * 30),
    user: User = Depends(require_roles("admin", "manager", "inspector")),
    db: Session = Depends(get_db),
) -> dict:
    """扫描最近数据质量，生成一条数据质量巡检任务。

    四类口径：超出阈值/量程、数据突变、数据缺报、设备离线；连续不变单独计数。
    """
    site = db.get(Site, site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    ensure_site_access(user, site_id)
    result = quality_service.scan(db, site, hours=hours)
    issues = result["issues"]
    threshold = sum(1 for issue in issues if any("量程" in reason for reason in issue["reasons"]))
    jump = sum(1 for issue in issues if any("突跳" in reason for reason in issue["reasons"]))
    flat = sum(1 for issue in issues if any("不变" in reason for reason in issue["reasons"]))
    stations = db.scalars(select(Station).where(Station.site_id == site_id)).all()
    cutoff = platform_now() - timedelta(hours=hours)
    counts = dict(
        db.execute(
            select(Measurement.station_id, func.count(Measurement.id))
            .where(Measurement.site_id == site_id, Measurement.ts >= cutoff, Measurement.quality == "ok")
            .group_by(Measurement.station_id)
        ).all()
    )
    missing = 0
    offline = 0
    for station in stations:
        if not station_status.station_is_online(station):
            offline += 1
        if station.metric == "video":
            continue
        interval = max(5, station.expected_interval_minutes or 60)
        expected = max(1, int(hours * 60 / interval))
        actual = int(counts.get(station.id, 0))
        if actual < expected * 0.8:
            missing += 1
    total = threshold + jump + missing + offline + flat
    if total == 0:
        raise HTTPException(status_code=422, detail="最近数据质量正常，没有需要生成的巡检任务")
    route = db.scalars(
        select(InspectionRoute)
        .where(InspectionRoute.site_id == site_id, InspectionRoute.active.is_(True))
        .order_by(InspectionRoute.id)
    ).first()
    if route is None:
        raise HTTPException(status_code=422, detail="该水库没有可用的巡检路线")
    marker = f"[quality:{site_id}:{platform_now():%Y%m%d%H}]"
    existing = db.scalars(
        select(InspectionTask).where(
            InspectionTask.site_id == site_id,
            InspectionTask.status.in_(["pending", "in_progress", "overdue"]),
            InspectionTask.notes.like(f"{marker}%"),
        )
    ).first()
    summary = {
        "threshold": threshold,
        "jump": jump,
        "missing": missing,
        "offline": offline,
        "flat": flat,
        "total": total,
        "scanned": result["scanned"],
    }
    if existing is not None:
        return {"task_id": existing.id, "created": False, "counts": summary}
    task = InspectionTask(
        site_id=site_id,
        route_id=route.id,
        type="data",
        due_at=platform_now() + timedelta(hours=24),
        notes=(
            f"{marker} 数据质量巡检：超阈值/量程 {threshold}，数据突变 {jump}，"
            f"数据缺报 {missing}，设备离线 {offline}，连续不变 {flat}"
        ),
    )
    db.add(task)
    db.commit()
    db.refresh(task)
    return {"task_id": task.id, "created": True, "counts": summary}


@router.patch("/measurements/{measurement_id}/quality")
def mark_quality(
    measurement_id: int,
    payload: MeasurementQualityUpdate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> dict:
    if payload.quality not in QUALITY_VALUES:
        raise HTTPException(status_code=422, detail="质量标记必须为 ok/suspect/bad")
    measurement = db.get(Measurement, measurement_id)
    if measurement is None:
        raise HTTPException(status_code=404, detail="观测记录不存在")
    ensure_site_access(user, measurement.site_id)
    measurement.quality = payload.quality
    measurement.quality_note = payload.note[:255]
    measurement.quality_updated_by = user.username
    measurement.quality_updated_at = platform_now()
    db.commit()
    return {
        "measurement_id": measurement.id,
        "quality": measurement.quality,
        "note": measurement.quality_note,
        "updated_by": measurement.quality_updated_by,
    }
