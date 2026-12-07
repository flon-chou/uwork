"""官方历史分页读取（send/reconcile/orphan 共用）。"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

HistoryReader = Callable[[str, str], Awaitable[dict[str, Any]]]


async def read_history(official: Any, agent_id: str, session_id: str) -> dict[str, Any]:
    messages: list[dict[str, Any]] = []
    before = None
    while True:
        page = await official.history(agent_id, session_id, before=before, limit=200)
        batch = list(page.get("messages", []))
        messages = batch + messages
        if not page.get("has_more") or not batch:
            return {
                "messages": messages,
                "event_cursor": page.get("event_cursor"),
                "complete": True,
            }
        before = str(batch[0]["id"])