from __future__ import annotations

from datetime import datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import HTMLResponse, StreamingResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import platform_now, to_platform_naive
from ..db import get_db
from ..models import Site, Station, User
from ..security import ensure_site_access, get_current_user
from ..services import reports

router = APIRouter(prefix="/api/reports", tags=["reports"])

XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"


def _get_site(db: Session, user: User, site_id: int) -> Site:
    site = db.get(Site, site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    ensure_site_access(user, site_id)
    return site


def _get_station(db: Session, site: Site, station_id: int) -> Station:
    station = db.get(Station, station_id)
    if station is None or station.site_id != site.id:
        raise HTTPException(status_code=404, detail="测站不存在")
    return station


def _xlsx_response(buffer, filename: str) -> StreamingResponse:
    return StreamingResponse(
        buffer,
        media_type=XLSX,
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/water-level.xlsx")
def water_level_report(
    site_id: int,
    station_id: int,
    year: int = Query(ge=2000, le=2100),
    month: int = Query(ge=1, le=12),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> StreamingResponse:
    site = _get_site(db, user, site_id)
    station = _get_station(db, site, station_id)
    if not station.metric.startswith("water_level"):
        raise HTTPException(status_code=422, detail="该测站不是水位站")
    buffer = reports.water_level_report(db, site, station, year, month)
    return _xlsx_response(buffer, f"water_level_{year}_{month:02d}.xlsx")


@router.get("/rainfall.xlsx")
def rainfall_report(
    site_id: int,
    station_id: int,
    year: int = Query(ge=2000, le=2100),
    month: int = Query(ge=1, le=12),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> StreamingResponse:
    site = _get_site(db, user, site_id)
    station = _get_station(db, site, station_id)
    if not station.metric.startswith("rainfall"):
        raise HTTPException(status_code=422, detail="该测站不是雨量站")
    buffer = reports.rainfall_report(db, site, station, year, month)
    return _xlsx_response(buffer, f"rainfall_{year}_{month:02d}.xlsx")


@router.get("/safety.xlsx")
def safety_report(
    site_id: int,
    start: datetime | None = None,
    end: datetime | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> StreamingResponse:
    site = _get_site(db, user, site_id)
    end = to_platform_naive(end) or platform_now()
    start = to_platform_naive(start) or (end - timedelta(days=30))
    buffer = reports.safety_report(db, site, start, end)
    return _xlsx_response(buffer, f"safety_{start:%Y%m%d}_{end:%Y%m%d}.xlsx")


@router.get("/operations.xlsx")
def operations_ledger(
    site_id: int,
    year: int | None = None,
    month: int | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """运行台账：调度指令、闸门操作、放水记录、应急响应四张表。"""
    site = _get_site(db, user, site_id)
    now = platform_now()
    year = year or now.year
    month = month or now.month
    if not 1 <= month <= 12:
        raise HTTPException(status_code=422, detail="月份必须在 1-12 之间")
    buffer = reports.operations_ledger_report(db, site, year, month)
    return _xlsx_response(buffer, f"operations_{year}_{month:02d}.xlsx")


@router.get("/topics.xlsx")
def topics_ledger(
    site_id: int,
    year: int | None = None,
    month: int | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """专题台账：督查问题、病险认定、降等报废、白蚁检查、入侵告警、溃坝下游对象。"""
    site = _get_site(db, user, site_id)
    now = platform_now()
    year = year or now.year
    month = month or now.month
    if not 1 <= month <= 12:
        raise HTTPException(status_code=422, detail="月份必须在 1-12 之间")
    buffer = reports.topics_report(db, site, year, month)
    return _xlsx_response(buffer, f"topics_{year}_{month:02d}.xlsx")


@router.get("/integrity.html", response_class=HTMLResponse)
def integrity_report(
    site_id: int,
    year: int = Query(ge=2000, le=2100),
    month: int = Query(ge=1, le=12),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> HTMLResponse:
    site = _get_site(db, user, site_id)
    html = reports.integrity_report_html(db, site, year, month)
    return HTMLResponse(content=html)


@router.get("/integrity.docx")
def integrity_report_docx(
    site_id: int,
    year: int = Query(ge=2000, le=2100),
    month: int = Query(ge=1, le=12),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> StreamingResponse:
    site = _get_site(db, user, site_id)
    buffer = reports.integrity_report_docx(db, site, year, month)
    return StreamingResponse(
        buffer,
        media_type=DOCX,
        headers={"Content-Disposition": f'attachment; filename="integrity_{year}_{month:02d}.docx"'},
    )


@router.get("/hydrology.html", response_class=HTMLResponse)
def hydrology_report(
    site_id: int,
    year: int = Query(ge=2000, le=2100),
    month: int = Query(ge=1, le=12),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> HTMLResponse:
    """水情月报：雨情、水情、预报误差、纳雨能力与预警。"""
    site = _get_site(db, user, site_id)
    return HTMLResponse(content=reports.hydrology_report_html(db, site, year, month))


@router.get("/hydrology.docx")
def hydrology_report_docx(
    site_id: int,
    year: int = Query(ge=2000, le=2100),
    month: int = Query(ge=1, le=12),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> StreamingResponse:
    site = _get_site(db, user, site_id)
    buffer = reports.hydrology_report_docx(db, site, year, month)
    return StreamingResponse(
        buffer,
        media_type=DOCX,
        headers={"Content-Disposition": f'attachment; filename="hydrology_{year}_{month:02d}.docx"'},
    )


@router.get("/briefing.html", response_class=HTMLResponse)
def hydrology_briefing(
    site_id: int,
    hours: int = Query(default=24, ge=1, le=72),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> HTMLResponse:
    """水情简报/汛情专报：一页纸值班会商材料，可直接打印或归档。"""
    site = _get_site(db, user, site_id)
    return HTMLResponse(content=reports.briefing_html(db, site, hours=hours))


@router.get("/briefing.docx")
def hydrology_briefing_docx(
    site_id: int,
    hours: int = Query(default=24, ge=1, le=72),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> StreamingResponse:
    """值班一页纸 Word 归档，与 HTML 版使用同一份事实数据。"""
    site = _get_site(db, user, site_id)
    buffer = reports.briefing_docx(db, site, hours=hours)
    return StreamingResponse(
        buffer,
        media_type=DOCX,
        headers={"Content-Disposition": 'attachment; filename="duty-briefing.docx"'},
    )


@router.get("/object.docx")
def object_report(
    site_id: int,
    station_id: int,
    start: datetime = Query(description="统计开始时间（平台本地时间）"),
    end: datetime = Query(description="统计结束时间（平台本地时间）"),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> StreamingResponse:
    """单对象观测资料报告：基本信息、统计、过程线、预警、质量与签署。"""
    site = _get_site(db, user, site_id)
    station = _get_station(db, site, station_id)
    start_local = to_platform_naive(start)
    end_local = to_platform_naive(end)
    if end_local <= start_local:
        raise HTTPException(status_code=422, detail="结束时间必须晚于开始时间")
    buffer = reports.object_report_docx(db, site, station, start_local, end_local)
    return StreamingResponse(
        buffer,
        media_type=DOCX,
        headers={"Content-Disposition": f'attachment; filename="object_{station.code}.docx"'},
    )


@router.get("/combined.docx")
def combined_report(
    site_id: int,
    station_ids: str = Query(description="逗号分隔的测站 ID，最多 12 个"),
    start: datetime = Query(description="统计开始时间（平台本地时间）"),
    end: datetime = Query(description="统计结束时间（平台本地时间）"),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> StreamingResponse:
    """多对象时间轴报告：对象清单、统一时间轴采样表与逐对象章节。"""
    site = _get_site(db, user, site_id)
    ids: list[int] = []
    for token in station_ids.split(","):
        token = token.strip()
        if not token:
            continue
        try:
            ids.append(int(token))
        except ValueError as exc:
            raise HTTPException(status_code=422, detail="station_ids 必须是逗号分隔的整数") from exc
    ids = list(dict.fromkeys(ids))
    if not ids:
        raise HTTPException(status_code=422, detail="至少选择 1 个测站")
    if len(ids) > 12:
        raise HTTPException(status_code=422, detail="一次最多组合 12 个测站")
    stations = db.scalars(select(Station).where(Station.site_id == site.id, Station.id.in_(ids))).all()
    if len(stations) != len(ids):
        raise HTTPException(status_code=404, detail="测站不存在或不属于该水库")
    start_local = to_platform_naive(start)
    end_local = to_platform_naive(end)
    if end_local <= start_local:
        raise HTTPException(status_code=422, detail="结束时间必须晚于开始时间")
    buffer = reports.combined_report_docx(db, site, list(stations), start_local, end_local)
    return StreamingResponse(
        buffer,
        media_type=DOCX,
        headers={"Content-Disposition": 'attachment; filename="combined.docx"'},
    )


@router.get("/deformation.docx")
def deformation_report(
    site_id: int,
    start: datetime = Query(description="统计开始时间（平台本地时间）"),
    end: datetime = Query(description="统计结束时间（平台本地时间）"),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> StreamingResponse:
    """GNSS 变形监测报表：网点、三分量统计、合位移过程线与阈值判定。"""
    site = _get_site(db, user, site_id)
    start_local = to_platform_naive(start)
    end_local = to_platform_naive(end)
    if end_local <= start_local:
        raise HTTPException(status_code=422, detail="结束时间必须晚于开始时间")
    buffer = reports.deformation_report_docx(db, site, start_local, end_local)
    return StreamingResponse(
        buffer,
        media_type=DOCX,
        headers={"Content-Disposition": 'attachment; filename="deformation.docx"'},
    )
