"""供应商错误入轮：更新轮 monitor 并发布官方会话事件（§8.16.2）。"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

from agentscope.app.message_bus import MessageBus, MessageBusKeys
from agentscope.event import CustomEvent

from uwork_kernel.model.provider_errors import EVENT_NAME
from uwork_kernel.turn.monitor import record_monitor
from uwork_kernel.turn.store import PendingReplyStore


def provider_error_publisher(
    pending: PendingReplyStore, bus: MessageBus, session_id: str, reply_id: str
) -> Callable[[dict[str, Any]], Awaitable[None]]:
    """按轮构造发布闭包：先落轮 monitor，再追加回放日志并通知。"""

    async def publish(value: dict[str, Any]) -> None:
        await record_monitor(
            pending, bus, reply_id, lambda monitor: monitor.update(provider_error=value)
        )
        event = CustomEvent(name=EVENT_NAME, value=value)
        dump = event.model_dump(mode="json")
        key = MessageBusKeys.session_events(session_id)
        entry_id = await bus.log_append(key, dump, max_len=MessageBusKeys.SESSION_REPLAY_MAX_LEN)
        await bus.publish(key, {**dump, "_entry_id": entry_id})

    return publish
