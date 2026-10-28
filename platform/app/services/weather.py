"""免费气象预报源接入（Open-Meteo）。

只用于联调和演示：Open-Meteo 免费层面向非商业用途，商用必须替换为气象部门
或授权服务。平台只在服务端拉取，前端不直连外网；离线或拉取失败时明确报错，
不回退成演示数据。
"""

from __future__ import annotations

import math
from datetime import datetime, timedelta

import httpx
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from ..config import platform_now, settings
from ..models import RainfallForecast, Site, WeatherFetchStatus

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


def _status_row(db: Session, site_id: int) -> WeatherFetchStatus:
    row = db.scalars(select(WeatherFetchStatus).where(WeatherFetchStatus.site_id == site_id)).first()
    if row is None:
        row = WeatherFetchStatus(site_id=site_id)
        db.add(row)
    return row


def _record_success(db: Session, site_id: int, provider: str, now: datetime) -> None:
    row = _status_row(db, site_id)
    row.provider = provider
    row.last_attempt_at = now
    row.last_success_at = now
    row.last_error = ""
    row.last_error_at = None
    row.consecutive_failures = 0
    row.updated_at = now


def _record_failure(db: Session, site_id: int, provider: str, message: str, now: datetime) -> None:
    row = _status_row(db, site_id)
    row.provider = provider
    row.last_attempt_at = now
    row.last_error = message[:255]
    row.last_error_at = now
    row.consecutive_failures = (row.consecutive_failures or 0) + 1
    row.updated_at = now


def status_for(db: Session, site_id: int) -> dict:
    row = db.scalars(select(WeatherFetchStatus).where(WeatherFetchStatus.site_id == site_id)).first()
    if row is None:
        # 兼容状态表上线前已拉取的数据：用最新一条气象源预报的落库时间推断最后成功时间。
        provider = (settings.weather_provider or "none").strip().lower()
        latest = db.scalars(
            select(RainfallForecast)
            .where(
                RainfallForecast.site_id == site_id,
                RainfallForecast.source == provider,
            )
            .order_by(RainfallForecast.created_at.desc(), RainfallForecast.id.desc())
            .limit(1)
        ).first()
        if latest is None:
            return {
                "available": False,
                "provider": None,
                "last_success_at": None,
                "age_minutes": None,
                "stale": True,
                "consecutive_failures": 0,
                "last_error": "",
                "last_error_at": None,
            }
        age_minutes = round(max(0.0, (platform_now() - latest.created_at).total_seconds() / 60), 1)
        return {
            "available": True,
            "provider": provider,
            "last_attempt_at": latest.created_at.isoformat(),
            "last_success_at": latest.created_at.isoformat(),
            "age_minutes": age_minutes,
            "stale": age_minutes > settings.weather_cache_minutes * 2,
            "consecutive_failures": 0,
            "last_error": "",
            "last_error_at": None,
        }
    age_minutes = None
    if row.last_success_at is not None:
        age_minutes = round(max(0.0, (platform_now() - row.last_success_at).total_seconds() / 60), 1)
    return {
        "available": row.last_success_at is not None,
        "provider": row.provider,
        "last_attempt_at": row.last_attempt_at.isoformat() if row.last_attempt_at else None,
        "last_success_at": row.last_success_at.isoformat() if row.last_success_at else None,
        "age_minutes": age_minutes,
        "stale": age_minutes is None or age_minutes > settings.weather_cache_minutes * 2,
        "consecutive_failures": row.consecutive_failures,
        "last_error": row.last_error,
        "last_error_at": row.last_error_at.isoformat() if row.last_error_at else None,
    }


class ForecastPoints(list):
    """预报点列表，附带面雨量网格元数据；保持 list 行为兼容测试和旧调用。"""

    def __init__(self, items=(), meta: dict | None = None):
        super().__init__(items)
        self.meta = meta or {}


GRID_WEIGHTS = (
    (1.0, 2.0, 1.0),
    (2.0, 4.0, 2.0),
    (1.0, 2.0, 1.0),
)


def _forecast_grid(site: Site) -> tuple[list[tuple[float, float, float]], float]:
    """3×3 预报格网：按集雨面积概化半径，中心权重高、边缘低。"""
    lat = float(site.lat)
    lon = float(site.lon)
    area = site.catchment_area_km2 or 0.0
    radius_km = min(12.0, max(3.0, math.sqrt(area / math.pi))) if area > 0 else 3.0
    dlat = radius_km / 111.0
    dlon = radius_km / (111.0 * math.cos(math.radians(lat)) or 1.0)
    cells = []
    for row, weights in enumerate(GRID_WEIGHTS):
        for col, weight in enumerate(weights):
            cells.append((round(lat + (row - 1) * dlat, 4), round(lon + (col - 1) * dlon, 4), weight))
    total = sum(weight for *_, weight in cells)
    return [(cell_lat, cell_lon, weight / total) for cell_lat, cell_lon, weight in cells], radius_km


def fetch_open_meteo(site: Site) -> ForecastPoints:
    """拉取水库周边网格未来 72 小时逐小时降水，并按面积权重合成面雨量。

    Open-Meteo 支持逗号分隔的多点查询；单点失败时回退为点位预报并在元数据里标注。
    网格是 3×3 规则格网，不是气象部门的面雨量分析产品。
    """
    if site.lon is None or site.lat is None:
        raise WeatherError("水库未登记经纬度，无法拉取点位预报")
    grid, radius_km = _forecast_grid(site)
    params = {
        "latitude": ",".join(str(cell[0]) for cell in grid),
        "longitude": ",".join(str(cell[1]) for cell in grid),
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

    if isinstance(payload, dict) and payload.get("error"):
        raise WeatherError(f"气象预报返回错误：{payload.get('reason') or '未知原因'}")
    responses = payload if isinstance(payload, list) else [payload]
    for item in responses:
        if isinstance(item, dict) and item.get("error"):
            raise WeatherError(f"气象预报返回错误：{item.get('reason') or '未知原因'}")
    now = platform_now()
    totals: dict[datetime, float] = {}
    weight_used = 0.0
    cells_used = 0
    for index, item in enumerate(responses[: len(grid)]):
        hourly = item.get("hourly") or {}
        times = hourly.get("time") or []
        values = hourly.get("precipitation") or []
        if not times or len(times) != len(values):
            continue
        weight = grid[index][2] if len(responses) == len(grid) else 1.0 / len(responses)
        weight_used += weight
        cells_used += 1
        for raw_time, raw_value in zip(times, values):
            try:
                valid_at = datetime.fromisoformat(str(raw_time))
                amount = max(0.0, float(raw_value or 0))
            except (TypeError, ValueError):
                continue
            if valid_at < now - timedelta(hours=1) or valid_at > now + timedelta(days=3):
                continue
            totals.setdefault(valid_at, 0.0)
            totals[valid_at] += amount * weight
    if not totals:
        raise WeatherError("气象预报没有落在未来 72 小时的逐小时降水")
    if weight_used <= 0:
        raise WeatherError("气象预报返回格式不完整")
    points = [
        {"valid_at": key, "mm": round(value / weight_used, 2)}
        for key, value in sorted(totals.items())
    ]
    meta = {
        "grid_points": cells_used,
        "grid_radius_km": round(radius_km, 1),
        "method": "areal_grid" if cells_used > 1 else "point",
        "note": (
            f"Open-Meteo {cells_used} 个格网点按面积权重合成面雨量（格网半径约 {radius_km:.1f} km）"
            if cells_used > 1
            else "Open-Meteo 单点预报"
        ),
    }
    return ForecastPoints(points, meta)


_WEATHER_CACHE: dict[int, tuple[float, dict]] = {}
WIND_LABELS = ["北", "东北", "东", "东南", "南", "西南", "西", "西北"]


def _number(value, digits: int) -> float | None:
    try:
        if value is None:
            return None
        return round(float(value), digits)
    except (TypeError, ValueError):
        return None


def _wind_label(degrees) -> str:
    try:
        return WIND_LABELS[int(((float(degrees) % 360) + 22.5) // 45) % 8]
    except (TypeError, ValueError):
        return "—"


def current_weather(site: Site, *, force: bool = False) -> dict:
    """当前气象要素与未来 48 小时气温/降水。

    返回的是气象模式的分析/预报值，不是本站气象站实测；页面必须按此口径标注。
    结果在进程内短时缓存，避免每次打开页面都请求外部服务。
    """
    info = provider_info()
    if not info["configured"]:
        return {"configured": False, "provider": info, "note": info["note"]}
    if site.lon is None or site.lat is None:
        raise WeatherError("水库未登记经纬度，无法拉取气象数据")
    now = platform_now()
    ttl_seconds = min(max(1, settings.weather_cache_minutes), 10) * 60
    cached = _WEATHER_CACHE.get(site.id)
    if cached and not force and now.timestamp() - cached[0] < ttl_seconds:
        return cached[1]

    params = {
        "latitude": site.lat,
        "longitude": site.lon,
        "current": "temperature_2m,relative_humidity_2m,precipitation,surface_pressure,wind_speed_10m,wind_direction_10m",
        "hourly": "precipitation,temperature_2m",
        "timezone": settings.timezone,
        "forecast_days": 2,
    }
    try:
        with httpx.Client(
            timeout=settings.weather_timeout_seconds,
            transport=httpx.HTTPTransport(local_address="0.0.0.0"),
        ) as client:
            response = client.get(settings.weather_api_base, params=params)
        response.raise_for_status()
        payload = response.json()
    except httpx.HTTPError as exc:
        raise WeatherError(f"气象数据请求失败：{exc}") from exc
    except ValueError as exc:
        raise WeatherError("气象数据返回的不是有效 JSON") from exc
    if payload.get("error"):
        raise WeatherError(f"气象数据返回错误：{payload.get('reason') or '未知原因'}")

    current = payload.get("current") or {}
    hourly = payload.get("hourly") or {}
    times = hourly.get("time") or []
    rains = hourly.get("precipitation") or []
    temps = hourly.get("temperature_2m") or []
    hourly_points = []
    for index, raw_time in enumerate(times):
        try:
            ts = datetime.fromisoformat(str(raw_time))
        except ValueError:
            continue
        if ts < now - timedelta(hours=1) or ts > now + timedelta(hours=48):
            continue
        hourly_points.append(
            {
                "ts": ts.isoformat(),
                "precipitation_mm": max(0.0, float(rains[index] or 0)) if index < len(rains) else None,
                "temperature_c": _number(temps[index] if index < len(temps) else None, 1),
            }
        )
    result = {
        "configured": True,
        "provider": info,
        "fetched_at": now.isoformat(),
        "observation_time": str(current.get("time") or ""),
        "current": {
            "temperature_c": _number(current.get("temperature_2m"), 1),
            "humidity_pct": _number(current.get("relative_humidity_2m"), 0),
            "precipitation_mm": _number(current.get("precipitation"), 2),
            "pressure_hpa": _number(current.get("surface_pressure"), 1),
            "wind_speed_ms": _number(current.get("wind_speed_10m"), 1),
            "wind_direction_deg": _number(current.get("wind_direction_10m"), 0),
            "wind_direction_label": _wind_label(current.get("wind_direction_10m")),
        },
        "hourly": hourly_points,
        "note": "Open-Meteo 模式分析/预报值，不是本站气象站实测；仅用于联调演示，不能作为气象部门正式产品引用。",
    }
    _WEATHER_CACHE[site.id] = (now.timestamp(), result)
    return result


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
            "weather_status": status_for(db, site.id),
            "note": f"使用 {settings.weather_cache_minutes} 分钟内的预报缓存；需要刷新可稍后再试或强制拉取。",
        }

    try:
        points = fetch_open_meteo(site)
    except WeatherError as exc:
        _record_failure(db, site.id, provider, str(exc), now)
        db.commit()
        raise
    meta = getattr(points, "meta", {}) or {}
    grid_points = int(meta.get("grid_points") or 1)
    method = "areal" if grid_points > 1 else "point"
    note = f"{meta.get('note')}；{PROVIDER_NOTE}" if meta.get("note") else PROVIDER_NOTE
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
            method=method,
            is_demo=False,
            note=note,
            created_by="weather",
        )
        for point in points
    )
    _record_success(db, site.id, provider, now)
    db.commit()
    return {
        "fetched": True,
        "cached": False,
        "provider": provider,
        "source_label": info["label"],
        "issued_at": issued.isoformat(),
        "points": len(points),
        "total_mm": round(sum(point["mm"] for point in points), 1),
        "method": method,
        "grid_points": grid_points,
        "grid_radius_km": meta.get("grid_radius_km"),
        "weather_status": status_for(db, site.id),
        "note": note,
    }
