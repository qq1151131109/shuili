"""省市平台上报：快照打包、HMAC-SHA256 签名、失败重试与对账。

真实省级平台协议各异（有的要求 JSON，有的要求 SL/T 427 或水利部统一接收服务），
这里给出通用 HTTP 通道与签名约定；对接时替换 build_payload / endpoint 即可。
接收方应按 X-Batch-Id 幂等，避免重试造成重复入库。
"""

from __future__ import annotations

import hashlib
import hmac
import json
import uuid
from datetime import timedelta

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import platform_now, settings
from ..models import Alarm, ForecastRun, Measurement, ProvincePushLog, Site, Station
from . import areal, capacity, forecast, forecast_runs, rainfall_forecast
from .metrics import unit_for

USER_AGENT = "reservoir-os-reporting/1.0"


def _hydrology_snapshot(db: Session, site: Site) -> dict:
    """省报附加的水情块：面雨量、降雨预报、预报留痕、误差与纳雨能力。

    所有字段都带 available/source 标记；未接入或未计算时明确为空，不用 0 冒充。
    """
    observed = areal.estimate(db, site.id, 24, method="arithmetic", windows=(1, 3, 24), with_grid=False)
    rain = rainfall_forecast.latest_forecast(db, site.id, hours=24)

    latest_run = db.scalars(
        select(ForecastRun)
        .where(ForecastRun.site_id == site.id)
        .order_by(ForecastRun.issued_at.desc(), ForecastRun.id.desc())
        .limit(1)
    ).first()
    run_payload = None
    if latest_run is not None:
        predicted = latest_run.predicted or []
        peak = max(
            (point for point in predicted if isinstance(point.get("level"), (int, float))),
            key=lambda point: point["level"],
            default=None,
        )
        run_payload = {
            "available": True,
            "issued_at": latest_run.issued_at.isoformat(),
            "hours": latest_run.hours,
            "model": latest_run.model,
            "current_level": latest_run.current_level,
            "rain_source": latest_run.rain_source,
            "rain_is_demo": latest_run.rain_is_demo,
            "total_rain_mm": latest_run.total_rain_mm,
            "peak_level": round(peak["level"], 3) if peak else None,
            "peak_ts": peak.get("ts") if peak else None,
        }

    accuracy = forecast_runs.accuracy(db, site.id, limit=20)
    accuracy_rows = [row for row in accuracy.get("runs", []) if row.get("mae_m") is not None]
    accuracy_payload = None
    if accuracy_rows:
        weights = [max(1, int(row.get("matched") or 1)) for row in accuracy_rows]
        weight_sum = sum(weights)
        accuracy_payload = {
            "runs": len(accuracy_rows),
            "samples": sum(int(row.get("matched") or 0) for row in accuracy_rows),
            "mae_m": round(sum(row["mae_m"] * weight for row, weight in zip(accuracy_rows, weights)) / weight_sum, 3),
            "rmse_m": round(sum(row["rmse_m"] * weight for row, weight in zip(accuracy_rows, weights)) / weight_sum, 3),
            "bias_m": round(sum(row["bias_m"] * weight for row, weight in zip(accuracy_rows, weights)) / weight_sum, 3),
        }

    water = forecast.latest_water(db, site.id)
    curve = capacity.curve_for_site(db, site.id)
    rain_capacity = None
    if water is not None and site.flood_limit_level is not None:
        rain_capacity = capacity.rain_capacity(
            site, curve, float(water[1]), site.flood_limit_level, 0.35
        )
        rain_capacity["capacity_curve_calibrated"] = bool(curve and curve.calibrated)

    return {
        "areal_rainfall": {
            "available": bool(observed.get("available")),
            "hours": 24,
            "mean_mm": observed.get("mean_mm"),
            "method": observed.get("method_label"),
            "window_totals": observed.get("window_totals") or {},
            "stations": [
                {
                    "station_id": row["station_id"],
                    "station_name": row["station_name"],
                    "total_mm": row["total_mm"],
                    "samples": row["samples"],
                    "no_data": row["no_data"],
                }
                for row in observed.get("stations") or []
            ],
            "note": observed.get("note"),
        },
        "rainfall_forecast": {
            "available": bool(rain.get("available")),
            "source": rain.get("source"),
            "source_label": rain.get("source_label"),
            "is_demo": bool(rain.get("is_demo")),
            "issued_at": rain.get("issued_at"),
            "valid_to": rain.get("valid_to"),
            "stale": rain.get("stale"),
            "totals": rain.get("totals") or {},
            "note": rain.get("note") or rain.get("reason"),
        },
        "forecast": run_payload,
        "accuracy": accuracy_payload,
        "rain_capacity": rain_capacity,
        "disclaimer": (
            "预报成果由平台简化水量平衡模型计算，不是专业洪水预报，不得作为调度依据，"
            "不得以水文机构名义对外发布。"
        ),
    }


def build_payload(db: Session, site: Site) -> dict:
    stations = db.scalars(select(Station).where(Station.site_id == site.id)).all()
    measurements = []
    for station in stations:
        if station.metric == "video":
            continue
        latest = db.scalars(
            select(Measurement)
            .where(Measurement.station_id == station.id, Measurement.quality == "ok")
            .order_by(Measurement.ts.desc())
            .limit(1)
        ).first()
        if latest is None:
            continue
        measurements.append(
            {
                "station_code": station.code,
                "telemetry_code": station.telemetry_code,
                "station_name": station.name,
                "metric": latest.metric,
                "value": latest.value,
                "unit": unit_for(latest.metric, station.unit),
                "ts": latest.ts.isoformat(),
                "quality": latest.quality,
                "source": latest.source,
            }
        )
    alarms = db.scalars(
        select(Alarm)
        .where(Alarm.site_id == site.id, Alarm.status.in_(["open", "acked"]))
        .order_by(Alarm.triggered_at.desc())
        .limit(50)
    ).all()
    return {
        "version": "1.1",
        "batch_id": uuid.uuid4().hex,
        "generated_at": platform_now().isoformat(),
        "site": {
            "code": site.code,
            "name": site.name,
            "region": site.region,
            "lon": site.lon,
            "lat": site.lat,
            "flood_limit_level": site.flood_limit_level,
            "crest_elevation": site.crest_elevation,
        },
        "measurements": measurements,
        "alarms": [
            {
                "level": alarm.level,
                "metric": alarm.metric,
                "value": alarm.value,
                "message": alarm.message,
                "status": alarm.status,
                "triggered_at": alarm.triggered_at.isoformat(),
            }
            for alarm in alarms
        ],
        "summary": {
            "station_count": len(stations),
            "measurement_count": len(measurements),
            "open_alarms": len(alarms),
        },
        "hydrology": _hydrology_snapshot(db, site),
    }


def _sign(body: str, key: str) -> str:
    return hmac.new(key.encode(), body.encode(), hashlib.sha256).hexdigest()


def _receipt_error(response: httpx.Response) -> str:
    """解析省级平台回执：只有明确成功码才算发送成功。

    合同字段未固定，因此只在响应体能解析出 code/errcode/success 字段时判定；
    纯文本或非 JSON 回执仍按 HTTP 2xx 视为已接收，并在页面上保留“不代表对方已入库”的提示。
    """
    text = (getattr(response, "text", "") or "").strip()
    if not text:
        return ""
    parser = getattr(response, "json", None)
    if not callable(parser):
        return ""
    try:
        body = parser()
    except Exception:
        return ""
    if not isinstance(body, dict):
        return ""
    for key in ("success", "ok"):
        if key in body and body[key] is False:
            return f"回执 {key}=false：{body.get('message') or body.get('msg') or ''}"[:255]
    for key in ("code", "errcode", "statusCode", "status_code"):
        if key not in body:
            continue
        value = body[key]
        if str(value).lower() in {"0", "200", "success", "ok", "true"}:
            continue
        return f"回执 {key}={value}：{body.get('message') or body.get('msg') or ''}"[:255]
    return ""


def _post(
    url: str,
    body: str,
    key: str,
    batch_id: str,
    timeout: float,
    transport: httpx.BaseTransport | None = None,
) -> tuple[int | None, str]:
    headers = {
        "Content-Type": "application/json; charset=utf-8",
        "User-Agent": USER_AGENT,
        "X-Batch-Id": batch_id,
        "X-Timestamp": platform_now().isoformat(),
    }
    if key:
        headers["X-Signature"] = _sign(body, key)
    try:
        with httpx.Client(timeout=max(1, timeout), transport=transport) as client:
            response = client.post(url, content=body.encode("utf-8"), headers=headers)
        if 200 <= response.status_code < 300:
            return response.status_code, _receipt_error(response)
        return response.status_code, response.text[:255]
    except Exception as exc:
        return None, str(exc)[:255]


def push(
    db: Session,
    site: Site,
    *,
    target_url: str | None = None,
    key: str | None = None,
    timeout: float | None = None,
    transport: httpx.BaseTransport | None = None,
) -> ProvincePushLog:
    url = target_url if target_url is not None else settings.province_report_url
    secret = key if key is not None else settings.province_report_key
    timeout_seconds = timeout if timeout is not None else settings.province_report_timeout_seconds
    payload = build_payload(db, site)
    batch_id = payload["batch_id"]
    body = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    log = ProvincePushLog(
        batch_id=batch_id,
        site_id=site.id,
        target=url[:255] if url else "",
        item_count=len(payload["measurements"]),
        payload_hash=hashlib.sha256(body.encode()).hexdigest(),
        payload=body,
        status="skipped",
        error="未配置上报地址" if not url else "",
        last_attempt_at=platform_now(),
    )
    if url:
        response_code, error = _post(url, body, secret, batch_id, timeout_seconds, transport)
        log.response_code = response_code
        log.status = "sent" if not error else "failed"
        log.error = error
    db.add(log)
    db.flush()
    return log


def retry(db: Session, log: ProvincePushLog, *, transport: httpx.BaseTransport | None = None) -> ProvincePushLog:
    if not settings.province_report_url and not log.target:
        log.status = "skipped"
        log.error = "未配置上报地址"
        log.last_attempt_at = platform_now()
        return log
    target = log.target or settings.province_report_url
    response_code, error = _post(
        target,
        log.payload,
        settings.province_report_key,
        log.batch_id,
        settings.province_report_timeout_seconds,
        transport,
    )
    log.response_code = response_code
    log.status = "sent" if not error else "failed"
    log.error = error
    log.retry_count += 1
    log.last_attempt_at = platform_now()
    db.flush()
    return log


def auto_report(db: Session) -> list[ProvincePushLog]:
    """按启用配置对所有水库推送一次；失败批次立即重试一次。"""
    logs: list[ProvincePushLog] = []
    for site in db.scalars(select(Site).order_by(Site.id)).all():
        log = push(db, site)
        if log.status == "failed":
            retry(db, log)
        logs.append(log)
    db.commit()
    return logs


def status(db: Session, site: Site) -> dict:
    logs = db.scalars(
        select(ProvincePushLog)
        .where(ProvincePushLog.site_id == site.id)
        .order_by(ProvincePushLog.created_at.desc())
        .limit(50)
    ).all()
    latest_measurement = db.scalars(
        select(Measurement)
        .where(Measurement.site_id == site.id, Measurement.quality == "ok")
        .order_by(Measurement.ts.desc())
        .limit(1)
    ).first()
    last_success = next((log for log in logs if log.status == "sent"), None)
    now = platform_now()
    lag_minutes = None
    if last_success and last_success.created_at:
        lag_minutes = round((now - last_success.created_at).total_seconds() / 60, 1)
    latest_ts = latest_measurement.ts if latest_measurement else None
    reconciled = bool(
        last_success
        and latest_ts
        and last_success.last_attempt_at
        and last_success.last_attempt_at >= latest_ts
    )
    return {
        "enabled": settings.province_report_enabled,
        "url_configured": bool(settings.province_report_url),
        "signed": bool(settings.province_report_key),
        "latest_measurement_ts": latest_ts.isoformat() if latest_ts else None,
        "last_success_at": last_success.last_attempt_at.isoformat() if last_success and last_success.last_attempt_at else None,
        "last_success_items": last_success.item_count if last_success else 0,
        "lag_minutes": lag_minutes,
        "reconciled": reconciled,
        "pending": sum(1 for log in logs if log.status == "pending"),
        "failed": sum(1 for log in logs if log.status == "failed"),
        "sent": sum(1 for log in logs if log.status == "sent"),
        "recent": [
            {
                "batch_id": log.batch_id,
                "status": log.status,
                "item_count": log.item_count,
                "response_code": log.response_code,
                "error": log.error,
                "retry_count": log.retry_count,
                "created_at": log.created_at.isoformat(),
                "last_attempt_at": log.last_attempt_at.isoformat() if log.last_attempt_at else None,
            }
            for log in logs[:12]
        ],
        "note": "接收方应按 X-Batch-Id 幂等；对账以最近成功批次时间与本地最新观测时间比较。",
    }
