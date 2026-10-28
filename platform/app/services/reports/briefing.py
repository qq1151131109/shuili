"""水情简报/汛情专报：一页纸值班会商材料。

只把已落库的观测、预报留痕和估算结果拼成结论，不调用大模型生成事实。
预报结论明确标注模型与来源，对外发布权限按《水文条例》执行。
"""

from __future__ import annotations

from datetime import datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from ...config import platform_now
from ...models import Alarm, ForecastRun, Measurement, Site, Station
from .. import areal, capacity, forecast, rainfall_forecast
from .templates import BRIEFING_TEMPLATE

DISCLAIMER = (
    "本简报为平台自动汇总，预报成果由简化水量平衡模型计算，不是专业洪水预报，"
    "不得作为调度依据；对外发布须由防汛抗旱指挥机构、水行政主管部门或水文机构统一发布。"
)


def _latest_measurement(db: Session, site_id: int, metric: str) -> tuple | None:
    row = db.execute(
        select(Measurement.ts, Measurement.value)
        .where(
            Measurement.site_id == site_id,
            Measurement.metric == metric,
            Measurement.quality == "ok",
        )
        .order_by(Measurement.ts.desc())
        .limit(1)
    ).first()
    return (row[0], float(row[1])) if row else None


def _peak_text(peak_level: float | None, flood_limit: float | None, crest: float | None) -> str:
    if peak_level is None:
        return "本次预报没有可用的峰值。"
    if crest is not None and peak_level >= crest:
        return f"预报峰值 {peak_level:.2f} m 达到或超过坝顶高程 {crest:.2f} m，属极端情景，必须立即组织会商并按预案处置。"
    if flood_limit is not None and peak_level >= flood_limit:
        return f"预报峰值 {peak_level:.2f} m 超过汛限水位 {flood_limit:.2f} m，应提前会商预泄方案并报调度权限单位批准。"
    if flood_limit is not None:
        return f"预报峰值 {peak_level:.2f} m 低于汛限水位 {flood_limit:.2f} m，仍有 {flood_limit - peak_level:.2f} m 余量。"
    return f"预报峰值 {peak_level:.2f} m。"


def briefing_context(db: Session, site: Site, *, hours: int = 24) -> dict:
    hours = max(1, min(72, hours))
    now = platform_now()
    observed = areal.estimate(db, site.id, 24, method="thiessen", windows=(1, 3, 24), with_grid=False)
    observed_totals = observed.get("window_totals") or {}

    rain_forecast = rainfall_forecast.latest_forecast(db, site.id, hours=24)
    forecast_totals = rain_forecast.get("totals") if rain_forecast.get("available") else None
    rain_source_label = rain_forecast.get("source_label") if rain_forecast.get("available") else None
    rain_forecast_note = None
    if rain_forecast.get("available"):
        # 演示预报的 note 与固定提示会重复，只保留一句明确口径。
        notes = [] if rain_forecast.get("is_demo") else [rain_forecast.get("note") or ""]
        if rain_forecast.get("is_demo"):
            notes.append("当前使用演示预报雨量，不是气象部门预报产品。")
        if rain_forecast.get("stale"):
            notes.append(f"预报已 {rain_forecast.get('stale_hours')} 小时未更新。")
        rain_forecast_note = " ".join(note for note in notes if note)

    water = forecast.latest_water(db, site.id)
    current_level = round(water[1], 3) if water else None
    water_ts = water[0].strftime("%m-%d %H:%M") if water else None
    trend_text = "—"
    if water:
        earlier = db.execute(
            select(Measurement.ts, Measurement.value)
            .where(
                Measurement.site_id == site.id,
                Measurement.metric == "water_level",
                Measurement.quality == "ok",
                Measurement.ts <= water[0] - timedelta(hours=2),
            )
            .order_by(Measurement.ts.desc())
            .limit(1)
        ).first()
        if earlier:
            delta_hours = max(0.1, (water[0] - earlier[0]).total_seconds() / 3600)
            slope = (water[1] - earlier[1]) / delta_hours
            trend_text = f"{slope:+.2f} m/h"
    flood_gap = None
    if current_level is not None and site.flood_limit_level is not None:
        flood_gap = round(current_level - site.flood_limit_level, 3)

    curve = capacity.curve_for_site(db, site.id)
    storage = capacity.storage_at(curve, current_level) if current_level is not None else None

    profile, meta = rainfall_forecast.build_hourly_profile(db, site.id, hours)
    forecast_block = None
    forecast_reason = None
    if profile is not None:
        result = forecast.build_forecast(
            db,
            site,
            hours=hours,
            runoff_coeff=0.55,
            rain_profile=profile,
            rain_meta=meta,
        )
        if result.get("configured"):
            series = result["series"]
            peak = max(series, key=lambda point: point["level"])
            forecast_block = {
                "peak_level": round(peak["level"], 3),
                "peak_ts": datetime.fromisoformat(peak["ts"]).strftime("%m-%d %H:%M"),
                "hours": hours,
                "rain_total_mm": round(result["assumptions"].get("rain_total_mm") or 0, 1),
                "current_level": round(result["current"]["level"], 3),
                "model": result.get("model") or "simplified-water-balance-v1",
                "flood_text": _peak_text(peak["level"], site.flood_limit_level, site.crest_elevation),
            }
        else:
            forecast_reason = result.get("warning")
    else:
        forecast_reason = meta.get("reason")

    rain_capacity = None
    if current_level is not None and site.flood_limit_level is not None:
        rain_capacity = capacity.rain_capacity(site, curve, current_level, site.flood_limit_level, 0.35)
    if rain_capacity and rain_capacity.get("available") and rain_capacity.get("capacity_mm") is not None:
        capacity_text = (
            f"按库容曲线和径流系数 {rain_capacity.get('runoff_coeff')} 估算，"
            f"距汛限还可容纳约 {rain_capacity['capacity_mm']} mm 降雨，"
            f"对应剩余调蓄库容 {rain_capacity['remaining_storage_wan_m3']} 万m³。"
        )
        if not (curve and curve.calibrated):
            capacity_text += " 库容曲线未率定，结果存在系统偏差。"
    elif rain_capacity:
        capacity_text = rain_capacity.get("reason") or "纳雨能力数据不足。"
    else:
        capacity_text = "缺少当前水位或汛限水位，无法估算纳雨能力。"

    alarms = list(
        db.scalars(
            select(Alarm)
            .where(Alarm.site_id == site.id, Alarm.status.in_(["open", "acked"]))
            .order_by(Alarm.triggered_at.desc())
            .limit(8)
        ).all()
    )
    alarm_counts = {
        "open": len(alarms),
        "level1": sum(1 for alarm in alarms if alarm.level == 1),
        "forecast": sum(1 for alarm in alarms if alarm.trigger_kind == "forecast-rainfall"),
    }
    stations = list(db.scalars(select(Station).where(Station.site_id == site.id)).all())
    station_online = sum(1 for station in stations if station.status == "online")

    gate_text = None
    gate = _latest_measurement(db, site.id, "gate")
    if gate:
        gate_text = f"溢洪道闸门开度 {gate[1]:.1f}%（{gate[0].strftime('%m-%d %H:%M')}）"

    conclusion_parts = []
    if current_level is not None:
        flood_phrase = ""
        if flood_gap is not None:
            flood_phrase = f"，{'高于' if flood_gap >= 0 else '低于'}汛限 {abs(flood_gap):.2f} m"
        conclusion_parts.append(f"截至 {water_ts}，库水位 {current_level:.2f} m{flood_phrase}。")
    if observed_totals.get("24h") is not None:
        conclusion_parts.append(f"近 24 小时面雨量约 {observed_totals['24h']} mm。")
    if forecast_block:
        conclusion_parts.append(
            f"未来 {forecast_block['hours']} 小时预报面雨量 {forecast_block['rain_total_mm']} mm，"
            f"预计最高水位 {forecast_block['peak_level']:.2f} m（{forecast_block['peak_ts']}）。"
        )
    elif forecast_reason:
        conclusion_parts.append(f"当前无法形成预报结论：{forecast_reason}。")
    if rain_capacity and rain_capacity.get("available") and rain_capacity.get("capacity_mm") is not None:
        conclusion_parts.append(f"当前纳雨能力约 {rain_capacity['capacity_mm']} mm。")
    if alarm_counts["open"]:
        conclusion_parts.append(f"未闭环预警 {alarm_counts['open']} 条，需按预案核实处置。")

    peak_level = forecast_block["peak_level"] if forecast_block else None
    if peak_level is not None and site.crest_elevation is not None and peak_level >= site.crest_elevation:
        suggestion = "建议立即组织会商，按预案转移下游风险并加密监测。"
    elif peak_level is not None and site.flood_limit_level is not None and peak_level >= site.flood_limit_level:
        suggestion = "建议提前会商预泄方案，按调度权限报批后执行。"
    elif (rain_forecast.get("totals") or {}).get("24h", 0) >= 25:
        suggestion = "建议保持值班值守，关注降雨与水位发展，做好预泄准备。"
    else:
        suggestion = "建议维持常态值班，持续关注气象与水位变化。"
    conclusion = "".join(conclusion_parts) + suggestion
    if rain_forecast.get("is_demo"):
        conclusion += "（当前预报雨量为演示数据，不能作为会商依据。）"

    return {
        "site": site,
        "generated_at": now.strftime("%Y-%m-%d %H:%M"),
        "period_label": f"近 {hours} 小时",
        "current_level": current_level,
        "water_ts": water_ts,
        "trend_text": trend_text,
        "flood_gap_text": (
            f"{flood_gap:+.2f} m" if flood_gap is not None else "—"
        ),
        "current_storage_wan_m3": round(storage, 1) if storage is not None else None,
        "capacity_curve": curve,
        "observed_totals": observed_totals,
        "areal_method": observed.get("method_label") or "算术平均",
        "forecast_totals": forecast_totals,
        "rain_source_label": rain_source_label,
        "rain_forecast_note": rain_forecast_note,
        "forecast": forecast_block,
        "forecast_reason": forecast_reason,
        "capacity_text": capacity_text,
        "alarm_counts": alarm_counts,
        "alarms": alarms,
        "station_online": station_online,
        "station_total": len(stations),
        "gate_text": gate_text,
        "conclusion": conclusion,
        "disclaimer": DISCLAIMER,
    }


def briefing_html(db: Session, site: Site, *, hours: int = 24) -> str:
    return BRIEFING_TEMPLATE.render(**briefing_context(db, site, hours=hours))
