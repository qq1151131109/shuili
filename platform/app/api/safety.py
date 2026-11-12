"""大坝安全监测：断面、浸润线与渗压—库水位相关分析。"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import DamSection, Site, Station, User
from ..schemas import DamSectionIn
from ..security import ensure_site_access, get_current_user, require_roles
from ..services import safety

router = APIRouter(prefix="/api/safety", tags=["safety"])


def _site(db: Session, user: User, site_id: int) -> Site:
    site = db.get(Site, site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    ensure_site_access(user, site_id)
    return site


def _section_payload(db: Session, section: DamSection) -> dict:
    stations = safety.section_stations(db, section)
    return {
        "id": section.id,
        "site_id": section.site_id,
        "code": section.code,
        "name": section.name,
        "chainage_m": section.chainage_m,
        "crest_elevation": section.crest_elevation,
        "design_phreatic": section.design_phreatic or [],
        "note": section.note,
        "stations": [
            {
                "id": station.id,
                "name": station.name,
                "metric": station.metric,
                "unit": station.unit,
                "elevation": station.elevation,
                "section_offset_m": station.section_offset_m,
            }
            for station in stations
        ],
    }


@router.get("/sections")
def list_sections(
    site_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    _site(db, user, site_id)
    return [_section_payload(db, section) for section in safety.sections_for_site(db, site_id)]


@router.post("/sections", status_code=201)
def create_section(
    payload: DamSectionIn,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> dict:
    _site(db, user, payload.site_id)
    exists = db.scalars(
        select(DamSection).where(DamSection.site_id == payload.site_id, DamSection.code == payload.code)
    ).first()
    if exists is not None:
        raise HTTPException(status_code=409, detail="该水库下断面编码已存在")
    section = DamSection(
        site_id=payload.site_id,
        code=payload.code,
        name=payload.name,
        chainage_m=payload.chainage_m,
        crest_elevation=payload.crest_elevation,
        design_phreatic=[point.model_dump() for point in payload.design_phreatic],
        note=payload.note,
    )
    db.add(section)
    db.flush()
    _assign_stations(db, section, payload.stations)
    db.commit()
    db.refresh(section)
    return _section_payload(db, section)


@router.put("/sections/{section_id}")
def update_section(
    section_id: int,
    payload: DamSectionIn,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> dict:
    section = db.get(DamSection, section_id)
    if section is None:
        raise HTTPException(status_code=404, detail="断面不存在")
    _site(db, user, section.site_id)
    section.name = payload.name
    section.code = payload.code
    section.chainage_m = payload.chainage_m
    section.crest_elevation = payload.crest_elevation
    section.design_phreatic = [point.model_dump() for point in payload.design_phreatic]
    section.note = payload.note
    _assign_stations(db, section, payload.stations)
    db.commit()
    db.refresh(section)
    return _section_payload(db, section)


def _assign_stations(db: Session, section: DamSection, assignments) -> None:
    """按提交清单重设断面归属：未列出的测点从该断面移除，避免残留错误归属。"""
    wanted = {item.station_id for item in assignments}
    for station in safety.section_stations(db, section):
        if station.id not in wanted:
            station.section_id = None
            station.section_offset_m = None
    for item in assignments:
        station = db.get(Station, item.station_id)
        if station is None or station.site_id != section.site_id:
            raise HTTPException(status_code=422, detail=f"测点 {item.station_id} 不属于该水库")
        station.section_id = section.id
        station.section_offset_m = item.section_offset_m
        if item.elevation is not None:
            station.elevation = item.elevation


@router.get("/phreatic")
def get_phreatic(
    site_id: int,
    section_id: int | None = None,
    hours: float = Query(default=24.0, ge=1, le=24 * 30),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    site = _site(db, user, site_id)
    sections = safety.sections_for_site(db, site_id)
    if not sections:
        return {
            "available": False,
            "sections": [],
            "reason": "还没有登记安全监测断面，无法绘制浸润线",
            "note": safety.NOTE,
        }
    section = next((item for item in sections if item.id == section_id), sections[0])
    payload = safety.phreatic(db, site, section, hours=hours)
    payload["sections"] = [{"id": item.id, "name": item.name, "code": item.code} for item in sections]
    return payload


@router.get("/deformation")
def get_deformation(
    site_id: int,
    hours: int = Query(default=168, ge=1, le=720),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    site = _site(db, user, site_id)
    return safety.deformation(db, site, hours=hours)


@router.get("/correlation")
def get_correlation(
    site_id: int,
    station_id: int,
    days: int = Query(default=90, ge=1, le=365),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    site = _site(db, user, site_id)
    station = db.get(Station, station_id)
    if station is None or station.site_id != site_id:
        raise HTTPException(status_code=404, detail="测点不存在")
    return safety.correlation(db, site, station, days=days)
