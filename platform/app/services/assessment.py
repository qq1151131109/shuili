"""运行管理考核评价：按平台内留痕数据自动取分，人工项单独评分。

口径（与 docs/tech/2026-10-29-运行管理考核评价设计.md 一致）：
- 单项得分 = 权重 × 达标率；总分 = Σ单项得分 ÷ Σ计入权重 × 100。
- 样本为 0 的指标标为「无数据」并从分母剔除，避免「本期没有闸门操作」被当成 0 分。
- 值班交接率的分母是日历天数，未排班即缺口，按 0 分计。
- 所有时间判断使用平台业务时间；每个单项都必须能说清依据与样本量。
"""

from __future__ import annotations

from datetime import date, datetime, time, timedelta

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..config import platform_now
from ..models import (
    Alarm,
    AssessmentIndicator,
    AssessmentManualScore,
    DutyShift,
    GateOperation,
    Hazard,
    InspectionRecord,
    InspectionTask,
    MaintenanceOrder,
    MANUAL_SOURCE,
    Measurement,
    Station,
)

# 预警响应时限（分钟）：超过即视为未及时确认，预警闭环率也用它判断"已过时限"
RESPONSE_LIMIT_MINUTES = 60
# 隐患整改宽限：只有超过 due_at 仍未销号才扣分，整改中的不扣
GRADE_THRESHOLDS = ((90.0, "优秀"), (80.0, "良好"), (70.0, "合格"))

DEFAULT_INDICATORS: tuple[dict, ...] = (
    {
        "code": "data_completeness",
        "name": "监测数据到报率",
        "category": "监测预警",
        "weight": 20.0,
        "method": "auto",
        "source_key": "completeness",
        "description": "各遥测站在期间内的实际到报点数 ÷ 应报点数；视频站不计入。",
        "sort_order": 10,
    },
    {
        "code": "alarm_response",
        "name": "预警响应及时率",
        "category": "监测预警",
        "weight": 15.0,
        "method": "auto",
        "source_key": "alarm_response",
        "description": f"期间触发的预警中，{RESPONSE_LIMIT_MINUTES} 分钟内确认知悉的比例；未确认按超时计。",
        "sort_order": 20,
    },
    {
        "code": "alarm_closure",
        "name": "预警闭环率",
        "category": "监测预警",
        "weight": 10.0,
        "method": "auto",
        "source_key": "alarm_closure",
        "description": f"已过 {RESPONSE_LIMIT_MINUTES} 分钟响应时限的预警中，完成关闭的比例。",
        "sort_order": 30,
    },
    {
        "code": "inspection_rate",
        "name": "巡检任务完成率",
        "category": "巡查管护",
        "weight": 15.0,
        "method": "auto",
        "source_key": "inspection",
        "description": "期间到期的巡检任务中，在截止时间前完成的比例。",
        "sort_order": 40,
    },
    {
        "code": "hazard_closure",
        "name": "隐患闭环率",
        "category": "巡查管护",
        "weight": 10.0,
        "method": "auto",
        "source_key": "hazard",
        "description": "1 − 期末超期未销号隐患 ÷ 期间存在的隐患数；整改中且未超期的不扣分。",
        "sort_order": 50,
    },
    {
        "code": "maintenance_rate",
        "name": "工单按时完成率",
        "category": "巡查管护",
        "weight": 15.0,
        "method": "auto",
        "source_key": "maintenance",
        "description": "期间到期的管护工单中，在计划时间前完成验收的比例。",
        "sort_order": 60,
    },
    {
        "code": "duty_handover",
        "name": "值班交接完整率",
        "category": "值班工情",
        "weight": 5.0,
        "method": "auto",
        "source_key": "duty",
        "description": "期间已排班（在岗或已交接）的日期 ÷ 日历天数；未排班即缺口。",
        "sort_order": 70,
    },
    {
        "code": "gate_compliance",
        "name": "闸门操作票合规率",
        "category": "值班工情",
        "weight": 5.0,
        "method": "auto",
        "source_key": "gate",
        "description": "期间已执行的启闭操作票中，监护人、签字、操作前检查清单齐全的比例。",
        "sort_order": 80,
    },
    {
        "code": "archive_score",
        "name": "档案与制度完备（人工评分）",
        "category": "档案制度",
        "weight": 5.0,
        "method": "manual",
        "source_key": "manual",
        "description": "档案完整性、制度上墙、预案演练等需人工判断的项，评分时填写依据。",
        "sort_order": 90,
    },
)

AUTO_SOURCE_KEYS = {item["source_key"] for item in DEFAULT_INDICATORS if item["method"] == "auto"}


def ensure_indicators(db: Session, site_id: int) -> list[AssessmentIndicator]:
    """首次进入考核页时按默认模板生成本站指标；之后以库里的权重为准。"""
    rows = list(
        db.scalars(
            select(AssessmentIndicator)
            .where(AssessmentIndicator.site_id == site_id)
            .order_by(AssessmentIndicator.sort_order, AssessmentIndicator.id)
        ).all()
    )
    if rows:
        return rows
    for item in DEFAULT_INDICATORS:
        db.add(AssessmentIndicator(site_id=site_id, **item))
    try:
        db.commit()
    except IntegrityError:
        # 两个请求同时首次打开时可能都判定为空，由唯一约束兜底，回滚后按已有记录返回
        db.rollback()
    return list(
        db.scalars(
            select(AssessmentIndicator)
            .where(AssessmentIndicator.site_id == site_id)
            .order_by(AssessmentIndicator.sort_order, AssessmentIndicator.id)
        ).all()
    )


def period_bounds(start: date, end: date) -> tuple[datetime, datetime, int]:
    if end < start:
        raise ValueError("考核结束日期不能早于开始日期")
    begin = datetime.combine(start, time.min)
    finish = datetime.combine(end + timedelta(days=1), time.min)
    return begin, finish, (end - start).days + 1


def _item(
    indicator: AssessmentIndicator,
    *,
    rate: float | None,
    sample: int,
    basis: str,
    detail: list[dict] | None = None,
) -> dict:
    """status: scored 已计入 / no_data 无样本不计入 / pending 待人工评分。"""
    if rate is None or sample <= 0:
        status = "pending" if indicator.method == "manual" else "no_data"
        return {
            "code": indicator.code,
            "name": indicator.name,
            "category": indicator.category,
            "weight": round(indicator.weight, 1),
            "method": indicator.method,
            "status": status,
            "rate": None,
            "sample": sample,
            "score": None,
            "basis": basis,
            "detail": detail or [],
        }
    rate = max(0.0, min(1.0, rate))
    return {
        "code": indicator.code,
        "name": indicator.name,
        "category": indicator.category,
        "weight": round(indicator.weight, 1),
        "method": indicator.method,
        "status": "scored",
        "rate": round(rate, 4),
        "sample": sample,
        "score": round(indicator.weight * rate, 1),
        "basis": basis,
        "detail": detail or [],
    }


def completeness_counts(
    db: Session, site_ids: list[int], begin: datetime, finish: datetime
) -> dict[tuple[int, int, str], int]:
    """一次聚合多座水库的到报点数，供多库排名复用，避免每库各扫一遍窗口。

    只统计遥测到报：人工观测是补测，不是设备上报，计入会虚增考核分。
    """
    if not site_ids:
        return {}
    rows = db.execute(
        select(Measurement.site_id, Measurement.station_id, Measurement.metric, func.count(Measurement.id))
        .where(
            Measurement.site_id.in_(site_ids),
            Measurement.ts >= begin,
            Measurement.ts < finish,
            Measurement.quality == "ok",
            Measurement.source != MANUAL_SOURCE,
        )
        .group_by(Measurement.site_id, Measurement.station_id, Measurement.metric)
    ).all()
    return {(int(site_id), int(station_id), str(metric)): int(total) for site_id, station_id, metric, total in rows}


def _completeness(
    db: Session,
    site_id: int,
    begin: datetime,
    finish: datetime,
    days: int,
    counts: dict[tuple[int, int, str], int] | None = None,
) -> dict:
    stations = [
        station
        for station in db.scalars(select(Station).where(Station.site_id == site_id)).all()
        if station.type != "video"
    ]
    # 一次 GROUP BY 聚合：逐站 count 会按 site+ts 索引把整库窗口重扫 N 遍
    if counts is None:
        counts = completeness_counts(db, [site_id], begin, finish)
    rows: list[dict] = []
    rates: list[float] = []
    for station in stations:
        interval = station.expected_interval_minutes or 60
        expected = max(1, round(days * 24 * 60 / interval))
        actual = counts.get((site_id, station.id, station.metric), 0)
        rate = min(1.0, actual / expected)
        rates.append(rate)
        rows.append(
            {
                "label": station.name,
                "value": f"{actual}/{expected} 条（{rate * 100:.1f}%）",
                "status": "ok" if rate >= 0.9 else "warn" if rate >= 0.7 else "bad",
            }
        )
    if not rates:
        return _item_by_key(
            "completeness", rate=None, sample=0, basis="该水库没有遥测测站，无法计算到报率。"
        )
    average = sum(rates) / len(rates)
    worst = min(zip(rates, stations), key=lambda pair: pair[0])
    return _item_by_key(
        "completeness",
        rate=average,
        sample=len(rates),
        basis=f"{len(rates)} 站平均 {average * 100:.1f}%，最低 {worst[1].name} {worst[0] * 100:.1f}%",
        detail=sorted(rows, key=lambda row: row["value"]),
    )


def _item_by_key(code: str, **kwargs) -> dict:
    """给非指标清单调用方用的占位：真正组装在 evaluate() 里按 code 合并。"""
    return {"code": code, **kwargs}


def _alarm_response(db: Session, site_id: int, begin: datetime, finish: datetime) -> dict:
    alarms = list(
        db.scalars(
            select(Alarm)
            .where(Alarm.site_id == site_id, Alarm.triggered_at >= begin, Alarm.triggered_at < finish)
            .order_by(Alarm.triggered_at)
        ).all()
    )
    if not alarms:
        return {"code": "alarm_response", "rate": None, "sample": 0, "basis": "本期没有触发预警。"}
    timely = 0
    rows: list[dict] = []
    minutes: list[float] = []
    for alarm in alarms:
        if alarm.acked_at is None:
            rows.append(
                {
                    "label": alarm.triggered_at.strftime("%m-%d %H:%M"),
                    "value": f"{alarm.message}｜未确认",
                    "status": "bad",
                }
            )
            continue
        delta = (alarm.acked_at - alarm.triggered_at).total_seconds() / 60
        minutes.append(delta)
        ok = delta <= RESPONSE_LIMIT_MINUTES
        timely += 1 if ok else 0
        rows.append(
            {
                "label": alarm.triggered_at.strftime("%m-%d %H:%M"),
                "value": f"{alarm.message}｜{delta:.0f} 分钟{'确认' if ok else '确认（超时）'}",
                "status": "ok" if ok else "warn",
            }
        )
    average = sum(minutes) / len(minutes) if minutes else None
    unacked = sum(1 for alarm in alarms if alarm.acked_at is None)
    basis = f"{len(alarms)} 条中 {timely} 条 {RESPONSE_LIMIT_MINUTES} 分钟内确认"
    basis += f"，均值 {average:.0f} 分钟" if average is not None else ""
    basis += f"；{unacked} 条未确认"
    return {
        "code": "alarm_response",
        "rate": timely / len(alarms),
        "sample": len(alarms),
        "basis": basis,
        "detail": rows[:30],
    }


def _alarm_closure(db: Session, site_id: int, begin: datetime, finish: datetime) -> dict:
    deadline = finish - timedelta(minutes=RESPONSE_LIMIT_MINUTES)
    alarms = list(
        db.scalars(
            select(Alarm)
            .where(Alarm.site_id == site_id, Alarm.triggered_at >= begin, Alarm.triggered_at <= deadline)
            .order_by(Alarm.triggered_at)
        ).all()
    )
    if not alarms:
        return {
            "code": "alarm_closure",
            "rate": None,
            "sample": 0,
            "basis": f"本期没有超过 {RESPONSE_LIMIT_MINUTES} 分钟处置时限的预警。",
        }
    open_rows = [
        {
            "label": alarm.triggered_at.strftime("%m-%d %H:%M"),
            "value": f"{alarm.message}｜仍未关闭",
            "status": "bad",
        }
        for alarm in alarms
        if alarm.closed_at is None
    ]
    closed = len(alarms) - len(open_rows)
    return {
        "code": "alarm_closure",
        "rate": closed / len(alarms),
        "sample": len(alarms),
        "basis": f"已过时限 {len(alarms)} 条，已关闭 {closed} 条，未关闭 {len(open_rows)} 条",
        "detail": open_rows[:30],
    }


def _inspection(db: Session, site_id: int, begin: datetime, finish: datetime) -> dict:
    tasks = list(
        db.scalars(
            select(InspectionTask)
            .where(
                InspectionTask.site_id == site_id,
                InspectionTask.due_at.is_not(None),
                InspectionTask.due_at >= begin,
                InspectionTask.due_at < finish,
            )
            .order_by(InspectionTask.due_at)
        ).all()
    )
    if not tasks:
        return {"code": "inspection", "rate": None, "sample": 0, "basis": "本期没有设置截止时间的巡检任务。"}
    rows: list[dict] = []
    timely = 0
    for task in tasks:
        if task.status == "done" and task.completed_at is not None and task.completed_at <= task.due_at:
            timely += 1
            continue
        if task.status == "done":
            note = "完成时间缺失或晚于截止"
        elif task.status == "overdue":
            note = "已超期"
        else:
            note = "未完成"
        rows.append(
            {
                "label": task.due_at.strftime("%m-%d %H:%M"),
                "value": f"{task.type} 巡检 · {task.assignee or '未指派'}｜{note}",
                "status": "bad" if task.status != "done" else "warn",
            }
        )
    # 补录率单独说明：补录本身不算错（断网、纸质记录都要补），但考核材料要能说清多少是事后补的。
    backfill = db.scalar(
        select(func.count())
        .select_from(InspectionRecord)
        .join(InspectionTask, InspectionTask.id == InspectionRecord.task_id)
        .where(
            InspectionTask.site_id == site_id,
            InspectionTask.due_at.is_not(None),
            InspectionTask.due_at >= begin,
            InspectionTask.due_at < finish,
            InspectionRecord.is_backfill.is_(True),
        )
    ) or 0
    basis = f"到期 {len(tasks)} 个任务，按时完成 {timely} 个"
    basis += f"；其中补录记录 {backfill} 条（记录时间与提交时间相差超过 12 小时）" if backfill else "；无补录记录"
    return {
        "code": "inspection",
        "rate": timely / len(tasks),
        "sample": len(tasks),
        "basis": basis,
        "detail": rows[:30],
    }


def _hazard(db: Session, site_id: int, begin: datetime, finish: datetime) -> dict:
    hazards = list(
        db.scalars(
            select(Hazard).where(Hazard.site_id == site_id, Hazard.created_at < finish)
        ).all()
    )
    active = [
        hazard
        for hazard in hazards
        if hazard.closed_at is None or hazard.closed_at >= begin
    ]
    if not active:
        return {"code": "hazard", "rate": None, "sample": 0, "basis": "本期没有隐患记录。"}
    overdue = [
        hazard
        for hazard in active
        if hazard.status != "closed" and hazard.due_at is not None and hazard.due_at < finish
    ]
    rows = [
        {
            "label": hazard.due_at.strftime("%m-%d") if hazard.due_at else "无期限",
            "value": f"{hazard.title}｜{hazard.responsible or '未指派'}｜超期未销号",
            "status": "bad",
        }
        for hazard in overdue
    ]
    rate = 1 - len(overdue) / len(active)
    return {
        "code": "hazard",
        "rate": rate,
        "sample": len(active),
        "basis": f"隐患 {len(active)} 条，超期未销号 {len(overdue)} 条",
        "detail": rows[:30],
    }


def _maintenance(db: Session, site_id: int, begin: datetime, finish: datetime) -> dict:
    orders = list(
        db.scalars(
            select(MaintenanceOrder)
            .where(
                MaintenanceOrder.site_id == site_id,
                MaintenanceOrder.planned_at.is_not(None),
                MaintenanceOrder.planned_at >= begin,
                MaintenanceOrder.planned_at < finish,
            )
            .order_by(MaintenanceOrder.planned_at)
        ).all()
    )
    if not orders:
        return {"code": "maintenance", "rate": None, "sample": 0, "basis": "本期没有设置计划时间的管护工单。"}
    rows: list[dict] = []
    timely = 0
    for order in orders:
        if order.status == "done" and order.completed_at is not None and order.completed_at <= order.planned_at:
            timely += 1
            continue
        note = "已完成但晚于计划" if order.status == "done" else "未完成"
        rows.append(
            {
                "label": order.planned_at.strftime("%m-%d %H:%M"),
                "value": f"{order.title}｜{order.assignee or '未指派'}｜{note}",
                "status": "bad" if order.status != "done" else "warn",
            }
        )
    return {
        "code": "maintenance",
        "rate": timely / len(orders),
        "sample": len(orders),
        "basis": f"到期 {len(orders)} 个工单，按时完成 {timely} 个",
        "detail": rows[:30],
    }


def _duty(db: Session, site_id: int, start: date, end: date, days: int) -> dict:
    covered = {
        row
        for row in db.scalars(
            select(DutyShift.shift_date).where(
                DutyShift.site_id == site_id,
                DutyShift.shift_date >= start,
                DutyShift.shift_date <= end,
                DutyShift.status.in_(("on_duty", "handed_over")),
            )
        ).all()
    }
    missing = [
        (start + timedelta(days=offset)).isoformat()
        for offset in range(days)
        if (start + timedelta(days=offset)) not in covered
    ]
    rows = [
        {"label": day, "value": "未排班", "status": "bad"} for day in missing[:30]
    ]
    return {
        "code": "duty",
        "rate": len(covered) / days,
        "sample": days,
        "basis": f"{days} 天中排班交接 {len(covered)} 天，缺 {len(missing)} 天",
        "detail": rows,
    }


def _gate(db: Session, site_id: int, begin: datetime, finish: datetime) -> dict:
    ops = list(
        db.scalars(
            select(GateOperation).where(
                GateOperation.site_id == site_id,
                GateOperation.status == "executed",
                GateOperation.exec_finished_at.is_not(None),
                GateOperation.exec_finished_at >= begin,
                GateOperation.exec_finished_at < finish,
            )
        ).all()
    )
    if not ops:
        return {
            "code": "gate",
            "rate": None,
            "sample": 0,
            "basis": "本期没有已执行的闸门操作票，不计入总分。",
        }
    rows: list[dict] = []
    compliant = 0
    for op in ops:
        defects = []
        if not op.monitor:
            defects.append("缺监护人")
        if not op.signature:
            defects.append("缺签字")
        if not op.checklist:
            defects.append("缺检查清单")
        if defects:
            rows.append(
                {
                    "label": op.op_no or f"#{op.id}",
                    "value": f"{op.gate_name or '闸门'}｜{'、'.join(defects)}",
                    "status": "warn",
                }
            )
        else:
            compliant += 1
    return {
        "code": "gate",
        "rate": compliant / len(ops),
        "sample": len(ops),
        "basis": f"已执行 {len(ops)} 张，监护/签字/清单齐全 {compliant} 张",
        "detail": rows[:30],
    }


def _manual(db: Session, site_id: int, start: date, end: date) -> dict:
    rows = list(
        db.scalars(
            select(AssessmentManualScore).where(
                AssessmentManualScore.site_id == site_id,
                AssessmentManualScore.period_start == start,
                AssessmentManualScore.period_end == end,
            )
        ).all()
    )
    if not rows:
        return {
            "code": "manual",
            "rate": None,
            "sample": 0,
            "basis": "尚未人工评分。人工项需要填写评分依据，未评分时不计入总分。",
        }
    total_weight = sum(row.weight for row in rows) or 1.0
    total_score = sum(row.score for row in rows)
    detail = [
        {
            "label": row.code,
            "value": f"{row.score:.1f}/{row.weight:.1f}｜{row.note or '未填写依据'}｜{row.scored_by or '未署名'}",
            "status": "ok",
        }
        for row in rows
    ]
    notes = "；".join(row.note for row in rows if row.note)
    return {
        "code": "manual",
        "rate": total_score / total_weight,
        "sample": len(rows),
        "basis": f"人工评分 {total_score:.1f}/{total_weight:.1f}" + (f"：{notes}" if notes else "。"),
        "detail": detail,
    }


def evaluate(
    db: Session,
    site,
    start: date,
    end: date,
    counts: dict[tuple[int, int, str], int] | None = None,
) -> dict:
    begin, finish, days = period_bounds(start, end)
    indicators = ensure_indicators(db, site.id)
    computed = {
        "completeness": _completeness(db, site.id, begin, finish, days, counts),
        "alarm_response": _alarm_response(db, site.id, begin, finish),
        "alarm_closure": _alarm_closure(db, site.id, begin, finish),
        "inspection": _inspection(db, site.id, begin, finish),
        "hazard": _hazard(db, site.id, begin, finish),
        "maintenance": _maintenance(db, site.id, begin, finish),
        "duty": _duty(db, site.id, start, end, days),
        "gate": _gate(db, site.id, begin, finish),
        "manual": _manual(db, site.id, start, end),
    }
    items: list[dict] = []
    for indicator in indicators:
        if not indicator.enabled:
            continue
        raw = computed.get(indicator.source_key) or {}
        items.append(
            _item(
                indicator,
                rate=raw.get("rate"),
                sample=int(raw.get("sample") or 0),
                basis=str(raw.get("basis") or "未取到依据"),
                detail=list(raw.get("detail") or []),
            )
        )
    scored = [item for item in items if item["status"] == "scored"]
    included_weight = sum(item["weight"] for item in scored)
    total_weight = sum(item["weight"] for item in items)
    total_score = round(sum(item["score"] for item in scored) / included_weight * 100, 1) if included_weight else None
    grade = _grade(total_score)
    return {
        "site_id": site.id,
        "site_name": site.name,
        "period": {"start": start.isoformat(), "end": end.isoformat(), "days": days},
        "total_score": total_score,
        "grade": grade,
        "included_weight": round(included_weight, 1),
        "total_weight": round(total_weight, 1),
        "item_count": len(scored),
        "excluded_count": len(items) - len(scored),
        "items": items,
        "generated_at": platform_now().isoformat(timespec="seconds"),
        "note": "评分只依据平台内已留痕数据；未接入或本期无样本的指标不计入总分，并按已计权重折算。",
    }


def _grade(total: float | None) -> str:
    if total is None:
        return "无有效指标"
    for threshold, label in GRADE_THRESHOLDS:
        if total >= threshold:
            return label
    return "待改进"


def scope_start(end: date, days: int = 30) -> date:
    return end - timedelta(days=days - 1)
