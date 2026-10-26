"""SL651 设备模拟器：生成上行帧并通过 HTTP 接入平台。

用法：
    python scripts/sl651_simulator.py --once
    python scripts/sl651_simulator.py --interval 5

默认向本机 8796 端口的 /api/ingest/sl651 发送上游水位帧。
"""

from __future__ import annotations

import argparse
import math
import random
import sys
import time
from datetime import datetime
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.services import sl651  # noqa: E402


def build_frame(station_code: str, level: float, rainfall: float) -> str:
    frame = sl651.encode_frame(
        station_code,
        obs_time=datetime.now(),
        elements=[
            (0x39, round(level, 2), 3, 2),
            (0x20, round(rainfall, 1), 2, 1),
        ],
    )
    return frame.hex().upper()


def main() -> int:
    parser = argparse.ArgumentParser(description="SL651 上行帧模拟器")
    parser.add_argument("--base-url", default="http://127.0.0.1:8796")
    parser.add_argument("--api-key", default="dev-ingest-key")
    parser.add_argument("--station", default="3120010001")
    parser.add_argument("--interval", type=float, default=5.0)
    parser.add_argument("--once", action="store_true")
    parser.add_argument("--level-base", type=float, default=184.2)
    parser.add_argument("--level-amplitude", type=float, default=1.2)
    args = parser.parse_args()

    tick = 0
    while True:
        level = args.level_base + args.level_amplitude * math.sin(tick / 8) + random.uniform(-0.02, 0.02)
        rainfall = 0.0 if random.random() < 0.7 else round(random.uniform(0.2, 6.0), 1)
        hex_frame = build_frame(args.station, level, rainfall)
        try:
            res = httpx.post(
                f"{args.base_url}/api/ingest/sl651",
                json={"hex": hex_frame},
                headers={"X-API-Key": args.api_key},
                timeout=10,
            )
            if res.status_code == 200:
                body = res.json()
                alarms = body.get("alarms", [])
                print(
                    f"[{datetime.now():%H:%M:%S}] {body['station']} 水位={level:.2f}m 雨量={rainfall:.1f}mm "
                    f"crc={body['crc_ok']} 新预警={len(alarms)}"
                )
                for alarm in alarms:
                    print(f"  ! {alarm['level']}级 {alarm['message']}")
            else:
                print(f"HTTP {res.status_code}: {res.text[:200]}")
        except httpx.HTTPError as exc:
            print(f"请求失败: {exc}")
        if args.once:
            return 0
        tick += 1
        time.sleep(max(0.2, args.interval))


if __name__ == "__main__":
    raise SystemExit(main())
