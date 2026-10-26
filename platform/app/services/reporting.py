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
from ..models import Alarm, Measurement, ProvincePushLog, Site, Station
from .metrics import unit_for

USER_AGENT = "reservoir-os-reporting/1.0"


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
        "version": "1.0",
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
    }


def _sign(body: str, key: str) -> str:
    return hmac.new(key.encode(), body.encode(), hashlib.sha256).hexdigest()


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
            return response.status_code, ""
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
