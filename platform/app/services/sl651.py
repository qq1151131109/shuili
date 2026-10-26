"""SL651-2014 子集编解码。

依据：
- 帧偏移常量参考 wainshine/SL651 的 constants.py（Apache-2.0）。
- CRC 为 CRC-16/MODBUS（poly 0xA001，init 0xFFFF），测试向量 crc16(b"123456789")==0x4B37。
- 转义：0x7D 0x5E ↔ 0x7E，0x7D 0x5D ↔ 0x7D。

重要限制：
- 本实现覆盖上行定时报/均匀报等常用帧的要素解析，字段偏移需在真实设备上做一次比对。
- 未覆盖图片报、人工置数报、下行配置报的全部字段。
- CRC 校验失败不丢弃数据，而是标记 crc_ok=False，由上层决定质量位。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime

START = 0x7E
START_BYTES = bytes([START, START])
ESC = 0x7D
ESC_7E = 0x5E
ESC_7D = 0x5D
STX = 0x02

# 功能码
FUNC_LINK = 0x2F
FUNC_TEST = 0x30
FUNC_UNIFORM = 0x31
FUNC_TIMED = 0x32
FUNC_EXTRA = 0x33
FUNC_HOURLY = 0x34
FUNC_MANUAL = 0x35
FUNC_IMAGE = 0x36

# 站类型
STATION_TYPES = {
    0x4B: "reservoir",
    0x50: "rainfall",
    0x48: "river",
    0x5A: "gate",
    0x44: "pump",
    0x54: "tide",
    0x4D: "soil_moisture",
    0x47: "groundwater",
    0x51: "water_quality",
    0x49: "intake",
    0x4F: "outfall",
}

# 常用要素 → 平台 metric
ELEMENT_METRICS = {
    0x1A: "rainfall_1h",
    0x1B: "rainfall_2h",
    0x1C: "rainfall_3h",
    0x1D: "rainfall_6h",
    0x1E: "rainfall_12h",
    0x1F: "rainfall_24h",
    0x20: "rainfall",
    0x21: "rainfall_1min",
    0x22: "rainfall_5min",
    0x23: "rainfall_10min",
    0x24: "rainfall_30min",
    0x26: "rainfall_total",
    0x27: "flow",
    0x30: "outflow_total",
    0x38: "battery_voltage",
    0x39: "water_level",
    0x3A: "water_level_down",
    0x3B: "water_level_up",
    0x45: "status_alarm",
    0xF4: "rainfall_5min",
    0xF5: "water_level_1",
    0xF6: "water_level_2",
    0xF7: "water_level_3",
    0xF8: "water_level_4",
    0xF9: "water_level_5",
    0xFA: "water_level_6",
    0xFB: "water_level_7",
    0xFC: "water_level_8",
    # SL651_CUSTOM 常用
    0x14: "water_level",
    0x15: "water_level",
    0x16: "water_level",
}


def crc16(data: bytes) -> int:
    crc = 0xFFFF
    for byte in data:
        crc ^= byte
        for _ in range(8):
            if crc & 0x0001:
                crc = (crc >> 1) ^ 0xA001
            else:
                crc >>= 1
    return crc & 0xFFFF


def escape(data: bytes) -> bytes:
    out = bytearray()
    for byte in data:
        if byte == 0x7E:
            out.extend([ESC, ESC_7E])
        elif byte == 0x7D:
            out.extend([ESC, ESC_7D])
        else:
            out.append(byte)
    return bytes(out)


def unescape(data: bytes) -> bytes:
    out = bytearray()
    i = 0
    while i < len(data):
        if data[i] == ESC and i + 1 < len(data):
            nxt = data[i + 1]
            if nxt == ESC_7E:
                out.append(0x7E)
                i += 2
                continue
            if nxt == ESC_7D:
                out.append(0x7D)
                i += 2
                continue
        out.append(data[i])
        i += 1
    return bytes(out)


def _bcd_to_str(data: bytes) -> str:
    return "".join(f"{(byte >> 4) & 0x0F}{byte & 0x0F}" for byte in data)


def _str_to_bcd(value: str, length: int) -> bytes:
    digits = "".join(ch for ch in value if ch.isdigit()).rjust(length * 2, "0")[: length * 2]
    out = bytearray()
    for i in range(0, len(digits), 2):
        high = int(digits[i], 10)
        low = int(digits[i + 1], 10)
        out.append((high << 4) | low)
    return bytes(out)


def parse_def_byte(byte: int) -> tuple[int, int]:
    """返回 (数据字节数, 小数位数)。高 5 位字节数，低 3 位小数位。"""
    return (byte >> 3) & 0x1F, byte & 0x07


@dataclass
class Sl651Element:
    element_id: int
    metric: str
    value: float
    byte_count: int
    decimals: int


@dataclass
class Sl651Frame:
    function_code: int
    station_code: str
    station_type: str
    obs_time: datetime | None
    elements: list[Sl651Element] = field(default_factory=list)
    crc_ok: bool = False
    raw_hex: str = ""


class Sl651Error(ValueError):
    pass


def parse_frame(data: bytes | str) -> Sl651Frame:
    if isinstance(data, str):
        cleaned = data.replace(" ", "").replace("\n", "").replace("\r", "")
        try:
            data = bytes.fromhex(cleaned)
        except ValueError as exc:
            raise Sl651Error("十六进制格式错误") from exc
    if not data:
        raise Sl651Error("空帧")
    if data[0] != START or data[-1] != START:
        raise Sl651Error("帧必须以 0x7E 开始和结束")

    # 去掉首尾全部 0x7E（上行帧常见 7E 7E 双起始符），再反转义
    body = data
    while body and body[0] == START:
        body = body[1:]
    while body and body[-1] == START:
        body = body[:-1]
    payload = unescape(body)
    if len(payload) < 37:
        raise Sl651Error(f"帧长度不足: {len(payload)}")

    try:
        func = payload[9]
    except IndexError as exc:
        raise Sl651Error("缺少功能码") from exc

    # 站码 / 站类型 / 观测时间（偏移见模块说明）
    station_code = _bcd_to_str(payload[22:27])
    station_type = STATION_TYPES.get(payload[27], f"0x{payload[27]:02X}")
    obs_time = _decode_time(payload[30:35])

    # CRC：覆盖 payload 除末尾 2 字节外的全部内容
    crc_ok = False
    if len(payload) >= 2:
        expected = payload[-2] | (payload[-1] << 8)
        crc_ok = crc16(payload[:-2]) == expected

    elements: list[Sl651Element] = []
    idx = 35
    while idx + 1 < len(payload) - 2:
        element_id = payload[idx]
        if element_id in (0xF0, 0xF1, 0xF2, 0xF3):
            # 特殊要素暂不在此处理；跳过 1 字节定义 + 数据
            if idx + 1 >= len(payload) - 2:
                break
            nbytes, _ = parse_def_byte(payload[idx + 1])
            idx += 2 + nbytes
            continue
        nbytes, decimals = parse_def_byte(payload[idx + 1])
        if nbytes == 0 or idx + 2 + nbytes > len(payload) - 2:
            break
        raw_value = int.from_bytes(payload[idx + 2 : idx + 2 + nbytes], "big", signed=False)
        value = raw_value / (10**decimals) if decimals else float(raw_value)
        metric = ELEMENT_METRICS.get(element_id)
        if metric:
            elements.append(
                Sl651Element(
                    element_id=element_id,
                    metric=metric,
                    value=float(value),
                    byte_count=nbytes,
                    decimals=decimals,
                )
            )
        idx += 2 + nbytes

    return Sl651Frame(
        function_code=func,
        station_code=station_code,
        station_type=station_type,
        obs_time=obs_time,
        elements=elements,
        crc_ok=crc_ok,
        raw_hex=data.hex().upper(),
    )


def _decode_time(data: bytes) -> datetime | None:
    if len(data) < 5:
        return None
    year, month, day, hour, minute = data[:5]
    try:
        return datetime(2000 + year, month, day, hour, minute)
    except ValueError:
        return None


def encode_frame(
    station_code: str,
    *,
    function_code: int = FUNC_TIMED,
    station_type: int = 0x4B,
    obs_time: datetime | None = None,
    elements: list[tuple[int, float, int, int]] | None = None,
    center: int = 0,
    password: int = 0,
    serial: int = 1,
) -> bytes:
    """构造上行帧，供模拟器与测试使用。

    elements: [(element_id, value, byte_count, decimals), ...]
    """
    obs_time = obs_time or datetime.now()
    header = (
        center.to_bytes(2, "big")
        + _str_to_bcd(station_code, 5)
        + password.to_bytes(2, "big")
        + bytes([function_code, 0x00])
    )
    body = bytearray()
    body.append(STX)
    body.extend(serial.to_bytes(2, "big"))
    body.extend(
        bytes(
            [
                max(0, obs_time.year - 2000),
                obs_time.month,
                obs_time.day,
                obs_time.hour,
                obs_time.minute,
                obs_time.second,
            ]
        )
    )
    body.extend([0xF1, 0xF1])
    body.extend(_str_to_bcd(station_code, 5))
    body.append(station_type)
    body.extend([0xF0, 0xF0])
    body.extend(
        bytes(
            [
                max(0, obs_time.year - 2000),
                obs_time.month,
                obs_time.day,
                obs_time.hour,
                obs_time.minute,
            ]
        )
    )
    for element_id, value, nbytes, decimals in elements or []:
        raw = int(round(value * (10**decimals)))
        max_value = (1 << (8 * nbytes)) - 1
        if raw < 0 or raw > max_value:
            raise Sl651Error(f"要素 0x{element_id:02X} 数值 {value} 超出 {nbytes} 字节范围")
        body.append(element_id)
        body.append(((nbytes & 0x1F) << 3) | (decimals & 0x07))
        body.extend(raw.to_bytes(nbytes, "big"))

    payload = header + bytes(body)
    crc = crc16(payload)
    framed = START_BYTES + escape(payload + crc.to_bytes(2, "little")) + bytes([START])
    return framed


def decode_to_measurements(frame: Sl651Frame) -> list[tuple[str, float]]:
    """把帧内要素转成 (metric, value) 列表；同一 metric 多值保留最后一个。"""
    latest: dict[str, float] = {}
    for element in frame.elements:
        latest[element.metric] = element.value
    return list(latest.items())


def extract_frames(buffer: bytes) -> tuple[list[bytes], bytes]:
    """从 TCP 字节流中切出完整 SL651 帧，返回 (帧列表, 剩余半包)。

    支持单 0x7E 或双 0x7E 起始；帧内 0x7E 已在发送端转义为 7D 5E，因此可直接按 0x7E 边界切分。
    """
    frames: list[bytes] = []
    data = bytearray(buffer)
    while True:
        start = data.find(START)
        if start < 0:
            return frames, b""
        if start > 0:
            del data[:start]
        end = data.find(START, 1)
        if end < 0:
            return frames, bytes(data)
        if end == 1:
            # 双起始符 7E 7E，继续找结束符
            end = data.find(START, 2)
            if end < 0:
                return frames, bytes(data)
        frames.append(bytes(data[: end + 1]))
        del data[: end + 1]
