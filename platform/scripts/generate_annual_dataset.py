"""生成年度报表基准数据：100 站 × 1 年小时序列，直接写入 PostgreSQL/当前库。

仅供性能测试，不写入演示库。示例：
    DATABASE_URL=postgresql+psycopg://... python scripts/generate_annual_dataset.py \
        --stations 100 --days 365 --output ../docs/tech/evidence/performance/annual-dataset.json
"""

from __future__ import annotations

import argparse
import json
import math
import random
import sys
import time
from datetime import timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sqlalchemy import func, select  # noqa: E402
from sqlalchemy.dialects.postgresql import insert as pg_insert  # noqa: E402
from sqlalchemy.dialects.sqlite import insert as sqlite_insert  # noqa: E402

from app.config import platform_now  # noqa: E402
from app.db import SessionLocal  # noqa: E402
from app.models import Measurement, Site, Station  # noqa: E402

CHUNK = 5000


def insert_rows(db, rows: list[dict]) -> int:
    table = Measurement.__table__
    dialect = db.get_bind().dialect.name
    if dialect in {"postgresql", "postgres"}:
        statement = pg_insert(table).values(rows).on_conflict_do_nothing(
            index_elements=["station_id", "metric", "ts"]
        )
    elif dialect == "sqlite":
        statement = sqlite_insert(table).values(rows).on_conflict_do_nothing(
            index_elements=["station_id", "metric", "ts"]
        )
    else:
        statement = table.insert().values(rows)
    result = db.execute(statement)
    db.commit()
    return result.rowcount or 0


def main() -> int:
    parser = argparse.ArgumentParser(description="生成年度报表性能测试数据")
    parser.add_argument("--site-code", default="", help="默认取第一座水库")
    parser.add_argument("--stations", type=int, default=100)
    parser.add_argument("--days", type=int, default=365)
    parser.add_argument("--interval-minutes", type=int, default=60)
    parser.add_argument("--output", type=Path, default=None)
    args = parser.parse_args()

    with SessionLocal() as db:
        site = (
            db.scalars(select(Site).where(Site.code == args.site_code)).first()
            if args.site_code
            else db.scalars(select(Site).order_by(Site.id)).first()
        )
        if site is None:
            print("没有水库，先初始化数据库", file=sys.stderr)
            return 1

        existing = {
            station.code: station
            for station in db.scalars(select(Station).where(Station.site_id == site.id)).all()
        }
        stations: list[Station] = []
        for index in range(args.stations):
            ratio = index / max(1, args.stations)
            kind = "WL" if ratio < 0.4 else "RG" if ratio < 0.8 else "PZ"
            code = f"ANN-{kind}-{index + 1:03d}"
            station = existing.get(code)
            if station is None:
                metric = {"WL": "water_level", "RG": "rainfall", "PZ": "pore_pressure"}[kind]
                station = Station(
                    site_id=site.id,
                    code=code,
                    name=f"年度基准{'水位' if kind == 'WL' else '雨量' if kind == 'RG' else '渗压'}站 {index + 1:03d}",
                    type={"WL": "water_level", "RG": "rainfall", "PZ": "piezometer"}[kind],
                    metric=metric,
                    unit={"WL": "m", "RG": "mm", "PZ": "kPa"}[kind],
                    range_min=170 if kind == "WL" else 0,
                    range_max=190 if kind == "WL" else 300 if kind == "RG" else 350,
                    accuracy="±1cm" if kind == "WL" else "±4%" if kind == "RG" else "±0.5%FS",
                    expected_interval_minutes=args.interval_minutes,
                    status="online",
                )
                db.add(station)
                stations.append(station)
            else:
                stations.append(station)
        db.commit()
        for station in stations:
            db.refresh(station)

        end = platform_now().replace(second=0, microsecond=0)
        start = end - timedelta(days=args.days)
        before = db.scalar(
            select(func.count()).select_from(Measurement).where(Measurement.source == "annual-benchmark")
        ) or 0
        now = start
        rows: list[dict] = []
        inserted = 0
        tick = 0
        began = time.perf_counter()
        while now <= end:
            for station in stations:
                if station.metric == "rainfall":
                    value = round(max(0.0, 8 + 6 * math.sin(tick / 24) + random.uniform(-2, 2)) / 6, 2)
                elif station.metric == "pore_pressure":
                    value = round(100 + 8 * math.sin(tick / 48) + random.uniform(-0.5, 0.5), 2)
                else:
                    value = round(184.2 + 0.8 * math.sin(tick / 24) + random.uniform(-0.02, 0.02), 3)
                rows.append(
                    {
                        "site_id": site.id,
                        "station_id": station.id,
                        "metric": station.metric,
                        "ts": now,
                        "value": value,
                        "quality": "ok",
                        "source": "annual-benchmark",
                        "raw": None,
                    }
                )
                if len(rows) >= CHUNK:
                    inserted += insert_rows(db, rows)
                    rows.clear()
            now += timedelta(minutes=args.interval_minutes)
            tick += 1
        if rows:
            inserted += insert_rows(db, rows)
        elapsed = time.perf_counter() - began

        total = db.scalar(
            select(func.count()).select_from(Measurement).where(Measurement.source == "annual-benchmark")
        ) or 0
        inserted = max(0, total - before)
        per_station = db.execute(
            select(Measurement.station_id, func.count())
            .where(Measurement.source == "annual-benchmark")
            .group_by(Measurement.station_id)
        ).all()
        summary = {
            "site_id": site.id,
            "site_code": site.code,
            "site_name": site.name,
            "stations": len(stations),
            "days": args.days,
            "interval_minutes": args.interval_minutes,
            "rows_inserted": inserted,
            "rows_total": total,
            "expected_rows": len(stations) * (int(args.days * 24 * 60 / args.interval_minutes) + 1),
            "min_rows_per_station": min((count for _, count in per_station), default=0),
            "max_rows_per_station": max((count for _, count in per_station), default=0),
            "start": start.isoformat(),
            "end": end.isoformat(),
            "insert_seconds": round(elapsed, 3),
            "rows_per_second": round(inserted / elapsed, 1) if elapsed else 0,
        }
        print(json.dumps(summary, ensure_ascii=False, indent=2))
        if args.output:
            args.output.parent.mkdir(parents=True, exist_ok=True)
            args.output.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
