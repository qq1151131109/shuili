"""后台任务租约：多实例部署时避免重复叫应/重复上报。"""

from __future__ import annotations

from datetime import timedelta

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..config import platform_now
from ..models import ServiceLease


def acquire(db: Session, name: str, owner: str, ttl_seconds: int = 300) -> bool:
    now = platform_now()
    lease = db.get(ServiceLease, name)
    if lease is None:
        db.add(
            ServiceLease(
                name=name,
                owner=owner,
                expires_at=now + timedelta(seconds=max(30, ttl_seconds)),
            )
        )
        try:
            db.commit()
            return True
        except IntegrityError:
            db.rollback()
            return False
    if lease.owner == owner or lease.expires_at <= now:
        lease.owner = owner
        lease.expires_at = now + timedelta(seconds=max(30, ttl_seconds))
        db.commit()
        return True
    return False
