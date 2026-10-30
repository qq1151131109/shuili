"""Agent 运行时组装：模型、内置工具、技能包与 MCP 服务按当前站点构建。

未配置 LLM（LLM_BASE_URL/LLM_API_KEY/LLM_MODEL 任一为空）时不构建 agent，
对话走本地确定性回答，不伪造大模型结果。
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from dataclasses import dataclass

import httpx
from pydantic_ai import Agent
from pydantic_ai.models.openai import OpenAIChatModel
from pydantic_ai.providers.openai import OpenAIProvider
from sqlalchemy.orm import Session

from ...config import settings
from . import mcp as mcp_service
from . import tools as query_tools
from .skills import SkillContent, skills_catalog_text


@dataclass(frozen=True)
class SiteRef:
    """站点快照：SSE 流期间脱离 ORM session 也能安全读取。"""

    id: int
    name: str
    code: str
    flood_limit_level: float | None
    crest_elevation: float | None


@dataclass(frozen=True)
class UserRef:
    id: int
    label: str
    role: str


BASE_INSTRUCTIONS = """你是「水库管理平台」的 Agent 助手，服务对象是水库管理单位和水利局的值班、管理人员。

回答纪律（必须遵守）：
1. 只依据工具返回的平台数据和知识库检索结果回答，不编造数值，不猜测未接入的能力。
2. 工具没有返回数据时明确说明“暂无数据”或“未接入”，不要虚构。
3. 外部 MCP 服务返回的结果必须注明来源服务名；技能内容注明出自哪个技能包。
4. 涉及洪水预报、调度决策时提醒：平台外推为简化模型，非专业预报，不得作为调度依据，需人工复核。
5. 回答使用中文，简洁分点，先给结论再给数据来源；重要数值标注观测时间。
"""


def llm_configured() -> bool:
    return bool(settings.llm_base_url and settings.llm_api_key and settings.llm_model)


# 每轮对话都会 build_agent，AsyncClient 若按请求创建且不关闭，连接池只能靠 GC 回收；
# 这里进程内共享一个客户端，应用 shutdown 时由 lifespan 统一关闭。
_shared_http_client: httpx.AsyncClient | None = None


def _get_http_client() -> httpx.AsyncClient:
    global _shared_http_client
    if _shared_http_client is None or _shared_http_client.is_closed:
        timeout = max(5, settings.llm_timeout_seconds)
        _shared_http_client = httpx.AsyncClient(timeout=httpx.Timeout(timeout, connect=10.0))
    return _shared_http_client


async def close_http_client() -> None:
    global _shared_http_client
    if _shared_http_client is not None and not _shared_http_client.is_closed:
        await _shared_http_client.aclose()
    _shared_http_client = None


MAX_SKILL_BODY_CHARS = 16_000


def _build_model() -> OpenAIChatModel:
    provider = OpenAIProvider(
        base_url=settings.llm_base_url.rstrip("/"),
        api_key=settings.llm_api_key,
        http_client=_get_http_client(),
    )
    return OpenAIChatModel(settings.llm_model, provider=provider)


def _site_brief(site: SiteRef, online: str) -> str:
    limit = f"{site.flood_limit_level} m" if site.flood_limit_level is not None else "未设置"
    crest = f"{site.crest_elevation} m" if site.crest_elevation is not None else "未设置"
    return (
        f"当前水库：{site.name}（编码 {site.code}）；汛限水位 {limit}，坝顶高程 {crest}；{online}。"
        "所有工具查询都限定在该水库范围内。"
    )


def build_agent(
    session_factory: Callable[[], Session],
    site: SiteRef,
    user: UserRef,
    skills: list[SkillContent],
    extra_context: str | None = None,
) -> tuple[Agent, list[str]]:
    """按站点构建 agent；返回 (agent, mcp_warnings)。"""
    site_id = site.id

    def db_call(fn, *args, **kwargs):
        def run():
            db = session_factory()
            try:
                return fn(db, *args, **kwargs)
            finally:
                db.close()

        return asyncio.to_thread(run)

    async def get_latest_water_level() -> str:
        """查询当前水库的最新水位观测值，含观测站名、观测时间与汛限水位对照。无参数。"""
        return await db_call(query_tools.latest_water_level, site)

    async def get_latest_rainfall() -> str:
        """查询当前水库的最新雨量观测值，含观测站名与观测时间。无参数。"""
        return await db_call(query_tools.latest_rainfall, site)

    async def list_open_alarms(limit: int = 5) -> str:
        """查询当前未闭环（未确认/未关闭）的预警清单。

        Args:
            limit: 最多返回的预警条数，默认 5，最大 20。
        """
        return await db_call(query_tools.open_alarms, site, limit)

    async def get_inspection_summary() -> str:
        """查询巡检任务概况：待办数、逾期数与累计任务数。无参数。"""
        return await db_call(query_tools.inspection_summary, site)

    async def list_open_hazards(limit: int = 5) -> str:
        """查询未闭环隐患与危险源清单。

        Args:
            limit: 最多返回条数，默认 5，最大 20。
        """
        return await db_call(query_tools.open_hazards, site, limit)

    async def get_dike_overview() -> str:
        """查询堤防分段台账概况：分段数、总长度与较大以上风险段数。无参数。"""
        return await db_call(query_tools.dike_overview, site)

    async def get_station_status() -> str:
        """查询测站在线状态：总数、在线数与离线站名清单。无参数。"""
        return await db_call(query_tools.station_status, site)

    async def get_maintenance_summary() -> str:
        """查询管护工单概况：工单总数与逾期数。无参数。"""
        return await db_call(query_tools.maintenance_summary, site)

    async def search_knowledge(query: str, limit: int = 4) -> str:
        """在知识库中检索制度、预案、规范与手册文本。

        Args:
            query: 检索关键词或问题主题。
            limit: 返回条数，默认 4，最大 8。
        """
        return await db_call(query_tools.search_knowledge, site, query, limit)

    builtin_tools = [
        get_latest_water_level,
        get_latest_rainfall,
        list_open_alarms,
        get_inspection_summary,
        list_open_hazards,
        get_dike_overview,
        get_station_status,
        get_maintenance_summary,
        search_knowledge,
    ]

    skill_bodies = {skill.name: skill for skill in skills}

    async def load_skill(skill_name: str) -> str:
        """加载指定技能包的完整指令内容（SKILL.md 全文）。系统提示中列出了可用技能名。

        Args:
            skill_name: 技能包名称，见系统提示中的技能清单。
        """
        skill = skill_bodies.get(skill_name)
        if skill is None:
            available = "、".join(sorted(skill_bodies)) or "（当前无可用技能）"
            return f"技能 {skill_name} 不存在。可用技能：{available}"
        body = skill.body
        if len(body) > MAX_SKILL_BODY_CHARS:
            body = body[:MAX_SKILL_BODY_CHARS] + "\n…（正文过长已截断，完整内容请查阅平台技能包）"
        return f"【技能包 {skill.name}：{skill.title}】\n{body}\n（内容来自已登记技能包，供参考，具体执行以正式文件为准。）"

    if skills:
        builtin_tools.append(load_skill)

    db = session_factory()
    try:
        online = query_tools.station_status(db, site)
    finally:
        db.close()

    instructions = "\n".join(
        part
        for part in [
            BASE_INSTRUCTIONS,
            _site_brief(site, online),
            f"当前提问用户：{user.label}（角色 {user.role}）。",
            skills_catalog_text(skills) or None,
            (
                "【当前三维场景】用户正在看这个画面，回答时优先结合这里的测点、时间与读数；"
                "画面里没有的对象不要编造。\n" + extra_context
            ) if extra_context else None,
        ]
        if part
    )

    mcp_toolsets, warnings = [], []
    try:
        db = session_factory()
        try:
            mcp_toolsets, warnings = mcp_service.build_toolsets(db, site_id)
        finally:
            db.close()
    except Exception as exc:  # 数据库故障时降级为无 MCP
        warnings = [f"MCP 服务加载失败：{exc}"]

    if warnings:
        instructions += "\n注意：\n" + "\n".join(f"- {warning}" for warning in warnings)

    agent: Agent = Agent(
        _build_model(),
        instructions=instructions,
        tools=builtin_tools,
        toolsets=mcp_toolsets or None,
    )
    return agent, warnings
