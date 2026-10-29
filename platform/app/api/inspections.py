from __future__ import annotations

import io
import uuid
from datetime import datetime, timedelta
from pathlib import Path

from fastapi import APIRouter, Depends, File, HTTPException, Query, Response, UploadFile
from PIL import Image
from sqlalchemy import and_, case, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..config import platform_now, settings, to_platform_naive
from ..db import get_db
from ..models import Hazard, InspectionPoint, InspectionRecord, InspectionRoute, InspectionTask, MaintenanceOrder, User
from ..schemas import (
    HazardClose,
    HazardCreate,
    HazardOut,
    HazardUpdate,
    InspectionPointCreate,
    InspectionPointOut,
    InspectionRecordIn,
    InspectionRecordOut,
    InspectionRouteCreate,
    InspectionRouteOut,
    InspectionTaskCreate,
    InspectionTaskOut,
    InspectionTrackPointOut,
)
from ..security import ensure_site_access, get_current_user, require_roles, visible_site_ids
from ..services import inspection_integrity
from ..services.attachments import save_attachment

router = APIRouter(prefix="/api/inspection", tags=["inspection"])


def _task_out(task: InspectionTask, now: datetime | None = None) -> InspectionTaskOut:
    result = InspectionTaskOut.model_validate(task)
    due_at = to_platform_naive(task.due_at)
    if task.status in {"pending", "in_progress"} and due_at and due_at < (now or platform_now()):
        result.status = "overdue"
    return result


@router.get("/points", response_model=list[InspectionPointOut])
def list_points(
    site_id: int | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[InspectionPointOut]:
    stmt = select(InspectionPoint).order_by(InspectionPoint.id)
    if site_id is not None:
        ensure_site_access(user, site_id)
        stmt = stmt.where(InspectionPoint.site_id == site_id)
    else:
        visible = visible_site_ids(user)
        if visible is not None:
            stmt = stmt.where(InspectionPoint.site_id.in_(visible))
    return [InspectionPointOut.model_validate(p) for p in db.scalars(stmt).all()]


@router.get("/tracks", response_model=list[InspectionTrackPointOut])
def list_tracks(
    site_id: int,
    days: int = Query(default=7, ge=1, le=90),
    limit: int = Query(default=2000, ge=1, le=5000),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[InspectionTrackPointOut]:
    """返回水库最近一段时间的带定位巡查记录，供一张图还原现场轨迹。"""
    ensure_site_access(user, site_id)
    since = platform_now() - timedelta(days=days)
    rows = db.execute(
        select(InspectionRecord, InspectionPoint.code, InspectionPoint.name)
        .join(InspectionPoint, InspectionPoint.id == InspectionRecord.point_id)
        .join(InspectionTask, InspectionTask.id == InspectionRecord.task_id)
        .where(
            InspectionTask.site_id == site_id,
            InspectionRecord.recorded_at >= since,
            InspectionRecord.lat.is_not(None),
            InspectionRecord.lon.is_not(None),
        )
        .order_by(InspectionRecord.recorded_at, InspectionRecord.id)
        .limit(limit)
    ).all()
    return [
        InspectionTrackPointOut(
            id=record.id,
            task_id=record.task_id,
            point_id=record.point_id,
            point_code=code,
            point_name=name,
            status=record.status,
            lon=record.lon,
            lat=record.lat,
            recorded_at=record.recorded_at,
            recorded_by=record.recorded_by,
        )
        for record, code, name in rows
    ]


@router.post("/points", response_model=InspectionPointOut, status_code=201)
def create_point(
    payload: InspectionPointCreate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> InspectionPointOut:
    ensure_site_access(user, payload.site_id)
    if db.scalars(
        select(InspectionPoint).where(
            InspectionPoint.site_id == payload.site_id, InspectionPoint.code == payload.code
        )
    ).first():
        raise HTTPException(status_code=409, detail="点位编码已存在")
    point = InspectionPoint(
        **payload.model_dump(),
        qr_token=f"P{payload.site_id}-{payload.code}",
    )
    db.add(point)
    db.commit()
    db.refresh(point)
    return InspectionPointOut.model_validate(point)


@router.get("/points/qr/{token}", response_model=InspectionPointOut)
def resolve_qr(token: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> InspectionPointOut:
    point = db.scalars(select(InspectionPoint).where(InspectionPoint.qr_token == token)).first()
    if point is None:
        raise HTTPException(status_code=404, detail="二维码无效")
    ensure_site_access(user, point.site_id)
    return InspectionPointOut.model_validate(point)


@router.get("/routes", response_model=list[InspectionRouteOut])
def list_routes(
    site_id: int | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[InspectionRouteOut]:
    stmt = select(InspectionRoute).order_by(InspectionRoute.id)
    if site_id is not None:
        ensure_site_access(user, site_id)
        stmt = stmt.where(InspectionRoute.site_id == site_id)
    else:
        visible = visible_site_ids(user)
        if visible is not None:
            stmt = stmt.where(InspectionRoute.site_id.in_(visible))
    return [InspectionRouteOut.model_validate(r) for r in db.scalars(stmt).all()]


@router.post("/routes", response_model=InspectionRouteOut, status_code=201)
def create_route(
    payload: InspectionRouteCreate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> InspectionRouteOut:
    ensure_site_access(user, payload.site_id)
    if not payload.point_ids:
        raise HTTPException(status_code=422, detail="巡检路线至少包含一个点位")
    points = db.scalars(
        select(InspectionPoint).where(
            InspectionPoint.site_id == payload.site_id, InspectionPoint.id.in_(payload.point_ids)
        )
    ).all()
    if len(points) != len(set(payload.point_ids)):
        raise HTTPException(status_code=422, detail="路线包含无效点位")
    route = InspectionRoute(**payload.model_dump())
    db.add(route)
    db.commit()
    db.refresh(route)
    return InspectionRouteOut.model_validate(route)


@router.get("/tasks", response_model=list[InspectionTaskOut])
def list_tasks(
    site_id: int | None = None,
    status: list[str] | None = Query(default=None, description="状态可重复或逗号分隔；active 包含全部未完成任务"),
    mine: bool = False,
    before_id: int | None = Query(default=None, ge=1, description="游标：只返回 id 小于该值的任务"),
    limit: int = Query(default=100, ge=1, le=500),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[InspectionTaskOut]:
    now = platform_now()
    # 先在 SQL 中计算当前状态再筛选/分页，避免未持久化为 overdue 的旧任务漏出结果。
    current_status = case(
        (
            and_(
                InspectionTask.status.in_(["pending", "in_progress"]),
                InspectionTask.due_at < now,
            ),
            "overdue",
        ),
        else_=InspectionTask.status,
    )
    stmt = select(InspectionTask)
    if site_id is not None:
        ensure_site_access(user, site_id)
        stmt = stmt.where(InspectionTask.site_id == site_id)
    else:
        visible = visible_site_ids(user)
        if visible is not None:
            stmt = stmt.where(InspectionTask.site_id.in_(visible))
    if status:
        statuses = {item.strip() for value in status for item in value.split(",") if item.strip()}
        if statuses - {"pending", "in_progress", "overdue", "done", "active"}:
            raise HTTPException(status_code=422, detail="任务状态不合法")
        if "active" in statuses:
            statuses.remove("active")
            statuses.update({"pending", "in_progress", "overdue"})
        if statuses:
            stmt = stmt.where(current_status.in_(statuses))
    if mine:
        stmt = stmt.where(InspectionTask.assignee == user.username)
    if before_id is not None:
        stmt = stmt.where(InspectionTask.id < before_id)
    tasks = db.scalars(stmt.order_by(InspectionTask.id.desc()).limit(limit)).all()
    return [_task_out(task, now) for task in tasks]


@router.get("/tasks/{task_id}", response_model=InspectionTaskOut)
def get_task(
    task_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> InspectionTaskOut:
    task = db.get(InspectionTask, task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="任务不存在")
    ensure_site_access(user, task.site_id)
    return _task_out(task)


@router.post("/tasks", response_model=InspectionTaskOut, status_code=201)
def create_task(
    payload: InspectionTaskCreate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> InspectionTaskOut:
    ensure_site_access(user, payload.site_id)
    route = db.get(InspectionRoute, payload.route_id)
    if route is None or route.site_id != payload.site_id:
        raise HTTPException(status_code=404, detail="巡检路线不存在")
    task = InspectionTask(**payload.model_dump())
    db.add(task)
    db.commit()
    db.refresh(task)
    return _task_out(task)


@router.post("/tasks/{task_id}/start", response_model=InspectionTaskOut)
def start_task(
    task_id: int,
    user: User = Depends(require_roles("admin", "manager", "inspector")),
    db: Session = Depends(get_db),
) -> InspectionTaskOut:
    task = db.get(InspectionTask, task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="任务不存在")
    ensure_site_access(user, task.site_id)
    if task.status == "done":
        raise HTTPException(status_code=409, detail="任务已完成，不能重新开始")
    task.status = "in_progress"
    task.assignee = task.assignee or user.username
    db.commit()
    db.refresh(task)
    return _task_out(task)


@router.post("/tasks/{task_id}/photos")
async def upload_task_photo(
    task_id: int,
    file: UploadFile = File(...),
    user: User = Depends(require_roles("admin", "manager", "inspector")),
    db: Session = Depends(get_db),
) -> dict:
    task = db.get(InspectionTask, task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="任务不存在")
    ensure_site_access(user, task.site_id)
    if file.content_type and not file.content_type.startswith("image/"):
        raise HTTPException(status_code=422, detail="仅支持图片文件")

    max_bytes = max(1, settings.max_upload_mb) * 1024 * 1024
    data = await file.read(max_bytes + 1)
    if len(data) > max_bytes:
        raise HTTPException(status_code=413, detail=f"图片不能超过 {settings.max_upload_mb}MB")
    try:
        probe = Image.open(io.BytesIO(data))
        if probe.width * probe.height > 40_000_000:
            raise HTTPException(status_code=422, detail="图片像素过大")
        probe.verify()
        image = Image.open(io.BytesIO(data))
        image.load()
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=422, detail="无法识别的图片文件") from exc

    # 重新编码会丢掉 EXIF，而「照片拍摄时间与填报时间偏离」这条防作弊判断就靠它，
    # 所以先把 EXIF 读出来再随 JPEG 写回。个别格式没有 EXIF，按无处理。
    exif_bytes = b""
    try:
        exif = image.getexif()
        if exif:
            exif_bytes = exif.tobytes()
    except Exception:  # noqa: BLE001 - EXIF 异常不影响存图
        exif_bytes = b""

    image = image.convert("RGB")
    image.thumbnail((2048, 2048))
    folder = Path(settings.upload_dir) / "inspections" / str(task.site_id)
    folder.mkdir(parents=True, exist_ok=True)
    filename = f"{uuid.uuid4().hex}.jpg"
    target = folder / filename
    image.save(target, "JPEG", quality=85, optimize=True, **({"exif": exif_bytes} if exif_bytes else {}))
    return {
        "url": f"/uploads/inspections/{task.site_id}/{filename}",
        "width": image.width,
        "height": image.height,
        "bytes": target.stat().st_size,
    }


@router.post("/tasks/{task_id}/records", response_model=InspectionRecordOut, status_code=201)
def add_record(
    task_id: int,
    payload: InspectionRecordIn,
    response: Response,
    user: User = Depends(require_roles("admin", "manager", "inspector")),
    db: Session = Depends(get_db),
) -> InspectionRecordOut:
    task = db.get(InspectionTask, task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="任务不存在")
    ensure_site_access(user, task.site_id)
    if payload.client_uuid:
        existing = db.scalars(
            select(InspectionRecord).where(InspectionRecord.client_uuid == payload.client_uuid)
        ).first()
        if existing is not None:
            if existing.task_id != task_id:
                raise HTTPException(status_code=409, detail="离线记录已同步到其他任务")
            response.status_code = 200
            return InspectionRecordOut.model_validate(existing)
    route = db.get(InspectionRoute, task.route_id)
    if route is None or payload.point_id not in (route.point_ids or []):
        raise HTTPException(status_code=422, detail="点位不在该任务路线上")
    if task.status in {"done"}:
        raise HTTPException(status_code=409, detail="任务已完成")
    if payload.status not in {"normal", "abnormal"}:
        raise HTTPException(status_code=422, detail="巡检结果状态不合法")
    if payload.photo_url and not (
        payload.photo_url.startswith("/uploads/")
        or payload.photo_url.startswith("http://")
        or payload.photo_url.startswith("https://")
    ):
        raise HTTPException(status_code=422, detail="照片地址不合法")
    now = platform_now()
    recorded_at = to_platform_naive(payload.recorded_at) or now
    point = db.get(InspectionPoint, payload.point_id)
    previous_row = db.execute(
        select(InspectionRecord.lon, InspectionRecord.lat, InspectionRecord.recorded_at)
        .where(InspectionRecord.task_id == task.id)
        .order_by(InspectionRecord.recorded_at.desc())
        .limit(1)
    ).first()
    is_backfill, flags = inspection_integrity.evaluate(
        recorded_at=recorded_at,
        submitted_at=now,
        point_lon=point.lon if point else None,
        point_lat=point.lat if point else None,
        lon=payload.lon,
        lat=payload.lat,
        photo_url=payload.photo_url,
        previous=tuple(previous_row) if previous_row else None,
    )
    record = InspectionRecord(
        task_id=task.id,
        point_id=payload.point_id,
        status=payload.status,
        note=payload.note,
        photo_url=payload.photo_url,
        lon=payload.lon,
        lat=payload.lat,
        recorded_at=recorded_at,
        submitted_at=now,
        is_backfill=is_backfill,
        flags=flags,
        recorded_by=user.username,
        client_uuid=payload.client_uuid,
    )
    db.add(record)
    if payload.status == "abnormal" and payload.create_hazard:
        db.add(
            Hazard(
                site_id=task.site_id,
                task_id=task.id,
                point_id=payload.point_id,
                title=f"{point.name if point else '巡检点'}异常",
                severity="medium",
                description=payload.note or "巡检发现异常",
                status="open",
            )
        )
    task.status = "in_progress"
    if task.assignee == "":
        task.assignee = user.username
    try:
        db.flush()
    except IntegrityError as exc:
        # 两个离线终端同时同步同一个 client_uuid：预检会同时通过，靠唯一索引兜底。
        # 已落库的那条就是结果，按幂等返回，不要漏成 500。
        db.rollback()
        existing = (
            db.scalars(select(InspectionRecord).where(InspectionRecord.client_uuid == payload.client_uuid)).first()
            if payload.client_uuid
            else None
        )
        if existing is not None:
            response.status_code = 200
            return InspectionRecordOut.model_validate(existing)
        raise HTTPException(status_code=409, detail="巡检记录写入冲突，请重试") from exc

    recorded = {
        r.point_id
        for r in db.scalars(select(InspectionRecord).where(InspectionRecord.task_id == task.id)).all()
    }
    if set(route.point_ids or []).issubset(recorded):
        task.status = "done"
        task.completed_at = platform_now()
    db.commit()
    db.refresh(record)
    return InspectionRecordOut.model_validate(record)


@router.get("/tasks/{task_id}/records", response_model=list[InspectionRecordOut])
def list_records(
    task_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[InspectionRecordOut]:
    task = db.get(InspectionTask, task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="任务不存在")
    ensure_site_access(user, task.site_id)
    records = db.scalars(
        select(InspectionRecord).where(InspectionRecord.task_id == task_id).order_by(InspectionRecord.recorded_at)
    ).all()
    return [InspectionRecordOut.model_validate(r) for r in records]


@router.get("/hazards", response_model=list[HazardOut])
def list_hazards(
    site_id: int | None = None,
    status: str | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[HazardOut]:
    stmt = select(Hazard).order_by(Hazard.created_at.desc())
    if site_id is not None:
        ensure_site_access(user, site_id)
        stmt = stmt.where(Hazard.site_id == site_id)
    else:
        visible = visible_site_ids(user)
        if visible is not None:
            stmt = stmt.where(Hazard.site_id.in_(visible))
    if status:
        stmt = stmt.where(Hazard.status == status)
    return [HazardOut.model_validate(h) for h in db.scalars(stmt).all()]


@router.post("/hazards", response_model=HazardOut, status_code=201)
def create_hazard(
    payload: HazardCreate,
    user: User = Depends(require_roles("admin", "manager", "inspector")),
    db: Session = Depends(get_db),
) -> HazardOut:
    ensure_site_access(user, payload.site_id)
    if payload.task_id is not None:
        task = db.get(InspectionTask, payload.task_id)
        if task is None or task.site_id != payload.site_id:
            raise HTTPException(status_code=422, detail="巡检任务不存在或不属于该水库")
    if payload.point_id is not None:
        point = db.get(InspectionPoint, payload.point_id)
        if point is None or point.site_id != payload.site_id:
            raise HTTPException(status_code=422, detail="巡查点不存在或不属于该水库")
    if payload.severity not in {"low", "medium", "high", "critical"}:
        raise HTTPException(status_code=422, detail="隐患等级不合法")
    hazard = Hazard(**payload.model_dump())
    db.add(hazard)
    db.commit()
    db.refresh(hazard)
    return HazardOut.model_validate(hazard)


@router.patch("/hazards/{hazard_id}", response_model=HazardOut)
def update_hazard(
    hazard_id: int,
    payload: HazardUpdate,
    user: User = Depends(require_roles("admin", "manager", "inspector")),
    db: Session = Depends(get_db),
) -> HazardOut:
    """补登整改责任人、期限和整改措施；已关闭隐患不允许再改。"""
    hazard = db.get(Hazard, hazard_id)
    if hazard is None:
        raise HTTPException(status_code=404, detail="隐患不存在")
    ensure_site_access(user, hazard.site_id)
    if hazard.status == "closed":
        raise HTTPException(status_code=409, detail="隐患已关闭，不能再修改")
    updates = payload.model_dump(exclude_unset=True)
    if "due_at" in updates:
        updates["due_at"] = to_platform_naive(updates["due_at"])
    for key, value in updates.items():
        setattr(hazard, key, value)
    db.commit()
    db.refresh(hazard)
    return HazardOut.model_validate(hazard)


@router.post("/hazards/{hazard_id}/maintenance-order", response_model=HazardOut)
def hazard_to_maintenance_order(
    hazard_id: int,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> HazardOut:
    """把隐患转为管护工单，避免隐患和维修两张皮。"""
    hazard = db.get(Hazard, hazard_id)
    if hazard is None:
        raise HTTPException(status_code=404, detail="隐患不存在")
    ensure_site_access(user, hazard.site_id)
    if hazard.status == "closed":
        raise HTTPException(status_code=409, detail="隐患已关闭，无需再转工单")
    if hazard.maintenance_order_id is not None:
        raise HTTPException(status_code=409, detail="该隐患已关联管护工单")
    now = platform_now()
    order = MaintenanceOrder(
        site_id=hazard.site_id,
        category="repair",
        title=f"隐患整改：{hazard.title}"[:128],
        description=hazard.description or hazard.rectification or hazard.title,
        assignee=hazard.responsible,
        planned_at=hazard.due_at,
        status="pending",
        created_at=now,
    )
    db.add(order)
    db.flush()
    hazard.maintenance_order_id = order.id
    if hazard.status == "open":
        hazard.status = "rectifying"
    db.commit()
    db.refresh(hazard)
    return HazardOut.model_validate(hazard)


@router.post("/hazards/{hazard_id}/evidence")
async def upload_hazard_evidence(
    hazard_id: int,
    file: UploadFile = File(...),
    user: User = Depends(require_roles("admin", "manager", "inspector")),
    db: Session = Depends(get_db),
) -> dict:
    hazard = db.get(Hazard, hazard_id)
    if hazard is None:
        raise HTTPException(status_code=404, detail="隐患不存在")
    ensure_site_access(user, hazard.site_id)
    saved = await save_attachment(file, "inspections", hazard.site_id)
    hazard.evidence_url = saved["url"]
    hazard.evidence_name = saved["name"]
    db.commit()
    return saved


@router.post("/hazards/{hazard_id}/close", response_model=HazardOut)
def close_hazard(
    hazard_id: int,
    payload: HazardClose,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> HazardOut:
    hazard = db.get(Hazard, hazard_id)
    if hazard is None:
        raise HTTPException(status_code=404, detail="隐患不存在")
    ensure_site_access(user, hazard.site_id)
    if hazard.status == "closed":
        raise HTTPException(status_code=409, detail="隐患已关闭，不能重复关闭")
    if not (hazard.rectification or "").strip():
        raise HTTPException(status_code=422, detail="关闭前请先填写整改措施")
    now = platform_now()
    hazard.status = "closed"
    hazard.closed_at = now
    hazard.closed_by = user.full_name or user.username
    hazard.close_note = payload.note
    if payload.evidence_url:
        hazard.evidence_url = payload.evidence_url
        hazard.evidence_name = payload.evidence_name or hazard.evidence_name
    db.commit()
    db.refresh(hazard)
    return HazardOut.model_validate(hazard)
