"""周期养护计划：到期生成养护工单。

口径：
- 一条计划同一周期只生成一张工单（plan_id + period_key 唯一），后台重复调度、
  多实例并发都不会重复派单。
- 错过多个周期时不补造一堆积压工单：只为最早的到期周期生成一张，其余直接推进到
  下一个未来周期。否则系统一上线就会涌出几十张「历史欠账」工单。
- 平台只生成工单，不代替现场作业与验收。
"""

from __future__ import annotations

import calendar
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..config import platform_now
from ..models import MaintenanceOrder, MaintenancePlan
from . import observability

CYCLES = ("daily", "weekly", "monthly", "quarterly", "yearly")
CATEGORIES = {"repair", "clean", "mow", "duty", "termite", "inspection", "other"}


def advance(moment: datetime, cycle: str) -> datetime:
    """按周期推进到期时间；月末按当月实际天数收敛（1 月 31 日 + 1 月 = 2 月末）。"""
    if cycle == "daily":
        from datetime import timedelta

        return moment + timedelta(days=1)
    if cycle == "weekly":
        from datetime import timedelta

        return moment + timedelta(days=7)
    months = {"monthly": 1, "quarterly": 3, "yearly": 12}.get(cycle, 1)
    total = moment.month - 1 + months
    year = moment.year + total // 12
    month = total % 12 + 1
    day = min(moment.day, calendar.monthrange(year, month)[1])
    return moment.replace(year=year, month=month, day=day)


def _period_key(moment: datetime) -> str:
    return moment.strftime("%Y%m%d")


def _create_order(db: Session, plan: MaintenancePlan, due: datetime) -> bool:
    period = _period_key(due)
    existing = db.scalar(
        select(MaintenanceOrder.id).where(
            MaintenanceOrder.plan_id == plan.id,
            MaintenanceOrder.period_key == period,
        )
    )
    if existing is not None:
        return False
    order = MaintenanceOrder(
        site_id=plan.site_id,
        category=plan.category,
        title=plan.title,
        description=plan.standard,
        assignee=plan.assignee,
        planned_at=due,
        status="pending",
        plan_id=plan.id,
        period_key=period,
        created_at=platform_now(),
    )
    try:
        # 用保存点包住写入：唯一索引冲突只回滚这一条，不影响本批其他计划。
        with db.begin_nested():
            db.add(order)
            db.flush()
    except IntegrityError:
        return False
    observability.inc("ros_maintenance_plan_orders_total", {"result": "created"}, 1)
    return True


def generate_due(db: Session, now: datetime | None = None, *, site_id: int | None = None, plan_id: int | None = None) -> int:
    """生成到期的养护工单，返回本次新建数量。调用方负责 commit。

    plan_id 用于页面上的「立即生成」：那一行点了只处理那一行，不顺带建同库其他到期计划。
    """
    now = now or platform_now()
    stmt = select(MaintenancePlan).where(
        MaintenancePlan.enabled.is_(True),
        MaintenancePlan.next_due_at <= now,
    )
    if site_id is not None:
        stmt = stmt.where(MaintenancePlan.site_id == site_id)
    if plan_id is not None:
        stmt = stmt.where(MaintenancePlan.id == plan_id)
    created = 0
    for plan in db.scalars(stmt.order_by(MaintenancePlan.next_due_at)).all():
        due = plan.next_due_at
        if _create_order(db, plan, due):
            created += 1
        # 无论是否新建，都把到期时间推进到未来第一个周期，避免积压。
        next_due = advance(due, plan.cycle)
        guard = 0
        while next_due <= now and guard < 240:
            next_due = advance(next_due, plan.cycle)
            guard += 1
        plan.next_due_at = next_due
        plan.last_generated_at = now
    db.flush()
    return created


def due_preview(plan: MaintenancePlan) -> dict:
    """供页面展示「下次什么时候生成、已到期几天」。"""
    now = platform_now()
    overdue_days = max(0, (now - plan.next_due_at).days)
    return {
        "next_due_at": plan.next_due_at,
        "next_cycle_at": advance(plan.next_due_at, plan.cycle),
        "overdue_days": overdue_days,
        "due_now": plan.enabled and plan.next_due_at <= now,
    }
