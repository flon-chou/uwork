"""到点触发、状态迁移与水位推进（§10.3／§10.6）。"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path

from uwork_kernel.automation import records, store, transitions, trigger
from uwork_kernel.automation.schedule import iso_utc
from uwork_kernel.platform.db import tx_db

PROMPT = "指令正文，仅本地保存"
CALENDAR = {"type": "calendar", "cron": "0 9 * * *", "timezone": "Asia/Shanghai"}
WATERMARK = datetime(2026, 12, 27, 1, 0, tzinfo=UTC)
DUE = datetime(2026, 12, 28, 1, 0, tzinfo=UTC)
NEXT_DUE = datetime(2026, 12, 29, 1, 0, tzinfo=UTC)


def _definition(
    conn,
    space_id: str,
    *,
    schedule: dict | None = None,
    enabled: bool = True,
    watermark: datetime = WATERMARK,
    expires_at: datetime | None = None,
    output_mode: str = "new_session",
) -> store.DefinitionRow:
    return store.insert_definition(
        conn,
        space_id=space_id,
        name="测试任务",
        schedule=schedule or CALENDAR,
        prompt=PROMPT,
        enabled=enabled,
        schedule_effective_at=iso_utc(watermark),
        reconciled_through_at=iso_utc(watermark),
        next_due_at=None,
        created_at=iso_utc(watermark),
        expires_at=iso_utc(expires_at) if expires_at is not None else None,
        output_mode=output_mode,
    )


def _rows(conn, task_id: str) -> list[store.OccurrenceRow]:
    rows, _, _ = records.list_occurrences(
        conn, task_id=task_id, status=None, limit=200, before=None
    )
    return rows


def test_trigger_due_registers_pending_and_advances_watermark(
    account_dir: Path, space_id: str
) -> None:
    now = DUE + timedelta(seconds=5)
    with tx_db(account_dir / "platform.db") as conn:
        definition = _definition(conn, space_id)
        occurrence = trigger.trigger_due(conn, definition, planned_at=DUE, now=now)
        assert occurrence is not None
        updated = store.load_definition(conn, definition.id)
        rows = _rows(conn, definition.id)

    assert occurrence.status == "pending"
    assert occurrence.trigger_type == "scheduled"
    assert occurrence.planned_at == iso_utc(DUE)
    assert occurrence.trigger_key == f"scheduled:1:{iso_utc(DUE)}"
    assert occurrence.definition_snapshot["prompt"] == PROMPT
    assert [row.id for row in rows] == [occurrence.id]
    assert updated is not None
    assert updated.reconciled_through_at == iso_utc(DUE)
    assert updated.next_due_at == iso_utc(NEXT_DUE)


def test_late_trigger_registers_missed_not_pending(
    account_dir: Path, space_id: str
) -> None:
    now = DUE + timedelta(seconds=31)
    with tx_db(account_dir / "platform.db") as conn:
        definition = _definition(conn, space_id)
        assert trigger.trigger_due(conn, definition, planned_at=DUE, now=now) is None
        rows = _rows(conn, definition.id)
        updated = store.load_definition(conn, definition.id)

    assert [row.status for row in rows] == ["missed"]
    assert rows[0].trigger_type == "reconciliation"
    assert rows[0].missed_count == 1
    assert rows[0].covered_from == iso_utc(DUE)
    assert updated is not None
    assert updated.reconciled_through_at == iso_utc(now)
    assert updated.next_due_at == iso_utc(NEXT_DUE)


def test_duplicate_trigger_is_ignored(account_dir: Path, space_id: str) -> None:
    with tx_db(account_dir / "platform.db") as conn:
        definition = _definition(conn, space_id)
        first = trigger.trigger_due(
            conn, definition, planned_at=DUE, now=DUE + timedelta(seconds=2)
        )
        second = trigger.trigger_due(
            conn, definition, planned_at=DUE, now=DUE + timedelta(seconds=3)
        )
        rows = _rows(conn, definition.id)

    assert first is not None
    assert second is None
    assert len(rows) == 1


def test_disabled_definition_only_advances_watermark(
    account_dir: Path, space_id: str
) -> None:
    now = DUE + timedelta(seconds=2)
    with tx_db(account_dir / "platform.db") as conn:
        definition = _definition(conn, space_id, enabled=False)
        assert trigger.trigger_due(conn, definition, planned_at=DUE, now=now) is None
        rows = _rows(conn, definition.id)
        updated = store.load_definition(conn, definition.id)

    assert rows == []
    assert updated is not None
    assert updated.reconciled_through_at == iso_utc(now)
    assert updated.next_due_at is None


def test_expired_definition_creates_no_occurrence(
    account_dir: Path, space_id: str
) -> None:
    expires = datetime(2026, 12, 28, 0, 0, tzinfo=UTC)
    with tx_db(account_dir / "platform.db") as conn:
        definition = _definition(conn, space_id, expires_at=expires)
        assert (
            trigger.trigger_due(
                conn, definition, planned_at=DUE, now=DUE + timedelta(seconds=2)
            )
            is None
        )
        rows = _rows(conn, definition.id)
        updated = store.load_definition(conn, definition.id)

    assert rows == []
    assert updated is not None
    assert updated.next_due_at is None


def test_once_trigger_consumes_and_never_refires(
    account_dir: Path, space_id: str
) -> None:
    once = {"type": "once", "at": iso_utc(DUE)}
    with tx_db(account_dir / "platform.db") as conn:
        definition = _definition(conn, space_id, schedule=once)
        first = trigger.trigger_due(
            conn, definition, planned_at=DUE, now=DUE + timedelta(seconds=1)
        )
        updated = store.load_definition(conn, definition.id)
        second = trigger.trigger_due(
            conn, definition, planned_at=DUE, now=DUE + timedelta(minutes=1)
        )
        rows = _rows(conn, definition.id)

    assert first is not None
    assert updated is not None
    assert updated.once_consumed_at == iso_utc(DUE + timedelta(seconds=1))
    assert updated.next_due_at is None
    assert second is None
    assert len(rows) == 1


def test_non_due_point_is_ignored_and_watermark_reconciled(
    account_dir: Path, space_id: str
) -> None:
    watermark = DUE
    planned = datetime(2026, 12, 28, 2, 0, tzinfo=UTC)
    now = planned + timedelta(seconds=1)
    with tx_db(account_dir / "platform.db") as conn:
        definition = _definition(conn, space_id, watermark=watermark)
        assert (
            trigger.trigger_due(conn, definition, planned_at=planned, now=now) is None
        )
        rows = _rows(conn, definition.id)
        updated = store.load_definition(conn, definition.id)

    assert rows == []
    assert updated is not None
    assert updated.reconciled_through_at == iso_utc(now)
    assert updated.next_due_at == iso_utc(NEXT_DUE)


def test_out_of_order_trigger_fills_earlier_missed_then_schedules(
    account_dir: Path, space_id: str
) -> None:
    watermark = datetime(2026, 12, 26, 0, 0, tzinfo=UTC)
    with tx_db(account_dir / "platform.db") as conn:
        definition = _definition(conn, space_id, watermark=watermark)
        occurrence = trigger.trigger_due(
            conn, definition, planned_at=DUE, now=DUE + timedelta(seconds=2)
        )
        rows = _rows(conn, definition.id)
        updated = store.load_definition(conn, definition.id)

    assert occurrence is not None
    pending = [row for row in rows if row.status == "pending"]
    missed = [row for row in rows if row.status == "missed"]
    assert [row.id for row in pending] == [occurrence.id]
    assert len(missed) == 1
    assert missed[0].missed_count == 2
    assert updated is not None
    assert updated.reconciled_through_at == iso_utc(DUE)


def test_covered_by_missed_interval_is_ignored(
    account_dir: Path, space_id: str
) -> None:
    with tx_db(account_dir / "platform.db") as conn:
        definition = _definition(conn, space_id)
        store.insert_occurrence(
            conn,
            task_id=definition.id,
            definition_revision=definition.revision,
            trigger_key=f"missed:1:{iso_utc(DUE)}:{iso_utc(DUE)}",
            trigger_type="reconciliation",
            planned_at=iso_utc(DUE),
            status="missed",
            snapshot={"name": definition.name, "prompt": PROMPT},
            created_at=iso_utc(DUE),
            covered_from=iso_utc(DUE),
            covered_through=iso_utc(DUE),
            missed_count=1,
        )
        assert (
            trigger.trigger_due(
                conn, definition, planned_at=DUE, now=DUE + timedelta(seconds=2)
            )
            is None
        )
        rows = _rows(conn, definition.id)

    assert [row.status for row in rows] == ["missed"]


def test_existing_scheduled_key_is_not_duplicated(
    account_dir: Path, space_id: str
) -> None:
    with tx_db(account_dir / "platform.db") as conn:
        definition = _definition(conn, space_id)
        store.insert_occurrence(
            conn,
            task_id=definition.id,
            definition_revision=definition.revision,
            trigger_key=f"scheduled:1:{iso_utc(DUE)}",
            trigger_type="scheduled",
            planned_at=iso_utc(DUE),
            status="pending",
            snapshot={"name": definition.name, "prompt": PROMPT},
            created_at=iso_utc(DUE),
        )
        assert (
            trigger.trigger_due(
                conn, definition, planned_at=DUE, now=DUE + timedelta(seconds=2)
            )
            is None
        )
        rows = _rows(conn, definition.id)

    assert [row.status for row in rows] == ["pending"]


def test_transitions_cas_and_merged_session_binding(
    account_dir: Path, space_id: str
) -> None:
    with tx_db(account_dir / "platform.db") as conn:
        definition = _definition(conn, space_id, output_mode="merged")
        occurrence = store.insert_occurrence(
            conn,
            task_id=definition.id,
            definition_revision=definition.revision,
            trigger_key="scheduled:1:test",
            trigger_type="scheduled",
            planned_at=iso_utc(DUE),
            status="pending",
            snapshot={"name": definition.name, "prompt": PROMPT},
            created_at=iso_utc(DUE),
        )
        assert transitions.mark_running(conn, occurrence.id, started_at=iso_utc(DUE))
        assert not transitions.mark_running(conn, occurrence.id, started_at=iso_utc(DUE))
        assert transitions.attach_session(conn, occurrence.id, "session-1")
        assert not transitions.attach_session(conn, occurrence.id, "session-2")
        assert transitions.finish_running(
            conn, occurrence.id, status="done", finished_at=iso_utc(DUE),
            report={"status": "done"},
        )
        assert not transitions.finish_running(
            conn, occurrence.id, status="failed", finished_at=iso_utc(DUE),
            report={"status": "failed"},
        )
        stored = store.load_occurrence(conn, occurrence.id)
        assert stored is not None
        assert stored.status == "done"
        assert stored.session_id == "session-1"
        assert not transitions.set_merged_session(
            conn, definition.id, space_id="other-space", session_id="session-9"
        )
        assert transitions.set_merged_session(
            conn, definition.id, space_id=space_id, session_id="session-9"
        )
        assert not transitions.set_merged_session(
            conn, definition.id, space_id=space_id, session_id="session-10"
        )
        merged = store.load_definition(conn, definition.id)
        assert merged is not None
        assert merged.merged_session_id == "session-9"

        pending = store.insert_occurrence(
            conn,
            task_id=definition.id,
            definition_revision=definition.revision,
            trigger_key="manual:test-2",
            trigger_type="manual",
            planned_at=iso_utc(DUE),
            status="pending",
            snapshot={"name": definition.name, "prompt": PROMPT},
            created_at=iso_utc(DUE),
        )
        assert transitions.fail_pending(
            conn, pending.id, finished_at=iso_utc(DUE), report={"status": "failed"}
        )
        assert not transitions.fail_pending(
            conn, pending.id, finished_at=iso_utc(DUE), report={"status": "failed"}
        )
        failed = store.load_occurrence(conn, pending.id)
        assert failed is not None
        assert failed.status == "failed"


def test_interval_trigger_registers_on_time_point(
    account_dir: Path, space_id: str
) -> None:
    schedule = {"type": "interval", "every_seconds": 3600}
    base = datetime(2026, 12, 28, 0, 0, tzinfo=UTC)
    planned = base + timedelta(hours=3)
    with tx_db(account_dir / "platform.db") as conn:
        definition = store.insert_definition(
            conn,
            space_id=space_id,
            name="整点任务",
            schedule=schedule,
            prompt=PROMPT,
            enabled=True,
            schedule_effective_at=iso_utc(base),
            reconciled_through_at=iso_utc(base + timedelta(hours=2)),
            next_due_at=iso_utc(planned),
            created_at=iso_utc(base),
        )
        occurrence = trigger.trigger_due(
            conn, definition, planned_at=planned, now=planned + timedelta(seconds=2)
        )
        updated = store.load_definition(conn, definition.id)

    assert occurrence is not None
    assert occurrence.status == "pending"
    assert occurrence.planned_at == iso_utc(planned)
    assert updated is not None
    assert updated.reconciled_through_at == iso_utc(planned)
    assert updated.next_due_at == iso_utc(planned + timedelta(hours=1))
