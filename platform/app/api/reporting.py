"""省市平台上报接口：状态、手动推送、失败重试与批次日志。"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import ProvincePushLog, Site, User
from ..security import ensure_site_access, get_current_user, require_roles
from ..services import reporting

router = APIRouter(prefix="/api/reporting", tags=["reporting"])


def _site(db: Session, user: User, site_id: int) -> Site:
    site = db.get(Site, site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    ensure_site_access(user, site_id)
    return site


def _log_dict(log: ProvincePushLog) -> dict:
    return {
        "id": log.id,
        "batch_id": log.batch_id,
        "site_id": log.site_id,
        "target": log.target,
        "item_count": log.item_count,
        "payload_hash": log.payload_hash,
        "status": log.status,
        "response_code": log.response_code,
        "error": log.error,
        "retry_count": log.retry_count,
        "created_at": log.created_at.isoformat(),
        "last_attempt_at": log.last_attempt_at.isoformat() if log.last_attempt_at else None,
    }


@router.get("/status")
def reporting_status(
    site_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    site = _site(db, user, site_id)
    return reporting.status(db, site)


@router.post("/push")
def push_now(
    site_id: int,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> dict:
    site = _site(db, user, site_id)
    log = reporting.push(db, site)
    db.commit()
    return _log_dict(log)


@router.post("/retry")
def retry_failed(
    site_id: int,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> dict:
    site = _site(db, user, site_id)
    logs = db.scalars(
        select(ProvincePushLog)
        .where(ProvincePushLog.site_id == site.id, ProvincePushLog.status == "failed")
        .order_by(ProvincePushLog.created_at.desc())
        .limit(20)
    ).all()
    results = []
    for log in logs:
        reporting.retry(db, log)
        results.append(_log_dict(log))
    db.commit()
    return {"retried": len(results), "results": results}


@router.get("/logs")
def list_logs(
    site_id: int,
    limit: int = Query(default=50, ge=1, le=200),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    site = _site(db, user, site_id)
    logs = db.scalars(
        select(ProvincePushLog)
        .where(ProvincePushLog.site_id == site.id)
        .order_by(ProvincePushLog.created_at.desc())
        .limit(limit)
    ).all()
    return [_log_dict(log) for log in logs]
