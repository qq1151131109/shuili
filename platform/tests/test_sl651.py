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
            (0x20, 126, 1, 0),  # 0x7E 触发转义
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
    needle = (18520).to_bytes(3, "big")
    idx = bytes(frame).find(needle)
    assert idx > 0
    frame[idx + 2] ^= 0x01  # 篡改数据字节，CRC 必然不匹配
    decoded = sl651.parse_frame(bytes(frame))
    assert decoded.crc_ok is False
    assert decoded.station_code == "3120010001"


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
