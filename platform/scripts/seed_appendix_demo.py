#!/usr/bin/env python3
"""补齐专题演示数据：督查、病险、降等报废、白蚁、入侵上报、溃坝下游对象。

只用于演示库，重复运行会跳过已有记录。数据刻意留出未闭环项（逾期问题、
病险整改中、白蚁危害、未处置入侵上报），否则演示里所有流程都是"已完成"。
"""

from __future__ import annotations

import sys
from datetime import date, datetime, timedelta
from pathlib import Path

from sqlalchemy import func, select

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.config import platform_now  # noqa: E402
from app.db import SessionLocal  # noqa: E402
from app.models import (  # noqa: E402
    DamBreakTarget,
    DamDefectRecord,
    DecommissionRequest,
    IntrusionEvent,
    Site,
    SupervisionIssue,
    SupervisionTask,
    TermiteCheck,
    TermitePoint,
)


def _count(db, model, site_id: int) -> int:
    return db.scalar(select(func.count()).select_from(model).where(model.site_id == site_id)) or 0


def seed_supervision(db, site: Site, today: date) -> int:
    if _count(db, SupervisionTask, site.id):
        return 0
    task = SupervisionTask(
        site_id=site.id,
        title="2026 年汛前专项督查",
        kind="special",
        source="县水利局",
        leader="张建国",
        members="李强、王敏",
        planned_on=today - timedelta(days=196),
        started_on=today - timedelta(days=196),
        ended_on=today - timedelta(days=194),
        status="closed",
        summary="现场检查工程、设备与管理台账，共发现问题 3 项，其中 1 项已整改销号。",
        created_by="演示数据",
        created_at=platform_now(),
    )
    db.add(task)
    db.flush()
    issues = [
        dict(
            title="启闭机室应急照明缺失",
            category="equipment",
            severity="major",
            description="启闭机室备用照明灯具损坏，停电时无法操作。",
            status="closed",
            responsible="李强",
            due_on=today - timedelta(days=180),
            rectification="已更换应急照明灯具并完成断电测试，2026-04-20 验收合格。",
            closed_by="演示数据",
            closed_at=platform_now() - timedelta(days=178),
        ),
        dict(
            title="大坝巡查记录缺签字",
            category="archive",
            severity="minor",
            description="2026 年 3 月部分巡查记录只有巡查人签名，缺带班领导复核。",
            status="open",
            responsible="王敏",
            due_on=today - timedelta(days=12),
            rectification="",
        ),
        dict(
            title="溢洪道下游消能设施局部冲刷",
            category="engineering",
            severity="medium",
            description="溢洪道下游右岸护坡存在冲刷坑，需汛后处理。",
            status="rectifying",
            responsible="李强",
            due_on=today + timedelta(days=45),
            rectification="已列入汛后维修计划，正在联系施工队伍。",
        ),
    ]
    for item in issues:
        db.add(SupervisionIssue(site_id=site.id, task_id=task.id, created_at=platform_now(), **item))
    db.add(
        SupervisionTask(
            site_id=site.id,
            title="第三季度运行管理自查",
            kind="self",
            source=site.name,
            leader="陈杰",
            members="王敏",
            planned_on=today - timedelta(days=9),
            started_on=today - timedelta(days=9),
            status="in_progress",
            summary="按运行管理矩阵逐项自查，问题另行登记。",
            created_by="演示数据",
            created_at=platform_now(),
        )
    )
    return 1


def seed_dam_defect(db, site: Site, today: date, *, open_record: bool) -> int:
    if _count(db, DamDefectRecord, site.id):
        return 0
    if open_record:
        record = DamDefectRecord(
            site_id=site.id,
            level="class3",
            identified_on=today - timedelta(days=150),
            defect_types=["seepage", "structure"],
            conclusion="坝体存在渗漏与上游护坡破损，鉴定为三类坝。",
            authority="县水利局",
            document_no="演示鉴〔2026〕2 号",
            restriction="主汛期限水位运行，不得蓄至正常蓄水位；加强渗流与位移观测频次。",
            status="rectifying",
            plan="汛后实施坝体防渗与护坡修复，2026 年底前完成除险加固。",
            note="演示数据：限制运用措施以主管部门批复为准。",
            created_by="演示数据",
        )
    else:
        record = DamDefectRecord(
            site_id=site.id,
            level="class2",
            identified_on=today - timedelta(days=700),
            defect_types=["metal"],
            conclusion="闸门止水老化，评定为二类坝。",
            authority="县水利局",
            document_no="演示鉴〔2024〕5 号",
            restriction="汛前完成止水更换，更换前控制蓄水位。",
            status="closed",
            plan="2024 年汛前完成止水更换并验收。",
            closed_on=today - timedelta(days=640),
            note="演示数据：已除险销号。",
            created_by="演示数据",
        )
    db.add(record)
    return 1


def seed_decommission(db, site: Site, today: date) -> int:
    if _count(db, DecommissionRequest, site.id):
        return 0
    db.add(
        DecommissionRequest(
            site_id=site.id,
            kind="downgrade",
            reason="水库功能调整，灌溉面积大幅减少，拟由中型降为小型。",
            technical_conclusion="经复核库容与任务变化，具备降等条件。",
            authority="市水利局",
            status="submitted",
            note="演示数据：批复后需同步维护水库名录与等级。",
            created_by="演示数据",
            created_at=platform_now(),
            updated_at=platform_now(),
        )
    )
    return 1


def seed_termite(db, site: Site, today: date) -> int:
    if _count(db, TermitePoint, site.id):
        return 0
    # (编号, 名称, 类型, 位置, 装置状态, 危害等级)：危害等级不再混进装置状态
    points = [
        ("BY-01", "坝左端监测桩", "pile", "坝左坝肩", "normal", "moderate"),
        ("BY-02", "上游坝坡监测桩", "pile", "上游坝坡 0+080", "normal", "none"),
        ("BY-03", "下游坝坡诱杀装置", "bait", "下游坝坡 0+120", "normal", "none"),
        ("BY-04", "坝右端监测桩", "pile", "坝右坝肩", "normal", "none"),
        ("BY-05", "溢洪道左侧监测桩", "pile", "溢洪道进口左岸", "normal", "light"),
        ("BY-06", "管理房周边诱杀装置", "bait", "管理房后侧", "offline", "none"),
    ]
    created = []
    for code, name, kind, location, device_status, hazard in points:
        point = TermitePoint(
            site_id=site.id,
            code=code,
            name=name,
            kind=kind,
            location=location,
            installed_on=today - timedelta(days=420),
            device_status=device_status,
            hazard_level=hazard,
            last_checked_on=today - timedelta(days=18),
            note="演示数据",
            created_at=platform_now(),
        )
        db.add(point)
        created.append(point)
    db.flush()
    checks = [
        (created[0], today - timedelta(days=48), "termite", "moderate", "投放诱杀饵剂，30 天后复查。"),
        (created[0], today - timedelta(days=18), "termite", "moderate", "复查仍在活动，继续投药并加密监测。"),
        (created[4], today - timedelta(days=25), "termite", "light", "发现少量泥被，已清理并投放饵剂。"),
    ]
    for point, checked_on, result, severity, action in checks:
        db.add(
            TermiteCheck(
                site_id=site.id,
                point_id=point.id,
                checked_on=checked_on,
                result=result,
                severity=severity,
                action=action,
                note="演示数据",
                recorded_by="演示巡查员",
                created_at=platform_now(),
            )
        )
    return 1


def seed_intrusion(db, site: Site) -> int:
    if _count(db, IntrusionEvent, site.id):
        return 0
    db.add(
        IntrusionEvent(
            site_id=site.id,
            event_type="intrusion",
            occurred_at=platform_now() - timedelta(days=2, hours=3),
            status="open",
            source="manual",
            note="演示数据：巡查发现有人翻越东侧围栏进入坝区，已现场劝离，建议加密巡查。",
            created_at=platform_now(),
        )
    )
    return 1


def seed_dam_break_targets(db, site: Site) -> int:
    if _count(db, DamBreakTarget, site.id):
        return 0
    normal = site.normal_level or 0.0
    targets = [
        ("下游李家村", "village", 0.9, normal - 2.4, 320),
        ("王家畈自然村", "village", 1.8, normal - 1.1, 180),
        ("青山镇中心小学", "school", 2.6, normal + 0.6, 260),
        ("乡道 3 号桥", "bridge", 1.2, normal - 3.2, None),
        ("沿溪公路（右岸段）", "road", 0.5, normal - 3.6, None),
        ("下游农田", "farmland", 3.4, normal - 1.8, None),
    ]
    for name, kind, distance, elevation, population in targets:
        db.add(
            DamBreakTarget(
                site_id=site.id,
                name=name,
                kind=kind,
                distance_km=distance,
                ground_elevation=round(elevation, 2),
                population=population,
                note="演示数据：高程与人口需按实测地形与最新台账核对。",
                created_at=platform_now(),
            )
        )
    return 1


def main() -> None:
    today = platform_now().date()
    with SessionLocal() as db:
        sites = list(db.scalars(select(Site).order_by(Site.id)).all())
        if not sites:
            raise SystemExit("没有水库；请先初始化演示数据。")
        primary = sites[0]
        peers = sites[1:]
        created = 0
        created += seed_supervision(db, primary, today)
        created += seed_dam_defect(db, primary, today, open_record=False)
        created += seed_termite(db, primary, today)
        created += seed_intrusion(db, primary)
        created += seed_dam_break_targets(db, primary)
        # 多库演示：让其中一座兄弟水库处于病险整改中、另一座在办降等，便于演示跨库管理
        for index, peer in enumerate(peers):
            if index == 0:
                created += seed_dam_defect(db, peer, today, open_record=True)
            elif index == 1:
                created += seed_decommission(db, peer, today)
        db.commit()
        print(
            f"已补齐专题演示数据：督查（{primary.name}）、病险、白蚁、入侵上报、溃坝下游对象；"
            f"兄弟水库病险/降等按需写入。本次新增 {created} 组，重复运行会跳过已有记录。"
        )


if __name__ == "__main__":
    main()
