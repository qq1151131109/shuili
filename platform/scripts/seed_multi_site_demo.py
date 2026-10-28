#!/usr/bin/env python3
"""为县市场景增加 2 座演示水库（仅演示库）。

默认单库演示保持不变；需要展示多库总览时运行：
    python scripts/seed_multi_site_demo.py
或
    make demo-multi-site

脚本只新增 DEMO-LF / DEMO-ST 两座演示水库及其水位、雨量、预警和一条放水指令，
不改动青山水库数据；重复运行会跳过已存在的演示水库。
"""

from __future__ import annotations

import math
import sys
from datetime import timedelta
from pathlib import Path

from sqlalchemy import select

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.config import platform_now  # noqa: E402
from app.db import SessionLocal  # noqa: E402
from app.models import Alarm, DispatchOrder, Hazard, Measurement, Site, Station  # noqa: E402

PEERS = [
    {
        "code": "DEMO-LF",
        "name": "里畈水库（演示）",
        "region": "浙江 杭州",
        "river": "南苕溪",
        "reservoir_type": "small1",
        "total_capacity": 860.0,
        "normal_level": 121.5,
        "flood_limit_level": 120.8,
        "dead_level": 108.0,
        "crest_elevation": 123.6,
        "dam_height": 32.0,
        "catchment_area_km2": 14.2,
        "surface_area_km2": 0.9,
        "built_year": 1998,
        "safety_category": "一类坝",
        "manager": "临安区水利局",
        "lon": 119.826,
        "lat": 30.263,
        "level_base": 120.97,
        "level_period": 18.0,
        "rain_base": 0.35,
        "rain_station_online": True,
        "alarm": True,
        "dispatch": True,
        "hazard": False,
    },
    {
        "code": "DEMO-ST",
        "name": "水涛庄水库（演示）",
        "region": "浙江 杭州",
        "river": "中苕溪",
        "reservoir_type": "medium",
        "total_capacity": 2100.0,
        "normal_level": 168.0,
        "flood_limit_level": 167.2,
        "dead_level": 150.0,
        "crest_elevation": 171.0,
        "dam_height": 42.0,
        "catchment_area_km2": 28.0,
        "surface_area_km2": 1.6,
        "built_year": 2005,
        "safety_category": "二类坝",
        "manager": "临安区水利局",
        "lon": 119.756,
        "lat": 30.228,
        "level_base": 166.42,
        "level_period": 22.0,
        "rain_base": 0.2,
        "rain_station_online": False,
        "alarm": False,
        "dispatch": False,
        "hazard": True,
    },
]


def _station(site: Site, code: str, name: str, metric: str, unit: str, model: str, now, *, online: bool, offset: tuple[float, float]) -> Station:
    return Station(
        site_id=site.id,
        code=code,
        telemetry_code="",
        name=name,
        type="water_level" if metric == "water_level" else "rainfall",
        metric=metric,
        unit=unit,
        lon=(site.lon or 0) + offset[0],
        lat=(site.lat or 0) + offset[1],
        model=model,
        range_min=0.0 if metric == "rainfall" else 90.0,
        range_max=300.0 if metric == "rainfall" else 200.0,
        accuracy="±4%" if metric == "rainfall" else "±1cm",
        expected_interval_minutes=10,
        status="online" if online else "offline",
        last_seen_at=now if online else now - timedelta(hours=3),
    )


def main() -> None:
    now = platform_now().replace(second=0, microsecond=0)
    with SessionLocal() as db:
        created = []
        for spec in PEERS:
            existing = db.scalars(select(Site).where(Site.code == spec["code"])).first()
            if existing is not None:
                print(f"{spec['name']} 已存在，跳过")
                continue
            site = Site(
                code=spec["code"],
                name=spec["name"],
                region=spec["region"],
                river=spec["river"],
                reservoir_type=spec["reservoir_type"],
                total_capacity=spec["total_capacity"],
                normal_level=spec["normal_level"],
                flood_limit_level=spec["flood_limit_level"],
                dead_level=spec["dead_level"],
                crest_elevation=spec["crest_elevation"],
                dam_height=spec["dam_height"],
                catchment_area_km2=spec["catchment_area_km2"],
                surface_area_km2=spec["surface_area_km2"],
                built_year=spec["built_year"],
                safety_category=spec["safety_category"],
                manager=spec["manager"],
                responsibility={
                    "admin": {"name": "周明", "title": "水利局副局长", "phone": "13800000011"},
                    "management": {"name": "陈杰", "title": "水库管理所主任", "phone": "13800000012"},
                    "patrol": {"name": "吴芳", "title": "巡查员", "phone": "13800000013"},
                },
                lon=spec["lon"],
                lat=spec["lat"],
            )
            db.add(site)
            db.flush()

            level_station = _station(
                site, f"{spec['code']}-WL", "坝前水位站", "water_level", "m", "雷达水位计", now,
                online=True, offset=(0.0, 0.0),
            )
            rain_station = _station(
                site, f"{spec['code']}-RG", "坝上雨量站", "rainfall", "mm", "翻斗式雨量计", now,
                online=spec["rain_station_online"], offset=(0.002, 0.001),
            )
            db.add_all([level_station, rain_station])
            db.flush()

            stamps = []
            cursor = now - timedelta(hours=24)
            while cursor <= now:
                stamps.append(cursor)
                cursor += timedelta(minutes=10)
            for index, ts in enumerate(stamps):
                phase = 2 * math.pi * index / 36
                level = spec["level_base"] + 0.06 * math.sin(phase) + 0.01 * math.sin(phase * 3)
                db.add(
                    Measurement(
                        site_id=site.id,
                        station_id=level_station.id,
                        metric="water_level",
                        ts=ts,
                        value=round(level, 3),
                        quality="ok",
                        source="seed",
                        raw={"demo": True, "peer_site": spec["code"]},
                    )
                )
                if spec["rain_station_online"] or ts <= now - timedelta(hours=3):
                    rain = spec["rain_base"] if index % 7 == 0 else 0.0
                    db.add(
                        Measurement(
                            site_id=site.id,
                            station_id=rain_station.id,
                            metric="rainfall",
                            ts=ts,
                            value=round(rain, 1),
                            quality="ok",
                            source="seed",
                            raw={"demo": True, "peer_site": spec["code"]},
                        )
                    )

            if spec["alarm"]:
                db.add(
                    Alarm(
                        site_id=site.id,
                        station_id=level_station.id,
                        metric="water_level",
                        level=2,
                        value=round(spec["level_base"], 3),
                        message=f"{spec['name']} 坝前水位 {spec['level_base']:.2f}m，已超汛限水位 {spec['flood_limit_level']:.2f}m",
                        status="open",
                        triggered_at=now - timedelta(hours=1),
                        trigger_kind="threshold",
                    )
                )
            if spec["dispatch"]:
                db.add(
                    DispatchOrder(
                        site_id=site.id,
                        order_no=f"DD-{now.year}-101",
                        title="里畈水库预泄调度指令（演示）",
                        instruction="将闸门开度调整至 35%，库水位控制在汛限以下。",
                        basis="演示数据：用于多库总览的调度指令展示。",
                        target_level=spec["flood_limit_level"] - 0.2,
                        target_opening_pct=35.0,
                        status="issued",
                        drafted_by="陈杰",
                        issued_by="周明",
                        issued_at=now - timedelta(hours=2),
                    )
                )
            if spec["hazard"]:
                db.add(
                    Hazard(
                        site_id=site.id,
                        title="坝下排水沟局部淤堵（演示）",
                        severity="medium",
                        description="巡查发现坝下排水沟局部淤堵，需清理并复核排水能力。",
                        status="open",
                    )
                )
            created.append(spec["name"])

        db.commit()
        if created:
            print("已新增演示水库：" + "、".join(created))
            print("管理员可在“多库总览”看到全部演示水库；其他账号仅看到授权范围。")
        else:
            print("没有新增水库。")


if __name__ == "__main__":
    main()
