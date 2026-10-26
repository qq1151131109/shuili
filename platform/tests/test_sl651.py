from __future__ import annotations

from datetime import datetime

import pytest

from app.services import sl651


def test_crc16_reference_vector():
    assert sl651.crc16(b"123456789") == 0x4B37


def test_frame_roundtrip_with_escape():
    obs = datetime(2026, 10, 26, 12, 30, 15)
    frame = sl651.encode_frame(
        "3120010001",
        obs_time=obs,
        elements=[
            (0x39, 185.62, 3, 2),
            (0x20, 126, 2, 0),  # BCD 单字节最大 99，126 需 2 字节
        ],
    )
    assert b"\x7d\x5e" in frame
    decoded = sl651.parse_frame(frame)
    assert decoded.station_code == "3120010001"
    assert decoded.station_type == "reservoir"
    assert decoded.crc_ok is True
    assert decoded.function_code == sl651.FUNC_TIMED
    assert decoded.obs_time == obs.replace(second=0)
    values = {e.metric: e.value for e in decoded.elements}
    assert values["water_level"] == pytest.approx(185.62)
    assert values["rainfall"] == pytest.approx(126.0)


def test_crc_mismatch_is_flagged_not_dropped():
    frame = bytearray(
        sl651.encode_frame("3120010001", elements=[(0x39, 185.2, 3, 2)])
    )
    needle = bytes.fromhex("018520")  # 185.20 的 3 字节 BCD
    idx = bytes(frame).find(needle)
    assert idx > 0
    frame[idx + 2] ^= 0x01  # 篡改数据字节，CRC 必然不匹配
    decoded = sl651.parse_frame(bytes(frame))
    assert decoded.crc_ok is False
    assert decoded.station_code == "3120010001"


def test_standard_bcd_frame_decodes_values_and_time():
    station = sl651._str_to_bcd("3120010001", 5)
    header = b"\x00\x00" + station + b"\x00\x00" + bytes([sl651.FUNC_TIMED, 0x00])
    body = bytes([sl651.STX]) + (1).to_bytes(2, "big")
    body += bytes.fromhex("261027011000")  # 2026-10-27 01:10:00 BCD
    body += b"\xf1\xf1" + station + b"\x4b" + b"\xf0\xf0"
    body += bytes.fromhex("2610270110")  # 2026-10-27 01:10 BCD
    body += bytes([0x39, 0x23]) + bytes.fromhex("00000550")  # 0.550m
    payload = header + body
    frame = sl651.START_BYTES + sl651.escape(
        payload + sl651.crc16(payload).to_bytes(2, "little")
    ) + bytes([sl651.START])

    decoded = sl651.parse_frame(frame)
    assert decoded.crc_ok is True
    assert decoded.obs_time == datetime(2026, 10, 27, 1, 10)
    assert decoded.elements[0].value == pytest.approx(0.550)


def test_bcd_negative_value_roundtrip():
    obs = datetime(2026, 10, 27, 1, 10)
    frame = sl651.encode_frame(
        "3120010001",
        obs_time=obs,
        elements=[(0x39, -1.25, 3, 2)],
    )
    decoded = sl651.parse_frame(frame)
    assert decoded.elements[0].value == pytest.approx(-1.25)


def test_invalid_frame_rejected():
    with pytest.raises(sl651.Sl651Error):
        sl651.parse_frame("00FF")
    with pytest.raises(sl651.Sl651Error):
        sl651.parse_frame("7E7E")


def test_extract_frames_handles_concat_and_partial():
    f1 = sl651.encode_frame("3120010001", obs_time=datetime(2026, 10, 26, 10, 0), elements=[(0x39, 184.1, 3, 2)])
    f2 = sl651.encode_frame("3120010002", obs_time=datetime(2026, 10, 26, 11, 0), elements=[(0x39, 167.2, 3, 2)])
    frames, rest = sl651.extract_frames(f1 + f2 + f1[:10])
    assert len(frames) == 2
    assert rest == f1[:10]
    assert sl651.parse_frame(frames[0]).station_code == "3120010001"
    assert sl651.parse_frame(frames[1]).station_code == "3120010002"


def test_extract_frames_accepts_single_start_byte():
    frame = sl651.encode_frame("3120010001", elements=[(0x39, 184.1, 3, 2)])
    frames, rest = sl651.extract_frames(frame[1:])
    assert len(frames) == 1
    assert rest == b""
    assert sl651.parse_frame(frames[0]).station_code == "3120010001"
