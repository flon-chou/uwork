"""自定义模型免计费轮的守卫与封账判据。"""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

from uwork_kernel.billing_gate import BillingRoundMiddleware
from uwork_kernel.billing_round import RoundRegistry


class _Billing:
    def __init__(self) -> None:
        self.calls: list[tuple[str, str]] = []

    def armed(self) -> bool:
        return True

    async def checkpoint(self, reply_id: str) -> tuple[bool, str, str | None]:
        self.calls.append(("checkpoint", reply_id))
        return False, "", None

    async def close(self, reply_id: str, finished_reason: str) -> None:
        self.calls.append(("close", f"{reply_id}:{finished_reason}"))


def test_free_round_skips_guard_and_close_and_sets_reply_hint() -> None:
    registry = RoundRegistry()
    registry.open("session-a", "reply-a", "space-a", "custom:model-a", billable=False)
    billing = _Billing()
    middleware = BillingRoundMiddleware(billing, registry, "session-a")
    agent = SimpleNamespace(
        model=SimpleNamespace(reply_hint="unattributed", preference_key="custom:model-a")
    )

    async def call_next(**_kwargs):
        return "called"

    async def reply_next(**_kwargs):
        assert await middleware.on_model_call(agent, {}, call_next) == "called"
        yield "ok"

    async def invoke() -> list[str]:
        return [event async for event in middleware.on_reply(agent, {}, reply_next)]

    assert asyncio.run(invoke()) == ["ok"]
    assert billing.calls == []
    assert agent.model.reply_hint == "reply-a"
    assert registry.running("session-a") is None


def test_billable_round_keeps_guard_and_close() -> None:
    registry = RoundRegistry()
    registry.open("session-b", "reply-b", "space-b", "platform-model", billable=True)
    billing = _Billing()
    middleware = BillingRoundMiddleware(billing, registry, "session-b")
    agent = SimpleNamespace(model=SimpleNamespace(reply_hint="unattributed", preference_key=""))

    async def call_next(**_kwargs):
        return "called"

    async def reply_next(**_kwargs):
        assert await middleware.on_model_call(agent, {}, call_next) == "called"
        yield "ok"

    async def invoke() -> list[str]:
        return [event async for event in middleware.on_reply(agent, {}, reply_next)]

    assert asyncio.run(invoke()) == ["ok"]
    assert billing.calls == [
        ("checkpoint", "reply-b"),
        ("close", "reply-b:completed"),
    ]
    assert registry.running("session-b") is None
