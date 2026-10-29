"""AI 助手 API：旧版问答、Agent 流式对话、会话留痕与扩展管理（技能包/MCP）。

旧端点 /ask 保持兼容；/chat 为 SSE 流式。管理端点仅 admin。
"""

from __future__ import annotations

import io
import zipfile

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import StreamingResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import settings
from ..db import SessionLocal, get_db
from ..models import AgentConversation, AgentMcpServer, AgentMessage, AgentSkill, Site, User
from ..schemas import (
    AgentChatRequest,
    AgentConversationOut,
    AgentMcpServerCreate,
    AgentMcpServerOut,
    AgentMcpServerUpdate,
    AgentMessageOut,
    AgentSkillOut,
    AgentSkillUpdate,
    AssistantAnswer,
    AssistantAsk,
)
from ..security import ensure_site_access, get_current_user, require_roles
from ..services import assistant as legacy_assistant
from ..services.agent import mcp as mcp_service
from ..services.agent.chat import ConversationNotFound, stream_chat
from ..services.agent.runtime import SiteRef, UserRef, llm_configured
from ..services.agent.skills import (
    NAME_PATTERN,
    builtin_skills_dir,
    parse_skill_md,
    sync_builtin_skills,
    uploaded_skills_dir,
)
from ..services.agent.tools import BUILTIN_TOOL_NAMES

router = APIRouter(prefix="/api/assistant", tags=["assistant"])

SKILL_TEXT_SUFFIXES = {".md", ".txt", ".json", ".yaml", ".yml"}
SKILL_MAX_BYTES = 2 * 1024 * 1024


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
    result = legacy_assistant.answer_question(db, site, question[:500])
    return AssistantAnswer(**result)


def _site_ref(site: Site) -> SiteRef:
    return SiteRef(
        id=site.id,
        name=site.name,
        code=site.code,
        flood_limit_level=site.flood_limit_level,
        crest_elevation=site.crest_elevation,
    )


def _user_ref(user: User) -> UserRef:
    return UserRef(id=user.id, label=user.full_name or user.username, role=user.role)


@router.post("/chat")
async def chat(
    payload: AgentChatRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> StreamingResponse:
    site = db.get(Site, payload.site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    ensure_site_access(user, payload.site_id)
    question = payload.question.strip()[:500]
    if not question:
        raise HTTPException(status_code=422, detail="问题不能为空")
    if payload.conversation_id is not None:
        conv = db.get(AgentConversation, payload.conversation_id)
        if conv is None or conv.user_id != user.id or conv.site_id != payload.site_id:
            raise HTTPException(status_code=404, detail="会话不存在")
    site_snapshot, user_snapshot = _site_ref(site), _user_ref(user)
    conversation_id = payload.conversation_id
    scene_context = (payload.context or '').strip()[:1200] or None
    db.close()  # 流式期间使用独立短会话，不复用请求级 session

    async def generator():
        try:
            async for chunk in stream_chat(
                SessionLocal, user_snapshot, site_snapshot, question, conversation_id, scene_context
            ):
                yield chunk
        except ConversationNotFound as exc:
            yield f"event: error\ndata: {{\"message\": \"{exc}\"}}\n\n"

    return StreamingResponse(
        generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/conversations", response_model=list[AgentConversationOut])
def list_conversations(
    site_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[AgentConversation]:
    ensure_site_access(user, site_id)
    return list(
        db.scalars(
            select(AgentConversation)
            .where(AgentConversation.user_id == user.id, AgentConversation.site_id == site_id)
            .order_by(AgentConversation.updated_at.desc())
            .limit(50)
        ).all()
    )


@router.get("/conversations/{conversation_id}/messages", response_model=list[AgentMessageOut])
def conversation_messages(
    conversation_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[AgentMessage]:
    conv = db.get(AgentConversation, conversation_id)
    if conv is None or conv.user_id != user.id:
        raise HTTPException(status_code=404, detail="会话不存在")
    ensure_site_access(user, conv.site_id)
    return list(
        db.scalars(
            select(AgentMessage)
            .where(AgentMessage.conversation_id == conversation_id)
            .order_by(AgentMessage.id)
        ).all()
    )


@router.delete("/conversations/{conversation_id}")
def delete_conversation(
    conversation_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    conv = db.get(AgentConversation, conversation_id)
    if conv is None or conv.user_id != user.id:
        raise HTTPException(status_code=404, detail="会话不存在")
    ensure_site_access(user, conv.site_id)
    db.query(AgentMessage).filter(AgentMessage.conversation_id == conversation_id).delete()
    db.delete(conv)
    db.commit()
    return {"ok": True}


@router.get("/capabilities")
def capabilities(
    site_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    ensure_site_access(user, site_id)
    skills = db.scalars(select(AgentSkill).order_by(AgentSkill.name)).all()
    servers = db.scalars(select(AgentMcpServer).order_by(AgentMcpServer.name)).all()
    return {
        "llm_configured": llm_configured(),
        "model": settings.llm_model if llm_configured() else "",
        "tools": [{"name": name, "label": label, "source": "builtin"} for name, label in BUILTIN_TOOL_NAMES.items()],
        "skills": [
            AgentSkillOut.model_validate(skill).model_dump() for skill in skills if skill.site_id in (None, site_id)
        ],
        "mcp_servers": [
            AgentMcpServerOut.model_validate(server).model_dump()
            for server in servers
            if server.site_id in (None, site_id)
        ],
    }


# ---------- 技能包管理（admin） ----------


@router.get("/skills", response_model=list[AgentSkillOut])
def list_skills(
    user: User = Depends(require_roles("admin")),
    db: Session = Depends(get_db),
) -> list[AgentSkill]:
    sync_builtin_skills(db)
    return list(db.scalars(select(AgentSkill).order_by(AgentSkill.source, AgentSkill.name)).all())


def _save_skill_directory(name: str, files: dict[str, str]) -> str:
    import pathlib

    root = pathlib.Path(uploaded_skills_dir()) / name
    if root.exists():
        raise HTTPException(status_code=409, detail=f"技能 {name} 已存在，请先删除")
    root.mkdir(parents=True)
    for relative_path, content in files.items():
        target = (root / relative_path).resolve()
        if not str(target).startswith(str(root.resolve())):
            raise HTTPException(status_code=422, detail="技能包含非法路径")
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
    return str(root)


@router.post("/skills", response_model=AgentSkillOut)
async def upload_skill(
    file: UploadFile = File(...),
    user: User = Depends(require_roles("admin")),
    db: Session = Depends(get_db),
):
    raw = await file.read()
    if len(raw) > SKILL_MAX_BYTES:
        raise HTTPException(status_code=422, detail="技能包超过 2MB 上限")
    files: dict[str, str] = {}
    if file.filename and file.filename.lower().endswith(".zip"):
        try:
            with zipfile.ZipFile(io.BytesIO(raw)) as archive:
                total = sum(info.file_size for info in archive.infolist())
                if total > SKILL_MAX_BYTES:
                    raise HTTPException(status_code=422, detail="技能包解压后超过 2MB 上限")
                for info in archive.infolist():
                    path = info.filename
                    if info.is_dir() or path.startswith("__MACOSX"):
                        continue
                    suffix = "." + path.rsplit(".", 1)[-1].lower() if "." in path else ""
                    if suffix not in SKILL_TEXT_SUFFIXES:
                        raise HTTPException(status_code=422, detail=f"仅允许文本文件（{path}）")
                    if ".." in path.split("/") or path.startswith("/"):
                        raise HTTPException(status_code=422, detail="技能包含非法路径")
                    files[path] = archive.read(info).decode("utf-8", errors="strict")
        except zipfile.BadZipFile as exc:
            raise HTTPException(status_code=422, detail="不是有效的 zip 文件") from exc
    else:
        files["SKILL.md"] = raw.decode("utf-8", errors="strict")

    skill_text = files.get("SKILL.md")
    if skill_text is None:
        for path, content in files.items():
            if path.endswith("SKILL.md"):
                skill_text = content
                break
    if skill_text is None:
        raise HTTPException(status_code=422, detail="技能包缺少 SKILL.md")

    meta, _body = parse_skill_md(skill_text)
    name = str(meta.get("name") or "").strip()
    description = str(meta.get("description") or "").strip()
    if not NAME_PATTERN.match(name):
        raise HTTPException(status_code=422, detail="SKILL.md 需要合法的 name（小写字母数字与连字符）")
    if not description:
        raise HTTPException(status_code=422, detail="SKILL.md 缺少 description")
    existing = db.scalar(select(AgentSkill).where(AgentSkill.name == name))
    if existing is not None:
        raise HTTPException(status_code=409, detail=f"技能 {name} 已存在")

    directory = _save_skill_directory(name, files)
    row = AgentSkill(
        name=name,
        title=str(meta.get("title") or name)[:200],
        description=description[:500],
        directory=directory,
        source="uploaded",
        enabled=True,
    )
    db.add(row)
    db.commit()
    return row


@router.patch("/skills/{skill_id}", response_model=AgentSkillOut)
def update_skill(
    skill_id: int,
    payload: AgentSkillUpdate,
    user: User = Depends(require_roles("admin")),
    db: Session = Depends(get_db),
):
    row = db.get(AgentSkill, skill_id)
    if row is None:
        raise HTTPException(status_code=404, detail="技能不存在")
    row.enabled = payload.enabled
    db.commit()
    return row


@router.delete("/skills/{skill_id}")
def delete_skill(
    skill_id: int,
    user: User = Depends(require_roles("admin")),
    db: Session = Depends(get_db),
) -> dict:
    row = db.get(AgentSkill, skill_id)
    if row is None:
        raise HTTPException(status_code=404, detail="技能不存在")
    if row.source == "builtin":
        raise HTTPException(status_code=422, detail="内置技能不可删除，可停用")
    import pathlib
    import shutil

    directory = pathlib.Path(row.directory)
    upload_root = pathlib.Path(uploaded_skills_dir()).resolve()
    if directory.is_dir() and str(directory.resolve()).startswith(str(upload_root)):
        shutil.rmtree(directory, ignore_errors=True)
    db.delete(row)
    db.commit()
    return {"ok": True}


# ---------- MCP 服务管理（admin） ----------


@router.get("/mcp", response_model=list[AgentMcpServerOut])
def list_mcp_servers(
    user: User = Depends(require_roles("admin")),
    db: Session = Depends(get_db),
) -> list[AgentMcpServer]:
    return list(db.scalars(select(AgentMcpServer).order_by(AgentMcpServer.name)).all())


@router.post("/mcp", response_model=AgentMcpServerOut)
def create_mcp_server(
    payload: AgentMcpServerCreate,
    user: User = Depends(require_roles("admin")),
    db: Session = Depends(get_db),
) -> AgentMcpServer:
    if db.scalar(select(AgentMcpServer).where(AgentMcpServer.name == payload.name)):
        raise HTTPException(status_code=409, detail="同名服务已存在")
    row = AgentMcpServer(
        name=payload.name,
        url=str(payload.url),
        headers=payload.headers,
        enabled=False,
        site_id=payload.site_id,
        remark=payload.remark,
        created_by=user.username,
    )
    db.add(row)
    db.commit()
    return row


@router.patch("/mcp/{server_id}", response_model=AgentMcpServerOut)
def update_mcp_server(
    server_id: int,
    payload: AgentMcpServerUpdate,
    user: User = Depends(require_roles("admin")),
    db: Session = Depends(get_db),
):
    row = db.get(AgentMcpServer, server_id)
    if row is None:
        raise HTTPException(status_code=404, detail="服务不存在")
    if payload.url is not None:
        row.url = str(payload.url)
    if payload.remark is not None:
        row.remark = payload.remark
    if payload.headers is not None:
        row.headers = payload.headers
    if payload.site_id is not None:
        row.site_id = payload.site_id
    if payload.enabled is not None:
        row.enabled = payload.enabled
    db.commit()
    return row


@router.delete("/mcp/{server_id}")
def delete_mcp_server(
    server_id: int,
    user: User = Depends(require_roles("admin")),
    db: Session = Depends(get_db),
) -> dict:
    row = db.get(AgentMcpServer, server_id)
    if row is None:
        raise HTTPException(status_code=404, detail="服务不存在")
    db.delete(row)
    db.commit()
    return {"ok": True}


@router.post("/mcp/{server_id}/test")
async def test_mcp_server(
    server_id: int,
    user: User = Depends(require_roles("admin")),
    db: Session = Depends(get_db),
) -> dict:
    row = db.get(AgentMcpServer, server_id)
    if row is None:
        raise HTTPException(status_code=404, detail="服务不存在")
    ok, tools, error = await mcp_service.record_probe(db, row)
    return {"ok": ok, "tools": tools, "error": error}


@router.get("/skills/directories")
def skill_directories(user: User = Depends(require_roles("admin"))) -> dict:
    return {"builtin": str(builtin_skills_dir()), "uploaded": str(uploaded_skills_dir())}
