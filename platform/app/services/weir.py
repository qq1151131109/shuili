"""量水堰：堰上水位 → 坝后渗流量。

口径：
- 三角堰（v90）：Q = C · h^2.5（m³/s），h 为堰上水头（m），默认 C=1.4；
- 矩形堰（rect）：Q = C · b · h^1.5，b 为堰宽，默认 C=1.84；
- 梯形堰暂不计算，返回未配置，避免用错公式。
- calibrated=False 表示系数未现场率定，页面照实展示。
"""

from __future__ import annotations

from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import platform_now
from ..models import AlarmRule, Measurement, Site, Station, Weir

DEFAULT_COEFFICIENT = {"v90": 1.4, "rect": 1.84}
SUPPORTED_TYPES = {"v90", "rect"}


def flow_m3s(weir: Weir, head_m: float | None) -> float | None:
    """按堰型算流量；参数不足或堰型不支持时返回 None。"""
    if head_m is None or head_m <= 0:
        return 0.0
    weir_type = (weir.weir_type or "").strip().lower()
    if weir_type not in SUPPORTED_TYPES:
        return None
    coefficient = weir.coefficient if weir.coefficient is not None else DEFAULT_COEFFICIENT[weir_type]
    if weir_type == "v90":
        return float(coefficient) * head_m ** 2.5
    if weir.notch_width_m is None:
        return None
    return float(coefficient) * float(weir.notch_width_m) * head_m ** 1.5


def _latest(db: Session, station: Station, metric: str, cutoff):
    return db.scalars(
        select(Measurement)
        .where(
            Measurement.station_id == station.id,
            Measurement.metric == metric,
            Measurement.quality == "ok",
            Measurement.ts >= cutoff,
        )
        .order_by(Measurement.ts.desc())
        .limit(1)
    ).first()


def _threshold(db: Session, site_id: int, station_id: int | None) -> dict | None:
    rules = db.scalars(
        select(AlarmRule).where(
            AlarmRule.site_id == site_id,
            AlarmRule.enabled.is_(True),
            AlarmRule.metric.in_(("weir_head", "seepage_flow")),
        )
    ).all()
    best = None
    for rule in rules:
        if rule.threshold_a is None:
            continue
        if rule.station_id is not None and station_id is not None and rule.station_id != station_id:
            continue
        if rule.operator not in ("ge", "gt", ">=", ">"):
            continue
        if best is None or float(rule.threshold_a) < best["value"]:
            best = {"metric": rule.metric, "value": float(rule.threshold_a), "level": rule.level, "name": rule.name}
    return best


def snapshot(db: Session, site: Site) -> dict:
    weir = db.scalars(select(Weir).where(Weir.site_id == site.id).order_by(Weir.id)).first()
    if weir is None:
        return {
            "configured": False,
            "available": False,
            "reason": "未配置量水堰",
            "weir": None,
            "level_m": None,
            "head_m": None,
            "flow_m3s": None,
            "flow_ls": None,
            "measured_flow_ls": None,
            "threshold": None,
            "note": "登记量水堰堰型、堰顶高程与率定系数后，可按堰上水位计算渗流量。",
        }
    station = db.get(Station, weir.station_id) if weir.station_id else None
    now = platform_now()
    cutoff = now - timedelta(hours=24)
    level = None
    ts = None
    if station is not None:
        latest = _latest(db, station, "weir_head", cutoff)
        if latest is not None:
            level = round(float(latest.value), 3)
            ts = latest.ts.isoformat()
    head = round(level - weir.crest_elevation, 3) if (level is not None and weir.crest_elevation is not None) else None
    computed = flow_m3s(weir, head)
    measured = None
    measured_ts = None
    flow_station = db.scalars(
        select(Station).where(Station.site_id == site.id, Station.metric == "seepage_flow").order_by(Station.id)
    ).first()
    if flow_station is not None:
        latest_flow = _latest(db, flow_station, "seepage_flow", cutoff)
        if latest_flow is not None:
            measured = round(float(latest_flow.value), 2)
            measured_ts = latest_flow.ts.isoformat()
    # 阈值可能挂在堰上水位站或渗流量站，按全库同类规则取最小值，避免漏掉
    threshold = _threshold(db, site.id, None)
    threshold_payload = None
    if threshold is not None:
        threshold_payload = {**threshold}
        if threshold["metric"] == "weir_head":
            threshold_head = threshold["value"] - (weir.crest_elevation or 0)
            threshold_payload["head_m"] = round(threshold_head, 3)
            flow_at_threshold = flow_m3s(weir, threshold_head)
            threshold_payload["flow_ls"] = round(flow_at_threshold * 1000, 2) if flow_at_threshold is not None else None
        else:
            threshold_payload["flow_ls"] = round(threshold["value"], 2)
            if (weir.weir_type or "").lower() == "v90":
                coefficient = weir.coefficient if weir.coefficient is not None else DEFAULT_COEFFICIENT["v90"]
                threshold_payload["head_m"] = round((threshold["value"] / 1000 / coefficient) ** 0.4, 3)
    available = level is not None and computed is not None
    reason = None
    if station is None:
        reason = "量水堰未绑定堰上水位测站"
    elif level is None:
        reason = "近 24 小时没有堰上水位有效观测"
    elif computed is None:
        reason = "堰型或堰宽参数不完整，暂不能计算流量"
    return {
        "configured": True,
        "available": available,
        "reason": reason,
        "weir": {
            "id": weir.id,
            "name": weir.name,
            "weir_type": weir.weir_type,
            "crest_elevation": weir.crest_elevation,
            "notch_width_m": weir.notch_width_m,
            "notch_angle_deg": weir.notch_angle_deg,
            "coefficient": weir.coefficient if weir.coefficient is not None else DEFAULT_COEFFICIENT.get((weir.weir_type or "").lower()),
            "calibrated": weir.calibrated,
            "note": weir.note,
        },
        "station_id": station.id if station else None,
        "level_m": level,
        "head_m": head,
        "flow_m3s": round(computed, 5) if computed is not None else None,
        "flow_ls": round(computed * 1000, 2) if computed is not None else None,
        "measured_flow_ls": measured,
        "measured_ts": measured_ts,
        "threshold": threshold_payload,
        "ts": ts,
        "note": "流量按堰型标准公式由堰上水头计算；系数未现场率定时以未率定状态展示。",
    }
