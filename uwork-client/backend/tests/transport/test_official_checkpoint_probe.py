"""轮中 checkpoint 不变性与续订重建（阶段 1 修复项 2）。

真实官方运行时（agentscope.app.create_app）＋仿真 OpenAI 上游＋探针慢工具：
- 真实进行中轮（工具执行被闸门卡住）内多点读取官方
  ``GET /sessions/{id}/messages``，断言 ``event_cursor`` 恒定（= 上一轮 checkpoint）；
- 内核 ``ChatSnapshotService`` 走真实官方接口（非 Stub）断言
  ``current_round != null`` 且 ``round_start_cursor == event_cursor``；
- 以该起点游标双路续订（``after=起点游标``）收集本轮完整事件，断言两路一致、
  REPLY_START/REPLY_END 各一次、包含工具执行与最终回答（不丢不重）；
- 轮终态后断言 checkpoint 已推进且助手消息已落库。

依据（官方 2.0.12 源码）：checkpoint 只在轮末 ``_persist()``
（``agentscope/app/_service/_chat.py`` upsert reply_msgs + registry_set + log_trim）
与装配失败路径推进；轮中用户消息落库不推进；messages 端点读 checkpoint registry。
"""

import asyncio
import inspect
import json
from pathlib import Path

import httpx

from tests.support import official_probe as probe
from tests.support.official_probe import (
    _FIRST_TOOL_ARGS,
    _FIRST_TOOL_NAME,
    ACCOUNT,
    SECRET,
    ProbedCredential,
    _build_fake_upstream,
    _get_port,
    _start_server,
    _stop_server,
    _user_text,
)
from uwork_kernel.platform.db import init_databases
from uwork_kernel.platform.identity import sign_ticket
from uwork_kernel.session.locks import SessionEditLocks
from uwork_kernel.session.snapshot import ChatSnapshotService
from uwork_kernel.transport.client import OfficialClient
from uwork_kernel.turn.store import PendingReplyStore


def _ticket_headers() -> dict[str, str]:
    return {"x-uwork-kernel-ticket": sign_ticket(SECRET, ACCOUNT)}


async def _wait_for(probe_fn, timeout_s: float, what: str):
    deadline = asyncio.get_running_loop().time() + timeout_s
    while asyncio.get_running_loop().time() < deadline:
        result = probe_fn()
        value = await result if inspect.isawaitable(result) else result
        if value:
            return value
        await asyncio.sleep(0.1)
    raise AssertionError(f"{what} 未在 {timeout_s}s 内出现")


def _assistant_texts(messages: list[dict]) -> str:
    texts: list[str] = []
    for message in messages:
        if message.get("role") != "assistant":
            continue
        for block in message.get("content") or []:
            if isinstance(block, dict) and block.get("type") == "text":
                texts.append(str(block.get("text", "")))
    return "\n".join(texts)


async def _messages(client: httpx.AsyncClient, session_id: str, agent_id: str) -> dict:
    response = await client.get(
        f"/sessions/{session_id}/messages",
        params={"agent_id": agent_id},
    )
    assert response.status_code == 200, response.text
    return response.json()


async def _collect_stream(
    base: str,
    ticket: dict[str, str],
    session_id: str,
    agent_id: str,
    after: str | None,
    ready: asyncio.Event,
    events: list[dict],
) -> None:
    params = {"agent_id": agent_id}
    if after is not None:
        params["after"] = after
    async with httpx.AsyncClient(
        base_url=base,
        headers=ticket,
        timeout=httpx.Timeout(30.0, read=None),
    ) as client:
        async with client.stream(
            "GET", f"/sessions/{session_id}/stream", params=params,
        ) as response:
            assert response.status_code == 200, response.text
            ready.set()
            async for line in response.aiter_lines():
                if not line.startswith("data: "):
                    continue
                payload = json.loads(line[len("data: "):])
                events.append(payload)
                if payload.get("type") == "REPLY_END":
                    return


async def test_round_checkpoint_invariance_and_resume(tmp_path: Path) -> None:
    from agentscope.app import create_app
    from agentscope.app.message_bus import InMemoryMessageBus
    from agentscope.app.storage import AsyncSQLAlchemyStorage
    from agentscope.app.workspace_manager import LocalWorkspaceManager

    from uwork_kernel.platform.identity import ticket_middleware_entry

    data_root = tmp_path / "data"
    data_root.mkdir()
    probe._UPSTREAM_CALLS.clear()
    probe._MIDDLEWARE_MODEL_CALLS[0] = 0
    probe.reset_tool_gate()
    original_tool = (_FIRST_TOOL_NAME, _FIRST_TOOL_ARGS)
    probe._FIRST_TOOL_NAME = "ProbeSlow"
    probe._FIRST_TOOL_ARGS = {}

    upstream = _start_server(_build_fake_upstream())
    upstream_base = f"http://127.0.0.1:{_get_port(upstream)}"
    app = create_app(
        storage=AsyncSQLAlchemyStorage(url=f"sqlite+aiosqlite:///{data_root / 'engine.db'}"),
        message_bus=InMemoryMessageBus(),
        workspace_manager=LocalWorkspaceManager(basedir=str(data_root)),
        extra_middlewares=[ticket_middleware_entry(SECRET, expected_account=ACCOUNT)],
        extra_credentials=[ProbedCredential],
        extra_agent_tools=probe._probe_tool_factory,
    )
    server = _start_server(app)
    base = f"http://127.0.0.1:{_get_port(server)}"
    ticket = _ticket_headers()
    chat_task: asyncio.Task | None = None
    stream_tasks: list[asyncio.Task] = []

    try:
        async with httpx.AsyncClient(base_url=base, headers=ticket, timeout=30) as client:
            credential = await client.post(
                "/credential/",
                json={
                    "data": {
                        "type": "uwork_probe_credential",
                        "api_key": "sk-probe",
                        "base_url": f"{upstream_base}/v1",
                    },
                },
            )
            assert credential.status_code == 201, credential.text
            credential_id = credential.json()["credential_id"]

            agent = await client.post("/agent/", json={"name": "checkpoint-probe-agent"})
            assert agent.status_code == 201, agent.text
            agent_id = agent.json()["agent_id"]

            session = await client.post(
                "/sessions/",
                json={
                    "agent_id": agent_id,
                    "name": "checkpoint-probe-session",
                    "chat_model_config": {
                        "type": "uwork_probe_credential",
                        "credential_id": credential_id,
                        "model": "probe-small",
                        "parameters": {},
                    },
                },
            )
            assert session.status_code == 201, session.text
            session_id = session.json()["session_id"]

            # 预热一轮：落库助手消息并推进 checkpoint（第二轮起点游标非空）。
            warm = await client.post(
                "/chat/",
                json={"agent_id": agent_id, "session_id": session_id,
                      "input": _user_text("预热轮：先完成一轮。")},
            )
            assert warm.status_code == 200, warm.text

            async def warm_done() -> dict | None:
                messages = await _messages(client, session_id, agent_id)
                if "probe-final-answer" not in _assistant_texts(messages.get("messages", [])):
                    return None
                cursor = messages.get("event_cursor")
                return messages if isinstance(cursor, str) else None

            warm_messages = await _wait_for(warm_done, 30, "预热轮落库与 checkpoint 推进")
            start_cursor = str(warm_messages["event_cursor"])

            # 第二轮：卡住工具执行；双路从起点游标续订。
            probe.enable_tool_gate()
            ready_a = asyncio.Event()
            ready_b = asyncio.Event()
            events_a: list[dict] = []
            events_b: list[dict] = []
            stream_tasks = [
                asyncio.create_task(
                    _collect_stream(
                        base, ticket, session_id, agent_id, start_cursor, ready_a, events_a,
                    )
                ),
                asyncio.create_task(
                    _collect_stream(
                        base, ticket, session_id, agent_id, start_cursor, ready_b, events_b,
                    )
                ),
            ]
            await asyncio.wait_for(asyncio.gather(ready_a.wait(), ready_b.wait()), 10)

            chat_task = asyncio.create_task(client.post(
                "/chat/",
                json={"agent_id": agent_id, "session_id": session_id,
                      "input": _user_text("第二轮：工具执行中读取 checkpoint。")},
            ))

            await _wait_for(
                lambda: _reply_start_of(events_a),
                10,
                "第二轮 REPLY_START",
            )
            reply_id = _reply_start_of(events_a)
            assert reply_id is not None

            # 轮内多点 1：首个事件后（REPLY_START 已发布），event_cursor 仍为起点。
            messages_after_start = await _messages(client, session_id, agent_id)
            assert messages_after_start["event_cursor"] == start_cursor

            # 轮内多点 2：工具执行中（闸门未放行），event_cursor 仍为起点。
            await asyncio.wait_for(asyncio.to_thread(probe._TOOL_ENTERED.wait, 15), 20)
            messages_in_tool = await _messages(client, session_id, agent_id)
            assert messages_in_tool["event_cursor"] == start_cursor

            # 内核快照走真实官方接口：current_round 存在且起点游标＝最新事件游标。
            account_dir = tmp_path / "account"
            init_databases(account_dir)
            PendingReplyStore(account_dir / "platform.db").upsert_started(
                reply_id, session_id, billable=False, batch_state="no",
            )
            snapshot = await ChatSnapshotService(
                account_id=ACCOUNT,
                db_path=account_dir / "platform.db",
                official=OfficialClient(app, ACCOUNT, secret=SECRET),
                locks=SessionEditLocks(),
            ).snapshot(session_id)
            assert snapshot["current_round"] is not None
            assert snapshot["event_cursor"] == start_cursor
            assert snapshot["round_start_cursor"] == start_cursor

            # 放行工具；等待本轮终态与两路续订收口。
            probe.release_tool_gate()
            response = await asyncio.wait_for(chat_task, 30)
            assert response.status_code == 200, response.text
            await asyncio.wait_for(asyncio.gather(*stream_tasks), 30)

            async def terminal() -> dict | None:
                messages = await _messages(client, session_id, agent_id)
                cursor = messages.get("event_cursor")
                if not isinstance(cursor, str) or cursor == start_cursor:
                    return None
                texts = _assistant_texts(messages.get("messages", []))
                if "第二轮：工具执行中读取 checkpoint。" not in "".join(
                    str(m.get("content", "")) for m in messages.get("messages", [])
                ):
                    return None
                return messages if texts.count("probe-final-answer") >= 2 else None

            terminal_messages = await _wait_for(terminal, 30, "第二轮终态落库与 checkpoint 推进")
            assert terminal_messages["event_cursor"] != start_cursor

        # 双路从起点游标续订：完整、一致、不丢不重。
        assert events_a == events_b
        types = [str(event.get("type", "")) for event in events_a]
        assert types.count("REPLY_START") == 1, types
        assert types.count("REPLY_END") == 1, types
        dumped = json.dumps(events_a, ensure_ascii=False)
        assert "ProbeSlow" in dumped
        assert "probe-slow-done" in dumped
        assert "probe-final-answer" in dumped
        end = next(event for event in events_a if event.get("type") == "REPLY_END")
        assert end.get("finished_reason") == "completed"
    finally:
        probe.release_tool_gate()
        if chat_task is not None and not chat_task.done():
            chat_task.cancel()
        for task in stream_tasks:
            if not task.done():
                task.cancel()
        await asyncio.gather(
            *([chat_task] if chat_task is not None else []),
            *stream_tasks,
            return_exceptions=True,
        )
        probe._FIRST_TOOL_NAME, probe._FIRST_TOOL_ARGS = original_tool
        probe.reset_tool_gate()
        _stop_server(server)
        _stop_server(upstream)


def _reply_start_of(events: list[dict]) -> str | None:
    for event in events:
        if event.get("type") == "REPLY_START":
            reply_id = event.get("reply_id")
            return str(reply_id) if isinstance(reply_id, str) else None
    return None