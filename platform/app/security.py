"""认证、授权与设备接入鉴权。"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
from collections.abc import Callable
from datetime import datetime, timedelta, timezone

import jwt
from fastapi import Depends, Header, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.orm import Session

from .config import settings
from .db import get_db
from .models import Site, User

PBKDF2_ITERATIONS = 600_000
WEAK_PASSWORDS = {"12345678", "123456789", "password", "admin123", "qwerty123", "11111111"}
bearer = HTTPBearer(auto_error=False)


def validate_password(password: str) -> str | None:
    """返回错误说明；None 表示通过。"""
    if len(password) < settings.password_min_length:
        return f"密码至少 {settings.password_min_length} 位"
    if password.lower() in WEAK_PASSWORDS:
        return "密码过于简单"
    if password.isdigit() or password.isalpha():
        return "密码需同时包含字母和数字"
    return None


def hash_password(password: str) -> str:
    salt = os.urandom(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, PBKDF2_ITERATIONS)
    return "pbkdf2_sha256${}${}${}".format(
        PBKDF2_ITERATIONS,
        base64.b64encode(salt).decode(),
        base64.b64encode(digest).decode(),
    )


def verify_password(password: str, encoded: str) -> bool:
    try:
        algo, iterations, salt_b64, digest_b64 = encoded.split("$", 3)
        if algo != "pbkdf2_sha256":
            return False
        salt = base64.b64decode(salt_b64)
        expected = base64.b64decode(digest_b64)
        actual = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, int(iterations))
        return hmac.compare_digest(actual, expected)
    except Exception:
        return False


def _base_payload(user: User, *, scope: str | None, expires: timedelta) -> dict:
    # JWT 的 iat/exp 必须用 UTC，不能用业务本地时区，否则会被判为“签发时间在未来”
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(user.id),
        "username": user.username,
        "role": user.role,
        "pwd": int(user.password_changed_at.timestamp() * 1_000_000) if user.password_changed_at else 0,
        "iat": now,
        "exp": now + expires,
    }
    if scope:
        payload["scope"] = scope
    return payload


def create_access_token(user: User) -> str:
    return jwt.encode(
        _base_payload(user, scope=None, expires=timedelta(minutes=settings.jwt_expire_minutes)),
        settings.jwt_secret,
        algorithm="HS256",
    )


def create_refresh_token(user: User) -> str:
    return jwt.encode(
        _base_payload(user, scope="refresh", expires=timedelta(days=settings.refresh_token_days)),
        settings.jwt_secret,
        algorithm="HS256",
    )


def create_upload_token(user: User) -> str:
    """附件 Cookie 专用令牌：只允许读取附件，不能调用业务 API。"""
    return jwt.encode(
        _base_payload(user, scope="upload", expires=timedelta(hours=12)),
        settings.jwt_secret,
        algorithm="HS256",
    )


def create_twin_token(user: User, site_id: int) -> str:
    """数字孪生 iframe 专用的短时令牌，只能访问 /api/twin/*。"""
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(user.id),
        "username": user.username,
        "role": user.role,
        "scope": "twin",
        "site_id": site_id,
        "pwd": int(user.password_changed_at.timestamp() * 1_000_000) if user.password_changed_at else 0,
        "iat": now,
        "exp": now + timedelta(minutes=5),
    }
    return jwt.encode(payload, settings.jwt_secret, algorithm="HS256")


def decode_token(token: str) -> dict:
    try:
        return jwt.decode(token, settings.jwt_secret, algorithms=["HS256"])
    except jwt.ExpiredSignatureError as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="登录已过期") from exc
    except jwt.PyJWTError as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="无效凭证") from exc


def _user_from_payload(payload: dict, db: Session) -> User:
    try:
        user_id = int(payload["sub"])
    except (KeyError, TypeError, ValueError) as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="无效凭证") from exc
    user = db.get(User, user_id)
    if user is None or not user.active:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="用户不存在或已停用")
    current_pwd = int(user.password_changed_at.timestamp() * 1_000_000) if user.password_changed_at else 0
    if int(payload.get("pwd", 0)) != current_pwd:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="密码已变更，请重新登录")
    return user


def user_from_token(token: str, db: Session, *, path: str = "") -> User:
    payload = decode_token(token)
    scope = payload.get("scope")
    # 刷新令牌和附件令牌不能当作业务访问令牌使用。
    if scope in {"refresh", "upload"}:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="无效凭证")
    # 孪生令牌只用于 iframe 读取 /api/twin/*，不能调用其他业务接口。
    if scope == "twin" and not path.startswith("/api/twin"):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="孪生令牌不能访问业务接口")
    return _user_from_payload(payload, db)


def user_from_scoped_token(token: str, db: Session, scope: str) -> User:
    payload = decode_token(token)
    if payload.get("scope") != scope:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="无效凭证")
    return _user_from_payload(payload, db)


def get_current_user(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer),
    db: Session = Depends(get_db),
) -> User:
    if credentials is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="未登录")
    return user_from_token(credentials.credentials, db, path=request.url.path)


def require_roles(*roles: str) -> Callable:
    def dependency(user: User = Depends(get_current_user)) -> User:
        if user.role not in roles:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="权限不足")
        return user

    return dependency


def _ingest_site_keys() -> dict[str, str]:
    """解析 INGEST_SITE_KEYS：{"水库编码或ID": "密钥"}。解析失败时按未配置处理。"""
    raw = (settings.ingest_site_keys or "").strip()
    if not raw:
        return {}
    try:
        data = json.loads(raw)
    except ValueError:
        return {}
    if not isinstance(data, dict):
        return {}
    return {
        str(key).strip(): value
        for key, value in data.items()
        if isinstance(value, str) and value.strip()
    }


def require_ingest_key(
    x_api_key: str | None = Header(default=None),
    db: Session = Depends(get_db),
) -> list[int] | None:
    """设备/网关上报鉴权。

    返回该密钥允许写入的水库 ID 列表；返回 None 表示使用全局密钥（不限定水库，
    但测站编码跨库重复时会拒绝写入，避免写错库）。
    """
    if not x_api_key:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="无效的设备密钥")
    site_ids: list[int] = []
    for site_key, secret in _ingest_site_keys().items():
        if not hmac.compare_digest(x_api_key, secret):
            continue
        if site_key.isdigit():
            site_ids.append(int(site_key))
            continue
        site = db.scalars(select(Site).where(Site.code == site_key)).first()
        if site is not None:
            site_ids.append(site.id)
    if site_ids:
        return sorted(set(site_ids))
    if hmac.compare_digest(x_api_key, settings.ingest_api_key):
        return None
    raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="无效的设备密钥")


def visible_site_ids(user: User) -> list[int] | None:
    """返回可见水库；None 表示管理员全量，空列表表示无任何水库权限。"""
    if user.role == "admin":
        return None
    return [int(site_id) for site_id in (user.site_ids or [])]


def ensure_site_access(user: User, site_id: int) -> None:
    if user.role == "admin":
        return
    if not user.site_ids or site_id not in user.site_ids:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="无权访问该水库")
