from __future__ import annotations

from datetime import datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import ValidationError
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from ..config import platform_now, settings, to_platform_naive
from ..db import get_db
from ..models import Alarm, AlarmRule, InspectionRoute, InspectionTask, NotificationLog, Site, Station, User
from ..schemas import AlarmClose, AlarmOut, AlarmRuleCreate, AlarmRuleOut, SmsTest
from ..security import ensure_site_access, get_current_user, require_roles, visible_site_ids
from ..services.alarm_engine import OPERATORS, RULE_TYPES, ack_alarm, alarm_stats, close_alarm
from ..services.notifications import (
    retry_alarm_notification,
    send_sms,
    sms_configured,
    sms_provider,
    sms_recipients,
    voice_configured,
    voice_provider,
    voice_recipients,
)

router = APIRouter(prefix="/api", tags=["alarms"])


def _validate_rule(rule: AlarmRule) -> None:
    if rule.rule_type not in RULE_TYPES:
        raise HTTPException(status_code=422, detail=f"规则类型必须为 {sorted(RULE_TYPES)}")
    if rule.operator not in OPERATORS or rule.rate_operator not in OPERATORS:
        raise HTTPException(status_code=422, detail="比较符不合法")
    if rule.operator in {"outside", "inside"} and rule.threshold_b is None:
        raise HTTPException(status_code=422, detail="区间规则必须填写阈值上限")
    if rule.operator in {"outside", "inside"} and rule.threshold_b < rule.threshold_a:
        raise HTTPException(status_code=422, detail="区间上限不能小于下限")
    if rule.level not in (1, 2, 3, 4):
        raise HTTPException(status_code=422, detail="预警级别必须为 1-4")
    if not 1 <= rule.window_minutes <= 10080:
        raise HTTPException(status_code=422, detail="统计窗口必须为 1-10080 分钟")
    if not 3 <= rule.trend_points <= 100:
        raise HTTPException(status_code=422, detail="趋势点数必须为 3-100")
    if not 1 <= rule.lead_minutes <= 1440:
        raise HTTPException(status_code=422, detail="预见期必须为 1-1440 分钟")
    if not 0 <= rule.escalate_minutes <= 1440:
        raise HTTPException(status_code=422, detail="升级叫应时间必须为 0-1440 分钟")
    if not 0 <= rule.cooldown_minutes <= 10080:
        raise HTTPException(status_code=422, detail="冷却时间必须为 0-10080 分钟")
    if rule.rule_type == "compound" and rule.rate_threshold is None:
        raise HTTPException(status_code=422, detail="复合规则必须填写变化率阈值")
    if rule.rule_type == "compound" and rule.rate_operator not in {"gt", "ge", "lt", "le"}:
        raise HTTPException(status_code=422, detail="复合变化率比较符不能使用区间外/内")


@router.get("/alarm-rules", response_model=list[AlarmRuleOut])
def list_rules(
    site_id: int | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[AlarmRuleOut]:
    stmt = select(AlarmRule).order_by(AlarmRule.id)
    if site_id is not None:
        ensure_site_access(user, site_id)
        stmt = stmt.where(AlarmRule.site_id == site_id)
    else:
        visible = visible_site_ids(user)
        if visible is not None:
            stmt = stmt.where(AlarmRule.site_id.in_(visible))
    return [AlarmRuleOut.model_validate(r) for r in db.scalars(stmt).all()]


@router.post("/alarm-rules", response_model=AlarmRuleOut, status_code=201)
def create_rule(
    payload: AlarmRuleCreate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> AlarmRuleOut:
    ensure_site_access(user, payload.site_id)
    if payload.station_id is not None:
        station = db.get(Station, payload.station_id)
        if station is None or station.site_id != payload.site_id:
            raise HTTPException(status_code=422, detail="测站不存在或不属于该水库")
    rule = AlarmRule(**payload.model_dump())
    _validate_rule(rule)
    db.add(rule)
    db.commit()
    db.refresh(rule)
    return AlarmRuleOut.model_validate(rule)


@router.patch("/alarm-rules/{rule_id}", response_model=AlarmRuleOut)
def update_rule(
    rule_id: int,
    payload: dict,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> AlarmRuleOut:
    rule = db.get(AlarmRule, rule_id)
    if rule is None:
        raise HTTPException(status_code=404, detail="规则不存在")
    ensure_site_access(user, rule.site_id)
    # 用创建模型校验合并后的完整表单，避免 PATCH 绕过类型、必填和范围校验。
    current = {key: getattr(rule, key) for key in AlarmRuleCreate.model_fields}
    try:
        validated = AlarmRuleCreate.model_validate({**current, **payload})
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=exc.errors(include_context=False, include_input=False)) from exc
    values = validated.model_dump()
    for key in ("metric", "site_id", "station_id"):
        if values[key] != current[key]:
            raise HTTPException(status_code=422, detail=f"不支持修改 {key}，请新建规则")
    candidate = AlarmRule(**values)
    _validate_rule(candidate)
    for key, value in values.items():
        setattr(rule, key, value)
    db.commit()
    db.refresh(rule)
    return AlarmRuleOut.model_validate(rule)


@router.get("/alarms", response_model=list[AlarmOut])
def list_alarms(
    site_id: int | None = None,
    station_id: int | None = None,
    status: str | None = Query(default=None, description="状态过滤，支持逗号分隔多值，如 open,acked 表示未闭环"),
    level: str | None = Query(default=None, description="级别过滤，支持逗号分隔，如 1,2"),
    trigger_kind: str | None = Query(default=None, max_length=64, description="触发类型过滤，如 threshold,forecast-rainfall"),
    q: str | None = Query(default=None, max_length=200, description="消息、测站名称或编码关键字，按字面子串匹配"),
    keyword: str | None = Query(default=None, max_length=200, description="q 的兼容别名；同时提供时取 q"),
    start: datetime | None = Query(default=None, description="触发时间下界（含），无时区按 Asia/Shanghai"),
    end: datetime | None = Query(default=None, description="触发时间上界（含），无时区按 Asia/Shanghai"),
    before_id: int | None = Query(default=None, ge=1, description="游标：只返回 id 小于该值的记录"),
    limit: int = Query(default=100, ge=1, le=1000),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[AlarmOut]:
    stmt = select(Alarm).order_by(Alarm.id.desc()).limit(limit)
    if before_id is not None:
        stmt = stmt.where(Alarm.id < before_id)
    if site_id is not None:
        ensure_site_access(user, site_id)
        stmt = stmt.where(Alarm.site_id == site_id)
    else:
        visible = visible_site_ids(user)
        if visible is not None:
            stmt = stmt.where(Alarm.site_id.in_(visible))
    if station_id is not None:
        station = db.get(Station, station_id)
        if station is None:
            raise HTTPException(status_code=404, detail="测站不存在")
        ensure_site_access(user, station.site_id)
        stmt = stmt.where(Alarm.station_id == station_id)
    if status:
        statuses = [part.strip() for part in status.split(",") if part.strip()]
        if not statuses or set(statuses) - {"open", "acked", "closed"}:
            raise HTTPException(status_code=422, detail="状态必须为 open、acked 或 closed")
        stmt = stmt.where(Alarm.status.in_(statuses))
    if level is not None:
        parts = [part.strip() for part in level.split(",")]
        if not parts or any(part not in {"1", "2", "3", "4"} for part in parts):
            raise HTTPException(status_code=422, detail="级别必须为 1-4，支持逗号分隔")
        stmt = stmt.where(Alarm.level.in_([int(part) for part in parts]))
    if trigger_kind:
        kinds = [part.strip() for part in trigger_kind.split(",") if part.strip()]
        if not kinds:
            raise HTTPException(status_code=422, detail="触发类型不能为空")
        stmt = stmt.where(Alarm.trigger_kind.in_(kinds))
    search = (q if q is not None else keyword) or ""
    if search.strip():
        search = search.strip()
        matching_stations = select(Station.id).where(
            or_(Station.name.icontains(search, autoescape=True), Station.code.icontains(search, autoescape=True))
        )
        stmt = stmt.where(or_(Alarm.message.icontains(search, autoescape=True), Alarm.station_id.in_(matching_stations)))
    start_dt, end_dt = to_platform_naive(start), to_platform_naive(end)
    if start_dt is not None and end_dt is not None and start_dt > end_dt:
        raise HTTPException(status_code=422, detail="开始时间不能晚于结束时间")
    if start_dt is not None:
        stmt = stmt.where(Alarm.triggered_at >= start_dt)
    if end_dt is not None:
        stmt = stmt.where(Alarm.triggered_at <= end_dt)
    return [AlarmOut.model_validate(a) for a in db.scalars(stmt).all()]


@router.get("/alarms/stats")
def stats(
    site_id: int | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    if site_id is not None:
        ensure_site_access(user, site_id)
        return alarm_stats(db, site_id)
    return alarm_stats(db, site_ids=visible_site_ids(user))


@router.get("/alarms/{alarm_id}", response_model=AlarmOut)
def alarm_detail(
    alarm_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> AlarmOut:
    """按 ID 定位历史记录，不受列表分页或筛选影响。静态 /stats 须先注册。"""
    alarm = db.get(Alarm, alarm_id)
    if alarm is None:
        raise HTTPException(status_code=404, detail="预警不存在")
    ensure_site_access(user, alarm.site_id)
    return AlarmOut.model_validate(alarm)


@router.post("/alarms/{alarm_id}/inspection-task")
def alarm_to_inspection(
    alarm_id: int,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> dict:
    """把预警转成一条巡检任务；同一预警重复点击返回同一任务。"""
    alarm = db.get(Alarm, alarm_id)
    if alarm is None:
        raise HTTPException(status_code=404, detail="预警不存在")
    ensure_site_access(user, alarm.site_id)
    marker = f"[alarm:{alarm.id}]"
    existing = db.scalars(
        select(InspectionTask).where(
            InspectionTask.site_id == alarm.site_id,
            InspectionTask.status.in_(["pending", "in_progress", "overdue"]),
            InspectionTask.notes.like(f"{marker}%"),
        )
    ).first()
    if existing is not None:
        return {"task_id": existing.id, "route_id": existing.route_id, "created": False}
    route = db.scalars(
        select(InspectionRoute)
        .where(InspectionRoute.site_id == alarm.site_id, InspectionRoute.active.is_(True))
        .order_by(InspectionRoute.id)
    ).first()
    if route is None:
        raise HTTPException(status_code=422, detail="该水库没有可用的巡检路线")
    task = InspectionTask(
        site_id=alarm.site_id,
        route_id=route.id,
        type="alarm",
        due_at=platform_now() + timedelta(hours=24),
        notes=f"{marker} 由预警转派：{alarm.message}",
    )
    db.add(task)
    db.commit()
    db.refresh(task)
    return {"task_id": task.id, "route_id": task.route_id, "created": True}


@router.post("/alarms/{alarm_id}/ack", response_model=AlarmOut)
def acknowledge(
    alarm_id: int,
    user: User = Depends(require_roles("admin", "manager", "inspector")),
    db: Session = Depends(get_db),
) -> AlarmOut:
    alarm = db.get(Alarm, alarm_id)
    if alarm is None:
        raise HTTPException(status_code=404, detail="预警不存在")
    ensure_site_access(user, alarm.site_id)
    if alarm.status == "closed":
        raise HTTPException(status_code=409, detail="预警已关闭，不能再确认")
    # 与关闭、调度指令的下达/回令统一用姓名留痕，同一张台账里不混登录名和姓名。
    ack_alarm(db, alarm, user.full_name or user.username)
    db.commit()
    db.refresh(alarm)
    return AlarmOut.model_validate(alarm)


@router.post("/alarms/{alarm_id}/close", response_model=AlarmOut)
def close(
    alarm_id: int,
    payload: AlarmClose,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> AlarmOut:
    alarm = db.get(Alarm, alarm_id)
    if alarm is None:
        raise HTTPException(status_code=404, detail="预警不存在")
    ensure_site_access(user, alarm.site_id)
    if alarm.status == "closed":
        raise HTTPException(status_code=409, detail="预警已关闭，不能重复关闭")
    close_alarm(db, alarm, payload.note, user.full_name or user.username)
    db.commit()
    db.refresh(alarm)
    return AlarmOut.model_validate(alarm)


@router.get("/notifications")
def list_notifications(
    site_id: int | None = None,
    alarm_id: int | None = Query(default=None, ge=1),
    before_id: int | None = Query(default=None, ge=1),
    limit: int = Query(default=50, ge=1, le=500),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    stmt = select(NotificationLog).order_by(NotificationLog.id.desc()).limit(limit)
    if before_id is not None:
        stmt = stmt.where(NotificationLog.id < before_id)
    if site_id is not None:
        ensure_site_access(user, site_id)
        stmt = stmt.where(NotificationLog.site_id == site_id)
    else:
        visible = visible_site_ids(user)
        if visible is not None:
            stmt = stmt.where(NotificationLog.site_id.in_(visible))
    if alarm_id is not None:
        alarm = db.get(Alarm, alarm_id)
        if alarm is None:
            raise HTTPException(status_code=404, detail="预警不存在")
        ensure_site_access(user, alarm.site_id)
        stmt = stmt.where(NotificationLog.alarm_id == alarm_id)
    rows = db.scalars(stmt).all()
    return [
        {
            "id": row.id,
            "alarm_id": row.alarm_id,
            "site_id": row.site_id,
            "station_id": row.station_id,
            "level": row.level,
            "channel": row.channel,
            "target": row.target,
            "status": row.status,
            "response_code": row.response_code,
            "error": row.error,
            "created_at": row.created_at.isoformat(),
        }
        for row in rows
    ]


@router.post("/notifications/{log_id}/retry")
def retry_notification(
    log_id: int,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> dict:
    log = db.get(NotificationLog, log_id)
    if log is None:
        raise HTTPException(status_code=404, detail="通知记录不存在")
    ensure_site_access(user, log.site_id)
    if log.status != "failed":
        raise HTTPException(status_code=409, detail="仅失败的通知记录可以重试")
    alarm = db.get(Alarm, log.alarm_id) if log.alarm_id else None
    station = db.get(Station, log.station_id) if log.station_id else None
    if alarm is None or station is None:
        raise HTTPException(status_code=422, detail="关联预警或测站不存在，无法重试")
    ensure_site_access(user, alarm.site_id)
    ensure_site_access(user, station.site_id)
    if alarm.site_id != log.site_id or station.site_id != log.site_id or alarm.station_id != station.id:
        raise HTTPException(status_code=422, detail="通知与关联预警、测站的水库范围不一致")
    if log.channel not in {"wecom", "dingtalk", "generic", "webhook", "sms", "voice"} and not log.channel.startswith(("sms:", "voice:")):
        raise HTTPException(status_code=422, detail="不支持重试该通知通道")
    site = db.get(Site, log.site_id)
    retried = retry_alarm_notification(db, log, alarm, station, site)
    db.commit()
    db.refresh(retried)
    return {
        "id": retried.id,
        "status": retried.status,
        "error": retried.error,
        "channel": retried.channel,
        "target": retried.target,
        "response_code": retried.response_code,
    }


@router.get("/notifications/channels")
def notification_channels(
    site_id: int | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    site = None
    if site_id is not None:
        ensure_site_access(user, site_id)
        site = db.get(Site, site_id)
    return {
        "webhook": {
            "configured": bool(settings.alarm_webhook_url),
            "type": settings.alarm_webhook_type,
            "min_level": settings.alarm_notify_min_level,
        },
        "sms": {
            "configured": sms_configured(),
            "provider": sms_provider() or None,
            "min_level": settings.alarm_notify_min_level,
            "receivers": len(sms_recipients(site)),
            "sign_name": settings.sms_sign_name,
            "template_code": settings.sms_template_code,
        },
        "voice": {
            "configured": voice_configured(),
            "provider": voice_provider() or None,
            "min_level": settings.alarm_notify_min_level,
            "receivers": len(voice_recipients(site)),
            "reason": "未配置通用语音网关；配置 VOICE_WEBHOOK_URL/VOICE_API_KEY/VOICE_CALLER_ID 后启用",
        },
        "note": "未配置的通道不会伪造发送成功；短信通道支持通用 HTTP 网关与阿里云短信。",
    }


@router.post("/notifications/sms-test")
def test_sms(
    payload: SmsTest,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> dict:
    ensure_site_access(user, payload.site_id)
    site = db.get(Site, payload.site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    if not sms_configured():
        raise HTTPException(status_code=409, detail="未配置短信通道（SMS_PROVIDER/SMS_WEBHOOK_URL 或阿里云参数）")
    log = send_sms(db, site=site, text=payload.content, level=0)
    db.commit()
    return {
        "status": log.status,
        "channel": log.channel,
        "target": log.target,
        "response_code": log.response_code,
        "error": log.error,
    }
