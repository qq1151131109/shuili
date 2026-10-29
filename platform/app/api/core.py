from __future__ import annotations

from datetime import datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..config import platform_now, to_platform_naive
from ..db import get_db
from ..models import Alarm, DispatchOrder, EmergencyEvent, Hazard, InspectionTask, MANUAL_SOURCE, Measurement, Site, Station, User
from ..schemas import (
    MeasurementOut,
    OverviewOut,
    Rainfall24hOut,
    SiteCreate,
    SiteOut,
    StationCreate,
    StationOut,
    TimeseriesOut,
    TimeseriesPoint,
)
from ..security import ensure_site_access, get_current_user, require_roles, visible_site_ids
from ..services import areal, capacity, station_status
from ..services import forecast as forecast_service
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
        "gate_no",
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
    rows = []
    for site in sites:
        stations = db.scalars(select(Station).where(Station.site_id == site.id)).all()
        online, station_total, online_rate = station_status.online_counts(stations)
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
        rainfall = _rainfall_24h(db, site.id, visible)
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
        emergency_active = db.scalar(
            select(func.count()).select_from(EmergencyEvent).where(
                EmergencyEvent.site_id == site.id, EmergencyEvent.status == "active"
            )
        ) or 0
        dispatch_open = db.scalar(
            select(func.count()).select_from(DispatchOrder).where(
                DispatchOrder.site_id == site.id,
                DispatchOrder.status.in_(["issued", "acknowledged"]),
            )
        ) or 0
        rows.append(
            {
                "site_id": site.id,
                "site_name": site.name,
                "region": site.region,
                "flood_limit_level": site.flood_limit_level,
                "station_total": station_total,
                "station_online": online,
                "online_rate": online_rate,
                "latest_water_level": round(latest.value, 3) if latest else None,
                "latest_water_level_ts": latest.ts.isoformat() if latest else None,
                **rainfall.model_dump(),
                "open_alarms": open_alarms,
                "highest_alarm_level": highest_level,
                "open_hazards": open_hazards,
                "inspection_open": open_tasks,
                "emergency_active": emergency_active,
                "dispatch_open": dispatch_open,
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
    station_stmt = select(Station)
    if site_id is not None:
        ensure_site_access(user, site_id)
        site_stmt = site_stmt.where(Site.id == site_id)
        station_stmt = station_stmt.where(Station.site_id == site_id)
    elif visible is not None:
        site_stmt = site_stmt.where(Site.id.in_(visible))
        station_stmt = station_stmt.where(Station.site_id.in_(visible))

    site_count = db.scalar(site_stmt) or 0
    overview_stations = list(db.scalars(station_stmt).all())
    station_count = len(overview_stations)
    online_count, _, overview_online_rate = station_status.online_counts(overview_stations)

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

    emergency_stmt = select(func.count(EmergencyEvent.id)).where(EmergencyEvent.status == "active")
    if site_id is not None:
        emergency_stmt = emergency_stmt.where(EmergencyEvent.site_id == site_id)
    elif visible is not None:
        emergency_stmt = emergency_stmt.where(EmergencyEvent.site_id.in_(visible))
    emergency_active = db.scalar(emergency_stmt) or 0

    latest_water = _latest_measurement(db, site_id, ["water_level", "water_level_up"], visible)
    latest_rain = _latest_measurement(db, site_id, ["rainfall", "rainfall_1h"], visible)
    rainfall_24h = _rainfall_24h(db, site_id, visible)

    return OverviewOut(
        site_count=site_count,
        station_count=station_count,
        online_station_count=online_count,
        online_rate=overview_online_rate if overview_online_rate is not None else 0.0,
        open_alarms=stats["open_alarms"],
        alarms_by_level=stats["alarms_by_level"],
        measurements_today=measurements_today,
        inspection_open_tasks=open_tasks,
        inspection_overdue_tasks=overdue_tasks,
        hazards_open=hazards_open,
        emergency_active=emergency_active,
        latest_water_level=latest_water,
        latest_rainfall=latest_rain,
        **rainfall_24h.model_dump(),
    )


def _rainfall_24h(db: Session, site_id: int | None, visible: list[int] | None) -> Rainfall24hOut:
    """单库有效站累计雨量的算术平均；无选库时仅允许唯一可见库。

    多库没有统一集雨区/面积权重，既不相加，也不混合各库测站求平均。
    仅复用面雨量服务的观测筛选与舍入口径，不影响简报的泰森估算等定义。
    """
    if site_id is not None and visible is not None and site_id not in visible:
        raise HTTPException(status_code=403, detail="无权访问该水库")
    if site_id is None:
        stmt = select(Site.id).order_by(Site.id).limit(2)
        if visible is not None:
            stmt = stmt.where(Site.id.in_(visible))
        sites = db.scalars(stmt).all()
        if len(sites) != 1:
            reason = "请选择单个水库查看24小时面雨量，不跨库汇总" if sites else "当前没有可见水库，无法估算面雨量"
            return Rainfall24hOut(rainfall_24h_reason=reason)
        site_id = sites[0]

    rainfall = areal.estimate(db, site_id, 24, method="arithmetic", windows=(24,), with_grid=False)
    return Rainfall24hOut(
        rainfall_24h=rainfall["mean_mm"],
        rainfall_24h_method=rainfall["method_key"],
        rainfall_24h_active_stations=rainfall.get("active_stations", 0),
        rainfall_24h_site_id=site_id,
        rainfall_24h_reason=rainfall.get("reason"),
    )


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
    method: str = Query(default="arithmetic", pattern="^(arithmetic|thiessen)$"),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """面雨量估算：算术平均或格网近似泰森多边形，并返回降雨空间分布网格。"""
    ensure_site_access(user, site_id)
    return areal.estimate(db, site_id, hours, method=method, windows=(1, 3, 24), with_grid=True)


@router.get("/dashboard/storage")
def storage_status(
    site_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """当前蓄量、蓄满率与剩余调蓄；缺库容曲线或缺水位时只报原因，不用概化值冒充曲线成果。"""
    site = db.get(Site, site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    ensure_site_access(user, site_id)
    latest = _latest_measurement(db, site_id, ["water_level", "water_level_up"], None)
    current_level = float(latest["value"]) if latest else None
    curve = capacity.curve_for_site(db, site.id)
    payload: dict = {
        "available": False,
        "site_id": site.id,
        "current_level": current_level,
        "current_level_ts": latest["ts"] if latest else None,
        "current_level_station": latest["station_name"] if latest else None,
        "flood_limit_level": site.flood_limit_level,
        "total_capacity_wan_m3": site.total_capacity,
        "curve_available": curve is not None,
        "curve_calibrated": bool(curve.calibrated) if curve is not None else None,
        "current_storage_wan_m3": None,
        "flood_storage_wan_m3": None,
        "remaining_storage_wan_m3": None,
        "normal_storage_wan_m3": None,
        "fill_ratio_pct": None,
        "fill_ratio_reference": None,
        "over_flood_limit_m": None,
        "level_24h_ago": None,
        "level_24h_ago_ts": None,
        "level_change_24h_m": None,
        "storage_change_24h_wan_m3": None,
        "outflow_m3s": None,
        "outflow_source": None,
        "outflow_source_label": None,
        "outflow_ts": None,
        "reason": None,
        "warning": None,
        "note": "蓄量按已录入库容曲线插值；24 小时变化对比同一测站 24 小时前最近一条有效观测；未率定曲线只用于估算，不作为调度依据。",
    }
    # 24 小时变化只与同一测站的历史观测相减，避免跨站拼接出虚假变幅。
    level_24h_ago = None
    if latest is not None:
        cutoff = platform_now() - timedelta(hours=24)
        row = db.execute(
            select(Measurement.ts, Measurement.value)
            .where(
                Measurement.station_id == latest["station_id"],
                Measurement.metric.in_(["water_level", "water_level_up"]),
                Measurement.quality == "ok",
                Measurement.ts <= cutoff,
            )
            .order_by(Measurement.ts.desc())
            .limit(1)
        ).first()
        if row is not None:
            level_24h_ago = float(row[1])
            payload["level_24h_ago"] = level_24h_ago
            payload["level_24h_ago_ts"] = row[0].isoformat()
            if current_level is not None:
                payload["level_change_24h_m"] = round(current_level - level_24h_ago, 2)
    # 出库优先用实测流量站，实测缺失或过旧才回退水位—流量曲线，并标明来源。
    measured_outflow = forecast_service.latest_outflow(db, site.id)
    if measured_outflow is not None:
        payload["outflow_m3s"] = round(float(measured_outflow[1]), 2)
        payload["outflow_source"] = "measured"
        payload["outflow_source_label"] = f"实测（{measured_outflow[2]}）"
        payload["outflow_ts"] = measured_outflow[0].isoformat()
    elif current_level is not None:
        curve_discharge = forecast_service.discharge_curve(db, site.id)
        if curve_discharge is not None:
            curve_flow = float(forecast_service.curve_outflow(curve_discharge, current_level))
            if curve_flow > 0:
                payload["outflow_m3s"] = round(curve_flow, 2)
                payload["outflow_source"] = "curve"
                payload["outflow_source_label"] = "水位—流量曲线推算"
    if curve is None:
        payload["reason"] = "未录入库容曲线，蓄量与蓄满率不可用"
        return payload
    if current_level is None:
        payload["reason"] = "暂无有效水位观测，无法按库容曲线换算蓄量"
        return payload
    storage = capacity.storage_at(curve, current_level)
    if storage is None:
        payload["reason"] = "库容曲线有效点不足，无法换算蓄量"
        return payload
    payload["available"] = True
    payload["current_storage_wan_m3"] = round(storage, 1)
    if level_24h_ago is not None:
        storage_24h_ago = capacity.storage_at(curve, level_24h_ago)
        if storage_24h_ago is not None:
            payload["storage_change_24h_wan_m3"] = round(storage - storage_24h_ago, 1)
    normal_storage = (
        capacity.storage_at(curve, site.normal_level) if site.normal_level is not None else None
    )
    payload["normal_storage_wan_m3"] = round(normal_storage, 1) if normal_storage is not None else None
    if normal_storage is not None and normal_storage > 0:
        reference, reference_label = normal_storage, "正常蓄水位对应库容"
    elif site.total_capacity and site.total_capacity > 0:
        reference, reference_label = site.total_capacity, "总库容"
    else:
        reference, reference_label = None, None
    if reference:
        payload["fill_ratio_pct"] = round(max(0.0, storage / reference * 100), 1)
        payload["fill_ratio_reference"] = reference_label
    if site.flood_limit_level is not None:
        payload["over_flood_limit_m"] = round(current_level - site.flood_limit_level, 2)
        flood_storage = capacity.storage_at(curve, site.flood_limit_level)
        if flood_storage is not None:
            payload["flood_storage_wan_m3"] = round(flood_storage, 1)
            payload["remaining_storage_wan_m3"] = round(max(0.0, flood_storage - storage), 1)
    payload["warning"] = capacity.extrapolation_warning(curve, current_level)
    return payload


@router.get("/monitoring/export")
def monitoring_export(
    site_id: int,
    hours: int = Query(default=24, ge=1, le=24 * 31),
    limit: int = Query(default=20000, ge=1, le=100000),
    station_id: int | None = Query(default=None),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    """时段观测导出（CSV）。

    带 station_id 时只导出该测站（对应页面的「单站分析」），否则导出整站。
    导出保留全部质量标记（含可疑、已剔除）：整编需要原始记录，隐藏或改写异常值都会让台账失真。
    超过上限时按时间正序截断，并通过响应头 X-Export-Truncated 明确告知，不静默丢数据。
    """
    site = db.get(Site, site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    ensure_site_access(user, site_id)
    if station_id is not None:
        station = db.get(Station, station_id)
        if station is None or station.site_id != site_id:
            raise HTTPException(status_code=422, detail="测站不存在或不属于该水库")
    end = platform_now()
    start = end - timedelta(hours=hours)
    stmt = select(Measurement, Station).join(Station, Station.id == Measurement.station_id).where(
        Measurement.site_id == site_id, Measurement.ts >= start, Measurement.ts <= end
    )
    if station_id is not None:
        stmt = stmt.where(Measurement.station_id == station_id)
    rows = db.execute(stmt.order_by(Measurement.ts, Station.id).limit(limit + 1)).all()
    truncated = len(rows) > limit
    rows = rows[:limit]
    lines = ["时间,测站编码,测站名称,指标,单位,数值,质量,来源"]
    for measurement, station in rows:
        lines.append(
            ",".join(
                [
                    measurement.ts.strftime("%Y-%m-%d %H:%M:%S"),
                    _csv_cell(station.code),
                    _csv_cell(station.name),
                    _csv_cell(label_for(measurement.metric)),
                    _csv_cell(unit_for(measurement.metric, station.unit)),
                    f"{measurement.value:g}",
                    _csv_cell(measurement.quality),
                    _csv_cell(measurement.source),
                ]
            )
        )
    return Response(
        content="\ufeff" + "\n".join(lines) + "\n",
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="monitoring-{site.code}-{hours}h.csv"',
            "X-Export-Rows": str(len(rows)),
            "X-Export-Truncated": "1" if truncated else "0",
        },
    )


def _csv_cell(value: str | None) -> str:
    text = "" if value is None else str(value)
    return f'"{text.replace(chr(34), chr(34) * 2)}"'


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
    # 元数据统计整个选定窗口的有效数据，不能用图表取样结果代替累计值。
    aggregate_columns = [func.count(Measurement.id)]
    if selected_metric == "rainfall":
        aggregate_columns.append(func.sum(Measurement.value))
    aggregate = db.execute(
        stmt.with_only_columns(*aggregate_columns).where(Measurement.quality == "ok")
    ).one()
    sample_count = aggregate[0]
    window_total = aggregate[1] if selected_metric == "rainfall" else None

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
        sample_count=sample_count,
        truncated=sample_count > len(points),
        window_total=window_total,
        window_start=start,
        window_end=end,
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
                # 人工观测是补测，不是设备到报，不能抬高到报率
                Measurement.source != MANUAL_SOURCE,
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
        "note": "视频水尺/视频监控不计入遥测到报率；实际样本只统计质量正常的自动观测，人工观测单独记录、不抬高到报率，超采样按 100% 计。",
    }
