from __future__ import annotations

from datetime import timedelta

from app.config import platform_now


def _gate_station(client, headers, site_id: int) -> dict:
    stations = client.get(f"/api/stations?site_id={site_id}", headers=headers).json()
    return next(station for station in stations if station["metric"] == "gate")


def _gate_stations(client, headers, site_id: int) -> list[dict]:
    stations = client.get(f"/api/stations?site_id={site_id}", headers=headers).json()
    return [station for station in stations if station["metric"] == "gate"]


def _operations(client, headers, site_id: int, status: str | None = None) -> list[dict]:
    url = f"/api/ops/gate/operations?site_id={site_id}"
    if status:
        url += f"&status={status}"
    response = client.get(url, headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


def _execution_payload(**overrides) -> dict:
    now = platform_now()
    payload = {
        "after_opening_pct": 50,
        "monitor": "李文",
        "exec_started_at": (now - timedelta(minutes=25)).isoformat(),
        "exec_finished_at": (now - timedelta(minutes=5)).isoformat(),
        "level_up_before": 184.31,
        "level_down_before": 167.28,
        "level_up_after": 184.26,
        "level_down_after": 167.33,
        "flow_regime": "steady",
        "device_before": "normal",
        "device_after": "normal",
        "checklist": ["power", "standby", "path", "limit"],
        "signature": "王强",
        "note": "已执行",
    }
    payload.update(overrides)
    return payload


def test_seeded_operations_cover_pending_approved_executed(client, admin_headers, site_id):
    rows = _operations(client, admin_headers, site_id)
    statuses = {row["status"] for row in rows}
    assert {"pending", "approved", "executed"} <= statuses
    executed = next(row for row in rows if row["status"] == "executed")
    assert executed["after_opening_pct"] is not None
    assert executed["approver"] and executed["executor"]
    assert executed["op_no"].startswith("ZM-")
    assert executed["monitor"]
    assert executed["signature"]
    assert executed["checklist"]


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
    assert record["op_no"].startswith("ZM-")
    assert record["gate_no"] == gate["gate_no"]
    operation_id = record["id"]

    approved = client.post(f"/api/ops/gate/operations/{operation_id}/approve", json={"note": "同意"}, headers=manager_headers)
    assert approved.status_code == 200, approved.text
    assert approved.json()["status"] == "approved"
    assert approved.json()["approver"]
    assert client.post(f"/api/ops/gate/operations/{operation_id}/approve", json={}, headers=manager_headers).status_code == 409

    executed = client.post(
        f"/api/ops/gate/operations/{operation_id}/execute",
        json=_execution_payload(),
        headers=inspector_headers,
    )
    assert executed.status_code == 200, executed.text
    body = executed.json()
    assert body["status"] == "executed"
    assert body["after_opening_pct"] == 50
    assert body["monitor"] == "李文"
    assert body["flow_regime"] == "steady"
    assert body["checklist"] == ["power", "standby", "path", "limit"]
    assert body["signature"] == "王强"
    assert body["signed_at"]
    assert body["exec_started_at"] and body["exec_finished_at"]
    # 平台不按遥测改写登记值；遥测只写进对账字段
    assert body["after_opening_pct"] == 50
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


def test_execute_requires_signature_and_abnormal_measures(client, admin_headers, manager_headers, inspector_headers, site_id):
    gate = _gate_station(client, admin_headers, site_id)
    created = client.post(
        "/api/ops/gate/operations",
        json={
            "site_id": site_id,
            "station_id": gate["id"],
            "operation_type": "adjust",
            "target_opening_pct": 46,
            "reason": "签名与异常校验",
        },
        headers=inspector_headers,
    ).json()
    client.post(f"/api/ops/gate/operations/{created['id']}/approve", json={}, headers=manager_headers)
    missing_signature = dict(_execution_payload())
    missing_signature.pop("signature")
    assert client.post(
        f"/api/ops/gate/operations/{created['id']}/execute", json=missing_signature, headers=inspector_headers
    ).status_code == 422
    abnormal_without_measures = _execution_payload(device_after="abnormal", abnormal="闸门卡阻", measures="")
    response = client.post(
        f"/api/ops/gate/operations/{created['id']}/execute",
        json=abnormal_without_measures,
        headers=inspector_headers,
    )
    assert response.status_code == 422
    ok = client.post(
        f"/api/ops/gate/operations/{created['id']}/execute",
        json=_execution_payload(device_after="abnormal", abnormal="闸门卡阻", measures="停机检查并清除卡阻物"),
        headers=inspector_headers,
    )
    assert ok.status_code == 200, ok.text
    assert ok.json()["abnormal"] == "闸门卡阻"
    assert ok.json()["measures"]


def test_ticket_number_is_unique_per_day(client, admin_headers, inspector_headers, site_id):
    gate = _gate_station(client, admin_headers, site_id)
    numbers = []
    for target in (41, 42, 43):
        response = client.post(
            "/api/ops/gate/operations",
            json={
                "site_id": site_id,
                "station_id": gate["id"],
                "operation_type": "adjust",
                "target_opening_pct": target,
                "reason": "票号唯一性",
            },
            headers=inspector_headers,
        )
        assert response.status_code == 201, response.text
        numbers.append(response.json()["op_no"])
    assert len(set(numbers)) == len(numbers)
    assert all(number.startswith("ZM-") for number in numbers)


def test_multi_gate_requires_station_and_sequence_hint(client, admin_headers, site_id):
    gates = _gate_stations(client, admin_headers, site_id)
    assert len(gates) >= 3, gates
    missing = client.post(
        "/api/ops/gate/operations",
        json={
            "site_id": site_id,
            "operation_type": "open",
            "target_opening_pct": 30,
            "reason": "多孔未指定闸孔",
        },
        headers=admin_headers,
    )
    assert missing.status_code == 422
    assert "多孔闸门" in missing.json()["detail"]

    middle = next(station for station in gates if station["gate_no"] == "2")
    hint = client.get(
        f"/api/ops/gate/sequence-hint?site_id={site_id}&station_id={middle['id']}&operation_type=open",
        headers=admin_headers,
    )
    assert hint.status_code == 200, hint.text
    body = hint.json()
    assert body["applicable"] is True
    assert body["total"] >= 3
    assert body["position"] == 1
    assert "中间" in body["text"]


def test_gate_snapshot_reports_all_holes(client, admin_headers, site_id):
    data = client.get(f"/api/ops/gate?site_id={site_id}", headers=admin_headers).json()
    assert data["configured"] is True
    assert data["gate_count"] >= 3
    assert len(data["gates"]) == data["gate_count"]
    assert data["value"] is not None
    assert data["gates"][0]["station_name"]
    # 启闭状态没有传感器时按开度变化推算，并标明来源
    assert data["gates"][0]["state"]["source_kind"] in {"sensor", "derived"}


def test_gate_ledger_and_health(client, admin_headers, site_id):
    ledger = client.get(f"/api/ops/gate/ledger?site_id={site_id}", headers=admin_headers)
    assert ledger.status_code == 200, ledger.text
    body = ledger.json()
    assert body["month"]
    assert body["count"] == len(body["rows"])
    assert "average_duration_minutes" in body["summary"]
    for row in body["rows"]:
        assert row["op_no"].startswith("ZM-")

    health = client.get(f"/api/ops/gate/health?site_id={site_id}", headers=admin_headers)
    assert health.status_code == 200, health.text
    keys = {item["key"] for item in health.json()["items"]}
    assert {"data", "tickets", "reconcile", "assets", "preflood"} <= keys
    assert health.json()["overall"] in {"ok", "warn", "risk", "unknown"}


def test_gate_alarm_rules_seeded(client, admin_headers, site_id):
    rules = client.get(f"/api/alarm-rules?site_id={site_id}", headers=admin_headers).json()
    metrics = {rule["metric"] for rule in rules}
    assert "gate" in metrics
    assert "gate_load" in metrics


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
