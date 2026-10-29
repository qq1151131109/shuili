from __future__ import annotations

from datetime import date, datetime, timedelta

import pytest
from sqlalchemy import delete, select

from app.config import platform_now
from app.db import SessionLocal
from app.models import (
    Alarm,
    AssessmentIndicator,
    AssessmentManualScore,
    AssessmentRun,
    DutyShift,
    GateOperation,
    Hazard,
    InspectionPoint,
    InspectionRoute,
    InspectionTask,
    MaintenanceOrder,
    Measurement,
    Site,
    Station,
)


@pytest.fixture(scope="module")
def assess_site():
    """独立的考核测试水库：把造数集中在一个站点，避免污染其他用例的全局计数。"""
    with SessionLocal() as db:
        site = Site(code="ASSESS-TEST", name="考核测试水库", region="测试")
        db.add(site)
        db.commit()
        db.refresh(site)
        station = Station(
            site_id=site.id,
            code="ASSESS-WL",
            name="考核测试水位站",
            type="water_level",
            metric="water_level",
            unit="m",
            expected_interval_minutes=60,
        )
        db.add(station)
        db.commit()
        site_id, station_id = site.id, station.id
    try:
        yield {"site_id": site_id, "station_id": station_id}
    finally:
        with SessionLocal() as db:
            for model in (
                AssessmentRun,
                AssessmentManualScore,
                AssessmentIndicator,
                GateOperation,
                Alarm,
                Hazard,
                MaintenanceOrder,
                InspectionTask,
                InspectionRoute,
                InspectionPoint,
                Measurement,
                DutyShift,
                Station,
            ):
                db.execute(delete(model).where(model.site_id == site_id))
            db.execute(delete(Site).where(Site.id == site_id))
            db.commit()


def _item(body: dict, code: str) -> dict:
    return next(item for item in body["items"] if item["code"] == code)


def _evaluate(client, headers, site_id: int, start: str, end: str) -> dict:
    response = client.get(
        f"/api/assessment/evaluate?site_id={site_id}&start={start}&end={end}", headers=headers
    )
    assert response.status_code == 200, response.text
    return response.json()


def test_default_indicators_created_once(client, admin_headers, assess_site):
    site_id = assess_site["site_id"]
    first = client.get(f"/api/assessment/indicators?site_id={site_id}", headers=admin_headers)
    assert first.status_code == 200, first.text
    rows = first.json()
    assert len(rows) == 9
    assert sum(row["weight"] for row in rows) == 100
    second = client.get(f"/api/assessment/indicators?site_id={site_id}", headers=admin_headers)
    assert [row["id"] for row in second.json()] == [row["id"] for row in rows]


def test_evaluate_counts_completeness_and_excludes_empty_items(client, admin_headers, assess_site):
    site_id, station_id = assess_site["site_id"], assess_site["station_id"]
    start = datetime(2024, 3, 1)
    with SessionLocal() as db:
        for hour in range(68):
            db.add(
                Measurement(
                    site_id=site_id,
                    station_id=station_id,
                    metric="water_level",
                    value=180.0 + hour * 0.001,
                    ts=start + timedelta(hours=hour),
                    quality="ok",
                )
            )
        db.commit()
    body = _evaluate(client, admin_headers, site_id, "2024-03-01", "2024-03-03")
    completeness = _item(body, "data_completeness")
    assert completeness["status"] == "scored"
    assert completeness["sample"] == 1
    assert abs(completeness["rate"] - 68 / 72) < 0.01
    assert "考核测试水位站" in completeness["basis"]
    # 本期没有预警/巡检/工单/闸门操作：这些项不计入总分，而不是记 0 分
    assert _item(body, "alarm_response")["status"] == "no_data"
    assert _item(body, "gate_compliance")["status"] == "no_data"
    assert _item(body, "archive_score")["status"] == "pending"
    assert body["included_weight"] < body["total_weight"]
    assert body["excluded_count"] >= 5
    assert "不计入总分" in body["note"]


def test_alarm_response_and_closure_rates(client, admin_headers, assess_site):
    site_id, station_id = assess_site["site_id"], assess_site["station_id"]
    base = datetime(2024, 4, 1, 8, 0)
    with SessionLocal() as db:
        db.add_all(
            [
                Alarm(
                    site_id=site_id,
                    station_id=station_id,
                    metric="water_level",
                    level=2,
                    value=185.2,
                    message="水位超汛限",
                    status="closed",
                    triggered_at=base,
                    acked_at=base + timedelta(minutes=10),
                    closed_at=base + timedelta(minutes=40),
                ),
                Alarm(
                    site_id=site_id,
                    station_id=station_id,
                    metric="water_level",
                    level=3,
                    value=185.1,
                    message="水位涨速偏快",
                    status="closed",
                    triggered_at=base + timedelta(hours=2),
                    acked_at=base + timedelta(hours=2, minutes=120),
                    closed_at=base + timedelta(hours=5),
                ),
                Alarm(
                    site_id=site_id,
                    station_id=station_id,
                    metric="rainfall",
                    level=3,
                    value=30.0,
                    message="雨量超阈值",
                    status="open",
                    triggered_at=base + timedelta(hours=4),
                ),
            ]
        )
        db.commit()
    body = _evaluate(client, admin_headers, site_id, "2024-04-01", "2024-04-02")
    response = _item(body, "alarm_response")
    assert response["sample"] == 3
    assert abs(response["rate"] - 1 / 3) < 0.001
    assert "未确认" in response["basis"]
    closure = _item(body, "alarm_closure")
    assert closure["sample"] == 3
    assert abs(closure["rate"] - 2 / 3) < 0.001


def test_inspection_and_maintenance_rates(client, admin_headers, assess_site):
    site_id = assess_site["site_id"]
    start = datetime(2024, 5, 1, 6, 0)
    with SessionLocal() as db:
        route = InspectionRoute(site_id=site_id, name="考核测试路线", point_ids=[])
        db.add(route)
        db.commit()
        db.refresh(route)
        db.add_all(
            [
                InspectionTask(
                    site_id=site_id,
                    route_id=route.id,
                    type="daily",
                    assignee="甲",
                    due_at=start + timedelta(hours=6),
                    status="done",
                    completed_at=start + timedelta(hours=5),
                ),
                InspectionTask(
                    site_id=site_id,
                    route_id=route.id,
                    type="daily",
                    assignee="乙",
                    due_at=start + timedelta(hours=12),
                    status="done",
                    completed_at=start + timedelta(hours=14),
                ),
                InspectionTask(
                    site_id=site_id,
                    route_id=route.id,
                    type="daily",
                    assignee="丙",
                    due_at=start + timedelta(hours=18),
                    status="overdue",
                ),
            ]
        )
        db.add_all(
            [
                MaintenanceOrder(
                    site_id=site_id,
                    code="ASSESS-WO-1",
                    title="按时完成工单",
                    planned_at=start + timedelta(hours=8),
                    status="done",
                    completed_at=start + timedelta(hours=7),
                ),
                MaintenanceOrder(
                    site_id=site_id,
                    code="ASSESS-WO-2",
                    title="逾期工单",
                    planned_at=start + timedelta(hours=9),
                    status="pending",
                ),
            ]
        )
        db.commit()
    body = _evaluate(client, admin_headers, site_id, "2024-05-01", "2024-05-02")
    inspection = _item(body, "inspection_rate")
    assert inspection["sample"] == 3
    assert abs(inspection["rate"] - 1 / 3) < 0.001
    maintenance = _item(body, "maintenance_rate")
    assert maintenance["sample"] == 2
    assert abs(maintenance["rate"] - 1 / 2) < 0.001


def test_hazard_only_penalises_overdue_items(client, admin_headers, assess_site):
    site_id = assess_site["site_id"]
    start = datetime(2024, 6, 1, 6, 0)
    with SessionLocal() as db:
        db.add_all(
            [
                Hazard(
                    site_id=site_id,
                    title="逾期未销号隐患",
                    status="rectifying",
                    due_at=start + timedelta(days=1),
                    created_at=start,
                ),
                Hazard(
                    site_id=site_id,
                    title="整改中且未超期",
                    status="rectifying",
                    due_at=start + timedelta(days=20),
                    created_at=start,
                ),
                Hazard(
                    site_id=site_id,
                    title="已销号隐患",
                    status="closed",
                    due_at=start + timedelta(days=1),
                    created_at=start,
                    closed_at=start + timedelta(hours=6),
                ),
            ]
        )
        db.commit()
    body = _evaluate(client, admin_headers, site_id, "2024-06-01", "2024-06-02")
    hazard = _item(body, "hazard_closure")
    assert hazard["sample"] == 3
    assert abs(hazard["rate"] - 2 / 3) < 0.001
    assert any("逾期未销号隐患" in row["value"] for row in hazard["detail"])


def test_gate_compliance_flags_missing_monitor(client, admin_headers, assess_site):
    site_id, station_id = assess_site["site_id"], assess_site["station_id"]
    start = datetime(2024, 7, 1, 8, 0)
    with SessionLocal() as db:
        db.add_all(
            [
                GateOperation(
                    site_id=site_id,
                    station_id=station_id,
                    op_no="ZM-TEST-001",
                    gate_name="1 号闸",
                    gate_no="1",
                    target_opening_pct=50,
                    status="executed",
                    applied_at=start,
                    exec_finished_at=start + timedelta(minutes=20),
                    monitor="张三",
                    signature="李四",
                    checklist=["power", "limit"],
                ),
                GateOperation(
                    site_id=site_id,
                    station_id=station_id,
                    op_no="ZM-TEST-002",
                    gate_name="2 号闸",
                    gate_no="2",
                    target_opening_pct=30,
                    status="executed",
                    applied_at=start + timedelta(hours=1),
                    exec_finished_at=start + timedelta(hours=1, minutes=25),
                    signature="李四",
                    checklist=[],
                ),
            ]
        )
        db.commit()
    body = _evaluate(client, admin_headers, site_id, "2024-07-01", "2024-07-02")
    gate = _item(body, "gate_compliance")
    assert gate["sample"] == 2
    assert gate["rate"] == 0.5
    assert any("缺监护人" in row["value"] for row in gate["detail"])


def test_manual_score_validations_and_effect(client, admin_headers, assess_site):
    site_id = assess_site["site_id"]
    base = {
        "site_id": site_id,
        "code": "archive_score",
        "period_start": "2024-08-01",
        "period_end": "2024-08-02",
        "score": 4,
        "note": "档案齐全，制度已上墙",
    }
    auto = client.put("/api/assessment/manual", headers=admin_headers, json={**base, "code": "data_completeness"})
    assert auto.status_code == 409
    missing_note = client.put("/api/assessment/manual", headers=admin_headers, json={**base, "note": "  "})
    assert missing_note.status_code == 422
    too_high = client.put("/api/assessment/manual", headers=admin_headers, json={**base, "score": 80})
    assert too_high.status_code == 422
    saved = client.put("/api/assessment/manual", headers=admin_headers, json=base)
    assert saved.status_code == 200, saved.text
    assert saved.json()["weight"] == 5

    body = _evaluate(client, admin_headers, site_id, "2024-08-01", "2024-08-02")
    manual = _item(body, "archive_score")
    assert manual["status"] == "scored"
    assert manual["rate"] == pytest.approx(0.8)
    assert manual["score"] == pytest.approx(4.0)
    assert "档案齐全" in manual["basis"]

    # 改分覆盖同一条记录，不产生重复
    again = client.put("/api/assessment/manual", headers=admin_headers, json={**base, "score": 5})
    assert again.json()["id"] == saved.json()["id"]
    rows = client.get(f"/api/assessment/manual?site_id={site_id}", headers=admin_headers).json()
    assert len([row for row in rows if row["period_start"] == "2024-08-01"]) == 1


def test_snapshot_keeps_original_detail(client, admin_headers, assess_site):
    site_id, station_id = assess_site["site_id"], assess_site["station_id"]
    created = client.post(
        "/api/assessment/runs",
        headers=admin_headers,
        json={"site_id": site_id, "period_start": "2024-09-01", "period_end": "2024-09-02"},
    )
    assert created.status_code == 201, created.text
    run = created.json()
    assert run["total_score"] is not None
    snapshot = {item["code"]: item["status"] for item in run["detail"]}
    assert snapshot["gate_compliance"] == "no_data"

    with SessionLocal() as db:
        db.add(
            Alarm(
                site_id=site_id,
                station_id=station_id,
                metric="water_level",
                level=2,
                value=186.0,
                message="快照后新增预警",
                status="open",
                triggered_at=datetime(2024, 9, 1, 12, 0),
            )
        )
        db.commit()

    after = _evaluate(client, admin_headers, site_id, "2024-09-01", "2024-09-02")
    assert _item(after, "alarm_response")["status"] == "scored"
    history = client.get(f"/api/assessment/runs?site_id={site_id}", headers=admin_headers).json()
    assert {item["code"]: item["status"] for item in history[0]["detail"]} == snapshot


def test_ranking_and_permissions(client, admin_headers, viewer_headers, assess_site):
    site_id = assess_site["site_id"]
    admin_rank = client.get("/api/assessment/ranking", headers=admin_headers)
    assert admin_rank.status_code == 200, admin_rank.text
    admin_rows = admin_rank.json()["sites"]
    assert any(row["site_id"] == site_id for row in admin_rows)
    ranked = [row for row in admin_rows if row["comparable"]]
    assert [row["rank"] for row in ranked] == list(range(1, len(ranked) + 1))
    assert admin_rank.json()["ranked_count"] == len(ranked)
    # 计入权重不足七成的水库标为数据不足，不参与排名
    for row in admin_rows:
        if not row["comparable"]:
            assert row["rank"] is None and row["included_weight"] < row["total_weight"] * 0.7

    viewer_rank = client.get("/api/assessment/ranking", headers=viewer_headers)
    assert viewer_rank.status_code == 200, viewer_rank.text
    viewer_sites = {row["site_id"] for row in viewer_rank.json()["sites"]}
    assert site_id not in viewer_sites
    assert len(viewer_sites) < len(admin_rows)

    hidden = client.get(f"/api/assessment/evaluate?site_id={site_id}", headers=viewer_headers)
    assert hidden.status_code == 403
    patch = client.patch(
        f"/api/assessment/indicators/{client.get(f'/api/assessment/indicators?site_id={site_id}', headers=admin_headers).json()[0]['id']}",
        headers=viewer_headers,
        json={"weight": 1},
    )
    assert patch.status_code == 403


def test_indicator_weight_change_affects_total(client, admin_headers, assess_site):
    site_id = assess_site["site_id"]
    indicators = client.get(f"/api/assessment/indicators?site_id={site_id}", headers=admin_headers).json()
    duty = next(row for row in indicators if row["code"] == "duty_handover")
    lowered = client.patch(
        f"/api/assessment/indicators/{duty['id']}", headers=admin_headers, json={"weight": 0}
    )
    assert lowered.status_code == 200, lowered.text
    body = _evaluate(client, admin_headers, site_id, "2024-03-01", "2024-03-03")
    assert _item(body, "duty_handover")["weight"] == 0
    client.patch(f"/api/assessment/indicators/{duty['id']}", headers=admin_headers, json={"weight": 5})
    custom = client.post(
        "/api/assessment/indicators",
        headers=admin_headers,
        json={
            "site_id": site_id,
            "code": "local_training",
            "name": "培训到岗（本地指标）",
            "category": "档案制度",
            "weight": 3,
            "method": "manual",
            "source_key": "manual",
        },
    )
    assert custom.status_code == 201, custom.text
    duplicate = client.post(
        "/api/assessment/indicators",
        headers=admin_headers,
        json={
            "site_id": site_id,
            "code": "local_training",
            "name": "重复编码",
            "weight": 3,
        },
    )
    assert duplicate.status_code == 409
    removed = client.delete(f"/api/assessment/indicators/{custom.json()['id']}", headers=admin_headers)
    assert removed.status_code == 204


def test_duty_coverage_counts_calendar_days(client, admin_headers, assess_site):
    site_id = assess_site["site_id"]
    with SessionLocal() as db:
        db.add(
            DutyShift(
                site_id=site_id,
                shift_date=date(2024, 10, 1),
                shift_type="day",
                leader="带班",
                status="handed_over",
                created_at=platform_now(),
                updated_at=platform_now(),
            )
        )
        db.commit()
    body = _evaluate(client, admin_headers, site_id, "2024-10-01", "2024-10-04")
    duty = _item(body, "duty_handover")
    assert duty["sample"] == 4
    assert duty["rate"] == pytest.approx(0.25)
    assert duty["status"] == "scored"
