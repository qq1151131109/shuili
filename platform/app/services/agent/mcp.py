"""Agent 外部 MCP 服务挂载：仅服务端调用，浏览器不直连。

每个启用的 HTTP MCP server 构建一个 MCPToolset，工具名以服务名作前缀；
单个服务连接失败只降级不阻断整轮对话。
"""

from __future__ import annotations

import asyncio
import logging

from fastmcp import Client
from pydantic_ai.mcp import MCPToolset
from sqlalchemy import select
from sqlalchemy.orm import Session

from ...config import platform_now
from ...models import AgentMcpServer

logger = logging.getLogger("uvicorn.app.agent.mcp")

CONNECT_TIMEOUT_SECONDS = 5.0


def enabled_servers(db: Session, site_id: int | None = None) -> list[AgentMcpServer]:
    stmt = select(AgentMcpServer).where(AgentMcpServer.enabled.is_(True))
    return [
        row
        for row in db.scalars(stmt).all()
        if row.site_id is None or site_id is None or row.site_id == site_id
    ]


def build_toolsets(db: Session, site_id: int | None = None) -> tuple[list[MCPToolset], list[str]]:
    """构建启用的 MCP toolset；失败的服务返回警告信息，由调用方注入系统提示。"""
    toolsets: list[MCPToolset] = []
    warnings: list[str] = []
    for server in enabled_servers(db, site_id):
        try:
            toolsets.append(
                MCPToolset(
                    server.url,
                    id=f"mcp-{server.name}",
                    init_timeout=CONNECT_TIMEOUT_SECONDS,
                    headers={str(k): str(v) for k, v in (server.headers or {}).items()} or None,
                )
            )
        except Exception as exc:  # 构造失败：URL 非法等
            warnings.append(f"MCP 服务 {server.name} 挂载失败：{exc}")
            logger.warning("agent mcp toolset init failed name=%s error=%s", server.name, exc)
    return toolsets, warnings


async def probe_server(url: str, headers: dict | None = None) -> tuple[bool, list[str], str]:
    """连通性测试：初始化会话并列出工具清单。返回 (ok, tools, error)。"""
    try:
        async with asyncio.timeout(CONNECT_TIMEOUT_SECONDS):
            client = Client(url, headers={str(k): str(v) for k, v in (headers or {}).items()} or None)
            async with client:
                tools = await client.list_tools()
                return True, [tool.name for tool in tools], ""
    except Exception as exc:
        return False, [], str(exc)[:255]


async def record_probe(db: Session, server: AgentMcpServer) -> tuple[bool, list[str], str]:
    ok, tools, error = await probe_server(server.url, server.headers)
    server.last_check_at = platform_now()
    server.last_status = "ok" if ok else "error"
    server.last_error = error
    server.last_tools = tools
    db.commit()
    return ok, tools, error
