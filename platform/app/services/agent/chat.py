"""Agent 对话流程：SSE 事件流、会话留痕与多轮续接。

事件协议（每条形如 `event: <type>\\ndata: <json>\\n\\n`）：
- message_start {conversation_id, mode}   mode = llm | local
- tool_call    {name, args, source}       source = builtin | skill | mcp:<server>
- tool_result  {name, summary, source}
- text_delta   {delta}
- message_end  {message_id, model, error}
- error        {message}
"""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import AsyncGenerator, Callable

from pydantic_ai import messages as pa_messages
from sqlalchemy.orm import Session

from ...config import platform_now, settings
from ...models import AgentConversation, AgentMessage
from .. import assistant as legacy_assistant
from . import mcp as mcp_service
from .runtime import SiteRef, UserRef, build_agent, llm_configured
from .skills import active_skills

logger = logging.getLogger("uvicorn.app.agent.chat")

MAX_SUMMARY_LENGTH = 400
# 会话历史上限：多轮对话与工具返回全文会把 history_json 与每轮上下文撑到无上限，
# 超限后轻则请求超模型上下文，重则 DB 单行膨胀拖慢加载。这里按「用户提问」边界截断。
MAX_HISTORY_MESSAGES = 40
MAX_HISTORY_BYTES = 200_000


def _history_tail(messages: list) -> list:
    """保留最近的会话历史，只在用户提问边界上截断，保证工具调用/返回配对完整。"""
    cut_points = [
        index
        for index, message in enumerate(messages)
        if isinstance(message, pa_messages.ModelRequest)
        and any(isinstance(part, pa_messages.UserPromptPart) for part in message.parts)
    ] + [len(messages)]
    start = 0
    for cut in cut_points:
        if len(messages) - cut <= MAX_HISTORY_MESSAGES:
            start = cut
            break
    tail = messages[start:]
    while start > 0 and len(pa_messages.ModelMessagesTypeAdapter.dump_json(tail)) > MAX_HISTORY_BYTES:
        earlier = [cut for cut in cut_points if cut < start]
        if not earlier:
            break
        start = earlier[-1]
        tail = messages[start:]
    return tail


class ConversationNotFound(Exception):
    pass


def sse(event: str, payload: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(payload, ensure_ascii=False, default=str)}\n\n"


def _tool_source(tool_name: str, builtin_names: set[str], mcp_servers: list[str]) -> str:
    if tool_name == "load_skill":
        return "skill"
    if tool_name in builtin_names:
        return "builtin"
    for server in mcp_servers:
        if tool_name.startswith(f"mcp-{server}") or tool_name.startswith(f"{server}_") or tool_name.startswith(f"{server}-"):
            return f"mcp:{server}"
    return "external"


def _truncate(text: str, limit: int = MAX_SUMMARY_LENGTH) -> str:
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _resolve_conversation(db: Session, conversation_id: int | None, user: UserRef, site: SiteRef) -> AgentConversation:
    """加载既有会话（校验属主与站点）或创建新会话。"""
    if conversation_id is not None:
        conv = db.get(AgentConversation, conversation_id)
        if conv is None or conv.user_id != user.id or conv.site_id != site.id:
            raise ConversationNotFound("会话不存在")
        conv.updated_at = platform_now()
        return conv
    return AgentConversation(user_id=user.id, site_id=site.id, title="")


async def stream_chat(
    session_factory: Callable[[], Session],
    user: UserRef,
    site: SiteRef,
    question: str,
    conversation_id: int | None,
    scene_context: str | None = None,
) -> AsyncGenerator[str, None]:
    """执行一轮问数并产出 SSE 流。conversation_id 无效时抛 ConversationNotFound 由端点转 404。"""

    def run_db(fn):
        def execute():
            db = session_factory()
            try:
                return fn(db)
            finally:
                db.close()

        return asyncio.to_thread(execute)

    def prepare(db: Session) -> int:
        conv = _resolve_conversation(db, conversation_id, user, site)
        if not conv.title:
            conv.title = question[:60]
        db.add(conv)
        db.flush()
        db.add(AgentMessage(conversation_id=conv.id, role="user", content=[{"type": "text", "text": question}]))
        db.commit()
        return conv.id

    try:
        conv_id = await run_db(prepare)
    except ConversationNotFound:
        raise
    except Exception as exc:
        logger.exception("conversation prepare failed")
        yield sse("error", {"message": f"会话写入失败：{exc}"})
        return

    if not llm_configured():
        yield sse("message_start", {"conversation_id": conv_id, "mode": "local"})

        def answer_local(db: Session) -> dict:
            site_row = legacy_site_lookup(db, site)
            return legacy_assistant.answer_question(db, site_row, question)

        try:
            answer = await run_db(answer_local)
        except ConversationNotFound:
            raise
        except Exception as exc:
            logger.exception("local answer failed")
            yield sse("error", {"message": f"本地回答失败：{exc}"})
            return
        yield sse("text_delta", {"delta": answer["answer"]})

        def persist_local(db: Session) -> int:
            message = AgentMessage(
                conversation_id=conv_id,
                role="assistant",
                content=[{"type": "text", "text": answer["answer"]}],
                model_name="local",
            )
            db.add(message)
            db.commit()
            return message.id

        message_id = await run_db(persist_local)
        yield sse("message_end", {"message_id": message_id, "model": "local", "mode": "local", "error": ""})
        return

    yield sse("message_start", {"conversation_id": conv_id, "mode": "llm"})

    def load_history(db: Session) -> tuple[str, list]:
        conv = db.get(AgentConversation, conv_id)
        return (conv.history_json if conv else "") or "", active_skills(db, site.id)

    history_json, skills = await run_db(load_history)
    try:
        # build_agent 内部有同步 DB 查询（站点状态、MCP 配置），放线程池避免阻塞事件循环
        agent, _warnings = await asyncio.to_thread(build_agent, session_factory, site, user, skills, scene_context)
    except Exception as exc:
        logger.exception("agent build failed")
        yield sse("error", {"message": f"Agent 初始化失败：{exc}"})
        return

    history = None
    if history_json:
        try:
            history = _history_tail(pa_messages.ModelMessagesTypeAdapter.validate_json(history_json))
        except Exception:
            history = None  # 历史损坏时重新开始，不让用户卡死

    builtin_names = {
        "get_latest_water_level", "get_latest_rainfall", "list_open_alarms", "get_inspection_summary",
        "list_open_hazards", "get_dike_overview", "get_station_status", "get_maintenance_summary",
        "search_knowledge", "load_skill",
    }

    def load_mcp_names(db: Session) -> list[str]:
        return [row.name for row in mcp_service.enabled_servers(db, site.id)]

    mcp_names = await run_db(load_mcp_names)

    parts: list[dict] = []
    model_error = ""
    try:
        async with agent.run_stream_events(question, message_history=history) as result_events:
            async for event in result_events:
                if isinstance(event, pa_messages.FunctionToolCallEvent):
                    name = event.part.tool_name
                    source = _tool_source(name, builtin_names, mcp_names)
                    args = event.part.args if isinstance(event.part.args, dict) else str(event.part.args)
                    parts.append({"type": "tool_call", "name": name, "args": args, "source": source})
                    yield sse("tool_call", {"name": name, "args": args, "source": source})
                elif isinstance(event, pa_messages.FunctionToolResultEvent):
                    name = event.part.tool_name
                    content = event.part.content if event.part.content is not None else ""
                    text = content if isinstance(content, str) else json.dumps(content, ensure_ascii=False, default=str)
                    source = _tool_source(name, builtin_names, mcp_names)
                    parts.append({"type": "tool_result", "name": name, "content": text, "source": source})
                    yield sse("tool_result", {"name": name, "summary": _truncate(text), "source": source})
                elif isinstance(event, pa_messages.PartStartEvent) and isinstance(event.part, pa_messages.TextPart):
                    if event.part.content:
                        parts.append({"type": "text", "text": event.part.content})
                        yield sse("text_delta", {"delta": event.part.content})
                elif isinstance(event, pa_messages.PartDeltaEvent) and isinstance(event.delta, pa_messages.TextPartDelta):
                    delta = event.delta.content_delta or ""
                    if delta:
                        if parts and parts[-1]["type"] == "text":
                            parts[-1]["text"] += delta
                        else:
                            parts.append({"type": "text", "text": delta})
                        yield sse("text_delta", {"delta": delta})
            final = result_events.result
        history_blob = pa_messages.ModelMessagesTypeAdapter.dump_json(_history_tail(final.all_messages())).decode("utf-8")
    except Exception as exc:
        logger.exception("agent run failed")
        model_error = str(exc)[:255]
        history_blob = ""
        yield sse("error", {"message": f"大模型调用失败：{model_error}"})

    def persist(db: Session) -> int:
        conv = db.get(AgentConversation, conv_id)
        if conv is not None:
            conv.updated_at = platform_now()
            if history_blob:
                conv.history_json = history_blob
        message = AgentMessage(
            conversation_id=conv_id,
            role="assistant",
            content=parts or [{"type": "text", "text": ""}],
            model_name=settings.llm_model,
            error=model_error,
        )
        db.add(message)
        db.commit()
        return message.id

    try:
        message_id = await run_db(persist)
    except Exception as exc:
        logger.exception("agent result persist failed")
        message_id = 0
    yield sse(
        "message_end",
        {"message_id": message_id, "model": settings.llm_model, "mode": "llm", "error": model_error},
    )


def legacy_site_lookup(db: Session, site: SiteRef):
    """本地降级回答复用旧服务签名（需要 Site ORM 行）。"""
    from ...models import Site

    row = db.get(Site, site.id)
    if row is None:
        raise ConversationNotFound("水库不存在")
    return row
