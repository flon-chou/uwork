"""唤醒策略总线：空唤醒跳过、重复合并、终态熔断（§8.14/§8.18）。"""

from __future__ import annotations

from agentscope.app.message_bus import MessageBusKeys

from uwork_kernel.platform.wake_bus import WakeGate, WakePolicyMessageBus


async def _push_trigger(bus: WakePolicyMessageBus, session_id: str, kind: str = "wake") -> None:
    await bus.queue_push(
        MessageBusKeys.wakeup_queue(),
        {
            "user_id": "u",
            "session_id": session_id,
            "agent_id": "a",
            "kind": kind,
            "input": None,
        },
    )


async def _push_hint(bus: WakePolicyMessageBus, session_id: str) -> None:
    await bus.queue_push(MessageBusKeys.inbox(session_id), {"hint": "team-message"})


async def test_empty_inbox_wake_is_dropped_and_trigger_removed() -> None:
    bus = WakePolicyMessageBus()
    await _push_trigger(bus, "s-empty")
    entries = await bus.queue_drain(MessageBusKeys.wakeup_queue())
    assert entries == []
    assert await bus.queue_read(MessageBusKeys.wakeup_queue()) == []


async def test_wake_with_pending_inbox_is_kept() -> None:
    bus = WakePolicyMessageBus()
    await _push_hint(bus, "s-1")
    await _push_trigger(bus, "s-1")
    entries = await bus.queue_drain(MessageBusKeys.wakeup_queue())
    assert [payload["session_id"] for _, payload in entries] == ["s-1"]
    assert len(await bus.queue_read(MessageBusKeys.inbox("s-1"))) == 1


async def test_duplicate_wakes_for_same_session_coalesce_in_batch() -> None:
    bus = WakePolicyMessageBus()
    await _push_hint(bus, "s-1")
    await _push_trigger(bus, "s-1")
    await _push_trigger(bus, "s-1")
    entries = await bus.queue_drain(MessageBusKeys.wakeup_queue())
    assert len(entries) == 1


async def test_gated_wake_is_dropped_without_consuming_inbox() -> None:
    gate = WakeGate()
    bus = WakePolicyMessageBus(gate)
    await _push_hint(bus, "s-1")
    await _push_trigger(bus, "s-1")
    gate.block("s-1")
    assert await bus.queue_drain(MessageBusKeys.wakeup_queue()) == []
    assert len(await bus.queue_read(MessageBusKeys.inbox("s-1"))) == 1
    gate.unblock("s-1")
    await _push_trigger(bus, "s-1")
    assert len(await bus.queue_drain(MessageBusKeys.wakeup_queue())) == 1


async def test_non_wake_triggers_pass_through_even_when_gated() -> None:
    gate = WakeGate()
    bus = WakePolicyMessageBus(gate)
    gate.block("s-1")
    await _push_trigger(bus, "s-1", kind=MessageBusKeys.WAKEUP_KIND_QUEUED_MESSAGE)
    entries = await bus.queue_drain(MessageBusKeys.wakeup_queue())
    assert [payload["kind"] for _, payload in entries] == [
        MessageBusKeys.WAKEUP_KIND_QUEUED_MESSAGE
    ]
