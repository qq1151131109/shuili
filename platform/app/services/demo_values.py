"""演示数值生成：批量刷新脚本与运行时心跳共用同一套曲线。

只服务于演示库（SEED_DEMO=1）。生产库不会调用这里的函数。
"""

from __future__ import annotations

import math
import random

from ..models import Site

# 演示库固定的水库编码；心跳只刷新这些水库，避免误碰真实水库。
DEMO_SITE_CODES = {"QS001", "DEMO-LF", "DEMO-ST"}

OFFSETS = {
    "QS-WL-UP": (-0.006, 0.004),
    "QS-WL-DOWN": (0.005, -0.003),
    "QS-RG": (0.000, 0.002),
    "QS-RG-02": (0.004, 0.006),
    "QS-RG-03": (-0.005, -0.004),
    "QS-PZ-01": (-0.001, 0.001),
    "QS-PZ-02": (0.001, 0.001),
    "QS-GNSS-01": (0.000, 0.005),
    "QS-VIDEO-01": (0.002, 0.000),
    "QS-GATE-01": (0.003, 0.001),
    "QS-GATE-02": (0.0034, -0.0001),
    "QS-GATE-03": (0.0038, -0.0012),
    "QS-GATE-01-L": (0.0032, 0.0002),
    "QS-Q-OUT": (0.008, -0.006),
}


def is_demo_site(site: Site) -> bool:
    return site.code in DEMO_SITE_CODES or site.code.startswith("DEMO-")


def storm_intensity(ts) -> float:
    """历史降雨：每 7 天一次降雨过程，集中在 08:00–20:00，其余时段为 0。

    避免 30 天逐时随机降雨造成"月月大涝"的假象；过程日雨量约 40–60 mm。
    """
    if ts.toordinal() % 7 not in (2, 3):
        return 0.0
    hour = ts.hour + ts.minute / 60
    if not 8 <= hour < 20:
        return 0.0
    intensity = max(0.0, 1.6 * math.sin(math.pi * (hour - 8) / 12)) + random.uniform(-0.25, 0.25)
    return round(max(0.0, intensity), 1)


GNSS_MONITOR_CODES = {"QS-GNSS-01": 0.0, "QS-GNSS-02": 1.1, "QS-GNSS-03": 2.0}


def gnss_components(code: str, ts) -> dict[str, float] | None:
    """GNSS 监测点三分量（东/北/垂，mm）：确定性函数，心跳与回填结果一致。"""
    shift = GNSS_MONITOR_CODES.get(code)
    if shift is None:
        return None
    phase = 2 * math.pi * ((ts.hour + ts.minute / 60) / 24)
    return {
        "displacement_e": round(1.6 + 0.8 * math.sin(phase / 3 + shift), 3),
        "displacement_n": round(-0.9 + 0.5 * math.sin(phase / 4 + shift + 0.6), 3),
        "displacement_u": round(-1.2 + 0.6 * math.sin(phase / 5 + shift + 1.2), 3),
    }


def gnss_resultant(components: dict[str, float]) -> float:
    return round(
        math.sqrt(
            components["displacement_e"] ** 2
            + components["displacement_n"] ** 2
            + components["displacement_u"] ** 2
        ),
        3,
    )


def weir_head_m(ts) -> float:
    """演示量水堰堰上水头（m）：确定性函数，水位站与流量站口径一致。"""
    phase = 2 * math.pi * (ts.hour + ts.minute / 60) / 24
    return max(0.03, round(0.068 + 0.018 * math.sin(phase / 3 + 0.6), 4))


def value_for(code: str, ts, last: bool, history: bool = False) -> float | None:
    phase = 2 * math.pi * (ts.hour + ts.minute / 60) / 24
    # 30 天窗口里叠加一个缓变分量，避免历史水位只有日周期、看起来像复制粘贴
    slow = 0.55 * math.sin(2 * math.pi * (ts.toordinal() % 30) / 30) if history else 0.0
    if history and code in {"QS-RG", "QS-RG-02", "QS-RG-03"}:
        factor = {"QS-RG": 1.0, "QS-RG-02": 1.15, "QS-RG-03": 0.85}[code]
        return round(storm_intensity(ts) * factor, 1)
    if code == "QS-WL-UP":
        return 184.20 if last else round(183.95 + slow + 0.32 * math.sin(phase - 0.8) + 0.05 * math.sin(phase * 3), 3)
    if code == "QS-WL-DOWN":
        return round(167.25 + 0.12 * math.sin(phase + 0.4), 3)
    if code == "QS-RG":
        if last:
            return 0.0
        return 0.0 if random.random() < 0.9 else round(random.uniform(0.2, 2.4), 1)
    if code in {"QS-RG-02", "QS-RG-03"}:
        if last:
            return 0.0
        factor = 1.15 if code == "QS-RG-02" else 0.85
        return 0.0 if random.random() < 0.9 else round(random.uniform(0.2, 2.4) * factor, 1)
    if code == "QS-Q-OUT":
        return round(max(0.0, 2.2 + 1.1 * math.sin(phase / 3 + 0.4) + random.uniform(-0.15, 0.15)), 3)
    if code == "QS-PZ-01":
        return round(98.0 + 6.0 * math.sin(phase / 5) + random.uniform(-0.8, 0.8), 3)
    if code == "QS-PZ-02":
        return round(94.0 + 4.5 * math.sin(phase / 6) + random.uniform(-0.6, 0.6), 3)
    if code == "QS-PZ-03":
        return round(88.0 + 5.0 * math.sin(phase / 7) + random.uniform(-0.6, 0.6), 3)
    if code in GNSS_MONITOR_CODES:
        components = gnss_components(code, ts)
        return gnss_resultant(components) if components else None
    if code == "QS-SP-WL-01":
        return round(166.0 + weir_head_m(ts), 3)
    if code == "QS-SP-01":
        return round(1.4 * weir_head_m(ts) ** 2.5 * 1000, 2)
    if code == "QS-GATE-01":
        return round(32.0 + 8.0 * math.sin(phase / 4) + random.uniform(-1.0, 1.0), 3)
    if code == "QS-GATE-02":
        return round(32.0 + 8.0 * math.sin(phase / 4 + 0.35) + random.uniform(-1.0, 1.0), 3)
    if code == "QS-GATE-03":
        return round(32.0 + 8.0 * math.sin(phase / 4 - 0.25) + random.uniform(-1.0, 1.0), 3)
    if code == "QS-GATE-01-L":
        return round(46.0 + 7.0 * math.sin(phase / 4) + random.uniform(-2.0, 2.0), 3)
    # 多库演示水库：坝前水位与坝上雨量
    if code.endswith("-WL"):
        base = {"DEMO-LF-WL": 120.35, "DEMO-ST-WL": 166.80}.get(code)
        if base is None:
            return None
        # 30 天缓变分量始终叠加，保证"24 小时蓄量变化"不是恒为 0
        drift = 0.55 * math.sin(2 * math.pi * (ts.toordinal() % 30) / 30)
        return round(base + drift + 0.18 * math.sin(phase - 0.6) + 0.02 * math.sin(phase * 3), 3)
    if code.endswith("-RG"):
        if history:
            return round(storm_intensity(ts), 1)
        return 0.0 if last else (0.0 if random.random() < 0.9 else round(random.uniform(0.2, 2.4), 1))
    # 兄弟水库补点：出库流量、渗压、位移与闸门开度
    if "-Q-OUT" in code:
        return round(max(0.0, 1.4 + 0.9 * math.sin(phase / 3 + 0.2) + random.uniform(-0.12, 0.12)), 3)
    if "PZ" in code:
        return round(72.0 + 4.0 * math.sin(phase / 6) + random.uniform(-0.5, 0.5), 3)
    if "DSP" in code:
        return round(2.6 + 0.7 * math.sin(phase / 9) + random.uniform(-0.12, 0.12), 3)
    if "GATE" in code:
        return round(30.0 + 8.0 * math.sin(phase / 4) + random.uniform(-1.0, 1.0), 3)
    return None
