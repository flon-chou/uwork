"""官方自动命名与封账时序探针（2026-12 裁定 13；设计 §8.17.5/§8.14）。

真实官方 2.0.12 服务＋仿真上游：
1. 建会话不传 name → ``naming.auto=True``；首轮带文本后官方锁内生成 name 并
   ``auto=False``；首轮无文本跳过，留给后续带文本轮；PATCH name 终局化后不再覆盖。
2. 我方 ``RoundCloseCoordinator`` 不在 REPLY_END 置云端终态；outbox 在官方会话锁
   释放（含命名完成）后才 close，封账后无新网关调用；命名调用归属首轮。
"""

from __future__ import annotations

import asyncio
import json
import sqlite3
import time
from pathlib import Path
from typing import Any

import httpx
from agentscope.app.message_bus import InMemoryMessageBus, MessageBusKeys
from agentscope.app.workspace_manager import LocalWorkspaceManager

from tests.support import official_probe as probe
from tests.support.official_probe import (
    ACCOUNT,
    SECRET,
    ProbedCredential,
    _build_fake_upstream,
    _get_port,
    _start_server,
    _stop_server,
    _user_text,
    _wait_calls,
)
from tests.support.schema import create_platform_schema
from uwork_kernel.platform.assembly_timing import (
    TracedAgent,
    bind_assembly_session,
    mark_assembly,
)
from uwork_kernel.platform.identity import sign_ticket
from uwork_kernel.turn.admission import BillingRoundMiddleware
from uwork_kernel.turn.contract import RoundContextResolver
from uwork_kernel.turn.round import RoundCloseCoordinator
from uwork_kernel.turn.settle import SettleOutboxWorker
from uwork_kernel.turn.store import PendingReplyStore


class RecordingBilling:
    """云端计费替身：只记录 close；官方能力仍走真实运行时。"""

    def __init__(self) -> None:
        self.closes: list[tuple[str, str, str | None]] = []
        self.reads: list[str] = []

    def armed(self) -> bool:
        return True

    async def precheck(
        self, reply_id: str, session_id: str, space_id: str, model_id: str
    ) -> httpx.Response:
        return httpx.Response(200, json={"expires_at": None})

    async def checkpoint(self, reply_id: str) -> tuple[bool, str, str | None]:
        return False, "", None

    async def get_round(self, reply_id: str) -> dict[str, Any]:
        self.reads.append(reply_id)
        return {"reply_id": reply_id, "status": "open", "state_version": 1}

    async def close(
        self, reply_id: str, finished_reason: str, stop_reason: str | None = None
    ) -> httpx.Response:
        self.closes.append((reply_id, finished_reason, stop_reason))
        return httpx.Response(200, json={"status": "closed"})

    async def transition_execution(
        self, reply_id: str, state: str, version: int
    ) -> dict[str, Any]:
        return {"execution_state": state, "state_version": version + 1}


def _official_app(
    data_root: Path,
    *,
    extra_agent_middlewares=None,
    bus=None,
    workspace_manager=None,
    custom_agent_cls=None,
    extra_agent_tools=None,
):
    from agentscope.app import create_app
    from agentscope.app.message_bus import InMemoryMessageBus
    from agentscope.app.storage import AsyncSQLAlchemyStorage
    from agentscope.app.workspace_manager import LocalWorkspaceManager

    from uwork_kernel.platform.identity import ticket_middleware_entry

    bus = bus or InMemoryMessageBus()
    app = create_app(
        storage=AsyncSQLAlchemyStorage(url=f"sqlite+aiosqlite:///{data_root / 'engine.db'}"),
        message_bus=bus,
        workspace_manager=(
            workspace_manager or LocalWorkspaceManager(basedir=str(data_root))
        ),
        extra_middlewares=[ticket_middleware_entry(SECRET, expected_account=ACCOUNT)],
        extra_credentials=[ProbedCredential],
        extra_agent_middlewares=extra_agent_middlewares,
        extra_agent_tools=extra_agent_tools,
        custom_agent_cls=custom_agent_cls,
    )
    return app, bus


def _prepare_probe(tmp_path: Path) -> tuple[Path, str, str, Any]:
    data_root = tmp_path / "data"
    data_root.mkdir()
    read_target = data_root / "probe-note.txt"
    read_target.write_text("probe file content", encoding="utf-8")
    probe._READ_TARGET = str(read_target)
    probe._FIRST_TOOL_NAME = "Read"
    probe._FIRST_TOOL_ARGS = None
    probe._UPSTREAM_CALLS.clear()
    probe._MIDDLEWARE_MODEL_CALLS[0] = 0
    upstream = _start_server(_build_fake_upstream())
    return (
        data_root,
        f"http://127.0.0.1:{_get_port(upstream)}",
        sign_ticket(SECRET, ACCOUNT),
        upstream,
    )


def _create_agent_and_session(client: httpx.Client, upstream_base: str) -> tuple[str, str]:
    cred = client.post(
        "/credential/",
        json={
            "data": {
                "type": "uwork_probe_credential",
                "api_key": "sk-probe",
                "base_url": f"{upstream_base}/v1",
            }
        },
    )
    assert cred.status_code == 201, cred.text
    credential_id = cred.json()["credential_id"]
    agent = client.post("/agent/", json={"name": "probe-agent"})
    assert agent.status_code == 201, agent.text
    agent_id = agent.json()["agent_id"]
    session = client.post(
        "/sessions/",
        json={
            "agent_id": agent_id,
            "chat_model_config": {
                "type": "uwork_probe_credential",
                "credential_id": credential_id,
                "model": "probe-small",
                "parameters": {},
            },
        },
    )
    assert session.status_code == 201, session.text
    return agent_id, session.json()["session_id"]


def _session_config(client: httpx.Client, agent_id: str, session_id: str) -> dict[str, Any]:
    listed = client.get("/sessions/", params={"agent_id": agent_id})
    assert listed.status_code == 200, listed.text
    return next(
        item["session"]["config"] for item in listed.json()["sessions"]
        if item["session"]["id"] == session_id
    )


def test_official_naming_empty_then_text_then_manual_finalize(tmp_path: Path) -> None:
    data_root, upstream_base, ticket, upstream = _prepare_probe(tmp_path)
    app, _ = _official_app(data_root)
    server = _start_server(app)
    base = f"http://127.0.0.1:{_get_port(server)}"
    try:
        with httpx.Client(base_url=base, headers={"x-uwork-kernel-ticket": ticket},
                          trust_env=False, timeout=30) as client:
            agent_id, session_id = _create_agent_and_session(client, upstream_base)
            initial = _session_config(client, agent_id, session_id)
            assert initial["naming"]["auto"] is True
            placeholder = initial["name"]

            # ① 首轮无文本：官方跳过命名，留给后续带文本轮。
            assert client.post("/chat/", json={
                "agent_id": agent_id, "session_id": session_id,
                "input": _user_text(""),
            }).status_code == 200
            _wait_calls(lambda cs: any(x["kind"] == "final" for x in cs), 40, "无文本首轮")
            time.sleep(0.2)
            assert not [x for x in probe._UPSTREAM_CALLS if x["kind"] == "structured"]
            config = _session_config(client, agent_id, session_id)
            assert config["naming"]["auto"] is True
            assert config["name"] == placeholder

            # ② 后续带文本轮：官方命名落地，name 不再是时间戳。
            assert client.post("/chat/", json={
                "agent_id": agent_id, "session_id": session_id,
                "input": _user_text("请读取便签并总结。"),
            }).status_code == 200
            _wait_calls(lambda cs: any(x["kind"] == "structured" for x in cs), 40, "官方命名")
            deadline = time.monotonic() + 10
            config = _session_config(client, agent_id, session_id)
            while time.monotonic() < deadline and config["naming"]["auto"]:
                time.sleep(0.05)
                config = _session_config(client, agent_id, session_id)
            assert config["naming"]["auto"] is False
            assert config["name"] != placeholder
            assert config["name"] == "probe-value"  # 仿真上游按 title schema 回填

            # ③ PATCH name 终局化：官方 auto=False，后续轮不再覆盖。
            patched = client.patch(
                f"/sessions/{session_id}", params={"agent_id": agent_id},
                json={"name": "手动标题"},
            )
            assert patched.status_code == 200, patched.text
            before = len([x for x in probe._UPSTREAM_CALLS if x["kind"] == "structured"])
            assert client.post("/chat/", json={
                "agent_id": agent_id, "session_id": session_id,
                "input": _user_text("再聊一轮。"),
            }).status_code == 200
            _wait_calls(lambda cs: len([x for x in cs if x["kind"] == "final"]) >= 3, 40,
                        "手动改名后新一轮")
            time.sleep(0.2)
            assert len([x for x in probe._UPSTREAM_CALLS if x["kind"] == "structured"]) == before
            config = _session_config(client, agent_id, session_id)
            assert config["name"] == "手动标题"
            assert config["naming"]["auto"] is False
    finally:
        _stop_server(server)
        _stop_server(upstream)


async def test_close_waits_for_official_run_end_and_naming(tmp_path: Path) -> None:
    """封账在官方锁释放（含命名）后；命名成本归属首轮，封账后零新网关调用。"""
    data_root, upstream_base, ticket, upstream = _prepare_probe(tmp_path)
    db = tmp_path / "platform.db"
    create_platform_schema(db)
    pending = PendingReplyStore(db)
    billing = RecordingBilling()
    coordinator = RoundCloseCoordinator(pending, db_path=db, cloud=billing)
    resolver = RoundContextResolver(lambda _wid: ("sp-1", "active"))
    bus = InMemoryMessageBus()

    class MarkingWorkspaceManager(LocalWorkspaceManager):
        async def get_workspace(self, user_id, agent_id, session_id, workspace_id=None):
            if session_id and await bus.is_locked(MessageBusKeys.session_lock(session_id)):
                mark_assembly("workspace", session_id)
            return await super().get_workspace(
                user_id, agent_id, session_id, workspace_id
            )

    async def _workspace_id_of(
        user_id: str, agent_id: str, session_id: str
    ) -> str | None:
        return "uwdraft-naming"

    async def factory(user_id: str, agent_id: str, session_id: str):
        mark_assembly("factory", session_id)
        bind_assembly_session(session_id)
        return [
            BillingRoundMiddleware(
                billing, pending, coordinator, resolver, session_id, db, bus,
                user_id, agent_id, _workspace_id_of,
            ),
        ]

    async def tools(user_id: str, agent_id: str, session_id: str):
        mark_assembly("tools", session_id)
        return []

    app, bus = _official_app(
        data_root,
        extra_agent_middlewares=factory,
        bus=bus,
        workspace_manager=MarkingWorkspaceManager(basedir=str(data_root)),
        custom_agent_cls=TracedAgent,
        extra_agent_tools=tools,
    )
    server = _start_server(app)
    base = f"http://127.0.0.1:{_get_port(server)}"
    try:
        with httpx.Client(base_url=base, headers={"x-uwork-kernel-ticket": ticket},
                          trust_env=False, timeout=30) as client:
            agent_id, session_id = _create_agent_and_session(client, upstream_base)
            mark_assembly("sent", session_id)
            assert client.post("/chat/", json={
                "agent_id": agent_id, "session_id": session_id,
                "input": _user_text("请读取便签。"),
            }).status_code == 200
            calls = _wait_calls(
                lambda cs: (
                    any(x["kind"] == "final" for x in cs)
                    and any(x["kind"] == "structured" for x in cs)
                ),
                40,
                "终态回复＋官方命名",
            )
            final_call = next(x for x in calls if x["kind"] == "final")
            naming_call = next(x for x in calls if x["kind"] == "structured")
            assert naming_call["reply_id"] == final_call["reply_id"]
            assert naming_call["reply_id"] != "unattributed"

            # 官方命名已调用，但我方 outbox 尚未封账（不在 REPLY_END 即封账）。
            assert billing.closes == []
            # 本地终态/计时仍在 REPLY_END 定格（阶段 2 契约不受云端封账延迟影响）。
            record = pending.get(naming_call["reply_id"])
            assert record is not None and record.run_state == "terminal"
            assert record.terminal_at is not None
            assembly = json.loads(record.monitor_json or "{}").get("assembly")
            assert [item["key"] for item in assembly["segments"]] == [
                "S1", "S2", "S3", "S4", "S5", "S6",
            ]
            assert assembly["total_ms"] > 0
            with sqlite3.connect(db) as conn:
                outbox = conn.execute(
                    "SELECT status FROM business_settle_outbox WHERE reply_id=?",
                    (naming_call["reply_id"],),
                ).fetchone()
            assert outbox == ("pending",)

            async def run_active(session_id: str) -> bool:
                from agentscope.app.message_bus import MessageBusKeys

                return await bus.is_locked(MessageBusKeys.session_lock(session_id))

            worker = SettleOutboxWorker(
                db, pending, billing, coordinator, run_active=run_active
            )
            deadline = time.monotonic() + 10
            while time.monotonic() < deadline and not billing.closes:
                await worker.run_once()
                if not billing.closes:
                    await asyncio.sleep(0.05)
            assert billing.closes, "官方运行结束后 outbox 仍未封账"
            closed_at = len(probe._UPSTREAM_CALLS)
            await asyncio.sleep(0.3)
            assert len(probe._UPSTREAM_CALLS) == closed_at, "封账后出现新网关调用"
            assert len(billing.closes) == 1
    finally:
        _stop_server(server)
        _stop_server(upstream)


