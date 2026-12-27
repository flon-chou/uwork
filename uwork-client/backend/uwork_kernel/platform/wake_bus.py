"""唤醒触发策略总线：官方 MessageBus 公开装配面（create_app(message_bus=...)）的内核策略层。

- 空唤醒跳过：官方 ``kind=wake`` 触发只用于消费待处理收件箱；收件箱已空时不启动空 LLM 轮。
- 同批重复合并：同一会话在一次排空中只保留一条 wake。
- 终态失败熔断：会话处于终态失败熔断时暂缓 wake；收件箱通知保留，用户交互发送不受影响。
"""

from __future__ import annotations

from typing import Any

from agentscope.app.message_bus import InMemoryMessageBus, MessageBusKeys


class WakeGate:
    """按会话维护终态失败熔断（模型额度/鉴权/渠道不可用）。"""

    def __init__(self) -> None:
        self._blocked: set[str] = set()

    def block(self, session_id: str) -> None:
        if session_id:
            self._blocked.add(session_id)

    def unblock(self, session_id: str) -> None:
        self._blocked.discard(session_id)

    def is_blocked(self, session_id: str) -> bool:
        return session_id in self._blocked


class WakePolicyMessageBus(InMemoryMessageBus):
    """在官方消息总线上只过滤 ``kind=wake`` 触发项。"""

    def __init__(self, gate: WakeGate | None = None) -> None:
        super().__init__()
        self.wake_gate = gate or WakeGate()

    async def queue_drain(
        self,
        key: str,
        max_count: int = 100,
    ) -> list[tuple[str, dict[str, Any]]]:
        entries = await super().queue_drain(key, max_count=max_count)
        if key != MessageBusKeys.wakeup_queue():
            return entries
        kept: list[tuple[str, dict[str, Any]]] = []
        seen: set[str] = set()
        for entry_id, payload in entries:
            kind = payload.get("kind", MessageBusKeys.WAKEUP_KIND_WAKE)
            if kind != MessageBusKeys.WAKEUP_KIND_WAKE:
                kept.append((entry_id, payload))
                continue
            session_id = str(payload.get("session_id") or "")
            if not session_id:
                kept.append((entry_id, payload))
                continue
            if session_id in seen or self.wake_gate.is_blocked(session_id):
                continue
            inbox = await self.queue_read(
                MessageBusKeys.inbox(session_id), max_count=1
            )
            if not inbox:
                continue
            seen.add(session_id)
            kept.append((entry_id, payload))
        return kept
