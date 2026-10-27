from __future__ import annotations

from fastapi.testclient import TestClient


def test_asset_lifecycle_approval_flow(client: TestClient, admin_headers: dict, site_id: int) -> None:
    created = client.post(
        "/api/ops/assets",
        headers=admin_headers,
        json={"site_id": site_id, "code": "LC-TEST-01", "name": "测试启闭机", "category": "gate"},
    )
    assert created.status_code == 201, created.text
    asset_id = created.json()["id"]

    request = client.post(
        "/api/ops/asset-events",
        headers=admin_headers,
        json={"site_id": site_id, "asset_id": asset_id, "event_type": "repair", "note": "异响"},
    )
    assert request.status_code == 201, request.text
    event = request.json()
    assert event["status"] == "pending"
    assert event["to_status"] == "maintenance"

    duplicate = client.post(
        "/api/ops/asset-events",
        headers=admin_headers,
        json={"site_id": site_id, "asset_id": asset_id, "event_type": "scrap"},
    )
    assert duplicate.status_code == 409

    approved = client.post(
        f"/api/ops/asset-events/{event['id']}/approve",
        headers=admin_headers,
        json={"note": "同意送修"},
    )
    assert approved.status_code == 200, approved.text
    assert approved.json()["status"] == "approved"

    assets = client.get(f"/api/ops/assets?site_id={site_id}", headers=admin_headers).json()
    current = next(item for item in assets if item["id"] == asset_id)
    assert current["status"] == "maintenance"

    rejected_request = client.post(
        "/api/ops/asset-events",
        headers=admin_headers,
        json={"site_id": site_id, "asset_id": asset_id, "event_type": "scrap", "note": "申请报废"},
    ).json()
    rejected = client.post(
        f"/api/ops/asset-events/{rejected_request['id']}/reject",
        headers=admin_headers,
        json={"note": "资料不全"},
    )
    assert rejected.status_code == 200, rejected.text
    assert rejected.json()["status"] == "rejected"

    assets = client.get(f"/api/ops/assets?site_id={site_id}", headers=admin_headers).json()
    current = next(item for item in assets if item["id"] == asset_id)
    assert current["status"] == "maintenance"

    events = client.get(
        f"/api/ops/asset-events?site_id={site_id}&asset_id={asset_id}", headers=admin_headers
    ).json()
    assert len(events) >= 2
    assert all(item["asset_code"] == "LC-TEST-01" for item in events)


def test_asset_documents_and_fee(client: TestClient, admin_headers: dict, site_id: int) -> None:
    created = client.post(
        "/api/ops/assets",
        headers=admin_headers,
        json={"site_id": site_id, "code": "DOC-TEST-01", "name": "测试通信设备", "category": "communication"},
    )
    assert created.status_code == 201, created.text
    asset_id = created.json()["id"]
    updated = client.patch(
        f"/api/ops/assets/{asset_id}",
        headers=admin_headers,
        json={
            "monthly_fee": 12.5,
            "sim_number": "89860000000000000001",
            "fee_expires_on": "2027-10-01",
            "doc_name": "设备合格证",
            "doc_url": "/uploads/assets/doc.pdf",
            "manual_url": "/uploads/assets/manual.pdf",
        },
    )
    assert updated.status_code == 200, updated.text
    payload = updated.json()
    assert payload["monthly_fee"] == 12.5
    assert payload["sim_number"].startswith("8986")
    assert payload["fee_expires_on"] == "2027-10-01"
    assert payload["doc_name"] == "设备合格证"


def test_station_ledger_update(client: TestClient, admin_headers: dict, site_id: int) -> None:
    stations = client.get(f"/api/stations?site_id={site_id}", headers=admin_headers).json()
    station = stations[0]
    updated = client.patch(
        f"/api/stations/{station['id']}",
        headers=admin_headers,
        json={
            "address": "青山镇坝下村",
            "established_on": "1998-06-01",
            "datum": "1985 国家高程基准",
            "management_unit": "青山水库管理所",
            "observer": "赵敏",
            "ledger_note": "雷达水位计，气泡式备用",
        },
    )
    assert updated.status_code == 200, updated.text
    payload = updated.json()
    assert payload["address"] == "青山镇坝下村"
    assert payload["datum"] == "1985 国家高程基准"
    assert payload["observer"] == "赵敏"
    assert payload["ledger_updated_at"]

    detail = client.get(f"/api/stations?site_id={site_id}", headers=admin_headers).json()
    current = next(item for item in detail if item["id"] == station["id"])
    assert current["ledger_note"].startswith("雷达水位计")


def test_alarm_and_audit_cursor_pagination(client: TestClient, admin_headers: dict, site_id: int) -> None:
    first = client.get(f"/api/alarms?site_id={site_id}&limit=2", headers=admin_headers).json()
    assert len(first) == 2
    older = client.get(
        f"/api/alarms?site_id={site_id}&limit=2&before_id={first[-1]['id']}", headers=admin_headers
    ).json()
    assert older
    assert all(item["id"] < first[-1]["id"] for item in older)

    # 保证审计日志至少有 2 条，避免受测试执行顺序影响
    client.post(f"/api/quality/scan?site_id={site_id}&hours=1", headers=admin_headers)
    client.post(f"/api/quality/scan?site_id={site_id}&hours=1", headers=admin_headers)
    audit_first = client.get("/api/audit-logs?limit=2", headers=admin_headers).json()
    assert len(audit_first) == 2
    audit_older = client.get(
        f"/api/audit-logs?limit=2&before_id={audit_first[-1]['id']}", headers=admin_headers
    ).json()
    assert audit_older
    assert all(item["id"] < audit_first[-1]["id"] for item in audit_older)
