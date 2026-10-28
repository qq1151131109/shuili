"""预报与预演：简化水量平衡外推，明确标注非调度依据。"""

from __future__ import annotations

from datetime import datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from ..config import platform_now, to_platform_naive
from ..db import get_db
from ..models import Alarm, CapacityCurve, DischargeCurve, ForecastRun, Measurement, RainfallForecast, Site, Station, User
from ..schemas import CapacityCurveIn, DischargeCurveIn, RainfallForecastIn
from ..security import ensure_site_access, get_current_user, require_roles
from ..services import balance, capacity, forecast, forecast_runs, rainfall_forecast, weather
from ..services.notifications import notify_channels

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
    """估算“还能承受多少毫米降雨”。

    优先使用库容曲线；没有曲线时回退到“水面面积 × 汛限水位差”。
    这是概化估算，不是专业洪水预报，不得作为调度依据。
    """
    site = _site(db, user, site_id)
    latest = forecast.latest_water(db, site.id)
    missing = []
    if latest is None:
        missing.append("当前水位")
    if site.flood_limit_level is None:
        missing.append("汛限水位")
    if missing:
        return {
            "available": False,
            "reason": f"缺少{'、'.join(missing)}，暂不能估算",
            "runoff_coeff": runoff_coeff,
            "note": "估算值，非专业洪水预报，不得作为调度依据。",
        }

    current = float(latest[1])
    flood = float(site.flood_limit_level)
    curve = capacity.curve_for_site(db, site.id)
    if curve is not None:
        result = capacity.rain_capacity(site, curve, current, flood, runoff_coeff)
        if result.get("available"):
            return {
                **result,
                "status": "over_limit" if current >= flood else "under_limit",
                "current_level": round(current, 2),
                "flood_limit_level": round(flood, 2),
                "delta_level_m": round(max(0.0, flood - current), 2),
                "runoff_coeff": runoff_coeff,
                "method": "库容曲线",
                "curve_source": curve.source,
                "curve_calibrated": curve.calibrated,
                "assumptions": [
                    "剩余库容 = 汛限水位对应库容 − 当前水位对应库容。",
                    "未考虑库容曲线未率定误差、前期影响雨量、泄流、蒸发与降雨时空分布。",
                ],
                "note": "估算值，非专业洪水预报，不得作为调度依据。",
            }

    missing = []
    if not site.surface_area_km2:
        missing.append("水面面积")
    if not site.catchment_area_km2:
        missing.append("集雨面积")
    if missing:
        return {
            "available": False,
            "reason": f"缺少{'、'.join(missing)}，且未录入库容曲线，暂不能估算",
            "runoff_coeff": runoff_coeff,
            "note": "估算值，非专业洪水预报，不得作为调度依据。",
        }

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
            "method": "库面面积估算",
            "assumptions": [
                "当前水位已达到或超过汛限，剩余调蓄按 0 计。",
                "未录入库容曲线，按水面面积估算。",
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
        "method": "库面面积估算",
        "assumptions": [
            "未录入库容曲线，按当前水面面积 × 汛限水位差估算剩余库容。",
            f"按集雨面积 {site.catchment_area_km2} km²、径流系数 {runoff_coeff} 换算降雨量。",
            "未考虑前期影响雨量、泄流、蒸发与降雨时空分布。",
        ],
        "note": "估算值，非专业洪水预报，不得作为调度依据。",
    }


@router.get("/rainfall")
def rainfall(
    site_id: int,
    hours: int = Query(default=48, ge=1, le=72),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """最新预报面雨量；没有接入或已过期时明确返回不可用，不补造数值。"""
    site = _site(db, user, site_id)
    data = rainfall_forecast.latest_forecast(db, site.id, hours=hours)
    data["provider"] = weather.provider_info()
    return data


@router.post("/rainfall/fetch")
def fetch_rainfall(
    site_id: int,
    force: bool = False,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> dict:
    """从配置的免费气象源拉取点位预报并落库；失败明确报错，不回退演示数据。"""
    site = _site(db, user, site_id)
    if not weather.provider_info()["configured"]:
        raise HTTPException(status_code=409, detail="未配置气象预报源")
    try:
        return weather.fetch_and_store(db, site, force=force)
    except weather.WeatherError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/rainfall", status_code=201)
def import_rainfall(
    payload: RainfallForecastIn,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> dict:
    """导入外部预报面雨量（上级平台、气象服务或人工整理）。

    同一站点、来源、发布时间重复导入时整体替换，保证幂等；平台不改写数值。
    """
    site = _site(db, user, payload.site_id)
    now = platform_now()
    issued = to_platform_naive(payload.issued_at) or now.replace(minute=0, second=0, microsecond=0)
    if issued < now - timedelta(days=2) or issued > now + timedelta(hours=24):
        raise HTTPException(status_code=422, detail="预报发布时间应在过去 2 天到未来 24 小时之间")
    if payload.station_id is not None:
        station = db.get(Station, payload.station_id)
        if station is None or station.site_id != site.id:
            raise HTTPException(status_code=422, detail="测站不存在或不属于该水库")
    seen: set = set()
    points = []
    for point in payload.points:
        valid = to_platform_naive(point.valid_at)
        if valid is None:
            raise HTTPException(status_code=422, detail="预报时段不能为空")
        if valid < issued - timedelta(hours=1) or valid > issued + timedelta(days=10):
            raise HTTPException(status_code=422, detail="预报时段必须在发布时间前后 10 天内")
        if valid in seen:
            raise HTTPException(status_code=422, detail=f"预报时段重复：{valid.isoformat()}")
        seen.add(valid)
        points.append((valid, point))
    points.sort(key=lambda item: item[0])
    source = payload.source.strip()
    db.execute(
        delete(RainfallForecast).where(
            RainfallForecast.site_id == site.id,
            RainfallForecast.source == source,
            RainfallForecast.issued_at == issued,
            RainfallForecast.station_id == payload.station_id,
        )
    )
    db.add_all(
        RainfallForecast(
            site_id=site.id,
            station_id=payload.station_id,
            issued_at=issued,
            valid_at=valid,
            interval_minutes=point.interval_minutes,
            mm=point.mm,
            source=source,
            method=payload.method,
            is_demo=source == "demo",
            note=payload.note or "外部导入预报，平台未改写原始数值",
            created_by=user.username,
        )
        for valid, point in points
    )
    db.commit()
    return {
        "imported": len(points),
        "site_id": site.id,
        "source": source,
        "issued_at": issued.isoformat(),
        "is_demo": source == "demo",
    }


@router.get("/reservoir")
def reservoir_forecast(
    site_id: int,
    hours: int = Query(default=24, ge=1, le=72),
    rain_mm: float | None = Query(default=None, ge=0, le=1000),
    runoff_coeff: float = Query(default=0.55, ge=0, le=1),
    outflow_m3s: float | None = Query(default=None, ge=0, le=10000),
    use_forecast_rain: bool = False,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    site = _site(db, user, site_id)
    profile = None
    meta = None
    if use_forecast_rain:
        if rain_mm is not None:
            raise HTTPException(status_code=422, detail="使用预报面雨量时不能再填写情景雨量")
        profile, meta = rainfall_forecast.build_hourly_profile(db, site.id, hours)
        if profile is None:
            return {
                "configured": False,
                "warning": meta.get("reason") or "暂无有效预报面雨量",
                "rainfall": meta,
            }
    return forecast.build_forecast(
        db,
        site,
        hours=hours,
        rain_mm=rain_mm,
        runoff_coeff=runoff_coeff,
        outflow_m3s=outflow_m3s,
        rain_profile=profile,
        rain_meta=meta,
    )


@router.post("/warning")
def create_forecast_warning(
    site_id: int,
    hours: int = Query(default=24, ge=1, le=72),
    runoff_coeff: float = Query(default=0.55, ge=0, le=1),
    outflow_m3s: float | None = Query(default=None, ge=0, le=10000),
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> dict:
    """按最新预报雨量生成/更新“预报预警”，未触及阈值时关闭原预报预警。"""
    site = _site(db, user, site_id)
    profile, meta = rainfall_forecast.build_hourly_profile(db, site.id, hours)
    if profile is None:
        raise HTTPException(status_code=409, detail=meta.get("reason") or "暂无有效预报面雨量，不能生成预报预警")
    result = forecast.build_forecast(
        db,
        site,
        hours=hours,
        runoff_coeff=runoff_coeff,
        outflow_m3s=outflow_m3s,
        rain_profile=profile,
        rain_meta=meta,
    )
    if not result.get("configured"):
        raise HTTPException(status_code=409, detail=result.get("warning") or "预报计算缺少水位观测")
    station = forecast.water_station(db, site.id)
    if station is None:
        raise HTTPException(status_code=409, detail="缺少库水位站，不能生成预报预警")

    series = result["series"]
    thresholds = result["thresholds"]
    peak = max(series, key=lambda item: item["level"])
    level: int | None = None
    threshold_name = ""
    limit: float | None = None
    if thresholds.get("crest_elevation") is not None and peak["level"] >= thresholds["crest_elevation"]:
        level, threshold_name, limit = 1, "坝顶高程", thresholds["crest_elevation"]
    elif thresholds.get("flood_limit_level") is not None and peak["level"] >= thresholds["flood_limit_level"]:
        level, threshold_name, limit = 2, "汛限水位", thresholds["flood_limit_level"]

    basis = {
        "source": meta.get("source"),
        "source_label": meta.get("source_label"),
        "is_demo": meta.get("is_demo"),
        "issued_at": meta.get("issued_at"),
        "total_mm": meta.get("profile_total_mm"),
        "hours": hours,
    }
    existing = db.scalars(
        select(Alarm)
        .where(
            Alarm.site_id == site.id,
            Alarm.station_id == station.id,
            Alarm.metric == "water_level",
            Alarm.trigger_kind == "forecast-rainfall",
            Alarm.status == "open",
        )
        .order_by(Alarm.id.desc())
    ).first()

    if level is None:
        if existing is not None:
            existing.status = "closed"
            existing.closed_at = platform_now()
            existing.close_note = "最新预报未再触及汛限或坝顶，系统自动关闭"
            db.commit()
            return {
                "created": False,
                "closed": True,
                "alarm_id": existing.id,
                "reason": "最新预报未触及汛限或坝顶，已关闭原预报预警",
                "rainfall": basis,
            }
        return {
            "created": False,
            "closed": False,
            "reason": "预报期内未触及汛限或坝顶，未生成预警",
            "peak_level": peak["level"],
            "rainfall": basis,
        }

    crossing_key = "time_to_crest_h" if level == 1 else "time_to_flood_limit_h"
    crossing_hour = result["summary"].get(crossing_key) or peak["hour"]
    delta = round(peak["level"] - float(limit), 2)
    message = (
        f"预报：{meta.get('source_short') or '预报面雨量'}预计 {crossing_hour} 小时后超{threshold_name}"
        f"（峰值 {peak['level']:.2f}m，{delta:+.2f}m；{hours}h 面雨量 {meta.get('profile_total_mm') or 0:.1f}mm）。"
        "非专业洪水预报，仅供参考。"
    )
    if len(message) > 255:
        message = message[:252] + "..."
    payload = {
        "level": level,
        "value": result["current"]["level"],
        "message": message,
        "projected_value": peak["level"],
        "projected_at": peak["ts"],
        "baseline_value": result["current"]["level"],
        "trend_slope": result["current"]["trend_m_per_h"],
        "rainfall": basis,
    }
    if existing is not None:
        existing.level = level
        existing.value = result["current"]["level"]
        existing.message = message
        existing.projected_value = peak["level"]
        existing.projected_at = datetime.fromisoformat(peak["ts"])
        existing.baseline_value = result["current"]["level"]
        existing.trend_slope = result["current"]["trend_m_per_h"]
        db.commit()
        return {"created": False, "updated": True, "alarm_id": existing.id, **payload}

    alarm = Alarm(
        rule_id=None,
        site_id=site.id,
        station_id=station.id,
        metric="water_level",
        level=level,
        value=result["current"]["level"],
        message=message,
        status="open",
        triggered_at=platform_now(),
        trigger_kind="forecast-rainfall",
        baseline_value=result["current"]["level"],
        trend_slope=result["current"]["trend_m_per_h"],
        projected_value=peak["level"],
        projected_at=datetime.fromisoformat(peak["ts"]),
    )
    db.add(alarm)
    db.flush()
    try:
        notify_channels(db, alarm, station, site)
    except Exception:
        # 叫应失败不能阻断预报预警留痕；通道问题由通知日志排查
        pass
    db.commit()
    db.refresh(alarm)
    return {"created": True, "alarm_id": alarm.id, **payload}


@router.get("/rehearsal")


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


def _capacity_payload(curve: CapacityCurve | None) -> dict | None:
    if curve is None:
        return None
    return {
        "id": curve.id,
        "name": curve.name,
        "points": [
            {"level": level, "storage_wan_m3": storage}
            for level, storage in capacity.normalized_points(curve.points)
        ],
        "calibrated": curve.calibrated,
        "source": curve.source,
        "note": curve.note,
        "updated_by": curve.updated_by,
        "updated_at": curve.updated_at.isoformat() if curve.updated_at else None,
    }


@router.get("/capacity-curve")
def get_capacity_curve(
    site_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    site = _site(db, user, site_id)
    curve = capacity.curve_for_site(db, site.id)
    latest = forecast.latest_water(db, site.id)
    current_level = float(latest[1]) if latest else None
    rain = None
    if curve is not None and current_level is not None and site.flood_limit_level is not None:
        rain = capacity.rain_capacity(site, curve, current_level, site.flood_limit_level, 0.55)
    return {
        "available": curve is not None,
        "current_level": current_level,
        "curve": _capacity_payload(curve),
        "rain_capacity": rain,
    }


@router.put("/capacity-curve")
def put_capacity_curve(
    payload: CapacityCurveIn,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> dict:
    site = _site(db, user, payload.site_id)
    levels = [float(point.level) for point in payload.points]
    if len(set(levels)) != len(levels):
        raise HTTPException(status_code=422, detail="库容曲线不能有重复水位")
    points = capacity.normalized_points([point.model_dump() for point in payload.points])
    if len(points) < 2:
        raise HTTPException(status_code=422, detail="库容曲线至少需要 2 个有效点")
    if any(second[0] <= first[0] for first, second in zip(points, points[1:])):
        raise HTTPException(status_code=422, detail="库容曲线水位必须严格递增")
    if any(second[1] < first[1] for first, second in zip(points, points[1:])):
        raise HTTPException(status_code=422, detail="库容曲线库容不能随水位下降")
    curve = capacity.curve_for_site(db, site.id)
    if curve is None:
        curve = CapacityCurve(site_id=site.id)
        db.add(curve)
    curve.name = payload.name
    curve.points = [{"level": level, "storage_wan_m3": storage} for level, storage in points]
    curve.calibrated = payload.calibrated
    curve.source = payload.source or "manual"
    curve.note = payload.note
    curve.updated_by = user.username
    curve.updated_at = platform_now()
    db.commit()
    db.refresh(curve)
    return {"saved": True, "curve": _capacity_payload(curve)}


@router.get("/inflow")
def get_inflow(
    site_id: int,
    hours: int = Query(default=24, ge=1, le=72),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    site = _site(db, user, site_id)
    return balance.reverse_inflow(db, site, hours)


@router.post("/reverse")
def reverse_operation(
    site_id: int,
    target_level: float = Query(ge=0, le=1000),
    hours: int = Query(default=12, ge=1, le=72),
    rain_mm: float = Query(default=0.0, ge=0, le=1000),
    runoff_coeff: float = Query(default=0.55, ge=0, le=1),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    site = _site(db, user, site_id)
    return balance.reverse_target(
        db,
        site,
        target_level=target_level,
        hours=hours,
        rain_mm=rain_mm,
        runoff_coeff=runoff_coeff,
    )


@router.post("/run", status_code=201)
def run_forecast(
    site_id: int,
    hours: int = Query(default=24, ge=1, le=72),
    runoff_coeff: float = Query(default=0.55, ge=0, le=1),
    outflow_m3s: float | None = Query(default=None, ge=0, le=10000),
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> dict:
    site = _site(db, user, site_id)
    profile, meta = rainfall_forecast.build_hourly_profile(db, site.id, hours)
    if profile is None:
        raise HTTPException(status_code=409, detail=meta.get("reason") or "暂无有效预报面雨量，不能记录预报")
    result = forecast.build_forecast(
        db,
        site,
        hours=hours,
        runoff_coeff=runoff_coeff,
        outflow_m3s=outflow_m3s,
        rain_profile=profile,
        rain_meta=meta,
    )
    if not result.get("configured"):
        raise HTTPException(status_code=409, detail=result.get("warning") or "预报计算缺少水位观测")
    run = forecast_runs.record_run(db, site, result, user)
    db.commit()
    db.refresh(run)
    return {
        "run_id": run.id,
        "issued_at": run.issued_at.isoformat(),
        "hours": run.hours,
        "rain_source": run.rain_source,
        "rain_is_demo": run.rain_is_demo,
        "total_rain_mm": run.total_rain_mm,
        "summary": result["summary"],
        "assumptions": result["assumptions"],
        "warnings": result["warnings"],
    }


@router.get("/runs")
def list_runs(
    site_id: int,
    limit: int = Query(default=10, ge=1, le=50),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    site = _site(db, user, site_id)
    runs = list(
        db.scalars(
            select(ForecastRun)
            .where(ForecastRun.site_id == site.id)
            .order_by(ForecastRun.issued_at.desc(), ForecastRun.id.desc())
            .limit(limit)
        ).all()
    )
    return {
        "runs": [
            {
                "id": run.id,
                "issued_at": run.issued_at.isoformat(),
                "hours": run.hours,
                "rain_source": run.rain_source,
                "rain_is_demo": run.rain_is_demo,
                "total_rain_mm": run.total_rain_mm,
                "current_level": run.current_level,
                "predicted_count": len(run.predicted or []),
                "created_by": run.created_by,
            }
            for run in runs
        ]
    }


@router.get("/accuracy")
def forecast_accuracy(
    site_id: int,
    limit: int = Query(default=10, ge=1, le=50),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    site = _site(db, user, site_id)
    return forecast_runs.accuracy(db, site.id, limit)


def _discharge_payload(curve: DischargeCurve | None) -> dict | None:
    if curve is None:
        return None
    return {
        "id": curve.id,
        "station_id": curve.station_id,
        "name": curve.name,
        "h0": curve.h0,
        "a": curve.a,
        "b": curve.b,
        "min_level": curve.min_level,
        "max_level": curve.max_level,
        "calibrated": curve.calibrated,
        "note": curve.note,
    }


@router.get("/discharge-curve")
def get_discharge_curve(
    site_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    site = _site(db, user, site_id)
    station = forecast.water_station(db, site.id)
    curve = forecast.discharge_curve(db, site.id, station.id if station else None)
    return {
        "available": curve is not None,
        "station": station.name if station else None,
        "curve": _discharge_payload(curve),
    }


@router.put("/discharge-curve")
def put_discharge_curve(
    payload: DischargeCurveIn,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> dict:
    site = _site(db, user, payload.site_id)
    station = db.get(Station, payload.station_id) if payload.station_id is not None else forecast.water_station(db, site.id)
    if station is None or station.site_id != site.id:
        raise HTTPException(status_code=422, detail="测站不存在或不属于该水库")
    if payload.max_level is not None and payload.min_level is not None and payload.max_level <= payload.min_level:
        raise HTTPException(status_code=422, detail="曲线适用上限必须大于下限")
    curve = db.scalars(
        select(DischargeCurve)
        .where(DischargeCurve.site_id == site.id, DischargeCurve.station_id == station.id)
        .order_by(DischargeCurve.id)
    ).first()
    if curve is None:
        curve = DischargeCurve(site_id=site.id, station_id=station.id)
        db.add(curve)
    curve.name = payload.name
    curve.h0 = payload.h0
    curve.a = payload.a
    curve.b = payload.b
    curve.min_level = payload.min_level
    curve.max_level = payload.max_level
    curve.calibrated = payload.calibrated
    curve.note = payload.note
    db.commit()
    db.refresh(curve)
    return {"saved": True, "curve": _discharge_payload(curve)}
