"""审计中间件：对所有写操作留痕，满足等保对操作日志的要求。

不记录请求体，避免密码/个人信息落库；只记录方法、路径、状态码、主体、IP。
"""

from __future__ import annotations

import logging

from fastapi import Request
from starlette.middleware.base import BaseHTTPMiddleware

from ..config import platform_now
from ..db import SessionLocal
from ..models import AuditLog
from ..security import decode_token

WRITE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}
SKIP_PATHS = {"/api/auth/login"}
logger = logging.getLogger(__name__)


def _subject(request: Request) -> str:
    auth = request.headers.get("authorization", "")
    if auth.lower().startswith("bearer "):
        try:
            payload = decode_token(auth.split(" ", 1)[1])
            return str(payload.get("username") or payload.get("sub") or "")
        except Exception:
            return "invalid-token"
    if request.headers.get("x-api-key"):
        return "device"
    return "anonymous"


class AuditMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        response = await call_next(request)
        if request.method in WRITE_METHODS and request.url.path not in SKIP_PATHS:
            try:
                with SessionLocal() as db:
                    db.add(
                        AuditLog(
                            username=_subject(request),
                            action=request.method,
                            method=request.method,
                            path=request.url.path,
                            status_code=response.status_code,
                            object_type=_guess_object(request.url.path),
                            object_id="",
                            detail={"query": str(request.url.query)[:500]},
                            ip=request.client.host if request.client else "",
                            created_at=platform_now(),
                        )
                    )
                    db.commit()
            except Exception:
                logger.exception("审计写入失败")
        return response


def _guess_object(path: str) -> str:
    parts = [p for p in path.split("/") if p]
    if len(parts) >= 2 and parts[0] == "api":
        return parts[1]
    return ""
