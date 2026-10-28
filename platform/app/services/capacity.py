"""水位—库容曲线：插值、反查、纳雨能力与演示曲线。

曲线由业主资料或实测断面录入；未录入时，水量平衡回退到“库面面积 × 水位差”的概化算法。
平台不伪造曲线，也不把演示曲线当成实测成果。
"""

from __future__ import annotations

import math

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import CapacityCurve, Site


def curve_for_site(db: Session, site_id: int) -> CapacityCurve | None:
    return db.scalars(select(CapacityCurve).where(CapacityCurve.site_id == site_id)).first()


def normalized_points(points: list[dict] | None) -> list[tuple[float, float]]:
    """清洗并排序曲线点；忽略非数值、负库容和重复水位。"""
    cleaned: list[tuple[float, float]] = []
    for point in points or []:
        try:
            level = float(point["level"])
            storage = float(point["storage_wan_m3"])
        except (KeyError, TypeError, ValueError):
            continue
        if not (math.isfinite(level) and math.isfinite(storage)) or storage < 0:
            continue
        cleaned.append((level, storage))
    cleaned.sort()
    result: list[tuple[float, float]] = []
    for level, storage in cleaned:
        if result and abs(level - result[-1][0]) < 1e-9:
            result[-1] = (level, storage)
        else:
            result.append((level, storage))
    return result


def _segment_slope(points: list[tuple[float, float]], index: int) -> float | None:
    """返回相邻两点的 dV/dH（万 m³ / m）；水位相同则无斜率。"""
    level_a, storage_a = points[index]
    level_b, storage_b = points[index + 1]
    if level_b == level_a:
        return None
    return (storage_b - storage_a) / (level_b - level_a)


def curve_level_range(curve: CapacityCurve | None) -> tuple[float, float] | None:
    if curve is None:
        return None
    points = normalized_points(curve.points)
    if len(points) < 2:
        return None
    return points[0][0], points[-1][0]


def extrapolation_warning(curve: CapacityCurve | None, level: float) -> str | None:
    """水位超出库容曲线范围时给出明确提示；范围内返回 None。"""
    span = curve_level_range(curve)
    if span is None:
        return None
    low, high = span
    if level > high + 1e-9:
        return (
            f"当前水位 {level:.2f} m 高于库容曲线最高点 {high:.2f} m，"
            "蓄量已按曲线顶部斜率外推，高水位段误差会明显放大。"
        )
    if level < low - 1e-9:
        return (
            f"当前水位 {level:.2f} m 低于库容曲线最低点 {low:.2f} m，"
            "蓄量已按曲线底部斜率外推，死水位以下结果仅供参考。"
        )
    return None


def storage_at(curve: CapacityCurve | None, level: float) -> float | None:
    """水位 → 蓄水量（万 m³）。

    曲线范围外按端点相邻段的斜率线性外推，而不是直接取端点值：
    取端点会把汛限以上的水位“拉回”曲线顶点，削平洪峰。底部外推不低于 0。
    """
    if curve is None:
        return None
    points = normalized_points(curve.points)
    if len(points) < 2:
        return None
    if level <= points[0][0]:
        slope = _segment_slope(points, 0)
        if slope is None or slope <= 0:
            return points[0][1]
        return max(0.0, points[0][1] + slope * (level - points[0][0]))
    if level >= points[-1][0]:
        slope = _segment_slope(points, len(points) - 2)
        if slope is None or slope <= 0:
            return points[-1][1]
        return points[-1][1] + slope * (level - points[-1][0])
    for (level_a, storage_a), (level_b, storage_b) in zip(points, points[1:]):
        if level_a <= level <= level_b:
            if level_b == level_a:
                return storage_b
            return storage_a + (storage_b - storage_a) * (level - level_a) / (level_b - level_a)
    return None


def level_for_storage(curve: CapacityCurve | None, storage: float) -> float | None:
    """蓄水量（万 m³） → 水位。

    曲线范围外按端点相邻段斜率线性外推，避免把超曲线蓄量压回曲线顶点水位。
    """
    if curve is None:
        return None
    points = normalized_points(curve.points)
    if len(points) < 2:
        return None
    if storage <= points[0][1]:
        slope = _segment_slope(points, 0)
        if slope is None or slope <= 0:
            return points[0][0]
        return points[0][0] - (points[0][1] - storage) / slope
    if storage >= points[-1][1]:
        slope = _segment_slope(points, len(points) - 2)
        if slope is None or slope <= 0:
            return points[-1][0]
        return points[-1][0] + (storage - points[-1][1]) / slope
    for (level_a, storage_a), (level_b, storage_b) in zip(points, points[1:]):
        if storage_a <= storage <= storage_b:
            if storage_b == storage_a:
                return level_b
            return level_a + (level_b - level_a) * (storage - storage_a) / (storage_b - storage_a)
    return None


def demo_points(site: Site) -> list[dict]:
    """按总库容、库面面积与特征水位概化一条演示曲线。

    正常蓄水位以下用幂函数满足 V(正常蓄水位)=总库容，并让正常蓄水位附近的
    dV/dH 接近库面面积；正常蓄水位以上按库面面积线性外推。
    """
    dead = site.dead_level if site.dead_level is not None else (site.flood_limit_level or 185.0) - 10
    normal = site.normal_level if site.normal_level is not None else (site.flood_limit_level or dead + 10)
    total = site.total_capacity if site.total_capacity else 1000.0
    area = site.surface_area_km2 if site.surface_area_km2 else 0.5
    span = max(1.0, normal - dead)
    exponent = max(0.2, min(3.0, area * 100 * span / total))
    points: list[dict] = []
    steps = max(2, int(round(span * 2)))
    for index in range(steps + 1):
        level = dead + span * index / steps
        storage = total * ((level - dead) / span) ** exponent
        points.append({"level": round(level, 2), "storage_wan_m3": round(storage, 1)})
    crest = site.crest_elevation if site.crest_elevation is not None else normal
    level = normal
    storage = total
    while level + 0.5 <= crest + 1e-9:
        level += 0.5
        storage += area * 100 * 0.5
        points.append({"level": round(level, 2), "storage_wan_m3": round(storage, 1)})
    return points


def seed_demo_capacity_curve(db: Session, site: Site) -> bool:
    """演示库没有曲线时补一条概化曲线；已有曲线（含人工录入）不覆盖。"""
    if curve_for_site(db, site.id) is not None:
        return False
    db.add(
        CapacityCurve(
            site_id=site.id,
            name="水位—库容曲线（演示概化）",
            points=demo_points(site),
            calibrated=False,
            source="demo",
            note="演示曲线：按总库容、库面面积与特征水位概化，不是实测断面成果。",
            updated_by="system",
        )
    )
    db.flush()
    return True


def rain_capacity(
    site: Site,
    curve: CapacityCurve | None,
    current_level: float,
    flood_limit: float,
    runoff_coeff: float,
) -> dict:
    """按库容曲线计算剩余调蓄和纳雨能力（mm）。"""
    current_storage = storage_at(curve, current_level)
    flood_storage = storage_at(curve, flood_limit)
    if current_storage is None or flood_storage is None:
        return {"available": False, "reason": "未录入库容曲线"}
    remaining = max(0.0, flood_storage - current_storage)
    catchment = site.catchment_area_km2 or 0.0
    if catchment <= 0 or runoff_coeff <= 0:
        return {
            "available": True,
            "current_storage_wan_m3": round(current_storage, 1),
            "flood_storage_wan_m3": round(flood_storage, 1),
            "remaining_storage_wan_m3": round(remaining, 1),
            "capacity_mm": None,
            "reason": "缺少集雨面积或径流系数，只能给出剩余库容",
        }
    capacity_mm = remaining * 10_000 / (catchment * 1000 * runoff_coeff)
    return {
        "available": True,
        "current_storage_wan_m3": round(current_storage, 1),
        "flood_storage_wan_m3": round(flood_storage, 1),
        "remaining_storage_wan_m3": round(remaining, 1),
        "capacity_mm": round(capacity_mm, 1),
        "catchment_area_km2": catchment,
        "runoff_coeff": runoff_coeff,
    }
