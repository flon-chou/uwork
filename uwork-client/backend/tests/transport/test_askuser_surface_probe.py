"""W2a 证据门：真实官方模型边界连续两次首问的工具名/schema 摘要/提示来源摘要。

只保留请求关联、工具名、schema SHA-256 与系统提示中的工具名命中，不保存提示或消息正文。
"""

from __future__ import annotations

import httpx

from tests.support import official_probe as probe
from tests.support.official_probe import (
    ACCOUNT,
    SECRET,
    ProbedCredential,
    _build_fake_upstream,
    _get_port,
    _probe_middleware_factory,
    _start_server,
    _stop_server,
    _user_text,
    _wait_calls,
)
from uwork_kernel.platform.identity import sign_ticket


def test_two_first_questions_keep_official_askuser_surface(tmp_path):
    """≥2 次连续首问：实际出网 tools 含 AskUser、无 AskUserQuestions；提示不污染。"""
    from types import SimpleNamespace

    from agentscope.app import create_app
    from agentscope.app.message_bus import InMemoryMessageBus
    from agentscope.app.storage import AsyncSQLAlchemyStorage
    from agentscope.app.workspace_manager import LocalWorkspaceManager

    from uwork_kernel.assembly.connectors import build_connector_wiring
    from uwork_kernel.platform.identity import ticket_middleware_entry
    from uwork_kernel.platform.prompt_architecture import build_prompt_layering_factory

    product_prompt_factory = build_prompt_layering_factory()

    async def middlewares(*args, **kwargs):
        return [
            *await product_prompt_factory(*args, **kwargs),
            *await _probe_middleware_factory(*args, **kwargs),
        ]

    data_root = tmp_path / "data"
    data_root.mkdir()
    read_target = data_root / "probe-note.txt"
    read_target.write_text("probe file content", encoding="utf-8")
    probe._READ_TARGET = str(read_target)
    probe._FIRST_TOOL_NAME = "Read"
    probe._FIRST_TOOL_ARGS = {"file_path": str(read_target)}
    probe._UPSTREAM_CALLS.clear()

    upstream = _start_server(_build_fake_upstream())
    upstream_base = f"http://127.0.0.1:{_get_port(upstream)}"
    bus = InMemoryMessageBus()

    async def _empty_attachment_tools(
        user_id: str, agent_id: str, session_id: str
    ) -> list:
        return []

    async def _no_workspace_id(
        _user_id: str, _agent_id: str, _session_id: str
    ) -> str | None:
        return None

    _preheat, _round_factory, extra_agent_tools = build_connector_wiring(
        connectors=SimpleNamespace(),
        pending=None,
        bus=bus,
        workspace_manager=SimpleNamespace(),
        account_id=ACCOUNT,
        attachment_tools=_empty_attachment_tools,
        workspace_id_of=_no_workspace_id,
    )
    app = create_app(
        storage=AsyncSQLAlchemyStorage(url=f"sqlite+aiosqlite:///{data_root / 'engine.db'}"),
        message_bus=bus,
        workspace_manager=LocalWorkspaceManager(basedir=str(data_root)),
        extra_middlewares=[ticket_middleware_entry(SECRET, expected_account=ACCOUNT)],
        extra_credentials=[ProbedCredential],
        extra_agent_middlewares=middlewares,
        extra_agent_tools=extra_agent_tools,
    )
    server = _start_server(app)
    base = f"http://127.0.0.1:{_get_port(server)}"
    ticket = {"x-uwork-kernel-ticket": sign_ticket(SECRET, ACCOUNT)}
    first_calls: list[dict] = []
    try:
        with httpx.Client(base_url=base, headers=ticket, trust_env=False, timeout=60) as c:
            cred = c.post("/credential/", json={"data": {
                "type": "uwork_probe_credential",
                "api_key": "sk-probe",
                "base_url": f"{upstream_base}/v1",
            }})
            assert cred.status_code == 201, cred.text
            credential_id = cred.json()["credential_id"]
            agent = c.post("/agent/", json={"name": "ask-surface-probe"})
            assert agent.status_code == 201, agent.text
            agent_id = agent.json()["agent_id"]

            for index in (1, 2):
                session = c.post("/sessions/", json={
                    "agent_id": agent_id,
                    "chat_model_config": {
                        "type": "uwork_probe_credential",
                        "credential_id": credential_id,
                        "model": "probe-small",
                        "parameters": {},
                    },
                })
                assert session.status_code == 201, session.text
                session_id = session.json()["session_id"]
                before = len(probe._UPSTREAM_CALLS)
                trigger = c.post("/chat/", json={
                    "agent_id": agent_id,
                    "session_id": session_id,
                    "input": _user_text(f"第{index}次首问：请读取便签。"),
                })
                assert trigger.status_code == 200, trigger.text
                calls = _wait_calls(
                    lambda cs, start=before: len(cs) > start
                    and any(x["kind"] == "first" for x in cs[start:]),
                    40,
                    f"第{index}次首问模型请求",
                )
                first = next(x for x in calls[before:] if x["kind"] == "first")
                first_calls.append(first)

        for first in first_calls:
            assert "AskUser" in first["tool_names"], first
            assert "AskUserQuestions" not in first["tool_names"], first
            assert isinstance(first["tool_schema_digest"], str)
            assert len(first["tool_schema_digest"]) == 64
            assert "AskUserQuestions" not in first["system_mentions"], first
            assert first["prompt_ask_recommendation"] is True, first

        # 两次首问的实际工具面一致（名称集合与 schema 摘要相同），排除单次偶发。
        assert [item["tool_names"] for item in first_calls] == [
            first_calls[0]["tool_names"], first_calls[0]["tool_names"],
        ]
        assert [item["tool_schema_digest"] for item in first_calls] == [
            first_calls[0]["tool_schema_digest"], first_calls[0]["tool_schema_digest"],
        ]
    finally:
        _stop_server(server)
        _stop_server(upstream)
