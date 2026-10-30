"""离职/岗位变动的在办工作移交。

锁住三条业务约束：
1. 停用账号前能看清名下还有多少在办工作，避免任务悬空；
2. 移交按「用户名 + 姓名」两种写法一起改，漏改就会留下无人认领的任务；
3. 已闭环的隐患、已完成的工单不动，只移交在办事项。
"""

from __future__ import annotations

import pytest
from sqlalchemy import delete, select

from app.db import SessionLocal
from app.models import Hazard, InspectionRoute, InspectionTask, MaintenanceOrder, SupervisionIssue, User

LEAVER_PASSWORD = "Handover-test-2026"


@pytest.fixture()
def handover(client, site_id):
    username = "leaver"
    with SessionLocal() as db:
        db.execute(delete(User).where(User.username == username))
        db.commit()
    created = client.post(
        "/api/auth/users",
        headers=_admin(client),
        json={
            "username": username,
            "password": LEAVER_PASSWORD,
            "full_name": "离职员",
            "role": "inspector",
            "site_ids": [site_id],
        },
    )
    assert created.status_code == 201, created.text
    user_id = created.json()["id"]

    with SessionLocal() as db:
        route = InspectionRoute(site_id=site_id, name="交接测试路线")
        db.add(route)
        db.commit()
        db.refresh(route)
        rows = [
            InspectionTask(site_id=site_id, route_id=route.id, type="daily", assignee=username, status="pending"),
            InspectionTask(site_id=site_id, route_id=route.id, type="flood", assignee="离职员", status="in_progress"),
            InspectionTask(site_id=site_id, route_id=route.id, type="weekly", assignee=username, status="done"),
            Hazard(site_id=site_id, title="坝脚渗水", responsible="离职员", status="open"),
            Hazard(site_id=site_id, title="已处理裂缝", responsible="离职员", status="closed"),
            MaintenanceOrder(site_id=site_id, title="割草", assignee=username, status="pending"),
            MaintenanceOrder(site_id=site_id, title="已完工单", assignee=username, status="done"),
            SupervisionIssue(site_id=site_id, title="记录不规范", responsible="离职员", status="rectifying"),
        ]
        db.add_all(rows)
        db.commit()
        # 只清理本用例创建的行，不动演示库既有数据
        owned = [(type(row), row.id) for row in rows]
        route_id = route.id
        task_ids = [row.id for row in rows if isinstance(row, InspectionTask)]
        open_hazard_id = next(row.id for row in rows if isinstance(row, Hazard) and row.status == "open")
        closed_hazard_id = next(row.id for row in rows if isinstance(row, Hazard) and row.status == "closed")
    try:
        yield {
            "user_id": user_id,
            "username": username,
            "site_id": site_id,
            "task_ids": task_ids,
            "open_hazard_id": open_hazard_id,
            "closed_hazard_id": closed_hazard_id,
        }
    finally:
        with SessionLocal() as db:
            for model, row_id in owned:
                db.execute(delete(model).where(model.id == row_id))
            db.execute(delete(InspectionRoute).where(InspectionRoute.id == route_id))
            db.execute(delete(User).where(User.username == username))
            db.commit()


def _admin(client) -> dict:
    res = client.post("/api/auth/login", json={"username": "admin", "password": "admin123"})
    assert res.status_code == 200, res.text
    return {"Authorization": f"Bearer {res.json()['access_token']}"}


def test_pending_work_lists_only_active_items(client, handover):
    headers = _admin(client)
    res = client.get(f"/api/auth/users/{handover['user_id']}/pending-work", headers=headers)
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["inspection_tasks"] == 2, "已完成的巡检任务不算在办"
    assert body["hazards"] == 1, "已销号隐患不算在办"
    assert body["maintenance_orders"] == 1, "已完成工单不算在办"
    assert body["supervision_issues"] == 1
    assert body["total"] == 5
    assert {item["kind"] for item in body["items"]} == {"巡检任务", "隐患", "养护工单", "督查问题"}


def test_reassign_moves_active_work_by_username_and_full_name(client, handover):
    headers = _admin(client)
    res = client.post(
        f"/api/auth/users/{handover['user_id']}/reassign-work",
        headers=headers,
        json={"to_username": "manager", "note": "离职交接"},
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["inspection_tasks"] == 2
    assert body["hazards"] == 1
    assert body["maintenance_orders"] == 1
    assert body["supervision_issues"] == 1
    assert body["total"] == 5
    assert body["to_name"] == "水库管理员"

    with SessionLocal() as db:
        for task_id in handover["task_ids"]:
            task = db.get(InspectionTask, task_id)
            expected = "水库管理员" if task.status in {"pending", "in_progress"} else handover["username"]
            assert task.assignee == expected, f"{task.status} 任务责任人不对"
        assert db.get(Hazard, handover["open_hazard_id"]).responsible == "水库管理员"
        assert db.get(Hazard, handover["closed_hazard_id"]).responsible == "离职员", "已销号隐患不该被移交"

    after = client.get(f"/api/auth/users/{handover['user_id']}/pending-work", headers=headers).json()
    assert after["total"] == 0


def test_reassign_to_self_rejected(client, handover):
    headers = _admin(client)
    res = client.post(
        f"/api/auth/users/{handover['user_id']}/reassign-work",
        headers=headers,
        json={"to_username": handover["username"]},
    )
    assert res.status_code == 422
    assert "本人" in res.json()["detail"]


def test_reassign_to_unknown_user_404(client, handover):
    res = client.post(
        f"/api/auth/users/{handover['user_id']}/reassign-work",
        headers=_admin(client),
        json={"to_username": "nobody-here"},
    )
    assert res.status_code == 404


def test_manager_cannot_view_or_reassign(client, manager_headers, handover):
    assert client.get(
        f"/api/auth/users/{handover['user_id']}/pending-work", headers=manager_headers
    ).status_code == 403
    assert client.post(
        f"/api/auth/users/{handover['user_id']}/reassign-work",
        headers=manager_headers,
        json={"to_username": "manager"},
    ).status_code == 403


def test_deactivate_is_blocked_while_work_pending(client, handover):
    """停用会把在办工作变成无人认领的悬空单，接口必须拦住，不能只靠前端弹窗。"""
    headers = _admin(client)
    res = client.patch(f"/api/auth/users/{handover['user_id']}", headers=headers, json={"active": False})
    assert res.status_code == 409, res.text
    assert "在办工作" in res.json()["detail"]
    users = client.get("/api/auth/users", headers=headers).json()
    assert next(item for item in users if item["id"] == handover["user_id"])["active"] is True

    # 移交之后再停用就正常了
    client.post(
        f"/api/auth/users/{handover['user_id']}/reassign-work",
        headers=headers,
        json={"to_username": "manager"},
    )
    after = client.patch(f"/api/auth/users/{handover['user_id']}", headers=headers, json={"active": False})
    assert after.status_code == 200, after.text
    assert after.json()["active"] is False


def test_deactivate_force_overrides_pending_guard(client, handover):
    """确认无人接手时，显式 force 才允许带着在办工作停用。"""
    headers = _admin(client)
    res = client.patch(
        f"/api/auth/users/{handover['user_id']}", headers=headers, json={"active": False, "force": True}
    )
    assert res.status_code == 200, res.text
    assert res.json()["active"] is False


def test_duplicate_full_name_falls_back_to_username(client, site_id):
    """重名时只按登录名归属：宁可少算，也不要把别人的工作一起移交出去。"""
    headers = _admin(client)
    created: list[int] = []
    order_id = None
    try:
        for username in ("dupa", "dupb"):
            res = client.post(
                "/api/auth/users",
                headers=headers,
                json={
                    "username": username,
                    "password": LEAVER_PASSWORD,
                    "full_name": "张三",
                    "role": "inspector",
                    "site_ids": [site_id],
                },
            )
            assert res.status_code == 201, res.text
            created.append(res.json()["id"])
        with SessionLocal() as db:
            order = MaintenanceOrder(site_id=site_id, title="同名派单", assignee="张三", status="pending")
            db.add(order)
            db.commit()
            order_id = order.id

        for user_id in created:
            work = client.get(f"/api/auth/users/{user_id}/pending-work", headers=headers).json()
            assert work["total"] == 0, "重名时按姓名统计会把别人的活算进来"

        # 移交也不会按姓名批量改走别人的单
        res = client.post(
            f"/api/auth/users/{created[0]}/reassign-work",
            headers=headers,
            json={"to_username": "manager"},
        )
        assert res.status_code == 200, res.text
        assert res.json()["total"] == 0
        with SessionLocal() as db:
            assert db.get(MaintenanceOrder, order_id).assignee == "张三"
    finally:
        with SessionLocal() as db:
            if order_id is not None:
                db.execute(delete(MaintenanceOrder).where(MaintenanceOrder.id == order_id))
            db.execute(delete(User).where(User.username.in_(["dupa", "dupb"])))
            db.commit()
