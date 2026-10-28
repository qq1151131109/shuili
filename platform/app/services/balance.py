"""入库流量反推与反向推演。

反推：ΔV = (Qin - Qout)·Δt，库容来自库容曲线（缺失时回退到库面面积），
出库来自水位—流量曲线。结果受观测噪声、曲线误差和未计入的渗漏/蒸发影响，
只作为运行参考，不是专业水文整编成果。
"""

from __future__ import annotations

from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import platform_now
from ..models import Measurement, Site
from . import capacity, forecast, rating
from . import runoff as runoff_model

NOTE = "水量平衡反推，未计入渗漏、蒸发、库面降雨与闸门过流细节；结果仅供运行参考。"


def reverse_inflow(db: Session, site: Site, hours: int = 24) -> dict:
    hours = max(1, min(72, hours))
    now = platform_now()
    cutoff = now - timedelta(hours=hours)
    station = forecast.water_station(db, site.id)
    if station is None:
        return {"available": False, "hours": hours, "reason": "缺少库水位站，无法反推入库流量", "note": NOTE}
    rows = db.execute(
        select(Measurement.ts, Measurement.value)
        .where(
            Measurement.site_id == site.id,
            Measurement.station_id == station.id,
            Measurement.metric == "water_level",
            Measurement.quality == "ok",
            Measurement.ts >= cutoff,
        )
        .order_by(Measurement.ts)
    ).all()
    if len(rows) < 2:
        return {"available": False, "hours": hours, "reason": "近时段有效水位观测不足 2 条，无法反推", "note": NOTE}

    curve = capacity.curve_for_site(db, site.id)
    curves = rating.curves_for_site(db, site.id)
    openings = rating.gate_openings(db, site.id) if curves else {}
    flow_station = forecast.flow_station(db, site.id)
    flow_rows = (
        db.execute(
            select(Measurement.ts, Measurement.value)
            .where(
                Measurement.site_id == site.id,
                Measurement.station_id == flow_station.id,
                Measurement.metric == "flow",
                Measurement.quality == "ok",
                Measurement.ts >= cutoff - timedelta(hours=1),
            )
            .order_by(Measurement.ts)
        ).all()
        if flow_station is not None
        else []
    )

    def measured_outflow(ts) -> float | None:
        if not flow_rows:
            return None
        nearest_ts, nearest_value = min(flow_rows, key=lambda row: abs((row[0] - ts).total_seconds()))
        return float(nearest_value) if abs((nearest_ts - ts).total_seconds()) <= 3600 else None

    surface = forecast.surface_area(site)
    points = []
    total_inflow = 0.0
    suspect_count = 0
    measured_count = 0
    measured_values: list[float] = []
    paired_curve: list[float] = []
    for (ts_a, level_a), (ts_b, level_b) in zip(rows, rows[1:]):
        dt_hours = (ts_b - ts_a).total_seconds() / 3600
        if dt_hours <= 0:
            continue
        if curve is not None:
            storage_a = capacity.storage_at(curve, level_a)
            storage_b = capacity.storage_at(curve, level_b)
        else:
            storage_a = storage_b = None
        if storage_a is not None and storage_b is not None:
            delta_volume = (storage_b - storage_a) * 10_000
        else:
            delta_volume = (level_b - level_a) * surface * 1e6
        mid_level = (level_a + level_b) / 2
        slope = (level_b - level_a) / dt_hours
        if curves:
            curve_outflow = rating.outflow_at(curves, openings, mid_level, slope)[0]
        else:
            curve_outflow = 0.0
        measured = measured_outflow(ts_b)
        if measured is not None:
            outflow = max(0.0, measured)
            measured_count += 1
            measured_values.append(outflow)
            if curves:
                paired_curve.append(curve_outflow)
        else:
            outflow = curve_outflow
        inflow = max(0.0, delta_volume / (dt_hours * 3600) + outflow)
        # 10 分钟级水位跳变超过 0.25 m（约 1.5 m/h）或反推流量异常大，视为观测/报文跳变，
        # 保留在明细里但剔除出统计，避免一个坏点把入库流量放大到几百 m³/s。
        jump_rate = abs(level_b - level_a) / dt_hours
        suspect = jump_rate > 1.5 or inflow > 200
        if suspect:
            suspect_count += 1
        else:
            total_inflow += inflow * dt_hours * 3600
        points.append(
            {
                "ts": ts_b.isoformat(),
                "level": round(level_b, 3),
                "storage_wan_m3": round(storage_b, 1) if storage_b is not None else None,
                "inflow_m3s": round(inflow, 3),
                "outflow_m3s": round(outflow, 3),
                "outflow_measured_m3s": round(measured, 3) if measured is not None else None,
                "outflow_curve_m3s": round(curve_outflow, 3) if curves else None,
                "suspect": suspect,
            }
        )
    if not points:
        return {"available": False, "hours": hours, "reason": "没有可计算的水位变化区间", "note": NOTE}
    valid = [point for point in points if not point["suspect"]]
    if not valid:
        return {"available": False, "hours": hours, "reason": "水位序列跳变过多，无法可靠反推", "note": NOTE}
    inflows = [point["inflow_m3s"] for point in valid]
    if measured_count:
        outflow_source = f"出库流量实测（{flow_station.name}）"
    elif curves:
        outflow_source = "水位-流量曲线"
    else:
        outflow_source = "未配置出库曲线，出库按 0 计"
    compare = None
    if measured_values and paired_curve:
        measured_mean = sum(measured_values) / len(measured_values)
        curve_mean = sum(paired_curve) / len(paired_curve)
        compare = {
            "measured_mean_m3s": round(measured_mean, 3),
            "curve_mean_m3s": round(curve_mean, 3),
            "difference_pct": round((measured_mean - curve_mean) / curve_mean * 100, 1) if curve_mean > 0 else None,
            "samples": len(measured_values),
        }
    note = NOTE
    if suspect_count:
        note += f" 已剔除 {suspect_count} 个观测跳变区间。"
    if measured_count:
        note += f" 出库流量采用实测值，覆盖 {measured_count}/{len(points)} 个区间。"
    return {
        "available": True,
        "hours": hours,
        "station": station.name,
        "storage_model": "库容曲线" if curve is not None else "库面面积估算",
        "capacity_curve_id": curve.id if curve else None,
        "capacity_curve_calibrated": curve.calibrated if curve else None,
        "outflow_source": outflow_source,
        "outflow_station": flow_station.name if flow_station is not None else None,
        "outflow_measured_intervals": measured_count,
        "outflow_compare": compare,
        "points": points,
        "summary": {
            "latest_inflow_m3s": valid[-1]["inflow_m3s"],
            "max_inflow_m3s": max(inflows),
            "mean_inflow_m3s": round(sum(inflows) / len(inflows), 3),
            "total_inflow_wan_m3": round(total_inflow / 10_000, 2),
            "samples": len(valid),
            "suspect_intervals": suspect_count,
        },
        "note": note,
    }


def reverse_target(
    db: Session,
    site: Site,
    *,
    target_level: float,
    hours: int = 12,
    rain_mm: float = 0.0,
    runoff_coeff: float | None = None,
) -> dict:
    """反向推演：在给定降雨情景下，要把库水位控制在目标水位，平均需要多大出库流量。"""
    hours = max(1, min(72, hours))
    station = forecast.water_station(db, site.id)
    current = db.execute(
        select(Measurement.ts, Measurement.value)
        .where(
            Measurement.site_id == site.id,
            Measurement.station_id == (station.id if station else -1),
            Measurement.metric == "water_level",
            Measurement.quality == "ok",
        )
        .order_by(Measurement.ts.desc())
        .limit(1)
    ).first()
    if current is None:
        return {"available": False, "reason": "缺少库水位观测，无法反向推演"}
    current_level = float(current[1])
    curve = capacity.curve_for_site(db, site.id)
    surface = forecast.surface_area(site)
    if curve is not None:
        current_storage = capacity.storage_at(curve, current_level)
        target_storage = capacity.storage_at(curve, target_level)
        if current_storage is None or target_storage is None:
            return {"available": False, "reason": "目标水位超出库容曲线范围"}
        delta_storage = (target_storage - current_storage) * 10_000
        storage_model = "库容曲线"
    else:
        delta_storage = (target_level - current_level) * surface * 1e6
        storage_model = "库面面积估算"
    catchment = site.catchment_area_km2 or 0.0
    if catchment <= 0 and rain_mm > 0:
        return {"available": False, "reason": "缺少集雨面积，无法把降雨换算为入库水量"}
    params = runoff_model.parameters_for(db, site.id)
    if runoff_coeff is not None and params.get("model") != "scs_cn":
        params["runoff_coeff"] = max(0.0, min(1.0, runoff_coeff))
    pa_mm = runoff_model.antecedent_precipitation(db, site, params)["pa_mm"]
    if params.get("model") == "scs_cn":
        effective_mm = runoff_model.scs_cumulative_runoff(max(0.0, rain_mm), pa_mm, params)
    else:
        effective_mm = max(0.0, rain_mm) * float(params.get("runoff_coeff") or 0.55)
    inflow_volume = effective_mm / 1000 * catchment * 1e6
    required_outflow_volume = inflow_volume - delta_storage
    average_outflow = required_outflow_volume / (hours * 3600)
    feasible = average_outflow >= 0
    return {
        "available": True,
        "storage_model": storage_model,
        "capacity_curve_id": curve.id if curve else None,
        "current_level": round(current_level, 3),
        "target_level": round(target_level, 3),
        "hours": hours,
        "rain_mm": round(max(0.0, rain_mm), 1),
        "runoff_model": params.get("model"),
        "runoff_coeff": round(float(params.get("runoff_coeff") or 0.55), 3),
        "pa_mm": pa_mm,
        "effective_rain_mm": round(effective_mm, 2),
        "inflow_volume_wan_m3": round(inflow_volume / 10_000, 2),
        "storage_change_wan_m3": round(delta_storage / 10_000, 2),
        "required_outflow_wan_m3": round(required_outflow_volume / 10_000, 2),
        "average_outflow_m3s": round(average_outflow, 3),
        "feasible": feasible,
        "reason": None if feasible else "按当前降雨与目标水位，即使不出库也无法把水位压到目标值",
        "note": "反向推演只给平均出库流量，不校核闸门泄流能力、下游河道约束和调度规则。",
    }
