"""按保留策略清理历史数据。

默认只清日志和接入批次；观测数据默认全部保留，避免误删报表和整编依据。
示例：
    python scripts/prune_data.py --audit-days 180 --notifications-days 90 --batches-days 90 --dry-run
    python scripts/prune_data.py --measurements-days 1825 --force
"""

from __future__ import annotations

import argparse
import sys
from datetime import timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sqlalchemy import delete, func, select, text  # noqa: E402

from app.config import platform_now, settings  # noqa: E402
from app.db import SessionLocal  # noqa: E402
from app.models import AuditLog, IngestBatch, Measurement, NotificationLog  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description="按保留策略清理历史数据")
    parser.add_argument("--measurements-days", type=int, default=0, help="观测保留天数；0 表示永久保留")
    parser.add_argument("--audit-days", type=int, default=180, help="审计日志保留天数；0 表示永久保留")
    parser.add_argument("--notifications-days", type=int, default=90, help="叫应记录保留天数；0 表示永久保留")
    parser.add_argument("--batches-days", type=int, default=90, help="接入批次保留天数；0 表示永久保留")
    parser.add_argument("--dry-run", action="store_true", help="只统计不删除")
    parser.add_argument("--vacuum", action="store_true", help="SQLite 删除后执行 VACUUM 回收空间")
    parser.add_argument("--force", action="store_true", help="允许观测保留少于 365 天")
    args = parser.parse_args()

    if 0 < args.measurements_days < 365 and not args.force:
        parser.error("观测数据保留少于 365 天会破坏年度报表和整编依据；如确认请加 --force")

    now = platform_now()
    targets = [
        ("观测数据", Measurement, Measurement.ts, args.measurements_days),
        ("审计日志", AuditLog, AuditLog.created_at, args.audit_days),
        ("叫应记录", NotificationLog, NotificationLog.created_at, args.notifications_days),
        ("接入批次", IngestBatch, IngestBatch.created_at, args.batches_days),
    ]
    deleted_total = 0
    with SessionLocal() as db:
        for name, model, column, days in targets:
            if days <= 0:
                print(f"{name}: 永久保留")
                continue
            cutoff = now - timedelta(days=days)
            count = db.scalar(select(func.count()).select_from(model).where(column < cutoff)) or 0
            deleted_total += count
            if args.dry_run:
                print(f"{name}: 将删除 {count} 条（早于 {cutoff:%Y-%m-%d %H:%M}）")
            else:
                db.execute(delete(model).where(column < cutoff))
                print(f"{name}: 已删除 {count} 条（早于 {cutoff:%Y-%m-%d %H:%M}）")
        if not args.dry_run:
            db.commit()
        if args.vacuum and not args.dry_run and settings.database_url.startswith("sqlite"):
            db.execute(text("VACUUM"))
            print("SQLite: 已执行 VACUUM")
    print(f"合计{'将删除' if args.dry_run else '已删除'} {deleted_total} 条")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
