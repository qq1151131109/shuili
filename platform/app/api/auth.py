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
    create_twin_token,
    ensure_site_access,
    get_current_user,
    hash_password,
    require_roles,
    validate_password,
    verify_password,
)

router = APIRouter(prefix="/api/auth", tags=["auth"])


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
    # 浏览器 <img>/证书链接无法带 Bearer，附件路由读取此 HttpOnly Cookie
    response.set_cookie(
        "ros_upload",
        token,
        max_age=settings.jwt_expire_minutes * 60,
        httponly=True,
        samesite="lax",
        secure=settings.cookie_secure,
        path="/uploads",
    )
    return TokenResponse(access_token=token, user=UserOut.model_validate(user))


@router.post("/logout")
def logout(response: Response) -> dict:
    response.delete_cookie("ros_upload", path="/uploads")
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
