"""装配分段计时入轮 monitor（设计 §8.17.8）。"""

from __future__ import annotations

import logging
from typing import Any

from uwork_kernel.platform.assembly_timing import consume_segments
from uwork_kernel.turn.monitor import record_monitor
from uwork_kernel.turn.store import PendingReplyStore

LOGGER = logging.getLogger("uwork_kernel.turn.assembly")


async def record_assembly(
    pending: PendingReplyStore, bus: Any, reply_id: str, session_id: str
) -> None:
    """REPLY_START 后把本轮装配分段写入 monitor，并打 DEBUG 日志。"""
    trace = consume_segments(session_id)
    if trace is None:
        return
    await record_monitor(
        pending, bus, reply_id, lambda monitor: monitor.update(assembly=trace)
    )
    LOGGER.debug(
        "assembly reply_id=%s total_ms=%s segments=%s",
        reply_id,
        trace["total_ms"],
        [(item["key"], item["duration_ms"]) for item in trace["segments"]],
    )