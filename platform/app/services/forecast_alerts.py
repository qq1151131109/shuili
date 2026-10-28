"""预报预警同步：把一次预报结果落成统一的 forecast-rainfall 预警。

API 手工生成和后台自动预报共用这一处，保证“生成/更新/关闭”口径一致。
调用方负责 commit。
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import platform_now
from ..models import Alarm, Site
from . import forecast
from .notifications import notify_channels


def sync_forecast_warning(
    db: Session,
    site: Site,
    result: dict,
    meta: dict,
    *,
    hours: int,
) -> dict:
    station = forecast.water_station(db, site.id)
    if station is None:
        return {"created": False, "closed": False, "reason": "缺少库水位站，未生成预报预警"}
    series = result["series"]
    thresholds = result["thresholds"]
    peak = max(series, key=lambda item: item["level"])
    level: int | None = None
    threshold_name = ""
    limit: float | None = None
    if thresholds.get("crest_elevation") is not None and peak["level"] >= thresholds["crest_elevation"]:
        level, threshold_name, limit = 1, "坝顶高程", thresholds["crest_elevation"]
    elif thresholds.get("flood_limit_level") is not None and peak["level"] >= thresholds["flood_limit_level"]:
        level, threshold_name, limit = 2, "汛限水位", thresholds["flood_limit_level"]

    basis = {
        "source": meta.get("source"),
        "source_label": meta.get("source_label"),
        "is_demo": meta.get("is_demo"),
        "issued_at": meta.get("issued_at"),
        "total_mm": meta.get("profile_total_mm"),
        "hours": hours,
    }
    existing = db.scalars(
        select(Alarm)
        .where(
            Alarm.site_id == site.id,
            Alarm.station_id == station.id,
            Alarm.metric == "water_level",
            Alarm.trigger_kind == "forecast-rainfall",
            Alarm.status.in_(["open", "acked"]),
        )
        .order_by(Alarm.id.desc())
    ).first()

    if level is None:
        if existing is not None:
            existing.status = "closed"
            existing.closed_at = platform_now()
            existing.close_note = "最新预报未再触及汛限或坝顶，系统自动关闭"
            db.flush()
            return {
                "created": False,
                "closed": True,
                "alarm_id": existing.id,
                "reason": "最新预报未触及汛限或坝顶，已关闭原预报预警",
                "rainfall": basis,
            }
        return {
            "created": False,
            "closed": False,
            "reason": "预报期内未触及汛限或坝顶，未生成预警",
            "peak_level": peak["level"],
            "rainfall": basis,
        }

    crossing_key = "time_to_crest_h" if level == 1 else "time_to_flood_limit_h"
    crossing_hour = result["summary"].get(crossing_key) or peak["hour"]
    delta = round(peak["level"] - float(limit), 2)
    message = (
        f"预报：{meta.get('source_short') or '预报面雨量'}预计 {crossing_hour} 小时后超{threshold_name}"
        f"（峰值 {peak['level']:.2f}m，{delta:+.2f}m；{hours}h 面雨量 {meta.get('profile_total_mm') or 0:.1f}mm）。"
        "非专业洪水预报，仅供参考。"
    )
    if len(message) > 255:
        message = message[:252] + "..."
    payload = {
        "level": level,
        "value": result["current"]["level"],
        "message": message,
        "projected_value": peak["level"],
        "projected_at": peak["ts"],
        "baseline_value": result["current"]["level"],
        "trend_slope": result["current"]["trend_m_per_h"],
        "rainfall": basis,
    }
    if existing is not None:
        existing.level = level
        existing.value = result["current"]["level"]
        existing.message = message
        existing.projected_value = peak["level"]
        existing.projected_at = datetime.fromisoformat(peak["ts"])
        existing.baseline_value = result["current"]["level"]
        existing.trend_slope = result["current"]["trend_m_per_h"]
        db.flush()
        return {"created": False, "updated": True, "alarm_id": existing.id, **payload}

    alarm = Alarm(
        rule_id=None,
        site_id=site.id,
        station_id=station.id,
        metric="water_level",
        level=level,
        value=result["current"]["level"],
        message=message,
        status="open",
        triggered_at=platform_now(),
        trigger_kind="forecast-rainfall",
        baseline_value=result["current"]["level"],
        trend_slope=result["current"]["trend_m_per_h"],
        projected_value=peak["level"],
        projected_at=datetime.fromisoformat(peak["ts"]),
    )
    db.add(alarm)
    db.flush()
    try:
        notify_channels(db, alarm, station, site)
    except Exception:
        # 叫应失败不能阻断预报预警留痕
        pass
    return {"created": True, "alarm_id": alarm.id, **payload}
