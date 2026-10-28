"""产汇流模型：线性径流系数与 SCS-CN，含前期影响雨量（Pa）与参数率定。

模型边界：
- 线性模型：径流 = 径流系数 × 时段雨量，简单可解释，但忽略前期土壤含水量；
- SCS-CN：按集雨区综合 CN 与初损率计算净雨，用前期影响雨量对初损做经验折减，
  是连续预报的简化处理，不是严格的 AMC 分级；
- 率定：用历史日水量平衡反推的径流深与面雨量拟合参数。反推本身受观测噪声、
  库容曲线和出库推算误差影响，样本少时率定结果只作参考。
"""

from __future__ import annotations

import math
from collections import defaultdict
from datetime import datetime, timedelta
from statistics import median

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import platform_now
from ..models import ForecastParameter, Measurement, Site, Station
from . import capacity, rating

DEFAULTS = {
    "model": "linear",
    "runoff_coeff": 0.55,
    "curve_number": 75,
    "initial_abstraction_ratio": 0.2,
    "pa_max_mm": 60.0,
    "pa_decay_k": 0.9,
    "baseflow_m3s": 0.0,
}
NOTE = "产汇流参数由历史日水量平衡率定；反推误差会传入参数，结果只作运行参考。"


def parameters_for(db: Session, site_id: int) -> dict:
    row = db.scalars(
        select(ForecastParameter).where(ForecastParameter.site_id == site_id)
    ).first()
    data = dict(DEFAULTS)
    if row is not None:
        data.update(
            {
                "model": row.model or "linear",
                "runoff_coeff": row.runoff_coeff,
                "curve_number": row.curve_number,
                "initial_abstraction_ratio": row.initial_abstraction_ratio,
                "pa_max_mm": row.pa_max_mm,
                "pa_decay_k": row.pa_decay_k,
                "baseflow_m3s": row.baseflow_m3s,
                "calibrated": bool(row.calibrated),
                "calibrated_at": row.calibrated_at.isoformat() if row.calibrated_at else None,
                "calibrated_by": row.calibrated_by,
                "calibration_note": row.calibration_note,
                "note": row.note,
                "source": "calibrated" if row.calibrated else "manual",
            }
        )
    else:
        data.update({"calibrated": False, "calibrated_at": None, "calibration_note": "", "note": "", "source": "default"})
    return data


def ensure_row(db: Session, site_id: int) -> ForecastParameter:
    row = db.scalars(
        select(ForecastParameter).where(ForecastParameter.site_id == site_id)
    ).first()
    if row is None:
        row = ForecastParameter(site_id=site_id, **DEFAULTS)
        db.add(row)
        db.flush()
    return row


def hourly_areal(
    db: Session,
    site_id: int,
    hours: int,
    *,
    now: datetime | None = None,
) -> list[tuple[datetime, float]]:
    """逐小时面雨量（各雨量站算术平均，站点缺测时只用有数据的站）。"""
    now = (now or platform_now()).replace(minute=0, second=0, microsecond=0)
    cutoff = now - timedelta(hours=max(1, hours))
    stations = list(
        db.scalars(
            select(Station).where(Station.site_id == site_id, Station.metric == "rainfall")
        ).all()
    )
    if not stations:
        return []
    rows = db.execute(
        select(Measurement.station_id, Measurement.ts, Measurement.value)
        .where(
            Measurement.site_id == site_id,
            Measurement.station_id.in_([station.id for station in stations]),
            Measurement.metric == "rainfall",
            Measurement.quality == "ok",
            Measurement.ts >= cutoff,
        )
        .order_by(Measurement.ts)
    ).all()
    buckets: dict[datetime, dict[int, float]] = defaultdict(dict)
    for station_id, ts, value in rows:
        hour = ts.replace(minute=0, second=0, microsecond=0)
        buckets[hour][station_id] = buckets[hour].get(station_id, 0.0) + max(0.0, float(value))
    series = []
    cursor = cutoff.replace(minute=0, second=0, microsecond=0)
    while cursor <= now:
        station_values = buckets.get(cursor) or {}
        mean = sum(station_values.values()) / len(station_values) if station_values else 0.0
        series.append((cursor, round(mean, 3)))
        cursor += timedelta(hours=1)
    return series


def antecedent_precipitation(
    db: Session,
    site: Site,
    params: dict,
    *,
    now: datetime | None = None,
    days: int = 30,
) -> dict:
    """前期影响雨量 Pa：Pa_t = min(Pa_max, K × (Pa_{t-1} + P_{t-1}))。"""
    series = hourly_areal(db, site.id, days * 24, now=now)
    pa = 0.0
    total = 0.0
    k = max(0.0, min(1.0, float(params.get("pa_decay_k") or 0.9)))
    pa_max = max(1.0, float(params.get("pa_max_mm") or 60.0))
    for _, rain in series:
        total += rain
        pa = min(pa_max, k * (pa + rain))
    return {
        "pa_mm": round(pa, 1),
        "rain_total_mm": round(total, 1),
        "hours": len(series),
        "pa_max_mm": pa_max,
        "pa_decay_k": k,
    }


def scs_cumulative_runoff(p_cum: float, pa_mm: float, params: dict) -> float:
    """SCS-CN 累计净雨；Pa 越大，初损按经验折减。"""
    cn = max(30.0, min(98.0, float(params.get("curve_number") or 75)))
    storage = 25400.0 / cn - 254.0
    pa_max = max(1.0, float(params.get("pa_max_mm") or 60.0))
    wetness = max(0.0, min(1.0, pa_mm / pa_max))
    storage_eff = max(0.35 * storage, storage * (1.0 - 0.5 * wetness))
    ia_ratio = max(0.0, min(0.5, float(params.get("initial_abstraction_ratio") or 0.2)))
    initial_abstraction = ia_ratio * storage_eff
    if p_cum <= initial_abstraction:
        return 0.0
    return (p_cum - initial_abstraction) ** 2 / (p_cum - initial_abstraction + storage_eff)


def runoff_series(profile: list[float], params: dict, pa_mm: float) -> list[float]:
    """把逐小时雨量转成逐小时净雨（mm）。"""
    if params.get("model") != "scs_cn":
        coeff = max(0.0, min(1.0, float(params.get("runoff_coeff") or 0.55)))
        return [round(max(0.0, rain) * coeff, 4) for rain in profile]
    result = []
    cumulative = 0.0
    previous_runoff = 0.0
    for rain in profile:
        cumulative += max(0.0, rain)
        current = scs_cumulative_runoff(cumulative, pa_mm, params)
        result.append(round(max(0.0, current - previous_runoff), 4))
        previous_runoff = current
    return result


def rain_capacity_mm(remaining_storage_wan_m3: float, site: Site, params: dict, pa_mm: float) -> float | None:
    """给定剩余调蓄库容，反算还能承受多少毫米降雨。

    线性模型直接按径流系数换算；SCS-CN 用二分法反解累计净雨，Pa 计入初损折减。
    """
    catchment = site.catchment_area_km2 or 0.0
    if catchment <= 0:
        return None
    if remaining_storage_wan_m3 <= 0:
        return 0.0
    target_runoff_mm = remaining_storage_wan_m3 * 10_000 / (catchment * 1000)
    if params.get("model") != "scs_cn":
        coeff = max(0.01, float(params.get("runoff_coeff") or 0.55))
        return target_runoff_mm / coeff
    low, high = 0.0, 2000.0
    if scs_cumulative_runoff(high, pa_mm, params) < target_runoff_mm:
        return None
    for _ in range(40):
        mid = (low + high) / 2
        if scs_cumulative_runoff(mid, pa_mm, params) < target_runoff_mm:
            low = mid
        else:
            high = mid
    return high


def _daily_balance(db: Session, site: Site, days: int, now: datetime) -> list[dict]:
    cutoff = now - timedelta(days=days)
    station = db.scalars(
        select(Station)
        .where(Station.site_id == site.id, Station.metric == "water_level")
        .order_by(Station.id)
    ).first()
    curve = capacity.curve_for_site(db, site.id)
    if station is None or curve is None:
        return []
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
    if len(rows) < 10:
        return []

    rain_hourly = hourly_areal(db, site.id, days * 24, now=now)
    rain_daily: dict = defaultdict(float)
    for ts, mm in rain_hourly:
        rain_daily[ts.date()] += mm

    flow_station = db.scalars(
        select(Station)
        .where(Station.site_id == site.id, Station.metric == "flow")
        .order_by(Station.id)
    ).first()
    flow_daily: dict = defaultdict(list)
    if flow_station is not None:
        flow_rows = db.execute(
            select(Measurement.ts, Measurement.value)
            .where(
                Measurement.site_id == site.id,
                Measurement.station_id == flow_station.id,
                Measurement.metric == "flow",
                Measurement.quality == "ok",
                Measurement.ts >= cutoff,
            )
        ).all()
        for ts, value in flow_rows:
            flow_daily[ts.date()].append(float(value))

    day_levels: dict = defaultdict(list)
    for ts, value in rows:
        day_levels[ts.date()].append(float(value))

    curves = rating.curves_for_site(db, site.id)
    openings = rating.gate_openings(db, site.id) if curves else {}
    result = []
    for day in sorted(day_levels):
        values = day_levels[day]
        if len(values) < 2:
            continue
        first_level, last_level = values[0], values[-1]
        first_storage = capacity.storage_at(curve, first_level)
        last_storage = capacity.storage_at(curve, last_level)
        if first_storage is None or last_storage is None:
            continue
        mid_level = (first_level + last_level) / 2
        if flow_daily.get(day):
            outflow = sum(flow_daily[day]) / len(flow_daily[day])
        elif curves:
            outflow = rating.outflow_at(curves, openings, mid_level)[0]
        else:
            continue
        delta_volume = (last_storage - first_storage) * 10_000
        inflow_volume = delta_volume + outflow * 86400
        result.append(
            {
                "date": day.isoformat(),
                "rain_mm": round(rain_daily.get(day, 0.0), 2),
                "level_change_m": round(last_level - first_level, 3),
                "outflow_m3s": round(outflow, 3),
                "inflow_m3": round(inflow_volume, 1),
            }
        )
    return result


def _metrics(observed: list[float], predicted: list[float]) -> dict:
    count = len(observed)
    errors = [pred - obs for obs, pred in zip(observed, predicted)]
    mean = sum(observed) / count
    sse = sum(error ** 2 for error in errors)
    sst = sum((obs - mean) ** 2 for obs in observed)
    mean_error = sum(errors) / count
    var_obs = sum((obs - mean) ** 2 for obs in observed)
    var_pred = sum((pred - sum(predicted) / count) ** 2 for pred in predicted)
    covariance = sum((obs - mean) * (pred - sum(predicted) / count) for obs, pred in zip(observed, predicted))
    correlation = covariance / math.sqrt(var_obs * var_pred) if var_obs > 0 and var_pred > 0 else 0.0
    return {
        "rmse_mm": round((sse / count) ** 0.5, 2),
        "mae_mm": round(sum(abs(error) for error in errors) / count, 2),
        "bias_mm": round(mean_error, 2),
        "nse": round(1 - sse / sst, 3) if sst > 0 else None,
        "r2": round(correlation ** 2, 3),
    }


def calibrate(
    db: Session,
    site: Site,
    *,
    days: int = 90,
    model: str | None = None,
    now: datetime | None = None,
) -> dict:
    """用历史日水量平衡率定产汇流参数；返回候选参数与拟合指标，不自动写库。"""
    days = max(14, min(365, days))
    now = now or platform_now()
    daily = _daily_balance(db, site, days, now)
    catchment = site.catchment_area_km2 or 0.0
    if catchment <= 0:
        return {"available": False, "reason": "缺少集雨面积，无法把水量换算成径流深", "days": days}
    samples = [row for row in daily if row["rain_mm"] >= 3.0 and row["inflow_m3"] > 0]
    if len(samples) < 5:
        return {
            "available": False,
            "reason": f"有效降雨日不足（{len(samples)} 天，至少 5 天），暂不能率定",
            "days": days,
            "daily_samples": len(daily),
        }

    dry = [row["inflow_m3"] / 86400 for row in daily if row["rain_mm"] < 1.0 and row["inflow_m3"] > 0]
    baseflow = max(0.0, min(50.0, median(dry))) if dry else 0.0
    observed = [
        max(0.0, (row["inflow_m3"] - baseflow * 86400) / (catchment * 1000))
        for row in samples
    ]
    rain = [row["rain_mm"] for row in samples]
    pa_max = 60.0

    daily_sorted = sorted(daily, key=lambda row: row["date"])
    position = {row["date"]: index for index, row in enumerate(daily_sorted)}

    def pa_before(date_str: str, k: float) -> float:
        pa = 0.0
        for row in daily_sorted[: position[date_str]]:
            pa = min(pa_max, k * (pa + row["rain_mm"]))
        return pa

    requested = model or "linear"
    candidates = []
    if requested == "linear":
        total_rain = sum(rain)
        coeff = max(0.05, min(0.95, sum(observed) / total_rain if total_rain > 0 else 0.55))
        predicted = [round(coeff * value, 2) for value in rain]
        candidates.append(
            {
                "model": "linear",
                "runoff_coeff": round(coeff, 3),
                "baseflow_m3s": round(baseflow, 3),
                "predicted": predicted,
            }
        )
    else:
        best = None
        for cn in range(50, 100, 5):
            for ia_ratio in (0.1, 0.15, 0.2, 0.25, 0.3):
                for k in (0.85, 0.9, 0.95):
                    params = {
                        "model": "scs_cn",
                        "curve_number": cn,
                        "initial_abstraction_ratio": ia_ratio,
                        "pa_max_mm": pa_max,
                        "pa_decay_k": k,
                        "baseflow_m3s": baseflow,
                    }
                    predicted = [
                        round(
                            scs_cumulative_runoff(
                                row["rain_mm"], pa_before(row["date"], k), params
                            ),
                            2,
                        )
                        for row in samples
                    ]
                    sse = sum((pred - obs) ** 2 for pred, obs in zip(predicted, observed))
                    if best is None or sse < best["sse"]:
                        best = {
                            "sse": sse,
                            "model": "scs_cn",
                            "curve_number": cn,
                            "initial_abstraction_ratio": ia_ratio,
                            "pa_max_mm": pa_max,
                            "pa_decay_k": k,
                            "baseflow_m3s": round(baseflow, 3),
                            "predicted": predicted,
                        }
        if best is not None:
            best.pop("sse", None)
            candidates.append(best)

    if not candidates:
        return {"available": False, "reason": "没有可用的率定结果", "days": days}
    candidate = candidates[0]
    predicted = candidate.pop("predicted")
    metrics = _metrics(observed, predicted)
    return {
        "available": True,
        "days": days,
        "samples": len(samples),
        "daily_samples": len(daily),
        "rain_total_mm": round(sum(rain), 1),
        "observed_runoff_mm": round(sum(observed), 1),
        "predicted_runoff_mm": round(sum(predicted), 1),
        "baseflow_m3s": round(baseflow, 3),
        "candidate": candidate,
        "metrics": metrics,
        "note": NOTE,
    }
