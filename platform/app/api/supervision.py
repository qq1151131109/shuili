"""运行管理督查：任务登记、问题清单、整改与复核销号。

口径：
- 平台只记录督查过程与结论，不代替主管部门下达处理决定。
- 问题未销号且已过整改期限时计为逾期，进入页面提示与考核扣分依据。
- 销号必须填写整改措施；附件由 /uploads 作用域鉴权提供。
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import platform_now
from ..db import get_db
from ..models import Site, SupervisionIssue, SupervisionTask, User
from ..schemas import (
    SupervisionIssueClose,
    SupervisionIssueCreate,
    SupervisionIssueOut,
    SupervisionIssueUpdate,
    SupervisionTaskCreate,
    SupervisionTaskOut,
    SupervisionTaskUpdate,
)
from ..security import ensure_site_access, get_current_user, require_roles

router = APIRouter(prefix="/api/supervision", tags=["supervision"])

ISSUE_OPEN_STATUSES = ("open", "rectifying")


def _site(db: Session, user: User, site_id: int) -> Site:
    ensure_site_access(user, site_id)
    site = db.get(Site, site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    return site


def _task_or_404(db: Session, task_id: int, user: User) -> SupervisionTask:
    task = db.get(SupervisionTask, task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="督查任务不存在")
    ensure_site_access(user, task.site_id)
    return task


def _issue_or_404(db: Session, issue_id: int, user: User) -> SupervisionIssue:
    issue = db.get(SupervisionIssue, issue_id)
    if issue is None:
        raise HTTPException(status_code=404, detail="督查问题不存在")
    ensure_site_access(user, issue.site_id)
    return issue


@router.get("/tasks", response_model=list[SupervisionTaskOut])
def list_tasks(
    site_id: int,
    status: str | None = Query(default=None, pattern="^(planned|in_progress|closed)$"),
    limit: int = Query(default=100, ge=1, le=300),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[SupervisionTask]:
    _site(db, user, site_id)
    query = select(SupervisionTask).where(SupervisionTask.site_id == site_id)
    if status:
        query = query.where(SupervisionTask.status == status)
    return list(
        db.scalars(query.order_by(SupervisionTask.ended_on.desc(), SupervisionTask.id.desc()).limit(limit)).all()
    )


@router.post("/tasks", response_model=SupervisionTaskOut, status_code=201)
def create_task(
    payload: SupervisionTaskCreate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> SupervisionTask:
    _site(db, user, payload.site_id)
    task = SupervisionTask(
        **payload.model_dump(),
        created_by=user.full_name or user.username,
        created_at=platform_now(),
    )
    db.add(task)
    db.commit()
    db.refresh(task)
    return task


@router.patch("/tasks/{task_id}", response_model=SupervisionTaskOut)
def update_task(
    task_id: int,
    payload: SupervisionTaskUpdate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> SupervisionTask:
    task = _task_or_404(db, task_id, user)
    previous_status = task.status
    data = payload.model_dump(exclude_unset=True)
    for field, value in data.items():
        setattr(task, field, value)
    # 结束日期跟随状态迁移；重新开展时清空，编辑其它字段不改写
    if task.status == "closed":
        if previous_status != "closed" and task.ended_on is None:
            task.ended_on = platform_now().date()
    else:
        task.ended_on = None
    db.commit()
    db.refresh(task)
    return task


@router.get("/issues", response_model=list[SupervisionIssueOut])
def list_issues(
    site_id: int,
    status: str | None = Query(default=None, pattern="^(open|rectifying|closed)$"),
    task_id: int | None = None,
    limit: int = Query(default=200, ge=1, le=500),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[SupervisionIssue]:
    _site(db, user, site_id)
    query = select(SupervisionIssue).where(SupervisionIssue.site_id == site_id)
    if status:
        query = query.where(SupervisionIssue.status == status)
    if task_id is not None:
        query = query.where(SupervisionIssue.task_id == task_id)
    return list(db.scalars(query.order_by(SupervisionIssue.created_at.desc()).limit(limit)).all())


@router.post("/issues", response_model=SupervisionIssueOut, status_code=201)
def create_issue(
    payload: SupervisionIssueCreate,
    user: User = Depends(require_roles("admin", "manager", "inspector")),
    db: Session = Depends(get_db),
) -> SupervisionIssue:
    _site(db, user, payload.site_id)
    if payload.task_id is not None:
        task = db.get(SupervisionTask, payload.task_id)
        if task is None or task.site_id != payload.site_id:
            raise HTTPException(status_code=422, detail="督查任务不存在或不属于该水库")
    issue = SupervisionIssue(**payload.model_dump(), created_at=platform_now())
    db.add(issue)
    db.commit()
    db.refresh(issue)
    return issue


@router.patch("/issues/{issue_id}", response_model=SupervisionIssueOut)
def update_issue(
    issue_id: int,
    payload: SupervisionIssueUpdate,
    user: User = Depends(require_roles("admin", "manager", "inspector")),
    db: Session = Depends(get_db),
) -> SupervisionIssue:
    issue = _issue_or_404(db, issue_id, user)
    data = payload.model_dump(exclude_unset=True)
    if data.get("status") == "closed":
        raise HTTPException(status_code=422, detail="请用销号接口关闭问题，需要填写整改措施")
    for field, value in data.items():
        setattr(issue, field, value)
    db.commit()
    db.refresh(issue)
    return issue


@router.post("/issues/{issue_id}/rectify", response_model=SupervisionIssueOut)
def start_rectification(
    issue_id: int,
    user: User = Depends(require_roles("admin", "manager", "inspector")),
    db: Session = Depends(get_db),
) -> SupervisionIssue:
    issue = _issue_or_404(db, issue_id, user)
    if issue.status == "closed":
        raise HTTPException(status_code=409, detail="该问题已销号")
    issue.status = "rectifying"
    db.commit()
    db.refresh(issue)
    return issue


@router.post("/issues/{issue_id}/close", response_model=SupervisionIssueOut)
def close_issue(
    issue_id: int,
    payload: SupervisionIssueClose,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> SupervisionIssue:
    issue = _issue_or_404(db, issue_id, user)
    if issue.status == "closed":
        raise HTTPException(status_code=409, detail="该问题已销号")
    if not payload.rectification.strip():
        raise HTTPException(status_code=422, detail="销号前请填写整改措施")
    issue.status = "closed"
    issue.rectification = payload.rectification.strip()
    issue.evidence_url = payload.evidence_url
    issue.evidence_name = payload.evidence_name
    issue.closed_by = user.full_name or user.username
    issue.closed_at = platform_now()
    db.commit()
    db.refresh(issue)
    return issue


@router.get("/summary")
def summary(
    site_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    _site(db, user, site_id)
    today = platform_now().date()
    tasks = list(db.scalars(select(SupervisionTask).where(SupervisionTask.site_id == site_id)).all())
    issues = list(db.scalars(select(SupervisionIssue).where(SupervisionIssue.site_id == site_id)).all())
    open_issues = [issue for issue in issues if issue.status in ISSUE_OPEN_STATUSES]
    overdue = [
        issue
        for issue in open_issues
        if issue.due_on is not None and issue.due_on < today
    ]
    major_open = [issue for issue in open_issues if issue.severity == "major"]
    closed = [issue for issue in issues if issue.status == "closed"]
    by_category: dict[str, int] = {}
    for issue in open_issues:
        by_category[issue.category] = by_category.get(issue.category, 0) + 1
    last_task = max(tasks, key=lambda task: task.ended_on or task.created_at.date()) if tasks else None
    return {
        "task_total": len(tasks),
        "task_closed": len([task for task in tasks if task.status == "closed"]),
        "issue_total": len(issues),
        "issue_open": len(open_issues),
        "issue_overdue": len(overdue),
        "issue_major_open": len(major_open),
        "issue_closed": len(closed),
        "close_rate": round(len(closed) / len(issues), 4) if issues else None,
        "by_category": by_category,
        "last_task": {
            "title": last_task.title,
            "ended_on": last_task.ended_on.isoformat() if last_task.ended_on else None,
            "status": last_task.status,
        }
        if last_task
        else None,
        "overdue_issues": [
            {
                "id": issue.id,
                "title": issue.title,
                "responsible": issue.responsible,
                "due_on": issue.due_on.isoformat() if issue.due_on else None,
            }
            for issue in overdue[:10]
        ],
        "note": "督查问题销号必须填写整改措施；逾期＝未销号且已过整改期限，仅作自查提示，不代替主管部门处理。",
        "today": today.isoformat(),
    }
