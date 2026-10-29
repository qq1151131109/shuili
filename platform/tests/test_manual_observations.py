"""人工观测录入：口径、权限、去重与考核隔离。

这些用例锁住四条业务约束：
1. 人工观测进 measurements 主链，过程线与浸润线能看到；
2. 不代表设备到报——不刷新在线状态、不抬高到报率/考核分；
3. 只有 admin/manager/inspector 能录，viewer 只能看；
4. 同一测站同一指标同一时刻不重复写入，跨库不能串写。
"""

from __future__ import annotations

from datetime import timedelta

import pytest
from sqlalchemy import delete, select

from app.config import platform_now
from app.db import SessionLocal
from app.models import (
    Alarm,
    AlarmRule,
    CalloutRecord,
    EmergencyEvent,
    Measurement,
    NotificationLog,
    Site,
    Station,
    User,
)


@pytest.fixture()
def manual_site():
    """独立水库，避免污染演示库与其他用例；临时给演示角色授权，用完还原。"""
    with SessionLocal() as db:
        site = Site(code="MANUAL-TEST", name="人工观测测试水库", region="测试")
        other = Site(code="MANUAL-OTHER", name="未授权测试水库", region="测试")
        db.add_all([site, other])
        db.commit()
        db.refresh(site)
        db.refresh(other)
        station = Station(
            site_id=site.id,
            code="MANUAL-PZ",
            name="人工观测测试渗压站",
            type="seepage",
            metric="pore_pressure",
            unit="kPa",
            expected_interval_minutes=1440,
        )
        other_station = Station(
            site_id=other.id,
            code="MANUAL-OTHER-PZ",
            name="未授权水库渗压站",
            type="seepage",
            metric="pore_pressure",
            unit="kPa",
            expected_interval_minutes=1440,
        )
        db.add_all([station, other_station])
        db.commit()
        site_id, station_id = site.id, station.id
        other_site_id = other.id
        users = db.scalars(select(User).where(User.role.in_(["manager", "inspector", "viewer"]))).all()
        saved = {user.username: list(user.site_ids or []) for user in users}
        for user in users:
            user.site_ids = sorted({*(user.site_ids or []), site.id})
        db.commit()
    try:
        yield {"site_id": site_id, "station_id": station_id, "other_site_id": other_site_id}
    finally:
        with SessionLocal() as db:
            site_ids = [site_id, other_site_id]
            # 先删引用预警的子表，再删预警本体，最后删规则、观测、测站
            for model in (NotificationLog, CalloutRecord, EmergencyEvent, Alarm, AlarmRule, Measurement, Station):
                db.execute(delete(model).where(model.site_id.in_(site_ids)))
            db.execute(delete(Site).where(Site.id.in_(site_ids)))
            for user in db.scalars(select(User).where(User.role.in_(["manager", "inspector", "viewer"]))).all():
                if user.username in saved:
                    user.site_ids = saved[user.username]
            db.commit()


def _payload(manual_site: dict, **overrides) -> dict:
    body = {
        "site_id": manual_site["site_id"],
        "station_id": manual_site["station_id"],
        "metric": "pore_pressure",
        "value": 96.5,
        "ts": (platform_now() - timedelta(hours=2)).isoformat(),
        "weather": "晴",
        "note": "月度人工观测，量水堰读数",
    }
    body.update(overrides)
    return body


def test_inspector_can_record_and_it_joins_main_chain(client, inspector_headers, manual_site):
    res = client.post(
        "/api/manual-observations", headers=inspector_headers, json=_payload(manual_site)
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["source"] == "manual"
    assert body["observer"] == "inspector"
    assert body["metric_label"] == "渗压"
    assert body["unit"] == "kPa"
    assert body["note"] == "月度人工观测，量水堰读数"

    listed = client.get(
        f"/api/manual-observations?site_id={manual_site['site_id']}",
        headers=inspector_headers,
    )
    assert listed.status_code == 200, listed.text
    assert [row["id"] for row in listed.json()] == [body["id"]]

    # 进主链：过程线读取接口能看到这条观测
    series = client.get(
        f"/api/measurements?station_id={manual_site['station_id']}&metric=pore_pressure",
        headers=inspector_headers,
    )
    assert series.status_code == 200, series.text
    assert any(row["source"] == "manual" for row in series.json())


def test_viewer_cannot_record_but_can_read(client, viewer_headers, manual_site):
    res = client.post(
        "/api/manual-observations", headers=viewer_headers, json=_payload(manual_site)
    )
    assert res.status_code == 403
    assert client.get(
        f"/api/manual-observations?site_id={manual_site['site_id']}", headers=viewer_headers
    ).status_code == 200


def test_duplicate_timestamp_is_rejected(client, manager_headers, manual_site):
    payload = _payload(manual_site)
    assert client.post("/api/manual-observations", headers=manager_headers, json=payload).status_code == 200
    again = client.post("/api/manual-observations", headers=manager_headers, json=payload)
    assert again.status_code == 409
    assert "已有" in again.json()["detail"]


def test_device_state_metrics_cannot_be_entered_manually(client, manager_headers, manual_site):
    res = client.post(
        "/api/manual-observations",
        headers=manager_headers,
        json=_payload(manual_site, metric="gate"),
    )
    assert res.status_code == 422
    assert "不支持人工录入" in res.json()["detail"]

    options = client.get("/api/manual-observations/options", headers=manager_headers).json()
    metrics = {item["metric"] for item in options["metrics"]}
    assert "pore_pressure" in metrics
    assert "gate" not in metrics


def test_future_observation_is_rejected(client, manager_headers, manual_site):
    res = client.post(
        "/api/manual-observations",
        headers=manager_headers,
        json=_payload(manual_site, ts=(platform_now() + timedelta(hours=2)).isoformat()),
    )
    assert res.status_code == 422
    assert "不能晚于当前时间" in res.json()["detail"]


def test_station_must_belong_to_site(client, admin_headers, manual_site, site_id):
    # 站点属于测试水库，site_id 传演示库：拒绝而不是串写
    res = client.post(
        "/api/manual-observations",
        headers=admin_headers,
        json=_payload(manual_site, site_id=site_id),
    )
    assert res.status_code == 422
    assert "不属于该水库" in res.json()["detail"]


def test_out_of_scope_site_is_forbidden(client, manager_headers, manual_site):
    # manager 没有被授权 MANUAL-OTHER，越库写入必须拒绝
    res = client.post(
        "/api/manual-observations",
        headers=manager_headers,
        json=_payload(manual_site, site_id=manual_site["other_site_id"]),
    )
    assert res.status_code == 403
    assert "无权访问" in res.json()["detail"]


def test_manual_observation_does_not_mark_station_online(client, admin_headers, manual_site):
    with SessionLocal() as db:
        station = db.get(Station, manual_site["station_id"])
        station.status = "offline"
        station.last_seen_at = None
        db.commit()

    assert client.post(
        "/api/manual-observations", headers=admin_headers, json=_payload(manual_site)
    ).status_code == 200

    with SessionLocal() as db:
        station = db.get(Station, manual_site["station_id"])
        assert station.status == "offline"
        assert station.last_seen_at is None


def test_manual_observation_does_not_raise_arrival_rate(client, admin_headers, manual_site):
    site_id = manual_site["site_id"]
    hours = 24
    before = client.get(
        f"/api/monitoring/completeness?site_id={site_id}&hours={hours}", headers=admin_headers
    ).json()
    before_row = next(row for row in before["stations"] if row["station_id"] == manual_site["station_id"])
    assert before_row["actual"] == 0

    assert client.post(
        "/api/manual-observations", headers=admin_headers, json=_payload(manual_site)
    ).status_code == 200

    after = client.get(
        f"/api/monitoring/completeness?site_id={site_id}&hours={hours}", headers=admin_headers
    ).json()
    after_row = next(row for row in after["stations"] if row["station_id"] == manual_site["station_id"])
    assert after_row["actual"] == 0, "人工观测不得计入设备到报率"
    assert after_row["rate"] == 0


def test_manual_reading_still_triggers_alarm(client, admin_headers, manual_site):
    rule = client.post(
        "/api/alarm-rules",
        headers=admin_headers,
        json={
            "site_id": manual_site["site_id"],
            "station_id": manual_site["station_id"],
            "metric": "pore_pressure",
            "operator": "ge",
            "threshold_a": 90,
            "level": 2,
            "name": "渗压超限（人工观测测试）",
        },
    )
    assert rule.status_code == 201, rule.text

    res = client.post(
        "/api/manual-observations",
        headers=admin_headers,
        json=_payload(manual_site, value=95.0),
    )
    assert res.status_code == 200, res.text
    assert res.json()["alarms"], "人工测出超限同样应触发预警"


def test_options_require_login(client):
    assert client.get("/api/manual-observations/options").status_code == 401



def test_legacy_null_columns_are_coerced_in_responses():
    """旧库补列后历史行为 NULL：响应模型必须兜住，不能 500。

    开发库补列（create_all + ALTER TABLE）拿不到 NOT NULL，历史行的新列就是 NULL；
    create_all 建的测试库是 NOT NULL，无法在库里造出该状态，因此直接验校验器。
    """
    from app.schemas import DispatchOrderOut, InspectionRecordOut

    assert DispatchOrderOut._notice_flag(None) is False
    assert DispatchOrderOut._notice_flag(True) is True
    assert InspectionRecordOut._backfill_flag(None) is False
    assert InspectionRecordOut._backfill_flag(False) is False
    assert InspectionRecordOut._flag_list(None) == []
    assert InspectionRecordOut._flag_list(["a"]) == ["a"]
