"""SL651 TCP 并发压测：多连接并发发送上行帧，统计吞吐与错误。

用法：
    python scripts/sl651_tcp_stress.py --connections 10 --frames 20
"""

from __future__ import annotations

import argparse
import asyncio
import statistics
import sys
import time
from datetime import timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.config import platform_now  # noqa: E402
from app.services import sl651  # noqa: E402


async def worker(worker_id: int, host: str, port: int, frames: int, base) -> int:
    reader, writer = await asyncio.open_connection(host, port)
    sent = 0
    try:
        for index in range(frames):
            ts = base - timedelta(seconds=worker_id * frames + index)
            level = 184.0 + (worker_id % 10) * 0.05 + (index % 5) * 0.01
            frame = sl651.encode_frame(
                "3120010001",
                obs_time=ts,
                elements=[(0x39, round(level, 2), 3, 2), (0x20, 0.0, 2, 1)],
            )
            writer.write(frame)
            await writer.drain()
            sent += 1
    finally:
        writer.close()
        try:
            await writer.wait_closed()
        except Exception:
            pass
    return sent


async def main() -> int:
    parser = argparse.ArgumentParser(description="SL651 TCP 并发压测")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=9500)
    parser.add_argument("--connections", type=int, default=10)
    parser.add_argument("--frames", type=int, default=20)
    args = parser.parse_args()

    base = platform_now()
    started = time.perf_counter()
    results = await asyncio.gather(
        *[worker(index, args.host, args.port, args.frames, base) for index in range(args.connections)],
        return_exceptions=True,
    )
    elapsed = time.perf_counter() - started
    errors = [result for result in results if isinstance(result, Exception)]
    sent = sum(result for result in results if isinstance(result, int))
    throughput = sent / elapsed if elapsed > 0 else 0
    print(
        f"connections={args.connections} frames_per_conn={args.frames} "
        f"sent={sent} errors={len(errors)} elapsed={elapsed:.2f}s throughput={throughput:.1f} frames/s"
    )
    if errors:
        print("first error:", repr(errors[0]))
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
