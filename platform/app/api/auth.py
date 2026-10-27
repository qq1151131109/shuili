from __future__ import annotations

from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import platform_now, settings
from ..db import get_db
from ..models import AuditLog, User
from ..schemas import LoginRequest, PasswordChange, TokenResponse, UserOut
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
    if user.id == current.id and payload.get("active") is False:
        raise HTTPException(status_code=422, detail="不能停用当前登录账号")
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
        user.active = bool(payload["active"])
    db.commit()
    db.refresh(user)
    return UserOut.model_validate(user)
