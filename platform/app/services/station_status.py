"""测站在线判定：全平台统一口径。

所有页面（总览、多库、运行矩阵、值班一页纸、运维健康分）都必须调用这里，
避免同一测站在不同页面一会儿在线、一会儿离线。

口径：测站状态为 online、有最近上报时间，且最近上报时间不早于
“采样间隔 × 2”（最低 15 分钟）。采样间隔取测站配置的 expected_interval_minutes。
"""

from __future__ import annotations

from datetime import datetime, timedelta

from ..config import platform_now
from ..models import Station

MIN_STALE_MINUTES = 15
STALE_FACTOR = 2


def effective_interval_minutes(station: Station) -> int:
    value = getattr(station, "expected_interval_minutes", None)
    if value and value > 0:
        return int(value)
    return 60


def online_deadline_minutes(station: Station) -> int:
    return max(MIN_STALE_MINUTES, effective_interval_minutes(station) * STALE_FACTOR)


def station_is_online(station: Station, now: datetime | None = None) -> bool:
    if station.status != "online" or station.last_seen_at is None:
        return False
    now = now or platform_now()
    return station.last_seen_at >= now - timedelta(minutes=online_deadline_minutes(station))


def online_counts(
    stations: list[Station], now: datetime | None = None
) -> tuple[int, int, float | None]:
    """返回 (在线数, 总数, 在线率)。没有测站时在线率为 None，不用 0 冒充。"""
    now = now or platform_now()
    total = len(stations)
    online = sum(1 for station in stations if station_is_online(station, now))
    return online, total, (round(online / total, 3) if total else None)
