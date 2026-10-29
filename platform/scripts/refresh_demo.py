#!/usr/bin/env python3
"""刷新演示数据：近一个月的观测、在线状态、测站坐标，以及配套的值班/巡检/工单记录。

只用于演示库，不修改真实生产数据。生产环境不要运行。

默认写入最近 30 天（`--days`），因为考核评价、月报和到报率都按整月口径计算；
只想要最近 24 小时快照时加 `--no-history`。
"""

from __future__ import annotations

import argparse
import math
import random
import sys
from datetime import timedelta
from pathlib import Path

from sqlalchemy import delete, insert, select

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.config import platform_now  # noqa: E402
from app.db import SessionLocal  # noqa: E402
from app.models import (  # noqa: E402
    DutyShift,
    InspectionRecord,
    InspectionRoute,
    InspectionTask,
    MaintenanceOrder,
    Measurement,
    Site,
    Station,
)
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


def storm_intensity(ts) -> float:
    """历史降雨：每 7 天一次降雨过程，集中在 08:00–20:00，其余时段为 0。

    避免 30 天逐时随机降雨造成"月月大涝"的假象；过程日雨量约 40–60 mm。
    """
    if ts.toordinal() % 7 not in (2, 3):
        return 0.0
    hour = ts.hour + ts.minute / 60
    if not 8 <= hour < 20:
        return 0.0
    intensity = max(0.0, 1.6 * math.sin(math.pi * (hour - 8) / 12)) + random.uniform(-0.25, 0.25)
    return round(max(0.0, intensity), 1)


def value_for(code: str, ts, last: bool, history: bool = False) -> float | None:
    phase = 2 * math.pi * (ts.hour + ts.minute / 60) / 24
    # 30 天窗口里叠加一个缓变分量，避免历史水位只有日周期、看起来像复制粘贴
    slow = 0.55 * math.sin(2 * math.pi * (ts.toordinal() % 30) / 30) if history else 0.0
    if history and code in {"QS-RG", "QS-RG-02", "QS-RG-03"}:
        factor = {"QS-RG": 1.0, "QS-RG-02": 1.15, "QS-RG-03": 0.85}[code]
        return round(storm_intensity(ts) * factor, 1)
    if code == "QS-WL-UP":
        return 184.20 if last else round(183.95 + slow + 0.32 * math.sin(phase - 0.8) + 0.05 * math.sin(phase * 3), 3)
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
    if code == "QS-PZ-03":
        return round(88.0 + 5.0 * math.sin(phase / 7) + random.uniform(-0.6, 0.6), 3)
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
    # 多库演示水库：坝前水位与坝上雨量
    if code.endswith("-WL"):
        base = {"DEMO-LF-WL": 120.35, "DEMO-ST-WL": 166.80}.get(code)
        if base is None:
            return None
        return round(base + slow + 0.18 * math.sin(phase - 0.6) + 0.02 * math.sin(phase * 3), 3)
    if code.endswith("-RG"):
        if history:
            return round(storm_intensity(ts), 1)
        return 0.0 if last else (0.0 if random.random() < 0.9 else round(random.uniform(0.2, 2.4), 1))
    return None


def seed_operational_history(db, site: Site, days: int, now) -> dict:
    """补齐近一个月的值班、巡检与管护工单记录，让考核与运维页面有真实过程数据。

    只补缺口：已有同一天的记录就跳过，可重复运行。故意留少量缺口（1 天未排班、
    1 个巡检任务超期、1 个工单逾期），否则演示里所有指标都是满分，反而不可信。
    """
    start_date = (now - timedelta(days=days - 1)).date()
    today = now.date()
    created = {"duty": 0, "inspection": 0, "maintenance": 0}

    existing_days = {
        row
        for row in db.scalars(
            select(DutyShift.shift_date).where(
                DutyShift.site_id == site.id, DutyShift.shift_date >= start_date
            )
        ).all()
    }
    for offset in range(days - 1, 0, -1):
        day = today - timedelta(days=offset)
        if day in existing_days:
            continue
        # 演示缺口：每 30 天留一天不排班
        if (day.toordinal() % 30) == 0:
            continue
        started = now.replace(year=day.year, month=day.month, day=day.day, hour=8, minute=0)
        db.add(
            DutyShift(
                site_id=site.id,
                shift_date=day,
                shift_type="day",
                leader="演示带班",
                leader_phone="13800000021",
                members="演示值班员",
                status="handed_over",
                handover_note="水位平稳，设备运行正常。",
                incoming_note="夜间注意雨水情变化。",
                started_at=started,
                ended_at=started + timedelta(hours=12),
                created_by="演示数据",
                created_at=started,
                updated_at=started,
            )
        )
        created["duty"] += 1

    route = db.scalars(
        select(InspectionRoute).where(InspectionRoute.site_id == site.id).order_by(InspectionRoute.id)
    ).first()
    points = list(route.point_ids or []) if route else []
    if route is not None and points:
        covered = {
            row.date()
            for row in db.scalars(
                select(InspectionTask.due_at).where(
                    InspectionTask.site_id == site.id,
                    InspectionTask.due_at.is_not(None),
                    InspectionTask.due_at >= now - timedelta(days=days),
                )
            ).all()
        }
        for offset in range(days - 1, 0, -1):
            day = today - timedelta(days=offset)
            if day in covered:
                continue
            due = now.replace(year=day.year, month=day.month, day=day.day, hour=10, minute=0)
            # 演示缺口：每 30 天留一个超期未完成的任务
            overdue = (day.toordinal() % 30) == 7
            task = InspectionTask(
                site_id=site.id,
                route_id=route.id,
                type="daily",
                assignee="演示巡查员",
                start_at=due - timedelta(hours=2),
                due_at=due,
                status="overdue" if overdue else "done",
                created_at=due - timedelta(hours=3),
                completed_at=None if overdue else due - timedelta(minutes=20),
                notes="演示巡检任务",
            )
            db.add(task)
            db.flush()
            if not overdue:
                db.add(
                    InspectionRecord(
                        task_id=task.id,
                        point_id=int(points[0]),
                        status="normal",
                        note="巡查正常",
                        recorded_at=due - timedelta(minutes=25),
                        recorded_by="演示巡查员",
                    )
                )
            created["inspection"] += 1

    categories = ["repair", "clean", "mow", "patrol"]
    for index, offset in enumerate(range(days - 1, 0, -5)):
        day = today - timedelta(days=offset)
        planned = now.replace(year=day.year, month=day.month, day=day.day, hour=9, minute=0)
        # 演示缺口：最早的工单逾期 2 天完成，其余提前完成
        late = index == 0
        code = f"WX-DEMO-{day:%m%d}"
        order = db.scalars(
            select(MaintenanceOrder).where(
                MaintenanceOrder.site_id == site.id, MaintenanceOrder.code == code
            )
        ).first()
        fields = {
            "category": categories[index % len(categories)],
            "planned_at": planned,
            # 响应时长按 SLA 口径看 created_at → responded_at，演示数据必须落在这条口径内
            "created_at": planned - timedelta(hours=2),
            "responded_at": planned - timedelta(hours=1),
            "completed_at": planned + (timedelta(days=2) if late else timedelta(minutes=-30)),
        }
        if order is not None:
            for key, value in fields.items():
                setattr(order, key, value)
            continue
        db.add(
            MaintenanceOrder(
                site_id=site.id,
                code=code,
                title=f"物业化管护（{categories[index % len(categories)]}）",
                description="演示数据：按合同开展日常管护。",
                assignee="物业驻场",
                status="done",
                score=92,
                acceptance_note="演示数据：验收合格。",
                **fields,
            )
        )
        created["maintenance"] += 1

    return created


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--site-id", type=int)
    parser.add_argument("--days", type=int, default=30, help="观测与运行记录的回溯天数")
    parser.add_argument("--hours", type=int, default=0, help="只刷新最近 N 小时（覆盖 --days）")
    parser.add_argument("--interval", type=int, default=10, choices=[5, 10, 15, 30, 60])
    parser.add_argument("--no-history", action="store_true", help="只刷 24 小时，不补历史与运行记录")
    args = parser.parse_args()

    window_hours = args.hours or (24 if args.no_history else args.days * 24)
    now = platform_now().replace(second=0, microsecond=0)
    start = now - timedelta(hours=window_hours)
    recent_from = now - timedelta(hours=24)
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

        rows: list[dict] = []
        for station in stations:
            offset_lon, offset_lat = OFFSETS.get(station.code) or DEMO_STATION_OFFSETS.get(station.code, (0.0, 0.0))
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
                history = ts < recent_from
                # 每站按固定步长漏 1% 左右样本，演示到报率有站间差异；最后一个样本必须保留
                if index < len(stamps) - 1 and (index * 7 + station.id * 13) % 97 == 0:
                    continue
                value = value_for(station.code, ts, index == len(stamps) - 1, history=history)
                if value is None:
                    continue
                rows.append(
                    {
                        "site_id": site.id,
                        "station_id": station.id,
                        "metric": station.metric,
                        "ts": ts,
                        "value": value,
                        "quality": "ok",
                        "source": "demo-refresh",
                        "raw": {
                            "protocol": "demo-refresh",
                            "frame": f"7E 7E {station.telemetry_code or station.code} {ts:%m%d%H%M} {value} 演示帧",
                            "note": "演示报文，非现场原始帧",
                        },
                    }
                )
        for chunk in range(0, len(rows), 5000):
            db.execute(insert(Measurement), rows[chunk : chunk + 5000])

        operations = (
            {"duty": 0, "inspection": 0, "maintenance": 0}
            if args.no_history
            else seed_operational_history(db, site, args.days, now)
        )
        seed_demo_capacity_curve(db, site)
        forecast_points = seed_demo_forecast(db, site, force=True)
        # 观测被重写后，按最新实测复核未闭环阈值预警，避免出现“水位已回落、Ⅰ级预警还挂着”。
        closed_alarms = reconcile_with_current(db, site.id)
        db.commit()
        print(
            f"已刷新 {site.name}：{len(stations)} 个测站，{len(rows)} 条观测，"
            f"清除 {removed_mismatch} 条指标不一致记录；时间范围 {start:%m-%d %H:%M}–{now:%m-%d %H:%M}。"
        )
        if not args.no_history:
            print(
                "已补运行记录："
                f"值班 {operations['duty']} 天、巡检 {operations['inspection']} 个任务、"
                f"工单 {operations['maintenance']} 个（均已留缺口用于演示扣分）。"
            )
        if closed_alarms:
            print(f"已按当前实测自动关闭 {len(closed_alarms)} 条不再成立的阈值预警：{closed_alarms}")
        print(f"已刷新演示预报：{forecast_points} 个逐小时时段（非气象部门产品）。")


if __name__ == "__main__":
    main()
