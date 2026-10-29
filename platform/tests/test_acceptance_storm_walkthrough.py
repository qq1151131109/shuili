"""T2 暴雨全过程端到端验收（情境库核心剧本）。

八阶段：纳雨能力 → 预报预演 → 实时态势 → 预警叫应 → 调度开闸
（含下游通知强制）→ 应急响应 → 闭环 → 复盘留痕。

用独立 SQLite 库 + 演示种子，避免把预警、指令、叫应记录写进会话级 test.db。
剧本与断言依据 docs/tech/2026-10-29-暴雨全过程端到端验收剧本.md。
"""

from __future__ import annotations

import shutil
import tempfile
from collections.abc import Iterator
from datetime import timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, delete
from sqlalchemy.orm import sessionmaker

from app.config import platform_now
from app.db import Base, get_db
from app.main import app
from app.models import CalloutRecord
from app.seed import seed_if_empty

INGEST_HEADERS = {"X-API-Key": "test-ingest-key"}


@pytest.fixture(scope="module")
def storm(client: TestClient) -> Iterator[dict]:
    tmp = Path(tempfile.mkdtemp(prefix="ros-storm-"))
    engine = create_engine(
        f"sqlite:///{tmp / 'storm.db'}",
        future=True,
        connect_args={"check_same_thread": False},
    )
    Base.metadata.create_all(bind=engine)
    Session = sessionmaker(bind=engine, autoflush=False, autocommit=False, future=True)
    with Session() as db:
        seed_if_empty(db)
        # 种子自带的叫应记录会让「3 人叫应 2 人应答」的口径混入历史数据
        db.execute(delete(CalloutRecord))
        db.commit()

    def _get_db() -> Iterator:
        db = Session()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = _get_db
    try:
        yield {"client": client}
    finally:
        app.dependency_overrides.pop(get_db, None)
        engine.dispose()
        shutil.rmtree(tmp, ignore_errors=True)


def _login(client: TestClient, username: str, password: str) -> dict[str, str]:
    res = client.post("/api/auth/login", json={"username": username, "password": password})
    assert res.status_code == 200, res.text
    return {"Authorization": f"Bearer {res.json()['access_token']}"}


def test_storm_walkthrough(storm) -> None:
    client = storm["client"]
    admin = _login(client, "admin", "admin123")
    manager = _login(client, "manager", "manager123")
    inspector = _login(client, "inspector", "inspector123")

    failures: list[str] = []

    def check(name: str, ok: bool, detail: str = "") -> bool:
        if not ok:
            failures.append(f"{name} {detail}".strip())
        return ok

    sites = client.get("/api/sites", headers=admin).json()
    site_id = next(item["id"] for item in sites if item["code"] == "QS001")
    stations = {
        item["code"]: item["id"]
        for item in client.get("/api/stations", params={"site_id": site_id}, headers=admin).json()
    }
    water_station = stations["QS-WL-UP"]
    gate_station = stations["QS-GATE-01"]

    # 种子里的水位是占位值，先推到接近汛限，让纳雨能力与预报有真实起点
    base = platform_now().replace(microsecond=0)
    for minutes, value in ((360, 184.6), (180, 184.7), (20, 184.8)):
        client.post(
            "/api/ingest/measurements",
            headers=INGEST_HEADERS,
            json={
                "station_code": "QS-WL-UP",
                "ts": (base - timedelta(minutes=minutes)).isoformat(),
                "value": value,
                "metric": "water_level",
                "quality": "ok",
                "source": "t2-baseline",
            },
        )

    curve = client.put(
        "/api/forecast/discharge-curve",
        headers=admin,
        json={
            "site_id": site_id,
            "station_id": water_station,
            "gate_station_id": gate_station,
            "name": "T2 验收泄流曲线",
            "h0": 184.0,
            "a": 2.5,
            "b": 1.5,
            "calibrated": False,
            "note": "T2 验收写入，未率定",
        },
    )
    check("准备 泄流曲线可配置", curve.status_code == 200, curve.text[:200])

    # ---------- 阶段 1：雨前还能装多少 ----------
    res = client.get("/api/forecast/rain-capacity", params={"site_id": site_id}, headers=admin)
    body = res.json()
    check("S1 纳雨能力可用", res.status_code == 200 and body.get("available") is True, f"http={res.status_code}")
    check("S1 带曲线率定状态", "curve_calibrated" in body, f"calibrated={body.get('curve_calibrated')}")
    check("S1 给出可纳雨毫米数", body.get("capacity_mm") is not None, f"capacity_mm={body.get('capacity_mm')}")
    check(
        "S1 汛限与当前水位",
        body.get("flood_limit_level") is not None and body.get("current_level") is not None,
        f"limit={body.get('flood_limit_level')} current={body.get('current_level')}",
    )

    # ---------- 阶段 2：预演与预报 ----------
    points = [
        {
            "valid_at": (base + timedelta(hours=index + 1)).isoformat(),
            "mm": mm,
            "interval_minutes": 60,
        }
        for index, mm in enumerate([12, 25, 30, 20, 13])
    ]
    res = client.post(
        "/api/forecast/rainfall",
        headers=admin,
        json={
            "site_id": site_id,
            "issued_at": base.isoformat(),
            "source": "manual",
            "method": "T2 验收",
            "note": "T2 剧本模拟 100mm",
            "points": points,
        },
    )
    check("S2 导入预报雨型", res.status_code in (200, 201), f"http={res.status_code}")

    res = client.post(
        "/api/forecast/run",
        params={"site_id": site_id, "hours": 24, "runoff_coeff": 0.55, "outflow_m3s": 0},
        headers=admin,
    )
    body = res.json()
    check("S2 水量平衡预报跑通", res.status_code in (200, 201), f"http={res.status_code}")
    summary = body.get("summary") or {}
    check(
        "S2 给出最高水位与到汛限时间",
        summary.get("max_level") is not None and "time_to_flood_limit_h" in summary,
        f"max={summary.get('max_level')} to_limit_h={summary.get('time_to_flood_limit_h')}",
    )
    check("S2 标注预报雨量来源", body.get("rain_is_demo") is not None, f"rain_is_demo={body.get('rain_is_demo')}")

    res = client.get(
        "/api/forecast/rehearsal",
        params={"site_id": site_id, "gate_pct": 30, "hours": 12},
        headers=admin,
    )
    body = res.json()
    series = body.get("series") or []
    check("S2 预演返回过程线", res.status_code == 200 and bool(series), f"points={len(series)}")
    check(
        "S2 预演给出终水位与泄量",
        body.get("configured") is True and (body.get("summary") or {}).get("final_level") is not None,
        f"configured={body.get('configured')} warning={body.get('warning')}",
    )

    # ---------- 阶段 3：雨中实时态势 ----------
    for minutes, value in ((30, 184.85), (10, 185.18), (0, 185.68)):
        res = client.post(
            "/api/ingest/measurements",
            headers=INGEST_HEADERS,
            json={
                "station_code": "QS-WL-UP",
                "ts": (base - timedelta(minutes=minutes)).isoformat(),
                "value": value,
                "metric": "water_level",
                "quality": "ok",
                "source": "t2-script",
            },
        )
        check(
            f"S3 上报水位 {value}",
            res.status_code == 200 and res.json().get("ingested") == 1,
            f"http={res.status_code}",
        )
    client.post(
        "/api/ingest/measurements",
        headers=INGEST_HEADERS,
        json={
            "station_code": "QS-RG",
            "ts": base.isoformat(),
            "value": 28.5,
            "metric": "rainfall",
            "quality": "ok",
            "source": "t2-script",
        },
    )

    res = client.get("/api/dashboard/overview", params={"site_id": site_id}, headers=admin)
    body = res.json()
    check(
        "S3 总览反映最新水位",
        (body.get("latest_water_level") or {}).get("value") == 185.68,
        f"level={(body.get('latest_water_level') or {}).get('value')}",
    )
    check("S3 总览预警数 > 0", (body.get("open_alarms") or 0) > 0, f"open_alarms={body.get('open_alarms')}")

    res = client.get("/api/dashboard/storage", params={"site_id": site_id}, headers=admin)
    body = res.json()
    check(
        "S3 蓄量接口给出超汛限米数",
        body.get("over_flood_limit_m") is not None,
        f"over={body.get('over_flood_limit_m')} remaining={body.get('remaining_storage_wan_m3')}",
    )

    res = client.get(
        "/api/twin/context",
        params={"site_id": site_id, "hours": 48, "points": 240},
        headers=admin,
    )
    derived = res.json().get("derived") or {}
    check(
        "S3 孪生上下文给出汛限余量",
        "flood_limit_margin_m" in derived,
        f"margin={derived.get('flood_limit_margin_m')} rain_capacity={derived.get('rain_capacity_mm')}",
    )

    # ---------- 阶段 4：预警触发与叫应 ----------
    alarms = client.get("/api/alarms", params={"site_id": site_id, "status": "open"}, headers=admin).json()
    check("S4 超汛限预警已产生", bool(alarms), f"count={len(alarms)}")
    level1 = [item for item in alarms if item.get("level") == 1]
    check("S4 存在 1 级预警", bool(level1), f"levels={[item.get('level') for item in alarms]}")
    alarm_id = (level1 or alarms)[0]["id"] if alarms else None

    stats = client.get("/api/alarms/stats", params={"site_id": site_id}, headers=admin).json()
    check("S4 预警统计可用", (stats.get("open_alarms") or 0) > 0, f"open={stats.get('open_alarms')}")

    if alarm_id:
        res = client.post(f"/api/alarms/{alarm_id}/ack", headers=manager)
        check(
            "S4 值班员确认预警",
            res.status_code == 200 and res.json().get("status") == "acked",
            f"http={res.status_code}",
        )

    channels = client.get("/api/notifications/channels", headers=admin).json()
    check(
        "S4 通知通道如实返回配置状态",
        "sms" in channels and "voice" in channels,
        f"sms={channels.get('sms', {}).get('configured')} voice={channels.get('voice', {}).get('configured')}",
    )

    duty_before = client.get("/api/duty/summary", params={"site_id": site_id}, headers=admin).json()
    callout_ids = []
    for name, role, phone, channel in (
        ("带班领导", "行政责任人", "13800000001", "phone"),
        ("巡查员", "巡查责任人", "13800000002", "sms"),
        ("技术负责人", "技术责任人", "13800000003", "phone"),
    ):
        res = client.post(
            "/api/duty/callouts",
            headers=inspector,
            json={
                "site_id": site_id,
                "alarm_id": alarm_id,
                "person_name": name,
                "person_role": role,
                "phone": phone,
                "channel": channel,
                "note": "T2 夜间叫应",
            },
        )
        check(f"S4 登记叫应 {name}", res.status_code in (200, 201), f"http={res.status_code}")
        if res.status_code in (200, 201):
            callout_ids.append(res.json()["id"])
    for callout_id, note, method in (
        (callout_ids[0], "已确认预警，安排加密巡查", "电话回拨"),
        (callout_ids[1], "已到坝上", "短信回复"),
    ):
        res = client.post(
            f"/api/duty/callouts/{callout_id}/answer",
            headers=inspector,
            json={"note": note, "answer_method": method},
        )
        check(f"S4 补登应答 #{callout_id}", res.status_code in (200, 201), f"http={res.status_code}")

    duty = client.get("/api/duty/summary", params={"site_id": site_id}, headers=admin).json()
    delta_notified = (duty.get("callout_notified") or 0) - (duty_before.get("callout_notified") or 0)
    delta_answered = (duty.get("callout_answered") or 0) - (duty_before.get("callout_answered") or 0)
    check(
        "S4 叫应率可计算",
        delta_notified == 3
        and delta_answered == 2
        and duty.get("callout_rate") == pytest.approx(2 / 3, abs=1e-3),
        f"delta_notified={delta_notified} delta_answered={delta_answered} rate={duty.get('callout_rate')}",
    )

    if alarm_id:
        res = client.post(f"/api/alarms/{alarm_id}/inspection-task", headers=admin)
        body = res.json()
        check("S4 预警转巡检任务", res.status_code == 200 and body.get("task_id"), f"http={res.status_code}")
        res = client.post(f"/api/alarms/{alarm_id}/inspection-task", headers=admin)
        check(
            "S4 转任务幂等",
            res.status_code == 200 and res.json().get("created") is False,
            f"second_created={res.json().get('created')}",
        )

    # ---------- 阶段 5：决策、开闸与下游通知 ----------
    res = client.post(
        "/api/dispatch/orders",
        headers=manager,
        json={
            "site_id": site_id,
            "title": "T2 暴雨预泄",
            "instruction": "开启溢洪道 1 号闸门至 30%",
            "basis": "T2 验收剧本",
            "target_opening_pct": 30,
            "downstream_notice_required": True,
        },
    )
    order = res.json()
    check(
        "S5 拟制需通知下游的指令",
        res.status_code == 201 and order.get("downstream_notice_required") is True,
        f"http={res.status_code} order={order.get('order_no')}",
    )
    order_id = order.get("id")
    client.post(f"/api/dispatch/orders/{order_id}/issue", headers=manager, json={"note": "T2 下达"})
    res = client.post(
        f"/api/dispatch/orders/{order_id}/acknowledge",
        headers=inspector,
        json={"note": "值班员已收到"},
    )
    check(
        "S5 指令回令",
        res.status_code == 200 and res.json().get("status") == "acknowledged",
        f"http={res.status_code}",
    )

    gates = client.get("/api/ops/gate", params={"site_id": site_id}, headers=admin).json().get("gates") or []
    gate_id = gates[0]["id"] if gates else None
    ticket = {
        "site_id": site_id,
        "station_id": gate_id,
        "dispatch_order_id": order_id,
        "operation_type": "open",
        "target_opening_pct": 30,
        "monitor": "监护人",
        "reason": "T2 预泄",
    }
    res = client.post("/api/ops/gate/operations", headers=inspector, json=ticket)
    check(
        "S5 未通知下游时开票被拦",
        res.status_code == 409,
        f"http={res.status_code} detail={res.json().get('detail')}",
    )

    target = client.post(
        "/api/dam-break/targets",
        headers=admin,
        json={
            "site_id": site_id,
            "name": "下游沿河村",
            "kind": "village",
            "population": 320,
            "distance_km": 2.0,
            "note": "T2 验收下游对象",
        },
    )
    check("S5 下游对象可登记", target.status_code == 201, f"http={target.status_code}")
    target_id = target.json().get("id")

    res = client.post(
        f"/api/dispatch/orders/{order_id}/notices",
        headers=inspector,
        json={
            "target_id": target_id,
            "channel": "phone",
            "contact": "13900000000",
            "acknowledged": True,
            "note": "T2 已通知沿河村",
        },
    )
    check(
        "S5 登记下游通知",
        res.status_code == 201,
        f"http={res.status_code} target={res.json().get('target_name')}",
    )

    res = client.post("/api/ops/gate/operations", headers=inspector, json=ticket)
    operation = res.json()
    check(
        "S5 通知后可开票",
        res.status_code == 201,
        f"http={res.status_code} op={operation.get('op_no')} status={operation.get('status')}",
    )
    operation_id = operation.get("id")

    res = client.post(
        f"/api/ops/gate/operations/{operation_id}/approve",
        headers=admin,
        json={"note": "同意"},
    )
    check(
        "S5 操作票批准",
        res.status_code == 200 and res.json().get("status") == "approved",
        f"http={res.status_code}",
    )
    res = client.post(
        f"/api/ops/gate/operations/{operation_id}/execute",
        headers=inspector,
        json={
            "after_opening_pct": 30.5,
            "monitor": "监护人",
            "exec_started_at": (base - timedelta(minutes=8)).isoformat(),
            "exec_finished_at": base.isoformat(),
            "level_up_before": 185.68,
            "level_up_after": 185.42,
            "level_down_before": 176.2,
            "level_down_after": 176.4,
            "flow_regime": "steady",
            "device_before": "normal",
            "device_after": "normal",
            "abnormal": "",
            "measures": "",
            "checklist": ["power", "standby", "path", "limit"],
            "signature": "值班员",
            "note": "T2 执行完毕",
        },
    )
    check(
        "S5 操作票执行留痕",
        res.status_code == 200 and res.json().get("status") == "executed",
        f"http={res.status_code} after={res.json().get('after_opening_pct')}",
    )
    res = client.post(
        f"/api/dispatch/orders/{order_id}/close",
        headers=manager,
        json={"feedback": "实际开度 30.5%，库水位回落至 185.42m，下游河道无异常"},
    )
    check(
        "S5 指令关闭并留复盘",
        res.status_code == 200 and res.json().get("status") == "closed",
        f"http={res.status_code}",
    )
    res = client.get("/api/ops/gate/ledger", params={"site_id": site_id}, headers=admin)
    check("S5 闸门台账可查当月操作", res.status_code == 200, f"http={res.status_code}")

    # ---------- 阶段 6：洪峰应急响应 ----------
    res = client.post(
        "/api/emergency/events",
        headers=manager,
        json={
            "site_id": site_id,
            "title": "T2 暴雨洪水应急响应",
            "event_type": "flood",
            "level": "III",
            "source": "alarm",
            "alarm_id": alarm_id,
            "command_lead": "王强",
            "measures": "加密巡查、预泄腾库、通知下游沿河村庄",
        },
    )
    event = res.json()
    check(
        "S6 启动应急事件",
        res.status_code in (200, 201),
        f"http={res.status_code} event={event.get('id')} level={event.get('level')}",
    )
    event_id = event.get("id")
    res = client.patch(
        f"/api/emergency/events/{event_id}",
        headers=manager,
        json={"measures": "加密巡查至每 1 小时一次；坝脚渗水浑浊，已安排研判；已报县防指"},
    )
    check("S6 追加处置措施", res.status_code == 200, f"http={res.status_code}")
    res = client.post(
        "/api/emergency/events",
        headers=manager,
        json={"site_id": site_id, "title": "非法级别", "event_type": "flood", "level": "V"},
    )
    check("S6 非法级别被拒", res.status_code == 422, f"http={res.status_code}")

    # ---------- 阶段 7：回落闭环 ----------
    res = client.post(
        f"/api/alarms/{alarm_id}/close",
        headers=manager,
        json={"note": "水位回落，现场巡查正常"},
    )
    check(
        "S7 预警关闭留痕",
        res.status_code == 200 and res.json().get("status") == "closed" and res.json().get("close_note"),
        f"http={res.status_code}",
    )
    res = client.post(f"/api/emergency/events/{event_id}/close", headers=manager, json={"review": ""})
    check("S7 复盘为空被拒", res.status_code == 422, f"http={res.status_code}")
    res = client.post(
        f"/api/emergency/events/{event_id}/close",
        headers=manager,
        json={"review": "响应及时；问题：离线巡检队列未演练"},
    )
    check(
        "S7 响应结束并留复盘",
        res.status_code == 200 and res.json().get("status") == "closed",
        f"http={res.status_code}",
    )
    stats = client.get("/api/alarms/stats", params={"site_id": site_id}, headers=admin).json()
    check(
        "S7 统计随之更新",
        (stats.get("closed_alarms") or 0) > 0,
        f"open={stats.get('open_alarms')} closed={stats.get('closed_alarms')}",
    )

    # ---------- 阶段 8：复盘与可追溯 ----------
    for label, moment in (
        ("降雨时段", base - timedelta(hours=2)),
        ("当前", base),
    ):
        res = client.get(
            "/api/gis/state",
            params={"site_id": site_id, "at": moment.isoformat(), "window_hours": 6},
            headers=admin,
        )
        body = res.json()
        found = sum(1 for item in body.get("stations") or [] if item.get("found"))
        check(
            f"S8 一张图历史回放（{label}）",
            res.status_code == 200,
            f"found={found}/{len(body.get('stations') or [])}",
        )

    res = client.get("/api/reports/briefing.html", params={"site_id": site_id, "hours": 24}, headers=admin)
    check(
        "S8 值班一页纸生成",
        res.status_code == 200 and "html" in res.text.lower()[:200],
        f"bytes={len(res.text)}",
    )

    res = client.get(
        "/api/measurements",
        params={"station_id": water_station, "metric": "water_level", "limit": 200},
        headers=admin,
    )
    check(
        "S8 水位过程线含本次观测",
        any(abs(row["value"] - 185.18) < 0.001 for row in res.json()),
        f"http={res.status_code}",
    )
    notices = client.get(f"/api/dispatch/orders/{order_id}/notices", headers=admin).json()
    check("S8 复盘可查到下游通知", len(notices) >= 1, f"notices={len(notices)}")

    assert not failures, "T2 剧本断言失败：\n" + "\n".join(failures)
