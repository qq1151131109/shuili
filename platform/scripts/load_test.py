#!/usr/bin/env python3
"""接入压测：HTTP 批量/单条写入，输出吞吐与延迟分位。

示例：
    python scripts/load_test.py --base-url http://127.0.0.1:8799 \
        --api-key bench-key --station-code QS-WL-DOWN \
        --metric water_level_down --points 20000 --batch-size 500 --concurrency 4

    # 30 分钟浸泡（每轮时间戳向前平移，避免重复）
    python scripts/load_test.py ... --duration 1800
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import time
from datetime import datetime, timedelta
from pathlib import Path

import httpx


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="水库平台接入压测")
    parser.add_argument("--base-url", default=os.getenv("BASE_URL", "http://127.0.0.1:8796"))
    parser.add_argument("--api-key", default=os.getenv("INGEST_API_KEY", "dev-ingest-key"))
    parser.add_argument("--station-code", default="QS-WL-DOWN")
    parser.add_argument("--metric", default="water_level_down")
    parser.add_argument("--points", type=int, default=10000, help="每轮点数")
    parser.add_argument("--batch-size", type=int, default=500)
    parser.add_argument("--concurrency", type=int, default=4)
    parser.add_argument("--duration", type=int, default=0, help=">0 时按秒数循环浸泡")
    parser.add_argument("--mode", choices=["batch", "single"], default="batch")
    parser.add_argument("--value-base", type=float, default=167.0)
    parser.add_argument("--value-span", type=float, default=2.0, help="值域跨度，0 表示常量")
    parser.add_argument("--json-out", type=Path, default=None)
    parser.add_argument("--fail-on-error", action="store_true")
    return parser.parse_args()


def build_batches(args: argparse.Namespace, round_index: int) -> list[list[dict]]:
    end = datetime.now().replace(microsecond=0) - timedelta(minutes=5)
    start = end - timedelta(minutes=args.points * (round_index + 1))
    items = [
        {
            "station_code": args.station_code,
            "metric": args.metric,
            "value": round(args.value_base + (index % 200) / 200 * args.value_span, 3),
            "ts": (start + timedelta(minutes=index)).isoformat(),
        }
        for index in range(args.points)
    ]
    if args.mode == "single":
        return [[item] for item in items]
    size = max(1, args.batch_size)
    return [items[index : index + size] for index in range(0, len(items), size)]


def percentile(values: list[float], ratio: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    index = min(len(ordered) - 1, int(len(ordered) * ratio))
    return ordered[index]


async def run(args: argparse.Namespace) -> dict:
    headers = {"X-API-Key": args.api_key}
    limits = httpx.Limits(
        max_connections=max(2, args.concurrency * 2),
        max_keepalive_connections=max(2, args.concurrency),
    )
    async with httpx.AsyncClient(
        base_url=args.base_url.rstrip("/"),
        headers=headers,
        timeout=httpx.Timeout(60.0),
        limits=limits,
    ) as client:
        health = await client.get("/api/health")
        if health.status_code != 200 or health.json().get("status") != "ok":
            raise SystemExit(f"服务不可用: {health.status_code} {health.text[:200]}")

        semaphore = asyncio.Semaphore(max(1, args.concurrency))
        client_latencies: list[float] = []
        server_latencies: list[float] = []
        stats = {"accepted": 0, "duplicates": 0, "errors": 0, "error_samples": []}
        requests = 0

        async def send(batch: list[dict]) -> None:
            nonlocal requests
            async with semaphore:
                started = time.perf_counter()
                try:
                    path = "/api/ingest/measurements/batch" if args.mode == "batch" else "/api/ingest/measurements"
                    body = {"items": batch} if args.mode == "batch" else batch[0]
                    response = await client.post(path, json=body)
                    elapsed = time.perf_counter() - started
                    client_latencies.append(elapsed)
                    server_header = response.headers.get("X-Process-Time-Ms")
                    if server_header:
                        server_latencies.append(float(server_header) / 1000)
                    requests += 1
                    if response.status_code != 200:
                        stats["errors"] += 1
                        if len(stats["error_samples"]) < 5:
                            stats["error_samples"].append(
                                f"{response.status_code}: {response.text[:200]}"
                            )
                        return
                    data = response.json()
                    stats["accepted"] += int(data.get("ingested", 0))
                    stats["duplicates"] += int(data.get("duplicates", 0))
                except Exception as exc:  # noqa: BLE001 - 压测需要记录所有失败
                    client_latencies.append(time.perf_counter() - started)
                    stats["errors"] += 1
                    if len(stats["error_samples"]) < 5:
                        stats["error_samples"].append(f"{type(exc).__name__}: {exc}")

        wall_start = time.perf_counter()
        rounds = 0
        while True:
            batches = build_batches(args, rounds)
            await asyncio.gather(*(send(batch) for batch in batches))
            rounds += 1
            if args.duration <= 0 or time.perf_counter() - wall_start >= args.duration:
                break
        wall_seconds = time.perf_counter() - wall_start

    total_points = stats["accepted"] + stats["duplicates"]
    summary = {
        "base_url": args.base_url,
        "mode": args.mode,
        "rounds": rounds,
        "points_per_round": args.points,
        "concurrency": args.concurrency,
        "requests": requests,
        "wall_seconds": round(wall_seconds, 3),
        "points_total": total_points,
        "accepted": stats["accepted"],
        "duplicates": stats["duplicates"],
        "errors": stats["errors"],
        "error_samples": stats["error_samples"],
        "throughput_points_per_second": round(total_points / wall_seconds, 1) if wall_seconds else 0,
        "throughput_requests_per_second": round(requests / wall_seconds, 1) if wall_seconds else 0,
        "client_latency_ms": {
            "p50": round(percentile(client_latencies, 0.50) * 1000, 1),
            "p95": round(percentile(client_latencies, 0.95) * 1000, 1),
            "p99": round(percentile(client_latencies, 0.99) * 1000, 1),
            "max": round(max(client_latencies, default=0) * 1000, 1),
        },
        "server_latency_ms": {
            "p50": round(percentile(server_latencies, 0.50) * 1000, 1),
            "p95": round(percentile(server_latencies, 0.95) * 1000, 1),
            "p99": round(percentile(server_latencies, 0.99) * 1000, 1),
            "max": round(max(server_latencies, default=0) * 1000, 1),
        }
        if server_latencies
        else None,
        "started_at": datetime.now().isoformat(timespec="seconds"),
    }
    return summary


def main() -> None:
    args = parse_args()
    summary = asyncio.run(run(args))
    text = json.dumps(summary, ensure_ascii=False, indent=2)
    print(text)
    if args.json_out:
        args.json_out.parent.mkdir(parents=True, exist_ok=True)
        args.json_out.write_text(text + "\n", encoding="utf-8")
    if args.fail_on_error and summary["errors"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
