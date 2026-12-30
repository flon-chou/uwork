"""水位对账与 missed 合并登记（§10.6）。"""

from __future__ import annotations

import sqlite3
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from uwork_kernel.automation import reconcile as reconciliation
from uwork_kernel.automation import records, store
from uwork_kernel.automation.schedule import iso_utc
from uwork_kernel.platform.db import tx_db

PROMPT = "指令正文，仅本地保存"
CALENDAR = {"type": "calendar", "cron": "0 9 * * *", "timezone": "Asia/Shanghai"}
ONCE = {"type": "once", "at": "2026-12-28T01:00:00+00:00"}
EFFECTIVE = datetime(2026, 12, 27, 0, 0, tzinfo=UTC)
NOW = datetime(2026, 12, 30, 12, 0, tzinfo=UTC)


def _definition(
    conn: sqlite3.Connection,
    space_id: str,
    *,
    schedule: dict[str, Any] = CALENDAR,
    enabled: bool = True,
    watermark: datetime = EFFECTIVE,
) -> store.DefinitionRow:
    return store.insert_definition(
        conn,
        space_id=space_id,
        name="测试任务",
        schedule=schedule,
        prompt=PROMPT,
        enabled=enabled,
        schedule_effective_at=iso_utc(EFFECTIVE),
        reconciled_through_at=iso_utc(watermark),
        next_due_at=None,
        created_at=iso_utc(EFFECTIVE),
    )


def _scheduled(
    conn: sqlite3.Connection,
    definition: store.DefinitionRow,
    moment: datetime,
) -> None:
    store.insert_occurrence(
        conn,
        task_id=definition.id,
        definition_revision=definition.revision,
        trigger_key=f"scheduled:{definition.revision}:{iso_utc(moment)}",
        trigger_type="scheduled",
        planned_at=iso_utc(moment),
        status="pending",
        snapshot={"name": definition.name, "prompt": PROMPT, "schedule": CALENDAR},
        created_at=iso_utc(moment),
    )


def _missed(conn: sqlite3.Connection, task_id: str) -> list[store.OccurrenceRow]:
    rows, _, _ = records.list_occurrences(
        conn, task_id=task_id, status=None, limit=200, before=None
    )
    return [row for row in rows if row.status == "missed"]


def test_missed_merges_consecutive_points(account_dir: Path, space_id: str) -> None:
    with tx_db(account_dir / "platform.db") as conn:
        definition = _definition(conn, space_id)
        reconciliation.reconcile(conn, definition, now=NOW)
        rows = _missed(conn, definition.id)
        updated = store.load_definition(conn, definition.id)

    assert len(rows) == 1
    row = rows[0]
    assert row.trigger_type == "reconciliation"
    assert row.missed_count == 4
    assert row.covered_from == "2026-12-27T01:00:00+00:00"
    assert row.covered_through == "2026-12-30T01:00:00+00:00"
    assert row.planned_at == row.covered_through
    assert row.trigger_key == f"missed:1:{row.covered_from}:{row.covered_through}"
    assert row.definition_snapshot["prompt"] == PROMPT
    assert updated is not None
    assert updated.reconciled_through_at == iso_utc(NOW)
    assert updated.next_due_at == "2026-12-31T01:00:00+00:00"


def test_reconcile_does_not_duplicate_on_rerun(
    account_dir: Path, space_id: str
) -> None:
    with tx_db(account_dir / "platform.db") as conn:
        definition = _definition(conn, space_id)
        reconciliation.reconcile(conn, definition, now=NOW)
        store.advance_watermark(
            conn,
            definition.id,
            reconciled_through_at=iso_utc(EFFECTIVE),
            next_due_at=None,
            once_consumed_at=None,
        )
        reloaded = store.load_definition(conn, definition.id)
        assert reloaded is not None
        reconciliation.reconcile(conn, reloaded, now=NOW)
        rows = _missed(conn, definition.id)

    assert len(rows) == 1


def test_large_interval_window_is_counted_arithmetically(
    account_dir: Path, space_id: str
) -> None:
    schedule = {"type": "interval", "every_seconds": 1}
    with tx_db(account_dir / "platform.db") as conn:
        definition = _definition(conn, space_id, schedule=schedule)
        reconciliation.reconcile(conn, definition, now=NOW)
        rows = _missed(conn, definition.id)

    assert len(rows) == 1
    row = rows[0]
    assert row.missed_count == int((NOW - EFFECTIVE).total_seconds())
    assert row.covered_from == iso_utc(EFFECTIVE + timedelta(seconds=1))
    assert row.covered_through == iso_utc(NOW)


def test_interval_scheduled_point_splits_missed_runs(
    account_dir: Path, space_id: str
) -> None:
    schedule = {"type": "interval", "every_seconds": 3600}
    covered = datetime(2026, 12, 28, 5, 0, tzinfo=UTC)
    with tx_db(account_dir / "platform.db") as conn:
        definition = _definition(conn, space_id, schedule=schedule)
        _scheduled(conn, definition, covered)
        reconciliation.reconcile(conn, definition, now=NOW)
        rows = sorted(_missed(conn, definition.id), key=lambda row: row.covered_from or "")

    assert [row.missed_count for row in rows] == [28, 55]
    assert rows[0].covered_from == "2026-12-27T01:00:00+00:00"
    assert rows[0].covered_through == "2026-12-28T04:00:00+00:00"
    assert rows[1].covered_from == "2026-12-28T06:00:00+00:00"
    assert rows[1].covered_through == iso_utc(NOW)


def test_large_calendar_window_is_counted_by_day(
    account_dir: Path, space_id: str
) -> None:
    schedule = {"type": "calendar", "cron": "* * * * *", "timezone": "Asia/Shanghai"}
    with tx_db(account_dir / "platform.db") as conn:
        definition = _definition(conn, space_id, schedule=schedule)
        reconciliation.reconcile(conn, definition, now=NOW)
        rows = _missed(conn, definition.id)

    assert len(rows) == 1
    assert rows[0].missed_count == 5040
    assert rows[0].covered_from == "2026-12-27T00:01:00+00:00"
    assert rows[0].covered_through == iso_utc(NOW)


def test_existing_scheduled_point_splits_missed_runs(
    account_dir: Path, space_id: str
) -> None:
    covered = datetime(2026, 12, 28, 1, 0, tzinfo=UTC)
    with tx_db(account_dir / "platform.db") as conn:
        definition = _definition(conn, space_id)
        _scheduled(conn, definition, covered)
        reconciliation.reconcile(conn, definition, now=NOW)
        rows = _missed(conn, definition.id)

    assert sorted(row.missed_count for row in rows) == [1, 2]
    assert all(row.covered_from != iso_utc(covered) for row in rows)


def test_covered_interval_is_not_registered_again(
    account_dir: Path, space_id: str
) -> None:
    with tx_db(account_dir / "platform.db") as conn:
        definition = _definition(conn, space_id)
        reconciliation.reconcile(conn, definition, now=NOW)
        store.advance_watermark(
            conn,
            definition.id,
            reconciled_through_at=iso_utc(EFFECTIVE),
            next_due_at=None,
            once_consumed_at=None,
        )
        reloaded = store.load_definition(conn, definition.id)
        assert reloaded is not None
        reconciliation.reconcile(conn, reloaded, now=NOW + timedelta(days=1))
        rows = sorted(_missed(conn, definition.id), key=lambda row: row.covered_from or "")

    assert len(rows) == 2
    assert rows[0].missed_count == 4
    assert rows[1].covered_from == "2026-12-31T01:00:00+00:00"
    assert rows[1].missed_count == 1


def test_disabled_only_advances_watermark(account_dir: Path, space_id: str) -> None:
    with tx_db(account_dir / "platform.db") as conn:
        definition = _definition(conn, space_id, enabled=False)
        reconciliation.reconcile(conn, definition, now=NOW)
        rows, _, _ = records.list_occurrences(
            conn, task_id=definition.id, status=None, limit=200, before=None
        )
        updated = store.load_definition(conn, definition.id)

    assert rows == []
    assert updated is not None
    assert updated.reconciled_through_at == iso_utc(NOW)
    assert updated.next_due_at is None


def test_watermark_never_moves_backwards(account_dir: Path, space_id: str) -> None:
    with tx_db(account_dir / "platform.db") as conn:
        definition = _definition(conn, space_id, watermark=NOW)
        reconciliation.reconcile(conn, definition, now=EFFECTIVE)
        rows, _, _ = records.list_occurrences(
            conn, task_id=definition.id, status=None, limit=200, before=None
        )
        updated = store.load_definition(conn, definition.id)

    assert rows == []
    assert updated is not None
    assert updated.reconciled_through_at == iso_utc(NOW)


def test_once_consumed_after_missed(account_dir: Path, space_id: str) -> None:
    with tx_db(account_dir / "platform.db") as conn:
        definition = _definition(conn, space_id, schedule=ONCE)
        reconciliation.reconcile(conn, definition, now=NOW)
        rows = _missed(conn, definition.id)
        updated = store.load_definition(conn, definition.id)
        assert updated is not None
        reconciliation.reconcile(conn, updated, now=NOW + timedelta(days=1))
        after, _, _ = records.list_occurrences(
            conn, task_id=definition.id, status=None, limit=200, before=None
        )

    assert len(rows) == 1
    assert updated.once_consumed_at == iso_utc(NOW)
    assert updated.next_due_at is None
    assert len(after) == 1


def test_once_covered_by_scheduled_marks_consumed(
    account_dir: Path, space_id: str
) -> None:
    moment = datetime(2026, 12, 28, 1, 0, tzinfo=UTC)
    with tx_db(account_dir / "platform.db") as conn:
        definition = _definition(conn, space_id, schedule=ONCE)
        _scheduled(conn, definition, moment)
        reconciliation.reconcile(conn, definition, now=NOW)
        rows, _, _ = records.list_occurrences(
            conn, task_id=definition.id, status=None, limit=200, before=None
        )
        updated = store.load_definition(conn, definition.id)

    assert [row.status for row in rows] == ["pending"]
    assert updated is not None
    assert updated.once_consumed_at == iso_utc(NOW)
    assert updated.next_due_at is None
