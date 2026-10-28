from __future__ import annotations


def test_seeded_dispatch_plan_and_orders(client, admin_headers, site_id):
    plans = client.get(f"/api/dispatch/plans?site_id={site_id}", headers=admin_headers)
    assert plans.status_code == 200, plans.text
    active = [item for item in plans.json() if item["status"] == "active"]
    assert active, "演示库应有生效调度计划"
    assert active[0]["flood_limit_level"] is not None

    orders = client.get(f"/api/dispatch/orders?site_id={site_id}", headers=admin_headers)
    assert orders.status_code == 200, orders.text
    statuses = {item["status"] for item in orders.json()}
    assert {"closed", "issued", "draft"} <= statuses


def test_dispatch_order_workflow_and_cancel_guard(client, manager_headers, admin_headers, site_id):
    created = client.post(
        "/api/dispatch/orders",
        headers=manager_headers,
        json={
            "site_id": site_id,
            "title": "测试调度指令",
            "instruction": "将闸门开度调整至 42%，库水位控制在 184.90 m 以下。",
            "basis": "测试依据",
            "target_level": 184.9,
            "target_opening_pct": 42,
        },
    )
    assert created.status_code == 201, created.text
    order = created.json()
    assert order["status"] == "draft"
    assert order["order_no"].startswith("DD-")
    order_id = order["id"]

    issued = client.post(
        f"/api/dispatch/orders/{order_id}/issue", headers=admin_headers, json={"note": "立即执行"}
    )
    assert issued.status_code == 200, issued.text
    assert issued.json()["status"] == "issued"
    assert issued.json()["issued_by"]

    acknowledged = client.post(
        f"/api/dispatch/orders/{order_id}/acknowledge", headers=manager_headers, json={"note": "已收到"}
    )
    assert acknowledged.status_code == 200, acknowledged.text
    assert acknowledged.json()["status"] == "acknowledged"

    empty_close = client.post(
        f"/api/dispatch/orders/{order_id}/close", headers=admin_headers, json={"feedback": ""}
    )
    assert empty_close.status_code == 422

    closed = client.post(
        f"/api/dispatch/orders/{order_id}/close",
        headers=admin_headers,
        json={"feedback": "已执行，实际开度 42.5%，库水位 184.72 m。"},
    )
    assert closed.status_code == 200, closed.text
    assert closed.json()["status"] == "closed"

    cancel_closed = client.post(
        f"/api/dispatch/orders/{order_id}/cancel", headers=admin_headers, json={"note": "测试"}
    )
    assert cancel_closed.status_code == 409


def test_gate_operation_can_link_only_issued_order(client, manager_headers, admin_headers, site_id):
    stations = client.get(f"/api/stations?site_id={site_id}", headers=admin_headers).json()
    gate = next(item for item in stations if item["metric"] == "gate")

    draft = client.post(
        "/api/dispatch/orders",
        headers=manager_headers,
        json={
            "site_id": site_id,
            "title": "草稿指令",
            "instruction": "草稿阶段不应允许开票。",
            "target_opening_pct": 40,
        },
    )
    assert draft.status_code == 201, draft.text
    draft_id = draft.json()["id"]

    rejected = client.post(
        "/api/ops/gate/operations",
        headers=manager_headers,
        json={
            "site_id": site_id,
            "station_id": gate["id"],
            "dispatch_order_id": draft_id,
            "operation_type": "adjust",
            "target_opening_pct": 40,
            "reason": "关联草稿指令",
        },
    )
    assert rejected.status_code == 409

    issued = client.post(
        f"/api/dispatch/orders/{draft_id}/issue", headers=admin_headers, json={}
    )
    assert issued.status_code == 200, issued.text

    accepted = client.post(
        "/api/ops/gate/operations",
        headers=manager_headers,
        json={
            "site_id": site_id,
            "station_id": gate["id"],
            "dispatch_order_id": draft_id,
            "operation_type": "adjust",
            "target_opening_pct": 40,
            "reason": "按调度指令开票",
        },
    )
    assert accepted.status_code == 201, accepted.text
    assert accepted.json()["dispatch_order_id"] == draft_id


def test_dispatch_plan_activation_archives_previous(client, admin_headers, site_id):
    first = client.post(
        "/api/dispatch/plans",
        headers=admin_headers,
        json={
            "site_id": site_id,
            "plan_year": 2031,
            "plan_type": "flood",
            "title": "2031 汛期调度计划 A",
            "status": "active",
            "approved_by": "测试水利局",
            "approved_on": "2031-01-01",
        },
    )
    assert first.status_code == 201, first.text
    second = client.post(
        "/api/dispatch/plans",
        headers=admin_headers,
        json={
            "site_id": site_id,
            "plan_year": 2031,
            "plan_type": "flood",
            "title": "2031 汛期调度计划 B",
            "status": "active",
            "approved_by": "测试水利局",
            "approved_on": "2031-01-02",
        },
    )
    assert second.status_code == 201, second.text

    plans = client.get(f"/api/dispatch/plans?site_id={site_id}&plan_year=2031", headers=admin_headers)
    assert plans.status_code == 200, plans.text
    rows = plans.json()
    assert [item["status"] for item in rows if item["title"].endswith(("A", "B"))].count("active") == 1


def test_viewer_cannot_write_dispatch(client, viewer_headers, site_id):
    plan = client.post(
        "/api/dispatch/plans",
        headers=viewer_headers,
        json={"site_id": site_id, "title": "越权计划"},
    )
    assert plan.status_code == 403
    order = client.post(
        "/api/dispatch/orders",
        headers=viewer_headers,
        json={"site_id": site_id, "title": "越权指令", "instruction": "x", "target_level": 184.0},
    )
    assert order.status_code == 403
