"""周期养护计划：到期生成工单、周期推进与幂等。

锁住三条业务约束：
1. 计划到期自动生成工单，是「该做的有没有按时做」的证据来源；
2. 同一计划同一周期只生成一张工单，后台重复执行或多实例都不会重复派单；
3. 错过多个周期不为历史每一期补单，只生成最早一期后跳到未来，避免一上线就涌出积压工单。
"""

from __future__ import annotations

from datetime import datetime, timedelta

import pytest
from sqlalchemy import delete, select

from app.db import SessionLocal
from app.models import MaintenanceOrder, MaintenancePlan, Site, User
from app.services import maintenance_plan


def test_advance_clamps_month_end():
    assert maintenance_plan.advance(datetime(2026, 1, 31), "monthly") == datetime(2026, 2, 28)
    assert maintenance_plan.advance(datetime(2026, 3, 31), "monthly") == datetime(2026, 4, 30)
    assert maintenance_plan.advance(datetime(2026, 11, 30), "quarterly") == datetime(2027, 2, 28)
    assert maintenance_plan.advance(datetime(2026, 6, 15), "yearly") == datetime(2027, 6, 15)
    assert maintenance_plan.advance(datetime(2026, 6, 15), "daily") == datetime(2026, 6, 16)
    assert maintenance_plan.advance(datetime(2026, 6, 15), "weekly") == datetime(2026, 6, 22)


@pytest.fixture()
def plan_site():
    with SessionLocal() as db:
        site = Site(code="PLAN-TEST", name="养护计划测试水库", region="测试")
        db.add(site)
        db.commit()
        db.refresh(site)
        site_id = site.id
        users = db.scalars(
            select(User).where(User.role.in_(["manager", "inspector", "viewer"]))
        ).all()
        saved = {user.username: list(user.site_ids or []) for user in users}
        for user in users:
            user.site_ids = sorted({*(user.site_ids or []), site.id})
        db.commit()
    try:
        yield {"site_id": site_id}
    finally:
        with SessionLocal() as db:
            db.execute(delete(MaintenanceOrder).where(MaintenanceOrder.site_id == site_id))
            db.execute(delete(MaintenancePlan).where(MaintenancePlan.site_id == site_id))
            db.execute(delete(Site).where(Site.id == site_id))
            for user in db.scalars(
                select(User).where(User.role.in_(["manager", "inspector", "viewer"]))
            ).all():
                if user.username in saved:
                    user.site_ids = saved[user.username]
            db.commit()


def _create_plan(client, headers, site_id: int, **overrides) -> dict:
    body = {
        "site_id": site_id,
        "title": "坝坡割草",
        "category": "mow",
        "cycle": "quarterly",
        "standard": "草高控制在 20 cm 以下，每季度至少 1 次",
        "assignee": "养护队",
        "next_due_at": (datetime.now() - timedelta(days=3)).isoformat(),
    }
    body.update(overrides)
    res = client.post("/api/ops/maintenance-plans", headers=headers, json=body)
    assert res.status_code == 201, res.text
    return res.json()


def test_create_plan_and_list(client, admin_headers, plan_site):
    site_id = plan_site["site_id"]
    plan = _create_plan(client, admin_headers, site_id)
    assert plan["due_now"] is True
    assert plan["overdue_days"] >= 2
    assert plan["next_due_at"]

    listed = client.get(f"/api/ops/maintenance-plans?site_id={site_id}", headers=admin_headers)
    assert listed.status_code == 200
    assert [row["id"] for row in listed.json()] == [plan["id"]]


def test_generate_due_creates_one_order_per_period(client, admin_headers, plan_site):
    site_id = plan_site["site_id"]
    plan = _create_plan(client, admin_headers, site_id)

    first = client.post(
        f"/api/ops/maintenance-plans/{plan['id']}/run", headers=admin_headers
    )
    assert first.status_code == 200, first.text
    assert first.json()["created"] == 1

    with SessionLocal() as db:
        orders = db.scalars(
            select(MaintenanceOrder).where(MaintenanceOrder.plan_id == plan["id"])
        ).all()
        assert len(orders) == 1
        assert orders[0].status == "pending"
        assert orders[0].period_key
        assert orders[0].description.startswith("草高控制")
        updated = db.get(MaintenancePlan, plan["id"])
        assert updated.next_due_at > datetime.now()
        assert updated.last_generated_at is not None

    again = client.post(f"/api/ops/maintenance-plans/{plan['id']}/run", headers=admin_headers)
    assert again.json()["created"] == 0, "同一周期不得重复生成工单"


def test_run_button_only_touches_that_plan(client, admin_headers, plan_site):
    """页面上「立即生成」长在某一行，点它不能顺带把同库其他到期计划也建了单。"""
    site_id = plan_site["site_id"]
    first = _create_plan(client, admin_headers, site_id, title="坝坡割草")
    second = _create_plan(client, admin_headers, site_id, title="启闭机保养", category="repair")

    res = client.post(f"/api/ops/maintenance-plans/{first['id']}/run", headers=admin_headers)
    assert res.status_code == 200, res.text
    assert res.json()["created"] == 1
    assert res.json()["plan_id"] == first["id"]

    with SessionLocal() as db:
        assert db.scalars(
            select(MaintenanceOrder).where(MaintenanceOrder.plan_id == first["id"])
        ).all()
        assert not db.scalars(
            select(MaintenanceOrder).where(MaintenanceOrder.plan_id == second["id"])
        ).all(), "另一条到期计划不该被一起生成"


def test_missed_cycles_only_generate_earliest_order(plan_site):
    site_id = plan_site["site_id"]
    now = datetime.now()
    with SessionLocal() as db:
        plan = MaintenancePlan(
            site_id=site_id,
            title="闸门年度保养",
            category="repair",
            cycle="monthly",
            next_due_at=now - timedelta(days=100),
            created_at=now,
        )
        db.add(plan)
        db.commit()
        plan_id = plan.id

    with SessionLocal() as db:
        created = maintenance_plan.generate_due(db, now=now, site_id=site_id)
        db.commit()
    assert created == 1, "错过多期只为最早一期生成工单"

    with SessionLocal() as db:
        orders = db.scalars(select(MaintenanceOrder).where(MaintenanceOrder.plan_id == plan_id)).all()
        assert len(orders) == 1
        updated = db.get(MaintenancePlan, plan_id)
        assert updated.next_due_at > now, "到期时间必须推进到未来，避免持续积压"


def test_long_backlog_catches_up_in_one_run(plan_site):
    """日周期积压一年多时，一次运行就要推到未来；否则后台每小时都会再补一张历史单。"""
    site_id = plan_site["site_id"]
    now = datetime.now()
    with SessionLocal() as db:
        plan = MaintenancePlan(
            site_id=site_id,
            title="每日巡查养护",
            category="inspection",
            cycle="daily",
            next_due_at=now - timedelta(days=667),
            created_at=now,
        )
        db.add(plan)
        db.commit()
        plan_id = plan.id

    with SessionLocal() as db:
        assert maintenance_plan.generate_due(db, now=now, site_id=site_id) == 1
        db.commit()
    with SessionLocal() as db:
        updated = db.get(MaintenancePlan, plan_id)
        assert updated.next_due_at > now, "积压一年多的日周期计划必须一次追到未来"

    with SessionLocal() as db:
        assert maintenance_plan.generate_due(db, now=now, site_id=site_id) == 0, "追平后不应再补历史工单"
        db.commit()
    with SessionLocal() as db:
        orders = db.scalars(select(MaintenanceOrder).where(MaintenanceOrder.plan_id == plan_id)).all()
        assert len(orders) == 1


def test_order_payload_exposes_source_plan(client, admin_headers, plan_site):
    """自动生成的工单要能回答「这张单是哪条计划、哪个周期生成的」。"""
    site_id = plan_site["site_id"]
    plan = _create_plan(client, admin_headers, site_id)
    client.post(f"/api/ops/maintenance-plans/{plan['id']}/run", headers=admin_headers)
    rows = client.get(f"/api/ops/maintenance?site_id={site_id}", headers=admin_headers).json()
    generated = [row for row in rows if row.get("plan_id") == plan["id"]]
    assert generated, "列表里找不到计划生成的工单"
    assert generated[0]["period_key"], "工单缺少周期标识"


def test_disabled_plan_is_skipped(plan_site):
    site_id = plan_site["site_id"]
    now = datetime.now()
    with SessionLocal() as db:
        plan = MaintenancePlan(
            site_id=site_id,
            title="停用计划",
            category="other",
            cycle="monthly",
            next_due_at=now - timedelta(days=30),
            enabled=False,
            created_at=now,
        )
        db.add(plan)
        db.commit()
        plan_id = plan.id
    with SessionLocal() as db:
        assert maintenance_plan.generate_due(db, now=now, site_id=site_id) == 0
        db.commit()
        assert db.scalar(
            select(MaintenanceOrder.id).where(MaintenanceOrder.plan_id == plan_id)
        ) is None


def test_viewer_cannot_create_plan(client, viewer_headers, plan_site):
    res = client.post(
        "/api/ops/maintenance-plans",
        headers=viewer_headers,
        json={"site_id": plan_site["site_id"], "title": "越权计划"},
    )
    assert res.status_code == 403


def test_invalid_category_and_cycle_rejected(client, admin_headers, plan_site):
    bad_category = client.post(
        "/api/ops/maintenance-plans",
        headers=admin_headers,
        json={"site_id": plan_site["site_id"], "title": "测试", "category": "unknown"},
    )
    assert bad_category.status_code == 422

    bad_cycle = client.post(
        "/api/ops/maintenance-plans",
        headers=admin_headers,
        json={"site_id": plan_site["site_id"], "title": "测试", "cycle": "hourly"},
    )
    assert bad_cycle.status_code == 422


def test_disable_plan_via_patch(client, admin_headers, plan_site):
    plan = _create_plan(client, admin_headers, plan_site["site_id"])
    res = client.patch(
        f"/api/ops/maintenance-plans/{plan['id']}",
        headers=admin_headers,
        json={"enabled": False},
    )
    assert res.status_code == 200, res.text
    assert res.json()["enabled"] is False
    assert res.json()["due_now"] is False
