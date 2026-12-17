"""在途轮归当前执行者，恢复扫描不得接管。"""

from __future__ import annotations

import threading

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
