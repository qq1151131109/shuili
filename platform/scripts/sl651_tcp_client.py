"""SL651 TCP 客户端模拟器：向平台的 TCP 接入服务发送上行帧。

用法：
    python scripts/sl651_tcp_client.py --once
    python scripts/sl651_tcp_client.py --interval 5 --level-base 185.7
"""

from __future__ import annotations

import argparse
import math
import random
import socket
import sys
import time
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.services import sl651  # noqa: E402


def build_frame(station_code: str, level: float, rainfall: float) -> bytes:
    return sl651.encode_frame(
        station_code,
        obs_time=datetime.now(),
        elements=[
            (0x39, round(level, 2), 3, 2),
            (0x20, round(rainfall, 1), 2, 1),
        ],
    )


def main() -> int:
    parser = argparse.ArgumentParser(description="SL651 TCP 客户端模拟器")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=9500)
    parser.add_argument("--station", default="3120010001")
    parser.add_argument("--interval", type=float, default=5.0)
    parser.add_argument("--once", action="store_true")
    parser.add_argument("--level-base", type=float, default=184.2)
    parser.add_argument("--level-amplitude", type=float, default=1.2)
    args = parser.parse_args()

    sock = socket.create_connection((args.host, args.port), timeout=10)
    print(f"connected {args.host}:{args.port}")
    tick = 0
    try:
        while True:
            level = args.level_base + args.level_amplitude * math.sin(tick / 8) + random.uniform(-0.02, 0.02)
            rainfall = 0.0 if random.random() < 0.7 else round(random.uniform(0.2, 6.0), 1)
            frame = build_frame(args.station, level, rainfall)
            sock.sendall(frame)
            print(f"[{datetime.now():%H:%M:%S}] sent {len(frame)} bytes 水位={level:.2f}m 雨量={rainfall:.1f}mm")
            if args.once:
                return 0
            tick += 1
            time.sleep(max(0.2, args.interval))
    finally:
        sock.close()


if __name__ == "__main__":
    raise SystemExit(main())
