"""轮次事实补记与查询（设计 §8.17.7 装配失败支）。"""

from __future__ import annotations

from pathlib import Path

from uwork_kernel.platform.db import init_databases
from uwork_kernel.turn.facts import latest_started_at, record_terminal_fact
from uwork_kernel.turn.store import PendingReplyStore


def _db(tmp_path: Path) -> Path:
    init_databases(tmp_path)
    return tmp_path / "platform.db"


def test_terminal_fact_is_non_billable_and_keeps_no_end_time(tmp_path: Path) -> None:
    """补记行：免计费口径、不建云端批次认知、terminal_at 不代填。"""
    db_path = _db(tmp_path)

    record_terminal_fact(
        db_path,
        "reply-1",
        "session-1",
        started_at="2026-12-18T10:00:00+00:00",
        finished_reason="error",
        stop_reason="error",
    )

    record = PendingReplyStore(db_path).get("reply-1")
    assert record is not None
    assert record.session_id == "session-1"
    assert record.run_state == "terminal"
    assert record.close_finished_reason == "error"
    assert record.stop_reason == "error"
    assert record.billable is False
    assert record.batch_state == "no"
    assert record.started_at == "2026-12-18T10:00:00+00:00"
    assert record.terminal_at is None


def test_terminal_fact_is_idempotent(tmp_path: Path) -> None:
    """同 reply 已有行时补记不动既有行（幂等）。"""
    db_path = _db(tmp_path)
    store = PendingReplyStore(db_path)
    store.upsert_started("reply-1", "session-1", billable=False, batch_state="no")

    record_terminal_fact(
        db_path,
        "reply-1",
        "session-1",
        started_at="2026-12-18T10:00:00+00:00",
        finished_reason="error",
        stop_reason="error",
    )

    record = store.get("reply-1")
    assert record is not None
    assert record.run_state == "running"


def test_latest_started_at_reports_session_round_time(tmp_path: Path) -> None:
    """最近开轮时刻：有轮取该会话最近值，无轮返回 None。"""
    db_path = _db(tmp_path)
    store = PendingReplyStore(db_path)
    assert latest_started_at(db_path, "session-1") is None

    store.upsert_started("reply-1", "session-1", billable=False, batch_state="no")

    started = latest_started_at(db_path, "session-1")
    assert started is not None
    assert latest_started_at(db_path, "session-2") is None
