"""会话锁注册表（聊天窗口重设计 Task 5 Phase B＋Task 15）。

两把锁、两层语义：
- ``SessionEditLocks``：单进程 per-session ``asyncio.Lock``；snapshot/history
  与编辑（edit-and-resend，Task 15）共用，保证编辑期间读不到半截断历史。
  单进程内产品串行化语义，不当作跨进程锁（官方会话锁另由 message_bus 承担），
  也不以云端 ``execution_state`` 代替本地互斥。
- ``OfficialSessionLocks``：官方 session run lock（``MessageBus.try_lock`` 租约，
  TTL 用官方 ``SESSION_RUN_TTL_SECS``）的公开 API 薄包装；编辑每次删除前以
  本地租约截止时间核对有效性，超时停止并置 unknown，交 reconcile 重新获取。
"""

from __future__ import annotations

import asyncio
from time import monotonic

from agentscope.app.message_bus import MessageBus, MessageBusKeys


class SessionEditLocks:
    """单进程 per-session 锁注册表：同会话同锁、异会话异锁。

    注册表随会话数只增不减：条目为微小对象、进程生命周期内会话量级有限，
    接受不淘汰（审查 P2-5 裁定）；若未来出现超长驻留进程再按职责演进。
    """

    def __init__(self) -> None:
        self._locks: dict[str, asyncio.Lock] = {}

    def for_session(self, session_id: str) -> asyncio.Lock:
        return self._locks.setdefault(session_id, asyncio.Lock())


class OfficialRunLease:
    """官方 session run lock 租约句柄；未取得时 ``acquired=False``。"""

    def __init__(
        self, bus: MessageBus, key: str, *, acquired: bool, deadline: float | None
    ) -> None:
        self._bus = bus
        self._key = key
        self.acquired = acquired
        self._deadline = deadline

    def expired(self) -> bool:
        """租约截止核对：未取得即视为失效，到期后不得再删任何历史。"""
        return self._deadline is None or monotonic() >= self._deadline

    async def release(self) -> None:
        if self.acquired:
            await self._bus.unlock(self._key)
            self.acquired = False


class OfficialSessionLocks:
    """官方 run lock 获取入口：TTL 取官方 ``SESSION_RUN_TTL_SECS``（600 秒）。"""

    def __init__(self, bus: MessageBus) -> None:
        self._bus = bus

    async def acquire(
        self, session_id: str, *, ttl_secs: int = MessageBusKeys.SESSION_RUN_TTL_SECS
    ) -> OfficialRunLease:
        key = MessageBusKeys.session_lock(session_id)
        if await self._bus.try_lock(key, ttl_secs=ttl_secs):
            return OfficialRunLease(
                self._bus, key, acquired=True, deadline=monotonic() + ttl_secs
            )
        return OfficialRunLease(self._bus, key, acquired=False, deadline=None)
