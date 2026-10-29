"""简化洪水预报与调度预演。

只做水量平衡外推：用近期水位趋势 + 面雨量 + 水位-流量曲线推演库水位。
没有率定的产汇流模型、没有区间来水与洪水演进，结果明确标注为“非专业洪水预报，
不得作为调度依据”。商用交付时应替换为合作单位的专业模型。
"""

from __future__ import annotations

from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import platform_now
from ..models import DischargeCurve, Measurement, Site, Station
from . import rating
from . import runoff as runoff_model
from .flow import preferred_flow_station
from .capacity import (
    curve_for_site,
    extrapolation_warning as capacity_extrapolation_warning,
    level_for_storage,
    storage_at,
)

WARNING = (
    "简化水量平衡外推：采用近期水位趋势、面雨量与水位-流量曲线，未考虑区间来水、"
    "洪水演进与闸门调度过程，不是专业洪水预报，不得作为调度依据。"
)


def _linear_slope(points: list[tuple]) -> float:
    if len(points) < 2:
        return 0.0
    origin = points[0][0]
    xs = [(ts - origin).total_seconds() / 3600 for ts, _ in points]
    ys = [value for _, value in points]
    mean_x = sum(xs) / len(xs)
    mean_y = sum(ys) / len(ys)
    denominator = sum((x - mean_x) ** 2 for x in xs)
    if denominator == 0:
        return 0.0
    slope = sum((x - mean_x) * (y - mean_y) for x, y in zip(xs, ys)) / denominator
    return slope


def _recent_water(db: Session, site_id: int, hours: int = 6) -> list[tuple]:
    cutoff = platform_now() - timedelta(hours=hours)
    station = db.scalars(
        select(Station)
        .where(Station.site_id == site_id, Station.metric == "water_level")
        .order_by(Station.id)
    ).first()
    stmt = select(Measurement.ts, Measurement.value).where(
        Measurement.site_id == site_id,
        Measurement.metric == "water_level",
        Measurement.ts >= cutoff,
        Measurement.quality == "ok",
    )
    if station is not None:
        stmt = stmt.where(Measurement.station_id == station.id)
    rows = db.execute(stmt.order_by(Measurement.ts)).all()
    return [(row[0], row[1]) for row in rows]


def _recent_rain(db: Session, site_id: int, hours: int = 3) -> float:
    """多雨量站时取各站累计的算术平均，避免直接把多站雨量相加。"""
    cutoff = platform_now() - timedelta(hours=hours)
    station_ids = db.scalars(
        select(Station.id).where(Station.site_id == site_id, Station.metric == "rainfall")
    ).all()
    totals: list[float] = []
    for station_id in station_ids:
        rows = db.execute(
            select(Measurement.value).where(
                Measurement.station_id == station_id,
                Measurement.metric == "rainfall",
                Measurement.ts >= cutoff,
                Measurement.quality == "ok",
            )
        ).all()
        if rows:
            # 雨量累加不应为负；负值通常是设备/报文异常，按 0 处理并在质量巡检中单独暴露。
            totals.append(max(0.0, sum(row[0] for row in rows)))
    return round(sum(totals) / len(totals), 2) if totals else 0.0


def _surface_area(site: Site) -> float:
    if site.surface_area_km2 and site.surface_area_km2 > 0:
        return site.surface_area_km2
    capacity_m3 = (site.total_capacity or 100.0) * 10_000
    height = max(3.0, site.dam_height or 10.0)
    return max(0.02, round(capacity_m3 / height / 1_000_000, 4))


def _catchment_area(site: Site) -> float:
    if site.catchment_area_km2 and site.catchment_area_km2 > 0:
        return site.catchment_area_km2
    return max(1.0, round(_surface_area(site) * 20, 2))


def _curve(db: Session, site_id: int, station_id: int | None = None) -> DischargeCurve | None:
    stmt = select(DischargeCurve).where(DischargeCurve.site_id == site_id)
    if station_id is not None:
        stmt = stmt.where(DischargeCurve.station_id == station_id)
    return db.scalars(stmt.order_by(DischargeCurve.id)).first()


def _curve_flow(curve: DischargeCurve | None, level: float) -> float:
    if curve is None:
        return 0.0
    depth = level - curve.h0
    return curve.a * depth ** curve.b if depth > 0 else 0.0


def _rain_profile(hours: int, total_mm: float | None, observed_3h: float) -> list[float]:
    """用户给定总量时按衰减曲线归一化，保证整个预见期总雨量等于输入值。"""
    weights = [1.0 if hour < 6 else 0.55 ** ((hour - 5) // 3) for hour in range(hours)]
    if total_mm is not None:
        weight_sum = sum(weights) or 1.0
        return [max(0.0, total_mm) * weight / weight_sum for weight in weights]
    base = max(0.0, observed_3h) / 3.0
    return [base * weight for weight in weights]


def water_station(db: Session, site_id: int) -> Station | None:
    """预报使用的库水位站：与预报外推保持同一口径。"""
    return db.scalars(
        select(Station).where(Station.site_id == site_id, Station.metric == "water_level").order_by(Station.id)
    ).first()


def flow_station(db: Session, site_id: int) -> Station | None:
    """出库流量测站。有实测时优先于水位—流量曲线。"""
    return preferred_flow_station(db, site_id)


def latest_outflow(db: Session, site_id: int, max_age_hours: float = 3.0) -> tuple | None:
    """最近一条有效出库流量实测 (ts, value, station_name)，过旧视为不可用。"""
    station = flow_station(db, site_id)
    if station is None:
        return None
    row = db.execute(
        select(Measurement.ts, Measurement.value)
        .where(
            Measurement.site_id == site_id,
            Measurement.station_id == station.id,
            Measurement.metric == "flow",
            Measurement.quality == "ok",
        )
        .order_by(Measurement.ts.desc())
        .limit(1)
    ).first()
    if row is None:
        return None
    if platform_now() - row[0] > timedelta(hours=max_age_hours):
        return None
    return (row[0], float(row[1]), station.name)


def discharge_curve(db: Session, site_id: int, station_id: int | None = None) -> DischargeCurve | None:
    """坝前水位—出库流量曲线。"""
    return _curve(db, site_id, station_id)


def curve_outflow(curve: DischargeCurve | None, level: float) -> float:
    """按曲线计算某一水位的出库流量；曲线缺失时返回 0。"""
    return _curve_flow(curve, level)


def surface_area(site: Site) -> float:
    """库面面积（km²），缺少实测值时用总库容/坝高概化。"""
    return _surface_area(site)


def latest_water(db: Session, site_id: int) -> tuple:
    """最近一条有效库水位观测 (ts, value)，没有则返回 None。"""
    station = water_station(db, site_id)
    if station is None:
        return None
    row = db.execute(
        select(Measurement.ts, Measurement.value)
        .where(
            Measurement.site_id == site_id,
            Measurement.station_id == station.id,
            Measurement.metric == "water_level",
            Measurement.quality == "ok",
        )
        .order_by(Measurement.ts.desc())
        .limit(1)
    ).first()
    return (row[0], row[1]) if row else None


def build_forecast(
    db: Session,
    site: Site,
    hours: int = 24,
    rain_mm: float | None = None,
    runoff_coeff: float | None = None,
    outflow_m3s: float | None = None,
    *,
    rain_profile: list[float] | None = None,
    rain_meta: dict | None = None,
) -> dict:
    hours = max(1, min(72, hours))
    points = _recent_water(db, site.id, 6)
    if not points:
        return {"configured": False, "warning": "暂无近 6 小时水位观测，无法外推"}
    current_ts, current_level = points[-1]
    station = water_station(db, site.id)
    slope = _linear_slope(points)
    surface = _surface_area(site)
    catchment = _catchment_area(site)
    observed_rain = _recent_rain(db, site.id, 3)
    if rain_profile is not None:
        profile = [max(0.0, float(value)) for value in list(rain_profile)[:hours]]
        if len(profile) < hours:
            profile.extend([0.0] * (hours - len(profile)))
        rain_source = (rain_meta or {}).get("source_short") or "预报面雨量"
    else:
        profile = _rain_profile(hours, rain_mm, observed_rain)
        rain_source = "用户设定情景" if rain_mm is not None else "近期实测延续"
    total_rain = round(sum(profile), 2)
    curves = rating.curves_for_site(db, site.id)
    openings, opening_status = (
        rating.gate_openings_with_status(db, site.id) if curves else ({}, {})
    )
    gate_station_ids = {
        item.gate_station_id for item in curves if item.gate_station_id is not None
    }
    missing_gate_openings = sorted(gate_station_ids - set(openings))
    stale_gate_openings = sorted(
        station_id for station_id, state in opening_status.items() if state == "stale"
    )
    curve = curves[0] if curves else None
    measured = latest_outflow(db, site.id) if outflow_m3s is None else None
    outflow_detail: list[dict] = []
    unsteady = 1.0
    if outflow_m3s is not None:
        base_outflow = max(0.0, outflow_m3s)
        outflow_source = "用户指定出库流量"
    elif measured is not None:
        base_outflow = max(0.0, measured[1])
        outflow_source = f"出库流量实测（{measured[2]}）"
    elif curves:
        base_outflow, outflow_detail, unsteady = rating.outflow_at(
            curves, openings, current_level, slope
        )
        outflow_source = (
            f"多闸孔水位-流量曲线（{len(curves)} 条，含闸门开度折算）"
            if len(curves) > 1
            else "水位-流量曲线"
        )
        if slope:
            outflow_source += "，含涨落经验修正"
        if base_outflow <= 0:
            # 不虚构最小下泄：曲线给出 0 就按 0 演算，同时明确提示可能是闸门关闭或曲线不适用。
            outflow_source += "（曲线计算为 0，可能闸门关闭或水位低于泄流起点）"
    else:
        base_outflow = 2.0 if (site.total_capacity or 0) >= 1000 else 1.0
        outflow_source = "默认估计"

    params = runoff_model.parameters_for(db, site.id)
    if runoff_coeff is not None and params.get("model") != "scs_cn":
        params["runoff_coeff"] = max(0.0, min(1.0, runoff_coeff))
    pa_info = runoff_model.antecedent_precipitation(db, site, params)
    effective_rain = runoff_model.runoff_series(profile, params, pa_info["pa_mm"])
    base_inflow = max(
        0.0,
        slope * surface * 1e6 / 3600,
        float(params.get("baseflow_m3s") or 0.0),
    )
    recession = max(0.0, -slope * surface * 1e6 / 3600)
    dead_level = site.dead_level if site.dead_level is not None else current_level - 10

    capacity_curve = curve_for_site(db, site.id)
    storage = storage_at(capacity_curve, current_level)
    series = []
    level = current_level
    volume_change = 0.0
    hit_dead = False
    for hour in range(1, hours + 1):
        rain = profile[hour - 1]
        runoff_mm = effective_rain[hour - 1] if hour - 1 < len(effective_rain) else 0.0
        runoff = runoff_mm * catchment * 1000 / 3600
        inflow = base_inflow + runoff
        outflow = base_outflow + recession
        delta_volume = (inflow - outflow) * 3600
        volume_change += delta_volume
        if capacity_curve is not None and storage is not None:
            storage = storage + delta_volume / 10_000
            next_level = level_for_storage(capacity_curve, storage)
            level = next_level if next_level is not None else level + delta_volume / (surface * 1e6)
            storage = storage_at(capacity_curve, level) or storage
        else:
            level = level + delta_volume / (surface * 1e6)
        if level < dead_level:
            level = dead_level
            storage = storage_at(capacity_curve, level)
            hit_dead = True
        uncertainty = 0.05 + 0.012 * hour
        series.append(
            {
                "hour": hour,
                "ts": (current_ts + timedelta(hours=hour)).isoformat(),
                "level": round(level, 3),
                "lower": round(level - uncertainty, 3),
                "upper": round(level + uncertainty, 3),
                "rain_mm": round(rain, 2),
                "inflow_m3s": round(inflow, 3),
                "outflow_m3s": round(outflow, 3),
            }
        )

    def time_to(threshold: float | None) -> int | None:
        if threshold is None:
            return None
        for item in series:
            if item["level"] >= threshold:
                return item["hour"]
        return None

    levels = [item["level"] for item in series]
    summary = {
        "max_level": max(levels),
        "min_level": min(levels),
        "final_level": levels[-1],
        "change": round(levels[-1] - current_level, 3),
        "volume_change_wan_m3": round(volume_change / 10_000, 2),
        "time_to_flood_limit_h": time_to(site.flood_limit_level),
        "time_to_crest_h": time_to(site.crest_elevation),
    }
    warnings = [WARNING]
    if abs(slope) > 0.5:
        warnings.append(
            f"近期水位趋势斜率 {slope:.2f} m/h 超过 0.5 m/h，线性外推误差显著增大，必须人工复核。"
        )
    if site.crest_elevation is not None and summary["max_level"] >= site.crest_elevation:
        warnings.append("预报最高水位达到或超过坝顶高程，属极端情景，必须立即组织人工会商并按预案处置。")
    elif site.flood_limit_level is not None and summary["max_level"] >= site.flood_limit_level:
        warnings.append("预报最高水位超过汛限水位，应提前会商预泄方案并报调度权限单位批准。")
    if measured is not None and platform_now() - measured[0] > timedelta(hours=1):
        warnings.append("出库流量实测已超过 1 小时未更新，按最近实测值延续，需人工核对闸门运用。")
    if measured is None:
        if not curves:
            warnings.append("未配置水位-流量曲线，也没有出库流量实测，出库流量采用默认估计值。")
        elif not all(item.calibrated for item in curves):
            warnings.append("部分水位-流量曲线未率定，流量与库水位变化存在系统偏差。")
        if missing_gate_openings:
            warnings.append(
                f"{len(missing_gate_openings)} 个闸门没有可用开度遥测，按全开折算，出库流量可能偏高、预报水位偏低，必须人工核对闸门实际开度。"
            )
        if stale_gate_openings:
            warnings.append(
                f"{len(stale_gate_openings)} 个闸门开度遥测超过 3 小时未更新，按最近一次开度折算，需核对闸门是否已变动。"
            )
        if curve is not None and (
            (curve.min_level is not None and current_level < curve.min_level)
            or (curve.max_level is not None and current_level > curve.max_level)
        ):
            warnings.append("当前水位超出水位-流量曲线适用范围，出库流量推算不可靠。")
    if not params.get("calibrated"):
        model_label = "SCS-CN" if params.get("model") == "scs_cn" else "线性径流"
        warnings.append(f"产汇流参数（{model_label}）未率定，当前为默认或人工值，径流量偏差可能较大。")
    if hit_dead:
        warnings.append("演算触及死水位，实际调度受放水设施能力限制，结果偏保守。")
    if rain_meta and rain_meta.get("is_demo"):
        warnings.append("本次计算使用演示预报雨量，不是气象部门预报产品。")
    if rain_meta and (rain_meta.get("fallback_hours") or 0) > 0:
        warnings.append(
            f"预报只覆盖约 {rain_meta.get('cover_hours')} 小时，之后按无雨延续，实际可能仍有降雨。"
        )
    if capacity_curve is not None and not capacity_curve.calibrated:
        warnings.append("库容曲线未率定，蓄水量与水位换算存在系统偏差。")
    extrapolation = capacity_extrapolation_warning(capacity_curve, current_level)
    if extrapolation:
        warnings.append(extrapolation)

    assumptions = {
        "hours": hours,
        "surface_area_km2": surface,
        "catchment_area_km2": catchment,
        "runoff_model": params.get("model"),
        "runoff_coeff": round(float(params.get("runoff_coeff") or 0.55), 3),
        "curve_number": params.get("curve_number"),
        "initial_abstraction_ratio": params.get("initial_abstraction_ratio"),
        "pa_mm": pa_info["pa_mm"],
        "pa_rain_30d_mm": pa_info["rain_total_mm"],
        "runoff_calibrated": bool(params.get("calibrated")),
        "baseflow_m3s": round(float(params.get("baseflow_m3s") or 0.0), 3),
        "rain_total_mm": total_rain,
        "rain_source": rain_source,
        "base_inflow_m3s": round(base_inflow, 3),
        "base_outflow_m3s": round(base_outflow + recession, 3),
        "outflow_source": outflow_source,
        "outflow_measured_at": measured[0].isoformat() if measured else None,
        "outflow_measured_m3s": round(measured[1], 3) if measured else None,
        "outflow_curves": outflow_detail,
        "unsteady_factor": round(unsteady, 3),
        "curve_id": curve.id if curve else None,
        "curve_count": len(curves),
        "curve_calibrated": bool(curves) and all(item.calibrated for item in curves),
        "storage_model": "库容曲线" if capacity_curve is not None else "库面面积估算",
        "capacity_curve_id": capacity_curve.id if capacity_curve else None,
        "capacity_curve_source": capacity_curve.source if capacity_curve else None,
    }
    if rain_meta:
        assumptions.update(
            {
                "rain_issued_at": rain_meta.get("issued_at"),
                "rain_is_demo": bool(rain_meta.get("is_demo")),
                "rain_cover_hours": rain_meta.get("cover_hours"),
            }
        )

    return {
        "configured": True,
        "site": {"id": site.id, "name": site.name},
        "generated_at": platform_now().isoformat(),
        "current": {
            "level": round(current_level, 3),
            "ts": current_ts.isoformat(),
            "station": station.name if station else "",
            "trend_m_per_h": round(slope, 4),
            "observed_rain_3h_mm": observed_rain,
        },
        "assumptions": assumptions,
        "thresholds": {
            "dead_level": dead_level,
            "flood_limit_level": site.flood_limit_level,
            "crest_elevation": site.crest_elevation,
        },
        "series": series,
        "summary": summary,
        "warnings": warnings,
        "model": "simplified-water-balance-v2",
    }


def rehearse(
    db: Session,
    site: Site,
    gate_pct: float = 50.0,
    hours: int = 12,
) -> dict:
    hours = max(1, min(48, hours))
    gate_pct = max(0.0, min(100.0, gate_pct))
    points = _recent_water(db, site.id, 6)
    if not points:
        return {"configured": False, "warning": "暂无近 6 小时水位观测，无法预演"}
    current_ts, current_level = points[-1]
    surface = _surface_area(site)
    curves = rating.curves_for_site(db, site.id)
    if not curves:
        return {
            "configured": False,
            "warning": "未配置水位-流量曲线，无法按闸门开度预演；请先在预报页录入并率定泄流曲线。",
        }
    max_flow = rating.outflow_at(curves, {}, current_level)[0]
    if max_flow <= 0:
        return {
            "configured": False,
            "warning": "当前水位下泄流曲线计算为 0，无法预演闸门开度方案；请核对曲线起点与当前水位。",
        }
    dead_level = site.dead_level if site.dead_level is not None else current_level - 10
    series = []
    level = current_level
    released = 0.0
    for hour in range(1, hours + 1):
        outflow = max_flow * gate_pct / 100.0
        delta_volume = -outflow * 3600
        level = level + delta_volume / (surface * 1e6)
        if level < dead_level:
            delta_volume = delta_volume - (dead_level - level) * surface * 1e6
            level = dead_level
            outflow = max(0.0, -delta_volume / 3600)
        released += max(0.0, -delta_volume)
        series.append(
            {
                "hour": hour,
                "ts": (current_ts + timedelta(hours=hour)).isoformat(),
                "level": round(level, 3),
                "outflow_m3s": round(outflow, 3),
            }
        )
    return {
        "configured": True,
        "site": {"id": site.id, "name": site.name},
        "scenario": {
            "gate_pct": gate_pct,
            "hours": hours,
            "initial_level": round(current_level, 3),
            "max_outflow_m3s": round(max_flow, 3),
            "outflow_source": "水位-流量曲线" if curves else "默认估计",
            "curve_count": len(curves),
            "curve_calibrated": bool(curves) and all(item.calibrated for item in curves),
        },
        "series": series,
        "summary": {
            "final_level": series[-1]["level"],
            "drop": round(current_level - series[-1]["level"], 3),
            "released_wan_m3": round(released / 10_000, 2),
        },
        "warnings": [
            "预演仅按闸门开度线性缩放出库流量，未模拟闸门水力特性、下游河道演进与防洪调度规则；结果不得作为调度依据。",
            *([] if curves and all(item.calibrated for item in curves) else ["水位-流量曲线未率定或缺失，预演结果仅供方案比选。"]),
        ],
        "model": "simplified-gate-rehearsal-v1",
    }


SCENARIO_NOTE = "情景对比只改雨量总量，产汇流参数和出库方式相同；不是专业洪水预报，不得作为调度依据。"


def compare_scenarios(
    db: Session,
    site: Site,
    hours: int = 24,
    rain_mm: float | None = None,
) -> dict:
    """多方案对比：同一模型下按预报雨量偏多/偏少各算一次，只看峰值和超限时间。"""
    from . import rainfall_forecast

    hours = max(1, min(72, hours))
    profile, meta = rainfall_forecast.build_hourly_profile(db, site.id, hours)
    if profile is None and rain_mm is None:
        return {
            "available": False,
            "reason": meta.get("reason") or "暂无可用预报雨量，请先设定情景雨量再对比",
            "scenarios": [],
            "hours": hours,
            "note": SCENARIO_NOTE,
        }
    if profile is None:
        profile = _rain_profile(hours, rain_mm, 0.0)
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
        result = build_forecast(
            db,
            site,
            hours=hours,
            rain_profile=scaled,
            rain_meta=meta,
        )
        if not result.get("configured"):
            rows.append({"key": key, "label": label, "available": False, "warning": result.get("warning")})
            continue
        series = result["series"]
        peak = max(series, key=lambda point: point["level"])
        rows.append(
            {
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
            }
        )
    return {
        "available": any(row.get("available") for row in rows),
        "hours": hours,
        "base_rain_mm": base_total,
        "rain_source": meta.get("source_short") or meta.get("source") or "预报面雨量",
        "rain_is_demo": bool(meta.get("is_demo")),
        "thresholds": {
            "flood_limit_level": site.flood_limit_level,
            "crest_elevation": site.crest_elevation,
        },
        "scenarios": rows,
        "note": SCENARIO_NOTE,
    }
