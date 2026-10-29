"""运行管理考核评价接口。

只读计算 + 人工评分 + 期间快照。评分口径集中在 services/assessment.py，
接口层不重复实现算法，也不允许前端传入分数冒充自动项。
"""

from __future__ import annotations

from datetime import date, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import platform_now, to_platform_naive
from ..db import get_db
from ..models import AssessmentIndicator, AssessmentManualScore, AssessmentRun, Site, User
from ..schemas import (
    AssessmentIndicatorCreate,
    AssessmentIndicatorOut,
    AssessmentIndicatorUpdate,
    AssessmentManualScoreIn,
    AssessmentManualScoreOut,
    AssessmentRunIn,
    AssessmentRunOut,
)
from ..security import ensure_site_access, get_current_user, require_roles, visible_site_ids
from ..services import assessment as service

router = APIRouter(prefix="/api/assessment", tags=["assessment"])

# 入库排名的最低数据覆盖度：低于该比例说明指标缺得太多，归一化分数不可比
RANKING_MIN_COVERAGE = 0.7


def _site(db: Session, user: User, site_id: int) -> Site:
    ensure_site_access(user, site_id)
    site = db.get(Site, site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    return site


def _period(start: date | None, end: date | None) -> tuple[date, date]:
    finish = end or platform_now().date()
    begin = start or (finish - timedelta(days=29))
    if begin > finish:
        raise HTTPException(status_code=422, detail="开始日期不能晚于结束日期")
    return begin, finish


def _indicator_or_404(db: Session, indicator_id: int, user: User) -> AssessmentIndicator:
    indicator = db.get(AssessmentIndicator, indicator_id)
    if indicator is None:
        raise HTTPException(status_code=404, detail="考核指标不存在")
    ensure_site_access(user, indicator.site_id)
    return indicator


@router.get("/indicators", response_model=list[AssessmentIndicatorOut])
def list_indicators(
    site_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[AssessmentIndicator]:
    _site(db, user, site_id)
    return service.ensure_indicators(db, site_id)


@router.post("/indicators", response_model=AssessmentIndicatorOut, status_code=201)
def create_indicator(
    payload: AssessmentIndicatorCreate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> AssessmentIndicator:
    _site(db, user, payload.site_id)
    service.ensure_indicators(db, payload.site_id)
    if payload.method == "auto" and payload.source_key not in service.AUTO_SOURCE_KEYS:
        raise HTTPException(status_code=422, detail=f"没有该取数口径：{payload.source_key}；新增人工指标请把 method 设为 manual")
    exists = db.scalars(
        select(AssessmentIndicator).where(
            AssessmentIndicator.site_id == payload.site_id,
            AssessmentIndicator.code == payload.code,
        )
    ).first()
    if exists is not None:
        raise HTTPException(status_code=409, detail="该水库已有同编码指标")
    indicator = AssessmentIndicator(**payload.model_dump(), created_at=platform_now())
    db.add(indicator)
    db.commit()
    db.refresh(indicator)
    return indicator


@router.patch("/indicators/{indicator_id}", response_model=AssessmentIndicatorOut)
def update_indicator(
    indicator_id: int,
    payload: AssessmentIndicatorUpdate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> AssessmentIndicator:
    indicator = _indicator_or_404(db, indicator_id, user)
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(indicator, field, value)
    db.commit()
    db.refresh(indicator)
    return indicator


@router.delete("/indicators/{indicator_id}", status_code=204)
def delete_indicator(
    indicator_id: int,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> None:
    indicator = _indicator_or_404(db, indicator_id, user)
    if indicator.code in {item["code"] for item in service.DEFAULT_INDICATORS}:
        raise HTTPException(status_code=409, detail="平台内置指标不能删除，可改为停用")
    db.delete(indicator)
    db.commit()


@router.get("/evaluate")
def evaluate(
    site_id: int,
    start: date | None = Query(default=None),
    end: date | None = Query(default=None),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    site = _site(db, user, site_id)
    begin, finish = _period(start, end)
    return service.evaluate(db, site, begin, finish)


@router.get("/ranking")
def ranking(
    start: date | None = Query(default=None),
    end: date | None = Query(default=None),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    begin, finish = _period(start, end)
    visible = visible_site_ids(user)
    if visible is None:
        sites = list(db.scalars(select(Site).order_by(Site.id)).all())
    elif visible:
        sites = list(db.scalars(select(Site).where(Site.id.in_(visible)).order_by(Site.id)).all())
    else:
        sites = []
    # 到报率是多库排名里最重的一项，按可见水库一次聚合，避免逐库重扫观测窗口
    scope_begin, scope_finish, _ = service.period_bounds(begin, finish)
    counts = service.completeness_counts(db, [site.id for site in sites], scope_begin, scope_finish)
    rows = []
    for site in sites:
        result = service.evaluate(db, site, begin, finish, counts)
        # 计入权重不足七成的水库标为数据不足：指标太少时归一化总分不可比，不参与排名
        comparable = (
            result["total_score"] is not None
            and result["total_weight"] > 0
            and result["included_weight"] / result["total_weight"] >= RANKING_MIN_COVERAGE
        )
        rows.append(
            {
                "site_id": site.id,
                "site_name": site.name,
                "total_score": result["total_score"],
                "grade": result["grade"],
                "item_count": result["item_count"],
                "excluded_count": result["excluded_count"],
                "included_weight": result["included_weight"],
                "total_weight": result["total_weight"],
                # 不可比的水库不对外给出归一化总分，避免"1.4 分"这类误导性数字
                "display_score": result["total_score"] if comparable else None,
                "comparable": comparable,
            }
        )
    rows.sort(key=lambda row: (not row["comparable"], -(row["total_score"] or 0), row["site_id"]))
    ranked = 0
    for row in rows:
        if row["comparable"]:
            ranked += 1
            row["rank"] = ranked
        else:
            row["rank"] = None
    return {
        "period": {"start": begin.isoformat(), "end": finish.isoformat()},
        "sites": rows,
        "ranked_count": ranked,
        "note": f"排名只包含当前账号有权查看的水库；计入权重不足 {RANKING_MIN_COVERAGE:.0%} 的水库标为「数据不足」，不参与排名。",
    }


@router.put("/manual", response_model=AssessmentManualScoreOut)
def save_manual_score(
    payload: AssessmentManualScoreIn,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> AssessmentManualScore:
    _site(db, user, payload.site_id)
    if payload.period_start > payload.period_end:
        raise HTTPException(status_code=422, detail="开始日期不能晚于结束日期")
    indicator = db.scalars(
        select(AssessmentIndicator).where(
            AssessmentIndicator.site_id == payload.site_id,
            AssessmentIndicator.code == payload.code,
        )
    ).first()
    if indicator is None:
        raise HTTPException(status_code=404, detail="考核指标不存在")
    if indicator.method != "manual":
        raise HTTPException(status_code=409, detail="该指标由平台自动取分，不能人工改分")
    if payload.score > indicator.weight:
        raise HTTPException(status_code=422, detail=f"得分不能超过该指标权重 {indicator.weight:g} 分")
    if not payload.note.strip():
        raise HTTPException(status_code=422, detail="请填写评分依据")
    existing = db.scalars(
        select(AssessmentManualScore).where(
            AssessmentManualScore.site_id == payload.site_id,
            AssessmentManualScore.code == payload.code,
            AssessmentManualScore.period_start == payload.period_start,
            AssessmentManualScore.period_end == payload.period_end,
        )
    ).first()
    now = platform_now()
    if existing is None:
        existing = AssessmentManualScore(
            site_id=payload.site_id,
            code=payload.code,
            period_start=payload.period_start,
            period_end=payload.period_end,
        )
        db.add(existing)
    existing.score = payload.score
    existing.weight = indicator.weight
    existing.note = payload.note.strip()
    existing.scored_by = user.full_name or user.username
    existing.scored_at = to_platform_naive(now) or now
    db.commit()
    db.refresh(existing)
    return existing


@router.get("/manual", response_model=list[AssessmentManualScoreOut])
def list_manual_scores(
    site_id: int,
    start: date | None = Query(default=None),
    end: date | None = Query(default=None),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[AssessmentManualScore]:
    _site(db, user, site_id)
    query = select(AssessmentManualScore).where(AssessmentManualScore.site_id == site_id)
    if start is not None:
        query = query.where(AssessmentManualScore.period_start >= start)
    if end is not None:
        query = query.where(AssessmentManualScore.period_end <= end)
    return list(
        db.scalars(query.order_by(AssessmentManualScore.period_end.desc(), AssessmentManualScore.id.desc()).limit(50)).all()
    )


@router.post("/runs", response_model=AssessmentRunOut, status_code=201)
def save_run(
    payload: AssessmentRunIn,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> AssessmentRun:
    site = _site(db, user, payload.site_id)
    if payload.period_start > payload.period_end:
        raise HTTPException(status_code=422, detail="开始日期不能晚于结束日期")
    result = service.evaluate(db, site, payload.period_start, payload.period_end)
    if result["total_score"] is None:
        raise HTTPException(status_code=422, detail="本期没有任何可计入指标，不能保存考核结果")
    run = AssessmentRun(
        site_id=site.id,
        period_start=payload.period_start,
        period_end=payload.period_end,
        total_score=result["total_score"],
        grade=result["grade"],
        included_weight=result["included_weight"],
        item_count=result["item_count"],
        detail=result["items"],
        note=payload.note.strip(),
        created_by=user.full_name or user.username,
        created_at=platform_now(),
    )
    db.add(run)
    db.commit()
    db.refresh(run)
    return run


@router.get("/runs", response_model=list[AssessmentRunOut])
def list_runs(
    site_id: int,
    limit: int = Query(default=20, ge=1, le=100),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[AssessmentRun]:
    _site(db, user, site_id)
    return list(
        db.scalars(
            select(AssessmentRun)
            .where(AssessmentRun.site_id == site_id)
            .order_by(AssessmentRun.period_end.desc(), AssessmentRun.id.desc())
            .limit(limit)
        ).all()
    )


@router.delete("/runs/{run_id}", status_code=204)
def delete_run(
    run_id: int,
    user: User = Depends(require_roles("admin")),
    db: Session = Depends(get_db),
) -> None:
    run = db.get(AssessmentRun, run_id)
    if run is None:
        raise HTTPException(status_code=404, detail="考核结果不存在")
    ensure_site_access(user, run.site_id)
    db.delete(run)
    db.commit()
