"""后台任务健康：租约与最近产出都取自数据库，未记录的状态如实显示“未记录”。

任务静默停摆（循环还在续租但不再产出）在页面上原本完全看不见，演示当天才发现没有新留痕。
这里把“租约是否在续”和“最近一次产出是什么时候”分开报，避免把活着当成正常。
"""

from __future__ import annotations

from datetime import datetime, timedelta

from fastapi import APIRouter, Depends
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..config import platform_now, settings
from ..db import get_db
from ..models import Alarm, ForecastRun, ServiceLease
from ..security import get_current_user

router = APIRouter(prefix="/api/system", tags=["system"])

JOB_LABELS = {
    "forecast_job": "自动水情预报",
    "alarm_escalation": "预警升级叫应",
    "province_report": "省市平台上报",
}


def _enabled(name: str) -> tuple[bool, str | None]:
    """返回是否启用与未启用原因；不把“循环在跑”当成“规则已开”。"""
    if name == "forecast_job":
        return settings.forecast_job_enabled, None if settings.forecast_job_enabled else "FORECAST_JOB_ENABLED=0"
    if name == "alarm_escalation":
        enabled = settings.alarm_escalate_minutes > 0
        return enabled, None if enabled else "ALARM_ESCALATE_MINUTES=0"
    if name == "province_report":
        return settings.province_report_enabled, None if settings.province_report_enabled else "PROVINCE_REPORT_ENABLED=0"
    return False, "未登记任务"


def _interval_minutes(name: str) -> int:
    if name == "forecast_job":
        return settings.forecast_job_interval_minutes
    if name == "alarm_escalation":
        return max(1, round(settings.alarm_escalate_interval_seconds / 60))
    if name == "province_report":
        return settings.province_report_interval_minutes
    return 60


def _last_output(db: Session, name: str) -> tuple[datetime | None, str | None]:
    if name == "forecast_job":
        value = db.scalar(select(func.max(ForecastRun.issued_at)))
        return value, "最近预报留痕"
    if name == "alarm_escalation":
        value = db.scalar(select(func.max(Alarm.escalated_at)))
        return value, "最近升级叫应"
    return None, None


@router.get("/jobs")
def job_health(
    _=Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    now = platform_now()
    leases = {row.name: row for row in db.scalars(select(ServiceLease)).all()}
    jobs: list[dict] = []
    for name, label in JOB_LABELS.items():
        enabled, disabled_reason = _enabled(name)
        interval = _interval_minutes(name)
        lease = leases.get(name)
        last_output, last_label = _last_output(db, name)
        if not enabled:
            status, status_label = "disabled", "未启用"
        elif lease is None:
            status, status_label = "missing", "未持有租约"
        elif lease.expires_at <= now:
            status, status_label = "expired", "租约已过期"
        elif last_label is not None and last_output is None:
            status, status_label = "idle", "循环在跑，尚无产出记录"
        elif last_output is not None and now - last_output > timedelta(minutes=interval * 2):
            status, status_label = "stale", "循环在跑但产出落后"
        else:
            status, status_label = "ok", "正常"
        jobs.append(
            {
                "name": name,
                "label": label,
                "enabled": enabled,
                "disabled_reason": disabled_reason,
                "interval_minutes": interval,
                "status": status,
                "status_label": status_label,
                "lease_owner": lease.owner if lease else None,
                "lease_expires_at": lease.expires_at.isoformat() if lease else None,
                "lease_alive": bool(lease and lease.expires_at > now),
                "last_output_at": last_output.isoformat() if last_output else None,
                "last_output_label": last_label,
                "output_age_minutes": (
                    round((now - last_output).total_seconds() / 60)
                    if last_output is not None
                    else None
                ),
                "output_tracked": last_label is not None,
            }
        )
    return {
        "now": now.isoformat(),
        "jobs": jobs,
        "note": (
            "租约表示循环进程是否还在续租；产出时间来自各任务自己的留痕表。"
            "省市上报未在本地留痕，只能看租约，不能据此判断上报是否成功。"
        ),
    }
