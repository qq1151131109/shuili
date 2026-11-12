"""数字孪生只读快照与场景上下文。

- `/snapshot`：兼容入口，返回测站最新值、过程线、未闭环预警。
- `/context`：三维场景用的单请求上下文，一次返回历史窗口、特征水位、派生量、
  最近一次预报和可上图业务对象，避免三维端多轮请求。

三维插件（TvT.js）通过这两个接口取数，全部按水库隔离；孪生令牌只放行本前缀。
"""

from __future__ import annotations

import math
import re
import statistics
from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..config import platform_now
from ..db import get_db
from ..models import (
    Alarm,
    AlarmRule,
    Asset,
    DikeSegment,
    DispatchOrder,
    DispatchPlan,
    ForecastRun,
    GaugeCalibration,
    GaugeReading,
    Hazard,
    InspectionPoint,
    InspectionRecord,
    KnowledgeDoc,
    Measurement,
    RiskSource,
    Site,
    Station,
    StationInstrument,
    User,
    VideoChannel,
)
from ..security import decode_token, ensure_site_access, get_current_user, visible_site_ids
from ..services import capacity, control_sandbox, flood as flood_service, forecast as forecast_service, rating, runoff, safety, weir as weir_service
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

FORECAST_NOTE = "仅展示最近一次预报留痕。"
DERIVED_NOTE = (
    "蓄水量与纳雨能力为概化估算，未考虑曲线未率定误差、泄流与降雨时空分布。"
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
    # 站点级绝对阈值：详情卡直接显示数值，不用再让用户去预警规则页找
    absolute_rules = db.scalars(
        select(AlarmRule).where(
            AlarmRule.site_id == site.id,
            AlarmRule.enabled.is_(True),
            AlarmRule.rule_type == "threshold",
        )
    ).all()
    thresholds: dict[int, float] = {}
    for rule in absolute_rules:
        if rule.station_id is None or rule.threshold_a is None:
            continue
        if rule.operator not in ("ge", "gt", ">=", ">"):
            continue
        current = thresholds.get(rule.station_id)
        if current is None or float(rule.threshold_a) < current:
            thresholds[rule.station_id] = float(rule.threshold_a)

    station_ids = [station.id for station in stations]
    instruments: dict[int, StationInstrument] = {}
    if station_ids:
        for instrument in db.scalars(
            select(StationInstrument)
            .where(
                StationInstrument.site_id == site.id,
                StationInstrument.station_id.in_(station_ids),
            )
            .order_by(StationInstrument.id)
        ).all():
            instruments[instrument.station_id] = instrument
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

    # GNSS 三分量：东/北/垂各取最新一条有效观测，供三维位移矢量与变形网表使用。
    components: dict[int, dict[str, float]] = {}
    displacement_ids = [station.id for station in stations if station.metric == "displacement"]
    if displacement_ids:
        component_ranked = (
            select(
                Measurement.station_id.label("station_id"),
                Measurement.metric.label("metric"),
                Measurement.value.label("value"),
                func.row_number()
                .over(
                    partition_by=(Measurement.station_id, Measurement.metric),
                    order_by=(Measurement.ts.desc(), Measurement.id.desc()),
                )
                .label("rn"),
            )
            .where(
                Measurement.site_id == site.id,
                Measurement.station_id.in_(displacement_ids),
                Measurement.metric.in_(("displacement_e", "displacement_n", "displacement_u")),
                Measurement.quality == "ok",
            )
            .subquery()
        )
        for row in db.execute(
            select(component_ranked.c.station_id, component_ranked.c.metric, component_ranked.c.value)
            .where(component_ranked.c.rn == 1)
        ).all():
            components.setdefault(row.station_id, {})[row.metric.rsplit("_", 1)[-1]] = float(row.value)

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
        instrument = instruments.get(station.id)
        # GNSS 监测点的业务值是合位移：优先由东/北/垂三分量合成，
        # 历史单标量（早期心跳写入）不参与展示，避免与分量对不上。
        station_components = components.get(station.id)
        display_value = latest.value if latest else None
        if station.metric == "displacement" and station_components and len(station_components) == 3:
            display_value = round(
                math.sqrt(sum(float(value) ** 2 for value in station_components.values())),
                3,
            )
        value_ts = latest.ts.isoformat() if latest else None
        payload.append(
            {
                "id": station.id,
                "site_code": site.code,
                "code": station.code,
                "telemetry_code": station.telemetry_code,
                "name": station.name,
                "type": station.type,
                "metric": station.metric,
                "metric_label": label_for(station.metric),
                "unit": unit_for(station.metric, station.unit),
                "decimals": DECIMALS.get(station.unit, 2),
                "value": display_value,
                "ts": value_ts,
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
                # 证据链：站码、基面、精度、仪器与样本时刻，供三维“证据卡”追溯。
                "datum": station.datum or "",
                "elevation": station.elevation,
                "accuracy": station.accuracy or "",
                "manufacturer": station.manufacturer or "",
                "model": station.model or "",
                "install_date": station.install_date.isoformat() if station.install_date else None,
                "section_id": station.section_id,
                "section_offset_m": station.section_offset_m,
                "gate_no": station.gate_no or "",
                "range_min": station.range_min,
                "range_max": station.range_max,
                # 几何台账：测压管与闸门的静态尺寸，用于二维示意图与三维实体
                "pipe_top_elevation": station.pipe_top_elevation,
                "pipe_bottom_elevation": station.pipe_bottom_elevation,
                "sill_elevation": station.sill_elevation,
                "gate_height_m": station.gate_height_m,
                "gate_width_m": station.gate_width_m,
                "opening_max_m": station.opening_max_m,
                # GNSS 变形网：角色、所属基点与天线高；监测点附最新三分量
                "gnss_role": station.gnss_role or "",
                "gnss_base_code": station.gnss_base_code or "",
                "antenna_height_m": station.antenna_height_m,
                "components": components.get(station.id),
                "threshold": thresholds.get(station.id),
                "instrument": {
                    "name": instrument.name,
                    "model": instrument.model,
                    "serial_no": instrument.serial_no,
                    "manufacturer": instrument.manufacturer,
                    "last_calibrated_on": instrument.last_calibrated_on.isoformat()
                    if instrument.last_calibrated_on
                    else None,
                    "calibration_valid_until": instrument.calibration_valid_until.isoformat()
                    if instrument.calibration_valid_until
                    else None,
                    "certificate_no": instrument.certificate_no,
                    "status": instrument.status,
                }
                if instrument
                else None,
                "lineage": {
                    "site_code": site.code,
                    "station_code": station.code,
                    "telemetry_code": station.telemetry_code,
                    "metric": station.metric,
                    "unit": unit_for(station.metric, station.unit),
                    "datum": station.datum or "",
                    "value_ts": value_ts,
                    "latest_sample_ts": newest.ts.isoformat() if newest else None,
                    "latest_sample_quality": newest.quality if newest else None,
                    "quality_note": quality_note,
                    "data_age_minutes": (
                        max(0, int((now - latest.ts).total_seconds() // 60)) if latest else None
                    ),
                    "expected_interval_minutes": station.expected_interval_minutes,
                    "source": "平台实时" if latest else "平台（暂无数据）",
                },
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


def _forecast(db: Session, site: Site) -> dict:
    run = db.scalars(
        select(ForecastRun)
        .where(ForecastRun.site_id == site.id)
        .order_by(ForecastRun.issued_at.desc())
        .limit(1)
    ).first()
    if run is None:
        return {
            "available": False,
            "reason": "暂无预报记录",
            "predicted": [],
            "summary": None,
            "uncertainty": {
                "available": False,
                "reason": "暂无预报记录",
                "lower": [],
                "upper": [],
            },
            "note": FORECAST_NOTE,
        }
    predicted = []
    for point in run.predicted or []:
        if not isinstance(point, dict) or point.get("ts") is None:
            continue
        item = {"ts": point.get("ts"), "hour": point.get("hour"), "level": point.get("level")}
        for key in ("lower", "upper", "rain_mm", "inflow_m3s", "outflow_m3s"):
            if isinstance(point.get(key), (int, float)):
                item[key] = point[key]
        predicted.append(item)
    summary = None
    if predicted:
        peak = max(predicted, key=lambda item: float(item["level"]))

        def first_at(threshold: float | None) -> dict | None:
            if threshold is None:
                return None
            for item in predicted:
                if float(item["level"]) >= float(threshold):
                    return {
                        "ts": item.get("ts"),
                        "hour": item.get("hour"),
                        "level": item["level"],
                    }
            return None

        flood_at = first_at(site.flood_limit_level)
        crest_at = first_at(site.crest_elevation)
        summary = {
            "peak_level": peak["level"],
            "peak_ts": peak.get("ts"),
            "peak_hour": peak.get("hour"),
            "final_level": predicted[-1]["level"],
            "flood_limit_level": site.flood_limit_level,
            "crest_elevation": site.crest_elevation,
            "flood_limit_at": flood_at,
            "crest_at": crest_at,
            "time_to_flood_limit_h": flood_at.get("hour") if flood_at else None,
            "time_to_crest_h": crest_at.get("hour") if crest_at else None,
            "note": "到达时刻按预报过程逐点判定，未做插值。",
        }
    has_band = bool(predicted) and all(
        isinstance(item.get("lower"), (int, float)) and isinstance(item.get("upper"), (int, float))
        for item in predicted
    )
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
        "summary": summary,
        "uncertainty": {
            "available": has_band,
            "reason": None if has_band else "本次预报未提供逐点不确定区间",
            "lower": [item.get("lower") for item in predicted] if has_band else [],
            "upper": [item.get("upper") for item in predicted] if has_band else [],
            "note": "区间来自预报模型输出，不是频率保证，也不替代专业洪水预报。",
        },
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
    # 特征水位逐级库容：三维水位弹窗的柱状图数据源。库容按曲线内插/外推，
    # 与派生量同一口径；storage_diff 为正表示当前蓄量已超过该特征水位对应的库容。
    reference_levels = []
    for key, label in (
        ("dead_level", "死水位"),
        ("flood_limit_level", "汛限水位"),
        ("normal_level", "正常蓄水位"),
        ("flood_high_level", "防洪高水位"),
        ("design_flood_level", "设计洪水位"),
        ("check_flood_level", "校核洪水位"),
    ):
        level_value = getattr(site, key, None)
        if level_value is None:
            continue
        level_storage = capacity.storage_at(curve, level_value) if curve is not None else None
        reference_levels.append({
            "key": key,
            "label": label,
            "level": level_value,
            "storage_wan_m3": round(level_storage, 2) if level_storage is not None else None,
            "storage_diff_wan_m3": (
                round(storage - level_storage, 2)
                if (level_storage is not None and storage is not None)
                else None
            ),
        })
    reference_levels.sort(key=lambda row: row["level"])

    def _storage_at(value: float | None) -> float | None:
        if curve is None or value is None:
            return None
        return capacity.storage_at(curve, value)

    def _layer(key: str, label: str, low: float | None, high: float | None) -> dict:
        """区间库容：两端都有曲线值才算配置，缺任一特征水位不估算。"""
        low_storage = _storage_at(low)
        high_storage = _storage_at(high)
        volume = (
            high_storage - low_storage
            if (low_storage is not None and high_storage is not None)
            else None
        )
        return {
            "key": key,
            "label": label,
            "from_level": low,
            "to_level": high,
            "volume_wan_m3": round(volume, 2) if volume is not None else None,
            "configured": volume is not None,
        }

    dead_storage = _storage_at(site.dead_level)
    capacity_layers = [
        {
            "key": "dead",
            "label": "死库容",
            "from_level": None,
            "to_level": site.dead_level,
            "volume_wan_m3": round(dead_storage, 2) if dead_storage is not None else None,
            "configured": dead_storage is not None,
        },
        _layer("utilization", "兴利库容", site.dead_level, site.normal_level),
        _layer("flood", "防洪库容", site.flood_limit_level, site.flood_high_level),
        _layer("regulation", "调洪库容", site.flood_limit_level, site.check_flood_level),
    ]
    normal_storage = _storage_at(site.normal_level)
    current_vs_normal = (
        storage - normal_storage
        if (storage is not None and normal_storage is not None)
        else None
    )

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
        "reference_levels": reference_levels,
        "reference_levels_note": (
            "库容按库容曲线内插/外推估算" if curve is not None else "未配置库容曲线，各级库容无法估算"
        ),
        "capacity_layers": capacity_layers,
        "current_vs_normal_storage_wan_m3": (
            round(current_vs_normal, 2) if current_vs_normal is not None else None
        ),
        "curve_source": curve.source if curve is not None else None,
        "curve_calibrated": curve.calibrated if curve is not None else None,
        "runoff_model": params.get("model"),
        "note": DERIVED_NOTE,
    }


def _safety(db: Session, site: Site) -> dict:
    """断面浸润线摘要：渗压站详情卡的下钻数据源（客户 2026-11-04 反馈第 2 条）。

    断面数量很少（演示库 1 个，真实水库一般也就几个），每断面逐测点取最近
    有效观测，开销可控；安全监测页的完整分析仍走 /api/safety/*。
    """
    sections = safety.sections_for_site(db, site.id)
    if not sections:
        return {
            "available": False,
            "sections": [],
            "reason": "还没有登记安全监测断面，无法绘制浸润线",
            "note": safety.NOTE,
        }
    payloads = []
    for section in sections[:4]:
        payload = safety.phreatic(db, site, section, hours=24)
        payloads.append({
            "section": payload["section"],
            "available": payload["available"],
            "points": payload["points"],
            "skipped": payload["skipped"],
            "reservoir_level": payload["reservoir_level"],
            "reason": payload["reason"],
        })
    return {
        "available": any(item["available"] for item in payloads),
        "sections": payloads,
        "note": safety.NOTE,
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


VIDEO_GAUGE_TOLERANCE_M = 0.05


def _video_gauge(
    db: Session,
    site_id: int,
    stations: list[Station],
    station_payloads: list[dict],
) -> list[dict]:
    """视频水尺读数与传感器读数的对照取值。

    只有标定状态为 configured/validated 且配置了基值的测站才换算成水位；
    其余只给出尺面读数并标不可比，避免把未标定的算法值当水位。
    换算成功时给出与同站水位传感器的差值，差值只做一致性提示，不用于修正传感器。
    """
    by_id = {station.id: station for station in stations}
    sensor_by_station = {
        item["id"]: item
        for item in station_payloads
        if item.get("metric") == "water_level"
    }
    channels = {
        channel.id: channel
        for channel in db.scalars(
            select(VideoChannel).where(VideoChannel.site_id == site_id).order_by(VideoChannel.id)
        ).all()
    }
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
        sensor = sensor_by_station.get(station_id)
        sensor_level = sensor.get("value") if sensor else None
        diff = (
            round(converted - float(sensor_level), 3)
            if converted is not None and sensor_level is not None
            else None
        )
        if converted is None:
            compare_tone = "uncomparable"
        elif diff is None:
            compare_tone = "no-sensor"
        elif abs(diff) <= VIDEO_GAUGE_TOLERANCE_M:
            compare_tone = "ok"
        elif abs(diff) <= VIDEO_GAUGE_TOLERANCE_M * 3:
            compare_tone = "warn"
        else:
            compare_tone = "alert"
        channel = channels.get(calibration.channel_id)
        payload.append(
            {
                "station_id": station_id,
                "station_code": station.code,
                "station_name": station.name,
                "channel_id": calibration.channel_id,
                "channel": (
                    {
                        "id": channel.id,
                        "code": channel.code,
                        "name": channel.name,
                        "source_type": channel.source_type,
                        "status": channel.status,
                        "has_preview": bool(channel.preview_video_path),
                    }
                    if channel
                    else None
                ),
                "gauge_type": calibration.gauge_type,
                "unit": calibration.unit or "m",
                "calibration_status": calibration.status,
                "calibrated_at": calibration.calibrated_at.isoformat() if calibration.calibrated_at else None,
                "base_value_m": calibration.base_value_m,
                "correction_m": calibration.correction_m,
                "captured_at": reading.captured_at.isoformat() if reading else None,
                "raw_level_m": raw,
                "converted_level_m": converted,
                "comparable": converted is not None,
                "sensor_level_m": sensor_level,
                "diff_m": diff,
                "tolerance_m": VIDEO_GAUGE_TOLERANCE_M,
                "compare_tone": compare_tone,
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


def _video_sources(db: Session, site_id: int, stations: list[Station]) -> list[dict]:
    """三维场景可用的视频来源。

    只有登记了同源回放文件的通道才给出浏览器可播地址，并明确标成
    simulated=True（演示回放，不是现场实时流）。GB28181/RTSP 实时流必须先由
    网关转成 HLS/WebRTC 并登记播放地址，否则只显示“未接入”，不拿回放冒充直播。
    """
    channels = db.scalars(
        select(VideoChannel).where(VideoChannel.site_id == site_id).order_by(VideoChannel.id)
    ).all()
    station_names = {station.id: station.name for station in stations}
    payload: list[dict] = []
    for channel in channels:
        preview = (channel.preview_video_path or "").strip()
        payload.append(
            {
                "id": channel.id,
                "code": channel.code,
                "name": channel.name,
                "station_id": channel.station_id,
                "station_name": station_names.get(channel.station_id),
                "source_type": channel.source_type,
                "status": channel.status,
                "url": preview,
                "url_kind": "demo-replay" if preview else "",
                "simulated": bool(preview),
                "label": "演示回放" if preview else "未接入实时流",
                "note": (
                    "同源演示回放，用于验证视频墙、投影与识别链路。"
                    if preview
                    else "通道已在台账登记，但没有可播放的浏览器地址；接入网关后再补。"
                ),
            }
        )
    return payload


def _assets(db: Session, site_id: int) -> list[dict]:
    """工程资产台账（闸门、供电、通信、防雷、视频、白蚁等），供三维对象卡片引用。

    资产表只有文字位置，没有经纬度；三维不臆造坐标，只在卡片里给出台账信息。
    """
    now = platform_now()
    rows = db.scalars(
        select(Asset).where(Asset.site_id == site_id).order_by(Asset.category, Asset.code)
    ).all()
    return [
        {
            "id": asset.id,
            "code": asset.code,
            "name": asset.name,
            "category": asset.category,
            "model": asset.model or "",
            "manufacturer": asset.manufacturer or "",
            "status": asset.status,
            "location": asset.location or "",
            "responsible": asset.responsible or "",
            "install_date": asset.install_date.isoformat() if asset.install_date else None,
            "last_check_at": asset.last_check_at.isoformat() if asset.last_check_at else None,
            "next_check_at": asset.next_check_at.isoformat() if asset.next_check_at else None,
            "check_overdue": bool(asset.next_check_at and asset.next_check_at < now),
            "doc_url": asset.doc_url or asset.manual_url or "",
            "located": False,
            "note": "资产台账只有文字位置，未提供经纬度，暂不上三维坐标。",
        }
        for asset in rows
    ]


def _models(db: Session, site: Site, forecast: dict) -> dict:
    """模型清单：把场景里用到的计算模型、数据来源和率定状态摊开，便于追溯。"""
    params = runoff.parameters_for(db, site.id)
    curve = capacity.curve_for_site(db, site.id)
    discharge = rating.curves_for_site(db, site.id)
    calibrations = db.scalars(
        select(GaugeCalibration).where(GaugeCalibration.site_id == site.id)
    ).all()
    validated = [item for item in calibrations if item.status in {"configured", "validated"}]
    return {
        "models": [
            {
                "id": "runoff",
                "name": "产汇流",
                "engine": params.get("model") or "linear",
                "status": "calibrated" if params.get("calibrated") else "manual",
                "inputs": ["预报面雨量", "前期影响雨量", "下垫面参数"],
                "outputs": ["入库流量"],
                "note": params.get("calibration_note") or "参数未率定，结果只作参考。",
            },
            {
                "id": "capacity-curve",
                "name": "水位—库容曲线",
                "engine": "curve-interpolation",
                "status": "ready" if curve is not None else "unconfigured",
                "inputs": ["水位"],
                "outputs": ["蓄水量", "剩余库容", "可纳雨量"],
                "note": (curve.source if curve is not None else "未配置库容曲线，蓄水量回退到库面面积估算"),
            },
            {
                "id": "discharge-curve",
                "name": "水位—流量 / 闸门泄流",
                "engine": "rating-curve",
                "status": "calibrated" if discharge and all(item.calibrated for item in discharge) else ("ready" if discharge else "unconfigured"),
                "inputs": ["水位", "闸门开度"],
                "outputs": ["出库流量"],
                "note": f"共 {len(discharge)} 条曲线" if discharge else "未配置水位—流量曲线",
            },
            {
                "id": "forecast",
                "name": "洪水预报",
                "engine": forecast.get("model") or "simplified-water-balance",
                "status": "ready" if forecast.get("available") else "no-data",
                "inputs": ["近期水位", "预报雨量", "库容曲线", "泄流曲线"],
                "outputs": ["预报水位过程", "到达汛限/坝顶时刻"],
                "last_run": forecast.get("issued_at"),
                "note": "简化水量平衡外推。",
            },
            {
                "id": "assimilation",
                "name": "多站数据融合",
                "engine": "robust-weighted-mean-v1",
                "status": "ready",
                "inputs": ["各站实测值", "数据时效", "质量标记", "仪器精度"],
                "outputs": ["一致性估计", "离散度", "置信度"],
                "note": "只做一致性提示，不是专业数据同化，不替换单站观测。",
            },
            {
                "id": "video-gauge",
                "name": "视频水尺识别",
                "engine": "ocr-gauge",
                "status": "ready" if validated else "unconfigured",
                "inputs": ["视频帧", "水尺基值"],
                "outputs": ["尺面读数", "换算水位", "与传感器差值"],
                "note": f"{len(validated)} 个通道已配置基值" if validated else "没有通道完成标定，读数不换算为水位。",
            },
            {
                "id": "rehearsal",
                "name": "闸门方案预演",
                "engine": "simplified-gate-rehearsal-v1",
                "status": "ready",
                "inputs": ["调度指令目标开度", "当前水位", "泄流曲线"],
                "outputs": ["水位下降过程", "下泄水量"],
                "note": "按开度线性缩放出库，不模拟闸门水力特性与下游演进。",
            },
        ],
        "note": "模型清单只描述场景内实际参与计算的模型与数据；未配置的项照实标未配置。",
    }


def _metadata(site: Site, station_payloads: list[dict]) -> dict:
    """标准与坐标系元数据：让三维画面能说清“数据从哪来、符合哪份规范、哪里还是示意”。"""
    datums = sorted({str(item.get("datum")) for item in station_payloads if item.get("datum")})
    return {
        "coordinate": {
            "input_crs": "EPSG:4326（WGS84 经纬度）",
            "transform": "geoAnchor 局部平面线性配准",
            "anchor": {"lon": site.lon, "lat": site.lat},
            "note": "经纬度到场景为线性近似定位。",
        },
        "elevation": {
            "datums": datums,
            "mixed": len(datums) > 1,
            "note": "测站高程基面取自测站档案；三维竖直方向按坝顶/死水位线性拉伸，混用基面时需先统一。"
            if datums
            else "测站未登记高程基面。",
        },
        "base_layer": {
            "supported": ["GLB（glTF 2.0）", "3D Tiles 1.1（b3dm / i3dm / glb 瓦片）"],
            "unsupported": ["3DGS 高斯泼溅", "OSGB 原始瓦片", "LAS/LAZ 点云"],
            "configured_by": "三维端 data/site.js 的 baseLayer 配置",
            "note": "未配置底板时使用程序化地形。",
        },
        "standards": [
            {
                "code": "SL/T 855—2025",
                "name": "数字孪生水利工程建设技术导则",
                "our_state": "监测数据、部分专业模型与业务应用已接入；地理空间底板、知识驱动预演未交付。",
            },
            {
                "code": "SL/T 837—2025",
                "name": "数字孪生水利数据底板地理空间数据规范",
                "our_state": "仅接入监测与业务数据；DEM/DOM/倾斜摄影/BIM 未交付。",
            },
            {
                "code": "CH/T 9040",
                "name": "三维空间模型瓦片",
                "our_state": "三维端支持 3D Tiles 1.1 瓦片读取；未生成符合规范的瓦片成果。",
            },
        ],
        "honesty": [
            "程序化地形是示意，不冒充实景。",
            "没有 DEM 不画淹没边界，只做水位面与库容概化。",
            "预报与预演记录可追溯。",
            "数据陈旧、离线、未配置如实显示，不伪造成功。",
        ],
    }


def _scenarios(db: Session, site: Site, hours: int = 24) -> dict:
    data = forecast_service.compare_scenarios(db, site, hours)
    data["generated_at"] = platform_now().isoformat()
    return data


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
        "note": "巡检成果来自平台留痕；三维位置按点位经纬度配准。",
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


def _accuracy_sigma(text: str | None, fallback: float) -> float:
    """从“±0.01m / 0.5%FS / 1cm”一类考证文本里取精度，取不到时用容差的三分之一。"""
    if not text:
        return max(fallback / 3, 0.001)
    match = re.search(r"(\d+(?:\.\d+)?)", str(text))
    if not match:
        return max(fallback / 3, 0.001)
    value = float(match.group(1))
    lowered = str(text).lower()
    if "cm" in lowered or "厘米" in lowered:
        value /= 100
    elif "mm" in lowered or "毫米" in lowered:
        value /= 1000
    elif "%" in lowered:
        value = max(fallback * value / 100, 0.001)
    return max(value, 0.0005)


def _assimilation(station_payloads: list[dict]) -> dict:
    """稳健加权状态估计：按时效/质量/精度加权，用 MAD 降权离群站。

    这是给三维做多源一致性提示的估计器，不是专业数据同化（无背景场、无误差协方差传播），
    也不替换单站观测；每个权重与残差都返回，便于在“证据卡”里追溯。
    """

    def fuse(metric: str, tolerance: float) -> dict:
        items = [
            item for item in station_payloads
            if item["metric"] == metric and item["value"] is not None
        ]
        if not items:
            return {"available": False, "reason": "无有效测站", "stations": 0}
        values = [float(item["value"]) for item in items]
        median = statistics.median(values)
        deviations = [abs(value - median) for value in values]
        mad = statistics.median(deviations) if deviations else 0.0
        raw: list[dict] = []
        for item in items:
            age = item.get("data_age_minutes")
            interval = item.get("expected_interval_minutes") or 60
            freshness = 1.0 if age is None else max(0.2, min(1.0, 1 - age / max(interval * 4, 60)))
            quality = 1.0 if item.get("quality") in (None, "ok") else 0.3
            sigma = _accuracy_sigma(item.get("accuracy"), tolerance)
            accuracy_weight = 1.0 / max(sigma * sigma, 1e-6)
            value = float(item["value"])
            outlier = (
                len(items) >= 3
                and mad > 0
                and abs(value - median) > 3 * 1.4826 * mad
            )
            weight = freshness * quality * accuracy_weight * (0.2 if outlier else 1.0)
            raw.append(
                {
                    "station_id": item["id"],
                    "name": item["name"],
                    "code": item.get("code") or "",
                    "value": item["value"],
                    "age_minutes": age,
                    "quality": item.get("quality"),
                    "sigma": round(sigma, 4),
                    "outlier": outlier,
                    "raw_weight": weight,
                }
            )
        total = sum(item["raw_weight"] for item in raw) or 1.0
        value = sum(float(item["value"]) * item["raw_weight"] for item in raw) / total
        residuals = [float(item["value"]) - value for item in raw]
        variance = sum(
            item["raw_weight"] * (float(item["value"]) - value) ** 2 for item in raw
        ) / total
        sigma = math.sqrt(max(variance, 0.0))
        effective_n = max(1, len(raw) - sum(1 for item in raw if item["outlier"]))
        stderr = sigma / math.sqrt(effective_n) if sigma else 0.0
        ci95 = 1.96 * stderr
        spread = max(values) - min(values)
        agreement = max(0.0, min(1.0, 1 - spread / tolerance)) if len(items) > 1 else 0.6
        freshness_mean = sum(
            1.0
            if item["age_minutes"] is None
            else max(0.2, min(1.0, 1 - item["age_minutes"] / max((item.get("expected_interval_minutes") or 60) * 4, 60)))
            for item in raw
        ) / len(raw)
        confidence = max(0.0, min(1.0, agreement * freshness_mean * (1 - 0.15 * sum(1 for item in raw if item["outlier"]))))
        series = []
        for item, residual in zip(raw, residuals):
            weight = item["raw_weight"] / total
            series.append(
                {
                    "station_id": item["station_id"],
                    "name": item["name"],
                    "code": item["code"],
                    "value": item["value"],
                    "weight": round(max(weight, 0.0001), 4),
                    "residual": round(residual, 3),
                    "outlier": item["outlier"],
                    "sigma": item["sigma"],
                    "age_minutes": item["age_minutes"],
                }
            )
        return {
            "available": True,
            "value": round(value, 3),
            "unit": items[0]["unit"],
            "stations": len(items),
            "spread": round(spread, 3),
            "sigma": round(sigma, 3),
            "stderr": round(stderr, 3),
            "ci95": [round(value - ci95, 3), round(value + ci95, 3)],
            "confidence": round(confidence, 2),
            "estimator": "robust-weighted-mean-v1",
            "outliers": sum(1 for item in raw if item["outlier"]),
            "series": series,
        }

    return {
        "water_level": fuse("water_level", 0.15),
        "rainfall": fuse("rainfall", 2.0),
        "pore_pressure": fuse("pore_pressure", 20.0),
        "note": (
            "稳健加权估计：按时效/质量/精度加权，MAD 降权离群站；只做多源一致性提示，"
            "不是专业数据同化，不替换单站观测。"
        ),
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
    forecast = _forecast(db, site)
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
            "flood_high_level": site.flood_high_level,
            "design_flood_level": site.design_flood_level,
            "check_flood_level": site.check_flood_level,
            "total_capacity": site.total_capacity,
            "catchment_area_km2": site.catchment_area_km2,
        },
        "generated_at": now.isoformat(),
        "stations": station_payloads,
        "alarms": _alarm_payloads(db, site_id),
        "history": _history(db, site.id, station_payloads, since, now, points),
        "forecast": forecast,
        "derived": _derived(db, site, station_payloads),
        "objects": _objects(db, site.id, stations),
        "assets": _assets(db, site.id),
        "models": _models(db, site, forecast),
        "metadata": _metadata(site, station_payloads),
        "video_gauge": _video_gauge(db, site.id, list(stations), station_payloads),
        "video_sources": _video_sources(db, site.id, list(stations)),
        "inspection": _inspection_safe(db, site.id, list(points_rows)),
        "dispatch": _dispatch(db, site.id),
        "sites": _sites(db, user),
        "assimilation": _assimilation(station_payloads),
        "safety": _safety(db, site),
    }


@router.get("/scenarios")
def scenarios(
    site_id: int,
    request: Request,
    hours: int = Query(default=24, ge=1, le=72),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """三维端按需拉取情景对比，不放进 10 秒轮询的 /context。"""
    site = _load_site(db, user, site_id, request)
    return _scenarios(db, site, hours)


@router.get("/weir")
def weir(
    site_id: int,
    request: Request,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """量水堰：堰上水位、按堰型公式计算的渗流量与阈值。"""
    site = _load_site(db, user, site_id, request)
    return weir_service.snapshot(db, site)


@router.get("/flood")
def flood(
    site_id: int,
    request: Request,
    release_m3s: float | None = Query(default=None, ge=0, le=5000),
    sections: int = Query(default=12, ge=2, le=40),
    length_m: float = Query(default=5000, ge=500, le=30000),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """下游洪水演进（简化运动波）：断面到达时间与峰值水深，供三维叠地形渲染。"""
    site = _load_site(db, user, site_id, request)
    return flood_service.build_flood(db, site, release_m3s=release_m3s, sections=sections, length_m=length_m)


@router.get("/control/rehearse")
def control_rehearse(
    site_id: int,
    request: Request,
    target_level: float = Query(..., ge=0, le=1000),
    duration_min: int = Query(default=60, ge=5, le=360),
    opening_pct: float | None = Query(default=None, ge=0, le=100),
    mode: str = Query(default="closed", pattern="^(closed|fixed)$"),
    inflow_m3s: float | None = Query(default=None, ge=0, le=10000),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """闸门闭环控制沙盘：只推演，不生成指令、不下发、不写库。"""
    site = _load_site(db, user, site_id, request)
    return control_sandbox.rehearse(
        db,
        site,
        target_level=target_level,
        duration_min=duration_min,
        opening_pct=opening_pct,
        mode=mode,
        inflow_m3s=inflow_m3s,
    )
