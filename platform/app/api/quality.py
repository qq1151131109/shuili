"""数据质量扫描与人工标记。"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import platform_now
from ..db import get_db
from ..models import Measurement, Site, Station, User
from ..schemas import MeasurementQualityUpdate
from ..security import ensure_site_access, get_current_user, require_roles
from ..services import quality as quality_service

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
