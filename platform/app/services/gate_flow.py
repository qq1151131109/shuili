"""闸门单孔流量。

两种口径，优先保证与实测总出库一致：
1. 有实测总出库流量且各孔尺寸相同时，按开度分摊：Q_i = Q_实测 × a_i / Σa；
   这是闸门调度报表里的常用分摊口径，不会出现“单孔之和 ≠ 实测总流量”。
2. 没有实测总流量时，按孔口出流公式估算：Q = μ · b · a · √(2gH)；
   净宽、开高、坎高程或流量系数缺失时该孔返回 None，页面显示“未配置”。
"""

from __future__ import annotations

import math
from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import platform_now
from ..models import Measurement, Site, Station

GRAVITY = 9.80665


def orifice_flow(width_m: float | None, opening_m: float | None, head_m: float | None, coefficient: float | None) -> float | None:
    if width_m is None or opening_m is None or head_m is None or coefficient is None:
        return None
    if width_m <= 0 or opening_m <= 0 or head_m <= 0 or coefficient <= 0:
        return None
    return float(coefficient) * float(width_m) * float(opening_m) * math.sqrt(2 * GRAVITY * float(head_m))


def _latest(db: Session, station: Station, cutoff):
    return db.scalars(
        select(Measurement)
        .where(
            Measurement.station_id == station.id,
            Measurement.metric == station.metric,
            Measurement.quality == "ok",
            Measurement.ts >= cutoff,
        )
        .order_by(Measurement.ts.desc())
        .limit(1)
    ).first()


def snapshot(db: Session, site: Site) -> dict:
    now = platform_now()
    cutoff = now - timedelta(hours=24)
    level_station = db.scalars(
        select(Station)
        .where(Station.site_id == site.id, Station.metric == "water_level")
        .order_by(Station.id)
    ).first()
    upstream = None
    upstream_ts = None
    if level_station is not None:
        latest = _latest(db, level_station, cutoff)
        if latest is not None:
            upstream = round(float(latest.value), 3)
            upstream_ts = latest.ts.isoformat()
    gates = db.scalars(
        select(Station)
        .where(Station.site_id == site.id, Station.metric == "gate")
        .order_by(Station.gate_no, Station.id)
    ).all()
    measured_station = db.scalars(
        select(Station).where(Station.site_id == site.id, Station.metric == "flow").order_by(Station.id)
    ).first()
    measured = None
    if measured_station is not None:
        latest = _latest(db, measured_station, cutoff)
        if latest is not None:
            measured = round(float(latest.value), 3)

    rows = []
    for gate in gates:
        latest = _latest(db, gate, cutoff)
        opening = round(float(latest.value), 2) if latest is not None else None
        opening_max = gate.opening_max_m
        open_height = (
            round(opening / 100 * opening_max, 3)
            if (opening is not None and opening_max)
            else None
        )
        sill = gate.sill_elevation
        head = (
            round(upstream - sill, 3)
            if (upstream is not None and sill is not None)
            else None
        )
        orifice = orifice_flow(gate.gate_width_m, open_height, head, gate.gate_coefficient)
        missing = []
        if gate.gate_width_m is None:
            missing.append("净宽")
        if gate.gate_coefficient is None:
            missing.append("流量系数")
        if sill is None:
            missing.append("坎高程")
        if upstream is None:
            missing.append("上游水位")
        rows.append(
            {
                "station_id": gate.id,
                "code": gate.code,
                "name": gate.name,
                "gate_no": gate.gate_no or "",
                "opening_pct": opening,
                "opening_max_m": opening_max,
                "open_height_m": open_height,
                "sill_elevation": sill,
                "open_elevation": (
                    round(sill + open_height, 3)
                    if (sill is not None and open_height is not None)
                    else None
                ),
                "gate_width_m": gate.gate_width_m,
                "coefficient": gate.gate_coefficient,
                "head_m": head,
                "orifice_flow_m3s": round(orifice, 4) if orifice is not None else None,
                "flow_m3s": None,
                "flow_source": None,
                "configured": False,
                "missing": missing,
            }
        )

    # 优先按开度分摊实测总流量：单孔之和与出库流量一致，不会出现两套互相矛盾的数字。
    opening_sum = sum(row["opening_pct"] or 0 for row in rows)
    same_width = len({row["gate_width_m"] for row in rows}) == 1
    if measured is not None and measured > 0 and opening_sum > 0 and same_width:
        for row in rows:
            row["flow_m3s"] = round(measured * (row["opening_pct"] or 0) / opening_sum, 4)
            row["flow_source"] = "allocate"
            row["configured"] = True
        total_computed = measured
    else:
        for row in rows:
            if row["orifice_flow_m3s"] is not None:
                row["flow_m3s"] = row["orifice_flow_m3s"]
                row["flow_source"] = "orifice"
                row["configured"] = True
        total_computed = round(
            sum(row["flow_m3s"] for row in rows if row["flow_m3s"] is not None),
            3,
        ) if rows else None
    return {
        "available": bool(rows),
        "upstream_level_m": upstream,
        "upstream_ts": upstream_ts,
        "gates": rows,
        "computed_total_m3s": total_computed,
        "measured_total_m3s": measured,
        "flow_source": "allocate" if (measured is not None and measured > 0 and opening_sum > 0 and same_width) else "orifice" if rows else None,
        "note": "有实测总出库流量时按开度分摊到各孔；没有实测时按孔口出流公式估算，参数缺失的孔不计算。",
    }
