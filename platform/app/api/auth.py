from __future__ import annotations

from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from ..config import platform_now, settings
from ..db import get_db
from ..models import (
    AuditLog,
    Hazard,
    InspectionTask,
    MaintenanceOrder,
    SupervisionIssue,
    User,
)
from ..schemas import (
    LoginRequest,
    PasswordChange,
    PendingWorkOut,
    ReassignWorkIn,
    ReassignWorkOut,
    TokenResponse,
    UserOut,
)
from ..security import (
    create_access_token,
    create_refresh_token,
    create_twin_token,
    create_upload_token,
    decode_token,
    ensure_site_access,
    get_current_user,
    hash_password,
    require_roles,
    user_from_scoped_token,
    validate_password,
    verify_password,
)

router = APIRouter(prefix="/api/auth", tags=["auth"])

ROLES = {"admin", "manager", "inspector", "viewer"}


def _set_session_cookies(response: Response, user: User) -> None:
    common = {
        "httponly": True,
        "samesite": "lax",
        "secure": settings.cookie_secure,
    }
    response.set_cookie(
        "ros_refresh",
        create_refresh_token(user),
        max_age=settings.refresh_token_days * 24 * 3600,
        path="/api/auth",
        **common,
    )
    # 浏览器 <img>/证书链接无法带 Bearer，附件路由读取此 HttpOnly Cookie
    response.set_cookie(
        "ros_upload",
        create_upload_token(user),
        max_age=12 * 3600,
        path="/uploads",
        **common,
    )
    # 非敏感标记：让前端在从未登录时不必发起一次注定 401 的刷新请求。
    response.set_cookie(
        "ros_session",
        "1",
        max_age=settings.refresh_token_days * 24 * 3600,
        path="/",
        httponly=False,
        samesite="lax",
        secure=settings.cookie_secure,
    )


def _clear_session_cookies(response: Response) -> None:
    response.delete_cookie("ros_refresh", path="/api/auth")
    response.delete_cookie("ros_upload", path="/uploads")
    response.delete_cookie("ros_session", path="/")


def _audit(db: Session, username: str, action: str, path: str, code: int, request: Request, detail: str = "") -> None:
    db.add(
        AuditLog(
            username=username,
            action=action,
            method="POST",
            path=path,
            status_code=code,
            object_type="auth",
            object_id=username,
            detail={"reason": detail} if detail else {},
            ip=request.client.host if request.client else "",
        )
    )


@router.post("/login", response_model=TokenResponse)
def login(
    payload: LoginRequest,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
) -> TokenResponse:
    user = db.scalars(select(User).where(User.username == payload.username)).first()
    now = platform_now()
    if user is None or not user.active:
        _audit(db, payload.username, "login_failed", "/api/auth/login", 401, request, "用户不存在或停用")
        db.commit()
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="用户名或密码错误")
    if user.locked_until and user.locked_until > now:
        remaining = max(1, int((user.locked_until - now).total_seconds() // 60) + 1)
        _audit(db, payload.username, "login_locked", "/api/auth/login", 423, request, "账号锁定")
        db.commit()
        raise HTTPException(
            status_code=423,
            detail=f"连续登录失败，账号已锁定，请 {remaining} 分钟后再试",
        )
    if not verify_password(payload.password, user.password_hash):
        user.failed_attempts += 1
        if user.failed_attempts >= settings.login_max_attempts:
            user.locked_until = now + timedelta(minutes=settings.login_lock_minutes)
            user.failed_attempts = 0
            action, code, detail = "login_locked", 423, "连续失败触发锁定"
        else:
            action, code, detail = "login_failed", 401, "密码错误"
        _audit(db, payload.username, action, "/api/auth/login", code, request, detail)
        db.commit()
        if code == 423:
            raise HTTPException(
                status_code=423,
                detail=f"连续登录失败，账号锁定 {settings.login_lock_minutes} 分钟",
            )
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="用户名或密码错误")
    if user.failed_attempts or user.locked_until:
        user.failed_attempts = 0
        user.locked_until = None
        db.commit()
    token = create_access_token(user)
    _set_session_cookies(response, user)
    return TokenResponse(access_token=token, user=UserOut.model_validate(user))


@router.post("/refresh")
def refresh_session(request: Request, response: Response, db: Session = Depends(get_db)) -> dict:
    token = request.cookies.get("ros_refresh")
    if not token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="会话已失效，请重新登录")
    payload = decode_token(token)
    if payload.get("scope") != "refresh":
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="无效凭证")
    user = user_from_scoped_token(token, db, "refresh")
    _set_session_cookies(response, user)
    return {
        "access_token": create_access_token(user),
        "token_type": "bearer",
        "user": UserOut.model_validate(user).model_dump(),
    }


@router.post("/logout")
def logout(response: Response) -> dict:
    _clear_session_cookies(response)
    return {"ok": True}


@router.get("/twin-token")
def twin_token(
    site_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    ensure_site_access(user, site_id)
    return {"token": create_twin_token(user, site_id), "expires_in": 300}


@router.post("/change-password")
def change_password(
    payload: PasswordChange,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    if not verify_password(payload.old_password, user.password_hash):
        raise HTTPException(status_code=400, detail="原密码错误")
    if payload.old_password == payload.new_password:
        raise HTTPException(status_code=422, detail="新密码不能与原密码相同")
    error = validate_password(payload.new_password)
    if error:
        raise HTTPException(status_code=422, detail=error)
    user.password_hash = hash_password(payload.new_password)
    user.password_changed_at = platform_now()
    db.commit()
    return {"changed": True, "message": "密码已修改，其他会话需重新登录"}


@router.post("/users/{user_id}/reset-password")
def reset_password(
    user_id: int,
    payload: dict,
    _: User = Depends(require_roles("admin")),
    db: Session = Depends(get_db),
) -> dict:
    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail="用户不存在")
    new_password = str(payload.get("new_password", ""))
    error = validate_password(new_password)
    if error:
        raise HTTPException(status_code=422, detail=error)
    user.password_hash = hash_password(new_password)
    user.password_changed_at = platform_now()
    user.failed_attempts = 0
    user.locked_until = None
    db.commit()
    return {"reset": True, "username": user.username}


@router.get("/me", response_model=UserOut)
def me(user: User = Depends(get_current_user)) -> UserOut:
    return UserOut.model_validate(user)


@router.get("/users", response_model=list[UserOut])
def list_users(
    _: User = Depends(require_roles("admin")),
    db: Session = Depends(get_db),
) -> list[UserOut]:
    users = db.scalars(select(User).order_by(User.id)).all()
    return [UserOut.model_validate(u) for u in users]


@router.post("/users", response_model=UserOut, status_code=201)
def create_user(
    payload: dict,
    _: User = Depends(require_roles("admin")),
    db: Session = Depends(get_db),
) -> UserOut:
    username = str(payload.get("username", "")).strip()
    password = str(payload.get("password", ""))
    if not username:
        raise HTTPException(status_code=422, detail="用户名必填")
    error = validate_password(password)
    if error:
        raise HTTPException(status_code=422, detail=error)
    if db.scalars(select(User).where(User.username == username)).first():
        raise HTTPException(status_code=409, detail="用户名已存在")
    role = str(payload.get("role", "viewer"))
    if role not in {"admin", "manager", "inspector", "viewer"}:
        raise HTTPException(status_code=422, detail="角色不合法")
    user = User(
        username=username,
        password_hash=hash_password(password),
        full_name=str(payload.get("full_name", "")),
        role=role,
        site_ids=[int(x) for x in payload.get("site_ids", [])],
        active=True,
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return UserOut.model_validate(user)


@router.patch("/users/{user_id}", response_model=UserOut)
def update_user(
    user_id: int,
    payload: dict,
    current: User = Depends(require_roles("admin")),
    db: Session = Depends(get_db),
) -> UserOut:
    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail="用户不存在")
    if "full_name" in payload:
        user.full_name = str(payload["full_name"])[:128]
    if "role" in payload:
        role = str(payload["role"])
        if role not in ROLES:
            raise HTTPException(status_code=422, detail="角色不合法")
        if user.id == current.id and role != "admin":
            raise HTTPException(status_code=422, detail="不能取消当前账号的管理员角色")
        user.role = role
    if "site_ids" in payload:
        user.site_ids = [int(x) for x in payload["site_ids"]]
    if "active" in payload:
        active = bool(payload["active"])
        if not active and user.id == current.id:
            raise HTTPException(status_code=422, detail="不能停用当前登录账号")
        # 停用会把名下在办工作变成无人认领的悬空单。前端会先引导移交，但脚本和接口
        # 客户端绕得过去，所以守卫放在后端：确认无人接手时显式传 force 才放行。
        if not active and not bool(payload.get("force")):
            work = _pending_work(db, user)
            if work["total"] > 0:
                raise HTTPException(
                    status_code=409,
                    detail=(
                        f"{user.username} 名下还有 {work['total']} 项在办工作"
                        f"（巡检 {work['inspection_tasks']}、隐患 {work['hazards']}、"
                        f"工单 {work['maintenance_orders']}、督查 {work['supervision_issues']}）；"
                        "请先把工作移交给接手人，确认无人接手时带 force=true 再停用。"
                    ),
                )
        user.active = active
    db.commit()
    db.refresh(user)
    return UserOut.model_validate(user)


# ---------- 在办工作与移交 ----------
# 任务/隐患/工单/督查问题里的责任人目前是姓名字符串（便于外部单位人员参与），
# 因此移交按「用户名 + 姓名」两种写法一起匹配，避免漏掉手工填写的姓名。
ACTIVE_TASK_STATUS = ("done",)
ACTIVE_ORDER_STATUS = ("done", "cancelled")


def _work_names(db: Session, user: User) -> set[str]:
    """在办工作按登录名归属；姓名只在全库唯一时才一起匹配。

    任务/隐患/工单的责任人是姓名字符串（外部单位人员也要能派单），所以按姓名
    匹配是必要的。但重名一出现，按姓名匹配就会把两个人的活算到一起、移交时
    一起改掉。重名时退回只按登录名匹配——宁可少算，也不要把别人的工作移交出去。
    """
    names = {user.username} if user.username else set()
    if not user.full_name:
        return names
    duplicates = db.scalar(
        select(func.count()).select_from(User).where(User.full_name == user.full_name, User.id != user.id)
    ) or 0
    if duplicates == 0:
        names.add(user.full_name)
    return names


def _pending_work(db: Session, user: User) -> dict:
    names = _work_names(db, user)
    if not names:
        return {"inspection_tasks": 0, "hazards": 0, "maintenance_orders": 0, "supervision_issues": 0, "total": 0, "items": []}
    tasks = db.scalars(
        select(InspectionTask).where(
            InspectionTask.assignee.in_(names), InspectionTask.status.notin_(ACTIVE_TASK_STATUS)
        )
    ).all()
    hazards = db.scalars(
        select(Hazard).where(Hazard.responsible.in_(names), Hazard.status != "closed")
    ).all()
    orders = db.scalars(
        select(MaintenanceOrder).where(
            MaintenanceOrder.assignee.in_(names), MaintenanceOrder.status.notin_(ACTIVE_ORDER_STATUS)
        )
    ).all()
    issues = db.scalars(
        select(SupervisionIssue).where(
            SupervisionIssue.responsible.in_(names), SupervisionIssue.status != "closed"
        )
    ).all()
    items = (
        [{"kind": "巡检任务", "id": row.id, "title": row.type, "status": row.status, "due": row.due_at} for row in tasks]
        + [{"kind": "隐患", "id": row.id, "title": row.title, "status": row.status, "due": row.due_at} for row in hazards]
        + [{"kind": "养护工单", "id": row.id, "title": row.title, "status": row.status, "due": row.planned_at} for row in orders]
        + [{"kind": "督查问题", "id": row.id, "title": row.description, "status": row.status, "due": row.due_on} for row in issues]
    )
    return {
        "inspection_tasks": len(tasks),
        "hazards": len(hazards),
        "maintenance_orders": len(orders),
        "supervision_issues": len(issues),
        "total": len(items),
        "items": items[:50],
    }


@router.get("/users/{user_id}/pending-work", response_model=PendingWorkOut)
def pending_work(
    user_id: int,
    current: User = Depends(require_roles("admin")),
    db: Session = Depends(get_db),
) -> dict:
    """离职或岗位变动前先看名下还有多少在办工作，避免任务悬空。"""
    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail="用户不存在")
    body = _pending_work(db, user)
    return {
        "user_id": user.id,
        "username": user.username,
        "full_name": user.full_name,
        **body,
    }


@router.post("/users/{user_id}/reassign-work", response_model=ReassignWorkOut)
def reassign_work(
    user_id: int,
    payload: ReassignWorkIn,
    current: User = Depends(require_roles("admin")),
    db: Session = Depends(get_db),
) -> dict:
    """把该用户名下在办工作批量移交给接手人，交接时不必逐条改派。"""
    source = db.get(User, user_id)
    if source is None:
        raise HTTPException(status_code=404, detail="用户不存在")
    target = db.scalars(select(User).where(User.username == payload.to_username)).first()
    if target is None:
        raise HTTPException(status_code=404, detail="接手账号不存在")
    if target.id == source.id:
        raise HTTPException(status_code=422, detail="不能移交给本人")
    if not target.active:
        raise HTTPException(status_code=422, detail="接手账号已停用，请先启用")

    names = _work_names(db, source)
    if not names:
        raise HTTPException(status_code=422, detail="该账号没有可识别的责任人姓名，无需移交")
    new_name = target.full_name or target.username

    counts = {}
    for key, model, field in (
        ("inspection_tasks", InspectionTask, "assignee"),
        ("hazards", Hazard, "responsible"),
        ("maintenance_orders", MaintenanceOrder, "assignee"),
        ("supervision_issues", SupervisionIssue, "responsible"),
    ):
        filters = [getattr(model, field).in_(names)]
        if model is InspectionTask:
            filters.append(InspectionTask.status.notin_(ACTIVE_TASK_STATUS))
        elif model is MaintenanceOrder:
            filters.append(MaintenanceOrder.status.notin_(ACTIVE_ORDER_STATUS))
        else:
            filters.append(model.status != "closed")
        result = db.execute(update(model).where(*filters).values({field: new_name}))
        counts[key] = result.rowcount or 0

    db.commit()
    total = sum(counts.values())
    return {
        "from_username": source.username,
        "to_name": new_name,
        **counts,
        "total": total,
    }
