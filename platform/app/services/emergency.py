"""应急响应汇总：供应急页、值班一页纸共用同一套口径。"""

from __future__ import annotations

from datetime import timedelta

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from ..config import platform_now
from ..models import EmergencyEvent, KnowledgeDoc, ManagementRecord


def summary_for_site(db: Session, site_id: int) -> dict:
    events = db.scalars(select(EmergencyEvent).where(EmergencyEvent.site_id == site_id)).all()
    since = platform_now() - timedelta(days=30)
    active = [item for item in events if item.status == "active"]
    closed_30d = [item for item in events if item.closed_at is not None and item.closed_at >= since]

    plan_records = db.scalars(
        select(ManagementRecord).where(
            ManagementRecord.site_id == site_id, ManagementRecord.category == "plan"
        )
    ).all()
    drill_records = db.scalars(
        select(ManagementRecord).where(
            ManagementRecord.site_id == site_id, ManagementRecord.category == "drill"
        )
    ).all()
    plan_docs = db.scalars(
        select(KnowledgeDoc).where(
            or_(KnowledgeDoc.site_id == site_id, KnowledgeDoc.site_id.is_(None)),
            KnowledgeDoc.category == "plan",
        )
    ).all()
    drill_docs = db.scalars(
        select(KnowledgeDoc).where(
            or_(KnowledgeDoc.site_id == site_id, KnowledgeDoc.site_id.is_(None)),
            KnowledgeDoc.category == "drill",
        )
    ).all()

    plan_count = len(plan_records) + len(plan_docs)
    drill_count = len(drill_records) + len(drill_docs)
    plan_files = sum(1 for item in plan_records if item.file_url) + sum(1 for item in plan_docs if item.file_url)
    drill_files = sum(1 for item in drill_records if item.file_url) + sum(1 for item in drill_docs if item.file_url)
    gaps = []
    if plan_count == 0:
        gaps.append("未登记应急预案，建议在管理台账或知识库上传预案原件")
    elif plan_files == 0:
        gaps.append("应急预案已登记但未上传原件，迎检时无法提供盖章文本")
    if drill_count == 0:
        gaps.append("未登记应急演练，建议补充年度演练记录")
    elif drill_files == 0:
        gaps.append("应急演练已登记但未上传记录原件")
    missing_lead = sum(1 for item in active if not item.command_lead.strip())
    if missing_lead:
        gaps.append(f"{missing_lead} 起进行中的响应未填写指挥人员")
    return {
        "active": active,
        "active_count": len(active),
        "total": len(events),
        "closed_30d": len(closed_30d),
        "plan_count": plan_count,
        "plan_files": plan_files,
        "plan_records": len(plan_records),
        "plan_docs": len(plan_docs),
        "drill_count": drill_count,
        "drill_files": drill_files,
        "drill_records": len(drill_records),
        "drill_docs": len(drill_docs),
        "gaps": gaps,
        "note": "平台只记录响应启动、处置和结束过程；是否启动响应、如何处置由属地政府和防汛指挥机构按权限决定。",
    }
