"""预警叫应：企业微信/钉钉/通用 Webhook。

未配置通道或级别不满足时也写一条 skipped 记录，避免“以为通知了其实没发”。
生产环境建议改为消息队列异步发送，当前为短超时同步调用。
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import uuid
from datetime import datetime, timezone
from urllib.parse import quote

import httpx
from sqlalchemy.orm import Session

from ..config import settings
from ..models import Alarm, NotificationLog, Site, Station
from . import observability

LEVEL_LABELS = {1: "红色/特别严重", 2: "橙色/严重", 3: "黄色/较重", 4: "蓝色/一般"}


def _text(alarm: Alarm, station: Station, site: Site | None, prefix: str = "") -> str:
    site_name = site.name if site else "未知水库"
    unit = station.unit or ""
    return (
        f"{prefix}【{site_name}】{LEVEL_LABELS.get(alarm.level, str(alarm.level))}预警："
        f"{alarm.message}；触发值 {alarm.value}{unit}；时间 {alarm.triggered_at:%Y-%m-%d %H:%M}"
    )


def build_payload(kind: str, text: str, alarm: Alarm, station: Station, site: Site | None) -> dict:
    if kind in {"wecom", "dingtalk"}:
        return {"msgtype": "text", "text": {"content": text}}
    return {
        "alarm_id": alarm.id,
        "site": site.name if site else None,
        "station": station.name,
        "station_code": station.code,
        "level": alarm.level,
        "value": alarm.value,
        "unit": station.unit,
        "message": alarm.message,
        "triggered_at": alarm.triggered_at.isoformat(),
    }


def notify_alarm(
    db: Session,
    alarm: Alarm,
    station: Station,
    site: Site | None,
    *,
    webhook_url: str | None = None,
    webhook_type: str | None = None,
    min_level: int | None = None,
    timeout: float | None = None,
    prefix: str = "",
) -> NotificationLog:
    url = settings.alarm_webhook_url if webhook_url is None else webhook_url
    kind = (settings.alarm_webhook_type if webhook_type is None else webhook_type) or "wecom"
    threshold = settings.alarm_notify_min_level if min_level is None else min_level
    timeout_seconds = timeout if timeout is not None else settings.alarm_notify_timeout_seconds

    status = "skipped"
    response_code = None
    error = ""
    if not url:
        error = "未配置叫应通道"
    elif alarm.level > threshold:
        error = f"级别 {alarm.level} 高于通知阈值 {threshold}"
    else:
        text = _text(alarm, station, site, prefix)
        payload = build_payload(kind, text, alarm, station, site)
        try:
            response = httpx.post(url, json=payload, timeout=max(1, timeout_seconds))
            response_code = response.status_code
            if 200 <= response.status_code < 300:
                status = "sent"
                if kind in {"wecom", "dingtalk"}:
                    try:
                        body = response.json()
                        errcode = body.get("errcode")
                        if errcode not in (None, 0):
                            status = "failed"
                            error = f"errcode={errcode} {body.get('errmsg', '')}"[:255]
                    except ValueError:
                        status = "failed"
                        error = "响应不是 JSON"
            else:
                status = "failed"
                error = response.text[:255]
        except Exception as exc:
            status = "failed"
            error = str(exc)[:255]

    log = NotificationLog(
        alarm_id=alarm.id,
        site_id=station.site_id,
        station_id=station.id,
        level=alarm.level,
        channel=kind,
        target=url.split("?", 1)[0][:255] if url else "",
        status=status,
        response_code=response_code,
        error=error,
    )
    db.add(log)
    db.flush()
    observability.inc(
        "ros_notifications_total",
        {"channel": kind, "status": status},
    )
    return log


def sms_provider() -> str:
    if settings.sms_provider:
        return settings.sms_provider.strip().lower()
    return "generic" if settings.sms_webhook_url else ""


def sms_configured() -> bool:
    provider = sms_provider()
    if provider == "generic":
        return bool(settings.sms_webhook_url)
    if provider == "aliyun":
        return bool(
            settings.aliyun_sms_access_key_id
            and settings.aliyun_sms_access_key_secret
            and settings.sms_sign_name
            and settings.sms_template_code
        )
    return False


def sms_recipients(site: Site | None) -> list[str]:
    if settings.sms_receivers.strip():
        return [phone.strip() for phone in settings.sms_receivers.split(",") if phone.strip()]
    if site is None:
        return []
    phones = []
    for person in (site.responsibility or {}).values():
        phone = str((person or {}).get("phone", "")).strip()
        if phone and phone not in phones:
            phones.append(phone)
    return phones


def _percent(value: str) -> str:
    return quote(str(value), safe="~")


def _aliyun_send(phones: list[str], text: str, timeout: float) -> tuple[int | None, str, str]:
    """阿里云短信 SendSms（RPC 签名）。返回 (HTTP 状态码, 错误信息, 目标)。"""
    params = {
        "AccessKeyId": settings.aliyun_sms_access_key_id,
        "Action": "SendSms",
        "Format": "JSON",
        "PhoneNumbers": ",".join(phones),
        "RegionId": settings.aliyun_sms_region,
        "SignName": settings.sms_sign_name,
        "SignatureMethod": "HMAC-SHA1",
        "SignatureNonce": uuid.uuid4().hex,
        "SignatureVersion": "1.0",
        "TemplateCode": settings.sms_template_code,
        "TemplateParam": json.dumps(
            {settings.sms_template_param: text}, ensure_ascii=False, separators=(",", ":")
        ),
        "Timestamp": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "Version": "2017-05-25",
    }
    canonical = "&".join(f"{_percent(key)}={_percent(value)}" for key, value in sorted(params.items()))
    string_to_sign = "GET&%2F&" + _percent(canonical)
    digest = hmac.new(
        (settings.aliyun_sms_access_key_secret + "&").encode(),
        string_to_sign.encode(),
        hashlib.sha1,
    ).digest()
    params["Signature"] = base64.b64encode(digest).decode()
    try:
        response = httpx.get("https://dysmsapi.aliyuncs.com/", params=params, timeout=max(1, timeout))
        payload = {}
        try:
            payload = response.json()
        except Exception:
            payload = {}
        code = str(payload.get("Code", ""))
        if response.status_code == 200 and code == "OK":
            return response.status_code, "", ",".join(phones)
        return response.status_code, str(payload.get("Message") or code or response.text or f"HTTP {response.status_code}: 短信网关未返回成功凭据")[:255], ",".join(phones)
    except Exception as exc:
        return None, (str(exc) or type(exc).__name__)[:255], ",".join(phones)


def _receipt_error(response: httpx.Response) -> str:
    """通用 Webhook 回执：能解析出 ok/success/code 且为失败时，不记为发送成功。"""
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


def _generic_send(phones: list[str], text: str, timeout: float) -> tuple[int | None, str, str]:
    headers = {"Content-Type": "application/json"}
    if settings.sms_api_key:
        headers["Authorization"] = f"Bearer {settings.sms_api_key}"
    try:
        response = httpx.post(
            settings.sms_webhook_url,
            headers=headers,
            json={
                "phones": phones,
                "content": text,
                "sign": settings.sms_sign_name,
                "template": settings.sms_template_code,
            },
            timeout=max(1, timeout),
        )
        if 200 <= response.status_code < 300:
            return response.status_code, _receipt_error(response), ",".join(phones)
        return response.status_code, (response.text or f"HTTP {response.status_code}")[:255], ",".join(phones)
    except Exception as exc:
        return None, (str(exc) or type(exc).__name__)[:255], ",".join(phones)


def send_sms(
    db: Session,
    *,
    site: Site | None,
    text: str,
    phones: list[str] | None = None,
    alarm_id: int | None = None,
    station_id: int | None = None,
    site_id: int | None = None,
    level: int = 0,
    timeout: float | None = None,
) -> NotificationLog:
    """发送短信并留痕。未配置通道或未配置接收人时记 skipped。"""
    timeout_seconds = timeout if timeout is not None else settings.sms_timeout_seconds
    recipients = phones if phones is not None else sms_recipients(site)
    provider = sms_provider() or "sms"
    status = "skipped"
    response_code = None
    error = ""
    target = ",".join(recipients)[:255]
    if not sms_configured():
        error = "未配置短信通道"
    elif not recipients:
        error = "未配置短信接收人"
    else:
        if provider == "aliyun":
            response_code, error, target = _aliyun_send(recipients, text, timeout_seconds)
        else:
            response_code, error, target = _generic_send(recipients, text, timeout_seconds)
        status = "sent" if not error else "failed"
    log = NotificationLog(
        alarm_id=alarm_id,
        site_id=site.id if site else (site_id or 0),
        station_id=station_id,
        level=level,
        channel=f"sms:{provider}" if sms_configured() else "sms",
        target=target,
        status=status,
        response_code=response_code,
        error=error,
    )
    db.add(log)
    db.flush()
    observability.inc(
        "ros_notifications_total",
        {"channel": log.channel, "status": status},
    )
    return log


def alarm_channel_configured() -> bool:
    """是否至少有一个可用的自动通知通道（Webhook / 短信 / 语音）。"""
    return bool(settings.alarm_webhook_url) or sms_configured() or voice_configured()


def voice_provider() -> str:
    if settings.voice_provider:
        return settings.voice_provider.strip().lower()
    return "generic" if settings.voice_webhook_url else ""


def voice_configured(webhook_url: str | None = None) -> bool:
    """当前只实现通用 HTTP 语音网关；未配置地址时不声称可拨打。"""
    url = settings.voice_webhook_url if webhook_url is None else webhook_url
    return bool(url) and voice_provider() in {"", "generic"}


def voice_recipients(site: Site | None) -> list[str]:
    if settings.voice_receivers.strip():
        return [phone.strip() for phone in settings.voice_receivers.split(",") if phone.strip()]
    if site is None:
        return []
    phones = []
    for person in (site.responsibility or {}).values():
        phone = str((person or {}).get("phone", "")).strip()
        if phone and phone not in phones:
            phones.append(phone)
    return phones


def _generic_voice_send(
    phones: list[str],
    text: str,
    *,
    webhook_url: str,
    api_key: str,
    caller_id: str,
    template_id: str,
    timeout: float,
) -> tuple[int | None, str, str]:
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    try:
        response = httpx.post(
            webhook_url,
            headers=headers,
            json={
                "phones": phones,
                "text": text,
                "caller_id": caller_id,
                "template_id": template_id,
            },
            timeout=max(1, timeout),
        )
        if 200 <= response.status_code < 300:
            return response.status_code, _receipt_error(response), ",".join(phones)
        return response.status_code, (response.text or f"HTTP {response.status_code}")[:255], ",".join(phones)
    except Exception as exc:
        return None, (str(exc) or type(exc).__name__)[:255], ",".join(phones)


def send_voice(
    db: Session,
    *,
    site: Site | None,
    text: str,
    phones: list[str] | None = None,
    webhook_url: str | None = None,
    api_key: str | None = None,
    caller_id: str | None = None,
    template_id: str | None = None,
    timeout: float | None = None,
    alarm_id: int | None = None,
    station_id: int | None = None,
    site_id: int | None = None,
    level: int = 0,
) -> NotificationLog:
    """通过通用 HTTP 语音网关拨打并留痕；未配置/失败不伪造成功。"""
    url = settings.voice_webhook_url if webhook_url is None else webhook_url
    provider = voice_provider() or ("generic" if voice_configured(url) else "voice")
    recipients = phones if phones is not None else voice_recipients(site)
    timeout_seconds = timeout if timeout is not None else settings.voice_timeout_seconds
    status = "skipped"
    response_code = None
    error = ""
    target = ",".join(recipients)[:255]
    if not voice_configured(url):
        error = "未配置语音网关"
    elif not recipients:
        error = "未配置语音接收人"
    else:
        response_code, error, target = _generic_voice_send(
            recipients,
            text,
            webhook_url=url,
            api_key=settings.voice_api_key if api_key is None else api_key,
            caller_id=settings.voice_caller_id if caller_id is None else caller_id,
            template_id=settings.voice_template_id if template_id is None else template_id,
            timeout=timeout_seconds,
        )
        status = "sent" if not error else "failed"
    log = NotificationLog(
        alarm_id=alarm_id,
        site_id=site.id if site else (site_id or 0),
        station_id=station_id,
        level=level,
        channel=f"voice:{provider}" if voice_configured(url) else "voice",
        target=target,
        status=status,
        response_code=response_code,
        error=error,
    )
    db.add(log)
    db.flush()
    observability.inc(
        "ros_notifications_total",
        {"channel": log.channel, "status": status},
    )
    return log


def notify_alarm_voice(
    db: Session,
    alarm: Alarm,
    station: Station,
    site: Site | None,
    *,
    prefix: str = "",
) -> NotificationLog | None:
    if not voice_configured():
        return None
    if alarm.level > settings.alarm_notify_min_level:
        return None
    return send_voice(
        db,
        site=site,
        text=_text(alarm, station, site, prefix),
        alarm_id=alarm.id,
        station_id=station.id,
        site_id=station.site_id,
        level=alarm.level,
    )


def notify_alarm_sms(
    db: Session,
    alarm: Alarm,
    station: Station,
    site: Site | None,
    *,
    prefix: str = "",
) -> NotificationLog | None:
    """短信叫应；未配置短信通道时不写日志（webhook 日志已提示未配置）。"""
    if not sms_configured():
        return None
    if alarm.level > settings.alarm_notify_min_level:
        return None
    text = _text(alarm, station, site, prefix)
    return send_sms(
        db,
        site=site,
        text=text,
        alarm_id=alarm.id,
        station_id=station.id,
        site_id=station.site_id,
        level=alarm.level,
    )


def retry_alarm_notification(
    db: Session,
    original: NotificationLog,
    alarm: Alarm,
    station: Station,
    site: Site | None,
) -> NotificationLog:
    """按原通道重试，使用当前通道凭据；通道改配时留痕 skipped，不跨通道补发。"""
    channel, _, provider = original.channel.partition(":")
    reason = ""
    if alarm.level > settings.alarm_notify_min_level:
        reason = f"级别 {alarm.level} 高于通知阈值 {settings.alarm_notify_min_level}"
    elif channel == "sms" and provider and sms_configured() and provider != sms_provider():
        reason = "原短信通道已改配，无法按原通道重试"
    elif channel == "voice" and provider and voice_configured() and provider != (voice_provider() or "generic"):
        reason = "原语音通道已改配，无法按原通道重试"
    elif channel in {"wecom", "dingtalk", "generic"} and settings.alarm_webhook_url and channel != settings.alarm_webhook_type:
        reason = "原 Webhook 通道已改配，无法按原通道重试"
    if reason:
        retried = NotificationLog(
            alarm_id=alarm.id, site_id=original.site_id, station_id=station.id,
            level=alarm.level, channel=original.channel, target=original.target,
            status="skipped", error=reason,
        )
        db.add(retried)
        db.flush()
        observability.inc("ros_notifications_total", {"channel": retried.channel, "status": "skipped"})
        return retried
    if channel in {"sms", "voice"}:
        # 保留原失败日志中的接收人，不能因当前责任人调整而给其他人补发。
        phones = [phone.strip() for phone in original.target.split(",") if phone.strip()]
        sender = send_sms if channel == "sms" else send_voice
        retried = sender(
            db, site=site, text=_text(alarm, station, site), phones=phones,
            alarm_id=alarm.id, station_id=station.id, site_id=original.site_id, level=alarm.level,
        )
        if retried.status == "skipped":
            retried.channel = original.channel
        return retried
    return notify_alarm(
        db, alarm, station, site,
        webhook_type=original.channel if original.channel != "webhook" else settings.alarm_webhook_type,
    )


def notify_channels(
    db: Session,
    alarm: Alarm,
    station: Station,
    site: Site | None,
    *,
    prefix: str = "",
) -> list[NotificationLog]:
    """按已配置通道发送；任一通道失败不影响其他通道和数据入库。"""
    logs: list[NotificationLog] = []
    for sender in (notify_alarm, notify_alarm_sms, notify_alarm_voice):
        try:
            log = sender(db, alarm, station, site, prefix=prefix)
        except Exception:
            log = None
        if log is not None:
            logs.append(log)
    return logs
