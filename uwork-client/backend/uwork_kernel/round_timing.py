"""净执行时长计时中间件（2026-12-01 五轮反馈；设计 §5.3/§7.2，术语表「净执行时长」）。

``RoundTimingMiddleware.on_reply`` 洋葱：流经事件捕 ``REPLY_START`` 取
``reply_id``（与 billing 同源），入口 ``t0=time.monotonic()`` 并
``begin_segment``（写 ``segment_started_at`` 墙钟供 live 投影）；``try/finally``
出口 ``worked_ms += (monotonic()-t0)*1000`` 落 store 并清段起点。parked＝
generator 以 REQUIRE_* 结束无 REPLY_END，同样累加；恢复＝新 invocation 同
reply_id 续累加——挂起间隔天然在 invocation 之外，净执行语义自动成立。
异常/取消路径经 finally 同样累加。

装配（T6 统筹轮）：``extra_agent_middlewares`` 首位插入（outermost 包住
全链，billing 之前），工厂三参形制照 ``billing_gate``。
"""

from __future__ import annotations

import time
from collections.abc import AsyncGenerator, Awaitable, Callable
from typing import Any

from agentscope.middleware import MiddlewareBase

from uwork_kernel.pending_reply_store import PendingReplyStore
from uwork_kernel.round_contract import event_type


class RoundTimingMiddleware(MiddlewareBase):
    """净执行时长计时（on_reply 洋葱；计时写不递增 local_version）。"""

    def __init__(self, pending: PendingReplyStore) -> None:
        self._pending = pending

    async def on_reply(
        self,
        agent: Any,
        input_kwargs: dict[str, Any],
        next_handler: Callable[..., Any],
    ) -> AsyncGenerator[Any, None]:
        t0 = time.monotonic()
        reply_id: str | None = None
        segment_open = False
        try:
            async for item in next_handler(**input_kwargs):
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
                yield item
        finally:
            if reply_id is not None:
                self._pending.accumulate(
                    reply_id, int((time.monotonic() - t0) * 1000)
                )


def build_round_timing_factory(
    pending: PendingReplyStore,
) -> Callable[[str, str, str], Awaitable[list[Any]]]:
    """AgentMiddlewareFactory 公开签名（create_app extra_agent_middlewares）。"""

    async def factory(user_id: str, agent_id: str, session_id: str) -> list[Any]:
        return [RoundTimingMiddleware(pending)]

    return factory
