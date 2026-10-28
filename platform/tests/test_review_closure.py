"""2026-10 逐功能复核后的回归用例：计算口径、状态机与新增留痕。"""

from __future__ import annotations

import io
from datetime import datetime, timedelta

from openpyxl import load_workbook

from app.config import platform_now
from app.models import CapacityCurve, Station
from app.services import capacity, station_status


def _png() -> bytes:
    from PIL import Image

    buffer = io.BytesIO()
    Image.new("RGB", (32, 24), (20, 110, 140)).save(buffer, "PNG")
    return buffer.getvalue()


# ---------- 库容曲线：范围外按斜率外推 ----------
def test_capacity_extrapolates_above_curve_instead_of_clamping():
    curve = CapacityCurve(points=[
        {"level": 180.0, "storage_wan_m3": 100.0},
        {"level": 185.0, "storage_wan_m3": 600.0},
    ])
    # 顶部斜率 100 万 m³ / m
    assert capacity.storage_at(curve, 186.0) == 700.0
    assert round(capacity.level_for_storage(curve, 700.0), 6) == 186.0
    # 水位高于曲线最高点时不再被拉回 185
    assert capacity.level_for_storage(curve, capacity.storage_at(curve, 187.5)) > 187.4
    assert "高于库容曲线最高点" in (capacity.extrapolation_warning(curve, 187.5) or "")


def test_capacity_below_curve_never_negative():
    curve = CapacityCurve(points=[
        {"level": 180.0, "storage_wan_m3": 10.0},
        {"level": 185.0, "storage_wan_m3": 600.0},
    ])
    assert capacity.storage_at(curve, 170.0) >= 0.0
    assert capacity.level_for_storage(curve, 0.0) < 180.0


# ---------- 在线率：全平台同一口径 ----------
def test_station_status_requires_fresh_last_seen():
    now = platform_now()
    fresh = Station(
        site_id=1, code="T-FRESH", name="新鲜", metric="water_level",
        status="online", last_seen_at=now, expected_interval_minutes=10,
    )
    stale = Station(
        site_id=1, code="T-STALE", name="过期", metric="water_level",
        status="online", last_seen_at=now - timedelta(hours=3), expected_interval_minutes=10,
    )
    offline = Station(
        site_id=1, code="T-OFF", name="离线", metric="water_level",
        status="offline", last_seen_at=now, expected_interval_minutes=10,
    )
    assert station_status.station_is_online(fresh, now)
    assert not station_status.station_is_online(stale, now)
    assert not station_status.station_is_online(offline, now)
    online, total, rate = station_status.online_counts([fresh, stale, offline], now)
    assert (online, total, rate) == (1, 3, 0.333)


def test_online_rate_same_across_dashboard_endpoints(client, admin_headers, site_id):
    overview = client.get(f"/api/dashboard/overview?site_id={site_id}", headers=admin_headers).json()
    matrix = client.get(f"/api/matrix/overview?site_id={site_id}", headers=admin_headers).json()
    multi = client.get("/api/dashboard/multi-site", headers=admin_headers).json()
    row = next(item for item in multi["sites"] if item["site_id"] == site_id)
    assert overview["online_station_count"] == matrix["summary"]["station_online"] == row["station_online"]
    assert row["online_rate"] == matrix["summary"]["online_rate"]


# ---------- 值班：单站在岗唯一 ----------
def test_second_on_duty_shift_is_rejected(client, manager_headers, site_id):
    shifts = client.get(f"/api/duty/shifts?site_id={site_id}", headers=manager_headers).json()
    for shift in shifts:
        if shift["status"] == "on_duty":
            client.post(
                f"/api/duty/shifts/{shift['id']}/handover",
                headers=manager_headers,
                json={"handover_note": "回归用例前置交接。"},
            )
    first = client.post(
        "/api/duty/shifts",
        headers=manager_headers,
        json={
            "site_id": site_id, "shift_date": platform_now().date().isoformat(),
            "shift_type": "day", "leader": "回归甲", "status": "on_duty",
        },
    )
    assert first.status_code == 201, first.text
    second = client.post(
        "/api/duty/shifts",
        headers=manager_headers,
        json={
            "site_id": site_id, "shift_date": platform_now().date().isoformat(),
            "shift_type": "night", "leader": "回归乙", "status": "on_duty",
        },
    )
    assert second.status_code == 409, second.text
    client.post(
        f"/api/duty/shifts/{first.json()['id']}/handover",
        headers=manager_headers,
        json={"handover_note": "回归用例清理。"},
    )


def test_callout_answer_records_method(client, inspector_headers, admin_headers, site_id):
    created = client.post(
        "/api/duty/callouts",
        headers=inspector_headers,
        json={"site_id": site_id, "person_name": "回归被叫应人", "channel": "phone"},
    )
    assert created.status_code == 201, created.text
    callout_id = created.json()["id"]
    answered = client.post(
        f"/api/duty/callouts/{callout_id}/answer",
        headers=inspector_headers,
        json={"answer_method": "callback", "note": "已回拨确认到岗"},
    )
    assert answered.status_code == 200, answered.text
    assert answered.json()["answer_method"] == "callback"
    assert "已回拨确认到岗" in answered.json()["note"]
    assert client.post(
        f"/api/duty/callouts/{callout_id}/answer",
        headers=inspector_headers,
        json={"answer_method": "callback"},
    ).status_code == 409


# ---------- 兴利：洪水弃水单列 ----------
def test_flood_release_not_counted_in_supply_completion(client, manager_headers, site_id):
    before = client.get(f"/api/supply/summary?site_id={site_id}", headers=manager_headers).json()
    created = client.post(
        "/api/supply/releases",
        headers=manager_headers,
        json={
            "site_id": site_id, "released_at": platform_now().replace(microsecond=0).isoformat(),
            "purpose": "flood", "target": "下游河道", "volume_wan_m3": 50.0,
            "measured": False, "measure_method": "estimate", "note": "回归用例：弃水",
        },
    )
    assert created.status_code == 201, created.text
    after = client.get(f"/api/supply/summary?site_id={site_id}", headers=manager_headers).json()
    assert after["flood_released_wan_m3"] == round(before.get("flood_released_wan_m3", 0) + 50.0, 2)
    assert after["released_total_wan_m3"] == before["released_total_wan_m3"]
    assert after["completion_rate"] == before["completion_rate"]
    client.delete(f"/api/supply/releases/{created.json()['id']}", headers=manager_headers)


# ---------- 调度计划：生效必须有批准人，可上传批复 ----------
def test_dispatch_plan_active_requires_approval_and_supports_attachment(client, manager_headers, site_id):
    invalid = client.post(
        "/api/dispatch/plans",
        headers=manager_headers,
        json={"site_id": site_id, "plan_year": 2099, "plan_type": "flood", "title": "回归计划", "status": "active"},
    )
    assert invalid.status_code == 422, invalid.text
    created = client.post(
        "/api/dispatch/plans",
        headers=manager_headers,
        json={
            "site_id": site_id, "plan_year": 2099, "plan_type": "flood", "title": "回归计划",
            "status": "active", "approved_by": "回归水利局", "approved_on": "2099-01-01",
        },
    )
    assert created.status_code == 201, created.text
    plan_id = created.json()["id"]
    uploaded = client.post(
        f"/api/dispatch/plans/{plan_id}/attachment",
        headers=manager_headers,
        files={"file": ("批复.pdf", b"%PDF-1.4 test", "application/pdf")},
    )
    assert uploaded.status_code == 200, uploaded.text
    assert uploaded.json()["file_url"].startswith("/uploads/dispatch/")
    assert uploaded.json()["file_name"] == "批复.pdf"


# ---------- 隐患：整改、凭证、转工单 ----------
def test_hazard_requires_rectification_before_close_and_can_become_order(client, manager_headers, site_id):
    created = client.post(
        "/api/inspection/hazards",
        headers=manager_headers,
        json={"site_id": site_id, "title": "回归隐患", "severity": "high", "description": "坝坡局部塌陷"},
    )
    assert created.status_code == 201, created.text
    hazard_id = created.json()["id"]
    assert client.post(
        f"/api/inspection/hazards/{hazard_id}/close", headers=manager_headers, json={"note": "已处理"}
    ).status_code == 422

    patched = client.patch(
        f"/api/inspection/hazards/{hazard_id}",
        headers=manager_headers,
        json={"responsible": "回归班组", "rectification": "回填夯实并复测"},
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()["responsible"] == "回归班组"

    order = client.post(f"/api/inspection/hazards/{hazard_id}/maintenance-order", headers=manager_headers)
    assert order.status_code == 200, order.text
    assert order.json()["maintenance_order_id"]
    assert order.json()["status"] == "rectifying"
    assert client.post(f"/api/inspection/hazards/{hazard_id}/maintenance-order", headers=manager_headers).status_code == 409

    closed = client.post(
        f"/api/inspection/hazards/{hazard_id}/close", headers=manager_headers, json={"note": "复核通过"}
    )
    assert closed.status_code == 200, closed.text
    assert closed.json()["closed_by"]


# ---------- 维护工单：检查类别、重复验收、取消 ----------
def test_maintenance_order_guards_and_inspection_category(client, manager_headers, site_id):
    created = client.post(
        "/api/ops/maintenance",
        headers=manager_headers,
        json={"site_id": site_id, "category": "inspection", "title": "回归检查工单"},
    )
    assert created.status_code == 201, created.text
    order_id = created.json()["id"]
    assert client.post(f"/api/ops/maintenance/{order_id}/complete", headers=manager_headers, json={}).status_code == 200
    assert client.post(f"/api/ops/maintenance/{order_id}/complete", headers=manager_headers, json={}).status_code == 409
    assert client.post(f"/api/ops/maintenance/{order_id}/cancel", headers=manager_headers).status_code == 409

    second = client.post(
        "/api/ops/maintenance",
        headers=manager_headers,
        json={"site_id": site_id, "category": "repair", "title": "回归取消工单"},
    ).json()
    assert client.post(f"/api/ops/maintenance/{second['id']}/cancel", headers=manager_headers).status_code == 200
    assert client.post(f"/api/ops/maintenance/{second['id']}/complete", headers=manager_headers, json={}).status_code == 409


# ---------- 预警：重复关闭 409 且记录关闭人 ----------
def test_alarm_close_is_idempotent_guard_and_records_closer(client, admin_headers, site_id):
    alarms = client.get(f"/api/alarms?site_id={site_id}&status=open&limit=1", headers=admin_headers).json()
    if not alarms:
        return
    alarm_id = alarms[0]["id"]
    closed = client.post(f"/api/alarms/{alarm_id}/close", headers=admin_headers, json={"note": "回归关闭"})
    assert closed.status_code == 200, closed.text
    assert closed.json()["closed_by"]
    assert client.post(f"/api/alarms/{alarm_id}/close", headers=admin_headers, json={"note": "再次关闭"}).status_code == 409


# ---------- 预报：人工修正与多方案 ----------
def test_forecast_adjustment_and_scenarios(client, manager_headers, site_id):
    run = client.post(f"/api/forecast/run?site_id={site_id}&hours=6", headers=manager_headers)
    assert run.status_code == 201, run.text
    run_id = run.json()["run_id"]
    detail = client.get(f"/api/forecast/runs/{run_id}", headers=manager_headers).json()
    point = detail["predicted"][0]
    too_far = client.post(
        f"/api/forecast/runs/{run_id}/adjust",
        headers=manager_headers,
        json={"adjustments": [{"hour": point["hour"], "level": point["level"] + 5}]},
    )
    assert too_far.status_code == 422, too_far.text
    ok = client.post(
        f"/api/forecast/runs/{run_id}/adjust",
        headers=manager_headers,
        json={"adjustments": [{"hour": point["hour"], "level": point["level"] + 0.12}], "note": "回归修正"},
    )
    assert ok.status_code == 200, ok.text
    assert ok.json()["adjustments"] == [{"hour": point["hour"], "level": round(point["level"] + 0.12, 3)}]
    assert ok.json()["adjusted_by"]
    cleared = client.post(
        f"/api/forecast/runs/{run_id}/adjust",
        headers=manager_headers,
        json={"adjustments": [], "note": ""},
    )
    assert cleared.status_code == 200
    assert cleared.json()["adjustments"] == []
    assert cleared.json()["adjusted_by"] == ""

    scenarios = client.post(
        "/api/forecast/scenarios", headers=manager_headers, json={"site_id": site_id, "hours": 6}
    )
    assert scenarios.status_code == 200, scenarios.text
    body = scenarios.json()
    assert len(body["scenarios"]) == 3
    assert [item["key"] for item in body["scenarios"]] == ["forecast", "wetter", "drier"]


# ---------- 报表：运行台账四个工作表 ----------
def test_operations_ledger_workbook(client, manager_headers, site_id):
    now = platform_now()
    response = client.get(
        f"/api/reports/operations.xlsx?site_id={site_id}&year={now.year}&month={now.month}",
        headers=manager_headers,
    )
    assert response.status_code == 200, response.text
    workbook = load_workbook(io.BytesIO(response.content))
    assert {"调度指令", "闸门操作", "放水记录", "应急响应"} <= set(workbook.sheetnames)
