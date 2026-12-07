"""装配分段计时（设计 §8.17.8；阶段 4 观测机制）。"""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

from agentscope.app.message_bus import InMemoryMessageBus

from tests.support.schema import create_platform_schema
from uwork_kernel.platform.assembly_timing import consume_segments, mark_assembly
from uwork_kernel.turn.assembly import record_assembly
from uwork_kernel.turn.contract import BatchState
from uwork_kernel.turn.store import PendingReplyStore


def test_marks_produce_six_segments_summing_to_reply_start_window() -> None:
    session = "timing-s"
    mark_assembly("sent", session)
    for name in ("workspace", "factory", "tools", "model", "s5_start", "s5_end", "reply_start"):
        mark_assembly(name, session)
    trace = consume_segments(session)
    assert trace is not None
    assert [item["key"] for item in trace["segments"]] == [
        "S1", "S2", "S3", "S4", "S5", "S6",
    ]
    total = sum(item["duration_ms"] for item in trace["segments"])
    assert abs(total - trace["total_ms"]) <= 0.2


def test_record_assembly_persists_monitor_shape(tmp_path: Path) -> None:
    db = tmp_path / "platform.db"
    create_platform_schema(db)
    store = PendingReplyStore(db)
    store.upsert_started(
        reply_id="r-timing", session_id="s-timing", space_id="sp", model_id="m",
        billable=False, batch_state=BatchState.NO,
    )
    session = "s-timing"
    mark_assembly("sent", session)
    for name in ("workspace", "factory", "tools", "model", "s5_start", "s5_end", "reply_start"):
        mark_assembly(name, session)
    import asyncio

    asyncio.run(record_assembly(store, InMemoryMessageBus(), "r-timing", session))
    with sqlite3.connect(db) as conn:
        (monitor_json,) = conn.execute(
            "SELECT monitor_json FROM business_pending_reply WHERE reply_id='r-timing'"
        ).fetchone()
    assembly = json.loads(monitor_json)["assembly"]
    assert assembly["total_ms"] >= 0
    assert [item["key"] for item in assembly["segments"]] == [
        "S1", "S2", "S3", "S4", "S5", "S6",
    ]