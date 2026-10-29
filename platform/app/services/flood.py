"""下游洪水演进简化模型。

不求解二维水动力方程。做法是：把坝下泄流量当作恒定入流，按河道断面用
曼宁公式求正常水深，用运动波波速 c = (5/3)·v 沿程积分得到洪峰到达时间，
洪峰流量按指数沿程衰减，得到各断面的峰值水深与到达时间。

三维端拿到的是“断面里程 + 到坝距离 + 到达时间 + 峰值水深”，再叠到本地示意
地形上求淹没范围。断面参数没有实测资料时用明示的示意默认值，结果全部标注
simulated，不用于转移安置、预警发布或调度决策。
"""

from __future__ import annotations

import math
from dataclasses import dataclass

from sqlalchemy.orm import Session

from ..models import Site
from . import forecast, rating

NOTE = (
    "简化运动波演进：只算洪峰到达时间与沿程衰减，不求解二维水动力、"
    "不模拟溃坝与卡口壅水；断面参数未率定时为示意默认值。"
)
DECISION_NOTE = "结果不用于转移安置、预警发布或调度决策。"


@dataclass(frozen=True)
class ReachParams:
    """河道概化参数；未录入实测断面时使用这组示意默认值。"""

    length_m: float = 5000.0
    width_m: float = 45.0
    slope: float = 0.0016
    manning: float = 0.035
    sections: int = 12
    attenuation_m: float = 12000.0
    source: str = "default-illustrative"


def normal_depth(flow_m3s: float, params: ReachParams) -> float:
    """宽浅矩形断面的正常水深：h = (Q·n / (B·√S))^(3/5)。"""
    if flow_m3s <= 0:
        return 0.0
    denominator = params.width_m * math.sqrt(params.slope)
    if denominator <= 0:
        return 0.0
    return (flow_m3s * params.manning / denominator) ** 0.6


def velocity(flow_m3s: float, params: ReachParams) -> float:
    """曼宁流速 v = (1/n)·h^(2/3)·√S。"""
    depth = normal_depth(flow_m3s, params)
    if depth <= 0:
        return 0.0
    return (1.0 / params.manning) * depth ** (2.0 / 3.0) * math.sqrt(params.slope)


def _arrival_minutes(distance_m: float, flow_m3s: float, params: ReachParams) -> float:
    """按运动波波速 c = 5/3·v 积分到指定里程，超过 1 天按 1 天封顶。"""
    if distance_m <= 0:
        return 0.0
    speed = velocity(flow_m3s, params) * 5.0 / 3.0
    if speed <= 0:
        return 0.0
    return min(1440.0, distance_m / speed / 60.0)


def _release_flow(db: Session, site: Site, level: float, override: float | None) -> tuple[float, str, list[str]]:
    """演练流量：优先用显式给定值，其次用当前水位下的实际泄流能力。"""
    warnings: list[str] = []
    if override is not None and override > 0:
        return float(override), "manual", warnings
    curves = rating.curves_for_site(db, site.id)
    if not curves:
        return 0.0, "unconfigured", ["未配置水位—流量曲线，无法按当前水位给出泄流过程。"]

    result = rating.total_outflow(db, site.id, level)
    total = float(result.get("total_m3s") or 0.0)
    if total <= 0:
        return 0.0, "zero", ["当前水位与闸门开度下泄流量为 0，无法推进洪峰。"]
    if not all(curve.calibrated for curve in curves):
        warnings.append("水位—流量曲线未全部率定，泄流量按未率定曲线估算。")
    return total, "rating-curve", warnings


def build_flood(
    db: Session,
    site: Site,
    *,
    release_m3s: float | None = None,
    sections: int = 12,
    length_m: float = 5000.0,
) -> dict:
    """生成下游各断面的洪峰到达时间与水深，供三维端叠地形渲染。"""
    latest = forecast.latest_water(db, site.id)
    if latest is None:
        return {
            "available": False,
            "reason": "缺少有效库水位观测，无法确定泄流边界。",
            "model": "simplified-kinematic-v1",
            "simulated": True,
            "note": NOTE,
            "decision_note": DECISION_NOTE,
        }
    _, level = latest
    flow, flow_source, warnings = _release_flow(db, site, float(level), release_m3s)
    if flow <= 0:
        return {
            "available": False,
            "reason": warnings[0] if warnings else "泄流量为 0，无法推进洪峰。",
            "model": "simplified-kinematic-v1",
            "simulated": True,
            "note": NOTE,
            "decision_note": DECISION_NOTE,
            "level_m": round(float(level), 3),
        }

    section_count = max(2, min(int(sections), 40))
    params = ReachParams(length_m=max(500.0, min(float(length_m), 30000.0)), sections=section_count)
    step_m = params.length_m / (section_count - 1)
    peak_depth = normal_depth(flow, params)
    wave_speed = velocity(flow, params) * 5.0 / 3.0
    rows = []
    for index in range(section_count):
        distance = step_m * index
        attenuated = flow * math.exp(-distance / params.attenuation_m)
        depth = normal_depth(attenuated, params)
        rows.append(
            {
                "index": index,
                "distance_m": round(distance, 1),
                "arrival_min": round(_arrival_minutes(distance, flow, params), 1),
                "peak_flow_m3s": round(attenuated, 2),
                "peak_depth_m": round(depth, 3),
                "bed_elevation_m": round(
                    # 河底高程只在给定起点时才有意义；平台没有下游断面高程台账，
                    # 所以这里不臆造绝对值，交给三维端按本地地形叠加。
                    0.0,
                    3,
                ),
            }
        )

    warnings.append("断面参数为示意默认值（河宽 45 m、比降 1.6‰、曼宁 0.035），现场应改用实测断面与率定参数。")
    return {
        "available": True,
        "model": "simplified-kinematic-v1",
        "simulated": True,
        "site": {"id": site.id, "name": site.name},
        "level_m": round(float(level), 3),
        "release_m3s": round(flow, 2),
        "release_source": flow_source,
        "params": {
            "length_m": params.length_m,
            "width_m": params.width_m,
            "slope": params.slope,
            "manning": params.manning,
            "sections": section_count,
            "attenuation_m": params.attenuation_m,
            "source": params.source,
        },
        "peak_depth_m": round(peak_depth, 3),
        "wave_speed_mps": round(wave_speed, 3),
        "sections": rows,
        "summary": {
            "peak_depth_m": round(peak_depth, 3),
            "arrival_at_end_min": rows[-1]["arrival_min"],
            "front_speed_kmh": round(wave_speed * 3.6, 2),
            "reach_km": round(params.length_m / 1000.0, 2),
        },
        "warnings": warnings,
        "note": NOTE,
        "decision_note": DECISION_NOTE,
    }
