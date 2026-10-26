"""断网续传模拟器：生成一段历史观测，按批次补传到平台。

用法：
    python scripts/backfill_simulator.py --hours 24 --interval 10
    python scripts/backfill_simulator.py --hours 72 --interval 5 --replay
"""

from __future__ import annotations

import argparse
import math
import random
import sys
from datetime import datetime, timedelta
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.config import platform_now  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description="SL651/HTTP 断网续传模拟器")
    parser.add_argument("--base-url", default="http://127.0.0.1:8796")
    parser.add_argument("--api-key", default="dev-ingest-key")
    parser.add_argument("--station", default="3120010001")
    parser.add_argument("--hours", type=float, default=24)
    parser.add_argument("--interval", type=float, default=10, help="补传间隔（分钟）")
    parser.add_argument("--batch-id", default="")
    parser.add_argument("--replay", action="store_true", help="同一批次重复提交，验证幂等")
    args = parser.parse_args()

    end = platform_now()
    start = end - timedelta(hours=args.hours)
    step = timedelta(minutes=args.interval)
    batch_id = args.batch_id or f"bf-{end:%Y%m%d%H%M%S}"
    items = []
    tick = 0
    current = start
    while current <= end:
        value = 184.2 + 0.8 * math.sin(tick / 24) + random.uniform(-0.02, 0.02)
        items.append({"ts": current.isoformat(), "value": round(value, 3), "metric": "water_level"})
        current += step
        tick += 1

    payload = {"station_code": args.station, "batch_id": batch_id, "items": items}
    print(f"batch={batch_id} items={len(items)} range={items[0]['ts']} ~ {items[-1]['ts']}")

    for attempt in range(2 if args.replay else 1):
        res = httpx.post(
            f"{args.base_url}/api/ingest/backfill",
            json=payload,
            headers={"X-API-Key": args.api_key},
            timeout=60,
        )
        if res.status_code != 200:
            print(f"HTTP {res.status_code}: {res.text[:300]}")
            return 1
        body = res.json()
        print(
            f"attempt {attempt + 1}: accepted={body['accepted']} duplicates={body['duplicates']} "
            f"idempotent={body['idempotent']} alarms={len(body.get('alarms', []))}"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
