"""用年度基准数据生成 12 个月整编报告，记录耗时与产物大小。"""

from __future__ import annotations

import argparse
import json
import sys
import time
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sqlalchemy import select  # noqa: E402

from app.config import platform_now  # noqa: E402
from app.db import SessionLocal  # noqa: E402
from app.models import Site, Station  # noqa: E402
from app.services import reports  # noqa: E402


def timed(label: str, func, *args):
    started = time.perf_counter()
    result = func(*args)
    elapsed = time.perf_counter() - started
    if isinstance(result, str):
        size = len(result.encode("utf-8"))
    elif hasattr(result, "getbuffer"):
        size = result.getbuffer().nbytes
    else:
        size = len(result)
    return {"label": label, "seconds": round(elapsed, 3), "bytes": size}, result


def main() -> int:
    parser = argparse.ArgumentParser(description="年度报表性能基准")
    parser.add_argument("--site-code", default="QS001")
    parser.add_argument("--start-year", type=int, default=2025)
    parser.add_argument("--start-month", type=int, default=11)
    parser.add_argument("--months", type=int, default=12)
    parser.add_argument("--output", type=Path, default=None)
    parser.add_argument("--out-dir", type=Path, default=Path("/tmp/ros-annual-reports"))
    args = parser.parse_args()

    args.out_dir.mkdir(parents=True, exist_ok=True)
    results: list[dict] = []
    with SessionLocal() as db:
        site = db.scalars(select(Site).where(Site.code == args.site_code)).first()
        if site is None:
            print(f"水库不存在：{args.site_code}", file=sys.stderr)
            return 1
        water = db.scalars(
            select(Station)
            .where(Station.site_id == site.id, Station.metric == "water_level", Station.code.like("ANN-WL-%"))
            .order_by(Station.id)
        ).first()
        rain = db.scalars(
            select(Station)
            .where(Station.site_id == site.id, Station.metric == "rainfall", Station.code.like("ANN-RG-%"))
            .order_by(Station.id)
        ).first()

        year, month = args.start_year, args.start_month
        for _ in range(args.months):
            row, html = timed(f"integrity.html {year}-{month:02d}", reports.integrity_report_html, db, site, year, month)
            (args.out_dir / f"integrity-{year}-{month:02d}.html").write_text(html, encoding="utf-8")
            results.append(row)
            row, docx = timed(f"integrity.docx {year}-{month:02d}", reports.integrity_report_docx, db, site, year, month)
            (args.out_dir / f"integrity-{year}-{month:02d}.docx").write_bytes(docx.getvalue())
            results.append(row)
            if water is not None:
                row, xlsx = timed(f"water.xlsx {year}-{month:02d}", reports.water_level_report, db, site, water, year, month)
                (args.out_dir / f"water-{year}-{month:02d}.xlsx").write_bytes(xlsx.getvalue())
                results.append(row)
            if rain is not None:
                row, xlsx = timed(f"rain.xlsx {year}-{month:02d}", reports.rainfall_report, db, site, rain, year, month)
                (args.out_dir / f"rain-{year}-{month:02d}.xlsx").write_bytes(xlsx.getvalue())
                results.append(row)
            month += 1
            if month > 12:
                month = 1
                year += 1

        start = datetime(args.start_year, args.start_month, 1)
        end_year = year
        end_month = month
        end = datetime(end_year, end_month, 1)
        row, safety = timed("safety.xlsx full-window", reports.safety_report, db, site, start, end)
        (args.out_dir / "safety-full-window.xlsx").write_bytes(safety.getvalue())
        results.append(row)

    total_seconds = round(sum(item["seconds"] for item in results), 3)
    total_bytes = sum(item["bytes"] for item in results)
    summary = {
        "site_code": args.site_code,
        "months": args.months,
        "reports": len(results),
        "total_seconds": total_seconds,
        "total_bytes": total_bytes,
        "slowest": sorted(results, key=lambda item: item["seconds"], reverse=True)[:5],
        "results": results,
        "out_dir": str(args.out_dir),
        "generated_at": platform_now().isoformat(timespec="seconds"),
    }
    print(json.dumps({key: summary[key] for key in ("site_code", "months", "reports", "total_seconds", "total_bytes", "slowest")}, ensure_ascii=False, indent=2))
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
