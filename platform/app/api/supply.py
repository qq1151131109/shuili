"""兴利调度：年度供水计划、放水台账与生态流量核定。

放水记录由人工登记，平台不根据闸门开度或水位曲线自动补造供水量；
生态流量达标率按出库流量测站实测值统计，没有测站或数据时明确显示无法核定。
"""

from __future__ import annotations

from datetime import datetime, timedelta

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import platform_now, to_platform_naive
from ..db import get_db
from ..models import EcologicalFlowSetting, Measurement, ReleaseRecord, Site, Station, SupplyPlan, User
from ..schemas import (
    EcologicalFlowSettingIn,
    ReleaseRecordCreate,
    ReleaseRecordOut,
    SupplyPlanCreate,
    SupplyPlanOut,
    SupplyPlanUpdate,
)
from ..security import ensure_site_access, get_current_user, require_roles
from ..services.attachments import save_attachment
from ..services.flow import preferred_flow_station

router = APIRouter(prefix="/api/supply", tags=["supply"])

CATEGORIES = {"domestic", "irrigation", "industry", "ecological", "other"}
PURPOSES = CATEGORIES | {"flood"}


def _site(db: Session, user: User, site_id: int) -> Site:
    ensure_site_access(user, site_id)
    site = db.get(Site, site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    return site


def _year(value: int | None) -> int:
    year = value or platform_now().year
    if year < 2000 or year > 2100:
        raise HTTPException(status_code=422, detail="年度不合法")
    return year


@router.get("/plans", response_model=list[SupplyPlanOut])
def list_plans(
    site_id: int,
    plan_year: int | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _site(db, user, site_id)
    stmt = select(SupplyPlan).where(SupplyPlan.site_id == site_id)
    if plan_year is not None:
        stmt = stmt.where(SupplyPlan.plan_year == _year(plan_year))
    return db.scalars(stmt.order_by(SupplyPlan.plan_year.desc(), SupplyPlan.id)).all()


@router.post("/plans", response_model=SupplyPlanOut, status_code=201)
def create_plan(
    payload: SupplyPlanCreate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
):
    _site(db, user, payload.site_id)
    if payload.category not in CATEGORIES:
        raise HTTPException(status_code=422, detail="供水类别不合法")
    if payload.planned_volume_wan_m3 <= 0:
        raise HTTPException(status_code=422, detail="计划供水量必须大于 0")
    existing = db.scalars(
        select(SupplyPlan).where(
            SupplyPlan.site_id == payload.site_id,
            SupplyPlan.plan_year == payload.plan_year,
            SupplyPlan.category == payload.category,
        )
    ).first()
    if existing is not None:
        raise HTTPException(status_code=409, detail="该年度该类别计划已存在，请直接编辑")
    now = platform_now()
    plan = SupplyPlan(**payload.model_dump(), created_at=now, updated_at=now)
    db.add(plan)
    db.commit()
    db.refresh(plan)
    return plan


@router.patch("/plans/{plan_id}", response_model=SupplyPlanOut)
def update_plan(
    plan_id: int,
    payload: SupplyPlanUpdate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
):
    plan = db.get(SupplyPlan, plan_id)
    if plan is None:
        raise HTTPException(status_code=404, detail="供水计划不存在")
    ensure_site_access(user, plan.site_id)
    updates = payload.model_dump(exclude_unset=True)
    for key, value in updates.items():
        setattr(plan, key, value)
    plan.updated_at = platform_now()
    db.commit()
    db.refresh(plan)
    return plan


@router.delete("/plans/{plan_id}")
def delete_plan(
    plan_id: int,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
):
    plan = db.get(SupplyPlan, plan_id)
    if plan is None:
        raise HTTPException(status_code=404, detail="供水计划不存在")
    ensure_site_access(user, plan.site_id)
    db.delete(plan)
    db.commit()
    return {"deleted": plan_id}


@router.get("/releases", response_model=list[ReleaseRecordOut])
def list_releases(
    site_id: int,
    year: int | None = None,
    limit: int = Query(default=200, ge=1, le=500),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _site(db, user, site_id)
    stmt = select(ReleaseRecord).where(ReleaseRecord.site_id == site_id)
    if year is not None:
        selected = _year(year)
        stmt = stmt.where(
            ReleaseRecord.released_at >= datetime(selected, 1, 1),
            ReleaseRecord.released_at < datetime(selected + 1, 1, 1),
        )
    return db.scalars(
        stmt.order_by(ReleaseRecord.released_at.desc(), ReleaseRecord.id.desc()).limit(limit)
    ).all()


def _releases_for_year(db: Session, site_id: int, year: int) -> list[ReleaseRecord]:
    return list(
        db.scalars(
            select(ReleaseRecord).where(
                ReleaseRecord.site_id == site_id,
                ReleaseRecord.released_at >= datetime(year, 1, 1),
                ReleaseRecord.released_at < datetime(year + 1, 1, 1),
            )
        ).all()
    )


@router.post("/releases", response_model=ReleaseRecordOut, status_code=201)
def create_release(
    payload: ReleaseRecordCreate,
    user: User = Depends(require_roles("admin", "manager", "inspector")),
    db: Session = Depends(get_db),
):
    _site(db, user, payload.site_id)
    if payload.purpose not in PURPOSES:
        raise HTTPException(status_code=422, detail="放水用途不合法")
    if payload.volume_wan_m3 <= 0:
        raise HTTPException(status_code=422, detail="放水量必须大于 0")
    if payload.measured and payload.measure_method == "estimate":
        raise HTTPException(status_code=422, detail="已计量记录请选择量水堰、水表、以电折水或流速仪等计量方式")
    if not payload.measured and payload.measure_method != "estimate":
        raise HTTPException(status_code=422, detail="未计量记录请将计量方式设为估算")
    now = platform_now()
    record = ReleaseRecord(
        **payload.model_dump(exclude={"released_at"}),
        released_at=to_platform_naive(payload.released_at) or now,
        recorded_by=user.full_name or user.username,
        created_at=now,
    )
    db.add(record)
    db.commit()
    db.refresh(record)
    return record


@router.delete("/releases/{release_id}")
def delete_release(
    release_id: int,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
):
    record = db.get(ReleaseRecord, release_id)
    if record is None:
        raise HTTPException(status_code=404, detail="放水记录不存在")
    ensure_site_access(user, record.site_id)
    db.delete(record)
    db.commit()
    return {"deleted": release_id}


def _ecological_status(db: Session, site_id: int, days: int) -> dict:
    setting = db.scalars(
        select(EcologicalFlowSetting).where(EcologicalFlowSetting.site_id == site_id)
    ).first()
    station = preferred_flow_station(db, site_id)
    if station is None:
        return {
            "configured": setting is not None,
            "min_flow_m3s": setting.min_flow_m3s if setting else None,
            "station_id": None,
            "station_name": None,
            "latest_flow_m3s": None,
            "latest_ts": None,
            "sample_count": 0,
            "compliant_count": 0,
            "rate": None,
            "data_status": "no_station",
            "note": "未接入出库流量测站，无法核定生态流量；不以闸门开度或水位曲线推算代替实测。",
        }
    latest = db.scalars(
        select(Measurement)
        .where(Measurement.station_id == station.id, Measurement.metric == "flow", Measurement.quality == "ok")
        .order_by(Measurement.ts.desc())
        .limit(1)
    ).first()
    cutoff = platform_now() - timedelta(days=days)
    samples = list(
        db.scalars(
            select(Measurement)
            .where(
                Measurement.station_id == station.id,
                Measurement.metric == "flow",
                Measurement.quality == "ok",
                Measurement.ts >= cutoff,
            )
            .order_by(Measurement.ts)
        ).all()
    )
    min_flow = setting.min_flow_m3s if setting else None
    compliant = sum(1 for item in samples if min_flow is not None and item.value >= min_flow)
    rate = round(compliant / len(samples), 4) if samples and min_flow is not None else None
    if setting is None:
        status = "unset"
        note = "未登记生态流量核定值，暂不能判定达标率；请在生态流量卡片登记批复的最小下泄流量。"
    elif not samples:
        status = "no_data"
        note = f"最近 {days} 天没有有效出库流量观测，暂不能判定达标率。"
    else:
        status = "demo" if (latest and latest.source in {"seed", "demo-refresh", "simulated"}) else "ok"
        note = "按出库流量测站实测值统计；演示数据不代表现场计量结果。" if status == "demo" else "按出库流量测站实测值统计。"
    return {
        "configured": setting is not None,
        "min_flow_m3s": round(min_flow, 3) if min_flow is not None else None,
        "approval_no": setting.approval_no if setting else "",
        "approved_on": setting.approved_on.isoformat() if setting and setting.approved_on else None,
        "file_url": setting.file_url if setting else "",
        "file_name": setting.file_name if setting else "",
        "station_id": station.id,
        "station_name": station.name,
        "latest_flow_m3s": round(latest.value, 3) if latest else None,
        "latest_ts": latest.ts.isoformat() if latest else None,
        "sample_count": len(samples),
        "compliant_count": compliant,
        "rate": rate,
        "data_status": status,
        "note": note,
    }


@router.get("/ecological")
def ecological_status(
    site_id: int,
    days: int = Query(default=7, ge=1, le=30),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _site(db, user, site_id)
    return {**_ecological_status(db, site_id, days), "days": days}


@router.put("/ecological")
def save_ecological_setting(
    site_id: int,
    payload: EcologicalFlowSettingIn,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
):
    _site(db, user, site_id)
    setting = db.scalars(
        select(EcologicalFlowSetting).where(EcologicalFlowSetting.site_id == site_id)
    ).first()
    if setting is None:
        setting = EcologicalFlowSetting(
            site_id=site_id,
            min_flow_m3s=payload.min_flow_m3s,
            approval_no=payload.approval_no,
            approved_on=payload.approved_on,
            note=payload.note,
        )
        db.add(setting)
    else:
        setting.min_flow_m3s = payload.min_flow_m3s
        setting.approval_no = payload.approval_no
        setting.approved_on = payload.approved_on
        setting.note = payload.note
        setting.updated_at = platform_now()
    db.commit()
    return {**_ecological_status(db, site_id, 7), "days": 7}


@router.post("/releases/{release_id}/attachment")
async def upload_release_evidence(
    release_id: int,
    file: UploadFile = File(...),
    user: User = Depends(require_roles("admin", "manager", "inspector")),
    db: Session = Depends(get_db),
):
    record = db.get(ReleaseRecord, release_id)
    if record is None:
        raise HTTPException(status_code=404, detail="放水记录不存在")
    ensure_site_access(user, record.site_id)
    saved = await save_attachment(file, "supply", record.site_id)
    record.evidence_url = saved["url"]
    record.evidence_name = saved["name"]
    db.commit()
    return saved


@router.post("/ecological/attachment")
async def upload_ecological_approval(
    site_id: int,
    file: UploadFile = File(...),
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
):
    _site(db, user, site_id)
    setting = db.scalars(
        select(EcologicalFlowSetting).where(EcologicalFlowSetting.site_id == site_id)
    ).first()
    if setting is None:
        raise HTTPException(status_code=404, detail="请先登记生态流量核定值，再上传批复文件")
    saved = await save_attachment(file, "supply", site_id)
    setting.file_url = saved["url"]
    setting.file_name = saved["name"]
    setting.updated_at = platform_now()
    db.commit()
    return saved


@router.get("/summary")
def summary(
    site_id: int,
    year: int | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _site(db, user, site_id)
    selected = _year(year)
    plans = list(
        db.scalars(
            select(SupplyPlan).where(
                SupplyPlan.site_id == site_id, SupplyPlan.plan_year == selected
            )
        ).all()
    )
    releases = _releases_for_year(db, site_id, selected)
    supply_releases = [item for item in releases if item.purpose != "flood"]
    flood_releases = [item for item in releases if item.purpose == "flood"]
    planned_total = round(sum(item.planned_volume_wan_m3 for item in plans), 2)
    released_total = round(sum(item.volume_wan_m3 for item in supply_releases), 2)
    flood_total = round(sum(item.volume_wan_m3 for item in flood_releases), 2)
    by_category = []
    for category in ["domestic", "irrigation", "industry", "ecological", "other"]:
        planned = round(
            sum(item.planned_volume_wan_m3 for item in plans if item.category == category), 2
        )
        released = round(
            sum(item.volume_wan_m3 for item in supply_releases if item.purpose == category), 2
        )
        by_category.append(
            {
                "category": category,
                "planned_wan_m3": planned,
                "released_wan_m3": released,
                "rate": round(released / planned, 4) if planned else None,
            }
        )
    return {
        "year": selected,
        "plan_count": len(plans),
        "release_count": len(releases),
        "planned_total_wan_m3": planned_total,
        "released_total_wan_m3": released_total,
        "flood_released_wan_m3": flood_total,
        "all_released_wan_m3": round(released_total + flood_total, 2),
        "completion_rate": round(released_total / planned_total, 4) if planned_total else None,
        "unmeasured_releases": sum(1 for item in releases if not item.measured),
        "by_category": by_category,
        "ecological": {**_ecological_status(db, site_id, 7), "days": 7},
        "note": "放水记录为人工登记；完成率只统计生活/灌溉/工业/生态/其他五类供水，洪水弃水单列，不计入供水计划完成率。",
    }
