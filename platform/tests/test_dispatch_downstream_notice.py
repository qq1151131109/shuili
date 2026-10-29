"""开闸前下游通知留痕。

锁住三条业务约束：
1. 指令可标记「需通知下游」，标记后没有通知记录不得建开闸/调整操作票；
2. 通知是人工补登，平台不自动发送，允许事后补登，时间不能填未来；
3. 通知对象来自下游台账时必须属于本水库，通知记录可被督查按指令追溯。
"""

from __future__ import annotations

from datetime import timedelta

import pytest
from sqlalchemy import delete, select

from app.config import platform_now
from app.db import SessionLocal
from app.models import (
    DamBreakTarget,
    DispatchNotice,
    DispatchOrder,
    GateOperation,
    Site,
    Station,
    User,
)


@pytest.fixture()
def notice_site():
    with SessionLocal() as db:
        site = Site(code="NOTICE-TEST", name="下游通知测试水库", region="测试")
        db.add(site)
        db.commit()
        db.refresh(site)
        gate = Station(
            site_id=site.id,
            code="NOTICE-GATE",
            name="测试溢洪道闸",
            type="gate",
            metric="gate",
            unit="%",
            gate_no="1",
        )
        target = DamBreakTarget(
            site_id=site.id,
            name="沿河村民组",
            kind="village",
            population=320,
            distance_km=1.6,
        )
        db.add_all([gate, target])
        db.commit()
        site_id, gate_id, target_id = site.id, gate.id, target.id
        users = db.scalars(
            select(User).where(User.role.in_(["manager", "inspector", "viewer"]))
        ).all()
        saved = {user.username: list(user.site_ids or []) for user in users}
        for user in users:
            user.site_ids = sorted({*(user.site_ids or []), site.id})
        db.commit()
    try:
        yield {"site_id": site_id, "gate_id": gate_id, "target_id": target_id}
    finally:
        with SessionLocal() as db:
            for model in (DispatchNotice, GateOperation, DispatchOrder, DamBreakTarget, Station):
                db.execute(delete(model).where(model.site_id == site_id))
            db.execute(delete(Site).where(Site.id == site_id))
            for user in db.scalars(
                select(User).where(User.role.in_(["manager", "inspector", "viewer"]))
            ).all():
                if user.username in saved:
                    user.site_ids = saved[user.username]
            db.commit()


def _issued_order(client, headers, site_id: int, *, required: bool) -> dict:
    created = client.post(
        "/api/dispatch/orders",
        headers=headers,
        json={
            "site_id": site_id,
            "title": "测试开闸指令",
            "instruction": "开启溢洪道 1 号闸门至 30%",
            "basis": "测试",
            "target_opening_pct": 30,
            "downstream_notice_required": required,
        },
    )
    assert created.status_code == 201, created.text
    order = created.json()
    assert order["downstream_notice_required"] is required
    issued = client.post(
        f"/api/dispatch/orders/{order['id']}/issue", headers=headers, json={"note": "下达"}
    )
    assert issued.status_code == 200, issued.text
    return issued.json()


def _gate_payload(notice_site: dict, order_id: int) -> dict:
    return {
        "site_id": notice_site["site_id"],
        "station_id": notice_site["gate_id"],
        "dispatch_order_id": order_id,
        "operation_type": "open",
        "target_opening_pct": 30,
        "monitor": "监护人",
        "reason": "测试开闸",
    }


def test_gate_operation_blocked_until_notice_recorded(client, admin_headers, notice_site):
    order = _issued_order(client, admin_headers, notice_site["site_id"], required=True)

    blocked = client.post(
        "/api/ops/gate/operations", headers=admin_headers, json=_gate_payload(notice_site, order["id"])
    )
    assert blocked.status_code == 409
    assert "下游通知" in blocked.json()["detail"]

    notice = client.post(
        f"/api/dispatch/orders/{order['id']}/notices",
        headers=admin_headers,
        json={
            "target_id": notice_site["target_id"],
            "channel": "phone",
            "contact": "13900000000",
            "acknowledged": True,
            "note": "已电话通知村主任，确认收到",
        },
    )
    assert notice.status_code == 201, notice.text
    assert notice.json()["target_name"] == "沿河村民组"
    assert notice.json()["notified_by"]

    allowed = client.post(
        "/api/ops/gate/operations", headers=admin_headers, json=_gate_payload(notice_site, order["id"])
    )
    assert allowed.status_code == 201, allowed.text


def test_order_without_flag_is_not_blocked(client, admin_headers, notice_site):
    order = _issued_order(client, admin_headers, notice_site["site_id"], required=False)
    created = client.post(
        "/api/ops/gate/operations", headers=admin_headers, json=_gate_payload(notice_site, order["id"])
    )
    assert created.status_code == 201, created.text


def test_closing_gate_does_not_require_downstream_notice(client, admin_headers, notice_site):
    order = _issued_order(client, admin_headers, notice_site["site_id"], required=True)
    payload = {**_gate_payload(notice_site, order["id"]), "operation_type": "close"}
    created = client.post("/api/ops/gate/operations", headers=admin_headers, json=payload)
    assert created.status_code == 201, created.text


def test_notice_target_must_belong_to_site(client, admin_headers, notice_site, site_id):
    order = _issued_order(client, admin_headers, notice_site["site_id"], required=True)
    res = client.post(
        f"/api/dispatch/orders/{order['id']}/notices",
        headers=admin_headers,
        json={"target_id": 999999, "channel": "phone"},
    )
    assert res.status_code == 422
    assert "不属于该水库" in res.json()["detail"] or "不存在" in res.json()["detail"]


def test_notice_requires_object_name_or_target(client, admin_headers, notice_site):
    order = _issued_order(client, admin_headers, notice_site["site_id"], required=True)
    res = client.post(
        f"/api/dispatch/orders/{order['id']}/notices",
        headers=admin_headers,
        json={"channel": "broadcast"},
    )
    assert res.status_code == 422
    assert "通知对象" in res.json()["detail"]


def test_notice_time_cannot_be_in_future(client, admin_headers, notice_site):
    order = _issued_order(client, admin_headers, notice_site["site_id"], required=True)
    res = client.post(
        f"/api/dispatch/orders/{order['id']}/notices",
        headers=admin_headers,
        json={
            "target_name": "临时对象",
            "channel": "phone",
            "notified_at": (platform_now() + timedelta(hours=3)).isoformat(),
        },
    )
    assert res.status_code == 422
    assert "不能晚于当前时间" in res.json()["detail"]


def test_inspector_can_record_notice_viewer_can_only_read(client, inspector_headers, viewer_headers, notice_site):
    order = _issued_order(client, admin_headers_fixture(client), notice_site["site_id"], required=True)
    ok = client.post(
        f"/api/dispatch/orders/{order['id']}/notices",
        headers=inspector_headers,
        json={"target_name": "值班室", "channel": "sms", "note": "短信已发"},
    )
    assert ok.status_code == 201, ok.text

    denied = client.post(
        f"/api/dispatch/orders/{order['id']}/notices",
        headers=viewer_headers,
        json={"target_name": "值班室", "channel": "sms"},
    )
    assert denied.status_code == 403

    listed = client.get(
        f"/api/dispatch/orders/{order['id']}/notices", headers=viewer_headers
    )
    assert listed.status_code == 200
    assert len(listed.json()) == 1


def admin_headers_fixture(client):
    """本用例需要的 admin 令牌：直接登录，避免依赖 fixture 组合顺序。"""
    res = client.post("/api/auth/login", json={"username": "admin", "password": "admin123"})
    assert res.status_code == 200, res.text
    return {"Authorization": f"Bearer {res.json()['access_token']}"}
