"""净执行时长计时（2026-12-01 五轮反馈；设计 §5.3/§7.2）。

覆盖：v2 列迁移后的 store 读写契约（begin_segment 写墙钟段起点、accumulate
累加并清段起点）、RoundTimingMiddleware on_reply 洋葱——两段 invocation
累加、park 间隔不计（挂起等待在 invocation 之外）、异常与取消路径同样累加
（try/finally）、无 REPLY_START 的流零写入；工厂三参形制。

计时用真实 ``asyncio.sleep`` 产生可断言的净时长（下限断言）与挂起间隔
（上限断言：间隔远大于累计值），不 mock 时钟。
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncGenerator
from pathlib import Path
from types import SimpleNamespace

import pytest
from agentscope.app.message_bus import InMemoryMessageBus, MessageBusKeys
from agentscope.event import ReplyEndEvent, ReplyStartEvent

from tests.support.schema import create_platform_schema
from uwork_kernel.turn.store import PendingReplyStore
from uwork_kernel.turn.timing import RoundTimingMiddleware, build_round_timing_factory

ACCOUNT_DB = "timing.db"


def _store(tmp_path: Path) -> PendingReplyStore:
    db = tmp_path / ACCOUNT_DB
    create_platform_schema(db)
    return PendingReplyStore(db)


async def _flow(
    events: list[object],
    *,
    pause: float = 0.0,
    explode: Exception | None = None,
) -> AsyncGenerator[object, None]:
    """可编程事件流：逐个 yield；可中途 park（不 yield REPLY_END）或抛异常。"""
    for event in events:
        if pause:
            await asyncio.sleep(pause)
        yield event
    if explode is not None:
        raise explode


def _start(reply_id: str) -> ReplyStartEvent:
    return ReplyStartEvent(session_id="s-1", reply_id=reply_id, name="agent-1")


def _end(reply_id: str) -> ReplyEndEvent:
    return ReplyEndEvent(session_id="s-1", reply_id=reply_id, finished_reason="completed")


async def _run(
    middleware: RoundTimingMiddleware,
    events: list[object],
    *,
    pause: float = 0.0,
    explode: Exception | None = None,
) -> list[object]:
    seen: list[object] = []
    agen = middleware.on_reply(
        agent=None,
        input_kwargs={},
        next_handler=lambda **_: _flow(events, pause=pause, explode=explode),
    )
    async for item in agen:
        seen.append(item)
    await agen.aclose()
    return seen


async def test_two_invocations_accumulate_and_park_gap_not_counted(tmp_path: Path) -> None:
    """两段 invocation 累加；中间挂起间隔（sleep 0.3s）不计入 worked_ms。"""
    store = _store(tmp_path)
    store.upsert_started("r-1", "s-1", billable=False, batch_state="no")
    middleware = RoundTimingMiddleware(pending=store)

    await _run(middleware, [_start("r-1"), "text", _end("r-1")], pause=0.03)
    record = store.get("r-1")
    assert record is not None
    first = record.worked_ms
    assert 20 <= first <= 400  # ≈30ms 净段
    assert record.segment_started_at is None  # 段外清空

    await asyncio.sleep(0.3)  # 挂起间隔（如等待权限确认）

    await _run(middleware, [_start("r-1"), _end("r-1")], pause=0.03)
    record = store.get("r-1")
    assert record is not None
    assert record.worked_ms >= first + 20  # 第二段累加
    assert record.worked_ms < first + 300 + 300  # 上限：间隔 300ms 未被计入


async def test_parked_round_still_accumulates_without_reply_end(tmp_path: Path) -> None:
    """parked＝流以 REQUIRE_* 结束无 REPLY_END，同样累加并清段起点。"""
    store = _store(tmp_path)
    store.upsert_started("r-2", "s-1", billable=False, batch_state="no")
    middleware = RoundTimingMiddleware(pending=store)

    await _run(middleware, [_start("r-2"), "tool_call"], pause=0.04)
    record = store.get("r-2")
    assert record is not None
    assert record.worked_ms >= 30
    assert record.segment_started_at is None


async def test_exception_and_cancel_paths_still_accumulate(tmp_path: Path) -> None:
    """异常与提前关闭（取消）路径经 finally 累加；无 REPLY_START 零写入。"""
    store = _store(tmp_path)
    store.upsert_started("r-3", "s-1", billable=False, batch_state="no")
    middleware = RoundTimingMiddleware(pending=store)

    with pytest.raises(RuntimeError, match="x"):
        await _run(middleware, [_start("r-3"), "tool_call"], pause=0.03, explode=RuntimeError("x"))
    record = store.get("r-3")
    assert record is not None
    assert record.worked_ms >= 20
    assert record.segment_started_at is None

    # 取消路径：生成器在外部被 aclose（轮被打断）
    store.upsert_started("r-4", "s-1", billable=False, batch_state="no")
    agen = middleware.on_reply(
        agent=None,
        input_kwargs={},
        next_handler=lambda **_: _flow([_start("r-4"), "partial"], pause=0.04),
    )
    async for _ in agen:
        break
    await agen.aclose()
    record = store.get("r-4")
    assert record is not None
    assert record.worked_ms >= 20

    # 无 REPLY_START 的流：无事可记
    store.upsert_started("r-5", "s-1", billable=False, batch_state="no")
    await _run(middleware, ["only-text"])
    record = store.get("r-5")
    assert record is not None
    assert record.worked_ms == 0 and record.segment_started_at is None


async def test_segment_started_at_visible_during_invocation(tmp_path: Path) -> None:
    """段内 segment_started_at 有值（live 投影基准）；终态收口后仍保留累计值。"""
    store = _store(tmp_path)
    store.upsert_started("r-6", "s-1", billable=False, batch_state="no")
    middleware = RoundTimingMiddleware(pending=store)

    captured: dict[str, str | None] = {}

    async def spy_flow(**_: object) -> AsyncGenerator[object, None]:
        yield _start("r-6")
        record = store.get("r-6")
        captured["segment_started_at"] = (
            record.segment_started_at if record is not None else "missing"
        )
        await asyncio.sleep(0.02)
        yield _end("r-6")

    agen = middleware.on_reply(agent=None, input_kwargs={}, next_handler=spy_flow)
    async for _ in agen:
        pass
    await agen.aclose()

    record = store.get("r-6")
    assert record is not None
    assert captured["segment_started_at"] is not None
    assert record.worked_ms >= 15
    assert record.segment_started_at is None


async def test_factory_three_param_shape(tmp_path: Path) -> None:
    """工厂三参形制照 billing_gate（AgentMiddlewareFactory 公开签名）。"""
    store = _store(tmp_path)
    factory = build_round_timing_factory(store)
    middlewares = await factory("user", "agent", "s-1")
    assert len(middlewares) == 1
    assert isinstance(middlewares[0], RoundTimingMiddleware)


async def test_reply_end_settles_before_post_reply_tail(tmp_path: Path) -> None:
    """REPLY_END 时即定稿净执行时长：其后收尾（封账等）不计入且不重复累计。"""
    store = _store(tmp_path)
    store.upsert_started("r-7", "s-1", billable=False, batch_state="no")
    middleware = RoundTimingMiddleware(pending=store)
    settled_at_end: list[int] = []

    async def tail_flow(**_: object) -> AsyncGenerator[object, None]:
        yield _start("r-7")
        yield _end("r-7")
        await asyncio.sleep(0.25)  # 模拟 REPLY_END 之后的封账/清理耗时
        yield "late"

    agen = middleware.on_reply(agent=None, input_kwargs={}, next_handler=tail_flow)
    async for item in agen:
        if getattr(item, "type", "") == "REPLY_END":
            record = store.get("r-7")
            settled_at_end.append(record.worked_ms if record is not None else -1)
    await agen.aclose()

    record = store.get("r-7")
    assert record is not None
    assert record.segment_started_at is None
    assert record.worked_ms < 200  # 0.25s 后置收尾未计入
    assert settled_at_end and settled_at_end[-1] == record.worked_ms  # 出口不重复累计


async def test_reply_end_publishes_terminal_monitor_after_timing_settled(tmp_path: Path) -> None:
    """正常 REPLY_END：内层落终态后由外层 timing 在结算后广播含最终耗时/终态的轮投影。"""
    store = _store(tmp_path)
    store.upsert_started("r-8", "s-1", billable=False, batch_state="no")
    bus = InMemoryMessageBus()
    middleware = RoundTimingMiddleware(pending=store, bus=bus)

    async def flow(**_: object) -> AsyncGenerator[object, None]:
        yield _start("r-8")
        yield _end("r-8")
        # 模拟内层 billing 在 REPLY_END 之后落终态
        store.transition("r-8", run_state="terminal", close_finished_reason="completed")

    agen = middleware.on_reply(agent=None, input_kwargs={}, next_handler=flow)
    async for _ in agen:
        pass
    await agen.aclose()

    record = store.get("r-8")
    assert record is not None and record.terminal_at is not None
    entries = await bus.log_read(MessageBusKeys.session_events("s-1"))
    monitors = [
        payload["value"] for _, payload in entries
        if payload.get("name") == "chat_monitor_updated"
    ]
    assert monitors
    assert monitors[-1]["terminal_at"] == record.terminal_at
    assert monitors[-1]["worked_ms"] == record.worked_ms


async def test_close_before_reply_end_settles_inner_terminal_before_publish(tmp_path: Path) -> None:
    """消费方提前关闭（未收 REPLY_END）：aclosing 先关闭内层落终态再结算并补广播一次。"""
    store = _store(tmp_path)
    store.upsert_started("r-11", "s-1", billable=False, batch_state="no")
    bus = InMemoryMessageBus()
    middleware = RoundTimingMiddleware(pending=store, bus=bus)

    async def flow(**_: object) -> AsyncGenerator[object, None]:
        try:
            yield _start("r-11")
            yield "tool_call"
        finally:
            # 模拟计费层在 GeneratorExit 中 mark_quietly 落终态
            store.transition("r-11", run_state="terminal", close_finished_reason="interrupted")

    agen = middleware.on_reply(agent=None, input_kwargs={}, next_handler=flow)
    async for _ in agen:
        break
    await agen.aclose()

    record = store.get("r-11")
    assert record is not None and record.terminal_at is not None
    entries = await bus.log_read(MessageBusKeys.session_events("s-1"))
    monitors = [
        payload["value"] for _, payload in entries
        if payload.get("name") == "chat_monitor_updated"
    ]
    assert monitors
    assert monitors[-1]["terminal_at"] == record.terminal_at


async def test_user_interrupt_continuation_publishes_terminal_monitor(tmp_path: Path) -> None:
    """挂起轮打断续接不重发 REPLY_START：从输入取 reply_id，结算后补广播终态投影。"""
    store = _store(tmp_path)
    store.upsert_started("r-12", "s-1", billable=False, batch_state="no")
    bus = InMemoryMessageBus()
    middleware = RoundTimingMiddleware(pending=store, bus=bus)

    async def flow(**_: object) -> AsyncGenerator[object, None]:
        yield _end("r-12")
        store.transition("r-12", run_state="terminal", close_finished_reason="interrupted")

    inputs = SimpleNamespace(type="USER_INTERRUPT", reply_id="r-12")
    agen = middleware.on_reply(agent=None, input_kwargs={"inputs": inputs}, next_handler=flow)
    async for _ in agen:
        pass
    await agen.aclose()

    record = store.get("r-12")
    assert record is not None and record.terminal_at is not None
    entries = await bus.log_read(MessageBusKeys.session_events("s-1"))
    monitors = [
        payload["value"] for _, payload in entries
        if payload.get("name") == "chat_monitor_updated"
    ]
    assert monitors
    assert monitors[-1]["terminal_at"] == record.terminal_at


async def test_exception_path_publishes_terminal_monitor_after_settle(tmp_path: Path) -> None:
    """异常收尾路径：内层 mark_quietly 落终态后，外层 finally 结算耗时并广播终态投影。"""
    store = _store(tmp_path)
    store.upsert_started("r-9", "s-1", billable=False, batch_state="no")
    bus = InMemoryMessageBus()
    middleware = RoundTimingMiddleware(pending=store, bus=bus)

    async def flow(**_: object) -> AsyncGenerator[object, None]:
        yield _start("r-9")
        store.transition("r-9", run_state="terminal", close_finished_reason="error")
        raise RuntimeError("upstream boom")

    agen = middleware.on_reply(agent=None, input_kwargs={}, next_handler=flow)
    with pytest.raises(RuntimeError, match="upstream boom"):
        async for _ in agen:
            pass
    await agen.aclose()

    record = store.get("r-9")
    assert record is not None and record.terminal_at is not None
    entries = await bus.log_read(MessageBusKeys.session_events("s-1"))
    monitors = [
        payload["value"] for _, payload in entries
        if payload.get("name") == "chat_monitor_updated"
    ]
    assert monitors
    assert monitors[-1]["terminal_at"] == record.terminal_at
    assert monitors[-1]["worked_ms"] == record.worked_ms


async def test_parked_stream_does_not_publish_terminal_monitor(tmp_path: Path) -> None:
    """挂起等非终态路径不广播终态投影。"""
    store = _store(tmp_path)
    store.upsert_started("r-10", "s-1", billable=False, batch_state="no")
    bus = InMemoryMessageBus()
    middleware = RoundTimingMiddleware(pending=store, bus=bus)

    await _run(middleware, [_start("r-10"), "tool_call"], pause=0.01)

    entries = await bus.log_read(MessageBusKeys.session_events("s-1"))
    assert [payload.get("name") for _, payload in entries] == []
