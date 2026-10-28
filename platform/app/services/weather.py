"""免费气象预报源接入（Open-Meteo）。

只用于联调和演示：Open-Meteo 免费层面向非商业用途，商用必须替换为气象部门
或授权服务。平台只在服务端拉取，前端不直连外网；离线或拉取失败时明确报错，
不回退成演示数据。
"""

from __future__ import annotations

from datetime import datetime, timedelta

import httpx
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from ..config import platform_now, settings
from ..models import RainfallForecast, Site

PROVIDERS = {"open-meteo"}
PROVIDER_LABELS = {"open-meteo": "Open-Meteo 免费预报（联调用）"}
PROVIDER_NOTE = (
    "Open-Meteo 免费源，境外服务，仅用于联调/演示；"
    "商用需替换为气象部门或授权预报服务，不得据此对外发布预报。"
)


class WeatherError(Exception):
    """气象预报拉取失败或未配置。"""


def provider_info() -> dict:
    provider = (settings.weather_provider or "none").strip().lower()
    configured = provider in PROVIDERS
    return {
        "provider": provider,
        "label": PROVIDER_LABELS.get(provider, provider),
        "configured": configured,
        "cache_minutes": settings.weather_cache_minutes,
        "note": PROVIDER_NOTE if configured else "未配置气象预报源",
    }


def fetch_open_meteo(site: Site) -> list[dict]:
    """拉取水库点位未来 72 小时逐小时降水（mm/h）。"""
    if site.lon is None or site.lat is None:
        raise WeatherError("水库未登记经纬度，无法拉取点位预报")
    params = {
        "latitude": site.lat,
        "longitude": site.lon,
        "hourly": "precipitation",
        "timezone": settings.timezone,
        "forecast_days": 3,
    }
    try:
        # 部分环境优先解析 IPv6 会超时；固定 IPv4 本地地址，Open-Meteo 有 A 记录。
        with httpx.Client(
            timeout=settings.weather_timeout_seconds,
            transport=httpx.HTTPTransport(local_address="0.0.0.0"),
        ) as client:
            response = client.get(settings.weather_api_base, params=params)
        response.raise_for_status()
        payload = response.json()
    except httpx.HTTPError as exc:
        raise WeatherError(f"气象预报请求失败：{exc}") from exc
    except ValueError as exc:
        raise WeatherError("气象预报返回的不是有效 JSON") from exc

    if payload.get("error"):
        raise WeatherError(f"气象预报返回错误：{payload.get('reason') or '未知原因'}")
    hourly = payload.get("hourly") or {}
    times = hourly.get("time") or []
    values = hourly.get("precipitation") or []
    if not times or len(times) != len(values):
        raise WeatherError("气象预报返回格式不完整")
    now = platform_now()
    points: dict[datetime, float] = {}
    for raw_time, raw_value in zip(times, values):
        try:
            valid_at = datetime.fromisoformat(str(raw_time))
            amount = max(0.0, float(raw_value or 0))
        except (TypeError, ValueError):
            continue
        if valid_at < now - timedelta(hours=1) or valid_at > now + timedelta(days=3):
            continue
        points[valid_at] = round(amount, 2)
    if not points:
        raise WeatherError("气象预报没有落在未来 72 小时的逐小时降水")
    return [{"valid_at": key, "mm": value} for key, value in sorted(points.items())]


def fetch_and_store(db: Session, site: Site, *, force: bool = False) -> dict:
    info = provider_info()
    if not info["configured"]:
        raise WeatherError("未配置气象预报源")
    provider = info["provider"]
    now = platform_now()
    # 用实际拉取时间判断缓存；issued_at 是整点预报时次，直接相减会把刚拉取的预报表成“已过 50 分钟”。
    latest_row = db.scalars(
        select(RainfallForecast)
        .where(
            RainfallForecast.site_id == site.id,
            RainfallForecast.source == provider,
        )
        .order_by(RainfallForecast.created_at.desc(), RainfallForecast.id.desc())
        .limit(1)
    ).first()
    if (
        latest_row is not None
        and not force
        and now - latest_row.created_at < timedelta(minutes=settings.weather_cache_minutes)
    ):
        return {
            "fetched": False,
            "cached": True,
            "provider": provider,
            "source_label": info["label"],
            "issued_at": latest_row.issued_at.isoformat(),
            "fetched_at": latest_row.created_at.isoformat(),
            "note": f"使用 {settings.weather_cache_minutes} 分钟内的预报缓存；需要刷新可稍后再试或强制拉取。",
        }

    points = fetch_open_meteo(site)
    issued = now.replace(minute=0, second=0, microsecond=0)
    db.execute(
        delete(RainfallForecast).where(
            RainfallForecast.site_id == site.id,
            RainfallForecast.source == provider,
        )
    )
    db.add_all(
        RainfallForecast(
            site_id=site.id,
            station_id=None,
            issued_at=issued,
            valid_at=point["valid_at"],
            interval_minutes=60,
            mm=point["mm"],
            source=provider,
            method="point",
            is_demo=False,
            note=PROVIDER_NOTE,
            created_by="weather",
        )
        for point in points
    )
    db.commit()
    return {
        "fetched": True,
        "cached": False,
        "provider": provider,
        "source_label": info["label"],
        "issued_at": issued.isoformat(),
        "points": len(points),
        "total_mm": round(sum(point["mm"] for point in points), 1),
        "note": PROVIDER_NOTE,
    }
