from __future__ import annotations

from app.config import platform_now
from datetime import date


def test_seeded_duty_today_and_callout_rate(client, admin_headers, site_id):
    summary = client.get(f"/api/duty/summary?site_id={site_id}", headers=admin_headers)
    assert summary.status_code == 200, summary.text
    body = summary.json()
    assert body["on_duty"], "演示库应有在岗值班记录"
    assert body["callout_notified"] >= 3
    assert 0 < body["callout_rate"] < 1
    assert "应答" in body["note"]


def test_shift_handover_requires_note_and_cannot_repeat(client, manager_headers, site_id):
    today = platform_now().date().isoformat()
    # 同一水库只能有一个在岗班次：先把演示库里的在岗班次交接掉，再安排测试班次。
    active = client.get(f"/api/duty/shifts?site_id={site_id}", headers=manager_headers).json()
    for shift in active:
        if shift["status"] == "on_duty":
            client.post(
                f"/api/duty/shifts/{shift['id']}/handover",
                headers=manager_headers,
                json={"handover_note": "测试前置：交接演示班次。"},
            )
    created = client.post(
        "/api/duty/shifts",
        headers=manager_headers,
        json={
            "site_id": site_id,
            "shift_date": today,
            "shift_type": "night",
            "leader": "测试带班",
            "leader_phone": "13800000009",
            "members": "测试员",
            "status": "on_duty",
        },
    )
    assert created.status_code == 201, created.text
    shift_id = created.json()["id"]

    empty = client.post(
        f"/api/duty/shifts/{shift_id}/handover", headers=manager_headers, json={"handover_note": "  "}
    )
    assert empty.status_code == 422

    first = client.post(
        f"/api/duty/shifts/{shift_id}/handover",
        headers=manager_headers,
        json={"handover_note": "夜间巡查正常。", "incoming_note": "明早复核水位。"},
    )
    assert first.status_code == 200, first.text
    assert first.json()["status"] == "handed_over"
    assert first.json()["ended_at"]

    again = client.post(
        f"/api/duty/shifts/{shift_id}/handover",
        headers=manager_headers,
        json={"handover_note": "重复交接"},
    )
    assert again.status_code == 409


def test_callout_register_and_answer(client, inspector_headers, admin_headers, manager_headers, site_id):
    alarms = client.get(f"/api/alarms?site_id={site_id}&limit=1", headers=admin_headers).json()
    alarm_id = alarms[0]["id"] if alarms else None

    created = client.post(
        "/api/duty/callouts",
        headers=inspector_headers,
        json={
            "site_id": site_id,
            "alarm_id": alarm_id,
            "person_name": "测试被叫应人",
            "person_role": "巡查员",
            "phone": "13800000010",
            "channel": "voice",
            "note": "测试叫应",
        },
    )
    assert created.status_code == 201, created.text
    record = created.json()
    assert record["answered"] is False
    assert record["channel"] == "voice"

    answered = client.post(
        f"/api/duty/callouts/{record['id']}/answer", headers=manager_headers, json={"note": "已接听"}
    )
    assert answered.status_code == 200, answered.text
    assert answered.json()["answered"] is True
    assert answered.json()["answered_at"]

    repeated = client.post(
        f"/api/duty/callouts/{record['id']}/answer", headers=manager_headers, json={}
    )
    assert repeated.status_code == 409


def test_viewer_cannot_write_duty(client, viewer_headers, site_id):
    callout = client.post(
        "/api/duty/callouts",
        headers=viewer_headers,
        json={"site_id": site_id, "person_name": "越权", "channel": "phone"},
    )
    assert callout.status_code == 403
    shift = client.post(
        "/api/duty/shifts",
        headers=viewer_headers,
        json={"site_id": site_id, "shift_date": platform_now().date().isoformat(), "leader": "越权"},
    )
    assert shift.status_code == 403
