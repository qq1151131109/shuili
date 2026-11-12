"""演示库运行时心跳：让演示站点的"最近观测"始终贴住当前时间。

只在 `SEED_DEMO=1` 且水库编码属于演示库时运行。生产环境不会启动。

背景：演示数据是一次性写入的静态快照，而在线判定要求 `last_seen_at` 不超过
2 倍采样间隔。服务启动约 20 分钟后，所有演示测站都会被判离线，页面上出现
"0/21 在线""暂无数据"这类与演示无关的现象。心跳按采样间隔向后补齐观测，
并同步 `last_seen_at`，让演示过程中读数持续、在线率稳定。

心跳只补最近 6 小时，避免服务停机很久后一次性写入大量历史点。
"""

from __future__ import annotations

from datetime import timedelta

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..config import platform_now, settings
from ..models import Measurement, RainfallForecast, Site, Station
from .demo_values import gnss_components, gnss_resultant, is_demo_site, value_for
from .rainfall_forecast import seed_demo_forecast
from .snapshot import capture as capture_snapshot

MAX_BACKFILL_HOURS = 6
FORECAST_REFRESH_HOURS = 2


def _floor_to_interval(now, interval: int):
    return now.replace(second=0, microsecond=0) - timedelta(minutes=now.minute % interval)


def tick(db: Session) -> int:
    """补齐演示站点观测并刷新演示预报，返回写入的观测条数。"""
    if not settings.seed_demo:
        return 0
    now = platform_now().replace(second=0, microsecond=0)
    written = 0
    for site in db.scalars(select(Site)).all():
        if not is_demo_site(site):
            continue
        stations = list(
            db.scalars(select(Station).where(Station.site_id == site.id).order_by(Station.id)).all()
        )
        for station in stations:
            if station.metric == "video":
                # 视频测站保持登记状态，不伪造视频帧时间。
                continue
            interval = max(5, station.expected_interval_minutes or 10)
            cutoff = _floor_to_interval(now, interval)
            last_ts = db.scalar(
                select(func.max(Measurement.ts)).where(Measurement.station_id == station.id)
            )
            newest = last_ts
            if last_ts is None:
                cursor = cutoff - timedelta(minutes=interval)
            else:
                cursor = max(last_ts, cutoff - timedelta(hours=MAX_BACKFILL_HOURS))
            cursor += timedelta(minutes=interval)
            while cursor <= cutoff:
                # GNSS 监测点按三分量补齐，合位移由分量合成，避免标量与分量不一致。
                components = gnss_components(station.code, cursor) if (station.gnss_role or "") == "monitor" else None
                if components is not None:
                    for metric, component_value in components.items():
                        db.add(
                            Measurement(
                                site_id=site.id,
                                station_id=station.id,
                                metric=metric,
                                ts=cursor,
                                value=component_value,
                                quality="ok",
                                source="demo-heartbeat",
                                raw={"protocol": "demo-heartbeat", "note": "演示数据自动补齐，非现场原始帧"},
                            )
                        )
                        written += 1
                    db.add(
                        Measurement(
                            site_id=site.id,
                            station_id=station.id,
                            metric="displacement",
                            ts=cursor,
                            value=gnss_resultant(components),
                            quality="ok",
                            source="demo-heartbeat",
                            raw={"protocol": "demo-heartbeat", "note": "演示数据自动补齐，非现场原始帧"},
                        )
                    )
                    written += 1
                    newest = cursor
                    cursor += timedelta(minutes=interval)
                    continue
                value = value_for(station.code, cursor, last=False)
                if value is not None:
                    db.add(
                        Measurement(
                            site_id=site.id,
                            station_id=station.id,
                            metric=station.metric,
                            ts=cursor,
                            value=value,
                            quality="ok",
                            source="demo-heartbeat",
                            raw={
                                "protocol": "demo-heartbeat",
                                "note": "演示数据自动补齐，非现场原始帧",
                            },
                        )
                    )
                    written += 1
                    newest = cursor
                cursor += timedelta(minutes=interval)
            # 不能把 last_seen_at 往回调：取已有最新观测与本次补齐时段的较大者
            station.status = "online"
            station.last_seen_at = max(item for item in (newest, cutoff) if item is not None)

        # 每小时固化一次派生量，历史回放与报表不随曲线修改漂移。
        capture_snapshot(db, site)

        latest_demo = db.scalar(
            select(func.max(RainfallForecast.issued_at)).where(
                RainfallForecast.site_id == site.id,
                RainfallForecast.source == "demo",
            )
        )
        if latest_demo is None or latest_demo < now - timedelta(hours=FORECAST_REFRESH_HOURS):
            seed_demo_forecast(db, site, force=True)

    if written:
        db.commit()
    return written
