from __future__ import annotations

from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from app.config import platform_now, to_platform_naive


def test_utc_input_converted_to_platform_local():
    utc = datetime(2026, 10, 26, 15, 0, tzinfo=timezone.utc)
    assert to_platform_naive(utc) == datetime(2026, 10, 26, 23, 0)


def test_naive_input_passthrough():
    naive = datetime(2026, 10, 26, 23, 0)
    assert to_platform_naive(naive) == naive
    assert to_platform_naive(None) is None


def test_platform_now_is_local_naive():
    current = platform_now()
    assert current.tzinfo is None
    expected = datetime.now(ZoneInfo("Asia/Shanghai")).replace(tzinfo=None)
    assert abs(current - expected) < timedelta(minutes=1)
