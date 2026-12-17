"""在途轮归当前执行者，恢复扫描不得接管。"""

from __future__ import annotations

import threading
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from uwork_kernel.turn.store import PendingReplyRecord, PendingReplyStore

_LOCK = threading.Lock()
_INFLIGHT: set[str] = set()


def mark_inflight(reply_id: str) -> None:
    with _LOCK:
        _INFLIGHT.add(reply_id)


def clear_inflight(reply_id: str) -> None:
    with _LOCK:
        _INFLIGHT.discard(reply_id)


def is_inflight(reply_id: str) -> bool:
    with _LOCK:
        return reply_id in _INFLIGHT


def fresh_owned_record(
    store: PendingReplyStore, reply_id: str, expected_local_version: int,
) -> PendingReplyRecord | None:
    """异步读取后/副作用前复核：在途、已收口或本地版本已变即视为过期观测。"""
    if is_inflight(reply_id):
        return None
    latest = store.get(reply_id)
    if latest is None or latest.local_version != expected_local_version:
        return None
    if latest.run_state in ("terminal", "admission_rejected"):
        return None
    return latest
