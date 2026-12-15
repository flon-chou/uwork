"""自定义模型免计费轮的守卫与封账判据（Task 4 适配：轮登记改由 pending 承担）。

原判据保持：BYOK（byok: 前缀）免计费轮不触发任何云端动作（无 precheck/
checkpoint/close）；平台 billable 轮保留守卫与统一收尾。轮生命周期由
BillingRoundMiddleware 在官方 REPLY_START 内联驱动（设计 §8.3）。
"""

from __future__ import annotations

import asyncio
import sqlite3
from pathlib import Path
from typing import Any

import httpx

from tests.support.schema import create_platform_schema
from uwork_kernel.turn.admission import BillingRoundMiddleware
from uwork_kernel.turn.contract import RoundContextResolver
from uwork_kernel.turn.round import RoundCloseCoordinator
from uwork_kernel.turn.store import PendingReplyStore


class _Billing:
    """预检/守卫替身：BYOK 用例断言云端零调用。"""

    def __init__(self) -> None:
        self.calls: list[tuple[str, str]] = []
        self.precheck_calls = 0

    def armed(self) -> bool:
        return True

    async def precheck(
        self, reply_id: str, session_id: str, space_id: str, model_id: str
    ) -> httpx.Response:
        self.precheck_calls += 1
        return httpx.Response(200, json={"reply_id": reply_id, "status": "open"})

    async def checkpoint(self, reply_id: str) -> tuple[bool, str, str | None]:
        self.calls.append(("checkpoint", reply_id))
        return False, "", None

    async def get_round(self, reply_id: str) -> dict:
        return {"reply_id": reply_id, "status": "open", "state_version": 1}

    async def transition_execution(
        self, reply_id: str, state: str, expected_state_version: int
    ) -> dict:
        self.calls.append(("transition", state))
        return {"execution_state": state, "state_version": expected_state_version + 1}


class _Model:
    def __init__(self, name: str, preference_key: str = "") -> None:
        self.model = name
        self.preference_key = preference_key
        self.reply_hint = "unattributed"


class _Agent:
    def __init__(self, model: Any) -> None:
        self.model = model


class _Event:
    def __init__(self, type_: str, **attrs: str) -> None:
        self.type = type_
        self.reply_id = "reply-fixed"
        self.session_id = "session-a"
        self.finished_reason = "completed"
        for key, value in attrs.items():
            setattr(self, key, value)


def _middleware(
    db: Path, billing: _Billing, model: _Model
) -> tuple[BillingRoundMiddleware, PendingReplyStore]:
    create_platform_schema(db)
    store = PendingReplyStore(db)
    cloud = _Billing() if model.preference_key.startswith("byok:") else billing
    coordinator = RoundCloseCoordinator(store, db_path=db, cloud=cloud)
    resolver = RoundContextResolver(lambda _wid: ("space-a", "active"))
    from agentscope.app.message_bus import InMemoryMessageBus

    async def _workspace_id_of(
        _user_id: str, _agent_id: str, _session_id: str
    ) -> str | None:
        return "uwdraft_a"

    middleware = BillingRoundMiddleware(
        billing, store, coordinator, resolver, "session-a", db, InMemoryMessageBus(),
        "user-a", "agent-a", _workspace_id_of,
    )
    return middleware, store


async def _run(middleware: BillingRoundMiddleware, agent: _Agent, billing: _Billing) -> list[Any]:
    events = [
        _Event("REPLY_START"),
        _Event("TOOL_CALL_START", tool_call_id="t"),
        _Event("REPLY_END"),
    ]

    async def next_handler(**_kwargs):
        for event in events:
            yield event

    return [event async for event in middleware.on_reply(agent, {}, next_handler)]


def test_free_round_skips_guard_and_close_and_sets_reply_hint(tmp_path: Path) -> None:
    billing = _Billing()
    model = _Model("byok-model", preference_key="byok:model-a")
    middleware, store = _middleware(tmp_path / "platform.db", billing, model)
    agent = _Agent(model)

    async def invoke() -> list[Any]:
        return await _run(middleware, agent, billing)

    out = asyncio.run(invoke())
    from agentscope.event import CustomEvent

    official_only = [e for e in out if not isinstance(e, CustomEvent)]
    assert [event.type for event in official_only] == [
        "REPLY_START",
        "TOOL_CALL_START",
        "REPLY_END",
    ]
    assert billing.precheck_calls == 0
    assert billing.calls == []  # 免计费轮：无 checkpoint、无云端转换
    assert model.reply_hint == "reply-fixed"  # BYOK 同官方 reply_id
    record = store.get("reply-fixed")
    assert record is not None
    assert record.billable is False
    assert record.run_state == "terminal"  # 走完本地生命周期（无财务 close）
    with sqlite3.connect(tmp_path / "platform.db") as conn:
        rows = conn.execute("SELECT 1 FROM business_settle_outbox").fetchall()
    assert rows == []


def test_billable_round_keeps_guard_and_close(tmp_path: Path) -> None:
    billing = _Billing()
    model = _Model("platform-model")
    db = tmp_path / "platform.db"
    middleware, store = _middleware(db, billing, model)

    async def invoke() -> list[Any]:
        return await _run(middleware, _Agent(model), billing)

    asyncio.run(invoke())
    assert billing.calls == [
        # 工具前 checkpoint；云端 terminal 由 outbox 在官方运行结束后置，不在 REPLY_END。
        ("checkpoint", "reply-fixed"),
    ]
    record = store.get("reply-fixed")
    assert record is not None
    assert record.run_state == "terminal"
    with sqlite3.connect(db) as conn:
        rows = conn.execute(
            "SELECT payload_json FROM business_settle_outbox"
        ).fetchall()
    assert len(rows) == 1
