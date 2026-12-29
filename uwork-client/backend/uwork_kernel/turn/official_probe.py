"""官方运行状态探针（设计 §8.14/§11.5）：恢复扫描的 reply 级事实读取。

仅经官方公开服务（``app.state.storage``/``session_service``/``chat_service``）
读取账号限定的会话状态与持久消息；不依赖业务派发表、不导入官方私有模块。
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Final

from uwork_kernel.turn.contract import PARKED_STATUSES

_OFFICIAL_STATUSES: Final[frozenset[str]] = frozenset({"running", "idle"}) | PARKED_STATUSES


@dataclass(frozen=True, slots=True)
class OfficialReplySnapshot:
    """一次官方探测的 reply 级快照；unknown 不得被解释为 idle。"""

    status: str
    active_reply_id: str | None
    finished_reason: str | None
    reply_message: dict[str, Any] | None = None


class OfficialRuntimeProbe:
    """官方公开服务适配器；仅在官方 lifespan 启动后经 app.state 延迟取用。"""

    def __init__(self, app: Any, user_id: str) -> None:
        self._app = app
        self._user_id = user_id

    async def _agent_id_of(self, session_id: str) -> str | None:
        """账号限定官方会话记录解析归属代理（官方隐藏团队 worker 同样可见）。"""
        try:
            record = await self._app.state.storage.get_session(
                self._user_id, "", session_id
            )
        except Exception:
            return None
        if record is None or str(getattr(record, "user_id", "")) != self._user_id:
            return None
        agent_id = getattr(record, "agent_id", None)
        if not isinstance(agent_id, str) or agent_id == "":
            return None
        return agent_id

    async def snapshot(self, reply_id: str, session_id: str) -> OfficialReplySnapshot:
        unknown = OfficialReplySnapshot("unknown", None, None)
        try:
            agent_id = await self._agent_id_of(session_id)
            if agent_id is None:
                return unknown
            session_service = self._app.state.session_service
            storage = self._app.state.storage
            official_status = await session_service.get_session_status(
                self._user_id, agent_id, session_id
            )
            if official_status is None:
                return unknown
            status = str(official_status)
            if status not in _OFFICIAL_STATUSES:
                return unknown
            messages, _has_more = await storage.list_messages(
                self._user_id, session_id, limit=50
            )
        except Exception:
            return unknown
        target_reason: str | None = None
        active_reply_id: str | None = None
        target_message: Any = None
        for message in messages:
            if str(getattr(message, "role", "")) != "assistant":
                continue
            message_id = str(getattr(message, "id", "") or "")
            if status == "running" and message_id:
                active_reply_id = message_id
            if message_id == reply_id:
                target_message = message
                reason = getattr(message, "finished_reason", None)
                target_reason = str(reason) if reason is not None else None
        return OfficialReplySnapshot(
            status, active_reply_id, target_reason,
            _reply_message_of(target_message, reply_id),
        )

    async def interrupt(self, session_id: str) -> None:
        agent_id = await self._agent_id_of(session_id)
        if agent_id is None:
            return
        chat_service = self._app.state.chat_service
        await chat_service.interrupt(self._user_id, session_id, agent_id)


def _reply_message_of(message: Any, reply_id: str) -> dict[str, Any] | None:
    """官方 Msg 投影为 reply 派生停放态所需的 tool_call 块形状。"""
    if message is None:
        return None
    try:
        blocks = message.get_content_blocks("tool_call")
    except Exception:
        return None
    return {
        "role": "assistant",
        "id": reply_id,
        "content": [
            {
                "type": "tool_call",
                "id": str(getattr(block, "id", "") or ""),
                "name": str(getattr(block, "name", "")),
                "state": str(getattr(block, "state", "")),
            }
            for block in blocks
        ],
    }
