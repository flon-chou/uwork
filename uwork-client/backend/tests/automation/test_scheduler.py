"""自持调度循环：启动恢复、对账、到点触发与生命周期（§10.1／§10.6）。"""

from __future__ import annotations

import json
import os
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from uwork_kernel.automation import records, store, transitions
from uwork_kernel.automation.schedule import iso_utc
from uwork_kernel.automation.scheduler import AutomationScheduler
from uwork_kernel.platform.db import connect_db, tx_db

NOW = datetime(2026, 12, 31, 12, 0, tzinfo=UTC)
DUE = datetime(2026, 12, 31, 23, 30, tzinfo=UTC)
NEXT_DUE = datetime(2027, 1, 1, 23, 30, tzinfo=UTC)
CALENDAR = {"type": "calendar", "cron": "30 7 * * *", "timezone": "Asia/Shanghai"}


class _Executor:
    def __init__(self) -> None:
        self.started = False
        self.stopped = False
        self.kicks = 0

    async def start(self) -> None:
        self.started = True
        self.stopped = False

    async def stop(self) -> None:
        self.stopped = True

    def kick(self) -> None:
        self.kicks += 1


def _definition(
    conn: Any,
    space_id: str,
    *,
    watermark: datetime,
    next_due_at: str | None = None,
    enabled: bool = True,
) -> store.DefinitionRow:
    return store.insert_definition(
        conn,
        space_id=space_id,
        name="每日天气与出行提醒",
        schedule=CALENDAR,
        prompt="仅本地保存的指令正文",
        enabled=enabled,
        schedule_effective_at=iso_utc(watermark),
        reconciled_through_at=iso_utc(watermark),
        next_due_at=next_due_at,
        created_at=iso_utc(watermark),
    )


def _rows(account_dir: Path, task_id: str) -> list[store.OccurrenceRow]:
    with connect_db(account_dir / "platform.db") as conn:
        rows, _, _ = records.list_occurrences(
            conn, task_id=task_id, status=None, limit=200, before=None
        )
    return rows


def _definition_row(account_dir: Path, task_id: str) -> store.DefinitionRow:
    with connect_db(account_dir / "platform.db") as conn:
        row = store.load_definition(conn, task_id)
        assert row is not None
        return row


async def test_recover_running_marks_interrupted_and_audits(
    account_dir: Path, space_id: str
) -> None:
    with tx_db(account_dir / "platform.db") as conn:
        definition = _definition(conn, space_id, watermark=NOW - timedelta(days=1))
        occurrence = store.insert_occurrence(
            conn,
            task_id=definition.id,
            definition_revision=definition.revision,
            trigger_key="scheduled:1:running",
            trigger_type="scheduled",
            planned_at=iso_utc(DUE),
            status="pending",
            snapshot={"name": definition.name, "prompt": "指令", "space_id": space_id},
            created_at=iso_utc(DUE),
        )
        assert transitions.mark_running(
            conn, occurrence.id, started_at=iso_utc(DUE)
        )
    scheduler = AutomationScheduler(account_dir, _Executor())

    assert scheduler.recover_running(NOW) == 1
    assert scheduler.recover_running(NOW) == 0

    stored = _rows(account_dir, definition.id)[0]
    assert stored.status == "failed"
    assert stored.report is not None
    assert stored.report["failure_reason"] == "interrupted"
    assert stored.report["credits_consumed"] == 0
    with connect_db(account_dir / "platform.db") as conn:
        events = conn.execute(
            "SELECT event_type, payload_json FROM business_audit_outbox ORDER BY chain_index"
        ).fetchall()
    assert len(events) == 1
    assert events[0][0] == "automation.task_run"
    payload = json.loads(str(events[0][1]))
    assert payload["status"] == "failed"
    assert payload["occurrence_id"] == occurrence.id


async def test_recover_running_keeps_occurrence_whose_round_is_still_alive(
    account_dir: Path, space_id: str
) -> None:
    with tx_db(account_dir / "platform.db") as conn:
        definition = _definition(conn, space_id, watermark=NOW - timedelta(days=1))
        occurrence = store.insert_occurrence(
            conn,
            task_id=definition.id,
            definition_revision=definition.revision,
            trigger_key="scheduled:1:live",
            trigger_type="scheduled",
            planned_at=iso_utc(DUE),
            status="pending",
            snapshot={"name": definition.name, "prompt": "指令", "space_id": space_id},
            created_at=iso_utc(DUE),
        )
        assert transitions.mark_running(conn, occurrence.id, started_at=iso_utc(DUE))
        assert transitions.attach_session(conn, occurrence.id, "sess-live")
        conn.execute(
            "INSERT INTO business_pending_reply (reply_id, session_id, billable,"
            " batch_state, admission_status, run_state, local_version, started_at,"
            " owner_pid, owner_epoch, round_kind)"
            " VALUES ('reply-live', 'sess-live', 1, 'unknown', 'in_progress',"
            " 'running', 1, ?, ?, NULL, 'chat')",
            (iso_utc(DUE), os.getppid()),  # 另一存活进程（测试进程的父进程）
        )
    scheduler = AutomationScheduler(account_dir, _Executor())

    assert scheduler.recover_running(NOW) == 0
    assert _rows(account_dir, definition.id)[0].status == "running"

    with tx_db(account_dir / "platform.db") as conn:
        conn.execute(
            "UPDATE business_pending_reply SET run_state='terminal' WHERE reply_id='reply-live'"
        )
    assert scheduler.recover_running(NOW) == 1
    assert _rows(account_dir, definition.id)[0].status == "failed"


async def test_startup_reconcile_marks_missed_and_reschedules(
    account_dir: Path, space_id: str
) -> None:
    watermark = datetime(2026, 12, 29, 0, 0, tzinfo=UTC)
    with tx_db(account_dir / "platform.db") as conn:
        definition = _definition(conn, space_id, watermark=watermark)
    scheduler = AutomationScheduler(account_dir, _Executor())

    assert scheduler.reconcile_definitions(NOW) == 1

    rows = _rows(account_dir, definition.id)
    updated = _definition_row(account_dir, definition.id)
    assert [row.status for row in rows] == ["missed"]
    assert rows[0].missed_count == 2
    assert rows[0].covered_from == "2026-12-29T23:30:00+00:00"
    assert rows[0].covered_through == "2026-12-30T23:30:00+00:00"
    assert updated.reconciled_through_at == iso_utc(NOW)
    assert updated.next_due_at == iso_utc(DUE)


async def test_tick_triggers_on_time_point_and_advances_next_due(
    account_dir: Path, space_id: str
) -> None:
    with tx_db(account_dir / "platform.db") as conn:
        definition = _definition(
            conn, space_id, watermark=DUE - timedelta(days=1),
            next_due_at=iso_utc(DUE),
        )
    executor = _Executor()
    scheduler = AutomationScheduler(account_dir, executor)

    fired = await scheduler.tick(now=DUE + timedelta(seconds=2))

    assert fired == 1
    assert executor.kicks == 1
    rows = _rows(account_dir, definition.id)
    updated = _definition_row(account_dir, definition.id)
    assert [row.status for row in rows] == ["pending"]
    assert rows[0].planned_at == iso_utc(DUE)
    assert rows[0].trigger_key == f"scheduled:1:{iso_utc(DUE)}"
    assert updated.reconciled_through_at == iso_utc(DUE)
    assert updated.next_due_at == iso_utc(NEXT_DUE)
    assert await scheduler.tick(now=DUE + timedelta(seconds=3)) == 0
    assert len(_rows(account_dir, definition.id)) == 1


async def test_late_tick_registers_missed_without_kick(
    account_dir: Path, space_id: str
) -> None:
    with tx_db(account_dir / "platform.db") as conn:
        definition = _definition(
            conn, space_id, watermark=DUE - timedelta(days=1),
            next_due_at=iso_utc(DUE),
        )
    executor = _Executor()
    scheduler = AutomationScheduler(account_dir, executor)

    fired = await scheduler.tick(now=DUE + timedelta(seconds=61))

    assert fired == 0
    assert executor.kicks == 0
    rows = _rows(account_dir, definition.id)
    updated = _definition_row(account_dir, definition.id)
    assert [row.status for row in rows] == ["missed"]
    assert rows[0].missed_count == 1
    assert updated.next_due_at == iso_utc(NEXT_DUE)


async def test_tick_recomputes_due_from_watermark_when_next_due_missing(
    account_dir: Path, space_id: str
) -> None:
    with tx_db(account_dir / "platform.db") as conn:
        definition = _definition(
            conn, space_id, watermark=DUE - timedelta(days=1), next_due_at=None
        )
    executor = _Executor()
    scheduler = AutomationScheduler(account_dir, executor)

    fired = await scheduler.tick(now=DUE + timedelta(seconds=1))

    assert fired == 1
    assert executor.kicks == 1
    assert [row.status for row in _rows(account_dir, definition.id)] == ["pending"]


async def test_start_and_stop_wire_executor_and_reconcile(
    account_dir: Path, space_id: str
) -> None:
    watermark = datetime(2026, 12, 29, 0, 0, tzinfo=UTC)
    with tx_db(account_dir / "platform.db") as conn:
        definition = _definition(conn, space_id, watermark=watermark)
    executor = _Executor()
    scheduler = AutomationScheduler(
        account_dir, executor, clock=lambda: NOW, max_sleep=0.05
    )

    await scheduler.start()
    assert executor.started is True
    assert executor.stopped is False
    assert [row.status for row in _rows(account_dir, definition.id)] == ["missed"]
    await scheduler.stop()
    assert executor.stopped is True
