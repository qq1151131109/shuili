"""预报与预演：简化水量平衡外推，明确标注非调度依据。"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import Measurement, Site, Station, User
from ..security import ensure_site_access, get_current_user
from ..services import forecast

router = APIRouter(prefix="/api/forecast", tags=["forecast"])


def _site(db: Session, user: User, site_id: int) -> Site:
    site = db.get(Site, site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    ensure_site_access(user, site_id)
    return site


@router.get("/rain-capacity")
def rain_capacity(
    site_id: int,
    runoff_coeff: float = Query(default=0.35, ge=0.05, le=0.95),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """按当前水面面积与集雨面积估算“还能承受多少毫米降雨”。

    这是概化估算，不是专业洪水预报，不得作为调度依据。
    """
    site = _site(db, user, site_id)
    latest = db.scalars(
        select(Measurement)
        .join(Station, Station.id == Measurement.station_id)
        .where(
            Measurement.site_id == site_id,
            Measurement.metric == "water_level",
            Measurement.quality == "ok",
            Station.metric == "water_level",
        )
        .order_by(Measurement.ts.desc())
        .limit(1)
    ).first()
    missing = []
    if latest is None:
        missing.append("当前水位")
    if site.flood_limit_level is None:
        missing.append("汛限水位")
    if not site.surface_area_km2:
        missing.append("水面面积")
    if not site.catchment_area_km2:
        missing.append("集雨面积")
    if missing:
        return {
            "available": False,
            "reason": f"缺少{'、'.join(missing)}，暂不能估算",
            "runoff_coeff": runoff_coeff,
            "note": "估算值，非专业洪水预报，不得作为调度依据。",
        }

    current = float(latest.value)
    flood = float(site.flood_limit_level)
    delta = flood - current
    if delta <= 0:
        return {
            "available": True,
            "status": "over_limit",
            "current_level": round(current, 2),
            "flood_limit_level": round(flood, 2),
            "delta_level_m": 0.0,
            "remaining_storage_wan_m3": 0.0,
            "capacity_mm": 0.0,
            "runoff_coeff": runoff_coeff,
            "assumptions": [
                "当前水位已达到或超过汛限，剩余调蓄按 0 计。",
                "未考虑库容曲线、前期影响雨量、泄流与蒸发。",
            ],
            "note": "估算值，非专业洪水预报，不得作为调度依据。",
        }
    remaining_storage = float(site.surface_area_km2) * 1_000_000 * delta
    capacity_mm = remaining_storage / (float(site.catchment_area_km2) * 1000 * runoff_coeff)
    return {
        "available": True,
        "status": "under_limit",
        "current_level": round(current, 2),
        "flood_limit_level": round(flood, 2),
        "delta_level_m": round(delta, 2),
        "remaining_storage_wan_m3": round(remaining_storage / 10_000, 1),
        "capacity_mm": round(capacity_mm, 0),
        "runoff_coeff": runoff_coeff,
        "assumptions": [
            "按当前水面面积 × 汛限水位差估算剩余库容。",
            f"按集雨面积 {site.catchment_area_km2} km²、径流系数 {runoff_coeff} 换算降雨量。",
            "未考虑库容曲线、前期影响雨量、泄流、蒸发与降雨时空分布。",
        ],
        "note": "估算值，非专业洪水预报，不得作为调度依据。",
    }


@router.get("/reservoir")
def reservoir_forecast(
    site_id: int,
    hours: int = Query(default=24, ge=1, le=72),
    rain_mm: float | None = Query(default=None, ge=0, le=1000),
    runoff_coeff: float = Query(default=0.55, ge=0, le=1),
    outflow_m3s: float | None = Query(default=None, ge=0, le=10000),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    site = _site(db, user, site_id)
    return forecast.build_forecast(
        db,
        site,
        hours=hours,
        rain_mm=rain_mm,
        runoff_coeff=runoff_coeff,
        outflow_m3s=outflow_m3s,
    )


@router.get("/rehearsal")
def reservoir_rehearsal(
    site_id: int,
    gate_pct: float = Query(default=50, ge=0, le=100),
    hours: int = Query(default=12, ge=1, le=48),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    site = _site(db, user, site_id)
    return forecast.rehearse(db, site, gate_pct=gate_pct, hours=hours)
