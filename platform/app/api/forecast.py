"""预报与预演：简化水量平衡外推，明确标注非调度依据。"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import Site, User
from ..security import ensure_site_access, get_current_user
from ..services import forecast

router = APIRouter(prefix="/api/forecast", tags=["forecast"])


def _site(db: Session, user: User, site_id: int) -> Site:
    site = db.get(Site, site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    ensure_site_access(user, site_id)
    return site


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
