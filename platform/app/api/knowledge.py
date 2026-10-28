"""知识库：规范/制度/预案/演练资料的录入与检索，为 AI 助手提供 RAG 上下文。"""

from __future__ import annotations

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import KnowledgeDoc, Site, User
from ..schemas import KnowledgeDocCreate, KnowledgeDocOut
from ..security import ensure_site_access, get_current_user, require_roles, visible_site_ids
from ..services import rag
from ..services.attachments import save_attachment

router = APIRouter(prefix="/api/knowledge", tags=["knowledge"])

CATEGORIES = {"regulation", "system", "plan", "drill", "manual", "other"}


@router.get("/docs", response_model=list[KnowledgeDocOut])
def list_docs(
    site_id: int | None = None,
    category: str | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[KnowledgeDocOut]:
    stmt = select(KnowledgeDoc)
    if site_id is not None:
        ensure_site_access(user, site_id)
        stmt = stmt.where(or_(KnowledgeDoc.site_id == site_id, KnowledgeDoc.site_id.is_(None)))
    else:
        visible = visible_site_ids(user)
        if visible is not None:
            stmt = stmt.where(
                or_(KnowledgeDoc.site_id.in_(visible), KnowledgeDoc.site_id.is_(None))
            )
    if category:
        stmt = stmt.where(KnowledgeDoc.category == category)
    rows = db.scalars(stmt.order_by(KnowledgeDoc.updated_at.desc())).all()
    return [KnowledgeDocOut.model_validate(row) for row in rows]


@router.post("/docs", response_model=KnowledgeDocOut, status_code=201)
def create_doc(
    payload: KnowledgeDocCreate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> KnowledgeDocOut:
    if payload.category not in CATEGORIES:
        raise HTTPException(status_code=422, detail="知识库类别不合法")
    if payload.site_id is None and user.role != "admin":
        raise HTTPException(status_code=403, detail="全局文档仅管理员可维护")
    if payload.site_id is not None:
        if db.get(Site, payload.site_id) is None:
            raise HTTPException(status_code=404, detail="水库不存在")
        ensure_site_access(user, payload.site_id)
    if not payload.title.strip():
        raise HTTPException(status_code=422, detail="标题不能为空")
    doc = KnowledgeDoc(**payload.model_dump())
    db.add(doc)
    db.commit()
    db.refresh(doc)
    return KnowledgeDocOut.model_validate(doc)


@router.patch("/docs/{doc_id}", response_model=KnowledgeDocOut)
def update_doc(
    doc_id: int,
    payload: dict,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> KnowledgeDocOut:
    doc = db.get(KnowledgeDoc, doc_id)
    if doc is None:
        raise HTTPException(status_code=404, detail="文档不存在")
    if doc.site_id is None and user.role != "admin":
        raise HTTPException(status_code=403, detail="全局文档仅管理员可维护")
    if doc.site_id is not None:
        ensure_site_access(user, doc.site_id)
    if payload.get("category") and payload["category"] not in CATEGORIES:
        raise HTTPException(status_code=422, detail="知识库类别不合法")
    for key in ("category", "title", "content", "tags", "source"):
        if key in payload:
            setattr(doc, key, payload[key])
    db.commit()
    db.refresh(doc)
    return KnowledgeDocOut.model_validate(doc)


@router.delete("/docs/{doc_id}")
def delete_doc(
    doc_id: int,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> dict:
    doc = db.get(KnowledgeDoc, doc_id)
    if doc is None:
        raise HTTPException(status_code=404, detail="文档不存在")
    if doc.site_id is None and user.role != "admin":
        raise HTTPException(status_code=403, detail="全局文档仅管理员可维护")
    if doc.site_id is not None:
        ensure_site_access(user, doc.site_id)
    db.delete(doc)
    db.commit()
    return {"deleted": doc_id}


@router.post("/docs/{doc_id}/attachment")
async def upload_doc_attachment(
    doc_id: int,
    file: UploadFile = File(...),
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> dict:
    """上传制度/预案/鉴定报告原件；正文仍用于检索，附件用于迎检取证。"""
    doc = db.get(KnowledgeDoc, doc_id)
    if doc is None:
        raise HTTPException(status_code=404, detail="文档不存在")
    if doc.site_id is None and user.role != "admin":
        raise HTTPException(status_code=403, detail="全局文档仅管理员可维护")
    if doc.site_id is not None:
        ensure_site_access(user, doc.site_id)
    saved = await save_attachment(file, "knowledge", doc.site_id)
    doc.file_url = saved["url"]
    doc.file_name = saved["name"]
    db.commit()
    return saved


@router.get("/search")
def search_docs(
    q: str = Query(min_length=1, max_length=200),
    site_id: int | None = None,
    limit: int = Query(default=5, ge=1, le=20),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    if site_id is not None:
        ensure_site_access(user, site_id)
    results = rag.search(
        db,
        q,
        site_id=site_id,
        site_ids=visible_site_ids(user),
        limit=limit,
    )
    return {"query": q, "count": len(results), "results": results, "engine": "lexical-bigram-idf"}
