"""预报面雨量：读取最新一次预报，整理成逐小时雨量并给出统计。

预报产品本身来自外部（气象部门智能网格、雷达外推、上级平台或演示数据），
平台不改写数值、不自建数值天气预报，只做“落到库区 + 统一展示 + 转成计算输入”。
"""

from __future__ import annotations

import math
from datetime import datetime, timedelta

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from ..config import platform_now, to_platform_naive
from ..models import RainfallForecast, Site

SOURCE_LABELS = {
    "demo": "演示预报（非气象部门产品）",
    "import": "外部导入预报",
    "manual": "人工录入预报",
    "weather-api": "气象接口预报",
    "open-meteo": "Open-Meteo 免费预报（联调用）",
}
SOURCE_SHORT = {
    "demo": "演示预报",
    "import": "外部导入预报",
    "manual": "人工录入预报",
    "weather-api": "气象接口预报",
    "open-meteo": "Open-Meteo 预报",
}
DEMO_NOTE = "演示预报数据，不是气象部门预报产品，不得作为调度依据。"

# 48 小时演示序列：前 18 小时一场 66.9 mm 降雨，其余无雨。
# 只用于演示“预报雨量 -> 水位涨势 -> 预报预警”的流程，不代表任何真实天气过程。
DEMO_PROFILE = [
    0.15, 0.6, 1.8, 4.2, 8.25, 11.25, 10.5, 8.25, 6.3,
    4.8, 3.6, 2.7, 1.8, 1.2, 0.75, 0.45, 0.22, 0.08,
] + [0.0] * 30


def source_short(source: str, is_demo: bool) -> str:
    if is_demo:
        return SOURCE_SHORT["demo"]
    return SOURCE_SHORT.get(source, f"{source} 预报")


def source_label(source: str, is_demo: bool) -> str:
    if is_demo:
        return SOURCE_LABELS["demo"]
    return SOURCE_LABELS.get(source, f"{source} 预报")


def _unavailable(db: Session, site_id: int, hours: int, reason: str | None = None) -> dict:
    has_any = db.scalar(
        select(func.count(RainfallForecast.id)).where(RainfallForecast.site_id == site_id)
    ) or 0
    if reason is None:
        reason = (
            "已有预报数据但已过期，请更新预报产品"
            if has_any
            else "未接入气象预报产品，暂无预报面雨量"
        )
    return {
        "available": False,
        "source_status": "expired" if has_any else "not_configured",
        "hours": hours,
        "points": [],
        "totals": {},
        "total_mm": None,
        "reason": reason,
        "note": "可在本页用情景雨量试算；接入气象预报或上级平台预报后自动启用。",
    }


def latest_forecast(db: Session, site_id: int, *, hours: int = 24, now: datetime | None = None) -> dict:
    """返回最新一次发布、且仍覆盖当前时刻的预报面雨量。"""
    now = to_platform_naive(now) or platform_now()
    latest = db.execute(
        select(
            RainfallForecast.issued_at,
            RainfallForecast.source,
            RainfallForecast.method,
            RainfallForecast.is_demo,
            RainfallForecast.note,
        )
        .where(
            RainfallForecast.site_id == site_id,
            RainfallForecast.valid_at >= now - timedelta(hours=3),
        )
        .order_by(RainfallForecast.issued_at.desc(), RainfallForecast.id.desc())
        .limit(1)
    ).first()
    if latest is None:
        return _unavailable(db, site_id, hours)
    issued_at, source, method, is_demo, note = latest
    rows = list(
        db.scalars(
            select(RainfallForecast)
            .where(
                RainfallForecast.site_id == site_id,
                RainfallForecast.issued_at == issued_at,
                RainfallForecast.source == source,
                RainfallForecast.valid_at >= now - timedelta(hours=1),
                RainfallForecast.valid_at <= now + timedelta(hours=hours),
            )
            .order_by(RainfallForecast.valid_at, RainfallForecast.id)
        ).all()
    )
    if not rows or rows[-1].valid_at + timedelta(minutes=rows[-1].interval_minutes) <= now:
        return _unavailable(db, site_id, hours)

    points = []
    cumulative = 0.0
    for row in rows:
        cumulative += row.mm
        points.append(
            {
                "ts": row.valid_at.isoformat(),
                "mm": round(row.mm, 2),
                "cumulative_mm": round(cumulative, 2),
                "interval_minutes": row.interval_minutes,
            }
        )

    def window_total(window_hours: int) -> float:
        # 只统计与 [now, now + window) 有交集的部分：已过去的那段不再算“未来雨量”，
        # 与逐小时计算口径保持一致。
        window_end = now + timedelta(hours=window_hours)
        total = 0.0
        for row in rows:
            interval_seconds = max(60, row.interval_minutes * 60)
            start = max(row.valid_at, now)
            end = min(row.valid_at + timedelta(seconds=interval_seconds), window_end)
            overlap = (end - start).total_seconds()
            if overlap > 0:
                total += row.mm * overlap / interval_seconds
        return round(total, 1)

    totals = {f"{window}h": window_total(window) for window in (1, 3, 6, 12, 24, 48)}
    stale_hours = round(max(0.0, (now - issued_at).total_seconds() / 3600), 1)
    last = rows[-1]
    return {
        "available": True,
        "hours": hours,
        "source": source,
        "source_label": source_label(source, bool(is_demo)),
        "source_short": source_short(source, bool(is_demo)),
        "is_demo": bool(is_demo),
        "method": method,
        "method_label": "面雨量" if method == "areal" else "点位预报" if method == "point" else "单站预报",
        "issued_at": issued_at.isoformat(),
        "stale": stale_hours > 6,
        "stale_hours": stale_hours,
        "valid_from": rows[0].valid_at.isoformat(),
        "valid_to": (last.valid_at + timedelta(minutes=last.interval_minutes)).isoformat(),
        "points": points,
        "totals": totals,
        "total_mm": round(sum(row.mm for row in rows), 1),
        "note": note or "预报产品来自外部数据源；平台只做落库区、统计与展示，不改写预报数值。",
    }


def build_hourly_profile(
    db: Session,
    site_id: int,
    hours: int,
    *,
    now: datetime | None = None,
) -> tuple[list[float] | None, dict]:
    """把最新预报转成逐小时面雨量；预报覆盖不到的小时按 0 并在元数据里标注。"""
    now = to_platform_naive(now) or platform_now()
    data = latest_forecast(db, site_id, hours=hours, now=now)
    if not data.get("available"):
        return None, data

    profile = [0.0] * hours
    for point in data["points"]:
        start = datetime.fromisoformat(point["ts"])
        interval_seconds = max(60, int(point["interval_minutes"]) * 60)
        end = start + timedelta(seconds=interval_seconds)
        for index in range(hours):
            bucket_start = now + timedelta(hours=index)
            bucket_end = bucket_start + timedelta(hours=1)
            overlap = (min(end, bucket_end) - max(start, bucket_start)).total_seconds()
            if overlap > 0:
                profile[index] += point["mm"] * overlap / interval_seconds
    profile = [round(max(0.0, value), 3) for value in profile]

    cover_hours = max(0.0, (datetime.fromisoformat(data["valid_to"]) - now).total_seconds() / 3600)
    cover_hours = min(float(hours), cover_hours)
    fallback_hours = max(0, hours - math.ceil(cover_hours))
    meta = {
        **data,
        "cover_hours": round(cover_hours, 1),
        "fallback_hours": fallback_hours,
        "profile_total_mm": round(sum(profile), 2),
    }
    return profile, meta


def seed_demo_forecast(db: Session, site: Site, *, issued_at: datetime | None = None, force: bool = False) -> int:
    """写入/刷新演示预报。只覆盖 source='demo' 的记录，不动外部导入或气象源的预报。

    启动时 force=False：只要库里已有真实/导入预报，就不再用演示预报复写。
    `make demo-data` 传 force=True，用于演示前主动恢复强降雨情景。
    """
    if not force:
        external = db.scalar(
            select(func.count(RainfallForecast.id)).where(
                RainfallForecast.site_id == site.id,
                RainfallForecast.source != "demo",
            )
        ) or 0
        if external:
            return 0
    now = platform_now()
    issued = (to_platform_naive(issued_at) or now).replace(minute=0, second=0, microsecond=0)
    db.execute(
        delete(RainfallForecast).where(
            RainfallForecast.site_id == site.id,
            RainfallForecast.source == "demo",
        )
    )
    db.add_all(
        RainfallForecast(
            site_id=site.id,
            station_id=None,
            issued_at=issued,
            valid_at=issued + timedelta(hours=index),
            interval_minutes=60,
            mm=value,
            source="demo",
            method="areal",
            is_demo=True,
            note=DEMO_NOTE,
            created_by="system",
        )
        for index, value in enumerate(DEMO_PROFILE)
    )
    db.flush()
    return len(DEMO_PROFILE)
