"""溃坝影响分析：下游影响对象台账 + 基于高程与距离的静态判读。

边界（页面与接口同时标注）：
- 平台没有溃坝洪水演进模型，不计算淹没范围、水深和到达时间。
- 判读只做两件事：对象地坪高程与正常蓄水位/坝顶高程比较；与坝址的距离分区。
- 结果用于自查"哪些下游对象低于正常蓄水位"这类确定性问题，不得作为避险决策依据。
"""

from __future__ import annotations

import math

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import platform_now
from ..db import get_db
from ..models import DamBreakTarget, Site, User
from ..schemas import DamBreakTargetCreate, DamBreakTargetOut, DamBreakTargetUpdate
from ..security import ensure_site_access, get_current_user, require_roles

router = APIRouter(prefix="/api/dam-break", tags=["dam-break"])

# 距离分区：只表达"离坝多远"，不表达淹没概率
ZONE_NEAR_KM = 1.0
ZONE_MID_KM = 3.0


def _site(db: Session, user: User, site_id: int) -> Site:
    ensure_site_access(user, site_id)
    site = db.get(Site, site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    return site


def _zone(distance_km: float | None) -> str:
    if distance_km is None:
        return "unknown"
    if distance_km <= ZONE_NEAR_KM:
        return "near"
    if distance_km <= ZONE_MID_KM:
        return "mid"
    return "far"


@router.get("/targets", response_model=list[DamBreakTargetOut])
def list_targets(
    site_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[DamBreakTarget]:
    _site(db, user, site_id)
    return list(
        db.scalars(
            select(DamBreakTarget)
            .where(DamBreakTarget.site_id == site_id)
            .order_by(DamBreakTarget.distance_km.is_(None), DamBreakTarget.distance_km, DamBreakTarget.id)
        ).all()
    )


@router.post("/targets", response_model=DamBreakTargetOut, status_code=201)
def create_target(
    payload: DamBreakTargetCreate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> DamBreakTarget:
    _site(db, user, payload.site_id)
    target = DamBreakTarget(**payload.model_dump(), created_at=platform_now())
    db.add(target)
    db.commit()
    db.refresh(target)
    return target


@router.patch("/targets/{target_id}", response_model=DamBreakTargetOut)
def update_target(
    target_id: int,
    payload: DamBreakTargetUpdate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> DamBreakTarget:
    target = db.get(DamBreakTarget, target_id)
    if target is None:
        raise HTTPException(status_code=404, detail="下游对象不存在")
    ensure_site_access(user, target.site_id)
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(target, field, value)
    db.commit()
    db.refresh(target)
    return target


@router.delete("/targets/{target_id}", status_code=204)
def delete_target(
    target_id: int,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> None:
    target = db.get(DamBreakTarget, target_id)
    if target is None:
        raise HTTPException(status_code=404, detail="下游对象不存在")
    ensure_site_access(user, target.site_id)
    db.delete(target)
    db.commit()


def _distance_from_site(site: Site, lon: float | None, lat: float | None) -> float | None:
    if site.lon is None or site.lat is None or lon is None or lat is None:
        return None
    # 球面距离近似，仅用于补全"距坝距离"字段，精确测量由登记人填写
    radius = 6371.0
    phi1, phi2 = math.radians(site.lat), math.radians(lat)
    d_phi = phi2 - phi1
    d_lambda = math.radians(lon - site.lon)
    a = math.sin(d_phi / 2) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(d_lambda / 2) ** 2
    return round(2 * radius * math.asin(math.sqrt(a)), 2)


@router.get("/analysis")
def analysis(
    site_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    site = _site(db, user, site_id)
    targets = list(
        db.scalars(
            select(DamBreakTarget)
            .where(DamBreakTarget.site_id == site_id)
            .order_by(DamBreakTarget.distance_km.is_(None), DamBreakTarget.distance_km, DamBreakTarget.id)
        ).all()
    )
    rows = []
    below_normal = 0
    below_crest = 0
    population_below_normal = 0
    for target in targets:
        distance = target.distance_km
        if distance is None:
            distance = _distance_from_site(site, target.lon, target.lat)
        zone = _zone(distance)
        elevation = target.ground_elevation
        lower_than_normal = (
            elevation is not None and site.normal_level is not None and elevation <= site.normal_level
        )
        lower_than_crest = (
            elevation is not None and site.crest_elevation is not None and elevation <= site.crest_elevation
        )
        if lower_than_normal:
            below_normal += 1
            population_below_normal += target.population or 0
        if lower_than_crest:
            below_crest += 1
        rows.append(
            {
                "id": target.id,
                "name": target.name,
                "kind": target.kind,
                "distance_km": distance,
                "distance_source": "登记" if target.distance_km is not None else ("按坐标估算" if distance is not None else "未填"),
                "zone": zone,
                "ground_elevation": elevation,
                "elevation_vs_normal": (
                    round(site.normal_level - elevation, 2) if elevation is not None and site.normal_level is not None else None
                ),
                "below_normal_level": lower_than_normal,
                "below_crest": lower_than_crest,
                "population": target.population,
                "note": target.note,
            }
        )
    return {
        "site_name": site.name,
        "normal_level": site.normal_level,
        "crest_elevation": site.crest_elevation,
        "dam_height": site.dam_height,
        "total_capacity": site.total_capacity,
        "target_total": len(targets),
        "below_normal_total": below_normal,
        "below_crest_total": below_crest,
        "population_below_normal": population_below_normal,
        "nearest_km": min((row["distance_km"] for row in rows if row["distance_km"] is not None), default=None),
        "targets": rows,
        "model": "elevation_distance_static",
        "boundary": (
            "平台未接入溃坝洪水演进模型：这里只把下游对象地坪高程与正常蓄水位/坝顶高程做静态比较，"
            "并按距坝距离分区，不计算淹没范围、水深与到达时间，不得作为避险转移或调度决策依据。"
        ),
        "note": (
            "低于正常蓄水位的对象属于需要重点核实的下游风险点；距坝距离优先取登记值，"
            "未填时按坝址与对象坐标估算。正式溃坝影响评价需专业模型与实测地形。"
        ),
    }
