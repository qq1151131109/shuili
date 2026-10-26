"""轻量 RAG 检索：中文双字切分 + IDF 加权，离线可用，不依赖向量库。

商用部署可替换为 BGE/Embedding + 向量库；当前实现保证无外部服务时也能检索
制度、预案、规范等平台内文档，并把命中的原文交给大模型作为事实上下文。
"""

from __future__ import annotations

import math
import re
from collections import Counter

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import KnowledgeDoc

STOP_CHARS = set("的了和与及或是在有为对从到等请问怎么如何什么哪些可以需要应该")
TOKEN_RE = re.compile(r"[a-z0-9]+|[\u4e00-\u9fff]+")


def _normalize(text: str) -> str:
    return (text or "").lower()


def tokens(text: str) -> list[str]:
    """中文按双字切分，英文/数字按词切分，过滤停用字。"""
    result: list[str] = []
    for chunk in TOKEN_RE.findall(_normalize(text)):
        if chunk.isascii():
            if len(chunk) >= 2:
                result.append(chunk)
            continue
        clean = "".join(ch for ch in chunk if ch not in STOP_CHARS)
        if len(clean) == 1:
            result.append(clean)
        for index in range(len(clean) - 1):
            result.append(clean[index : index + 2])
    return result


def _snippet(content: str, query_tokens: list[str], size: int = 180) -> str:
    text = re.sub(r"\s+", " ", content or "").strip()
    if not text:
        return ""
    lowered = text.lower()
    positions = [lowered.find(token) for token in query_tokens if token and lowered.find(token) >= 0]
    start = max(0, min(positions) - 40) if positions else 0
    snippet = text[start : start + size]
    return ("…" if start > 0 else "") + snippet + ("…" if start + size < len(text) else "")


def search(
    db: Session,
    query: str,
    site_id: int | None = None,
    site_ids: list[int] | None = None,
    limit: int = 5,
) -> list[dict]:
    query_tokens = tokens(query)
    if not query_tokens:
        return []
    stmt = select(KnowledgeDoc)
    if site_id is not None:
        stmt = stmt.where((KnowledgeDoc.site_id == site_id) | (KnowledgeDoc.site_id.is_(None)))
    elif site_ids is not None:
        stmt = stmt.where(
            (KnowledgeDoc.site_id.in_(site_ids)) | (KnowledgeDoc.site_id.is_(None))
        )
    docs = db.scalars(stmt).all()
    if not docs:
        return []

    prepared = []
    df: Counter = Counter()
    for doc in docs:
        title_tokens = tokens(doc.title)
        content_tokens = tokens(doc.content)
        tag_tokens = tokens(" ".join(doc.tags or []))
        counts = Counter(content_tokens)
        counts.update({token: count * 3 for token, count in Counter(title_tokens).items()})
        counts.update({token: count * 2 for token, count in Counter(tag_tokens).items()})
        vocab = set(counts)
        for token in set(query_tokens):
            if token in vocab:
                df[token] += 1
        prepared.append((doc, counts))

    total = len(docs)
    scored = []
    for doc, counts in prepared:
        score = 0.0
        matched = 0
        for token in set(query_tokens):
            frequency = counts.get(token, 0)
            if not frequency:
                continue
            matched += 1
            idf = math.log((total + 1) / (df[token] + 1)) + 1
            score += (1 + math.log(frequency)) * idf
        if matched == 0:
            continue
        title_bonus = sum(2.0 for token in set(query_tokens) if token in _normalize(doc.title))
        score += title_bonus + matched * 0.4
        scored.append(
            {
                "id": doc.id,
                "title": doc.title,
                "category": doc.category,
                "source": doc.source,
                "tags": doc.tags or [],
                "content": _snippet(doc.content, query_tokens),
                "score": round(score, 3),
                "matched_terms": matched,
            }
        )
    scored.sort(key=lambda item: item["score"], reverse=True)
    return scored[:limit]


def build_context(results: list[dict], limit: int = 3) -> str:
    if not results:
        return ""
    lines = []
    for index, item in enumerate(results[:limit], start=1):
        lines.append(f"[资料{index}]《{item['title']}》\n{item['content']}")
    return "\n\n".join(lines)
