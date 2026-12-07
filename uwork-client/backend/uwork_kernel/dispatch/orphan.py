"""孤儿受理读取路径（设计 §8.17.7 三条件写死）。"""

from __future__ import annotations

from typing import Any

from uwork_kernel.dispatch.history import read_history
from uwork_kernel.session.store import ChatStore, DispatchRecord
from uwork_kernel.transport.client import history_message, queue_evidence, reply_after


class DispatchOrphanReader:
    """accepted 派发读取：三条件同时满足才置 failed＋CHAT_DISPATCH_ORPHANED。"""

    def __init__(
        self,
        *,
        account_id: str,
        store: ChatStore,
        pending: Any,
        official: Any,
    ) -> None:
        self._account = account_id
        self._store = store
        self._pending = pending
        self._official = official

    async def read(self, client_message_id: str) -> DispatchRecord:
        record = self._store.get(client_message_id)
        if record is None or record.account_id != self._account:
            raise LookupError(client_message_id)
        if record.status != "accepted":
            return record
        if not await self._orphaned(record):
            return record
        return self._store.mark_failed(client_message_id, "CHAT_DISPATCH_ORPHANED")

    async def _orphaned(self, record: DispatchRecord) -> bool:
        agent_id, session_id = record.agent_id, record.session_id
        if agent_id is None or session_id is None:
            return False
        try:
            status = await self._official.status(agent_id, session_id)
            queue = await self._official.queue(agent_id, session_id)
        except Exception:
            return False  # 官方不可达：不能确认失活
        if str(status.get("status") or "") in (
            "running", "awaiting_permission", "awaiting_external_result"
        ):
            return False
        if queue_evidence(queue, record.client_message_id) is not None:
            return False
        if any(
            item.session_id == session_id for item in self._pending.list_nonterminal()
        ):
            return False
        try:
            history = await read_history(self._official, agent_id, session_id)
        except Exception:
            return False
        message = history_message(history, record.client_message_id)
        if message is not None and reply_after(history, message) is not None:
            return False
        return True