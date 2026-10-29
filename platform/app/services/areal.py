"""面雨量估算与降雨空间分布。

方法边界：
- 算术平均：雨量站等权，站点稀疏或分布不均时偏差大；
- 泰森多边形：按最近站点划分权重，用规则格网近似，避免引入 GIS 依赖；
- 空间分布：反距离加权（IDW）插值，只用于展示站点间雨量趋势。

没有有效观测的站点不计入面雨量，权重在有效站点间归一化；结果均为估算，
不是专业洪水预报成果，不得作为调度依据。
"""

from __future__ import annotations

import math
from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import platform_now
from ..models import Measurement, Site, Station

NOTE = "面雨量为站点雨量估算值；站点稀疏时只能反映趋势，不是专业洪水预报成果。"
GRID_NOTE = "空间分布按站点累计雨量反距离加权插值，仅示意站点间差异，不是雷达回波或等值线产品。"
METHOD_LABELS = {"arithmetic": "算术平均", "thiessen": "泰森多边形"}


def station_series(db: Session, site_id: int, hours: int) -> tuple[list[Station], dict[int, list[tuple]]]:
    """读取雨量站与时段内有效观测，按站点分组。"""
    cutoff = platform_now() - timedelta(hours=max(1, hours))
    stations = list(
        db.scalars(
            select(Station)
            .where(Station.site_id == site_id, Station.metric == "rainfall")
            .order_by(Station.id)
        ).all()
    )
    series: dict[int, list[tuple]] = {station.id: [] for station in stations}
    if not stations:
        return stations, series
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
    for station_id, ts, value in rows:
        series.setdefault(station_id, []).append((ts, float(value)))
    return stations, series


def _total(series: list[tuple], cutoff) -> float:
    return sum(value for ts, value in series if ts >= cutoff)


def _bbox(site: Site, points: list[dict]) -> dict | None:
    coords = [(point["lon"], point["lat"]) for point in points if point["lon"] is not None and point["lat"] is not None]
    if coords:
        lons = [coord[0] for coord in coords]
        lats = [coord[1] for coord in coords]
        span_lon = max(max(lons) - min(lons), 0.006)
        span_lat = max(max(lats) - min(lats), 0.006)
        return {
            "min_lon": round(min(lons) - span_lon * 0.25, 6),
            "max_lon": round(max(lons) + span_lon * 0.25, 6),
            "min_lat": round(min(lats) - span_lat * 0.25, 6),
            "max_lat": round(max(lats) + span_lat * 0.25, 6),
        }
    if site.lon is not None and site.lat is not None:
        return {
            "min_lon": round(site.lon - 0.01, 6),
            "max_lon": round(site.lon + 0.01, 6),
            "min_lat": round(site.lat - 0.01, 6),
            "max_lat": round(site.lat + 0.01, 6),
        }
    return None


def thiessen_weights(points: list[dict], bbox: dict | None, size: int = 64) -> dict[int, float] | None:
    """格网近似的泰森多边形权重：每个格元归属最近站点。"""
    if len(points) < 2 or bbox is None:
        return None
    lon_step = (bbox["max_lon"] - bbox["min_lon"]) / size
    lat_step = (bbox["max_lat"] - bbox["min_lat"]) / size
    center_lat = (bbox["min_lat"] + bbox["max_lat"]) / 2
    scale_lon = math.cos(math.radians(center_lat)) or 1.0
    counts = {point["station_id"]: 0 for point in points}
    for row in range(size):
        lat = bbox["min_lat"] + (row + 0.5) * lat_step
        for col in range(size):
            lon = bbox["min_lon"] + (col + 0.5) * lon_step
            nearest = min(
                points,
                key=lambda point: ((point["lon"] - lon) * scale_lon) ** 2 + (point["lat"] - lat) ** 2,
            )
            counts[nearest["station_id"]] += 1
    total = float(size * size)
    return {station_id: count / total for station_id, count in counts.items()}


def idw_grid(points: list[dict], bbox: dict | None, size: int = 24, power: float = 2.0) -> list[dict]:
    """反距离加权插值网格，输出经纬度与雨量，供前端绘制分布图。"""
    if not points or bbox is None:
        return []
    lon_step = (bbox["max_lon"] - bbox["min_lon"]) / size
    lat_step = (bbox["max_lat"] - bbox["min_lat"]) / size
    center_lat = (bbox["min_lat"] + bbox["max_lat"]) / 2
    scale_lon = math.cos(math.radians(center_lat)) or 1.0
    grid = []
    for row in range(size):
        lat = bbox["min_lat"] + (row + 0.5) * lat_step
        for col in range(size):
            lon = bbox["min_lon"] + (col + 0.5) * lon_step
            weight_sum = 0.0
            value_sum = 0.0
            exact = None
            for point in points:
                distance_sq = ((point["lon"] - lon) * scale_lon) ** 2 + (point["lat"] - lat) ** 2
                if distance_sq < 1e-12:
                    exact = point["total_mm"]
                    break
                weight = 1.0 / distance_sq ** (power / 2)
                weight_sum += weight
                value_sum += weight * point["total_mm"]
            value = exact if exact is not None else value_sum / weight_sum
            grid.append({"lon": round(lon, 5), "lat": round(lat, 5), "mm": round(max(0.0, value), 1)})
    return grid


def estimate(
    db: Session,
    site_id: int,
    hours: int = 24,
    *,
    method: str = "arithmetic",
    windows: tuple[int, ...] = (1, 3, 24),
    with_grid: bool = True,
) -> dict:
    """按站点雨量估算面雨量，可切换算术平均/泰森多边形并返回分布网格。"""
    hours = max(1, min(24 * 30, hours))
    windows = tuple(sorted({max(1, int(window)) for window in windows} | {hours}))
    now = platform_now()
    site = db.get(Site, site_id)
    stations, series = station_series(db, site_id, max(hours, max(windows)))
    base = {
        "hours": hours,
        "method_requested": method,
        "windows": list(windows),
        "note": NOTE,
        "grid_note": GRID_NOTE,
    }
    if not stations:
        return {
            **base,
            "available": False,
            "stations": [],
            "mean_mm": None,
            "method": METHOD_LABELS.get(method, method),
            "method_key": method,
            "method_label": "—",
            "window_totals": {},
            "bbox": None,
            "grid": [],
            "reason": "当前水库没有雨量站，无法估算面雨量",
        }

    rows = []
    # 站点累计与样本数按“所选时段”统计；数据装载窗口可能更长（要覆盖 1/3/24 小时窗口行），
    # 不能把装载到的更长时段总量当成所选时段面雨量。
    window_cutoff = now - timedelta(hours=hours)
    for station in stations:
        values = series.get(station.id, [])
        window_samples = sum(1 for ts, _ in values if ts >= window_cutoff)
        rows.append(
            {
                "station_id": station.id,
                "station_name": station.name,
                "lon": station.lon,
                "lat": station.lat,
                "samples": window_samples,
                "total_mm": round(max(0.0, _total(values, window_cutoff)), 1),
                "no_data": window_samples == 0,
                "last_observed_at": values[-1][0].isoformat() if values else None,
                "weight": 0.0,
            }
        )
    loaded_active = [row for row in rows if row["last_observed_at"] is not None]
    active = [row for row in rows if row["samples"] > 0]
    if not loaded_active:
        return {
            **base,
            "available": False,
            "stations": rows,
            "mean_mm": None,
            "method": METHOD_LABELS.get(method, method),
            "method_key": method,
            "method_label": "—",
            "window_totals": {},
            "bbox": None,
            "grid": [],
            "window_empty": True,
            "reason": "所选时段没有有效雨量观测",
        }

    located = [row for row in loaded_active if row["lon"] is not None and row["lat"] is not None]
    site_obj = site or Site(name="", code="")
    bbox = _bbox(site_obj, located)
    fallback_reason = None
    if method == "thiessen" and len(located) >= 2:
        weight_map = thiessen_weights(located, bbox) or {}
        method_label = METHOD_LABELS["thiessen"]
    else:
        weight_map = {row["station_id"]: 1.0 / len(loaded_active) for row in loaded_active}
        method_label = METHOD_LABELS["arithmetic"]
        if method == "thiessen":
            fallback_reason = "泰森多边形至少需要 2 个带经纬度的有效雨量站，已回退算术平均"

    for row in rows:
        row["weight"] = round(weight_map.get(row["station_id"], 0.0), 4)

    mean = None
    if active:
        # 只用所选时段内有观测的站点，并在这些站点之间重新归一化权重；
        # 没有观测的站不能当成 0 mm 参与平均，否则面雨量会被稀释。
        active_weight = sum(weight_map.get(row["station_id"], 0.0) for row in active)
        if active_weight > 0:
            mean = round(
                sum(row["total_mm"] * weight_map.get(row["station_id"], 0.0) for row in active) / active_weight,
                1,
            )
    window_totals: dict[str, float | None] = {}
    for window in windows:
        cutoff = now - timedelta(hours=window)
        contributed = []
        for row in loaded_active:
            values = series.get(row["station_id"], [])
            if not any(ts >= cutoff for ts, _ in values):
                continue
            contributed.append((max(0.0, _total(values, cutoff)), weight_map.get(row["station_id"], 0.0)))
        weight_sum = sum(weight for _, weight in contributed)
        # 该窗口内没有任何站点有观测时给 None，而不是 0.0：0.0 表示“实测无雨”。
        window_totals[f"{window}h"] = (
            round(sum(total * weight for total, weight in contributed) / weight_sum, 1) if weight_sum > 0 else None
        )
    # 插值只用所选时段内有观测的站点：把“没到报”的站当 0 mm 插值会画出一片假的无雨区。
    grid_sources = [row for row in active if row["lon"] is not None and row["lat"] is not None]
    return {
        **base,
        "available": True,
        "stations": rows,
        "mean_mm": mean,
        "method": method_label,
        "method_key": "thiessen" if method_label == METHOD_LABELS["thiessen"] else "arithmetic",
        "method_label": method_label,
        "fallback_reason": fallback_reason,
        "window_totals": window_totals,
        "bbox": bbox,
        "grid": idw_grid(grid_sources, bbox) if with_grid and grid_sources else [],
        "active_stations": len(active),
        "window_empty": mean is None,
        "reason": None if mean is not None else "所选时段内没有有效雨量观测，可扩大时间范围或检查设备到报",
    }
