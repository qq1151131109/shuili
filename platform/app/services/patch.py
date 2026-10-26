"""通用 PATCH 字段应用：只写可写列，并把 ISO 字符串转成日期/时间。"""

from __future__ import annotations

from datetime import date, datetime

from sqlalchemy import Date, DateTime

from ..config import to_platform_naive


def apply_patch(instance, payload: dict, allowed: set[str] | None = None) -> None:
    columns = {column.name: column for column in instance.__table__.columns}
    for key, value in payload.items():
        if allowed is not None and key not in allowed:
            continue
        column = columns.get(key)
        if column is None or key in {"id", "created_at"}:
            continue
        if isinstance(column.type, DateTime) and isinstance(value, str):
            try:
                value = to_platform_naive(datetime.fromisoformat(value.replace("Z", "+00:00")))
            except ValueError as exc:
                raise ValueError(f"{key} 不是合法时间") from exc
        elif isinstance(column.type, Date) and isinstance(value, str):
            try:
                value = date.fromisoformat(value)
            except ValueError as exc:
                raise ValueError(f"{key} 不是合法日期") from exc
        setattr(instance, key, value)
