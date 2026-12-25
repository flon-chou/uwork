"""净执行时长计时中间件（2026-12-01 五轮反馈；设计 §5.3/§7.2，术语表「净执行时长」）。

``RoundTimingMiddleware.on_reply`` 洋葱：流经事件捕 ``REPLY_START`` 取
``reply_id``（与 billing 同源；续接轮直接从输入事件取 reply_id），入口
``t0=time.monotonic()`` 并 ``begin_segment``（写 ``segment_started_at`` 墙钟供
live 投影）；``REPLY_END`` 时即结算累计并清段起点（终态后收尾不计入）；未收
``REPLY_END`` 的路径（parked＝generator 以 ``REQUIRE_*`` 结束、异常、取消）经
出口 ``try/finally`` 同样累加，两路靠单一结算标记防重复累计。恢复＝新
invocation 同 reply_id 续累加——挂起间隔天然在 invocation 之外，净执行语义自动
成立。

出口在最外层（内层 ``mark_terminal`` 已落终态）且 ``settle`` 之后补广播一次
终态轮投影（覆盖正常收尾与异常/取消/打断各路径；广播为尽力而为，失败只记
WARN）；挂起等非终态路径不广播。内层流经 ``aclosing`` 包裹：消费方提前关闭时先
关闭内层（计费层先落终态）再进入本层结算与广播；重回复后处理（记忆写回等）由
装配顺序置于本层外层，不阻塞终态投影。

装配（T6 统筹轮）：``extra_agent_middlewares`` 首位插入（outermost 包住
全链，billing 之前），工厂三参形制照 ``billing_gate``。
"""

from __future__ import annotations

import time
from collections.abc import AsyncGenerator, Awaitable, Callable
from contextlib import aclosing
from typing import Any

from agentscope.middleware import MiddlewareBase

from uwork_kernel.turn.contract import event_type
from uwork_kernel.turn.monitor import publish_terminal_snapshot
from uwork_kernel.turn.store import PendingReplyStore


class RoundTimingMiddleware(MiddlewareBase):
    """净执行时长计时（on_reply 洋葱；计时写不递增 local_version）。"""

    def __init__(self, pending: PendingReplyStore, bus: Any = None) -> None:
        self._pending = pending
        self._bus = bus

    async def on_reply(
        self,
        agent: Any,
        input_kwargs: dict[str, Any],
        next_handler: Callable[..., Any],
    ) -> AsyncGenerator[Any, None]:
        t0 = time.monotonic()
        inputs = input_kwargs.get("inputs")
        reply_id: str | None = None
        if event_type(inputs) in (
            "USER_CONFIRM_RESULT", "EXTERNAL_EXECUTION_RESULT", "USER_INTERRUPT",
        ):
            candidate = str(getattr(inputs, "reply_id", "") or "")
            reply_id = candidate or None
        segment_open = False
        settled = False

        def settle() -> None:
            nonlocal settled
            if settled or reply_id is None:
                return
            settled = True
            self._pending.accumulate(
                reply_id, int((time.monotonic() - t0) * 1000)
            )

        try:
            async with aclosing(next_handler(**input_kwargs)) as stream:
                async for item in stream:
                    if reply_id is None and event_type(item) == "REPLY_START":
                        candidate = str(getattr(item, "reply_id", "") or "")
                        if candidate:
                            reply_id = candidate
                    # billing 在 REPLY_START yield 之后才建 pending 行：段起点写
                    # 逐事件重试直至行存在（begin_segment 行缺失静默 no-op）
                    if reply_id is not None and not segment_open:
                        self._pending.begin_segment(reply_id)
                        record = self._pending.get(reply_id)
                        segment_open = (
                            record is not None
                            and record.segment_started_at is not None
                        )
                    if event_type(item) == "REPLY_END":
                        settle()
                    yield item
        finally:
            settle()
            if reply_id is not None:
                await publish_terminal_snapshot(self._pending, self._bus, reply_id)


def build_round_timing_factory(
    pending: PendingReplyStore,
    bus: Any = None,
) -> Callable[[str, str, str], Awaitable[list[Any]]]:
    """AgentMiddlewareFactory 公开签名（create_app extra_agent_middlewares）。"""

    async def factory(user_id: str, agent_id: str, session_id: str) -> list[Any]:
        return [RoundTimingMiddleware(pending, bus)]

    return factory
