"""水位—流量关系：幂函数拟合、多闸孔组合与涨落修正。

Q = a × (H - h0)^b。率定用实测（水位, 流量）点，在 h0 候选上做对数线性回归，
取 R² 最高者。多闸孔按各自曲线求和，再按闸门开度/参考开度折算。

涨落修正是经验项：Q_unsteady = Q_steady × (1 + 0.15·dH/dt)，限幅 0.7~1.3；
它只用于运行参考，不能替代规范中的涨落影响改正。
"""

from __future__ import annotations

import math
from datetime import datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import platform_now
from ..models import DischargeCurve, Measurement, Station


def flow_at(curve: DischargeCurve, level: float) -> float:
    depth = level - curve.h0
    if depth <= 0 or curve.a <= 0 or curve.b <= 0:
        return 0.0
    return curve.a * depth ** curve.b


def curves_for_site(db: Session, site_id: int) -> list[DischargeCurve]:
    return list(
        db.scalars(
            select(DischargeCurve)
            .where(DischargeCurve.site_id == site_id)
            .order_by(DischargeCurve.id)
        ).all()
    )


def gate_openings_with_status(
    db: Session,
    site_id: int,
    at: datetime | None = None,
    *,
    fresh_hours: float = 3,
    fallback_hours: float = 24 * 7,
) -> tuple[dict[int, float], dict[int, str]]:
    """各闸门最近有效开度及其新鲜度。

    返回 (openings, status)：status 取值 fresh（3 小时内）、stale（超过 3 小时但一周内）。
    完全没有记录的闸门不进入 openings，由调用方按“开度未知”处理并提示，不再静默按全开。
    """
    at = at or platform_now()
    rows = db.execute(
        select(Measurement.station_id, Measurement.ts, Measurement.value)
        .join(Station, Station.id == Measurement.station_id)
        .where(
            Measurement.site_id == site_id,
            Station.metric == "gate",
            Measurement.quality == "ok",
            Measurement.ts >= at - timedelta(hours=fallback_hours),
        )
        .order_by(Measurement.ts.desc())
    ).all()
    openings: dict[int, float] = {}
    latest_at: dict[int, datetime] = {}
    for station_id, ts, value in rows:
        if station_id in openings:
            continue
        openings[station_id] = float(value)
        latest_at[station_id] = ts
    status = {
        station_id: ("fresh" if ts >= at - timedelta(hours=fresh_hours) else "stale")
        for station_id, ts in latest_at.items()
    }
    return openings, status


def gate_openings(db: Session, site_id: int, at: datetime | None = None) -> dict[int, float]:
    """各闸门最近有效开度（一周内最近一条）；缺失的闸门不进入字典。"""
    openings, _status = gate_openings_with_status(db, site_id, at)
    return openings


def unsteady_factor(slope_m_per_h: float | None) -> float:
    if slope_m_per_h is None:
        return 1.0
    return max(0.7, min(1.3, 1.0 + 0.15 * slope_m_per_h))


def outflow_at(
    curves: list[DischargeCurve],
    openings: dict[int, float],
    level: float,
    slope_m_per_h: float | None = None,
) -> tuple[float, list[dict], float]:
    """按所有泄流曲线求和，返回 (总出库, 分孔明细, 涨落修正系数)。"""
    total = 0.0
    detail = []
    for curve in curves:
        steady = flow_at(curve, level)
        factor = 1.0
        if curve.gate_station_id is not None:
            opening = openings.get(curve.gate_station_id)
            reference = curve.opening_reference_pct or 100.0
            if opening is not None and reference > 0:
                factor = max(0.0, min(1.0, opening / reference))
        flow = steady * factor
        total += flow
        detail.append(
            {
                "curve_id": curve.id,
                "name": curve.name,
                "steady_m3s": round(steady, 3),
                "opening_factor": round(factor, 3),
                "flow_m3s": round(flow, 3),
            }
        )
    correction = unsteady_factor(slope_m_per_h)
    return total * correction, detail, correction


def total_outflow(
    db: Session,
    site_id: int,
    level: float,
    slope_m_per_h: float | None = None,
    at: datetime | None = None,
) -> dict:
    curves = curves_for_site(db, site_id)
    if not curves:
        return {
            "available": False,
            "total_m3s": 0.0,
            "curves": [],
            "unsteady_factor": unsteady_factor(slope_m_per_h),
            "reason": "未配置水位—流量曲线",
        }
    openings = gate_openings(db, site_id, at=at)
    total, detail, correction = outflow_at(curves, openings, level, slope_m_per_h)
    return {
        "available": True,
        "total_m3s": round(total, 3),
        "curves": detail,
        "unsteady_factor": round(correction, 3),
        "gate_openings": {str(key): round(value, 1) for key, value in openings.items()},
    }


def _log_regression(xs: list[float], ys: list[float]) -> tuple[float, float]:
    """最小二乘拟合 y = intercept + slope·x，返回 (slope, intercept)。"""
    count = len(xs)
    mean_x = sum(xs) / count
    mean_y = sum(ys) / count
    denominator = sum((x - mean_x) ** 2 for x in xs)
    if denominator <= 0:
        return 0.0, mean_y
    slope = sum((x - mean_x) * (y - mean_y) for x, y in zip(xs, ys)) / denominator
    return slope, mean_y - slope * mean_x


def _r2(observed: list[float], predicted: list[float]) -> float:
    mean = sum(observed) / len(observed)
    sse = sum((obs - pred) ** 2 for obs, pred in zip(observed, predicted))
    sst = sum((obs - mean) ** 2 for obs in observed)
    return 1.0 if sst == 0 else max(-1.0, 1.0 - sse / sst)


def fit_power_curve(
    pairs: list[dict],
    *,
    h0_hint: float | None = None,
    min_points: int = 4,
) -> dict:
    """用实测（水位, 流量）点拟合 Q=a(H-h0)^b。

    h0 在最低实测水位以下做候选搜索；b 限制在 0.2~5，保证物理上单调。
    """
    cleaned: list[tuple[float, float]] = []
    for item in pairs:
        try:
            level = float(item["level"])
            flow = float(item["flow"])
        except (KeyError, TypeError, ValueError):
            continue
        if flow > 0:
            cleaned.append((level, flow))
    cleaned.sort()
    if len(cleaned) < min_points or len({round(level, 4) for level, _ in cleaned}) < 3:
        return {
            "available": False,
            "reason": f"率定至少需要 {min_points} 个有效点（流量>0）且不少于 3 个不同水位",
            "samples": len(cleaned),
        }

    observed = [flow for _, flow in cleaned]
    levels = [level for level, _ in cleaned]
    lowest = min(levels)
    candidates = []
    if h0_hint is not None:
        candidates.append(float(h0_hint))
    step = 0.05
    value = lowest - 0.05
    while value >= lowest - 3.0:
        candidates.append(round(value, 4))
        value -= step
    best = None
    for h0 in candidates:
        depths = [level - h0 for level in levels]
        if any(depth <= 0 for depth in depths):
            continue
        xs = [math.log(depth) for depth in depths]
        ys = [math.log(flow) for flow in observed]
        b, intercept = _log_regression(xs, ys)
        if not (0.2 <= b <= 5):
            continue
        a = math.exp(intercept)
        predicted = [a * depth ** b for depth in depths]
        r2 = _r2(observed, predicted)
        if best is None or r2 > best["r2"]:
            best = {
                "h0": round(h0, 4),
                "a": round(a, 6),
                "b": round(b, 4),
                "r2": round(r2, 4),
                "predicted": predicted,
            }
    if best is None:
        return {"available": False, "reason": "没有满足单调条件的拟合结果", "samples": len(cleaned)}

    predicted = best.pop("predicted")
    residuals = [round(obs - pred, 3) for obs, pred in zip(observed, predicted)]
    return {
        "available": True,
        "samples": len(cleaned),
        "h0": best["h0"],
        "a": best["a"],
        "b": best["b"],
        "r2": best["r2"],
        "rmse_m3s": round(
            (sum((obs - pred) ** 2 for obs, pred in zip(observed, predicted)) / len(observed)) ** 0.5,
            3,
        ),
        "points": [
            {
                "level": round(level, 3),
                "flow": round(flow, 3),
                "predicted": round(pred, 3),
                "residual": residual,
            }
            for (level, flow), pred, residual in zip(cleaned, predicted, residuals)
        ],
        "note": "幂函数拟合，h0 在最低实测水位以下搜索；样本少或水位变幅小时只作参考。",
    }
