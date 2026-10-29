"""SL651 TCP 设备接入服务。

运行：
    python -m app.sl651_server --port 9500

RTU/网关通过 TCP 长连接发送 0x7E 起始的 SL651 上行帧；服务按 0x7E 边界切帧，
解析后写入数据库并触发预警。支持断包/粘包，单帧失败不影响后续帧。
"""

from __future__ import annotations

import argparse
import asyncio
import logging

from .config import settings
from .db import SessionLocal, init_db
from .services import sl651
from .services.ingest import AmbiguousStation, ingest_one, resolve_station

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
logger = logging.getLogger("sl651.server")


def process_frame(frame: bytes) -> dict:
    parsed = sl651.parse_frame(frame)
    with SessionLocal() as db:
        try:
            station = resolve_station(db, parsed.station_code)
        except AmbiguousStation:
            return {
                "station_code": parsed.station_code,
                "error": "测站编码在多个水库重复，请配置按库设备密钥",
                "ingested": 0,
            }
        if station is None:
            return {"station_code": parsed.station_code, "error": "测站未登记", "ingested": 0}
        quality = "ok" if parsed.crc_ok else "suspect"
        ingested = 0
        alarms = []
        for metric, value in sl651.decode_to_measurements(parsed):
            result = ingest_one(
                db,
                station,
                value=value,
                metric=metric,
                ts=parsed.obs_time,
                quality=quality,
                source="sl651-tcp",
                raw={"frame": parsed.raw_hex, "crc_ok": parsed.crc_ok},
            )
            if result is not None:
                ingested += 1
                alarms.extend(result)
        db.commit()
        return {
            "station_code": parsed.station_code,
            "station": station.name,
            "crc_ok": parsed.crc_ok,
            "ingested": ingested,
            "alarms": [{"level": a.level, "message": a.message} for a in alarms],
        }


async def handle_client(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
    peer = writer.get_extra_info("peername")
    logger.info("device connected: %s", peer)
    buffer = b""
    try:
        while True:
            chunk = await reader.read(4096)
            if not chunk:
                break
            frames, buffer = sl651.extract_frames(buffer + chunk)
            for frame in frames:
                try:
                    result = process_frame(frame)
                    if result.get("error"):
                        logger.warning("frame ignored: %s", result)
                    else:
                        logger.info(
                            "ingest %s %s crc=%s new_alarms=%d",
                            result["station"],
                            result["station_code"],
                            result["crc_ok"],
                            len(result["alarms"]),
                        )
                        for alarm in result["alarms"]:
                            logger.warning("alarm L%d %s", alarm["level"], alarm["message"])
                except sl651.Sl651Error as exc:
                    logger.warning("bad frame: %s", exc)
                except Exception as exc:  # 单帧异常不影响连接
                    logger.exception("frame processing failed: %s", exc)
    finally:
        writer.close()
        try:
            await writer.wait_closed()
        except Exception:
            pass
        logger.info("device disconnected: %s", peer)


async def serve(host: str, port: int) -> None:
    init_db()
    server = await asyncio.start_server(handle_client, host, port)
    addresses = ", ".join(str(sock.getsockname()) for sock in server.sockets or [])
    logger.info("SL651 TCP listening on %s", addresses)
    async with server:
        await server.serve_forever()


def main() -> int:
    parser = argparse.ArgumentParser(description="SL651 TCP 接入服务")
    parser.add_argument("--host", default=settings.sl651_tcp_host)
    parser.add_argument("--port", type=int, default=settings.sl651_tcp_port)
    args = parser.parse_args()
    try:
        asyncio.run(serve(args.host, args.port))
    except KeyboardInterrupt:
        return 0
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
