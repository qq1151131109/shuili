"""闸门闭环控制沙盘。

在平台内做一次“目标水位 → 闸门开度 → 水位响应”的推演：按分钟推进水量平衡，
闭环模式用比例积分控制器调节开度，定开度模式只验证固定开度的水位过程。

边界与限制：
- 只复用平台已有的库容曲线与水位—流量曲线；缺曲线时明确不可用，不用假参数顶上。
- 入库流量优先用实测反推值，取不到时按当前出库平衡处理并提示。
- 不模拟闸门水力细节、机组、下游演进与调度规则；不生成指令、不写库、不下发。
"""

from __future__ import annotations

import math

from sqlalchemy.orm import Session

from ..models import Site
from . import balance, capacity, forecast, rating

NOTE = (
    "沙盘按分钟推进水量平衡并做比例积分控制，未模拟闸门水力特性、下游演进与调度规则；"
    "不生成指令、不写库、不下发，结果不得作为调度依据。"
)
KP = 40.0  # %/m
KI = 0.6  # %/(m·min)
MAX_RATE = 8.0  # %/min，模拟启闭机调节速率上限


def _current_opening(db: Session, site_id: int) -> tuple[float, str]:
    openings = rating.gate_openings(db, site_id)
    if not openings:
        return 0.0, "missing"
    values = list(openings.values())
    return sum(values) / len(values), "measured"


def _inflow(db: Session, site: Site, override: float | None) -> tuple[float, str, list[str]]:
    warnings: list[str] = []
    if override is not None and override >= 0:
        return float(override), "manual", warnings
    result = balance.reverse_inflow(db, site, hours=6)
    if not result.get("available"):
        warnings.append("近 6 小时水位不足以反推入库流量，按当前出库平衡处理（入库=出库）。")
        return math.nan, "steady-assumption", warnings
    samples = sorted(
        float(point["inflow_m3s"])
        for point in result.get("points", [])
        if not point.get("suspect") and point.get("inflow_m3s") is not None
    )
    # 取中位数而不是最新值：演示库和现场都可能出现单点跳变，最新值容易把沙盘起点带偏。
    inflow = samples[len(samples) // 2] if samples else float(result["summary"]["mean_inflow_m3s"])
    if result.get("suspect_intervals"):
        warnings.append("入库反推剔除了水位跳变区间，入库过程可能偏平滑。")
    if inflow <= 0:
        # 水位变化解释不了出库，反推不出正的入库流量。以前这里 max(0, …) 直接补零，
        # 面板上就成了「入库 0 m³/s」的假真值；改成退回平稳假设并说明原因。
        warnings.append(
            "反推入库流量不为正（近 6 小时水位变化解释不了当前出库），改按「入库=出库」的平稳假设推演；"
            "请核对库容曲线、泄流曲线与水位观测是否匹配。"
        )
        return math.nan, "steady-assumption-zero", warnings
    return inflow, "water-balance-median", warnings


def rehearse(
    db: Session,
    site: Site,
    *,
    target_level: float,
    duration_min: int = 60,
    opening_pct: float | None = None,
    mode: str = "closed",
    inflow_m3s: float | None = None,
) -> dict:
    """跑一次控制沙盘；返回逐分钟过程与摘要。"""
    duration = max(5, min(int(duration_min), 360))
    latest = forecast.latest_water(db, site.id)
    if latest is None:
        return {
            "configured": False,
            "reason": "缺少有效库水位观测，无法开始沙盘演练。",
            "simulated": True,
            "dispatched": False,
            "note": NOTE,
        }
    _, raw_level = latest
    start_level = float(raw_level)
    curves = rating.curves_for_site(db, site.id)
    if not curves:
        return {
            "configured": False,
            "reason": "未配置水位—流量曲线，无法把闸门开度换算成泄流量。",
            "simulated": True,
            "dispatched": False,
            "note": NOTE,
        }

    curve = capacity.curve_for_site(db, site.id)
    surface_km2 = forecast.surface_area(site)
    current_opening, opening_source = _current_opening(db, site.id)
    commanded = float(opening_pct) if opening_pct is not None else current_opening
    commanded = max(0.0, min(100.0, commanded))
    gate_curves = [item for item in curves if item.gate_station_id is not None]

    def outflow(level: float, opening: float) -> float:
        if gate_curves:
            openings = {item.gate_station_id: opening for item in gate_curves}
            total = rating.outflow_at(curves, openings, level)[0]
            return max(0.0, float(total))
        # 没有绑定闸门的泄流曲线时，按开度比例折算，并在告警里说明。
        steady = sum(rating.flow_at(item, level) for item in curves)
        return max(0.0, steady * opening / 100.0)

    inflow, inflow_source, warnings = _inflow(db, site, inflow_m3s)
    if math.isnan(inflow):
        inflow = outflow(start_level, commanded)
    if not gate_curves:
        warnings.append("泄流曲线未绑定闸门测站，开度按比例折算，不能代表孔口/堰流实际特性。")
    if curve is None:
        warnings.append("未配置库容曲线，水位变化按库面面积估算，高水位段误差更大。")
    if not all(item.calibrated for item in curves):
        warnings.append("水位—流量曲线未全部率定，泄流量按未率定曲线估算。")

    dead_level = site.dead_level if site.dead_level is not None else start_level - 15.0
    flood_limit = site.flood_limit_level
    crest = site.crest_elevation

    level = start_level
    storage_wan = capacity.storage_at(curve, level)
    opening = commanded if mode == "fixed" else current_opening
    integral = 0.0
    steps: list[dict] = []
    reached_at: float | None = None
    total_released = 0.0
    peak_level = level
    min_level = level

    for minute in range(1, duration + 1):
        if mode == "closed":
            # 正误差 = 水位高于目标 → 开大闸门泄流；积分项消除稳态偏差。
            error = level - float(target_level)
            integral += error
            desired = commanded + KP * error + KI * integral
            delta = max(-MAX_RATE, min(MAX_RATE, desired - opening))
            opening = max(0.0, min(100.0, opening + delta))
        released = outflow(level, opening) * 60.0
        total_released += released
        net = (inflow - released / 60.0) * 60.0
        if storage_wan is not None:
            next_storage = max(0.0, float(storage_wan) + net / 10_000.0)
            next_level = capacity.level_for_storage(curve, next_storage)
            if next_level is None:
                next_level = level + net / (surface_km2 * 1e6)
            storage_wan = next_storage
        else:
            next_level = level + net / (surface_km2 * 1e6)
        if next_level < dead_level:
            next_level = dead_level
        level = next_level
        peak_level = max(peak_level, level)
        min_level = min(min_level, level)
        if reached_at is None and abs(level - float(target_level)) <= 0.05:
            reached_at = float(minute)
        steps.append(
            {
                "t_min": minute,
                "level_m": round(level, 3),
                "opening_pct": round(opening, 1),
                "outflow_m3s": round(released / 60.0, 2),
                "inflow_m3s": round(inflow, 2),
                "net_m3s": round(inflow - released / 60.0, 2),
            }
        )
        if level <= dead_level + 1e-6 and inflow <= released / 60.0:
            warnings.append(f"第 {minute} 分钟已到死水位 {dead_level:.2f} m，推演提前结束。")
            break

    over_limit = flood_limit is not None and peak_level > float(flood_limit)
    if over_limit:
        warnings.append(f"推演峰值 {peak_level:.2f} m 超过汛限水位 {flood_limit:.2f} m。")
    if crest is not None and peak_level > float(crest):
        warnings.append(f"推演峰值 {peak_level:.2f} m 超过坝顶高程 {crest:.2f} m，该情形已超出正常调度范围。")
    max_outflow = outflow(start_level, 100.0)
    saturated = any(step["opening_pct"] >= 99.5 for step in steps)
    if saturated and level > start_level:
        warnings.append(
            f"开度已到 100%，当前水位下最大泄流能力约 {max_outflow:.1f} m³/s，"
            f"仍小于入库 {inflow:.1f} m³/s，水位继续上涨；该情形需要上游拦蓄或加大泄流通道。"
        )
    elif saturated:
        warnings.append(f"开度已到 100%，推演期间闸门处于全开状态（当前水位最大泄流能力约 {max_outflow:.1f} m³/s）。")

    return {
        "configured": True,
        "simulated": True,
        "dispatched": False,
        "command_id": None,
        "model": "simplified-pi-control-v1",
        "site": {"id": site.id, "name": site.name},
        "scenario": {
            "mode": "closed" if mode == "closed" else "fixed",
            "target_level_m": round(float(target_level), 3),
            "duration_min": duration,
            "command_opening_pct": round(commanded, 1),
            "start_opening_pct": round(current_opening, 1),
            "opening_source": opening_source,
            "initial_level_m": round(start_level, 3),
            "inflow_m3s": round(inflow, 2),
            "inflow_source": inflow_source,
            "max_outflow_m3s": round(max_outflow, 2),
            "storage_model": "库容曲线" if curve is not None else "库面面积估算",
            "controller": {"kp": KP, "ki": KI, "max_rate_pct_per_min": MAX_RATE} if mode == "closed" else None,
        },
        "steps": steps,
        "summary": {
            "final_level_m": steps[-1]["level_m"] if steps else round(start_level, 3),
            "peak_level_m": round(peak_level, 3),
            "min_level_m": round(min_level, 3),
            "level_change_m": round(level - start_level, 3),
            "reached_target_min": reached_at,
            "total_released_wan_m3": round(total_released / 10_000.0, 2),
            "over_flood_limit": over_limit,
        },
        "warnings": warnings,
        "note": NOTE,
        "decision_note": "沙盘演练不生成调度指令，不下发闸门，不作为调度依据。",
    }
