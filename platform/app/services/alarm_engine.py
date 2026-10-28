"""预警引擎。

支持五类规则：
- threshold：阈值比较
- rate：窗口内变化率（单位/小时）
- trend：最近 N 点线性斜率（单位/小时）
- forecast：按当前变化率外推，预计在 lead_minutes 内越限
- compound：阈值条件与变化率条件同时满足

统一处理冷却、同级/低级别抑制、自动恢复、未确认升级叫应。
"""

from __future__ import annotations

from datetime import datetime, timedelta

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from ..config import platform_now, settings
from ..models import Alarm, AlarmRule, Measurement, Site, Station
from . import observability
from .notifications import notify_channels

LEVEL_LABELS = {1: "红色/特别严重", 2: "橙色/严重", 3: "黄色/较重", 4: "蓝色/一般"}
RULE_TYPES = {"threshold", "rate", "trend", "forecast", "compound"}
OPERATORS = {"gt", "ge", "lt", "le", "outside", "inside"}

Reading = tuple[str, float, datetime]


def compare(operator: str, a: float | None, b: float | None, value: float) -> bool:
    if a is None:
        return False
    if operator == "gt":
        return value > a
    if operator == "ge":
        return value >= a
    if operator == "lt":
        return value < a
    if operator == "le":
        return value <= a
    if operator == "outside":
        return b is not None and (value < a or value > b)
    if operator == "inside":
        return b is not None and (a <= value <= b)
    return False


def condition_match(rule: AlarmRule, value: float) -> bool:
    return compare(rule.operator, rule.threshold_a, rule.threshold_b, value)


def _format_message(
    rule: AlarmRule,
    station: Station,
    value: float,
    *,
    kind: str,
    rate: float | None = None,
    baseline: float | None = None,
    slope: float | None = None,
    projected: float | None = None,
    projected_at: datetime | None = None,
) -> str:
    extras = {
        "rate": round(rate, 3) if rate is not None else "",
        "slope": round(slope, 3) if slope is not None else "",
        "baseline": round(baseline, 3) if baseline is not None else "",
        "projected": round(projected, 3) if projected is not None else "",
        "projected_at": projected_at.strftime("%m-%d %H:%M") if projected_at else "",
        "window": rule.window_minutes,
        "lead": rule.lead_minutes,
    }
    try:
        return rule.message_template.format(
            station=station.name,
            metric=rule.metric,
            value=round(value, 3),
            threshold=rule.threshold_a,
            level=rule.level,
            **extras,
        )
    except (KeyError, ValueError, IndexError):
        if kind == "rate":
            return f"{station.name} {rule.metric} 变化率 {extras['rate']}/h 触发预警（当前 {round(value, 3)}）"
        if kind == "trend":
            return f"{station.name} {rule.metric} 趋势斜率 {extras['slope']}/h 触发预警（当前 {round(value, 3)}）"
        if kind == "forecast":
            return (
                f"{station.name} {rule.metric} 预计 {extras['projected_at']} 达到 "
                f"{extras['projected']}，提前触发预警"
            )
        if kind == "compound":
            return f"{station.name} {rule.metric} 阈值与变化率同时满足：{round(value, 3)}，{extras['rate']}/h"
        return f"{station.name} {rule.metric} 触发预警：{value}"


def _open_alarms(db: Session, station_id: int) -> dict[int, Alarm]:
    rows = db.scalars(
        select(Alarm).where(
            Alarm.station_id == station_id,
            Alarm.status.in_(["open", "acked"]),
        )
    ).all()
    return {alarm.rule_id: alarm for alarm in rows if alarm.rule_id is not None}


def _load_series(
    db: Session,
    station: Station,
    metric: str,
    start: datetime,
    end: datetime,
    trend_points: int,
) -> list[tuple[datetime, float]]:
    """加载窗口前后数据；额外取窗口前若干点，供趋势规则使用。"""
    pre = db.scalars(
        select(Measurement)
        .where(
            Measurement.station_id == station.id,
            Measurement.metric == metric,
            Measurement.ts < start,
            Measurement.quality == "ok",
        )
        .order_by(Measurement.ts.desc())
        .limit(max(50, trend_points + 10))
    ).all()
    rows = db.scalars(
        select(Measurement)
        .where(
            Measurement.station_id == station.id,
            Measurement.metric == metric,
            Measurement.ts >= start,
            Measurement.ts <= end,
            Measurement.quality == "ok",
        )
        .order_by(Measurement.ts)
    ).all()
    return [(row.ts, row.value) for row in reversed(pre)] + [(row.ts, row.value) for row in rows]


def _rate_info(
    series: list[tuple[datetime, float]],
    rule: AlarmRule,
    value: float,
    ts: datetime,
) -> dict | None:
    window_start = ts - timedelta(minutes=max(1, rule.window_minutes))
    if ts <= window_start:
        return None
    before = [point for point in series if point[0] <= window_start]
    if before:
        baseline_ts, baseline_value = before[-1]
    else:
        inside = [point for point in series if window_start < point[0] < ts]
        if not inside:
            return None
        baseline_ts, baseline_value = inside[0]
    hours = (ts - baseline_ts).total_seconds() / 3600
    if hours <= 0:
        return None
    rate = (value - baseline_value) / hours
    return {
        "rate": rate,
        "baseline": baseline_value,
        "baseline_at": baseline_ts,
        "span_hours": hours,
    }


def _trend_slope(
    series: list[tuple[datetime, float]],
    rule: AlarmRule,
    value: float,
    ts: datetime,
) -> float | None:
    points = [point for point in series if point[0] < ts][-max(3, rule.trend_points) :]
    points.append((ts, value))
    if len(points) < 3:
        return None
    base = points[0][0]
    xs = [(point[0] - base).total_seconds() / 3600 for point in points]
    ys = [point[1] for point in points]
    mean_x = sum(xs) / len(xs)
    mean_y = sum(ys) / len(ys)
    denominator = sum((x - mean_x) ** 2 for x in xs)
    if denominator <= 0:
        return None
    return sum((x - mean_x) * (y - mean_y) for x, y in zip(xs, ys)) / denominator


def _rule_hit(
    rule: AlarmRule,
    value: float,
    ts: datetime,
    series: list[tuple[datetime, float]],
) -> dict | None:
    """返回命中上下文；未命中返回 None。"""
    kind = (rule.rule_type or "threshold").lower()
    if kind not in RULE_TYPES:
        kind = "threshold"

    if kind == "threshold":
        return {"kind": kind} if condition_match(rule, value) else None

    if kind == "rate":
        info = _rate_info(series, rule, value, ts)
        if info is None:
            return None
        if compare(rule.operator, rule.threshold_a, rule.threshold_b, info["rate"]):
            return {"kind": kind, **info}
        return None

    if kind == "trend":
        slope = _trend_slope(series, rule, value, ts)
        if slope is None:
            return None
        if compare(rule.operator, rule.threshold_a, rule.threshold_b, slope):
            return {"kind": kind, "slope": slope}
        return None

    if kind == "forecast":
        info = _rate_info(series, rule, value, ts)
        if info is None:
            return None
        projected = value + info["rate"] * max(1, rule.lead_minutes) / 60
        if condition_match(rule, value):
            return None
        if condition_match(rule, projected):
            return {
                "kind": kind,
                **info,
                "projected": projected,
                "projected_at": ts + timedelta(minutes=max(1, rule.lead_minutes)),
            }
        return None

    # compound：阈值 + 变化率同时满足
    if not condition_match(rule, value):
        return None
    info = _rate_info(series, rule, value, ts)
    if info is None or rule.rate_threshold is None:
        return None
    if compare(rule.rate_operator, rule.rate_threshold, None, info["rate"]):
        return {"kind": kind, **info}
    return None


def _history_ready(rule: AlarmRule, value: float, ts: datetime, series: list[tuple[datetime, float]]) -> bool:
    """区分“未命中”和“历史不足无法评估”，后者不能触发自动恢复。"""
    kind = (rule.rule_type or "threshold").lower()
    if kind in {"rate", "forecast", "compound"}:
        return _rate_info(series, rule, value, ts) is not None
    if kind == "trend":
        return _trend_slope(series, rule, value, ts) is not None
    return True


def evaluate_readings(
    db: Session,
    station: Station,
    readings: list[Reading],
    *,
    auto_recover: bool = True,
) -> list[Alarm]:
    """批量执行规则；调用方负责 commit。

    一次性加载规则、未闭环预警、冷却窗口和趋势所需的历史数据，
    把批量接入的 SQL 次数从“每条 × 每规则”降到固定几次。
    """
    if not readings:
        return []
    readings = [(metric, float(value), ts) for metric, value, ts in readings]
    metrics = {metric for metric, _, _ in readings}
    min_ts = min(ts for _, _, ts in readings)
    max_ts = max(ts for _, _, ts in readings)

    rules_by_metric: dict[str, list[AlarmRule]] = {}
    for rule in db.scalars(
        select(AlarmRule).where(
            AlarmRule.enabled.is_(True),
            AlarmRule.site_id == station.site_id,
            AlarmRule.metric.in_(metrics),
            or_(AlarmRule.station_id.is_(None), AlarmRule.station_id == station.id),
        )
    ).all():
        rules_by_metric.setdefault(rule.metric, []).append(rule)
    for rules in rules_by_metric.values():
        # 先评估高级别，低级别才能稳定地被抑制，不依赖数据库返回顺序
        rules.sort(key=lambda item: (item.level, item.id))

    if not rules_by_metric:
        return []

    max_cooldown = max((max(0, rule.cooldown_minutes) for rules in rules_by_metric.values() for rule in rules), default=0)
    recent_rows = db.scalars(
        select(Alarm).where(
            Alarm.station_id == station.id,
            Alarm.triggered_at >= min_ts - timedelta(minutes=max_cooldown),
            Alarm.triggered_at <= max_ts,
        )
    ).all()
    recent_by_rule: dict[int, list[Alarm]] = {}
    for alarm in recent_rows:
        if alarm.rule_id is not None:
            recent_by_rule.setdefault(alarm.rule_id, []).append(alarm)

    open_by_rule = _open_alarms(db, station.id)

    advanced = [
        rule
        for rules in rules_by_metric.values()
        for rule in rules
        if (rule.rule_type or "threshold") != "threshold"
    ]
    series_by_metric: dict[str, list[tuple[datetime, float]]] = {}
    if advanced:
        max_window = max(max(1, rule.window_minutes) for rule in advanced)
        max_trend = max(max(3, rule.trend_points) for rule in advanced)
        start = min_ts - timedelta(minutes=max_window)
        for metric in {rule.metric for rule in advanced}:
            series_by_metric[metric] = _load_series(db, station, metric, start, max_ts, max_trend)

    created: list[Alarm] = []
    for metric, value, ts in readings:
        for rule in rules_by_metric.get(metric, []):
            open_alarm = open_by_rule.get(rule.id)
            hit = _rule_hit(rule, value, ts, series_by_metric.get(metric, []))

            if hit is None:
                if not _history_ready(rule, value, ts, series_by_metric.get(metric, [])):
                    continue
                if auto_recover and open_alarm is not None and open_alarm.status in {"open", "acked"}:
                    # 外推预警已兑现（当前值本身已越限）时保留，等待人工确认/关闭
                    if (rule.rule_type or "threshold") == "forecast" and condition_match(rule, value):
                        continue
                    previous = "已确认" if open_alarm.status == "acked" else "未确认"
                    open_alarm.status = "closed"
                    open_alarm.closed_at = ts
                    open_alarm.closed_by = "系统自动"
                    open_alarm.close_note = f"监测值恢复正常，系统自动关闭（原状态：{previous}）"
                    open_by_rule.pop(rule.id, None)
                    db.flush()
                continue

            if open_alarm is not None:
                continue

            # 冷却期内不重复报警
            since = ts - timedelta(minutes=max(0, rule.cooldown_minutes))
            if any(
                since <= recent.triggered_at <= ts
                for recent in recent_by_rule.get(rule.id, [])
            ):
                continue

            # 已有更高级别同测点同指标预警时抑制低级别重复
            if rule.suppress_lower and any(
                other.metric == metric and other.level < rule.level
                for other in open_by_rule.values()
            ):
                continue

            kind = hit["kind"]
            message = _format_message(
                rule,
                station,
                value,
                kind=kind,
                rate=hit.get("rate"),
                baseline=hit.get("baseline"),
                slope=hit.get("slope"),
                projected=hit.get("projected"),
                projected_at=hit.get("projected_at"),
            )
            alarm = Alarm(
                rule_id=rule.id,
                site_id=station.site_id,
                station_id=station.id,
                metric=metric,
                level=rule.level,
                value=float(value),
                message=message,
                status="open",
                triggered_at=ts,
                trigger_kind=kind,
                baseline_value=hit.get("baseline"),
                trend_slope=hit.get("slope"),
                projected_value=hit.get("projected"),
                projected_at=hit.get("projected_at"),
            )
            db.add(alarm)
            db.flush()
            open_by_rule[rule.id] = alarm
            recent_by_rule.setdefault(rule.id, []).append(alarm)
            created.append(alarm)
            observability.inc(
                "ros_alarms_triggered_total",
                {"level": str(alarm.level), "kind": kind},
            )
            try:
                notify_channels(db, alarm, station, db.get(Site, station.site_id))
            except Exception:
                # 叫应失败不能阻断数据入库；通知日志缺失由运维排查
                pass

    return created


def evaluate_measurement(
    db: Session,
    station: Station,
    metric: str,
    value: float,
    ts: datetime | None = None,
    *,
    auto_recover: bool = True,
) -> list[Alarm]:
    """对单条观测执行规则；保留原有调用方式。"""
    return evaluate_readings(
        db,
        station,
        [(metric, value, ts or platform_now())],
        auto_recover=auto_recover,
    )


def ack_alarm(db: Session, alarm: Alarm, username: str) -> Alarm:
    if alarm.status == "open":
        alarm.status = "acked"
        alarm.acked_at = platform_now()
        alarm.acked_by = username
        db.flush()
    return alarm


def close_alarm(db: Session, alarm: Alarm, note: str = "", closed_by: str = "") -> Alarm:
    if alarm.status != "closed":
        alarm.status = "closed"
        alarm.closed_at = platform_now()
        alarm.closed_by = closed_by
        alarm.close_note = note
        db.flush()
    return alarm


def escalate_unacked(db: Session, now: datetime | None = None, limit: int = 200) -> list[Alarm]:
    """未确认预警升级叫应；间隔与次数按规则/全局配置。"""
    now = now or platform_now()
    alarms = db.scalars(
        select(Alarm)
        .where(Alarm.status == "open", Alarm.acked_at.is_(None))
        .order_by(Alarm.triggered_at)
        .limit(limit)
    ).all()
    escalated: list[Alarm] = []
    for alarm in alarms:
        rule = db.get(AlarmRule, alarm.rule_id) if alarm.rule_id is not None else None
        minutes = rule.escalate_minutes if rule is not None and rule.escalate_minutes > 0 else settings.alarm_escalate_minutes
        if minutes <= 0:
            continue
        if alarm.escalation_count >= max(0, settings.alarm_escalate_max):
            continue
        due = alarm.triggered_at + timedelta(minutes=minutes)
        if alarm.escalated_at is not None:
            due = max(due, alarm.escalated_at + timedelta(minutes=minutes))
        if now < due:
            continue
        station = db.get(Station, alarm.station_id)
        if station is None:
            continue
        alarm.escalated_at = now
        db.flush()
        logs = []
        try:
            logs = notify_channels(
                db,
                alarm,
                station,
                db.get(Site, alarm.site_id),
                prefix="【升级叫应】",
            )
        except Exception:
            logs = []
        # 只有真正发送成功才消耗升级次数；失败保留重试机会
        if any(getattr(log, "status", "") == "sent" for log in logs):
            alarm.escalation_count += 1
            escalated.append(alarm)
        db.flush()
    return escalated


def alarm_stats(
    db: Session,
    site_id: int | None = None,
    site_ids: list[int] | None = None,
) -> dict:
    stmt = select(Alarm).where(Alarm.status.in_(["open", "acked"]))
    if site_id is not None:
        stmt = stmt.where(Alarm.site_id == site_id)
    elif site_ids is not None:
        stmt = stmt.where(Alarm.site_id.in_(site_ids))
    alarms = db.scalars(stmt).all()
    by_level = {str(level): 0 for level in (1, 2, 3, 4)}
    by_kind: dict[str, int] = {}
    for alarm in alarms:
        by_level[str(alarm.level)] = by_level.get(str(alarm.level), 0) + 1
        kind = alarm.trigger_kind or "threshold"
        by_kind[kind] = by_kind.get(kind, 0) + 1

    all_stmt = select(Alarm)
    if site_id is not None:
        all_stmt = all_stmt.where(Alarm.site_id == site_id)
    elif site_ids is not None:
        all_stmt = all_stmt.where(Alarm.site_id.in_(site_ids))
    all_alarms = db.scalars(all_stmt).all()
    open_only = sum(1 for alarm in all_alarms if alarm.status == "open")
    acked = sum(1 for alarm in all_alarms if alarm.status == "acked")
    closed = sum(1 for alarm in all_alarms if alarm.status == "closed")
    escalated = sum(1 for alarm in all_alarms if (alarm.escalation_count or 0) > 0)
    acknowledged = sum(1 for alarm in all_alarms if alarm.acked_at is not None)
    total = len(all_alarms)
    acknowledged_rate = round(acknowledged / total, 3) if total else 0.0
    return {
        "open_alarms": len(alarms),
        "alarms_by_level": by_level,
        "alarms_by_kind": by_kind,
        "total_alarms": total,
        "open_only": open_only,
        "acked_alarms": acked,
        "closed_alarms": closed,
        "escalated_alarms": escalated,
        "unclosed": len(alarms),
        "acknowledged_alarms": acknowledged,
        "acknowledged_rate": acknowledged_rate,
        # 兼容旧调用方；含义统一为确认率，不把关闭状态当作人工确认证据。
        "call_rate": acknowledged_rate,
        "scope": {
            "site_id": site_id,
            "site_ids": [site_id] if site_id is not None else site_ids,
            "record_range": "all_history",
            "description": "所选水库或当前用户可见水库的全部历史预警，不受列表筛选和分页限制",
            "acknowledged_basis": "acked_at 非空；自动恢复或直接关闭均不视为确认",
            "unclosed_statuses": ["open", "acked"],
        },
    }


def reconcile_with_current(db: Session, site_id: int) -> list[int]:
    """按当前最新实测复核未闭环的阈值类预警。

    条件已经不满足的自动关闭并写明依据；趋势/外推/复合类规则不在这里处理，
    仍由规则引擎在下一次上报时判断。返回被关闭的预警 ID。
    """
    now = platform_now()
    closed: list[int] = []
    rows = db.execute(
        select(Alarm, AlarmRule)
        .join(AlarmRule, AlarmRule.id == Alarm.rule_id)
        .where(
            Alarm.site_id == site_id,
            Alarm.status.in_(["open", "acked"]),
        )
    ).all()
    for alarm, rule in rows:
        if (rule.rule_type or "threshold") != "threshold":
            continue
        latest = db.execute(
            select(Measurement.value)
            .where(
                Measurement.site_id == site_id,
                Measurement.station_id == alarm.station_id,
                Measurement.metric == alarm.metric,
                Measurement.quality == "ok",
            )
            .order_by(Measurement.ts.desc())
            .limit(1)
        ).first()
        if latest is None:
            continue
        value = float(latest[0])
        if condition_match(rule, value):
            continue
        previous = "已确认" if alarm.status == "acked" else "未确认"
        alarm.status = "closed"
        alarm.closed_at = now
        alarm.closed_by = "系统自动"
        alarm.close_note = (
            f"按当前实测 {value:g} 复核，已不满足规则“{rule.name}”，系统自动关闭（原状态：{previous}）"
        )
        closed.append(alarm.id)
    if closed:
        db.flush()
    return closed
