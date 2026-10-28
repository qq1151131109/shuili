"""预报与预演：简化水量平衡外推，明确标注非调度依据。"""

from __future__ import annotations

from datetime import datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from ..config import platform_now, to_platform_naive
from ..db import get_db
from ..models import Alarm, Measurement, RainfallForecast, Site, Station, User
from ..schemas import RainfallForecastIn
from ..security import ensure_site_access, get_current_user, require_roles
from ..services import forecast, rainfall_forecast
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


@router.get("/rainfall")
def rainfall(
    site_id: int,
    hours: int = Query(default=48, ge=1, le=72),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """最新预报面雨量；没有接入或已过期时明确返回不可用，不补造数值。"""
    site = _site(db, user, site_id)
    return rainfall_forecast.latest_forecast(db, site.id, hours=hours)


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
