from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import Site, User
from ..schemas import AssistantAnswer, AssistantAsk
from ..security import ensure_site_access, get_current_user
from ..services.assistant import answer_question

router = APIRouter(prefix="/api/assistant", tags=["assistant"])


@router.post("/ask", response_model=AssistantAnswer)
def ask(
    payload: AssistantAsk,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> AssistantAnswer:
    site = db.get(Site, payload.site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    ensure_site_access(user, payload.site_id)
    question = payload.question.strip()
    if not question:
        raise HTTPException(status_code=422, detail="问题不能为空")
    result = answer_question(db, site, question[:500])
    return AssistantAnswer(**result)
