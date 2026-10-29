"""Agent 问数、会话留痕、技能包与 MCP 扩展的接口测试。

LLM 模式用 pydantic-ai TestModel 代替真实模型，验证 agent 循环、
工具调用与留痕；未配置 LLM 时验证本地降级。
"""

from __future__ import annotations

import io
import json
import zipfile

import pytest

from app.services.agent import runtime as agent_runtime


def parse_sse(lines: list[str]) -> list[tuple[str, dict]]:
    events: list[tuple[str, dict]] = []
    current_event = ""
    for line in lines:
        if line.startswith("event: "):
            current_event = line[len("event: "):]
        elif line.startswith("data: "):
            events.append((current_event, json.loads(line[len("data: "):])))
    return events


def _stream_chat(client, headers, payload) -> list[tuple[str, dict]]:
    with client.stream("POST", "/api/assistant/chat", headers=headers, json=payload) as response:
        assert response.status_code == 200
        assert response.headers["content-type"].startswith("text/event-stream")
        lines = [line for line in response.iter_lines()]
    return parse_sse(lines)


def test_chat_local_mode_without_llm(client, admin_headers, site_id):
    """未配置 LLM 时走本地确定性回答，事件完整且不伪造模型。"""
    events = _stream_chat(client, admin_headers, {"site_id": site_id, "question": "当前水位是多少？"})
    names = [name for name, _ in events]
    assert names[0] == "message_start"
    assert events[0][1]["mode"] == "local"
    assert "text_delta" in names
    end = [payload for name, payload in events if name == "message_end"][0]
    assert end["mode"] == "local" and end["model"] == "local" and not end["error"]
    text = "".join(payload["delta"] for name, payload in events if name == "text_delta")
    assert "水位" in text or "暂无" in text


def test_chat_llm_mode_with_test_model(client, admin_headers, site_id, monkeypatch):
    """LLM 模式：TestModel 驱动 agent 循环，工具调用与留痕事件齐全。"""
    from pydantic_ai.models.test import TestModel

    monkeypatch.setattr(agent_runtime, "llm_configured", lambda: True)
    monkeypatch.setattr(chat_module(), "llm_configured", lambda: True)
    monkeypatch.setattr(agent_runtime, "_build_model", lambda: TestModel(call_tools="all"))

    events = _stream_chat(
        client, admin_headers, {"site_id": site_id, "question": "帮我查当前水情"}
    )
    names = [name for name, _ in events]
    assert names[0] == "message_start" and events[0][1]["mode"] == "llm"
    assert "tool_call" in names
    tool_sources = {payload["source"] for name, payload in events if name == "tool_call"}
    assert "builtin" in tool_sources
    assert "message_end" in names
    conversation_id = events[0][1]["conversation_id"]

    # 第二轮续接同一会话
    events2 = _stream_chat(
        client,
        admin_headers,
        {"site_id": site_id, "question": "再看一下预警", "conversation_id": conversation_id},
    )
    assert events2[0][1]["conversation_id"] == conversation_id

    # 会话消息留痕
    response = client.get(f"/api/assistant/conversations/{conversation_id}/messages", headers=admin_headers)
    assert response.status_code == 200
    messages = response.json()
    assert len(messages) >= 4  # 两轮 user/assistant
    roles = [message["role"] for message in messages]
    assert roles[:2] == ["user", "assistant"]
    assistant_parts = messages[1]["content"]
    assert any(part["type"] == "tool_call" for part in assistant_parts)


def chat_module():
    from app.services.agent import chat

    return chat


def test_chat_site_isolation_and_conversation_ownership(client, manager_headers, site_id):
    """无权限站点 403；他人会话 404。"""
    response = client.post(
        "/api/assistant/chat",
        headers=manager_headers,
        json={"site_id": 99999, "question": "水位"},
    )
    assert response.status_code in (403, 404)

    events = _stream_chat(client, manager_headers, {"site_id": site_id, "question": "巡检待办"})
    conversation_id = events[0][1]["conversation_id"]
    viewer = client.post("/api/auth/login", json={"username": "viewer", "password": "viewer123"}).json()
    viewer_headers = {"Authorization": f"Bearer {viewer['access_token']}"}
    response = client.post(
        "/api/assistant/chat",
        headers=viewer_headers,
        json={"site_id": site_id, "question": "水位", "conversation_id": conversation_id},
    )
    assert response.status_code == 404


def test_conversation_list_and_delete(client, admin_headers, site_id):
    events = _stream_chat(client, admin_headers, {"site_id": site_id, "question": "测站在线情况"})
    conversation_id = events[0][1]["conversation_id"]
    response = client.get("/api/assistant/conversations", headers=admin_headers, params={"site_id": site_id})
    assert response.status_code == 200
    assert any(item["id"] == conversation_id for item in response.json())

    response = client.delete(f"/api/assistant/conversations/{conversation_id}", headers=admin_headers)
    assert response.status_code == 200
    response = client.get(f"/api/assistant/conversations/{conversation_id}/messages", headers=admin_headers)
    assert response.status_code == 404


def test_capabilities_lists_tools_skills_mcp(client, admin_headers, site_id):
    response = client.get("/api/assistant/capabilities", headers=admin_headers, params={"site_id": site_id})
    assert response.status_code == 200
    data = response.json()
    assert data["llm_configured"] is False
    tool_names = {tool["name"] for tool in data["tools"]}
    assert "get_latest_water_level" in tool_names and "search_knowledge" in tool_names
    skill_names = {skill["name"] for skill in data["skills"]}
    assert {"sl651-fieldguide", "flood-limit-qa", "daily-duty"} <= skill_names
    assert isinstance(data["mcp_servers"], list)


def test_skill_upload_toggle_delete_and_rbac(client, admin_headers, viewer_headers):
    """内置技能登记；上传/启停/删除技能包；非 admin 403。"""
    response = client.get("/api/assistant/skills", headers=admin_headers)
    assert response.status_code == 200
    builtin = [skill for skill in response.json() if skill["source"] == "builtin"]
    assert {skill["name"] for skill in builtin} >= {"sl651-fieldguide", "flood-limit-qa", "daily-duty"}
    builtin_id = builtin[0]["id"]

    response = client.patch(f"/api/assistant/skills/{builtin_id}", headers=admin_headers, json={"enabled": False})
    assert response.status_code == 200 and response.json()["enabled"] is False
    response = client.delete(f"/api/assistant/skills/{builtin_id}", headers=admin_headers)
    assert response.status_code == 422  # 内置技能不可删除
    client.patch(f"/api/assistant/skills/{builtin_id}", headers=admin_headers, json={"enabled": True})

    assert client.get("/api/assistant/skills", headers=viewer_headers).status_code == 403

    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr(
            "SKILL.md",
            "---\nname: demo-skill\ndescription: 演示上传技能\n---\n# 演示技能\n要点一。\n",
        )
        archive.writestr("notes.md", "补充说明")
    buffer.seek(0)
    response = client.post(
        "/api/assistant/skills",
        headers=admin_headers,
        files={"file": ("demo-skill.zip", buffer, "application/zip")},
    )
    assert response.status_code == 200
    uploaded = response.json()
    assert uploaded["name"] == "demo-skill" and uploaded["source"] == "uploaded" and uploaded["enabled"]

    # 同名重复上传 409
    buffer.seek(0)
    response = client.post(
        "/api/assistant/skills",
        headers=admin_headers,
        files={"file": ("demo-skill.zip", buffer, "application/zip")},
    )
    assert response.status_code == 409

    response = client.delete(f"/api/assistant/skills/{uploaded['id']}", headers=admin_headers)
    assert response.status_code == 200


def test_skill_upload_rejects_binary_and_missing_meta(client, admin_headers):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("evil.exe", b"\x00\x01")
        archive.writestr("SKILL.md", "---\nname: bad\ndescription: d\n---\nbody")
    buffer.seek(0)
    response = client.post(
        "/api/assistant/skills",
        headers=admin_headers,
        files={"file": ("bad.zip", buffer, "application/zip")},
    )
    assert response.status_code == 422

    response = client.post(
        "/api/assistant/skills",
        headers=admin_headers,
        files={"file": ("SKILL.md", b"no frontmatter here", "text/markdown")},
    )
    assert response.status_code == 422


def test_mcp_crud_test_and_gating(client, admin_headers, viewer_headers):
    response = client.get("/api/assistant/mcp", headers=viewer_headers)
    assert response.status_code == 403

    response = client.post(
        "/api/assistant/mcp",
        headers=admin_headers,
        json={"name": "video-analysis", "url": "http://127.0.0.1:59999/mcp", "remark": "演示"},
    )
    assert response.status_code == 200
    server = response.json()
    assert server["enabled"] is False  # 默认关闭

    response = client.post(f"/api/assistant/mcp/{server['id']}/test", headers=admin_headers)
    assert response.status_code == 200
    data = response.json()
    assert data["ok"] is False and data["error"]

    response = client.patch(
        f"/api/assistant/mcp/{server['id']}", headers=admin_headers, json={"enabled": True}
    )
    assert response.status_code == 200 and response.json()["enabled"] is True

    response = client.delete(f"/api/assistant/mcp/{server['id']}", headers=admin_headers)
    assert response.status_code == 200
    assert client.get("/api/assistant/mcp", headers=admin_headers).json() == []


def test_chat_accepts_scene_context(client, admin_headers, site_id):
    """三维大屏带入的场景上下文只作为本轮提示，不应改变接口语义或落库内容。"""
    events = _stream_chat(
        client,
        admin_headers,
        {
            "site_id": site_id,
            "question": "这个测点正常吗？",
            "context": "选中测点：上游水位站 185.12 m；时间轴定位在 2026-10-29 22:00。",
        },
    )
    names = [name for name, _ in events]
    assert names[0] == "message_start"
    assert "message_end" in names
    end = [payload for name, payload in events if name == "message_end"][0]
    assert not end["error"]
