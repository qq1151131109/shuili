"""巡检记录的可信度校验：补录判定与三项防伪提示。

原则：只提示，不拦截。现场确实会断网、会补录、GPS 会漂移，硬拦会逼人绕开平台；
但考核、督查和按记录付费时，必须能分清「实时巡的」和「事后补的」。

三项防伪：
1. 照片拍摄时间（EXIF DateTimeOriginal）与填报时间偏离过大；
2. 定位距点位坐标过远；
3. 与同一任务上一条记录推算出的移动速度异常。
"""

from __future__ import annotations

import math
from datetime import datetime, timedelta
from pathlib import Path

from PIL import ExifTags, Image

from ..config import platform_now, settings

# 记录时间与提交时间相差超过该值判为补录（离线同步通常在同一天内）
BACKFILL_THRESHOLD_HOURS = 12
# 照片拍摄时间与填报时间相差超过该值给出提示
PHOTO_DEVIATION_HOURS = 2
# 定位距点位超过该距离给出提示（GPS 漂移一般几十米）
POINT_DISTANCE_WARN_M = 500
# 相邻记录推算速度超过该值给出提示（步行巡检远低于此值）
SPEED_WARN_KMH = 30


def haversine_m(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    radius = 6371000.0
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    d_phi = math.radians(lat2 - lat1)
    d_lambda = math.radians(lon2 - lon1)
    a = math.sin(d_phi / 2) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(d_lambda / 2) ** 2
    return 2 * radius * math.asin(math.sqrt(a))


def photo_taken_at(photo_url: str) -> datetime | None:
    """读取本地巡检照片的 EXIF 拍摄时间；外链或不含 EXIF 时返回 None。"""
    if not photo_url.startswith("/uploads/"):
        return None
    upload_root = Path(settings.upload_dir).resolve()
    relative = photo_url.removeprefix("/uploads/")
    target = (upload_root / relative).resolve()
    if upload_root not in target.parents or not target.is_file():
        return None
    try:
        with Image.open(target) as image:
            exif = image.getexif()
            if not exif:
                return None
            raw = exif.get(ExifTags.Base.DateTimeOriginal) or exif.get(ExifTags.Base.DateTime)
            if raw is None:
                for ifd in (0x8769,):
                    sub = exif.get_ifd(ifd)
                    raw = sub.get(ExifTags.Base.DateTimeOriginal) if sub else None
                    if raw:
                        break
    except Exception:
        return None
    if isinstance(raw, bytes):
        raw = raw.decode("ascii", "ignore")
    if not isinstance(raw, str):
        return None
    for pattern in ("%Y:%m:%d %H:%M:%S", "%Y-%m-%d %H:%M:%S"):
        try:
            return datetime.strptime(raw.strip(), pattern)
        except ValueError:
            continue
    return None


def evaluate(
    *,
    recorded_at: datetime,
    submitted_at: datetime,
    point_lon: float | None,
    point_lat: float | None,
    lon: float | None,
    lat: float | None,
    photo_url: str,
    previous: tuple[float | None, float | None, datetime] | None,
) -> tuple[bool, list[str]]:
    """返回（是否补录, 提示列表）。previous 为同任务上一条记录的 (lon, lat, recorded_at)。"""
    flags: list[str] = []
    gap = submitted_at - recorded_at
    is_backfill = abs(gap) > timedelta(hours=BACKFILL_THRESHOLD_HOURS)
    if is_backfill:
        hours = gap.total_seconds() / 3600
        flags.append(f"补录：记录时间与提交时间相差 {abs(hours):.1f} 小时")

    if lon is not None and lat is not None and point_lon is not None and point_lat is not None:
        distance = haversine_m(lon, lat, point_lon, point_lat)
        if distance > POINT_DISTANCE_WARN_M:
            flags.append(f"定位距点位 {distance / 1000:.2f} km，请核对是否在现场")

    taken = photo_taken_at(photo_url)
    if taken is not None:
        deviation = abs((taken - recorded_at).total_seconds()) / 3600
        if deviation > PHOTO_DEVIATION_HOURS:
            flags.append(f"照片拍摄时间与填报时间相差 {deviation:.1f} 小时")

    if previous is not None and lon is not None and lat is not None:
        prev_lon, prev_lat, prev_at = previous
        if prev_lon is not None and prev_lat is not None and prev_at is not None:
            # 时间差按 1 秒兜底：同一秒提交两条却相隔十几公里，本身就是异常信号
            seconds = max(abs((recorded_at - prev_at).total_seconds()), 1.0)
            distance = haversine_m(lon, lat, prev_lon, prev_lat)
            speed = distance / seconds * 3.6
            if speed > SPEED_WARN_KMH:
                flags.append(f"与上一点位推算速度 {speed:.0f} km/h，疑似非现场连拍")
    return is_backfill, flags


def evaluate_now(**kwargs) -> tuple[bool, list[str]]:
    kwargs.setdefault("submitted_at", platform_now())
    return evaluate(**kwargs)
