"""大坝安全监测：断面浸润线与渗压—库水位相关分析。

口径说明：
- 渗压计量的是孔隙水压力（kPa），压力水头 h = P / γw（γw = 9.80665 kN/m³）；
  测压管水位高程 = 测点高程 + h，这是浸润线上该测点的位置。
- 浸润线只是把同一断面已接入测点的测压管水位连起来，测点稀疏时只能反映趋势，
  不是渗流有限元计算或实测浸润线成果，不得作为安全评价依据。
- 相关图只做线性相关描述，不替代渗流稳定分析和专业安全评价。
"""

from __future__ import annotations

import math
from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import platform_now
from ..models import AlarmRule, DamSection, Measurement, Site, Station

WATER_UNIT_WEIGHT = 9.80665  # kN/m³
NOTE = (
    "浸润线由同一断面渗压计的测压管水位连线而成，测点稀疏时只反映趋势。"
)
CORRELATION_NOTE = (
    "相关分析只描述渗压与库水位的线性相关程度；"
    "样本少或库水位变化幅度小时相关系数参考价值有限。"
)


def sections_for_site(db: Session, site_id: int) -> list[DamSection]:
    return list(
        db.scalars(
            select(DamSection).where(DamSection.site_id == site_id).order_by(DamSection.chainage_m, DamSection.id)
        ).all()
    )


def section_stations(db: Session, section: DamSection) -> list[Station]:
    return list(
        db.scalars(
            select(Station)
            .where(Station.section_id == section.id)
            .order_by(Station.section_offset_m, Station.id)
        ).all()
    )


def _latest_ok(db: Session, station: Station, cutoff, until=None) -> Measurement | None:
    stmt = select(Measurement).where(
        Measurement.station_id == station.id,
        Measurement.metric == station.metric,
        Measurement.quality == "ok",
        Measurement.ts >= cutoff,
    )
    if until is not None:
        # 整编报告按月末取快照，不能把月末之后的数据算进本期。
        stmt = stmt.where(Measurement.ts <= until)
    return db.scalars(stmt.order_by(Measurement.ts.desc(), Measurement.id.desc()).limit(1)).first()


def pressure_head_m(value_kpa: float) -> float:
    return value_kpa / WATER_UNIT_WEIGHT


def design_elevation_at(points: list[dict] | None, offset_m: float) -> float | None:
    """在断面设计浸润线上按沿断面位置线性插值取高程。"""
    cleaned: list[tuple[float, float]] = []
    for point in points or []:
        try:
            offset = float(point["offset_m"])
            elevation = float(point["elevation"])
        except (KeyError, TypeError, ValueError):
            continue
        if math.isfinite(offset) and math.isfinite(elevation):
            cleaned.append((offset, elevation))
    cleaned.sort()
    if not cleaned:
        return None
    if offset_m <= cleaned[0][0]:
        return cleaned[0][1]
    if offset_m >= cleaned[-1][0]:
        return cleaned[-1][1]
    for (offset_a, elev_a), (offset_b, elev_b) in zip(cleaned, cleaned[1:]):
        if offset_a <= offset_m <= offset_b:
            if offset_b == offset_a:
                return elev_b
            return elev_a + (elev_b - elev_a) * (offset_m - offset_a) / (offset_b - offset_a)
    return None



def _latest_metric(db: Session, station: Station, metric: str, cutoff) -> Measurement | None:
    return db.scalars(
        select(Measurement)
        .where(
            Measurement.station_id == station.id,
            Measurement.metric == metric,
            Measurement.quality == "ok",
            Measurement.ts >= cutoff,
        )
        .order_by(Measurement.ts.desc(), Measurement.id.desc())
        .limit(1)
    ).first()


def deformation(db: Session, site: Site, hours: float = 168.0) -> dict:
    """GNSS 变形监测网：基点/监测点、东/北/垂三分量与合位移、阈值。

    分量口径：正值分别为向东、向北、向上（mm）；合位移取同期 displacement。
    基点只表示稳定基准，没有位移分量时不报“0 mm”，而是明确没有观测。
    """
    now = platform_now()
    cutoff = now - timedelta(hours=max(1.0, hours))
    stations = db.scalars(
        select(Station)
        .where(Station.site_id == site.id, Station.metric == "displacement")
        .order_by(Station.id)
    ).all()
    rules = db.scalars(
        select(AlarmRule).where(
            AlarmRule.site_id == site.id,
            AlarmRule.metric == "displacement",
            AlarmRule.enabled.is_(True),
            AlarmRule.rule_type == "threshold",
        )
    ).all()
    thresholds: dict[int, float] = {}
    for rule in rules:
        if rule.station_id is None or rule.threshold_a is None:
            continue
        if rule.operator not in ("ge", "gt", ">=", ">"):
            continue
        current = thresholds.get(rule.station_id)
        if current is None or float(rule.threshold_a) < current:
            thresholds[rule.station_id] = float(rule.threshold_a)
    points = []
    for station in stations:
        role = station.gnss_role or ""
        east = _latest_metric(db, station, "displacement_e", cutoff)
        north = _latest_metric(db, station, "displacement_n", cutoff)
        up = _latest_metric(db, station, "displacement_u", cutoff)
        resultant = _latest_metric(db, station, "displacement", cutoff)
        latest_ts = max((row.ts for row in (east, north, up, resultant) if row is not None), default=None)
        values = {
            "east_mm": round(float(east.value), 2) if east else None,
            "north_mm": round(float(north.value), 2) if north else None,
            "up_mm": round(float(up.value), 2) if up else None,
            "resultant_mm": round(float(resultant.value), 2) if resultant else None,
        }
        # 合位移以三分量为准；历史单标量只作兜底，避免与分量对不上。
        if all(values[key] is not None for key in ("east_mm", "north_mm", "up_mm")):
            values["resultant_mm"] = round(
                math.sqrt(values["east_mm"] ** 2 + values["north_mm"] ** 2 + values["up_mm"] ** 2),
                2,
            )
        threshold = thresholds.get(station.id)
        exceeded = (
            threshold is not None
            and values["resultant_mm"] is not None
            and values["resultant_mm"] >= threshold
        )
        if role == "base":
            status = "base"
        elif latest_ts is None:
            status = "no-data"
        elif exceeded:
            status = "exceeded"
        else:
            status = "normal"
        points.append(
            {
                "station_id": station.id,
                "code": station.code,
                "name": station.name,
                "role": role,
                "base_code": station.gnss_base_code or "",
                "antenna_height_m": station.antenna_height_m,
                "elevation": station.elevation,
                "accuracy": station.accuracy or "",
                **values,
                "threshold_mm": threshold,
                "status": status,
                "ts": latest_ts.isoformat() if latest_ts else None,
            }
        )
    monitor_count = sum(1 for item in points if item["role"] == "monitor")
    base_count = sum(1 for item in points if item["role"] == "base")
    return {
        "available": bool(points),
        "points": points,
        "base_count": base_count,
        "monitor_count": monitor_count,
        "hours": hours,
        "note": "GNSS 变形监测网按东/北/垂三分量输出；基点为稳定基准，监测点给出合位移与阈值对比。",
    }

def phreatic(db: Session, site: Site, section: DamSection, hours: float = 24.0, *, at=None) -> dict:
    reference = at or platform_now()
    cutoff = reference - timedelta(hours=max(1.0, hours))
    stations = section_stations(db, section)
    # 预警水位：把该站启用中的渗压预警阈值（kPa）换算成测压管水位高程，
    # 这样详情卡可以直接画“预警高程线”，不需要现场再换一次算。
    rules = db.scalars(
        select(AlarmRule).where(
            AlarmRule.site_id == site.id,
            AlarmRule.metric == "pore_pressure",
            AlarmRule.enabled.is_(True),
        )
    ).all()
    warn_threshold = {}
    for rule in rules:
        if rule.station_id is None or rule.threshold_a is None:
            continue
        # 只把“绝对阈值”规则换算成预警高程；趋势/变化率规则的阈值单位不同。
        if (rule.rule_type or "threshold") != "threshold":
            continue
        if rule.operator not in ("ge", "gt", ">=", ">"):
            continue
        current = warn_threshold.get(rule.station_id)
        if current is None or float(rule.threshold_a) < current:
            warn_threshold[rule.station_id] = float(rule.threshold_a)
    points: list[dict] = []
    skipped: list[dict] = []
    for station in stations:
        if station.metric != "pore_pressure":
            continue
        if station.elevation is None or station.section_offset_m is None:
            skipped.append(
                {
                    "station_id": station.id,
                    "name": station.name,
                    "reason": "缺少测点高程或沿断面位置",
                }
            )
            continue
        latest = _latest_ok(db, station, cutoff, until=reference)
        if latest is None:
            skipped.append(
                {
                    "station_id": station.id,
                    "name": station.name,
                    "reason": f"近 {hours:g} 小时没有有效观测",
                }
            )
            continue
        head = pressure_head_m(float(latest.value))
        water_elevation = float(station.elevation) + head
        design = design_elevation_at(section.design_phreatic, float(station.section_offset_m))
        pipe_bottom = station.pipe_bottom_elevation
        threshold = warn_threshold.get(station.id)
        points.append(
            {
                "station_id": station.id,
                "name": station.name,
                "offset_m": float(station.section_offset_m),
                "elevation": round(float(station.elevation), 3),
                "pressure_kpa": round(float(latest.value), 2),
                "head_m": round(head, 3),
                "water_elevation": round(water_elevation, 3),
                "design_elevation": round(design, 3) if design is not None else None,
                "delta_m": round(water_elevation - design, 3) if design is not None else None,
                "pipe_top_elevation": station.pipe_top_elevation,
                "pipe_bottom_elevation": pipe_bottom,
                "water_depth_m": (
                    round(water_elevation - float(pipe_bottom), 3)
                    if pipe_bottom is not None
                    else None
                ),
                "sensor_depth_m": (
                    round(float(station.elevation) - float(pipe_bottom), 3)
                    if pipe_bottom is not None
                    else None
                ),
                "warn_elevation": (
                    round(float(station.elevation) + pressure_head_m(threshold), 3)
                    if threshold is not None
                    else None
                ),
                "warn_pressure_kpa": round(threshold, 2) if threshold is not None else None,
                "ts": latest.ts.isoformat(),
            }
        )
    points.sort(key=lambda item: item["offset_m"])
    level_station = db.scalars(
        select(Station)
        .where(Station.site_id == site.id, Station.metric == "water_level")
        .order_by(Station.id)
    ).first()
    reservoir_level = None
    reservoir_ts = None
    if level_station is not None:
        latest_level = _latest_ok(db, level_station, cutoff, until=reference)
        if latest_level is not None:
            reservoir_level = round(float(latest_level.value), 3)
            reservoir_ts = latest_level.ts.isoformat()
    return {
        "site_id": site.id,
        "section": {
            "id": section.id,
            "name": section.name,
            "code": section.code,
            "chainage_m": section.chainage_m,
            "crest_elevation": section.crest_elevation,
            "design_phreatic": section.design_phreatic or [],
            "note": section.note,
        },
        "hours": hours,
        "at": reference.isoformat(),
        "available": len(points) >= 2,
        "points": points,
        "skipped": skipped,
        "reservoir_level": reservoir_level,
        "reservoir_level_ts": reservoir_ts,
        "reason": None
        if len(points) >= 2
        else (
            "该断面可用的渗压测点少于 2 个，无法连成浸润线；请补登记测点高程与沿断面位置"
            if points or skipped
            else "该断面还没有归属的渗压测点"
        ),
        "note": NOTE,
    }


def _hourly(db: Session, station: Station, start, end) -> dict[str, float]:
    """按小时取均值，避免不同采样间隔直接配对造成偏差。"""
    rows = db.execute(
        select(Measurement.ts, Measurement.value)
        .where(
            Measurement.station_id == station.id,
            Measurement.metric == station.metric,
            Measurement.quality == "ok",
            Measurement.ts >= start,
            Measurement.ts <= end,
        )
    ).all()
    buckets: dict[str, list[float]] = {}
    for ts, value in rows:
        key = ts.replace(minute=0, second=0, microsecond=0).isoformat()
        buckets.setdefault(key, []).append(float(value))
    return {key: sum(values) / len(values) for key, values in buckets.items()}


def correlation(db: Session, site: Site, station: Station, days: int = 90, *, end=None) -> dict:
    now = end or platform_now()
    start = now - timedelta(days=max(1, days))
    level_station = db.scalars(
        select(Station)
        .where(Station.site_id == site.id, Station.metric == "water_level")
        .order_by(Station.id)
    ).first()
    base = {
        "site_id": site.id,
        "station": {"id": station.id, "name": station.name, "unit": station.unit, "metric": station.metric},
        "level_station": (
            {"id": level_station.id, "name": level_station.name, "unit": level_station.unit}
            if level_station
            else None
        ),
        "days": days,
        "note": CORRELATION_NOTE,
    }
    if station.metric != "pore_pressure":
        return {**base, "available": False, "points": [], "reason": "只有渗压测点可以做渗压—库水位相关分析"}
    if level_station is None:
        return {**base, "available": False, "points": [], "reason": "本库没有水位站，无法与库水位相关"}

    level_series = _hourly(db, level_station, start, now)
    pressure_series = _hourly(db, station, start, now)
    pairs = [
        {"ts": key, "level": round(level_series[key], 3), "pressure": round(pressure_series[key], 3)}
        for key in sorted(set(level_series) & set(pressure_series))
    ]
    if len(pairs) < 3:
        return {
            **base,
            "available": False,
            "points": pairs,
            "reason": f"同一时刻同时有库水位和渗压的小时样本只有 {len(pairs)} 个，不足 3 个无法做相关分析",
        }
    xs = [pair["level"] for pair in pairs]
    ys = [pair["pressure"] for pair in pairs]
    n = len(pairs)
    mean_x = sum(xs) / n
    mean_y = sum(ys) / n
    sxx = sum((x - mean_x) ** 2 for x in xs)
    syy = sum((y - mean_y) ** 2 for y in ys)
    sxy = sum((x - mean_x) * (y - mean_y) for x, y in zip(xs, ys))
    r = None
    if sxx > 0 and syy > 0:
        r = round(sxy / math.sqrt(sxx * syy), 3)
    slope = round(sxy / sxx, 3) if sxx > 0 else None
    intercept = round(mean_y - slope * mean_x, 3) if slope is not None else None
    return {
        **base,
        "available": True,
        "points": pairs,
        "samples": n,
        "pearson_r": r,
        "slope_kpa_per_m": slope,
        "intercept_kpa": intercept,
        "level_range": [round(min(xs), 3), round(max(xs), 3)],
        "pressure_range": [round(min(ys), 3), round(max(ys), 3)],
        "reason": None,
    }
