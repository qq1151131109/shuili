from __future__ import annotations


def _gate_station(client, headers, site_id: int) -> dict:
    stations = client.get(f"/api/stations?site_id={site_id}", headers=headers).json()
    return next(station for station in stations if station["metric"] == "gate")


def _operations(client, headers, site_id: int, status: str | None = None) -> list[dict]:
    url = f"/api/ops/gate/operations?site_id={site_id}"
    if status:
        url += f"&status={status}"
    response = client.get(url, headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


def test_seeded_operations_cover_pending_approved_executed(client, admin_headers, site_id):
    rows = _operations(client, admin_headers, site_id)
    statuses = {row["status"] for row in rows}
    assert {"pending", "approved", "executed"} <= statuses
    executed = next(row for row in rows if row["status"] == "executed")
    assert executed["after_opening_pct"] is not None
    assert executed["approver"] and executed["executor"]


def test_operation_ticket_workflow(client, admin_headers, manager_headers, inspector_headers, viewer_headers, site_id):
    gate = _gate_station(client, admin_headers, site_id)
    payload = {
        "site_id": site_id,
        "station_id": gate["id"],
        "operation_type": "adjust",
        "target_opening_pct": 50,
        "reason": "测试：调整到 50%",
        "note": "自动化测试",
    }
    assert client.post("/api/ops/gate/operations", json=payload, headers=viewer_headers).status_code == 403
    created = client.post("/api/ops/gate/operations", json=payload, headers=inspector_headers)
    assert created.status_code == 201, created.text
    record = created.json()
    assert record["status"] == "pending"
    assert record["applicant"]
    assert record["before_opening_pct"] is not None
    operation_id = record["id"]

    approved = client.post(f"/api/ops/gate/operations/{operation_id}/approve", json={"note": "同意"}, headers=manager_headers)
    assert approved.status_code == 200, approved.text
    assert approved.json()["status"] == "approved"
    assert approved.json()["approver"]
    assert client.post(f"/api/ops/gate/operations/{operation_id}/approve", json={}, headers=manager_headers).status_code == 409

    executed = client.post(
        f"/api/ops/gate/operations/{operation_id}/execute",
        json={"after_opening_pct": 50, "note": "已执行"},
        headers=inspector_headers,
    )
    assert executed.status_code == 200, executed.text
    assert executed.json()["status"] == "executed"
    assert executed.json()["after_opening_pct"] == 50
    assert client.post(f"/api/ops/gate/operations/{operation_id}/cancel", json={}, headers=manager_headers).status_code == 409

    cancelled_record = client.post(
        "/api/ops/gate/operations",
        json=dict(payload, target_opening_pct=55),
        headers=manager_headers,
    ).json()
    cancelled = client.post(
        f"/api/ops/gate/operations/{cancelled_record['id']}/cancel",
        json={"note": "计划取消"},
        headers=manager_headers,
    )
    assert cancelled.status_code == 200, cancelled.text
    assert cancelled.json()["status"] == "cancelled"

    assert client.post(
        "/api/ops/gate/operations",
        json=dict(payload, target_opening_pct=120),
        headers=manager_headers,
    ).status_code == 422
    pending = _operations(client, admin_headers, site_id, status="pending")
    assert all(row["status"] == "pending" for row in pending)


def test_non_admin_cannot_approve_own_ticket(client, admin_headers, manager_headers, site_id):
    gate = _gate_station(client, admin_headers, site_id)
    created = client.post(
        "/api/ops/gate/operations",
        json={
            "site_id": site_id,
            "station_id": gate["id"],
            "operation_type": "adjust",
            "target_opening_pct": 48,
            "reason": "自批校验",
        },
        headers=manager_headers,
    )
    assert created.status_code == 201, created.text
    operation_id = created.json()["id"]
    own = client.post(
        f"/api/ops/gate/operations/{operation_id}/approve",
        json={"note": "自己批准"},
        headers=manager_headers,
    )
    assert own.status_code == 403
    assert "自己提交" in own.json()["detail"]
    admin = client.post(
        f"/api/ops/gate/operations/{operation_id}/approve",
        json={"note": "管理员批准"},
        headers=admin_headers,
    )
    assert admin.status_code == 200, admin.text
    assert admin.json()["status"] == "approved"
