"""预报与预演：简化水量平衡外推，明确标注非调度依据。"""

from __future__ import annotations

from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from ..config import platform_now, to_platform_naive
from ..db import get_db
from ..models import (
    CapacityCurve,
    DischargeCurve,
    ForecastParameter,
    ForecastRun,
    Measurement,
    RainfallForecast,
    Site,
    Station,
    User,
)
from ..schemas import (
    CapacityCalibrationIn,
    CapacityCurveIn,
    DischargeCalibrationIn,
    DischargeCurveIn,
    ForecastAdjustIn,
    ForecastParameterIn,
    ForecastScenarioIn,
    RainfallForecastIn,
)
from ..security import ensure_site_access, get_current_user, require_roles
from ..services import (
    analog,
    balance,
    capacity,
    forecast,
    forecast_alerts,
    forecast_runs,
    rainfall_forecast,
    rating,
    runoff,
    weather,
)

router = APIRouter(prefix="/api/forecast", tags=["forecast"])


def _site(db: Session, user: User, site_id: int) -> Site:
    site = db.get(Site, site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    ensure_site_access(user, site_id)
    return site


RUN_STATUS_NOTE = (
    "人工修正只调整展示与研判使用的水位过程，原始模型输出保留在 predicted 中，"
    "修正幅度超过 3 m 会被拒绝；修正结果不是专业洪水预报，不得作为调度依据。"
)


def _run_payload(run: ForecastRun) -> dict:
    return {
        "id": run.id,
        "issued_at": run.issued_at.isoformat(),
        "hours": run.hours,
        "rain_source": run.rain_source,
        "rain_is_demo": run.rain_is_demo,
        "total_rain_mm": run.total_rain_mm,
        "current_level": run.current_level,
        "predicted": run.predicted or [],
        "predicted_count": len(run.predicted or []),
        "adjustments": run.adjustments or [],
        "adjust_note": run.adjust_note,
        "adjusted_by": run.adjusted_by,
        "adjusted_at": run.adjusted_at.isoformat() if run.adjusted_at else None,
        "created_by": run.created_by,
        "model": run.model,
    }


def _run_or_404(db: Session, user: User, run_id: int) -> ForecastRun:
    run = db.get(ForecastRun, run_id)
    if run is None:
        raise HTTPException(status_code=404, detail="预报记录不存在")
    ensure_site_access(user, run.site_id)
    return run


def _parameter_payload(db: Session, site_id: int) -> dict:
    data = runoff.parameters_for(db, site_id)
    row = db.scalars(
        select(ForecastParameter).where(ForecastParameter.site_id == site_id)
    ).first()
    data["site_id"] = site_id
    data["updated_at"] = row.updated_at.isoformat() if row and row.updated_at else None
    return data


@router.get("/parameters")
def get_parameters(
    site_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """产汇流参数：模型、CN/径流系数、前期影响雨量与率定状态。"""
    site = _site(db, user, site_id)
    return _parameter_payload(db, site.id)


@router.put("/parameters")
def put_parameters(
    payload: ForecastParameterIn,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> dict:
    site = _site(db, user, payload.site_id)
    row = runoff.ensure_row(db, site.id)
    for field in (
        "model",
        "runoff_coeff",
        "curve_number",
        "initial_abstraction_ratio",
        "pa_max_mm",
        "pa_decay_k",
        "baseflow_m3s",
        "note",
    ):
        setattr(row, field, getattr(payload, field))
    row.calibrated = False
    row.calibration_note = "参数已手工修改，需重新率定"
    row.updated_at = platform_now()
    db.commit()
    db.refresh(row)
    return {"saved": True, "parameters": _parameter_payload(db, site.id)}


@router.post("/parameters/calibrate")
def calibrate_parameters(
    site_id: int,
    days: int = Query(default=90, ge=14, le=365),
    model: str | None = Query(default=None, pattern="^(linear|scs_cn)$"),
    apply: bool = False,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> dict:
    """用历史日水量平衡率定产汇流参数；apply=true 时写入参数表。"""
    site = _site(db, user, site_id)
    current = runoff.parameters_for(db, site.id)
    result = runoff.calibrate(db, site, days=days, model=model or current.get("model"))
    if apply and result.get("available"):
        row = runoff.ensure_row(db, site.id)
        candidate = result["candidate"]
        for field in (
            "model",
            "runoff_coeff",
            "curve_number",
            "initial_abstraction_ratio",
            "pa_max_mm",
            "pa_decay_k",
            "baseflow_m3s",
        ):
            if field in candidate:
                setattr(row, field, candidate[field])
        row.calibrated = True
        row.calibrated_at = platform_now()
        row.calibrated_by = user.username
        row.calibration_note = (
            f"{days} 天样本 {result['samples']} 个，RMSE {result['metrics']['rmse_mm']} mm"
        )
        row.updated_at = platform_now()
        db.commit()
        result["applied"] = True
        result["parameters"] = _parameter_payload(db, site.id)
    return result


@router.get("/rain-capacity")
def rain_capacity(
    site_id: int,
    runoff_coeff: float | None = Query(default=None, ge=0.05, le=0.95),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """估算“还能承受多少毫米降雨”。

    优先使用库容曲线；没有曲线时回退到“水面面积 × 汛限水位差”。
    这是概化估算，不是专业洪水预报，不得作为调度依据。
    """
    site = _site(db, user, site_id)
    params = runoff.parameters_for(db, site.id)
    if runoff_coeff is not None:
        params = {**params, "model": "linear", "runoff_coeff": runoff_coeff}
    effective_coeff = round(float(params.get("runoff_coeff") or 0.55), 3)
    pa_mm = runoff.antecedent_precipitation(db, site, params)["pa_mm"]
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
            "runoff_coeff": effective_coeff,
            "note": "估算值，非专业洪水预报，不得作为调度依据。",
        }

    current = float(latest[1])
    flood = float(site.flood_limit_level)
    curve = capacity.curve_for_site(db, site.id)
    if curve is not None:
        # 先按“单位径流系数”取出剩余库容，再用产汇流模型反算可承受雨量。
        result = capacity.rain_capacity(site, curve, current, flood, 1.0)
        if result.get("available"):
            capacity_mm = runoff.rain_capacity_mm(
                float(result.get("remaining_storage_wan_m3") or 0.0), site, params, pa_mm
            )
            return {
                **result,
                "status": "over_limit" if current >= flood else "under_limit",
                "current_level": round(current, 2),
                "flood_limit_level": round(flood, 2),
                "delta_level_m": round(max(0.0, flood - current), 2),
                "capacity_mm": round(capacity_mm, 1) if capacity_mm is not None else None,
                "runoff_model": params.get("model"),
                "runoff_coeff": effective_coeff,
                "pa_mm": pa_mm,
                "method": "库容曲线",
                "curve_source": curve.source,
                "curve_calibrated": curve.calibrated,
                "assumptions": [
                    "剩余库容 = 汛限水位对应库容 − 当前水位对应库容。",
                    "已计入前期影响雨量与产汇流参数；未考虑库容曲线未率定误差、泄流、蒸发与降雨时空分布。",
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
            "runoff_coeff": effective_coeff,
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
            "runoff_coeff": effective_coeff,
            "method": "库面面积估算",
            "assumptions": [
                "当前水位已达到或超过汛限，剩余调蓄按 0 计。",
                "未录入库容曲线，按水面面积估算。",
            ],
            "note": "估算值，非专业洪水预报，不得作为调度依据。",
        }
    remaining_storage = float(site.surface_area_km2) * 1_000_000 * delta
    capacity_mm = runoff.rain_capacity_mm(remaining_storage / 10_000, site, params, pa_mm)
    return {
        "available": True,
        "status": "under_limit",
        "current_level": round(current, 2),
        "flood_limit_level": round(flood, 2),
        "delta_level_m": round(delta, 2),
        "remaining_storage_wan_m3": round(remaining_storage / 10_000, 1),
        "capacity_mm": round(capacity_mm, 1) if capacity_mm is not None else None,
        "runoff_model": params.get("model"),
        "runoff_coeff": effective_coeff,
        "pa_mm": pa_mm,
        "method": "库面面积估算",
        "assumptions": [
            "未录入库容曲线，按当前水面面积 × 汛限水位差估算剩余库容。",
            f"按集雨面积 {site.catchment_area_km2} km² 与产汇流参数换算降雨量。",
            "已计入前期影响雨量；未考虑泄流、蒸发与降雨时空分布。",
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
    data["weather_status"] = weather.status_for(db, site.id)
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


@router.get("/weather")
def weather_now(
    site_id: int,
    force: bool = False,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """当前气象要素与未来 48 小时气温/降水。

    返回气象模式的分析/预报值，不是本站气象站实测；未配置数据源时明确返回
    configured=false，不补造数值。
    """
    site = _site(db, user, site_id)
    info = weather.provider_info()
    status = weather.status_for(db, site.id)
    if not info["configured"]:
        return {"configured": False, "provider": info, "status": status, "note": info["note"]}
    try:
        data = weather.current_weather(site, force=force)
    except weather.WeatherError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    data["status"] = status
    return data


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
    runoff_coeff: float | None = Query(default=None, ge=0, le=1),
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
    runoff_coeff: float | None = Query(default=None, ge=0, le=1),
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
    outcome = forecast_alerts.sync_forecast_warning(db, site, result, meta, hours=hours)
    db.commit()
    return outcome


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


def _capacity_points(points) -> list[tuple[float, float]]:
    levels = [float(point.level) for point in points]
    if len(set(levels)) != len(levels):
        raise HTTPException(status_code=422, detail="库容曲线不能有重复水位")
    normalized = capacity.normalized_points([point.model_dump() for point in points])
    if len(normalized) < 2:
        raise HTTPException(status_code=422, detail="库容曲线至少需要 2 个有效点")
    if any(second[0] <= first[0] for first, second in zip(normalized, normalized[1:])):
        raise HTTPException(status_code=422, detail="库容曲线水位必须严格递增")
    if any(second[1] < first[1] for first, second in zip(normalized, normalized[1:])):
        raise HTTPException(status_code=422, detail="库容曲线库容不能随水位下降")
    return normalized


@router.post("/capacity-curve/calibrate")
def calibrate_capacity_curve(
    payload: CapacityCalibrationIn,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> dict:
    """用实测断面/水位—库容点复核曲线，返回与旧曲线的差异和淤积估算。

    淤积量用最高共用水位处的蓄量差近似，不是断面法淤积测量成果。
    """
    site = _site(db, user, payload.site_id)
    points = _capacity_points(payload.points)
    old = capacity.curve_for_site(db, site.id)
    comparison = []
    if old is not None:
        for level, storage in points:
            old_storage = capacity.storage_at(old, level)
            if old_storage is None:
                continue
            comparison.append(
                {
                    "level": round(level, 3),
                    "old_storage_wan_m3": round(old_storage, 1),
                    "new_storage_wan_m3": round(storage, 1),
                    "difference_wan_m3": round(storage - old_storage, 1),
                }
            )
    top = comparison[-1] if comparison else None
    result = {
        "available": True,
        "samples": len(points),
        "comparison": comparison,
        "top_difference_wan_m3": top["difference_wan_m3"] if top else None,
        "siltation_wan_m3": round(max(0.0, -top["difference_wan_m3"]), 1) if top else None,
        "note": "差异为新高程点与旧曲线的蓄量差；正值为复核后增加，负值可能为淤积或旧曲线偏高。",
        "applied": False,
    }
    if payload.apply:
        curve = old or CapacityCurve(site_id=site.id)
        if old is None:
            db.add(curve)
        curve.points = [{"level": level, "storage_wan_m3": storage} for level, storage in points]
        curve.calibrated = True
        curve.source = payload.source or "实测断面"
        curve.note = payload.note or f"实测复核 {len(points)} 点"
        curve.updated_by = user.username
        curve.updated_at = platform_now()
        db.commit()
        db.refresh(curve)
        result["applied"] = True
        result["curve"] = _capacity_payload(curve)
    return result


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
    points = _capacity_points(payload.points)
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
    runoff_coeff: float | None = Query(default=None, ge=0, le=1),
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


@router.get("/analog")
def historical_analog(
    site_id: int,
    rain_mm: float = Query(ge=0, le=1000),
    hours: int = Query(default=24, ge=3, le=72),
    limit: int = Query(default=3, ge=1, le=5),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    site = _site(db, user, site_id)
    return analog.find_analogs(db, site, rain_mm=rain_mm, hours=hours, limit=limit)


@router.post("/run", status_code=201)
def run_forecast(
    site_id: int,
    hours: int = Query(default=24, ge=1, le=72),
    runoff_coeff: float | None = Query(default=None, ge=0, le=1),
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
    run = forecast_runs.record_run(db, site, result, user_name=user.username)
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
    return {"runs": [_run_payload(run) for run in runs], "note": RUN_STATUS_NOTE}


@router.get("/runs/{run_id}")
def run_detail(
    run_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    run = _run_or_404(db, user, run_id)
    return {**_run_payload(run), "note": RUN_STATUS_NOTE}


@router.post("/runs/{run_id}/adjust")
def adjust_run(
    run_id: int,
    payload: ForecastAdjustIn,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> dict:
    """登记人工修正水位过程；原始输出保持不变，修正人和时间留痕。"""
    run = _run_or_404(db, user, run_id)
    model_levels = {
        int(point["hour"]): float(point["level"])
        for point in (run.predicted or [])
        if isinstance(point, dict) and "hour" in point and "level" in point
    }
    cleaned: list[dict] = []
    for point in payload.adjustments:
        if point.hour not in model_levels:
            raise HTTPException(status_code=422, detail=f"第 {point.hour} 小时不在该次预报范围内")
        if abs(point.level - model_levels[point.hour]) > 3.0:
            raise HTTPException(
                status_code=422,
                detail=f"第 {point.hour} 小时修正幅度超过 3 m，请核对后重新填写",
            )
        cleaned.append({"hour": point.hour, "level": round(point.level, 3)})
    run.adjustments = sorted(cleaned, key=lambda item: item["hour"])
    run.adjust_note = payload.note.strip()
    run.adjusted_by = (user.full_name or user.username) if run.adjustments else ""
    run.adjusted_at = platform_now() if run.adjustments else None
    db.commit()
    db.refresh(run)
    return {**_run_payload(run), "note": RUN_STATUS_NOTE}


@router.post("/scenarios")
def scenarios(
    payload: ForecastScenarioIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """多方案对比：同一模型下按预报雨量偏多/偏少各算一次，只看峰值和超限时间。"""
    site = _site(db, user, payload.site_id)
    profile, meta = rainfall_forecast.build_hourly_profile(db, site.id, payload.hours)
    if profile is None and payload.rain_mm is None:
        return {
            "available": False,
            "reason": meta.get("reason") or "暂无可用预报雨量，请先设定情景雨量再对比",
            "scenarios": [],
        }
    if profile is None:
        weights = forecast._rain_profile(payload.hours, payload.rain_mm, 0.0)  # noqa: SLF001
        profile = weights
        meta = {"source_short": "用户设定情景", "is_demo": False, "source": "manual"}
    base_total = round(sum(profile), 1)
    plans = [
        ("forecast", "预报雨量（基准）", 1.0),
        ("wetter", "降雨偏多 50%", 1.5),
        ("drier", "降雨偏少 30%", 0.7),
    ]
    rows = []
    for key, label, multiplier in plans:
        scaled = [value * multiplier for value in profile]
        result = forecast.build_forecast(
            db,
            site,
            hours=payload.hours,
            rain_profile=scaled,
            rain_meta=meta,
        )
        if not result.get("configured"):
            rows.append({"key": key, "label": label, "available": False, "warning": result.get("warning")})
            continue
        series = result["series"]
        peak = max(series, key=lambda point: point["level"])
        rows.append({
            "key": key,
            "label": label,
            "available": True,
            "rain_multiplier": multiplier,
            "rain_total_mm": round(sum(scaled), 1),
            "peak_level": round(peak["level"], 3),
            "peak_hour": peak["hour"],
            "final_level": round(series[-1]["level"], 3),
            "time_to_flood_limit_h": result["summary"].get("time_to_flood_limit_h"),
            "time_to_crest_h": result["summary"].get("time_to_crest_h"),
            "warnings": [item for item in result.get("warnings") or [] if "简化水量平衡" not in item][:3],
        })
    return {
        "available": any(row.get("available") for row in rows),
        "hours": payload.hours,
        "base_rain_mm": base_total,
        "rain_source": meta.get("source_short") or meta.get("source") or "预报面雨量",
        "rain_is_demo": bool(meta.get("is_demo")),
        "thresholds": {
            "flood_limit_level": site.flood_limit_level,
            "crest_elevation": site.crest_elevation,
        },
        "scenarios": rows,
        "note": "情景对比只改雨量总量，产汇流参数和出库方式相同；不是专业洪水预报，不得作为调度依据。",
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
        "gate_station_id": curve.gate_station_id,
        "opening_reference_pct": curve.opening_reference_pct,
        "points": curve.points or [],
        "r2": curve.r2,
    }


@router.get("/discharge-curve")
def get_discharge_curve(
    site_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    site = _site(db, user, site_id)
    station = forecast.water_station(db, site.id)
    curves = rating.curves_for_site(db, site.id)
    curve = forecast.discharge_curve(db, site.id, station.id if station else None)
    return {
        "available": bool(curves),
        "station": station.name if station else None,
        "curve": _discharge_payload(curve),
        "curves": [_discharge_payload(item) for item in curves],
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
    gate_station = None
    if payload.gate_station_id is not None:
        gate_station = db.get(Station, payload.gate_station_id)
        if gate_station is None or gate_station.site_id != site.id:
            raise HTTPException(status_code=422, detail="闸门测站不存在或不属于该水库")
    curve.name = payload.name
    curve.h0 = payload.h0
    curve.a = payload.a
    curve.b = payload.b
    curve.min_level = payload.min_level
    curve.max_level = payload.max_level
    curve.calibrated = payload.calibrated
    curve.note = payload.note
    curve.gate_station_id = gate_station.id if gate_station else None
    curve.opening_reference_pct = payload.opening_reference_pct
    db.commit()
    db.refresh(curve)
    return {"saved": True, "curve": _discharge_payload(curve)}


@router.post("/discharge-curve/calibrate")
def calibrate_discharge_curve(
    payload: DischargeCalibrationIn,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> dict:
    """用实测（水位, 流量）点率定幂函数曲线；apply=true 时写入曲线。"""
    site = _site(db, user, payload.site_id)
    station = db.get(Station, payload.station_id) if payload.station_id is not None else forecast.water_station(db, site.id)
    if station is None or station.site_id != site.id:
        raise HTTPException(status_code=422, detail="测站不存在或不属于该水库")
    if payload.gate_station_id is not None:
        gate_station = db.get(Station, payload.gate_station_id)
        if gate_station is None or gate_station.site_id != site.id:
            raise HTTPException(status_code=422, detail="闸门测站不存在或不属于该水库")
    result = rating.fit_power_curve(
        [point.model_dump() for point in payload.points],
        h0_hint=payload.h0_hint,
    )
    if not result.get("available"):
        raise HTTPException(status_code=422, detail=result.get("reason") or "率定失败")
    result["applied"] = False
    if payload.apply:
        curve = db.scalars(
            select(DischargeCurve)
            .where(
                DischargeCurve.site_id == site.id,
                DischargeCurve.station_id == station.id,
                DischargeCurve.gate_station_id == payload.gate_station_id,
            )
            .order_by(DischargeCurve.id)
        ).first()
        if curve is None:
            curve = DischargeCurve(
                site_id=site.id,
                station_id=station.id,
                gate_station_id=payload.gate_station_id,
            )
            db.add(curve)
        levels = [point.level for point in payload.points]
        curve.name = payload.name
        curve.h0 = result["h0"]
        curve.a = result["a"]
        curve.b = result["b"]
        curve.min_level = round(min(levels), 3)
        curve.max_level = round(max(levels), 3)
        curve.calibrated = True
        curve.points = [point.model_dump() for point in payload.points]
        curve.r2 = result["r2"]
        curve.opening_reference_pct = curve.opening_reference_pct or 100.0
        curve.note = f"实测率定 {result['samples']} 点，R²={result['r2']}；仍受涨落、闸门组合与测流误差影响"
        db.commit()
        db.refresh(curve)
        result["applied"] = True
        result["curve"] = _discharge_payload(curve)
    return result
