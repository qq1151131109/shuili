"""库容/蓄量派生量：孪生上下文与派生快照共用同一套口径。

派生量只依赖水库档案、库容曲线、产汇流参数和当前水位；把计算集中在这里，
避免快照写一套、孪生读一套，历史数字与实时数字对不上。
"""

from __future__ import annotations

from sqlalchemy.orm import Session

from ..models import Site
from . import capacity, runoff

DERIVED_NOTE = "蓄水量与纳雨能力为概化估算，未考虑曲线未率定误差、泄流与降雨时空分布。"


def _storage_at(curve, value: float | None) -> float | None:
    if curve is None or value is None:
        return None
    return capacity.storage_at(curve, value)


def compute(db: Session, site: Site, level: float | None, *, include_rain_capacity: bool = True) -> dict:
    flood = site.flood_limit_level
    curve = capacity.curve_for_site(db, site.id)
    storage = _storage_at(curve, level)
    flood_storage = _storage_at(curve, flood)
    remaining = (
        flood_storage - storage
        if (flood_storage is not None and storage is not None)
        else None
    )
    params = runoff.parameters_for(db, site.id)
    pa_mm = None
    rain_mm = None
    if include_rain_capacity and remaining is not None and remaining >= 0:
        try:
            pa_mm = runoff.antecedent_precipitation(db, site, params)["pa_mm"]
            rain_mm = runoff.rain_capacity_mm(remaining, site, params, pa_mm)
        except Exception:  # noqa: BLE001 - 派生量失败不应影响场景取数
            pa_mm = None
            rain_mm = None
    ratio = None
    if storage is not None and site.total_capacity:
        ratio = round(storage / float(site.total_capacity) * 100, 1)

    reference_levels = []
    for key, label in (
        ("dead_level", "死水位"),
        ("flood_limit_level", "汛限水位"),
        ("normal_level", "正常蓄水位"),
        ("flood_high_level", "防洪高水位"),
        ("design_flood_level", "设计洪水位"),
        ("check_flood_level", "校核洪水位"),
    ):
        level_value = getattr(site, key, None)
        if level_value is None:
            continue
        level_storage = _storage_at(curve, level_value)
        reference_levels.append(
            {
                "key": key,
                "label": label,
                "level": level_value,
                "storage_wan_m3": round(level_storage, 2) if level_storage is not None else None,
                "storage_diff_wan_m3": (
                    round(storage - level_storage, 2)
                    if (level_storage is not None and storage is not None)
                    else None
                ),
            }
        )
    reference_levels.sort(key=lambda row: row["level"])

    def _layer(key: str, label: str, low: float | None, high: float | None) -> dict:
        low_storage = _storage_at(curve, low)
        high_storage = _storage_at(curve, high)
        volume = (
            high_storage - low_storage
            if (low_storage is not None and high_storage is not None)
            else None
        )
        return {
            "key": key,
            "label": label,
            "from_level": low,
            "to_level": high,
            "volume_wan_m3": round(volume, 2) if volume is not None else None,
            "configured": volume is not None,
        }

    dead_storage = _storage_at(curve, site.dead_level)
    capacity_layers = [
        {
            "key": "dead",
            "label": "死库容",
            "from_level": None,
            "to_level": site.dead_level,
            "volume_wan_m3": round(dead_storage, 2) if dead_storage is not None else None,
            "configured": dead_storage is not None,
        },
        _layer("utilization", "兴利库容", site.dead_level, site.normal_level),
        _layer("flood", "防洪库容", site.flood_limit_level, site.flood_high_level),
        _layer("regulation", "调洪库容", site.flood_limit_level, site.check_flood_level),
    ]
    normal_storage = _storage_at(curve, site.normal_level)
    current_vs_normal = (
        storage - normal_storage
        if (storage is not None and normal_storage is not None)
        else None
    )

    return {
        "level": level,
        "storage_wan_m3": round(storage, 2) if storage is not None else None,
        "total_capacity_wan_m3": site.total_capacity,
        "storage_ratio": ratio,
        "flood_limit_level": flood,
        "flood_limit_margin_m": round(flood - level, 2) if (flood is not None and level is not None) else None,
        "remaining_storage_wan_m3": round(remaining, 2) if remaining is not None else None,
        "rain_capacity_mm": round(rain_mm, 1) if rain_mm is not None else None,
        "rain_capacity_pa_mm": round(pa_mm, 1) if pa_mm is not None else None,
        "rain_capacity_method": "库容曲线" if curve is not None else "未配置库容曲线",
        "reference_levels": reference_levels,
        "reference_levels_note": (
            "库容按库容曲线内插/外推估算" if curve is not None else "未配置库容曲线，各级库容无法估算"
        ),
        "capacity_layers": capacity_layers,
        "current_vs_normal_storage_wan_m3": (
            round(current_vs_normal, 2) if current_vs_normal is not None else None
        ),
        "curve_source": curve.source if curve is not None else None,
        "curve_calibrated": curve.calibrated if curve is not None else None,
        "runoff_model": params.get("model"),
        "note": DERIVED_NOTE,
    }
