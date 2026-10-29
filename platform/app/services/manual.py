"""人工观测录入。

自动化设备覆盖不到的观测项（浸润线、渗流量、表面变形、人工水尺读数等）
按规程由技术人员定期实测，这里把它们写进 measurements 主链，使过程线、
浸润线分析和资料整编能看到人工数据。

口径约定（重要）：
- 写入 source="manual"，不改写已有观测，不刷新测站 last_seen_at / 在线状态，
  因为人工到场观测不等于设备在正常上报。
- 到报率、完整率等设备考核指标一律排除人工观测，避免人工补数虚增考核分。
- 与遥测同一条主链，因此仍参与预警判断（人工测出超限同样要报警）。
"""

from __future__ import annotations

from datetime import datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import platform_now, settings, to_platform_naive
from ..models import MANUAL_SOURCE, Alarm, Measurement, Station
from . import observability
from .alarm_engine import evaluate_readings
from .metrics import label_for, unit_for

# 允许人工录入的指标。只收人工能实测的物理量；闸门开度、荷重、电池电压等
# 属于设备状态量，必须由设备上报，不允许人工改写。
MANUAL_METRICS: tuple[str, ...] = (
    "water_level",
    "water_level_up",
    "water_level_down",
    "rainfall",
    "pore_pressure",
    "displacement",
    "flow",
    "evaporation",
    "groundwater",
    "soil_moisture",
)


class DuplicateObservation(Exception):
    """同一测站、指标、时刻已有观测。"""

    def __init__(self, existing: Measurement) -> None:
        super().__init__("duplicate")
        self.existing = existing


def manual_metric_options() -> list[dict]:
    return [
        {"metric": metric, "label": label_for(metric), "unit": unit_for(metric)}
        for metric in MANUAL_METRICS
    ]


def record(
    db: Session,
    *,
    station: Station,
    metric: str,
    value: float,
    ts: datetime | None,
    observer: str,
    weather: str = "",
    note: str = "",
    photo_url: str = "",
) -> tuple[Measurement, list[Alarm]]:
    """写入一条人工观测。调用方负责 commit 与站库权限校验。"""
    when = to_platform_naive(ts) or platform_now()
    existing = db.scalars(
        select(Measurement).where(
            Measurement.station_id == station.id,
            Measurement.metric == metric,
            Measurement.ts == when,
        )
    ).first()
    if existing is not None:
        raise DuplicateObservation(existing)

    record = Measurement(
        site_id=station.site_id,
        station_id=station.id,
        metric=metric,
        ts=when,
        value=float(value),
        quality="ok",
        source=MANUAL_SOURCE,
        raw={
            "observer": observer,
            "weather": weather or "",
            "note": note or "",
            "photo_url": photo_url or "",
            "entered_at": platform_now().isoformat(),
        },
    )
    db.add(record)
    db.flush()

    observability.inc(
        "ros_ingest_points_total",
        {"source": MANUAL_SOURCE, "result": "accepted"},
        1,
    )

    # 与遥测同口径参与预警：只评估时间窗内的观测，历史补录不改变当前预警状态。
    alarms: list[Alarm] = []
    max_age = timedelta(hours=max(1, settings.alarm_eval_max_age_hours))
    if timedelta(0) <= platform_now() - when <= max_age:
        alarms = evaluate_readings(db, station, [(metric, float(value), when)])
    return record, alarms


def describe(row: Measurement, station: Station) -> dict:
    raw = row.raw or {}
    return {
        "id": row.id,
        "site_id": row.site_id,
        "station_id": row.station_id,
        "station_name": station.name,
        "metric": row.metric,
        "metric_label": label_for(row.metric),
        "unit": unit_for(row.metric, station.unit),
        "ts": row.ts,
        "value": row.value,
        "quality": row.quality,
        "source": row.source,
        "observer": str(raw.get("observer") or ""),
        "weather": str(raw.get("weather") or ""),
        "note": str(raw.get("note") or ""),
        "photo_url": str(raw.get("photo_url") or ""),
    }
