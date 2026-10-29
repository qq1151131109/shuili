#!/usr/bin/env python3
"""刷新演示数据：当前时刻附近的水位/雨量、在线状态、测站坐标与长期一致性。

只用于演示库，不修改真实生产数据。生产环境不要运行。
"""

from __future__ import annotations

import argparse
import math
import random
import sys
from datetime import timedelta
from pathlib import Path

from sqlalchemy import delete, select

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.config import platform_now  # noqa: E402
from app.db import SessionLocal  # noqa: E402
from app.models import Measurement, Site, Station  # noqa: E402
from app.seed import DEMO_STATION_OFFSETS, _seed_hydrology_stations  # noqa: E402
from app.services.alarm_engine import reconcile_with_current
from app.services.capacity import seed_demo_capacity_curve  # noqa: E402
from app.services.rainfall_forecast import seed_demo_forecast  # noqa: E402

OFFSETS = {
    "QS-WL-UP": (-0.006, 0.004),
    "QS-WL-DOWN": (0.005, -0.003),
    "QS-RG": (0.000, 0.002),
    "QS-RG-02": DEMO_STATION_OFFSETS["QS-RG-02"],
    "QS-RG-03": DEMO_STATION_OFFSETS["QS-RG-03"],
    "QS-PZ-01": (-0.001, 0.001),
    "QS-PZ-02": (0.001, 0.001),
    "QS-GNSS-01": (0.000, 0.005),
    "QS-VIDEO-01": (0.002, 0.000),
    "QS-GATE-01": (0.003, 0.001),
    "QS-GATE-02": (0.0034, -0.0001),
    "QS-GATE-03": (0.0038, -0.0012),
    "QS-GATE-01-L": (0.0032, 0.0002),
    "QS-Q-OUT": DEMO_STATION_OFFSETS["QS-Q-OUT"],
}


def value_for(code: str, ts, last: bool) -> float | None:
    phase = 2 * math.pi * (ts.hour + ts.minute / 60) / 24
    if code == "QS-WL-UP":
        return 184.20 if last else round(183.95 + 0.32 * math.sin(phase - 0.8) + 0.05 * math.sin(phase * 3), 3)
    if code == "QS-WL-DOWN":
        return round(167.25 + 0.12 * math.sin(phase + 0.4), 3)
    if code == "QS-RG":
        if last:
            return 0.0
        return 0.0 if random.random() < 0.9 else round(random.uniform(0.2, 2.4), 1)
    if code in {"QS-RG-02", "QS-RG-03"}:
        if last:
            return 0.0
        factor = 1.15 if code == "QS-RG-02" else 0.85
        return 0.0 if random.random() < 0.9 else round(random.uniform(0.2, 2.4) * factor, 1)
    if code == "QS-Q-OUT":
        return round(max(0.0, 2.2 + 1.1 * math.sin(phase / 3 + 0.4) + random.uniform(-0.15, 0.15)), 3)
    if code == "QS-PZ-01":
        return round(98.0 + 6.0 * math.sin(phase / 5) + random.uniform(-0.8, 0.8), 3)
    if code == "QS-PZ-02":
        return round(94.0 + 4.5 * math.sin(phase / 6) + random.uniform(-0.6, 0.6), 3)
    if code == "QS-GNSS-01":
        return round(3.5 + 1.0 * math.sin(phase / 8) + random.uniform(-0.2, 0.2), 3)
    if code == "QS-GATE-01":
        return round(32.0 + 8.0 * math.sin(phase / 4) + random.uniform(-1.0, 1.0), 3)
    if code == "QS-GATE-02":
        return round(32.0 + 8.0 * math.sin(phase / 4 + 0.35) + random.uniform(-1.0, 1.0), 3)
    if code == "QS-GATE-03":
        return round(32.0 + 8.0 * math.sin(phase / 4 - 0.25) + random.uniform(-1.0, 1.0), 3)
    if code == "QS-GATE-01-L":
        return round(46.0 + 7.0 * math.sin(phase / 4) + random.uniform(-2.0, 2.0), 3)
    return None


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--site-id", type=int)
    parser.add_argument("--hours", type=int, default=24)
    parser.add_argument("--interval", type=int, default=10, choices=[5, 10, 15, 30, 60])
    args = parser.parse_args()

    now = platform_now().replace(second=0, microsecond=0)
    start = now - timedelta(hours=args.hours)
    stamps = []
    cursor = start
    while cursor <= now:
        stamps.append(cursor)
        cursor += timedelta(minutes=args.interval)

    with SessionLocal() as db:
        site = db.get(Site, args.site_id) if args.site_id else db.scalars(select(Site).order_by(Site.id)).first()
        if site is None:
            raise SystemExit("没有可刷新的水库；请先初始化演示数据。")
        _seed_hydrology_stations(db, site)
        stations = db.scalars(select(Station).where(Station.site_id == site.id).order_by(Station.id)).all()
        if not stations:
            raise SystemExit("该水库没有测站。")

        removed_mismatch = 0
        for station in stations:
            removed_mismatch += db.execute(
                delete(Measurement).where(
                    Measurement.station_id == station.id,
                    Measurement.metric != station.metric,
                )
            ).rowcount or 0

        db.execute(delete(Measurement).where(Measurement.site_id == site.id, Measurement.ts >= start))

        inserted = 0
        for station in stations:
            offset_lon, offset_lat = OFFSETS.get(station.code, (0.0, 0.0))
            station.lon = (site.lon or 119.95) + offset_lon
            station.lat = (site.lat or 30.25) + offset_lat
            if station.code == "QS-VIDEO-01":
                station.status = "offline"
                station.last_seen_at = now - timedelta(hours=2)
                continue
            station.status = "online"
            station.last_seen_at = now
            # 演示数据按 --interval 写入，登记采样间隔同步，避免到报率出现 140/24 的口径冲突
            station.expected_interval_minutes = args.interval
            for index, ts in enumerate(stamps):
                value = value_for(station.code, ts, index == len(stamps) - 1)
                if value is None:
                    continue
                db.add(
                    Measurement(
                        site_id=site.id,
                        station_id=station.id,
                        metric=station.metric,
                        ts=ts,
                        value=value,
                        quality="ok",
                        source="demo-refresh",
                        raw={
                            "protocol": "demo-refresh",
                            "frame": f"7E 7E {station.telemetry_code or station.code} {ts:%m%d%H%M} {value} 演示帧",
                            "note": "演示报文，非现场原始帧",
                        },
                    )
                )
                inserted += 1
        seed_demo_capacity_curve(db, site)
        forecast_points = seed_demo_forecast(db, site, force=True)
        # 观测被重写后，按最新实测复核未闭环阈值预警，避免出现“水位已回落、Ⅰ级预警还挂着”。
        closed_alarms = reconcile_with_current(db, site.id)
        db.commit()
        print(
            f"已刷新 {site.name}：{len(stations)} 个测站，{inserted} 条观测，"
            f"清除 {removed_mismatch} 条指标不一致记录；时间范围 {start:%m-%d %H:%M}–{now:%m-%d %H:%M}。"
        )
        if closed_alarms:
            print(f"已按当前实测自动关闭 {len(closed_alarms)} 条不再成立的阈值预警：{closed_alarms}")
        print(f"已刷新演示预报：{forecast_points} 个逐小时时段（非气象部门产品）。")


if __name__ == "__main__":
    main()
