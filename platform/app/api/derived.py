"""派生量快照查询：报表与历史回放按时间取当时固化的蓄量/库容口径。"""

from __future__ import annotations

from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from ..config import to_platform_naive
from ..db import get_db
from ..models import DerivedSnapshot, Site, User
from ..security import ensure_site_access, get_current_user
from ..services import snapshot

router = APIRouter(prefix="/api/derived", tags=["derived"])


def _site(db: Session, user: User, site_id: int) -> Site:
    site = db.get(Site, site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    ensure_site_access(user, site_id)
    return site


def _payload(row: DerivedSnapshot) -> dict:
    return {
        "ts": row.ts.isoformat(),
        "level": row.level,
        "storage_wan_m3": row.storage_wan_m3,
        "total_capacity_wan_m3": row.total_capacity_wan_m3,
        "storage_ratio": row.storage_ratio,
        "flood_limit_margin_m": row.flood_limit_margin_m,
        "remaining_storage_wan_m3": row.remaining_storage_wan_m3,
        "rain_capacity_mm": row.rain_capacity_mm,
        "rain_capacity_pa_mm": row.rain_capacity_pa_mm,
        "reference_levels": row.reference_levels or [],
        "capacity_layers": row.capacity_layers or [],
        "note": row.note,
    }


@router.get("/history")
def history(
    site_id: int,
    start: datetime,
    end: datetime,
    limit: int = Query(default=2000, ge=1, le=10000),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    _site(db, user, site_id)
    start_local = to_platform_naive(start)
    end_local = to_platform_naive(end)
    if end_local <= start_local:
        raise HTTPException(status_code=422, detail="结束时间必须晚于开始时间")
    rows = snapshot.history(db, site_id, start_local, end_local, limit=limit)
    return {"available": bool(rows), "snapshots": [_payload(row) for row in rows]}


@router.get("/at")
def at(
    site_id: int,
    at: datetime,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    _site(db, user, site_id)
    row = snapshot.nearest(db, site_id, to_platform_naive(at))
    if row is None:
        return {"available": False, "reason": "该时刻之前没有派生快照"}
    return {"available": True, "snapshot": _payload(row)}
