"""六项机制：危险源清单、风险分级、研判会商、应急队伍物资与处置闭环。"""

from __future__ import annotations

from collections import Counter

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..config import platform_now
from ..db import get_db
from ..models import (
    Alarm,
    AlarmRule,
    DisposalRecord,
    EmergencyResource,
    Hazard,
    ManagementRecord,
    RiskSource,
    Site,
    User,
)
from ..schemas import (
    DisposalRecordCreate,
    DisposalRecordOut,
    EmergencyResourceCreate,
    EmergencyResourceOut,
    RiskSourceCreate,
    RiskSourceOut,
)
from ..security import ensure_site_access, get_current_user, require_roles
from ..services import notifications
from ..services.patch import apply_patch

router = APIRouter(prefix="/api/risk", tags=["risk"])

CATEGORIES = {"dam", "dike", "spillway", "outlet", "power", "communication", "fire", "termite", "other"}
STATUSES = {"open", "controlled", "closed"}
RESOURCE_CATEGORIES = {"team", "material"}
RESOURCE_STATUSES = {"ready", "shortage", "expired", "unavailable"}
DISPOSAL_RESULTS = {"ongoing", "resolved", "escalated", "failed"}


def risk_level(likelihood: int, consequence: int) -> str:
    """L×C 风险矩阵：1-4 低、5-9 一般、10-15 较大、16-25 重大。"""
    score = likelihood * consequence
    if score >= 16:
        return "major"
    if score >= 10:
        return "high"
    if score >= 5:
        return "medium"
    return "low"


def _site(db: Session, user: User, site_id: int) -> Site:
    site = db.get(Site, site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    ensure_site_access(user, site_id)
    return site


@router.get("/sources", response_model=list[RiskSourceOut])
def list_sources(
    site_id: int,
    status: str | None = None,
    category: str | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[RiskSourceOut]:
    ensure_site_access(user, site_id)
    stmt = select(RiskSource).where(RiskSource.site_id == site_id)
    if status:
        stmt = stmt.where(RiskSource.status == status)
    if category:
        stmt = stmt.where(RiskSource.category == category)
    rows = db.scalars(stmt.order_by(RiskSource.risk_level, RiskSource.code)).all()
    return [RiskSourceOut.model_validate(row) for row in rows]


@router.post("/sources", response_model=RiskSourceOut, status_code=201)
def create_source(
    payload: RiskSourceCreate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> RiskSourceOut:
    if payload.category not in CATEGORIES:
        raise HTTPException(status_code=422, detail="危险源类别不合法")
    if payload.status not in STATUSES:
        raise HTTPException(status_code=422, detail="危险源状态不合法")
    _site(db, user, payload.site_id)
    exists = db.scalars(
        select(RiskSource).where(
            RiskSource.site_id == payload.site_id, RiskSource.code == payload.code
        )
    ).first()
    if exists:
        raise HTTPException(status_code=409, detail="危险源编码已存在")
    source = RiskSource(
        **payload.model_dump(),
        risk_level=risk_level(payload.likelihood, payload.consequence),
    )
    db.add(source)
    db.commit()
    db.refresh(source)
    return RiskSourceOut.model_validate(source)


@router.patch("/sources/{source_id}", response_model=RiskSourceOut)
def update_source(
    source_id: int,
    payload: dict,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> RiskSourceOut:
    source = db.get(RiskSource, source_id)
    if source is None:
        raise HTTPException(status_code=404, detail="危险源不存在")
    ensure_site_access(user, source.site_id)
    if payload.get("category") and payload["category"] not in CATEGORIES:
        raise HTTPException(status_code=422, detail="危险源类别不合法")
    if payload.get("status") and payload["status"] not in STATUSES:
        raise HTTPException(status_code=422, detail="危险源状态不合法")
    allowed = {
        "name", "category", "location", "hazard_type", "likelihood", "consequence",
        "control_measures", "monitor_measures", "responsible", "phone", "lon", "lat",
        "status", "review_due_at",
    }
    try:
        apply_patch(source, payload, allowed)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if any(key in payload for key in ("likelihood", "consequence")):
        source.risk_level = risk_level(source.likelihood, source.consequence)
    source.updated_at = platform_now()
    db.commit()
    db.refresh(source)
    return RiskSourceOut.model_validate(source)


@router.delete("/sources/{source_id}")
def delete_source(
    source_id: int,
    user: User = Depends(require_roles("admin")),
    db: Session = Depends(get_db),
) -> dict:
    source = db.get(RiskSource, source_id)
    if source is None:
        raise HTTPException(status_code=404, detail="危险源不存在")
    ensure_site_access(user, source.site_id)
    db.delete(source)
    db.commit()
    return {"deleted": source_id}


@router.get("/resources", response_model=list[EmergencyResourceOut])
def list_resources(
    site_id: int,
    category: str | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[EmergencyResourceOut]:
    ensure_site_access(user, site_id)
    stmt = select(EmergencyResource).where(EmergencyResource.site_id == site_id)
    if category:
        stmt = stmt.where(EmergencyResource.category == category)
    rows = db.scalars(stmt.order_by(EmergencyResource.category, EmergencyResource.name)).all()
    return [EmergencyResourceOut.model_validate(row) for row in rows]


@router.post("/resources", response_model=EmergencyResourceOut, status_code=201)
def create_resource(
    payload: EmergencyResourceCreate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> EmergencyResourceOut:
    if payload.category not in RESOURCE_CATEGORIES:
        raise HTTPException(status_code=422, detail="资源类别不合法")
    if payload.status not in RESOURCE_STATUSES:
        raise HTTPException(status_code=422, detail="资源状态不合法")
    _site(db, user, payload.site_id)
    resource = EmergencyResource(**payload.model_dump())
    db.add(resource)
    db.commit()
    db.refresh(resource)
    return EmergencyResourceOut.model_validate(resource)


@router.patch("/resources/{resource_id}", response_model=EmergencyResourceOut)
def update_resource(
    resource_id: int,
    payload: dict,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> EmergencyResourceOut:
    resource = db.get(EmergencyResource, resource_id)
    if resource is None:
        raise HTTPException(status_code=404, detail="应急资源不存在")
    ensure_site_access(user, resource.site_id)
    if payload.get("status") and payload["status"] not in RESOURCE_STATUSES:
        raise HTTPException(status_code=422, detail="资源状态不合法")
    for key in ("name", "quantity", "unit", "location", "contact", "phone", "status", "note"):
        if key in payload:
            setattr(resource, key, payload[key])
    resource.updated_at = platform_now()
    db.commit()
    db.refresh(resource)
    return EmergencyResourceOut.model_validate(resource)


@router.get("/disposals", response_model=list[DisposalRecordOut])
def list_disposals(
    site_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[DisposalRecordOut]:
    ensure_site_access(user, site_id)
    rows = db.scalars(
        select(DisposalRecord)
        .where(DisposalRecord.site_id == site_id)
        .order_by(DisposalRecord.created_at.desc())
    ).all()
    return [DisposalRecordOut.model_validate(row) for row in rows]


@router.post("/disposals", response_model=DisposalRecordOut, status_code=201)
def create_disposal(
    payload: DisposalRecordCreate,
    user: User = Depends(require_roles("admin", "manager", "inspector")),
    db: Session = Depends(get_db),
) -> DisposalRecordOut:
    if payload.result not in DISPOSAL_RESULTS:
        raise HTTPException(status_code=422, detail="处置结果不合法")
    _site(db, user, payload.site_id)
    values = payload.model_dump()
    if values.get("started_at") is None:
        values["started_at"] = platform_now()
    record = DisposalRecord(**values, created_by=user.username)
    db.add(record)
    db.flush()
    if payload.source_type == "risk" and payload.source_id and payload.result in {"resolved", "escalated"}:
        source = db.get(RiskSource, payload.source_id)
        if source and source.site_id == payload.site_id:
            source.status = "controlled" if payload.result == "resolved" else "open"
            source.updated_at = platform_now()
    if payload.source_type == "hazard" and payload.source_id and payload.result == "resolved":
        hazard = db.get(Hazard, payload.source_id)
        if hazard and hazard.site_id == payload.site_id:
            hazard.status = "closed"
            hazard.closed_at = platform_now()
            hazard.close_note = payload.note or "处置闭环"
    db.commit()
    db.refresh(record)
    return DisposalRecordOut.model_validate(record)


@router.get("/board")
def board(
    site_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    site = _site(db, user, site_id)
    sources = db.scalars(select(RiskSource).where(RiskSource.site_id == site_id)).all()
    resources = db.scalars(select(EmergencyResource).where(EmergencyResource.site_id == site_id)).all()
    disposals = db.scalars(select(DisposalRecord).where(DisposalRecord.site_id == site_id)).all()
    hazards = db.scalars(select(Hazard).where(Hazard.site_id == site_id)).all()
    alarms = db.scalars(
        select(Alarm).where(Alarm.site_id == site_id, Alarm.status.in_(["open", "acked"]))
    ).all()
    reviews = db.scalars(
        select(ManagementRecord).where(
            ManagementRecord.site_id == site_id, ManagementRecord.category == "review"
        )
    ).all()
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
    by_level = Counter(source.risk_level for source in sources if source.status != "closed")
    by_category = Counter(source.category for source in sources if source.status != "closed")
    teams = [item for item in resources if item.category == "team"]
    materials = [item for item in resources if item.category == "material"]
    shortage = [item for item in resources if item.status in {"shortage", "expired", "unavailable"}]
    review_overdue = [
        source
        for source in sources
        if source.status != "closed" and source.review_due_at and source.review_due_at < now
    ]
    controlled = [source for source in sources if source.status in {"controlled", "closed"}]
    hazard_closed = [hazard for hazard in hazards if hazard.status == "closed"]
    resolved = [record for record in disposals if record.result == "resolved"]
    ongoing = [record for record in disposals if record.result == "ongoing"]
    responsibilities = site.responsibility or {}

    def card(key: str, name: str, value, status: str, note: str) -> dict:
        return {"key": key, "name": name, "value": value, "status": status, "note": note}

    mechanisms = [
        card(
            "risk_map",
            "风险一张图",
            f"{len(sources)} 项危险源",
            "ok" if sources and by_level.get("major", 0) == 0 else "partial" if sources else "gap",
            f"重大 {by_level.get('major', 0)} · 较大 {by_level.get('high', 0)}；GIS 图层按位置落点",
        ),
        card(
            "find",
            "查找机制",
            f"{len(sources)} 项危险源 / {len(hazards)} 项隐患",
            "ok" if sources and hazards else "partial" if sources or hazards else "gap",
            "危险源清单与隐患台账已建立" if sources or hazards else "尚未录入危险源或隐患",
        ),
        card(
            "judge",
            "研判机制",
            f"{len(reviews)} 次会商",
            "ok" if reviews and sources else "partial" if sources else "gap",
            f"采用 L×C 风险矩阵；{len(review_overdue)} 项复核超期",
        ),
        card(
            "warn",
            "预警机制",
            f"{len(alarms)} 条未闭环 · {rule_count} 条规则",
            warn_status,
            warn_note,
        ),
        card(
            "prevent",
            "防范机制",
            f"{len(controlled)}/{len(sources)} 已管控" if sources else "0 项",
            "ok" if sources and len(controlled) == len(sources) else "partial" if sources else "gap",
            f"隐患销号 {len(hazard_closed)}/{len(hazards)}；措施与监测要求随危险源登记",
        ),
        card(
            "handle",
            "处置机制",
            f"{len(resources)} 项资源 / {len(disposals)} 次处置",
            "ok" if resources and disposals and not shortage else "partial" if resources or disposals else "gap",
            f"队伍 {len(teams)} · 物资 {len(materials)} · 短缺 {len(shortage)} · 进行中 {len(ongoing)}",
        ),
        card(
            "responsibility",
            "责任机制",
            f"{sum(1 for key in ('government', 'department', 'management', 'patrol') if (responsibilities.get(key) or {}).get('name'))}/4 已登记",
            "ok" if all((responsibilities.get(key) or {}).get("name") for key in ("government", "department", "management", "patrol")) else "partial",
            "四个责任人；危险源与堤防分段另有具体责任人",
        ),
    ]

    gaps = []
    if not sources:
        gaps.append("危险源清单未建立（六项机制-查找）")
    if sources and not reviews:
        gaps.append("风险研判会商记录未建立（六项机制-研判）")
    if review_overdue:
        gaps.append(f"{len(review_overdue)} 项危险源复核超期")
    if not teams:
        gaps.append("应急队伍未登记（六项机制-处置）")
    if not materials:
        gaps.append("应急物资未登记（六项机制-处置）")
    if shortage:
        gaps.append(f"{len(shortage)} 项应急资源短缺/失效")
    if by_level.get("major"):
        gaps.append(f"{by_level['major']} 项重大危险源未降级")
    if hazards and len(hazard_closed) < len(hazards):
        gaps.append(f"{len(hazards) - len(hazard_closed)} 项隐患未销号")

    return {
        "site": {"id": site.id, "name": site.name},
        "generated_at": now.isoformat(),
        "summary": {
            "risk_sources": len(sources),
            "by_level": {level: by_level.get(level, 0) for level in ("major", "high", "medium", "low")},
            "by_category": dict(by_category),
            "controlled": len(controlled),
            "review_overdue": len(review_overdue),
            "resources": len(resources),
            "teams": len(teams),
            "materials": len(materials),
            "resource_shortage": len(shortage),
            "disposals": len(disposals),
            "resolved": len(resolved),
            "ongoing": len(ongoing),
            "hazard_open": len(hazards) - len(hazard_closed),
            "reviews": len(reviews),
        },
        "mechanisms": mechanisms,
        "gaps": gaps,
        "risk_model": "风险值 R = 可能性 L × 后果 C；1-4 低、5-9 一般、10-15 较大、16-25 重大",
    }
