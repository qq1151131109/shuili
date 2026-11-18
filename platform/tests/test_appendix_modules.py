from __future__ import annotations

from datetime import date, timedelta

import pytest
from sqlalchemy import delete, select

from app.config import platform_now
from app.db import SessionLocal
from app.models import (
    DamBreakTarget,
    DamDefectRecord,
    DecommissionRequest,
    IntrusionEvent,
    MaintenanceOrder,
    Site,
    SupervisionIssue,
    SupervisionTask,
    TermiteCheck,
    TermitePoint,
)


@pytest.fixture(scope="module")
def appendix_site():
    """独立水库：避免新增记录影响其他用例的全局计数。"""
    with SessionLocal() as db:
        site = Site(
            code="APPENDIX-TEST",
            name="专项测试水库",
            region="测试",
            normal_level=120.0,
            flood_limit_level=119.5,
            crest_elevation=122.0,
            dam_height=20.0,
            total_capacity=800.0,
            lon=119.9,
            lat=30.2,
        )
        db.add(site)
        db.commit()
        db.refresh(site)
        site_id = site.id
    try:
        yield site_id
    finally:
        with SessionLocal() as db:
            for model in (
                SupervisionIssue,
                SupervisionTask,
                DamDefectRecord,
                DecommissionRequest,
                TermiteCheck,
                TermitePoint,
                IntrusionEvent,
                DamBreakTarget,
                MaintenanceOrder,
            ):
                db.execute(delete(model).where(model.site_id == site_id))
            db.execute(delete(Site).where(Site.id == site_id))
            db.commit()


def test_supervision_task_issue_workflow(client, admin_headers, viewer_headers, appendix_site):
    task = client.post(
        "/api/supervision/tasks",
        headers=admin_headers,
        json={
            "site_id": appendix_site,
            "title": "汛前专项督查",
            "kind": "special",
            "source": "县水利局",
            "leader": "张组长",
            "planned_on": "2026-04-10",
            "started_on": "2026-04-10",
            "status": "in_progress",
        },
    )
    assert task.status_code == 201, task.text
    task_id = task.json()["id"]

    overdue_due = (platform_now().date() - timedelta(days=5)).isoformat()
    first = client.post(
        "/api/supervision/issues",
        headers=admin_headers,
        json={
            "site_id": appendix_site,
            "task_id": task_id,
            "title": "启闭机室照明缺失",
            "category": "equipment",
            "severity": "major",
            "responsible": "李四",
            "due_on": overdue_due,
        },
    )
    assert first.status_code == 201, first.text
    issue_id = first.json()["id"]
    second = client.post(
        "/api/supervision/issues",
        headers=admin_headers,
        json={"site_id": appendix_site, "title": "巡查记录缺签字", "category": "archive", "severity": "minor"},
    )
    assert second.status_code == 201

    # 未填写整改措施不得销号
    blocked = client.post(
        f"/api/supervision/issues/{issue_id}/close", headers=admin_headers, json={"rectification": "  "}
    )
    assert blocked.status_code == 422
    # PATCH 不能直接改 closed，必须走销号接口
    direct = client.patch(
        f"/api/supervision/issues/{issue_id}", headers=admin_headers, json={"status": "closed"}
    )
    assert direct.status_code == 422

    rectified = client.post(f"/api/supervision/issues/{issue_id}/rectify", headers=admin_headers)
    assert rectified.status_code == 200
    assert rectified.json()["status"] == "rectifying"

    closed = client.post(
        f"/api/supervision/issues/{issue_id}/close",
        headers=admin_headers,
        json={"rectification": "已加装应急照明并验收", "evidence_name": "验收单.pdf"},
    )
    assert closed.status_code == 200, closed.text
    assert closed.json()["status"] == "closed"
    assert closed.json()["closed_by"]
    assert closed.json()["closed_at"]
    again = client.post(
        f"/api/supervision/issues/{issue_id}/close", headers=admin_headers, json={"rectification": "重复销号"}
    )
    assert again.status_code == 409

    summary = client.get(f"/api/supervision/summary?site_id={appendix_site}", headers=admin_headers).json()
    assert summary["task_total"] == 1
    assert summary["issue_total"] == 2
    assert summary["issue_open"] == 1
    assert summary["issue_closed"] == 1
    assert summary["issue_major_open"] == 0  # 唯一重大问题已销号
    assert summary["close_rate"] == pytest.approx(0.5)

    viewer = client.post(
        "/api/supervision/issues",
        headers=viewer_headers,
        json={"site_id": appendix_site, "title": "查看员不能登记"},
    )
    assert viewer.status_code == 403


def test_dam_defect_and_decommission(client, admin_headers, appendix_site):
    rejected = client.post(
        "/api/dam-condition/defects",
        headers=admin_headers,
        json={"site_id": appendix_site, "conclusion": "坝体渗漏", "restriction": ""},
    )
    assert rejected.status_code == 422

    created = client.post(
        "/api/dam-condition/defects",
        headers=admin_headers,
        json={
            "site_id": appendix_site,
            "level": "class3",
            "identified_on": "2026-03-01",
            "defect_types": ["seepage", "structure"],
            "conclusion": "坝体存在渗漏与护坡破损，鉴定为三类坝。",
            "authority": "县水利局",
            "document_no": "青水鉴〔2026〕3 号",
            "restriction": "主汛期限水位 117.50 m 运行，禁止蓄至正常蓄水位。",
            "status": "rectifying",
            "plan": "2026 年汛后实施坝体防渗与护坡修复。",
        },
    )
    assert created.status_code == 201, created.text
    record_id = created.json()["id"]

    summary = client.get(f"/api/dam-condition/summary?site_id={appendix_site}", headers=admin_headers).json()
    assert summary["is_defect"] is True
    assert summary["defect_level"] == "class3"
    assert "117.50" in summary["restriction"]
    assert summary["defect_status"] == "rectifying"

    closed = client.patch(
        f"/api/dam-condition/defects/{record_id}",
        headers=admin_headers,
        json={"status": "closed"},
    )
    assert closed.status_code == 200
    assert closed.json()["closed_on"] == platform_now().date().isoformat()
    summary_after = client.get(f"/api/dam-condition/summary?site_id={appendix_site}", headers=admin_headers).json()
    assert summary_after["is_defect"] is False

    bad_approval = client.post(
        "/api/dam-condition/decommissions",
        headers=admin_headers,
        json={"site_id": appendix_site, "kind": "downgrade", "status": "approved"},
    )
    assert bad_approval.status_code == 422

    request = client.post(
        "/api/dam-condition/decommissions",
        headers=admin_headers,
        json={"site_id": appendix_site, "kind": "downgrade", "reason": "规模调整", "status": "submitted"},
    )
    assert request.status_code == 201, request.text
    request_id = request.json()["id"]
    approved = client.patch(
        f"/api/dam-condition/decommissions/{request_id}",
        headers=admin_headers,
        json={"status": "approved", "approval_no": "青水复〔2026〕8 号", "approved_on": "2026-05-20"},
    )
    assert approved.status_code == 200, approved.text
    effective = client.patch(
        f"/api/dam-condition/decommissions/{request_id}", headers=admin_headers, json={"status": "effective"}
    )
    assert effective.status_code == 200
    assert effective.json()["effective_on"] == platform_now().date().isoformat()
    summary_final = client.get(f"/api/dam-condition/summary?site_id={appendix_site}", headers=admin_headers).json()
    assert summary_final["decommission_total"] == 1
    assert summary_final["decommission_effective"] == 1
    assert summary_final["decommission_open"] == 0


def test_termite_check_can_create_maintenance_order(client, admin_headers, appendix_site):
    point = client.post(
        "/api/termite/points",
        headers=admin_headers,
        json={
            "site_id": appendix_site,
            "code": "BY-01",
            "name": "坝左端监测桩",
            "kind": "pile",
            "location": "坝左坝肩",
            "status": "normal",
        },
    )
    assert point.status_code == 201, point.text
    point_id = point.json()["id"]
    duplicate = client.post(
        "/api/termite/points",
        headers=admin_headers,
        json={"site_id": appendix_site, "code": "BY-01", "name": "重复编号"},
    )
    assert duplicate.status_code == 409

    normal = client.post(
        "/api/termite/checks",
        headers=admin_headers,
        json={"site_id": appendix_site, "point_id": point_id, "checked_on": "2026-04-01", "result": "normal"},
    )
    assert normal.status_code == 201, normal.text
    found = client.post(
        "/api/termite/checks",
        headers=admin_headers,
        json={
            "site_id": appendix_site,
            "point_id": point_id,
            "checked_on": "2026-04-20",
            "result": "termite",
            "severity": "moderate",
            "action": "投放诱杀饵剂，30 天后复查",
            "create_order": True,
        },
    )
    assert found.status_code == 201, found.text
    assert found.json()["recorded_by"]

    points = client.get(f"/api/termite/points?site_id={appendix_site}", headers=admin_headers).json()
    # 发现白蚁只改危害等级，装置状态保持正常
    assert points[0]["hazard_level"] == "moderate"
    assert points[0]["device_status"] == "normal"
    assert points[0]["last_checked_on"] == "2026-04-20"

    with SessionLocal() as db:
        orders = db.scalars(
            select(MaintenanceOrder).where(
                MaintenanceOrder.site_id == appendix_site, MaintenanceOrder.category == "termite"
            )
        ).all()
    assert len(orders) == 1
    assert "白蚁防治" in orders[0].title
    assert orders[0].status == "pending"

    summary = client.get(f"/api/termite/summary?site_id={appendix_site}", headers=admin_headers).json()
    assert summary["point_total"] == 1
    assert summary["point_attention"] == 1
    assert summary["check_total"] == 2
    assert summary["device_feed"] == "not_connected"
    assert "未接入" in summary["note"]


def test_intrusion_manual_and_ingest_paths(client, admin_headers, ingest_headers, appendix_site):
    manual = client.post(
        "/api/intrusion/events",
        headers=admin_headers,
        json={"site_id": appendix_site, "event_type": "intrusion", "note": "巡查发现有人翻越围栏"},
    )
    assert manual.status_code == 201, manual.text
    assert manual.json()["source"] == "manual"

    denied = client.post(
        "/api/intrusion/ingest",
        json={"site_id": appendix_site, "event_type": "cross_line"},
    )
    assert denied.status_code == 401
    pushed = client.post(
        "/api/intrusion/ingest",
        headers=ingest_headers,
        json={"site_id": appendix_site, "event_type": "cross_line", "confidence": 0.87, "snapshot_url": "/uploads/x.jpg"},
    )
    assert pushed.status_code == 201, pushed.text
    assert pushed.json()["source"] == "vms"
    event_id = pushed.json()["id"]

    acked = client.post(
        f"/api/intrusion/events/{event_id}/action", headers=admin_headers, json={"status": "acked", "note": "已通知值班员核查"}
    )
    assert acked.status_code == 200
    assert acked.json()["status"] == "acked"
    again = client.post(
        f"/api/intrusion/events/{event_id}/action", headers=admin_headers, json={"status": "acked"}
    )
    assert again.status_code == 409
    closed = client.post(
        f"/api/intrusion/events/{event_id}/action", headers=admin_headers, json={"status": "closed"}
    )
    assert closed.status_code == 200

    summary = client.get(f"/api/intrusion/summary?site_id={appendix_site}", headers=admin_headers).json()
    assert summary["event_total"] == 2
    assert summary["open_total"] == 1  # 人工上报那条仍未处置
    assert summary["vms_feed"] == "receiving"
    assert summary["last_vms_at"]


def test_dam_break_static_judgement(client, admin_headers, appendix_site):
    below = client.post(
        "/api/dam-break/targets",
        headers=admin_headers,
        json={
            "site_id": appendix_site,
            "name": "下游李家村",
            "kind": "village",
            "distance_km": 0.8,
            "ground_elevation": 118.5,
            "population": 260,
        },
    )
    assert below.status_code == 201, below.text
    above = client.post(
        "/api/dam-break/targets",
        headers=admin_headers,
        json={
            "site_id": appendix_site,
            "name": "下游乡道桥",
            "kind": "bridge",
            "distance_km": 4.2,
            "ground_elevation": 121.0,
        },
    )
    assert above.status_code == 201

    analysis = client.get(f"/api/dam-break/analysis?site_id={appendix_site}", headers=admin_headers)
    assert analysis.status_code == 200, analysis.text
    body = analysis.json()
    assert body["model"] == "elevation_distance_static"
    assert body["target_total"] == 2
    assert body["below_normal_total"] == 1
    assert body["below_crest_total"] == 2
    assert body["population_below_normal"] == 260
    assert body["nearest_km"] == pytest.approx(0.8)
    assert body["targets"][0]["zone"] == "near"
    assert body["targets"][0]["elevation_vs_normal"] == pytest.approx(1.5)
    assert "溃坝洪水演进模型" in body["boundary"]
    assert "不计算淹没范围" in body["boundary"]

    deleted = client.delete(f"/api/dam-break/targets/{above.json()['id']}", headers=admin_headers)
    assert deleted.status_code == 204
    after = client.get(f"/api/dam-break/analysis?site_id={appendix_site}", headers=admin_headers).json()
    assert after["target_total"] == 1


def test_editing_closed_defect_keeps_closure_date(client, admin_headers, appendix_site):
    created = client.post(
        "/api/dam-condition/defects",
        headers=admin_headers,
        json={
            "site_id": appendix_site,
            "level": "class2",
            "identified_on": "2026-01-10",
            "restriction": "控制蓄水位运行",
            "status": "closed",
            "conclusion": "复核临时记录",
            "note": "回归：编辑不改销号日期",
        },
    )
    assert created.status_code == 201, created.text
    record_id = created.json()["id"]
    assert created.json()["closed_on"] == platform_now().date().isoformat()

    # 模拟前端只改备注（不发送 closed_on）：销号日期必须保持原值
    edited = client.patch(
        f"/api/dam-condition/defects/{record_id}",
        headers=admin_headers,
        json={"note": "回归：改备注不改日期"},
    )
    assert edited.status_code == 200, edited.text
    kept = edited.json()["closed_on"]
    assert kept is not None

    # 重开必须清空销号日期
    reopened = client.patch(
        f"/api/dam-condition/defects/{record_id}", headers=admin_headers, json={"status": "rectifying"}
    )
    assert reopened.status_code == 200
    assert reopened.json()["closed_on"] is None

    # 重新销号才写当天
    reclosed = client.patch(
        f"/api/dam-condition/defects/{record_id}", headers=admin_headers, json={"status": "closed"}
    )
    assert reclosed.json()["closed_on"] == platform_now().date().isoformat()


def test_closing_task_sets_end_date_and_reopening_clears_it(client, admin_headers, appendix_site):
    task = client.post(
        "/api/supervision/tasks",
        headers=admin_headers,
        json={"site_id": appendix_site, "title": "回归督查任务", "status": "in_progress"},
    )
    assert task.status_code == 201, task.text
    task_id = task.json()["id"]
    assert task.json()["ended_on"] is None

    closed = client.patch(
        f"/api/supervision/tasks/{task_id}", headers=admin_headers, json={"status": "closed"}
    )
    assert closed.json()["ended_on"] == platform_now().date().isoformat()
    # 编辑其它字段不改写结束日期
    touched = client.patch(
        f"/api/supervision/tasks/{task_id}", headers=admin_headers, json={"summary": "补充结论"}
    )
    assert touched.json()["ended_on"] == platform_now().date().isoformat()
    reopened = client.patch(
        f"/api/supervision/tasks/{task_id}", headers=admin_headers, json={"status": "in_progress"}
    )
    assert reopened.json()["ended_on"] is None


def test_termite_check_requires_severity_and_keeps_offline_point(client, admin_headers, appendix_site):
    point = client.post(
        "/api/termite/points",
        headers=admin_headers,
        json={"site_id": appendix_site, "code": "BY-OFF", "name": "离线监测桩", "device_status": "offline"},
    )
    assert point.status_code == 201, point.text
    point_id = point.json()["id"]

    rejected = client.post(
        "/api/termite/checks",
        headers=admin_headers,
        json={
            "site_id": appendix_site,
            "point_id": point_id,
            "checked_on": platform_now().date().isoformat(),
            "result": "termite",
            "severity": "none",
        },
    )
    assert rejected.status_code == 422
    assert "危害等级" in rejected.json()["detail"]

    # 离线点做一次正常检查：装置仍是离线，不能被改成正常
    normal = client.post(
        "/api/termite/checks",
        headers=admin_headers,
        json={
            "site_id": appendix_site,
            "point_id": point_id,
            "checked_on": platform_now().date().isoformat(),
            "result": "normal",
            "severity": "none",
        },
    )
    assert normal.status_code == 201, normal.text
    after = client.get(f"/api/termite/points?site_id={appendix_site}", headers=admin_headers).json()
    offline = next(row for row in after if row["id"] == point_id)
    assert offline["device_status"] == "offline"
    assert offline["hazard_level"] == "none"


def test_two_checks_same_day_produce_distinct_work_order_codes(client, admin_headers, appendix_site):
    point = client.post(
        "/api/termite/points",
        headers=admin_headers,
        json={"site_id": appendix_site, "code": "BY-DUP", "name": "同日复检点位"},
    )
    point_id = point.json()["id"]
    for index in range(2):
        created = client.post(
            "/api/termite/checks",
            headers=admin_headers,
            json={
                "site_id": appendix_site,
                "point_id": point_id,
                "checked_on": platform_now().date().isoformat(),
                "result": "termite",
                "severity": "light",
                "action": f"第 {index + 1} 次投药",
                "create_order": True,
            },
        )
        assert created.status_code == 201, created.text
    with SessionLocal() as db:
        all_codes = db.scalars(
            select(MaintenanceOrder.code).where(
                MaintenanceOrder.site_id == appendix_site,
                MaintenanceOrder.category == "termite",
            )
        ).all()
    mine = [code for code in all_codes if f"-{point_id}-" in code]
    assert len(mine) == 2
    assert len(set(all_codes)) == len(all_codes)


def test_termite_damaged_device_and_normal_result_are_independent(client, admin_headers, appendix_site):
    point = client.post(
        "/api/termite/points",
        headers=admin_headers,
        json={"site_id": appendix_site, "code": "BY-DEV", "name": "装置状态用例", "device_status": "normal"},
    )
    point_id = point.json()["id"]

    damaged = client.post(
        "/api/termite/checks",
        headers=admin_headers,
        json={
            "site_id": appendix_site,
            "point_id": point_id,
            "checked_on": platform_now().date().isoformat(),
            "result": "damaged",
            "severity": "light",
        },
    )
    assert damaged.status_code == 201, damaged.text
    after_damage = next(
        row
        for row in client.get(f"/api/termite/points?site_id={appendix_site}", headers=admin_headers).json()
        if row["id"] == point_id
    )
    assert after_damage["device_status"] == "damaged"
    assert after_damage["hazard_level"] == "light"

    # 换装后做一次正常检查：危害归零，装置由人工改回正常不受检查影响
    client.patch(
        f"/api/termite/points/{point_id}", headers=admin_headers, json={"device_status": "normal"}
    )
    normal = client.post(
        "/api/termite/checks",
        headers=admin_headers,
        json={
            "site_id": appendix_site,
            "point_id": point_id,
            "checked_on": platform_now().date().isoformat(),
            "result": "normal",
            "severity": "severe",
        },
    )
    assert normal.status_code == 201, normal.text
    # 结果正常时危害等级必须归零，即使请求里传了别的等级
    assert normal.json()["severity"] == "none"
    after_normal = next(
        row
        for row in client.get(f"/api/termite/points?site_id={appendix_site}", headers=admin_headers).json()
        if row["id"] == point_id
    )
    assert after_normal["hazard_level"] == "none"
    assert after_normal["device_status"] == "normal"

    summary = client.get(f"/api/termite/summary?site_id={appendix_site}", headers=admin_headers).json()
    assert "device_damaged" in summary
    # 需关注按危害等级统计，不再受装置状态影响
    assert summary["point_attention"] == len(
        [
            row
            for row in client.get(f"/api/termite/points?site_id={appendix_site}", headers=admin_headers).json()
            if row["hazard_level"] != "none"
        ]
    )
