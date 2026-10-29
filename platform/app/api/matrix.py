"""现代化水库运行管理矩阵视图。

按「四全管理、四制（治）体系、四预措施、四管工作、六项机制」组织现有数据，
未接入的能力明确标记 gap，不把演示值冒充为已建成能力。
"""

from __future__ import annotations

from collections import Counter, defaultdict
from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..config import platform_now
from ..services import notifications, station_status
from ..db import get_db
from ..models import (
    Alarm,
    AlarmRule,
    Asset,
    DikeSegment,
    EmergencyResource,
    Hazard,
    InspectionTask,
    KnowledgeDoc,
    MaintenanceOrder,
    ManagementRecord,
    Measurement,
    RiskSource,
    SafetyAppraisal,
    Site,
    Station,
    User,
)
from ..security import ensure_site_access, get_current_user

router = APIRouter(prefix="/api/matrix", tags=["matrix"])

RESPONSIBILITY_LABELS = {
    "government": "政府责任人",
    "department": "主管部门责任人",
    "management": "管理单位责任人",
    "patrol": "巡查责任人",
}

SYSTEM_NAMES = [
    "水库调度规程",
    "防汛应急预案",
    "大坝安全管理应急预案",
    "巡视检查制度",
    "维修养护制度",
    "值班值守制度",
]


def _card(label: str, value, note: str = "", status: str = "ok") -> dict:
    return {"label": label, "value": value, "note": note, "status": status}


@router.get("/overview")
def overview(
    site_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    site = db.get(Site, site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    ensure_site_access(user, site_id)

    stations = db.scalars(select(Station).where(Station.site_id == site_id)).all()
    alarms = db.scalars(
        select(Alarm).where(Alarm.site_id == site_id, Alarm.status.in_(["open", "acked"]))
    ).all()
    hazards = db.scalars(select(Hazard).where(Hazard.site_id == site_id)).all()
    tasks = db.scalars(select(InspectionTask).where(InspectionTask.site_id == site_id)).all()
    records = db.scalars(select(ManagementRecord).where(ManagementRecord.site_id == site_id)).all()
    dikes = db.scalars(select(DikeSegment).where(DikeSegment.site_id == site_id)).all()
    risk_sources = db.scalars(select(RiskSource).where(RiskSource.site_id == site_id)).all()
    resources = db.scalars(select(EmergencyResource).where(EmergencyResource.site_id == site_id)).all()
    orders = db.scalars(select(MaintenanceOrder).where(MaintenanceOrder.site_id == site_id)).all()
    assets = db.scalars(select(Asset).where(Asset.site_id == site_id)).all()
    appraisals = db.scalars(select(SafetyAppraisal).where(SafetyAppraisal.site_id == site_id)).all()
    knowledge_docs = db.scalars(
        select(KnowledgeDoc).where(
            (KnowledgeDoc.site_id == site_id) | (KnowledgeDoc.site_id.is_(None))
        )
    ).all()
    by_category: dict[str, list[ManagementRecord]] = defaultdict(list)
    for record in records:
        by_category[record.category].append(record)
    training_count = len(by_category.get("training", []))
    funding_count = len(by_category.get("funding", []))
    plan_count = len(by_category.get("plan", []))
    drill_count = len(by_category.get("drill", []))
    review_count = len(by_category.get("review", []))
    # 演示文档不算正式制度/预案，避免把演示内容冒充为已归档文本
    knowledge_formal = [
        doc for doc in knowledge_docs if "演示" not in (doc.source or "") and "演示" not in doc.title
    ]
    knowledge_plan = [doc for doc in knowledge_formal if doc.category == "plan"]

    risk_open = [source for source in risk_sources if source.status != "closed"]
    risk_major = [source for source in risk_open if source.risk_level == "major"]
    risk_high = [source for source in risk_open if source.risk_level == "high"]
    risk_controlled = [source for source in risk_sources if source.status in {"controlled", "closed"}]
    teams = [item for item in resources if item.category == "team"]
    materials = [item for item in resources if item.category == "material"]
    resource_shortage = [item for item in resources if item.status in {"shortage", "expired", "unavailable"}]
    dike_high = [segment for segment in dikes if segment.risk_level in {"high", "major"}]
    dike_overdue = [
        segment for segment in dikes if segment.next_inspection_at and segment.next_inspection_at < platform_now()
    ]
    maintenance_overdue = [
        order for order in orders if order.status != "done" and order.planned_at and order.planned_at < platform_now()
    ]
    asset_fault = [asset for asset in assets if asset.status in {"fault", "maintenance"}]
    asset_due = [
        asset for asset in assets if asset.status != "retired" and asset.next_check_at and asset.next_check_at < platform_now()
    ]
    appraisal_expiring = [
        appraisal
        for appraisal in appraisals
        if appraisal.valid_until and appraisal.valid_until < (platform_now() + timedelta(days=90)).date()
    ]
    video_assets = [asset for asset in assets if asset.category == "video"]
    rule_count = db.scalar(
        select(func.count(AlarmRule.id)).where(AlarmRule.site_id == site_id)
    ) or 0
    notify_ready = notifications.alarm_channel_configured()
    if rule_count == 0:
        warn_status, warn_note = "gap", "未登记预警规则；阈值、四级与叫应都无从触发"
    elif not notify_ready:
        warn_status, warn_note = "partial", "规则与四级已建；Webhook/短信/语音均未配置，叫应仍靠人工"
    else:
        warn_status, warn_note = "ok", "阈值、四级、确认/关闭已实现，至少一个自动通知通道已配置"

    now = platform_now()
    cutoff = now - timedelta(hours=24)
    measurement_24h = db.scalar(
        select(func.count(Measurement.id)).where(
            Measurement.site_id == site_id, Measurement.ts >= cutoff
        )
    ) or 0
    data_first = db.scalar(select(func.min(Measurement.ts)).where(Measurement.site_id == site_id))
    data_last = db.scalar(select(func.max(Measurement.ts)).where(Measurement.site_id == site_id))

    online, station_total, online_rate_value = station_status.online_counts(stations)
    online_rate = online_rate_value if online_rate_value is not None else 0.0
    if not stations:
        weather_status = "gap"
    elif online_rate >= 0.95:
        weather_status = "ok"
    elif online_rate > 0:
        weather_status = "partial"
    else:
        weather_status = "gap"
    type_counts = Counter(station.type for station in stations)
    alarm_by_level = {str(level): 0 for level in (1, 2, 3, 4)}
    for alarm in alarms:
        alarm_by_level[str(alarm.level)] = alarm_by_level.get(str(alarm.level), 0) + 1
    hazard_open = sum(1 for hazard in hazards if hazard.status != "closed")
    hazard_closed = sum(1 for hazard in hazards if hazard.status == "closed")
    inspection_open = sum(1 for task in tasks if task.status in {"pending", "in_progress"})
    inspection_overdue = sum(1 for task in tasks if task.status == "overdue")
    user_count = db.scalar(
        select(func.count(User.id)).where(User.active.is_(True))
    ) or 0

    responsibilities = []
    for key, label in RESPONSIBILITY_LABELS.items():
        person = (site.responsibility or {}).get(key) or {}
        responsibilities.append(
            {
                "key": key,
                "role": label,
                "name": person.get("name", "未登记"),
                "title": person.get("title", ""),
                "phone": person.get("phone", ""),
                "status": "ok" if person.get("name") else "gap",
            }
        )

    systems = []
    for name in SYSTEM_NAMES:
        matches = [
            record
            for record in by_category.get("system", [])
            if record.title.strip() == name or name in record.title
        ]
        if matches:
            record = matches[0]
            status = "ok" if record.status == "registered" else "partial" if record.status == "expired" else "gap"
            note = record.note or ("已登记" if status == "ok" else "已过期")
        else:
            doc = next(
                (item for item in knowledge_formal if name in item.title or item.title in name),
                None,
            )
            if doc is not None:
                status = "partial"
                note = f"知识库已有《{doc.title}》，未完成正式归档"
            else:
                status = "gap"
                note = "平台未存电子文本，需上传或登记"
        systems.append({"name": name, "status": status, "note": note})

    mechanisms = [
        {
            "key": "risk_map",
            "name": "风险一张图",
            "value": f"{len(risk_open)} 项危险源",
            "status": "ok" if risk_open and not risk_major else "partial" if risk_open else "gap",
            "note": f"重大 {len(risk_major)} · 较大 {len(risk_high)}；危险源按位置落图",
        },
        {
            "key": "find",
            "name": "查找机制",
            "value": f"{len(risk_sources)} 项危险源 / {len(hazards)} 项隐患",
            "status": "ok" if risk_sources and hazards else "partial" if risk_sources or hazards else "gap",
            "note": "危险源清单与隐患台账已建立；季度辨识待持续更新",
        },
        {
            "key": "judge",
            "name": "研判机制",
            "value": f"{review_count} 次会商",
            "status": "ok" if review_count and risk_sources else "partial" if risk_sources else "gap",
            "note": "采用 L×C 风险矩阵；复核超期项见风险防控页",
        },
        {
            "key": "warn",
            "name": "预警机制",
            "value": f"{len(alarms)} 条未闭环 · {rule_count} 条规则",
            "status": warn_status,
            "note": warn_note,
        },
        {
            "key": "prevent",
            "name": "防范机制",
            "value": f"{len(risk_controlled)}/{len(risk_sources)} 已管控" if risk_sources else "0 项",
            "status": "ok" if risk_sources and len(risk_controlled) == len(risk_sources) else "partial" if risk_sources else "gap",
            "note": f"隐患销号 {hazard_closed}/{len(hazards)}；措施与监测要求随危险源登记",
        },
        {
            "key": "handle",
            "name": "处置机制",
            "value": f"{len(resources)} 项资源",
            "status": "ok" if resources and not resource_shortage else "partial" if resources else "gap",
            "note": f"队伍 {len(teams)} · 物资 {len(materials)} · 短缺 {len(resource_shortage)}",
        },
        {
            "key": "responsibility",
            "name": "责任机制",
            "value": f"{sum(1 for item in responsibilities if item['status'] == 'ok')}/4 已登记",
            "status": "partial" if any(item["status"] == "ok" for item in responsibilities) else "gap",
            "note": f"四个责任人；堤防分段责任 {len(dikes)} 段；履责考核待建",
        },
    ]

    gaps = []
    if risk_major:
        gaps.append(f"{len(risk_major)} 项重大危险源未降级（六项机制-研判）")
    if not review_count:
        gaps.append("风险研判会商记录未建立（六项机制-研判）")
    if resource_shortage:
        gaps.append(f"{len(resource_shortage)} 项应急资源短缺/失效（六项机制-处置）")
    if dikes and dike_overdue:
        gaps.append(f"{len(dike_overdue)} 段堤防巡查超期")
    if not dikes:
        gaps.append("堤防分段台账未建立（堤防运管）")
    if asset_fault:
        gaps.append(f"{len(asset_fault)} 项工程资产故障/检修中")
    if asset_due:
        gaps.append(f"{len(asset_due)} 项资产检查超期（运维服务）")
    if maintenance_overdue:
        gaps.append(f"{len(maintenance_overdue)} 个管护工单逾期（物业化管护）")
    if appraisal_expiring:
        gaps.append(f"{len(appraisal_expiring)} 项注册登记/安全鉴定临近到期")
    gaps.append("专业洪水预报模型未接入（四预-预报，当前为简化外推）")
    gaps.append("视频通道与 GB28181 未接入（四全-全天候，需摄像头与平台）")
    if not any(item["status"] == "ok" for item in systems):
        gaps.insert(0, "制度电子文本未登记（四制）")
    if not training_count:
        gaps.append("培训考核未建（四制）")
    if not funding_count:
        gaps.append("资金台账未建（四管）")
    if not plan_count and not knowledge_plan:
        gaps.append("预案电子文本未上传（四预-预案）")
    if not drill_count:
        gaps.append("应急演练记录未建（四预-预演）")

    return {
        "site": {
            "id": site.id,
            "code": site.code,
            "name": site.name,
            "region": site.region,
            "reservoir_type": site.reservoir_type,
            "total_capacity": site.total_capacity,
            "flood_limit_level": site.flood_limit_level,
            "crest_elevation": site.crest_elevation,
        },
        "generated_at": now.isoformat(),
        "summary": {
            "station_total": station_total,
            "station_online": online,
            "online_rate": online_rate,
            "measurement_24h": measurement_24h,
            "data_first": data_first.isoformat() if data_first else None,
            "data_last": data_last.isoformat() if data_last else None,
            "alarm_open": len(alarms),
            "alarm_by_level": alarm_by_level,
            "hazard_open": hazard_open,
            "hazard_closed": hazard_closed,
            "inspection_open": inspection_open,
            "inspection_overdue": inspection_overdue,
            "active_users": user_count,
            "dike_segments": len(dikes),
            "dike_high_risk": len(dike_high),
            "risk_sources_open": len(risk_open),
            "risk_major": len(risk_major),
            "emergency_resources": len(resources),
            "maintenance_overdue": len(maintenance_overdue),
            "assets_fault": len(asset_fault),
            "appraisals_expiring": len(appraisal_expiring),
        },
        "siquan": {
            "coverage": _card("全覆盖", f"{online}/{len(stations)} 在线", "测站在线率", "ok" if online == len(stations) and stations else "partial"),
            "elements": _card("全要素", f"{len(type_counts)} 类", "、".join(f"{key}×{value}" for key, value in type_counts.items()), "partial" if len(type_counts) < 6 else "ok"),
            "process": _card("全过程", f"{measurement_24h} 条", "近 24 小时观测", "ok" if measurement_24h else "gap"),
            "all_weather": _card(
                "全天候",
                f"{round(online_rate * 100)}%",
                f"在线率；视频通道登记 {len(video_assets)} 路，GB28181 未接入" if video_assets else "在线率；视频通道未接入",
                weather_status,
            ),
        },
        "sizhi": {
            "responsibilities": responsibilities,
            "systems": systems,
            "training": _card("培训与考核", f"{training_count} 条" if training_count else "未接入", "管理台账已登记" if training_count else "无培训记录/考核台账", "ok" if training_count else "gap"),
        },
        "siyu": {
            "forecast": _card(
                "预报",
                "简化外推",
                "水量平衡 + 面雨量 + 水位流量曲线；非专业洪水预报，不作调度依据",
                "partial",
            ),
            "warning": _card("预警", f"{len(alarms)} 条 · {rule_count} 条规则", warn_note, warn_status),
            "rehearsal": _card(
                "预演",
                f"{drill_count} 条演练" if drill_count else "可做闸门情景预演",
                "演练台账已登记" if drill_count else "无演练记录；可做闸门开度情景预演，结果非调度依据",
                "ok" if drill_count else "partial",
            ),
            "plan": _card(
                "预案",
                f"{plan_count} 条" if plan_count else f"知识库 {len(knowledge_plan)} 篇",
                "预案台账已登记" if plan_count else ("知识库有预案文本，未正式归档" if knowledge_plan else "责任人已登记；预案电子文本未上传"),
                "ok" if plan_count else ("partial" if knowledge_plan else "gap"),
            ),
        },
        "siguan": {
            "project": _card(
                "管好工程",
                f"{len(stations)} 测站 · {len(dikes)} 段堤防",
                f"资产 {len(assets)} 项；水库/测站/堤防台账已建",
                "ok" if stations and dikes else "partial",
            ),
            "resource": _card(
                "管好资源",
                f"{site.total_capacity or '-'} 万m³",
                f"库容/特征水位已登记；应急资源 {len(resources)} 项",
                "ok" if resources and site.total_capacity else "partial" if resources or site.total_capacity else "gap",
            ),
            "fund": _card("管好资金", f"{funding_count} 条" if funding_count else "未接入", "资金台账已登记" if funding_count else "无资金台账", "ok" if funding_count else "gap"),
            "team": _card(
                "管好队伍",
                f"{user_count} 账号 · {len(teams)} 支队伍",
                "角色/权限已建；管护工单与岗位考核" + ("已建" if orders else "未建"),
                "partial",
            ),
        },
        "mechanisms": mechanisms,
        "gaps": gaps,
    }
