from __future__ import annotations

from datetime import datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..config import platform_now, to_platform_naive
from ..db import get_db
from ..models import Alarm, Hazard, InspectionTask, Measurement, Site, Station, User
from ..schemas import (
    MeasurementOut,
    OverviewOut,
    SiteCreate,
    SiteOut,
    StationCreate,
    StationOut,
    TimeseriesOut,
    TimeseriesPoint,
)
from ..security import ensure_site_access, get_current_user, require_roles, visible_site_ids
from ..services.alarm_engine import alarm_stats
from ..services.metrics import label_for, unit_for
from ..services.patch import apply_patch

router = APIRouter(prefix="/api", tags=["core"])


def _visible_site_ids(user: User) -> list[int] | None:
    return visible_site_ids(user)


@router.get("/sites", response_model=list[SiteOut])
def list_sites(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> list[SiteOut]:
    stmt = select(Site).order_by(Site.id)
    visible = _visible_site_ids(user)
    if visible is not None:
        stmt = stmt.where(Site.id.in_(visible))
    return [SiteOut.model_validate(s) for s in db.scalars(stmt).all()]


@router.post("/sites", response_model=SiteOut, status_code=201)
def create_site(
    payload: SiteCreate,
    _: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> SiteOut:
    if db.scalars(select(Site).where(Site.code == payload.code)).first():
        raise HTTPException(status_code=409, detail="水库编码已存在")
    site = Site(**payload.model_dump())
    db.add(site)
    db.commit()
    db.refresh(site)
    return SiteOut.model_validate(site)


@router.get("/sites/{site_id}", response_model=SiteOut)
def get_site(site_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> SiteOut:
    site = db.get(Site, site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    ensure_site_access(user, site_id)
    return SiteOut.model_validate(site)


@router.patch("/sites/{site_id}", response_model=SiteOut)
def update_site(
    site_id: int,
    payload: dict,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> SiteOut:
    site = db.get(Site, site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    ensure_site_access(user, site_id)
    allowed = {c.name for c in Site.__table__.columns} - {"id", "code", "created_at"}
    for key, value in payload.items():
        if key in allowed:
            setattr(site, key, value)
    db.commit()
    db.refresh(site)
    return SiteOut.model_validate(site)


@router.get("/stations", response_model=list[StationOut])
def list_stations(
    site_id: int | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[StationOut]:
    stmt = select(Station).order_by(Station.id)
    if site_id is not None:
        ensure_site_access(user, site_id)
        stmt = stmt.where(Station.site_id == site_id)
    else:
        visible = _visible_site_ids(user)
        if visible is not None:
            stmt = stmt.where(Station.site_id.in_(visible))
    return [StationOut.model_validate(s) for s in db.scalars(stmt).all()]


@router.post("/stations", response_model=StationOut, status_code=201)
def create_station(
    payload: StationCreate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> StationOut:
    if db.get(Site, payload.site_id) is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    ensure_site_access(user, payload.site_id)
    exists = db.scalars(
        select(Station).where(Station.site_id == payload.site_id, Station.code == payload.code)
    ).first()
    if exists:
        raise HTTPException(status_code=409, detail="该水库下测站编码已存在")
    station = Station(**payload.model_dump())
    db.add(station)
    db.commit()
    db.refresh(station)
    return StationOut.model_validate(station)


@router.patch("/stations/{station_id}", response_model=StationOut)
def update_station(
    station_id: int,
    payload: dict,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> StationOut:
    station = db.get(Station, station_id)
    if station is None:
        raise HTTPException(status_code=404, detail="测站不存在")
    ensure_site_access(user, station.site_id)
    allowed = {
        "name",
        "telemetry_code",
        "type",
        "metric",
        "unit",
        "lon",
        "lat",
        "elevation",
        "manufacturer",
        "model",
        "range_min",
        "range_max",
        "accuracy",
        "expected_interval_minutes",
        "status",
        "address",
        "established_on",
        "datum",
        "management_unit",
        "observer",
        "ledger_note",
    }
    ledger_fields = {"address", "established_on", "datum", "management_unit", "observer", "ledger_note"}
    try:
        apply_patch(station, payload, allowed)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if ledger_fields.intersection(payload):
        station.ledger_updated_at = platform_now()
    db.commit()
    db.refresh(station)
    return StationOut.model_validate(station)


@router.get("/stations/{station_id}/metrics")
def station_metrics(
    station_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    station = db.get(Station, station_id)
    if station is None:
        raise HTTPException(status_code=404, detail="测站不存在")
    ensure_site_access(user, station.site_id)
    rows = db.execute(
        select(Measurement.metric, func.count(Measurement.id), func.max(Measurement.ts))
        .where(Measurement.station_id == station_id)
        .group_by(Measurement.metric)
    ).all()
    metrics = []
    seen = set()
    for metric, count, last_ts in rows:
        latest = db.scalars(
            select(Measurement)
            .where(Measurement.station_id == station_id, Measurement.metric == metric)
            .order_by(Measurement.ts.desc())
            .limit(1)
        ).first()
        metrics.append(
            {
                "metric": metric,
                "label": label_for(metric),
                "unit": unit_for(metric, station.unit),
                "count": count,
                "latest_value": latest.value if latest else None,
                "latest_ts": last_ts.isoformat() if last_ts else None,
            }
        )
        seen.add(metric)
    if station.metric not in seen:
        metrics.insert(
            0,
            {
                "metric": station.metric,
                "label": label_for(station.metric),
                "unit": unit_for(station.metric, station.unit),
                "count": 0,
                "latest_value": None,
                "latest_ts": None,
            },
        )
    metrics.sort(key=lambda item: (item["metric"] != station.metric, item["metric"]))
    return metrics


@router.get("/measurements", response_model=list[MeasurementOut])
def list_measurements(
    station_id: int,
    metric: str | None = None,
    start: datetime | None = None,
    end: datetime | None = None,
    limit: int = Query(default=500, ge=1, le=5000),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[MeasurementOut]:
    station = db.get(Station, station_id)
    if station is None:
        raise HTTPException(status_code=404, detail="测站不存在")
    ensure_site_access(user, station.site_id)
    stmt = select(Measurement).where(Measurement.station_id == station_id)
    if metric:
        stmt = stmt.where(Measurement.metric == metric)
    start_dt = to_platform_naive(start)
    end_dt = to_platform_naive(end)
    if start_dt:
        stmt = stmt.where(Measurement.ts >= start_dt)
    if end_dt:
        stmt = stmt.where(Measurement.ts <= end_dt)
    rows = db.scalars(stmt.order_by(Measurement.ts.desc()).limit(limit)).all()
    return [MeasurementOut.model_validate(r) for r in rows]


@router.get("/dashboard/multi-site")
def multi_site_overview(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """县/市级多库横向概览；管理员看全部，其他账号只看授权水库。"""
    visible = _visible_site_ids(user)
    if visible is None:
        sites = db.scalars(select(Site).order_by(Site.id)).all()
    elif visible:
        sites = db.scalars(select(Site).where(Site.id.in_(visible)).order_by(Site.id)).all()
    else:
        sites = []
    cutoff = platform_now() - timedelta(hours=24)
    rows = []
    for site in sites:
        stations = db.scalars(select(Station).where(Station.site_id == site.id)).all()
        online = sum(1 for station in stations if station.status == "online")
        open_alarms = db.scalar(
            select(func.count()).select_from(Alarm).where(
                Alarm.site_id == site.id, Alarm.status.in_(["open", "acked"])
            )
        ) or 0
        highest_level = db.scalar(
            select(func.min(Alarm.level)).where(
                Alarm.site_id == site.id, Alarm.status.in_(["open", "acked"])
            )
        )
        latest = db.scalars(
            select(Measurement)
            .join(Station, Station.id == Measurement.station_id)
            .where(
                Measurement.site_id == site.id,
                Station.metric == "water_level",
                Measurement.quality == "ok",
            )
            .order_by(Measurement.ts.desc())
            .limit(1)
        ).first()
        rainfall = db.scalar(
            select(func.sum(Measurement.value)).where(
                Measurement.site_id == site.id,
                Measurement.metric == "rainfall",
                Measurement.quality == "ok",
                Measurement.ts >= cutoff,
            )
        ) or 0.0
        open_hazards = db.scalar(
            select(func.count()).select_from(Hazard).where(
                Hazard.site_id == site.id, Hazard.status != "closed"
            )
        ) or 0
        open_tasks = db.scalar(
            select(func.count()).select_from(InspectionTask).where(
                InspectionTask.site_id == site.id,
                InspectionTask.status.in_(["pending", "in_progress", "overdue"]),
            )
        ) or 0
        rows.append(
            {
                "site_id": site.id,
                "site_name": site.name,
                "region": site.region,
                "flood_limit_level": site.flood_limit_level,
                "station_total": len(stations),
                "station_online": online,
                "online_rate": round(online / len(stations), 3) if stations else None,
                "latest_water_level": round(latest.value, 3) if latest else None,
                "latest_water_level_ts": latest.ts.isoformat() if latest else None,
                "rainfall_24h": round(float(rainfall), 1),
                "open_alarms": open_alarms,
                "highest_alarm_level": highest_level,
                "open_hazards": open_hazards,
                "inspection_open": open_tasks,
            }
        )
    return {"sites": rows, "generated_at": platform_now().isoformat()}

@router.get("/dashboard/overview", response_model=OverviewOut)
def overview(
    site_id: int | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> OverviewOut:
    visible = _visible_site_ids(user)
    site_stmt = select(func.count(Site.id))
    station_stmt = select(func.count(Station.id))
    if site_id is not None:
        ensure_site_access(user, site_id)
        site_stmt = site_stmt.where(Site.id == site_id)
        station_stmt = station_stmt.where(Station.site_id == site_id)
    elif visible is not None:
        site_stmt = site_stmt.where(Site.id.in_(visible))
        station_stmt = station_stmt.where(Station.site_id.in_(visible))

    site_count = db.scalar(site_stmt) or 0
    station_count = db.scalar(station_stmt) or 0
    online_count = db.scalar(
        station_stmt.where(Station.status == "online", Station.last_seen_at.is_not(None))
    ) or 0

    stats = alarm_stats(db, site_id, visible)
    today = platform_now().replace(hour=0, minute=0, second=0, microsecond=0)
    measurement_stmt = select(func.count(Measurement.id)).where(Measurement.ts >= today)
    if site_id is not None:
        measurement_stmt = measurement_stmt.where(Measurement.site_id == site_id)
    elif visible is not None:
        measurement_stmt = measurement_stmt.where(Measurement.site_id.in_(visible))
    measurements_today = db.scalar(measurement_stmt) or 0

    task_stmt = select(InspectionTask)
    if site_id is not None:
        task_stmt = task_stmt.where(InspectionTask.site_id == site_id)
    elif visible is not None:
        task_stmt = task_stmt.where(InspectionTask.site_id.in_(visible))
    tasks = db.scalars(task_stmt).all()
    now = platform_now()
    for task in tasks:
        if task.status in {"pending", "in_progress"} and task.due_at and task.due_at < now:
            task.status = "overdue"
    db.commit()
    open_tasks = sum(1 for t in tasks if t.status in {"pending", "in_progress", "overdue"})
    overdue_tasks = sum(1 for t in tasks if t.status == "overdue")

    hazard_stmt = select(func.count(Hazard.id)).where(Hazard.status != "closed")
    if site_id is not None:
        hazard_stmt = hazard_stmt.where(Hazard.site_id == site_id)
    elif visible is not None:
        hazard_stmt = hazard_stmt.where(Hazard.site_id.in_(visible))
    hazards_open = db.scalar(hazard_stmt) or 0

    latest_water = _latest_measurement(db, site_id, ["water_level", "water_level_up"], visible)
    latest_rain = _latest_measurement(db, site_id, ["rainfall", "rainfall_1h"], visible)
    rainfall_24h = _rainfall_24h(db, site_id, visible)

    return OverviewOut(
        site_count=site_count,
        station_count=station_count,
        online_station_count=online_count,
        online_rate=round(online_count / station_count, 3) if station_count else 0.0,
        open_alarms=stats["open_alarms"],
        alarms_by_level=stats["alarms_by_level"],
        measurements_today=measurements_today,
        inspection_open_tasks=open_tasks,
        inspection_overdue_tasks=overdue_tasks,
        hazards_open=hazards_open,
        latest_water_level=latest_water,
        latest_rainfall=latest_rain,
        rainfall_24h=rainfall_24h,
    )


def _rainfall_24h(db: Session, site_id: int | None, visible: list[int] | None) -> float:
    cutoff = platform_now() - timedelta(hours=24)
    stmt = select(func.sum(Measurement.value)).where(
        Measurement.metric == "rainfall",
        Measurement.quality == "ok",
        Measurement.ts >= cutoff,
    )
    if site_id is not None:
        stmt = stmt.where(Measurement.site_id == site_id)
    elif visible is not None:
        stmt = stmt.where(Measurement.site_id.in_(visible))
    return round(float(db.scalar(stmt) or 0.0), 1)


def _latest_measurement(
    db: Session, site_id: int | None, metrics: list[str], visible: list[int] | None
) -> dict | None:
    stmt = (
        select(Measurement, Station)
        .join(Station, Station.id == Measurement.station_id)
        .where(
            Measurement.metric.in_(metrics),
            Measurement.quality == "ok",
            Station.metric.in_(metrics),
        )
        .order_by(Measurement.ts.desc())
        .limit(1)
    )
    if site_id is not None:
        stmt = stmt.where(Measurement.site_id == site_id)
    elif visible is not None:
        stmt = stmt.where(Measurement.site_id.in_(visible))
    row = db.execute(stmt).first()
    if row is None:
        return None
    measurement, station = row
    return {
        "station_id": station.id,
        "station_name": station.name,
        "value": measurement.value,
        "unit": station.unit,
        "ts": measurement.ts.isoformat(),
        "quality": measurement.quality,
    }


@router.get("/measurements/raw")
def raw_measurements(
    site_id: int,
    station_id: int | None = None,
    start: datetime | None = None,
    end: datetime | None = None,
    limit: int = Query(default=200, ge=1, le=1000),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    """原始报文查询：只返回平台实际保存的 raw 字段，不补造报文。"""
    ensure_site_access(user, site_id)
    stmt = (
        select(Measurement, Station)
        .join(Station, Station.id == Measurement.station_id)
        .where(Measurement.site_id == site_id, Measurement.raw.is_not(None))
        .order_by(Measurement.ts.desc())
        .limit(limit)
    )
    if station_id is not None:
        stmt = stmt.where(Measurement.station_id == station_id)
    if start is not None:
        stmt = stmt.where(Measurement.ts >= start)
    if end is not None:
        stmt = stmt.where(Measurement.ts <= end)
    rows = db.execute(stmt).all()
    return [
        {
            "measurement_id": measurement.id,
            "station_id": station.id,
            "station_name": station.name,
            "station_code": station.code,
            "metric": measurement.metric,
            "ts": measurement.ts.isoformat(),
            "value": measurement.value,
            "unit": station.unit,
            "quality": measurement.quality,
            "source": measurement.source,
            "raw": measurement.raw,
        }
        for measurement, station in rows
    ]


@router.get("/dashboard/areal-rainfall")
def areal_rainfall(
    site_id: int,
    hours: int = Query(default=24, ge=1, le=24 * 30),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """面雨量估算：各雨量站累计值取算术平均，明确方法边界。"""
    ensure_site_access(user, site_id)
    cutoff = platform_now() - timedelta(hours=hours)
    rows = db.execute(
        select(Station.id, Station.name, func.sum(Measurement.value), func.count(Measurement.id))
        .join(Measurement, Measurement.station_id == Station.id)
        .where(
            Measurement.site_id == site_id,
            Station.metric == "rainfall",
            Measurement.quality == "ok",
            Measurement.ts >= cutoff,
        )
        .group_by(Station.id, Station.name)
        .order_by(Station.id)
    ).all()
    stations = [
        # 雨量累计不应为负；负值来自设备/报文异常时按 0 计，异常本身由质量巡检暴露。
        {"station_id": station_id, "station_name": name, "total_mm": round(max(0.0, float(total or 0)), 1), "samples": count}
        for station_id, name, total, count in rows
    ]
    if not stations:
        return {
            "available": False,
            "hours": hours,
            "stations": [],
            "mean_mm": None,
            "method": "算术平均",
            "reason": "当前水库没有雨量站或所选时段无有效雨量观测",
            "note": "面雨量为估算值，不是专业洪水预报结果。",
        }
    mean = round(sum(item["total_mm"] for item in stations) / len(stations), 1)
    return {
        "available": True,
        "hours": hours,
        "stations": stations,
        "mean_mm": mean,
        "method": "算术平均",
        "note": "按各雨量站累计雨量算术平均估算；站点稀疏时仅作趋势参考，不是专业洪水预报结果。",
    }


@router.get("/dashboard/timeseries", response_model=TimeseriesOut)
def timeseries(
    station_id: int,
    metric: str | None = None,
    start: datetime | None = None,
    end: datetime | None = None,
    limit: int = Query(default=1000, ge=1, le=10000),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> TimeseriesOut:
    station = db.get(Station, station_id)
    if station is None:
        raise HTTPException(status_code=404, detail="测站不存在")
    ensure_site_access(user, station.site_id)
    end = to_platform_naive(end) or platform_now()
    start = to_platform_naive(start) or (end - timedelta(days=7))
    selected_metric = metric or station.metric
    stmt = select(Measurement).where(
        Measurement.station_id == station_id,
        Measurement.metric == selected_metric,
        Measurement.ts >= start,
        Measurement.ts <= end,
    )
    # 先取最新 N 条，再按时间正序返回，避免固定上限把最新数据截掉
    rows = list(db.scalars(stmt.order_by(Measurement.ts.desc()).limit(limit)).all())
    rows.reverse()
    points = [
        TimeseriesPoint(ts=r.ts, value=r.value, source=r.source)
        for r in rows
        if r.quality == "ok"
    ]
    return TimeseriesOut(
        station_id=station.id,
        station_name=station.name,
        metric=selected_metric,
        unit=unit_for(selected_metric, station.unit),
        points=points,
    )


@router.get("/monitoring/completeness")
def monitoring_completeness(
    site_id: int,
    hours: int = Query(default=24, ge=1, le=24 * 30),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """按测站登记间隔计算到报率/完整率；只统计质量正常的观测。"""
    site = db.get(Site, site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    ensure_site_access(user, site_id)
    cutoff = platform_now() - timedelta(hours=hours)
    all_stations = list(db.scalars(select(Station).where(Station.site_id == site_id).order_by(Station.id)).all())
    # 视频水尺/视频监控走识别记录或视频通道，不按遥测样本计算到报率。
    stations = [station for station in all_stations if station.type != "video"]
    rows = []
    rates: list[float] = []
    for station in stations:
        interval = station.expected_interval_minutes or 60
        expected = max(1, round(hours * 60 / interval))
        actual = db.scalar(
            select(func.count(Measurement.id)).where(
                Measurement.site_id == site_id,
                Measurement.station_id == station.id,
                Measurement.metric == station.metric,
                Measurement.ts >= cutoff,
                Measurement.quality == "ok",
            )
        ) or 0
        latest = db.execute(
            select(Measurement.ts, Measurement.value)
            .where(
                Measurement.site_id == site_id,
                Measurement.station_id == station.id,
                Measurement.metric == station.metric,
                Measurement.quality == "ok",
            )
            .order_by(Measurement.ts.desc())
            .limit(1)
        ).first()
        rate = min(1.0, actual / expected)
        rates.append(rate)
        rows.append(
            {
                "station_id": station.id,
                "name": station.name,
                "metric": station.metric,
                "unit": station.unit,
                "interval_minutes": interval,
                "expected": expected,
                "actual": actual,
                "missing": max(0, expected - actual),
                "rate": round(rate, 3),
                "status": station.status,
                "latest_value": latest[1] if latest else None,
                "latest_ts": latest[0].isoformat() if latest else None,
                "last_seen_at": station.last_seen_at.isoformat() if station.last_seen_at else None,
            }
        )
    average = round(sum(rates) / len(rates), 3) if rates else None
    return {
        "site_id": site_id,
        "hours": hours,
        "average_rate": average,
        "stations": rows,
        "video_stations_excluded": len(all_stations) - len(stations),
        "note": "视频水尺/视频监控不计入遥测到报率；实际样本只统计质量正常的观测，超采样按 100% 计。",
    }
