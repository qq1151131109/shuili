"""数字孪生只读快照与场景上下文。

- `/snapshot`：兼容入口，返回测站最新值、过程线、未闭环预警。
- `/context`：三维场景用的单请求上下文，一次返回历史窗口、特征水位、派生量、
  最近一次预报和可上图业务对象，避免三维端多轮请求。

三维插件（TvT.js）通过这两个接口取数，全部按水库隔离；孪生令牌只放行本前缀。
"""

from __future__ import annotations

import math
from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..config import platform_now
from ..db import get_db
from ..models import (
    Alarm,
    DikeSegment,
    DispatchOrder,
    DispatchPlan,
    ForecastRun,
    GaugeCalibration,
    GaugeReading,
    Hazard,
    InspectionPoint,
    InspectionRecord,
    Measurement,
    RiskSource,
    Site,
    Station,
    User,
    VideoChannel,
)
from ..security import decode_token, ensure_site_access, get_current_user, visible_site_ids
from ..services import capacity, runoff
from ..services.metrics import label_for, unit_for

router = APIRouter(prefix="/api/twin", tags=["twin"])

DECIMALS = {
    "m": 2,
    "mm": 2,
    "mm/h": 1,
    "kPa": 1,
    "L/s": 2,
    "%": 0,
    "m³/s": 0,
}

# 三维时间轴用到的指标：按测站 id 最小的站取，和三维适配器“同类取第一条”保持一致。
HISTORY_METRICS = (
    "water_level",
    "water_level_down",
    "rainfall",
    "gate",
    "pore_pressure",
    "displacement",
)

FORECAST_NOTE = "非专业洪水预报，不得作为调度依据；仅展示最近一次预报留痕。"
DERIVED_NOTE = (
    "蓄水量与纳雨能力为概化估算，未考虑曲线未率定误差、泄流与降雨时空分布；"
    "不得作为调度依据。"
)


def _load_site(db: Session, user: User, site_id: int, request: Request) -> Site:
    site = db.get(Site, site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    ensure_site_access(user, site_id)
    authorization = request.headers.get("Authorization", "")
    if authorization.lower().startswith("bearer "):
        claims = decode_token(authorization[7:].strip())
        if claims.get("scope") == "twin" and int(claims.get("site_id", 0)) != site_id:
            raise HTTPException(status_code=403, detail="孪生令牌与水库不匹配")
    return site


def _alarm_payloads(db: Session, site_id: int) -> list[dict]:
    alarms = db.scalars(
        select(Alarm)
        .where(Alarm.site_id == site_id, Alarm.status.in_(["open", "acked"]))
        .order_by(Alarm.triggered_at.desc())
    ).all()
    return [
        {
            "id": alarm.id,
            "station_id": alarm.station_id,
            "level": alarm.level,
            "value": alarm.value,
            "message": alarm.message,
            "status": alarm.status,
            "triggered_at": alarm.triggered_at.isoformat(),
        }
        for alarm in alarms
    ]


def _station_payloads(db: Session, site: Site, points: int) -> list[dict]:
    """测站最新有效值 + 每站最近 `points` 个有效点 + 最新样本质量说明。"""
    now = platform_now()
    stations = db.scalars(select(Station).where(Station.site_id == site.id).order_by(Station.id)).all()
    alarms = db.scalars(
        select(Alarm)
        .where(Alarm.site_id == site.id, Alarm.status.in_(["open", "acked"]))
    ).all()
    highest_level: dict[int, int] = {}
    for alarm in alarms:
        current = highest_level.get(alarm.station_id)
        if current is None or alarm.level < current:
            highest_level[alarm.station_id] = alarm.level

    station_ids = [station.id for station in stations]
    by_station: dict[int, list[Measurement]] = {station.id: [] for station in stations}
    latest_any: dict[int, Measurement] = {}
    if station_ids:
        ranked = (
            select(
                Measurement.id.label("id"),
                func.row_number()
                .over(
                    partition_by=Measurement.station_id,
                    order_by=(Measurement.ts.desc(), Measurement.id.desc()),
                )
                .label("rn"),
            )
            .join(Station, Station.id == Measurement.station_id)
            .where(
                Measurement.site_id == site.id,
                Measurement.station_id.in_(station_ids),
                Measurement.metric == Station.metric,
                Measurement.quality == "ok",
            )
            .subquery()
        )
        measurement_ids = db.scalars(select(ranked.c.id).where(ranked.c.rn <= points)).all()
        if measurement_ids:
            rows = db.scalars(
                select(Measurement)
                .where(Measurement.id.in_(measurement_ids))
                .order_by(Measurement.station_id, Measurement.ts)
            ).all()
            for row in rows:
                by_station.setdefault(row.station_id, []).append(row)

        # 最新一条不限质量，用于说明“当前值是否是历史回退”。
        latest_ranked = (
            select(
                Measurement.id.label("id"),
                func.row_number()
                .over(
                    partition_by=Measurement.station_id,
                    order_by=(Measurement.ts.desc(), Measurement.id.desc()),
                )
                .label("rn"),
            )
            .join(Station, Station.id == Measurement.station_id)
            .where(
                Measurement.site_id == site.id,
                Measurement.station_id.in_(station_ids),
                Measurement.metric == Station.metric,
            )
            .subquery()
        )
        latest_ids = db.scalars(select(latest_ranked.c.id).where(latest_ranked.c.rn == 1)).all()
        if latest_ids:
            for row in db.scalars(select(Measurement).where(Measurement.id.in_(latest_ids))).all():
                latest_any[row.station_id] = row

    payload = []
    for station in stations:
        rows = by_station.get(station.id, [])
        latest = rows[-1] if rows else None
        newest = latest_any.get(station.id)
        quality_note = None
        if newest is not None and newest.quality != "ok":
            quality_label = {"suspect": "可疑", "bad": "剔除"}.get(newest.quality, newest.quality)
            quality_note = f"最新上报数据被标记为{quality_label}，当前展示上一有效值"
        level = highest_level.get(station.id)
        tone = "danger" if level is not None and level <= 2 else "warn" if level is not None else "normal"
        payload.append(
            {
                "id": station.id,
                "code": station.code,
                "telemetry_code": station.telemetry_code,
                "name": station.name,
                "type": station.type,
                "metric": station.metric,
                "metric_label": label_for(station.metric),
                "unit": unit_for(station.metric, station.unit),
                "decimals": DECIMALS.get(station.unit, 2),
                "value": latest.value if latest else None,
                "ts": latest.ts.isoformat() if latest else None,
                "data_age_minutes": (
                    max(0, int((now - latest.ts).total_seconds() // 60)) if latest else None
                ),
                "status": station.status,
                "last_seen_at": station.last_seen_at.isoformat() if station.last_seen_at else None,
                "expected_interval_minutes": station.expected_interval_minutes,
                "quality": latest.quality if latest else None,
                "latest_sample_ts": newest.ts.isoformat() if newest else None,
                "latest_sample_value": newest.value if newest else None,
                "latest_sample_quality": newest.quality if newest else None,
                "quality_note": quality_note,
                "tone": tone,
                "source": "平台实时" if latest else "平台（暂无数据）",
                "series": [{"ts": row.ts.isoformat(), "value": row.value} for row in rows],
            }
        )
    return payload


def _history(db: Session, site_id: int, station_payloads: list[dict], since, until, max_points: int) -> dict:
    """时间窗内的多指标过程线，服务端按点数量步长抽取，不插值、不补造缺测。"""
    series: dict[str, dict] = {}
    for metric in HISTORY_METRICS:
        station = next((item for item in station_payloads if item["metric"] == metric), None)
        if station is None:
            continue
        base = (
            Measurement.site_id == site_id,
            Measurement.station_id == station["id"],
            Measurement.metric == metric,
            Measurement.quality == "ok",
            Measurement.ts >= since,
            Measurement.ts <= until,
        )
        count = db.scalar(select(func.count()).select_from(Measurement).where(*base)) or 0
        entry = {
            "station_id": station["id"],
            "name": station["name"],
            "unit": station["unit"],
            "decimals": station["decimals"],
            "points": [],
        }
        if count:
            stride = max(1, math.ceil(count / max_points))
            ranked = (
                select(
                    Measurement.id.label("id"),
                    func.row_number().over(order_by=Measurement.ts).label("rn"),
                )
                .where(*base)
                .subquery()
            )
            stmt = select(ranked.c.id)
            if stride > 1:
                stmt = stmt.where((ranked.c.rn % stride) == 1)
            ids = db.scalars(stmt).all()
            if ids:
                rows = db.scalars(
                    select(Measurement)
                    .where(Measurement.id.in_(ids))
                    .order_by(Measurement.ts)
                ).all()
                entry["points"] = [{"ts": row.ts.isoformat(), "value": row.value} for row in rows]
        series[metric] = entry
    return {
        "from": since.isoformat() if since else None,
        "to": until.isoformat() if until else None,
        "series": series,
    }


def _forecast(db: Session, site_id: int) -> dict:
    run = db.scalars(
        select(ForecastRun)
        .where(ForecastRun.site_id == site_id)
        .order_by(ForecastRun.issued_at.desc())
        .limit(1)
    ).first()
    if run is None:
        return {
            "available": False,
            "reason": "暂无预报记录",
            "predicted": [],
            "note": FORECAST_NOTE,
        }
    predicted = [
        {"ts": point.get("ts"), "hour": point.get("hour"), "level": point.get("level")}
        for point in (run.predicted or [])
        if isinstance(point, dict) and point.get("ts") is not None
    ]
    return {
        "available": bool(predicted),
        "reason": None if predicted else "最近一次预报没有可用过程点",
        "run_id": run.id,
        "issued_at": run.issued_at.isoformat(),
        "hours": run.hours,
        "predicted": predicted,
        "current_level": run.current_level,
        "total_rain_mm": run.total_rain_mm,
        "rain_source": run.rain_source,
        "rain_is_demo": run.rain_is_demo,
        "model": run.model,
        "note": FORECAST_NOTE,
    }


def _derived(db: Session, site: Site, station_payloads: list[dict]) -> dict:
    level = next((item["value"] for item in station_payloads if item["metric"] == "water_level"), None)
    flood = site.flood_limit_level
    curve = capacity.curve_for_site(db, site.id)
    storage = capacity.storage_at(curve, level) if (curve is not None and level is not None) else None
    flood_storage = (
        capacity.storage_at(curve, flood)
        if (curve is not None and flood is not None)
        else None
    )
    remaining = (
        flood_storage - storage
        if (flood_storage is not None and storage is not None)
        else None
    )
    params = runoff.parameters_for(db, site.id)
    pa_mm = None
    rain_mm = None
    if remaining is not None and remaining >= 0:
        try:
            pa_mm = runoff.antecedent_precipitation(db, site, params)["pa_mm"]
            rain_mm = runoff.rain_capacity_mm(remaining, site, params, pa_mm)
        except Exception:  # noqa: BLE001 - 派生量失败不应影响场景取数
            pa_mm = None
            rain_mm = None
    ratio = None
    if storage is not None and site.total_capacity:
        ratio = round(storage / float(site.total_capacity) * 100, 1)
    return {
        "level": level,
        "storage_wan_m3": round(storage, 2) if storage is not None else None,
        "total_capacity_wan_m3": site.total_capacity,
        "storage_ratio": ratio,
        "flood_limit_level": flood,
        "flood_limit_margin_m": round(flood - level, 2) if (flood is not None and level is not None) else None,
        "remaining_storage_wan_m3": round(remaining, 2) if remaining is not None else None,
        "rain_capacity_mm": round(rain_mm, 1) if rain_mm is not None else None,
        "rain_capacity_pa_mm": round(pa_mm, 1) if pa_mm is not None else None,
        "rain_capacity_method": "库容曲线" if curve is not None else "未配置库容曲线",
        "curve_source": curve.source if curve is not None else None,
        "curve_calibrated": curve.calibrated if curve is not None else None,
        "runoff_model": params.get("model"),
        "note": DERIVED_NOTE,
    }


def _objects(db: Session, site_id: int, stations: list[Station]) -> list[dict]:
    """可上三维的业务对象：巡检点、危险源、堤防分段、视频通道。只有带坐标的才上图。"""
    by_id = {station.id: station for station in stations}
    objects: list[dict] = []

    for point in db.scalars(
        select(InspectionPoint).where(InspectionPoint.site_id == site_id).order_by(InspectionPoint.id)
    ).all():
        objects.append(
            {
                "kind": "inspection",
                "id": point.id,
                "code": point.code,
                "name": point.name,
                "category": point.category,
                "lon": point.lon,
                "lat": point.lat,
                "status": "normal" if point.active else "inactive",
                "detail": f"巡检点 · {point.category}",
            }
        )

    for risk in db.scalars(
        select(RiskSource).where(RiskSource.site_id == site_id).order_by(RiskSource.id)
    ).all():
        objects.append(
            {
                "kind": "risk",
                "id": risk.id,
                "code": risk.code,
                "name": risk.name,
                "lon": risk.lon,
                "lat": risk.lat,
                "status": risk.status,
                "risk_level": risk.risk_level,
                "detail": f"危险源 · {risk.risk_level} 级 · {risk.hazard_type}",
            }
        )

    for segment in db.scalars(
        select(DikeSegment).where(DikeSegment.site_id == site_id).order_by(DikeSegment.id)
    ).all():
        objects.append(
            {
                "kind": "dike",
                "id": segment.id,
                "code": segment.code,
                "name": segment.name,
                "lon": segment.lon,
                "lat": segment.lat,
                "status": segment.status,
                "risk_level": segment.risk_level,
                "detail": f"堤防 · {segment.grade} 级 · {segment.start_station}~{segment.end_station}",
            }
        )

    for channel in db.scalars(
        select(VideoChannel).where(VideoChannel.site_id == site_id).order_by(VideoChannel.id)
    ).all():
        station = by_id.get(channel.station_id) if channel.station_id else None
        objects.append(
            {
                "kind": "video",
                "id": channel.id,
                "code": channel.code,
                "name": channel.name,
                "lon": station.lon if station else None,
                "lat": station.lat if station else None,
                "station_id": channel.station_id,
                "status": channel.status,
                "detail": f"视频 · {channel.source_type} · {channel.status}",
            }
        )

    return objects


def _video_gauge(db: Session, site_id: int, stations: list[Station]) -> list[dict]:
    """视频水尺读数与传感器读数的对照取值。

    只有标定状态为 configured/validated 且配置了基值的测站才换算成水位；
    其余只给出尺面读数并标不可比，避免把未标定的算法值当水位。
    """
    by_id = {station.id: station for station in stations}
    calibrations = db.scalars(
        select(GaugeCalibration)
        .where(GaugeCalibration.site_id == site_id)
        .order_by(GaugeCalibration.id)
    ).all()
    latest: dict[int, GaugeCalibration] = {}
    for calibration in calibrations:
        latest[calibration.station_id] = calibration

    payload: list[dict] = []
    for station_id, calibration in latest.items():
        station = by_id.get(station_id)
        if station is None:
            continue
        reading = db.scalars(
            select(GaugeReading)
            .where(GaugeReading.site_id == site_id, GaugeReading.station_id == station_id)
            .order_by(GaugeReading.captured_at.desc(), GaugeReading.id.desc())
            .limit(1)
        ).first()
        raw = None
        converted = None
        if reading is not None:
            raw = (
                reading.review_value_m
                if reading.review_status == "corrected" and reading.review_value_m is not None
                else reading.level_m
            )
            if (
                raw is not None
                and calibration.base_value_m is not None
                and calibration.status in {"configured", "validated"}
            ):
                converted = round(
                    float(raw) + float(calibration.base_value_m) + float(calibration.correction_m or 0),
                    3,
                )
        payload.append(
            {
                "station_id": station_id,
                "station_code": station.code,
                "station_name": station.name,
                "channel_id": calibration.channel_id,
                "gauge_type": calibration.gauge_type,
                "unit": calibration.unit or "m",
                "calibration_status": calibration.status,
                "base_value_m": calibration.base_value_m,
                "correction_m": calibration.correction_m,
                "captured_at": reading.captured_at.isoformat() if reading else None,
                "raw_level_m": raw,
                "converted_level_m": converted,
                "comparable": converted is not None,
                "reading_status": reading.status if reading else None,
                "review_status": reading.review_status if reading else None,
                "source": reading.source if reading else None,
                "is_sample": bool(
                    (reading is not None and reading.source == "sample")
                    or calibration.status == "sample"
                ),
                "note": "视频读数只在标定已配置/已比测时换算为水位；样例数据不代表现场。",
            }
        )
    return payload


def _inspection(db: Session, site_id: int, points: list[InspectionPoint]) -> dict:
    """巡检成果：未闭环隐患、每个巡检点的最近一次记录、近 48 小时轨迹。"""
    hazards = db.scalars(
        select(Hazard)
        .where(Hazard.site_id == site_id, Hazard.status.in_(["open", "rectifying"]))
        .order_by(Hazard.created_at.desc())
    ).all()
    point_by_id = {point.id: point for point in points}
    hazard_payload = []
    for hazard in hazards:
        point = point_by_id.get(hazard.point_id) if hazard.point_id else None
        hazard_payload.append(
            {
                "id": hazard.id,
                "title": hazard.title,
                "severity": hazard.severity,
                "status": hazard.status,
                "point_id": hazard.point_id,
                "point_name": point.name if point else None,
                "lon": point.lon if point else None,
                "lat": point.lat if point else None,
                "responsible": hazard.responsible,
                "due_at": hazard.due_at.isoformat() if hazard.due_at else None,
            }
        )

    # 只取需要的列：巡检记录的 flags 是 JSON 列，历史库里可能有脏值，
    # 整行 ORM 加载会让一个坏字段把整个三维上下文打 500。
    records = []
    if points:
        records = db.execute(
            select(
                InspectionRecord.point_id,
                InspectionRecord.status,
                InspectionRecord.recorded_at,
                InspectionRecord.recorded_by,
                InspectionRecord.is_backfill,
                InspectionRecord.lon,
                InspectionRecord.lat,
            )
            .where(InspectionRecord.point_id.in_([point.id for point in points]))
            .order_by(InspectionRecord.recorded_at.desc())
            .limit(500)
        ).all()
    last_by_point: dict[int, object] = {}
    for record in records:
        last_by_point.setdefault(record.point_id, record)
    point_payload = [
        {
            "point_id": point.id,
            "code": point.code,
            "name": point.name,
            "last_status": last_by_point[point.id].status if point.id in last_by_point else None,
            "last_at": last_by_point[point.id].recorded_at.isoformat() if point.id in last_by_point else None,
            "last_by": last_by_point[point.id].recorded_by if point.id in last_by_point else None,
            "is_backfill": last_by_point[point.id].is_backfill if point.id in last_by_point else None,
        }
        for point in points
    ]
    since = platform_now() - timedelta(hours=48)
    track = [
        {
            "lon": record.lon,
            "lat": record.lat,
            "status": record.status,
            "recorded_at": record.recorded_at.isoformat(),
        }
        for record in records
        if record.lon is not None and record.lat is not None and record.recorded_at >= since
    ][:200]
    return {
        "hazards": hazard_payload,
        "points": point_payload,
        "track": track,
        "note": "巡检成果来自平台留痕；三维位置按点位经纬度示意配准，不是测绘坐标。",
    }


def _inspection_safe(db: Session, site_id: int, points: list[InspectionPoint]) -> dict:
    """巡检数据坏了也不能把整个三维上下文打掉；只缺这一块并说明原因。"""
    try:
        return _inspection(db, site_id, points)
    except Exception:  # noqa: BLE001 - 场景取数要能降级
        return {
            "hazards": [],
            "points": [],
            "track": [],
            "note": "巡检数据读取失败，暂不上图；其余场景数据不受影响。",
        }


def _dispatch(db: Session, site_id: int) -> dict:
    """调度方案与在途指令，用于三维回放推演；平台不据此自动执行闸门。"""
    plan = db.scalars(
        select(DispatchPlan)
        .where(DispatchPlan.site_id == site_id, DispatchPlan.status == "active")
        .order_by(DispatchPlan.plan_year.desc(), DispatchPlan.id.desc())
        .limit(1)
    ).first()
    order = db.scalars(
        select(DispatchOrder)
        .where(DispatchOrder.site_id == site_id, DispatchOrder.status.in_(["issued", "acknowledged"]))
        .order_by(DispatchOrder.id.desc())
        .limit(1)
    ).first()
    return {
        "plan": {
            "id": plan.id,
            "plan_year": plan.plan_year,
            "plan_type": plan.plan_type,
            "title": plan.title,
            "flood_limit_level": plan.flood_limit_level,
            "max_discharge": plan.max_discharge,
            "approved_by": plan.approved_by,
        }
        if plan
        else None,
        "order": {
            "id": order.id,
            "order_no": order.order_no,
            "title": order.title,
            "instruction": order.instruction,
            "target_level": order.target_level,
            "target_opening_pct": order.target_opening_pct,
            "status": order.status,
            "issued_at": order.issued_at.isoformat() if order.issued_at else None,
            "acknowledged_at": order.acknowledged_at.isoformat() if order.acknowledged_at else None,
        }
        if order
        else None,
        "note": "只做方案回放推演，不生成指令、不自动执行闸门；实际调度以有权单位的指令为准。",
    }


def _sites(db: Session, user: User) -> list[dict]:
    """当前账号可见的水库，供三维大屏切换；不可见的水库不出现。"""
    allowed = visible_site_ids(user)
    stmt = select(Site).order_by(Site.id)
    if allowed is not None:
        stmt = stmt.where(Site.id.in_(allowed))
    return [
        {"id": site.id, "name": site.name, "region": site.region}
        for site in db.scalars(stmt).all()
    ]


def _assimilation(station_payloads: list[dict]) -> dict:
    """多站简化融合：按时效加权求一致值，并给出离散度与置信度。

    这是给三维做一致性提示的加权平均，不是专业数据同化，也不替换单站观测。
    """

    def fuse(metric: str, tolerance: float) -> dict:
        items = [
            item for item in station_payloads
            if item["metric"] == metric and item["value"] is not None
        ]
        if not items:
            return {"available": False, "reason": "无有效测站", "stations": 0}
        weights: list[float] = []
        for item in items:
            age = item.get("data_age_minutes")
            interval = item.get("expected_interval_minutes") or 60
            if age is None:
                weight = 0.5
            else:
                weight = max(0.2, min(1.0, 1 - age / max(interval * 4, 60)))
            if item.get("quality") not in (None, "ok"):
                weight *= 0.5
            weights.append(weight)
        total = sum(weights) or 1.0
        value = sum(float(item["value"]) * weight for item, weight in zip(items, weights)) / total
        values = [float(item["value"]) for item in items]
        spread = max(values) - min(values)
        agreement = max(0.0, min(1.0, 1 - spread / tolerance)) if len(items) > 1 else 0.6
        freshness = total / len(items)
        return {
            "available": True,
            "value": round(value, 3),
            "unit": items[0]["unit"],
            "stations": len(items),
            "spread": round(spread, 3),
            "confidence": round(agreement * freshness, 2),
            "series": [
                {"station_id": item["id"], "name": item["name"], "value": item["value"], "weight": round(weight, 2)}
                for item, weight in zip(items, weights)
            ],
        }

    return {
        "water_level": fuse("water_level", 0.15),
        "rainfall": fuse("rainfall", 2.0),
        "pore_pressure": fuse("pore_pressure", 20.0),
        "note": "简化加权融合，只做多站一致性提示，不是专业数据同化，不替换单站观测。",
    }


@router.get("/snapshot")
def snapshot(
    site_id: int,
    request: Request,
    points: int = Query(default=60, ge=2, le=500),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    site = _load_site(db, user, site_id, request)
    return {
        "site": {
            "id": site.id,
            "code": site.code,
            "name": site.name,
            "region": site.region,
            "flood_limit_level": site.flood_limit_level,
            "crest_elevation": site.crest_elevation,
        },
        "generated_at": platform_now().isoformat(),
        "stations": _station_payloads(db, site, points),
        "alarms": _alarm_payloads(db, site_id),
    }


@router.get("/context")
def context(
    site_id: int,
    request: Request,
    hours: int = Query(default=48, ge=1, le=720),
    points: int = Query(default=240, ge=2, le=1000),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    site = _load_site(db, user, site_id, request)
    now = platform_now()
    since = now - timedelta(hours=hours)
    station_payloads = _station_payloads(db, site, points)
    stations = db.scalars(
        select(Station).where(Station.site_id == site.id).order_by(Station.id)
    ).all()
    points_rows = db.scalars(
        select(InspectionPoint).where(InspectionPoint.site_id == site.id).order_by(InspectionPoint.id)
    ).all()
    return {
        "site": {
            "id": site.id,
            "code": site.code,
            "name": site.name,
            "region": site.region,
            "river": site.river,
            "lon": site.lon,
            "lat": site.lat,
            "flood_limit_level": site.flood_limit_level,
            "crest_elevation": site.crest_elevation,
            "normal_level": site.normal_level,
            "dead_level": site.dead_level,
            "design_flood_level": site.design_flood_level,
            "check_flood_level": site.check_flood_level,
            "total_capacity": site.total_capacity,
            "catchment_area_km2": site.catchment_area_km2,
        },
        "generated_at": now.isoformat(),
        "stations": station_payloads,
        "alarms": _alarm_payloads(db, site_id),
        "history": _history(db, site.id, station_payloads, since, now, points),
        "forecast": _forecast(db, site.id),
        "derived": _derived(db, site, station_payloads),
        "objects": _objects(db, site.id, stations),
        "video_gauge": _video_gauge(db, site.id, list(stations)),
        "inspection": _inspection_safe(db, site.id, list(points_rows)),
        "dispatch": _dispatch(db, site.id),
        "sites": _sites(db, user),
        "assimilation": _assimilation(station_payloads),
    }
