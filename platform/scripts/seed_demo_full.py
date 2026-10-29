#!/usr/bin/env python3
"""为演示库补齐跨模块过程数据（只写演示库，可重复运行）。

解决的问题：
- 多库总览里两座兄弟水库只有水位/雨量，切过去全是空表和 0；
- 青山水库的设备流转、接入批次、知识库、管理台账、白蚁检查、入侵告警偏薄；
- 应急资料、督查问题、降等报废等专题在演示站点没有可讲的过程留痕。

数据口径：
- 全部按“今天是演示日”相对生成，重复运行只更新自己的演示行，不新增重复行；
- 外部未接入能力（短信、视频直播、省级上报）仍保持未配置，不伪造成功；
- 病险、降等、督查等专题故意保留 1 项未闭环，用于演示平台如何暴露问题。
"""

from __future__ import annotations

import argparse
import sys
from datetime import date, datetime, time, timedelta
from pathlib import Path

from sqlalchemy import insert, select

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.config import platform_now, settings  # noqa: E402
from app.db import SessionLocal  # noqa: E402
from app.models import (  # noqa: E402
    Alarm,
    AlarmRule,
    Asset,
    AssetEvent,
    AssessmentRun,
    CalloutRecord,
    DamBreakTarget,
    DamDefectRecord,
    DamSection,
    DecommissionRequest,
    DischargeCurve,
    DikeSegment,
    DispatchOrder,
    DispatchPlan,
    DutyShift,
    EcologicalFlowSetting,
    EmergencyEvent,
    EmergencyResource,
    GaugeCalibration,
    GaugeReading,
    Hazard,
    IngestBatch,
    InspectionPoint,
    InspectionRecord,
    InspectionRoute,
    InspectionTask,
    IntrusionEvent,
    KnowledgeDoc,
    MaintenanceOrder,
    ManagementRecord,
    Measurement,
    PlatformCheckPlan,
    PlatformCheckRun,
    ReleaseRecord,
    RiskSource,
    SafetyAppraisal,
    ServiceContract,
    Site,
    SparePart,
    Station,
    StationInstrument,
    SupervisionIssue,
    SupervisionTask,
    SupplyPlan,
    TermiteCheck,
    TermitePoint,
    VideoChannel,
    DisposalRecord,
)

PEERS = {
    "DEMO-LF": {
        "short": "里畈",
        "flood_limit": 120.8,
        "normal": 121.5,
        "crest": 123.6,
        "defect": True,
        "decommission": False,
        "active_event": True,
        "event_title": "台风外围强降雨防汛应急响应",
        "hazard": True,
        "water_code": "DEMO-LF-WL",
        "rain_code": "DEMO-LF-RG",
        "overdue_issue": True,
        "assessment_note": "病险水库整改期，隐患闭环项扣分。",
    },
    "DEMO-ST": {
        "short": "水涛庄",
        "flood_limit": 167.2,
        "normal": 168.0,
        "crest": 171.0,
        "defect": False,
        "decommission": True,
        "active_event": False,
        "event_title": "强降雨过程防汛应急响应",
        "hazard": False,
        "water_code": "DEMO-ST-WL",
        "rain_code": "DEMO-ST-RG",
        "overdue_issue": False,
        "assessment_note": "工程运行正常，降等报废申请在办。",
    },
}


def _ensure(db, model, filters: dict, values: dict):
    """按业务键取一行；不存在就创建。返回 (row, created)。"""
    row = db.scalars(select(model).filter_by(**filters)).first()
    if row is not None:
        for key, value in values.items():
            setattr(row, key, value)
        return row, False
    row = model(**filters, **values)
    db.add(row)
    db.flush()
    return row, True


def _demo_file(category: str, site_code: str, name: str, title: str, body: str) -> tuple[str, str]:
    """写一份演示附件，返回 (同源 URL, 展示文件名)。"""
    root = Path(settings.upload_dir)
    if not root.is_absolute():
        root = Path.cwd() / root
    folder = root / category / site_code
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / name
    path.write_text(body, encoding="utf-8")
    return f"/uploads/{category}/{site_code}/{name}", title


def _site_stations(db, site: Site) -> dict[str, Station]:
    return {row.code: row for row in db.scalars(select(Station).where(Station.site_id == site.id)).all()}


def _ensure_peer_infrastructure(db, site: Site, profile: dict, now: datetime) -> dict[str, Station]:
    """补齐兄弟水库的断面、渗压/位移/闸门/出库测点、预警规则与泄流曲线。

    否则切到兄弟水库时，大坝安全、闸门运行、预警规则、泄流曲线都是“未配置”。
    """
    crest = profile["crest"]
    section, _ = _ensure(
        db,
        DamSection,
        {"site_id": site.id, "code": "DM-0+120"},
        {
            "name": "主坝 0+120 断面",
            "chainage_m": 120.0,
            "crest_elevation": crest,
            "design_phreatic": [
                {"offset_m": 0.0, "elevation": crest - 3.6},
                {"offset_m": 8.0, "elevation": crest - 5.4},
                {"offset_m": 16.0, "elevation": crest - 7.1},
                {"offset_m": 24.0, "elevation": crest - 9.4},
            ],
            "note": "演示断面：高程与设计浸润线为演示值，不是测绘或设计成果。",
        },
    )
    definitions = [
        ("PZ-1", "渗压计 1", "pore_pressure", "kPa", crest - 12.0, 8.0, "振弦式渗压计", 0.0, 350.0, "±0.5%FS"),
        ("PZ-2", "渗压计 2", "pore_pressure", "kPa", crest - 13.0, 16.0, "振弦式渗压计", 0.0, 350.0, "±0.5%FS"),
        ("DSP", "坝顶 GNSS 位移", "displacement", "mm", crest, 0.0, "GNSS 接收机", -50.0, 50.0, "±3mm"),
        ("GATE", "溢洪道闸门开度", "gate", "%", crest - 6.0, None, "闸门开度仪", 0.0, 100.0, "±1%FS"),
        ("Q-OUT", "出库流量站", "flow", "m³/s", crest - 8.0, None, "雷达流量计", 0.0, 200.0, "±5%"),
    ]
    for suffix, name, metric, unit, elevation, offset, model, rmin, rmax, accuracy in definitions:
        code = f"{site.code}-{suffix}"
        _ensure(
            db,
            Station,
            {"site_id": site.id, "code": code},
            {
                "telemetry_code": f"{site.id}{suffix}",
                "name": f"{profile['short']}{name}",
                "type": metric,
                "metric": metric,
                "unit": unit,
                "model": model,
                "manufacturer": "演示厂商",
                "range_min": rmin,
                "range_max": rmax,
                "accuracy": accuracy,
                "expected_interval_minutes": 10,
                "status": "online",
                "last_seen_at": now,
                "install_date": date(2023, 5, 1),
                "lon": site.lon,
                "lat": site.lat,
                "elevation": elevation,
                "section_id": section.id if metric == "pore_pressure" else None,
                "section_offset_m": offset,
            },
        )

    stations = _site_stations(db, site)
    for code in [profile["water_code"], profile["rain_code"], f"{site.code}-GATE"]:
        station = stations.get(code)
        if station is None:
            continue
        _ensure(
            db,
            StationInstrument,
            {"site_id": site.id, "station_id": station.id, "name": f"{station.name} 主机"},
            {
                "model": station.model or "演示型号",
                "serial_no": f"SN-{site.code}-{station.id:03d}",
                "manufacturer": station.manufacturer or "演示厂商",
                "install_date": date(2023, 5, 1),
                "last_calibrated_on": date(2026, 4, 1),
                "calibration_valid_until": date(2027, 4, 1),
                "certificate_no": f"JL-{site.code}-{station.id:03d}",
                "certificate_url": "",
                "status": "normal",
                "note": "演示考证记录。",
            },
        )

    water = stations.get(profile["water_code"])
    if water is not None:
        _ensure(
            db,
            AlarmRule,
            {"site_id": site.id, "name": "水位超汛限"},
            {
                "station_id": water.id,
                "metric": "water_level",
                "operator": "ge",
                "threshold_a": profile["flood_limit"] + 0.2,
                "level": 2,
                "message_template": "{station} 水位 {value}m，已超汛限水位 {threshold}m",
                "cooldown_minutes": 30,
            },
        )
    rain = stations.get(profile["rain_code"])
    if rain is not None:
        _ensure(
            db,
            AlarmRule,
            {"site_id": site.id, "name": "短时强降雨"},
            {
                "station_id": rain.id,
                "metric": "rainfall",
                "operator": "ge",
                "threshold_a": 50.0,
                "level": 2,
                "message_template": "{station} 雨量 {value}mm 超过 50mm 阈值",
                "cooldown_minutes": 60,
            },
        )
    pz = stations.get(f"{site.code}-PZ-1")
    if pz is not None:
        # 里畈是病险整改库：渗压阈值按偏低设置，和“涵管出口渗水偏大”的演示剧情一致
        pz_threshold = 70.0 if site.code == "DEMO-LF" else 110.0
        _ensure(
            db,
            AlarmRule,
            {"site_id": site.id, "name": "渗压异常"},
            {
                "station_id": pz.id,
                "metric": "pore_pressure",
                "operator": "ge",
                "threshold_a": pz_threshold,
                "level": 2,
                "message_template": "{station} 渗压 {value}kPa 超过 {threshold}kPa",
                "cooldown_minutes": 60,
            },
        )

    gate = stations.get(f"{site.code}-GATE")
    if gate is not None and water is not None:
        # 旧版本曾把曲线挂到闸门测站，导致水位—流量推算取不到水位；清掉后按水位站重建
        db.execute(
            DischargeCurve.__table__.delete().where(
                DischargeCurve.site_id == site.id,
                DischargeCurve.name == "闸门开度—流量曲线（演示）",
            )
        )
        _ensure(
            db,
            DischargeCurve,
            {"site_id": site.id, "station_id": water.id},
            {
                "name": "水位—流量关系曲线（演示）",
                "h0": profile["flood_limit"] - 2.0,
                "a": 1.2,
                "b": 1.5,
                "min_level": profile["flood_limit"] - 2.0,
                "max_level": profile["crest"],
                "calibrated": False,
                "note": "演示曲线：未用实测率定，页面按未率定提示。",
                "gate_station_id": gate.id,
                "opening_reference_pct": 100.0,
                "points": [],
            },
        )

    # 新测点回填 7 天观测，否则切站后图表和浸润线是空的
    from app.services.demo_values import value_for

    rows: list[dict] = []
    end = now.replace(second=0, microsecond=0)
    for station in stations.values():
        if station.metric == "video" or station.metric in {"water_level", "water_level_down", "rainfall"}:
            # 水位/雨量已由 refresh_demo 刷过 30 天，这里只补新建的工情与安全测点
            if station.code in {profile["water_code"], profile["rain_code"]}:
                continue
        existing = db.scalar(
            select(Measurement.id).where(Measurement.station_id == station.id).limit(1)
        )
        if existing is not None:
            continue
        for step in range(7 * 24 * 6, 0, -1):
            ts = end - timedelta(minutes=step * 10)
            value = value_for(station.code, ts, last=False, history=True)
            if value is None:
                continue
            rows.append(
                {
                    "site_id": site.id,
                    "station_id": station.id,
                    "metric": station.metric,
                    "ts": ts,
                    "value": value,
                    "quality": "ok",
                    "source": "demo-full",
                }
            )
    for chunk in range(0, len(rows), 5000):
        db.execute(insert(Measurement), rows[chunk : chunk + 5000])
    db.flush()
    return stations


def seed_peer_site(db, site: Site, profile: dict, now: datetime) -> dict:
    today = now.date()
    stations = _ensure_peer_infrastructure(db, site, profile, now)
    water = stations.get(profile["water_code"])
    rain = stations.get(profile["rain_code"])
    flow = stations.get(f"{site.code}-Q-OUT")
    created = {"duty": 0, "inspection": 0, "dispatch": 0, "supply": 0, "ops": 0, "topics": 0}

    # 演示剧情：兄弟水库只保留一条与当前实测一致的未闭环渗压预警。
    # 旧的水位预警条件已不成立，这里按“演示重置”关闭，避免出现“水位已回落、超汛限预警还挂着”。
    pz_station = stations.get(f"{site.code}-PZ-1")
    demo_alarm = None
    if pz_station is not None:
        demo_alarm = db.scalars(
            select(Alarm).where(
                Alarm.site_id == site.id,
                Alarm.station_id == pz_station.id,
                Alarm.metric == "pore_pressure",
            ).order_by(Alarm.id)
        ).first()
    for alarm in db.scalars(
        select(Alarm).where(Alarm.site_id == site.id, Alarm.status.in_(["open", "acked"]))
    ).all():
        if demo_alarm is not None and alarm.id == demo_alarm.id:
            continue
        alarm.status = "closed"
        alarm.closed_at = now
        alarm.closed_by = "演示重置"
        alarm.close_note = "演示数据重建：按当前实测复核，条件已不成立，自动关闭"
    if site.code == "DEMO-LF" and pz_station is not None:
        rule = db.scalars(
            select(AlarmRule).where(AlarmRule.site_id == site.id, AlarmRule.name == "渗压异常")
        ).first()
        values = {
            "rule_id": rule.id if rule is not None else None,
            "level": 2,
            "value": 72.4,
            "message": f"{pz_station.name} 渗压 72.4kPa 超过 70kPa，请核查渗流",
            "status": "open",
            "triggered_at": now - timedelta(hours=5),
            "trigger_kind": "threshold",
            "closed_at": None,
            "closed_by": "",
            "close_note": "",
        }
        if demo_alarm is None:
            db.add(Alarm(site_id=site.id, station_id=pz_station.id, metric="pore_pressure", **values))
        else:
            for key, value in values.items():
                setattr(demo_alarm, key, value)

    # ── 值班与叫应 ────────────────────────────────────────────────
    _, is_new = _ensure(
        db,
        DutyShift,
        {"site_id": site.id, "shift_date": today, "shift_type": "day"},
        {
            "leader": "陈志远" if site.code == "DEMO-LF" else "周敏",
            "leader_phone": "13800000031" if site.code == "DEMO-LF" else "13800000041",
            "members": "值班员 2 人、巡查员 1 人",
            "status": "on_duty",
            "handover_note": "交接水位与闸门状态，设备运行正常。",
            "incoming_note": f"{profile['short']}水库今日有降雨过程，注意巡查。",
            "started_at": datetime.combine(today, time(8, 0)),
            "created_by": "演示数据",
        },
    )
    created["duty"] += int(is_new)
    shift = db.scalars(
        select(DutyShift).where(DutyShift.site_id == site.id, DutyShift.shift_date == today)
    ).first()
    if shift is not None:
        _ensure(
            db,
            CalloutRecord,
            {"site_id": site.id, "person_name": "李明", "person_role": "行政责任人"},
            {
                "alarm_id": None,
                "phone": "13800000032",
                "channel": "manual",
                "notified_at": now - timedelta(minutes=35),
                "answered": True,
                "answered_at": now - timedelta(minutes=28),
                "answer_method": "电话",
                "note": "演示叫应：已电话确认到岗。",
                "recorded_by": "演示数据",
            },
        )
        _ensure(
            db,
            CalloutRecord,
            {"site_id": site.id, "person_name": "王海", "person_role": "技术责任人"},
            {
                "alarm_id": None,
                "phone": "13800000033",
                "channel": "manual",
                "notified_at": now - timedelta(minutes=20),
                "answered": False,
                "answered_at": None,
                "answer_method": "",
                "note": "演示叫应：已通知，尚未应答。",
                "recorded_by": "演示数据",
            },
        )

    # ── 巡检路线、任务与隐患 ─────────────────────────────────────
    points = []
    for index, (code, name, category, lon_off, lat_off) in enumerate(
        [
            ("DAM-TOP", "坝顶巡查点", "dike", 0.0, 0.001),
            ("SPILLWAY", "溢洪道巡查点", "dike", 0.002, -0.001),
            ("OUTLET", "放水涵管巡查点", "slope", -0.002, -0.001),
        ]
    ):
        point, is_new = _ensure(
            db,
            InspectionPoint,
            {"site_id": site.id, "code": code},
            {
                "name": f"{profile['short']}{name}",
                "category": category,
                "lon": (site.lon or 119.8) + lon_off,
                "lat": (site.lat or 30.25) + lat_off,
                "qr_token": f"{site.code}-{code}",
                "hazard_types": ["渗漏", "裂缝", "设备异常"],
                "active": True,
            },
        )
        points.append(point)
        created["inspection"] += int(is_new)
    route, is_new = _ensure(
        db,
        InspectionRoute,
        {"site_id": site.id, "name": "日常巡查路线"},
        {"point_ids": [point.id for point in points], "active": True},
    )
    created["inspection"] += int(is_new)

    for offset in range(6, -1, -1):
        day = today - timedelta(days=offset)
        due = datetime.combine(day, time(10, 0))
        status = "done"
        if profile["overdue_issue"] and offset == 2:
            status = "overdue"
        elif offset == 0:
            status = "pending"
        task, is_new = _ensure(
            db,
            InspectionTask,
            {"site_id": site.id, "notes": f"演示巡检任务 D-{offset}"},
            {
                "route_id": route.id,
                "type": "daily",
                "assignee": "巡查员 张伟",
                "start_at": due - timedelta(hours=2),
                "due_at": due,
                "status": status,
                "completed_at": due - timedelta(minutes=25) if status == "done" else None,
            },
        )
        created["inspection"] += int(is_new)
        if status == "done":
            for point in points[:2]:
                _ensure(
                    db,
                    InspectionRecord,
                    {"task_id": task.id, "point_id": point.id},
                    {
                        "status": "normal",
                        "note": "巡查未见异常。",
                        "photo_url": "",
                        "lon": point.lon,
                        "lat": point.lat,
                        "recorded_at": due - timedelta(minutes=30),
                        "recorded_by": "巡查员 张伟",
                    },
                )

    if profile["hazard"]:
        hazard_point = points[2]
        _ensure(
            db,
            Hazard,
            {"site_id": site.id, "title": "放水涵管出口渗水偏大"},
            {
                "task_id": None,
                "point_id": hazard_point.id,
                "severity": "major",
                "description": "涵管出口明流增大，含少量细颗粒，需持续观测并安排处理。",
                "status": "rectifying",
                "responsible": "工管科 赵磊",
                "due_at": now + timedelta(days=5),
                "rectification": "已布设量水堰观测渗流量，编制封堵方案，落实反滤料。",
                "evidence_url": "",
                "evidence_name": "",
                "created_at": now - timedelta(days=3),
                "closed_at": None,
                "close_note": "",
            },
        )

    # ── 调度与兴利 ───────────────────────────────────────────────
    _ensure(
        db,
        DispatchPlan,
        {"site_id": site.id, "plan_year": today.year, "plan_type": "annual"},
        {
            "title": f"{profile['short']}水库 {today.year} 年度调度运用计划",
            "flood_limit_level": profile["flood_limit"],
            "normal_level": profile["normal"],
            "dead_level": profile["flood_limit"] - 12.0,
            "crest_level": profile["crest"],
            "max_discharge": 60.0,
            "approved_by": "县水利局 王建国",
            "approved_on": today - timedelta(days=20),
            "status": "active",
            "note": "演示数据：批复文号与日期已登记，可演示生效计划校验。",
        },
    )
    _, is_new = _ensure(
        db,
        DispatchOrder,
        {"site_id": site.id, "order_no": f"DD-{site.code}-001"},
        {
            "title": "降低库水位至汛限以下",
            "instruction": "开启溢洪道 1 号闸门，开度 30%，逐步降至汛限水位以下。",
            "basis": "年度调度运用计划 + 当前降雨预报",
            "target_level": profile["flood_limit"] - 0.2,
            "target_opening_pct": 30.0,
            "status": "issued",
            "drafted_by": "值班员 陈志远",
            "issued_by": "水库管理员 刘强",
            "issued_at": now - timedelta(hours=3),
            "acknowledged_by": "",
            "acknowledged_at": None,
            "closed_by": "",
            "closed_at": None,
            "feedback": "",
        },
    )
    created["dispatch"] += int(is_new)

    plan_targets = {"domestic": 120.0, "irrigation": 260.0, "ecological": 80.0}
    for category, volume in plan_targets.items():
        _ensure(
            db,
            SupplyPlan,
            {"site_id": site.id, "plan_year": today.year, "category": category},
            {
                "planned_volume_wan_m3": volume,
                "note": "演示计划：按年度用水计划分解。",
            },
        )
    for index, (purpose, volume, days_ago) in enumerate(
        [("irrigation", 42.0, 12), ("domestic", 18.0, 6), ("ecological", 26.0, 2)]
    ):
        _ensure(
            db,
            ReleaseRecord,
            {"site_id": site.id, "note": f"演示放水记录 R-{index + 1}"},
            {
                "released_at": now - timedelta(days=days_ago),
                "purpose": purpose,
                "target": "灌区/供水厂" if purpose != "ecological" else "下游生态河道",
                "volume_wan_m3": volume,
                "duration_hours": 12,
                "gate_opening_pct": 25.0,
                "measured": True,
                "measure_method": "流量站实测",
                "evidence_url": "",
                "evidence_name": "",
                "recorded_by": "演示数据",
            },
        )
    _ensure(
        db,
        EcologicalFlowSetting,
        {"site_id": site.id},
        {
            "min_flow_m3s": 0.6,
            "station_id": flow.id if flow else None,
            "approval_no": f"临水核〔{today.year}〕{site.id:03d} 号",
            "approved_on": today - timedelta(days=90),
            "file_url": "",
            "file_name": "",
            "note": "演示数据：生态流量核定值。",
        },
    )

    # ── 应急、风险、堤防 ─────────────────────────────────────────
    event, is_new = _ensure(
        db,
        EmergencyEvent,
        {"site_id": site.id, "title": profile["event_title"]},
        {
            "event_type": "flood",
            "level": "III",
            "status": "active" if profile["active_event"] else "closed",
            "source": "manual",
            "alarm_id": None,
            "command_lead": "副镇长 李明",
            "measures": "加密巡查、预泄腾库、通知下游沿河村庄。",
            "started_at": now - timedelta(days=1),
            "started_by": "水库管理员 刘强",
            "closed_at": None if profile["active_event"] else now - timedelta(hours=6),
            "closed_by": "" if profile["active_event"] else "水库管理员 刘强",
            "review": "" if profile["active_event"] else "响应结束，未发生险情，复盘完善叫应名单。",
        },
    )
    created["topics"] += int(is_new)

    for name, category, quantity, unit, location in [
        ("编织袋", "material", 2000, "条", "防汛仓库"),
        ("砂石料", "material", 150, "立方米", "坝下堆场"),
        ("移动泵车", "equipment", 1, "台", "乡镇防汛物资点"),
        ("应急照明", "equipment", 4, "套", "防汛仓库"),
    ]:
        _ensure(
            db,
            EmergencyResource,
            {"site_id": site.id, "name": name},
            {
                "category": category,
                "quantity": quantity,
                "unit": unit,
                "location": location,
                "contact": "赵磊",
                "phone": "13800000034",
                "status": "ready",
                "note": "演示物资台账。",
            },
        )

    for code, name, category, location, hazard_type, likelihood, consequence in [
        ("DAM-01", "坝顶裂缝", "dam", "坝顶 0+060", "裂缝", 4, 3),
        ("SPILL-01", "溢洪道边墙老化", "spillway", "溢洪道左岸", "结构老化", 3, 3),
        ("OUTLET-01", "放水涵管渗漏", "outlet", "涵管出口", "渗漏", 4, 4),
    ]:
        score_level = "major" if likelihood * consequence >= 16 else "high" if likelihood * consequence >= 10 else "medium" if likelihood * consequence >= 5 else "low"
        _ensure(
            db,
            RiskSource,
            {"site_id": site.id, "code": code},
            {
                "name": name,
                "category": category,
                "location": location,
                "hazard_type": hazard_type,
                "likelihood": likelihood,
                "consequence": consequence,
                "risk_level": score_level,
                "control_measures": "列入年度维修计划，汛前完成处理。",
                "monitor_measures": "汛期每周巡查一次，暴雨期间加密观测。",
                "responsible": "工管科 赵磊",
                "phone": "13800000034",
                "lon": site.lon,
                "lat": site.lat,
                "status": "controlled" if code == "SPILL-01" else "open",
                "identified_at": today - timedelta(days=60),
                "review_due_at": now + timedelta(days=30),
            },
        )

    _ensure(
        db,
        DisposalRecord,
        {"site_id": site.id, "title": f"{profile['short']}水库渗漏险情处置"},
        {
            "source_type": "risk",
            "source_id": None,
            "action": "启动应急响应，布设反滤围井，降低库水位。",
            "team": "乡镇抢险队",
            "started_at": now - timedelta(days=3),
            "ended_at": now - timedelta(days=2, hours=4),
            "result": "渗流量回落，险情稳定。",
            "note": "演示处置记录。",
            "created_by": "演示数据",
        },
    )

    for code, name, start, end, length, risk in [
        ("DIKE-01", f"{profile['short']}下游左岸堤防", "0+000", "1+200", 1.2, "medium"),
        ("DIKE-02", f"{profile['short']}下游右岸堤防", "1+200", "2+500", 1.3, "low"),
    ]:
        _ensure(
            db,
            DikeSegment,
            {"site_id": site.id, "code": code},
            {
                "name": name,
                "start_station": start,
                "end_station": end,
                "length_km": length,
                "dike_type": "土堤",
                "grade": "5 级",
                "crest_elevation": profile["crest"] - 4.0,
                "design_level": profile["flood_limit"] - 0.5,
                "risk_level": risk,
                "status": "normal",
                "responsible": "堤防管理员 孙浩",
                "phone": "13800000035",
                "inspection_point_id": None,
                "last_inspection_at": now - timedelta(days=2),
                "next_inspection_at": now + timedelta(days=5),
                "lon": site.lon,
                "lat": site.lat,
                "notes": "演示堤防台账。",
            },
        )

    # ── 运维资产 ─────────────────────────────────────────────────
    for code, name, category, status, model in [
        ("AST-01", "溢洪道启闭机", "gate", "normal", "QPK-2×250"),
        ("AST-02", "坝顶视频球机", "video", "normal", "DS-2DE7"),
        ("AST-03", "备用柴油发电机", "power", "maintenance", "50GF"),
        ("AST-04", "渗流监测采集箱", "communication", "normal", "MCU-16"),
    ]:
        asset, is_new = _ensure(
            db,
            Asset,
            {"site_id": site.id, "code": code},
            {
                "name": name,
                "category": category,
                "model": model,
                "manufacturer": "演示厂商",
                "install_date": today - timedelta(days=400),
                "location": "坝区",
                "status": status,
                "last_check_at": now - timedelta(days=20),
                "next_check_at": now + timedelta(days=70),
                "responsible": "设备管理员 钱峰",
                "phone": "13800000036",
                "stream_url": "",
                "monthly_fee": 0.0,
                "sim_number": "",
                "fee_expires_on": None,
                "doc_name": "",
                "doc_url": "",
                "manual_url": "",
                "notes": "演示资产。",
            },
        )
        created["ops"] += int(is_new)

    generator = db.scalars(select(Asset).where(Asset.site_id == site.id, Asset.code == "AST-03")).first()
    if generator is not None:
        _ensure(
            db,
            AssetEvent,
            {"site_id": site.id, "asset_id": generator.id, "event_type": "repair", "status": "pending"},
            {
                "from_status": "maintenance",
                "to_status": "maintenance",
                "applicant": "设备管理员 钱峰",
                "approver": "",
                "note": "发电机启动困难，申请送修。",
                "approval_note": "",
                "applied_at": now - timedelta(hours=5),
                "approved_at": None,
            },
        )

    for index, (category, title, status) in enumerate(
        [("repair", "启闭机季度保养", "done"), ("inspection", "汛前专项检查", "done"), ("clean", "坝面除草", "pending")]
    ):
        _ensure(
            db,
            MaintenanceOrder,
            {"site_id": site.id, "code": f"WX-{site.code}-{index + 1:02d}"},
            {
                "category": category,
                "title": title,
                "description": "演示工单：按管护合同实施。",
                "assignee": "物业驻场",
                "planned_at": now - timedelta(days=8 - index * 2),
                "responded_at": now - timedelta(days=8 - index * 2, hours=-1),
                "completed_at": now - timedelta(days=8 - index * 2, hours=-3) if status == "done" else None,
                "status": status,
                "score": 90 if status == "done" else None,
                "cost": 1200.0,
                "acceptance_note": "验收合格。" if status == "done" else "",
            },
        )

    _ensure(
        db,
        SafetyAppraisal,
        {"site_id": site.id, "title": f"{profile['short']}水库大坝安全鉴定"},
        {
            "category": "appraisal",
            "organization": "省水利水电勘测设计院",
            "appraisal_date": today - timedelta(days=200),
            "valid_until": today + timedelta(days=1600),
            "conclusion": "一类坝" if not profile["defect"] else "三类坝，需除险加固",
            "issues": "" if not profile["defect"] else "坝体渗漏、溢洪道老化。",
            "file_url": "",
        },
    )

    for name, model, quantity, minimum, unit in [
        ("闸门止水橡皮", "P60", 24, 10, "米"),
        ("雨量筒漏斗", "RG-1", 3, 2, "个"),
        ("蓄电池", "12V 100Ah", 6, 4, "只"),
    ]:
        _ensure(
            db,
            SparePart,
            {"site_id": site.id, "name": name},
            {
                "model": model,
                "quantity": quantity,
                "min_quantity": minimum,
                "unit": unit,
                "location": "防汛仓库",
                "status": "in_stock",
                "note": "演示备件。",
            },
        )

    _ensure(
        db,
        ServiceContract,
        {"site_id": site.id, "provider": "临安水利物业服务中心", "scope": "日常管护与设备维护"},
        {
            "contact": "吴经理",
            "phone": "13800000037",
            "start_date": today - timedelta(days=300),
            "end_date": today + timedelta(days=65),
            "response_hours": 4,
            "status": "active",
            "note": "演示服务合同。",
        },
    )

    check_plan, is_new = _ensure(
        db,
        PlatformCheckPlan,
        {"site_id": site.id, "name": "平台每日巡检"},
        {
            "frequency": "daily",
            "checklist": ["数据到报", "预警状态", "值班在岗", "工单进度"],
            "assignee": "值班员 陈志远",
            "next_run_at": now + timedelta(hours=12),
            "last_run_at": now - timedelta(hours=12),
            "status": "active",
            "note": "演示巡检计划。",
        },
    )
    created["ops"] += int(is_new)
    _ensure(
        db,
        PlatformCheckRun,
        {"plan_id": check_plan.id, "site_id": site.id},
        {
            "run_at": now - timedelta(hours=12),
            "result": "ok",
            "findings": "数据到报正常，预警已处理，值班在岗。",
            "duration_minutes": 12,
            "created_by": "值班员 陈志远",
        },
    )

    # ── 档案、应急资料与专题 ──────────────────────────────────────
    plan_url, plan_name = _demo_file(
        "management",
        site.code,
        f"plan-{site.code}.txt",
        f"{profile['short']}水库防汛应急预案（演示）",
        "演示附件：防汛应急预案目录与响应流程摘要，用于演示资料归档与下载链路。\n",
    )
    drill_url, drill_name = _demo_file(
        "management",
        site.code,
        f"drill-{site.code}.txt",
        f"{profile['short']}水库 {today.year} 年防汛演练记录（演示）",
        "演示附件：演练时间、科目、参演人员与讲评摘要。\n",
    )
    _ensure(
        db,
        ManagementRecord,
        {"site_id": site.id, "title": f"{profile['short']}水库防汛应急预案"},
        {
            "category": "plan",
            "status": "active",
            "occurred_on": today - timedelta(days=120),
            "note": "演示数据：预案已归档并上传原件。",
            "file_url": plan_url,
            "file_name": plan_name,
        },
    )
    _ensure(
        db,
        ManagementRecord,
        {"site_id": site.id, "title": f"{profile['short']}水库防汛演练记录"},
        {
            "category": "drill",
            "status": "done",
            "occurred_on": today - timedelta(days=45),
            "note": "演示数据：演练记录已归档。",
            "file_url": drill_url,
            "file_name": drill_name,
        },
    )
    _ensure(
        db,
        ManagementRecord,
        {"site_id": site.id, "title": f"{profile['short']}水库年度维修养护资金"},
        {
            "category": "funding",
            "status": "done",
            "occurred_on": today - timedelta(days=90),
            "note": f"年度维修养护资金 {profile['short']} 42 万元，已下达。",
            "file_url": "",
            "file_name": "",
        },
    )
    for title, category, content in [
        ("水库调度规程要点", "system", "汛限水位、调度权限、请示报告流程。"),
        ("巡坝查险口诀", "manual", "看、听、摸、测、记五步法。"),
        ("历年险情处置案例", "case", "渗漏、管涌、滑坡三类险情的先期处置。"),
    ]:
        _ensure(
            db,
            KnowledgeDoc,
            {"site_id": site.id, "title": title},
            {
                "category": category,
                "content": content,
                "tags": ["演示", "水库管理"],
                "source": "演示数据",
                "file_url": "",
                "file_name": "",
            },
        )

    if profile["defect"]:
        _ensure(
            db,
            DamDefectRecord,
            {"site_id": site.id, "document_no": f"临水鉴〔{today.year}〕018 号"},
            {
                "level": "三类坝",
                "identified_on": today - timedelta(days=200),
                "defect_types": ["渗漏", "结构老化"],
                "conclusion": "大坝存在坝体渗漏与溢洪道结构老化，判定为三类坝。",
                "authority": "省水利厅",
                "restriction": "汛限水位降低 0.8 m 运行，限制蓄水。",
                "status": "rectifying",
                "plan": "列入年度除险加固计划，汛后开工。",
                "closed_on": None,
                "note": "演示数据：病险认定与限制运用。",
                "created_by": "演示数据",
            },
        )
    if profile["decommission"]:
        _ensure(
            db,
            DecommissionRequest,
            {"site_id": site.id, "note": "演示数据：降等报废申请在办。"},
            {
                "kind": "downgrade",
                "reason": "水库功能调整为以生态补水为主，规模等级需重新核定。",
                "technical_conclusion": "经复核，工程规模由中型调整为小型。",
                "authority": "县水利局",
                "approval_no": "",
                "approved_on": None,
                "status": "submitted",
                "effective_on": None,
                "file_url": "",
                "file_name": "",
                "created_by": "演示数据",
            },
        )

    for code, name, kind, location, hazard, device in [
        ("TM-01", "坝前右岸监测桩", "pile", "坝前右岸", "none", "normal"),
        ("TM-02", "坝后左岸诱饵站", "bait", "坝后左岸", "moderate" if profile["overdue_issue"] else "none", "normal"),
        ("TM-03", "溢洪道旁监测桩", "pile", "溢洪道右侧", "none", "offline"),
    ]:
        point, is_new = _ensure(
            db,
            TermitePoint,
            {"site_id": site.id, "code": code},
            {
                "name": name,
                "kind": kind,
                "location": location,
                "lon": site.lon,
                "lat": site.lat,
                "installed_on": today - timedelta(days=180),
                "device_status": device,
                "hazard_level": hazard,
                "last_checked_on": today - timedelta(days=7),
                "note": "演示白蚁监测点。",
            },
        )
        created["topics"] += int(is_new)
        if code in {"TM-01", "TM-02"}:
            _ensure(
                db,
                TermiteCheck,
                {"site_id": site.id, "point_id": point.id, "note": f"演示检查 {code}"},
                {
                    "checked_on": today - timedelta(days=7),
                    "result": "termite" if hazard != "none" else "normal",
                    "severity": hazard,
                    "action": "投放诱杀饵剂并持续观察。" if hazard != "none" else "未发现白蚁活动。",
                    "photo_url": "",
                    "recorded_by": "巡查员 张伟",
                },
            )

    for note, event_type, status, days_ago, confidence in [
        ("演示入侵：坝顶禁区越界", "cross_line", "open", 1, 0.92),
        ("演示入侵：溢洪道夜间逗留", "loiter", "closed", 9, 0.78),
    ]:
        _ensure(
            db,
            IntrusionEvent,
            {"site_id": site.id, "note": note},
            {
                "channel_id": None,
                "event_type": event_type,
                "occurred_at": now - timedelta(days=days_ago, hours=2),
                "confidence": confidence,
                "snapshot_url": "",
                "status": status,
                "source": "manual",
                "handled_by": "值班员 陈志远" if status == "closed" else "",
                "handled_at": now - timedelta(days=days_ago, hours=1) if status == "closed" else None,
            },
        )

    for name, kind, population, distance, elevation in [
        ("下游沿河村", "village", 860, 1.8, profile["crest"] - 8.0),
        ("中心学校", "school", 420, 2.6, profile["crest"] - 9.5),
        ("乡镇卫生院", "hospital", 160, 3.4, profile["crest"] - 10.2),
    ]:
        _ensure(
            db,
            DamBreakTarget,
            {"site_id": site.id, "name": name},
            {
                "kind": kind,
                "lon": (site.lon or 119.8) + 0.01,
                "lat": (site.lat or 30.25) - 0.01,
                "population": population,
                "distance_km": distance,
                "ground_elevation": elevation,
                "note": "演示对象：仅做高程与距离静态比较，不是洪水演进成果。",
            },
        )

    task, is_new = _ensure(
        db,
        SupervisionTask,
        {"site_id": site.id, "title": f"{today.year} 年汛前运行管理督查"},
        {
            "kind": "superior",
            "source": "县水利局",
            "leader": "督查组 王建国",
            "members": "工管科、防汛办",
            "planned_on": today - timedelta(days=15),
            "started_on": today - timedelta(days=15),
            "ended_on": today - timedelta(days=13),
            "status": "closed",
            "summary": "现场检查工程、设备、值班与档案，发现问题 2 项。",
            "created_by": "演示数据",
        },
    )
    created["topics"] += int(is_new)
    _ensure(
        db,
        SupervisionIssue,
        {"site_id": site.id, "title": "巡查记录填写不规范"},
        {
            "task_id": task.id,
            "category": "archive",
            "severity": "minor",
            "description": "部分巡查记录未填写天气与水位。",
            "status": "closed",
            "responsible": "工管科 赵磊",
            "due_on": today - timedelta(days=5),
            "rectification": "统一记录模板并组织培训。",
            "evidence_url": "",
            "evidence_name": "",
            "closed_by": "督查组 王建国",
            "closed_at": now - timedelta(days=4),
            "created_at": now - timedelta(days=13),
        },
    )
    _ensure(
        db,
        SupervisionIssue,
        {"site_id": site.id, "title": "备用发电机试运行记录缺失"},
        {
            "task_id": task.id,
            "category": "equipment",
            "severity": "major" if profile["overdue_issue"] else "medium",
            "description": "近三个月无发电机试运行记录。",
            "status": "open",
            "responsible": "设备管理员 钱峰",
            "due_on": today - timedelta(days=2) if profile["overdue_issue"] else today + timedelta(days=5),
            "rectification": "",
            "evidence_url": "",
            "evidence_name": "",
            "closed_by": "",
            "closed_at": None,
            "created_at": now - timedelta(days=13),
        },
    )

    # ── 视频水尺 ─────────────────────────────────────────────────
    channel, is_new = _ensure(
        db,
        VideoChannel,
        {"site_id": site.id, "code": f"CH-{site.code}-01"},
        {
            "station_id": water.id if water else None,
            "asset_id": None,
            "name": f"{profile['short']}坝前水尺",
            "source_type": "sample",
            "channel_ref": f"{site.code}-CAM-01",
            "vendor": "演示厂商",
            "model": "演示球机",
            "ptz_supported": True,
            "presets": [{"index": 1, "name": "水尺位"}],
            "status": "online",
            "last_frame_at": now - timedelta(minutes=5),
            "last_error": "",
            "preview_video_path": "",
            "note": "演示通道：样例画面，不是现场直播。",
        },
    )
    created["ops"] += int(is_new)
    if water is not None:
        calibration, _ = _ensure(
            db,
            GaugeCalibration,
            {"site_id": site.id, "station_id": water.id, "channel_id": channel.id, "scene_name": "坝前水尺"},
            {
                "gauge_type": "decimal_e",
                "unit": "m",
                "base_value_m": water.range_min or 100.0,
                "correction_m": 0.0,
                "sensitivity": 1.0,
                "roi": {"x": 0.2, "y": 0.2, "w": 0.3, "h": 0.6},
                "preset_index": 1,
                "status": "validated",
                "calibrated_at": now - timedelta(days=10),
                "calibrated_by": "演示数据",
                "note": "演示标定：比测水位与人工读数一致。",
            },
        )
        db.execute(GaugeReading.__table__.delete().where(
            GaugeReading.site_id == site.id, GaugeReading.source == "demo"
        ))
        for offset in range(3):
            level = (water.range_min or 100.0) + 0.4 + offset * 0.05
            db.add(
                GaugeReading(
                    site_id=site.id,
                    station_id=water.id,
                    channel_id=channel.id,
                    calibration_id=calibration.id,
                    captured_at=now - timedelta(hours=offset * 6 + 1),
                    level_m=round(level, 3),
                    status="estimated",
                    source="demo",
                    method="演示识别",
                    elapsed_ms=420,
                    anchors_count=6,
                    residual_m=0.012,
                    waterline_y=0.55,
                    reason="",
                    image_path="",
                    annotated_path="",
                    review_status="confirmed" if offset else "pending",
                    review_value_m=None,
                    review_note="",
                    reviewed_by="演示数据" if offset else "",
                    reviewed_at=now - timedelta(hours=offset * 6) if offset else None,
                )
            )

    db.commit()

    _seed_assessment_run(db, site, today, profile["assessment_note"])
    db.commit()
    return created


def _seed_assessment_run(db, site: Site, today: date, note: str) -> None:
    """按上一个完整自然月生成一份考核快照，让考核页有历史可比。"""
    from app.services import assessment as assessment_service

    period_end = today.replace(day=1) - timedelta(days=1)
    period_start = period_end.replace(day=1)
    try:
        result = assessment_service.evaluate(db, site, period_start, period_end)
    except Exception:
        return
    if result.get("total_score") is None:
        return
    _ensure(
        db,
        AssessmentRun,
        {"site_id": site.id, "period_start": period_start, "period_end": period_end},
        {
            "total_score": result["total_score"],
            "grade": result["grade"],
            "included_weight": result["included_weight"],
            "item_count": result["item_count"],
            "detail": result["items"],
            "note": note,
            "created_by": "演示数据",
            "created_at": platform_now(),
        },
    )


def supplement_qingshan(db, site: Site, now: datetime) -> dict:
    """青山水库：补设备流转、接入批次、知识库与专题的薄表。"""
    today = now.date()
    created = {"asset_events": 0, "batches": 0, "docs": 0, "topics": 0}
    assets = list(db.scalars(select(Asset).where(Asset.site_id == site.id).order_by(Asset.id)).all())
    if len(assets) >= 2:
        _ensure(
            db,
            AssetEvent,
            {"site_id": site.id, "asset_id": assets[0].id, "event_type": "repair", "status": "approved"},
            {
                "from_status": "normal",
                "to_status": "maintenance",
                "applicant": "设备管理员 钱峰",
                "approver": "水库管理员 刘强",
                "note": "闸门开度仪示值跳动，申请检修。",
                "approval_note": "同意，安排厂家上门。",
                "applied_at": now - timedelta(days=6),
                "approved_at": now - timedelta(days=5),
            },
        )
        _ensure(
            db,
            AssetEvent,
            {"site_id": site.id, "asset_id": assets[1].id, "event_type": "recycle", "status": "approved"},
            {
                "from_status": "in_stock",
                "to_status": "in_stock",
                "applicant": "设备管理员 钱峰",
                "approver": "水库管理员 刘强",
                "note": "备用雨量计领用后回收。",
                "approval_note": "同意入库。",
                "applied_at": now - timedelta(days=18),
                "approved_at": now - timedelta(days=17),
            },
        )

    stations = _site_stations(db, site)
    rain = stations.get("QS-RG")
    if rain is not None:
        for index in range(2):
            _ensure(
                db,
                IngestBatch,
                {"batch_id": f"DEMO-ING-{site.code}-{index + 1:02d}"},
                {
                    "site_id": site.id,
                    "station_id": rain.id,
                    "source": "backfill",
                    "accepted": 120 - index * 8,
                    "duplicates": index * 3,
                    "rejected": 0,
                    "first_ts": now - timedelta(days=3 + index, hours=6),
                    "last_ts": now - timedelta(days=2 + index, hours=6),
                    "created_at": now - timedelta(days=2 + index, hours=5),
                },
            )

    _ensure(
        db,
        ManagementRecord,
        {"site_id": site.id, "title": "青山水库防汛应急预案"},
        {
            "category": "plan",
            "status": "active",
            "occurred_on": today - timedelta(days=150),
            "note": "演示数据：预案已归档并上传原件。",
            "file_url": _demo_file(
                "management", site.code, "plan-QS001.txt", "青山水库防汛应急预案（演示）", "演示附件：预案摘要。\n"
            )[0],
            "file_name": "青山水库防汛应急预案（演示）",
        },
    )
    _ensure(
        db,
        ManagementRecord,
        {"site_id": site.id, "title": "青山水库年度防汛演练"},
        {
            "category": "drill",
            "status": "done",
            "occurred_on": today - timedelta(days=40),
            "note": "演示数据：演练记录已归档。",
            "file_url": _demo_file(
                "management", site.code, "drill-QS001.txt", "青山水库年度防汛演练记录（演示）", "演示附件：演练摘要。\n"
            )[0],
            "file_name": "青山水库年度防汛演练记录（演示）",
        },
    )
    _ensure(
        db,
        ManagementRecord,
        {"site_id": site.id, "title": "青山水库年度维修养护资金"},
        {
            "category": "funding",
            "status": "done",
            "occurred_on": today - timedelta(days=80),
            "note": "年度维修养护资金 58 万元，已下达。",
            "file_url": "",
            "file_name": "",
        },
    )

    for note, event_type, status, days_ago, confidence in [
        ("演示入侵：坝顶禁区越界", "cross_line", "open", 1, 0.93),
        ("演示入侵：管理房周边逗留", "loiter", "closed", 6, 0.81),
    ]:
        _ensure(
            db,
            IntrusionEvent,
            {"site_id": site.id, "note": note},
            {
                "channel_id": None,
                "event_type": event_type,
                "occurred_at": now - timedelta(days=days_ago, hours=3),
                "confidence": confidence,
                "snapshot_url": "",
                "status": status,
                "source": "manual",
                "handled_by": "值班员" if status == "closed" else "",
                "handled_at": now - timedelta(days=days_ago, hours=2) if status == "closed" else None,
            },
        )
    db.commit()
    return created


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--site-id", type=int, help="只处理指定水库；默认处理全部演示水库")
    args = parser.parse_args()

    now = platform_now().replace(second=0, microsecond=0)
    with SessionLocal() as db:
        sites = list(db.scalars(select(Site).order_by(Site.id)).all())
        if args.site_id:
            sites = [site for site in sites if site.id == args.site_id]
        if not sites:
            raise SystemExit("没有可处理的演示水库。")
        for site in sites:
            if site.code == "QS001":
                created = supplement_qingshan(db, site, now)
                print(f"已补齐 {site.name}：设备流转 {created['asset_events']}、接入批次 {created['batches']}、专题 {created['topics']}。")
            elif site.code in PEERS:
                created = seed_peer_site(db, site, PEERS[site.code], now)
                print(
                    f"已补齐 {site.name}：值班 {created['duty']}、巡检 {created['inspection']}、"
                    f"调度 {created['dispatch']}、运维 {created['ops']}、专题 {created['topics']}。"
                )


if __name__ == "__main__":
    main()
