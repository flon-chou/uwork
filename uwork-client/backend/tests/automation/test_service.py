"""定义域编排：校验、上限、编辑对账、墓碑与补跑（§10.2／§10.6／§10.10）。"""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest

from uwork_kernel.automation import records, store
from uwork_kernel.automation.errors import (
    AUTOMATION_RERUN_CONFLICT,
    AUTOMATION_SCHEDULE_INVALID,
    AUTOMATION_SPACE_REQUIRED,
    AUTOMATION_TASK_INVALID,
    AUTOMATION_TASK_LIMIT_REACHED,
    AUTOMATION_TASK_NOT_FOUND,
    AutomationError,
)
from uwork_kernel.automation.schedule import iso_utc
from uwork_kernel.automation.service import TASK_LIMIT, AutomationService
from uwork_kernel.platform.db import connect_db, tx_db

PROMPT = "每天把下载文件夹里超过 30 天的文件列出来"
CALENDAR = {"type": "calendar", "cron": "0 9 * * *", "timezone": "Asia/Shanghai"}


def _create(
    service: AutomationService, space: str, **overrides: Any
) -> store.DefinitionRow:
    payload: dict[str, Any] = {
        "name": "整理下载文件夹",
        "prompt": PROMPT,
        "schedule": CALENDAR,
        "space_id": space,
    }
    payload.update(overrides)
    return service.create_task(**payload)


def _occurrences(account_dir: Path, task_id: str) -> list[store.OccurrenceRow]:
    with connect_db(account_dir / "platform.db") as conn:
        rows, _, _ = records.list_occurrences(
            conn, task_id=task_id, status=None, limit=200, before=None
        )
        return rows


def _audit(account_dir: Path) -> list[tuple[str, str]]:
    with connect_db(account_dir / "platform.db") as conn:
        rows = conn.execute(
            "SELECT event_type, payload_json FROM business_audit_outbox"
            " ORDER BY chain_index"
        ).fetchall()
    return [(str(row[0]), str(row[1])) for row in rows]


def _missed_target(
    service: AutomationService,
    space_id: str,
    account_dir: Path,
    set_watermark: Any,
) -> tuple[str, str]:
    row = _create(service, space_id)
    set_watermark(row.id, datetime.now(UTC) - timedelta(days=2))
    service.update_task(row.id, name="对账")
    missed = [item for item in _occurrences(account_dir, row.id) if item.status == "missed"]
    return row.id, missed[0].id


@pytest.mark.parametrize(
    "overrides",
    [{"name": "  "}, {"prompt": ""}, {"name": None}, {"prompt": None}],
)
def test_create_rejects_empty_text(
    service: AutomationService, space_id: str, overrides: dict[str, Any]
) -> None:
    with pytest.raises(AutomationError) as excinfo:
        _create(service, space_id, **overrides)
    assert excinfo.value.code == AUTOMATION_TASK_INVALID


@pytest.mark.parametrize(
    "schedule",
    [
        {"type": "calendar", "cron": "0 9 * *"},
        {"type": "calendar", "cron": "0 9 * * *", "timezone": "Not/AZone"},
        {"type": "interval", "every_seconds": 0},
        {"type": "once", "at": "2020-01-01T00:00:00+00:00"},
        None,
    ],
)
def test_create_rejects_invalid_schedule(
    service: AutomationService, space_id: str, schedule: object
) -> None:
    with pytest.raises(AutomationError) as excinfo:
        _create(service, space_id, schedule=schedule)
    assert excinfo.value.code == AUTOMATION_SCHEDULE_INVALID


@pytest.mark.parametrize("candidate", [None, "", "  ", "sp-unknown"])
def test_create_requires_usable_space(
    service: AutomationService, space_id: str, candidate: object
) -> None:
    with pytest.raises(AutomationError) as excinfo:
        _create(service, space_id, space_id=candidate)
    assert excinfo.value.code == AUTOMATION_SPACE_REQUIRED


def test_create_rejects_unknown_source(service: AutomationService, space_id: str) -> None:
    with pytest.raises(AutomationError) as excinfo:
        _create(service, space_id, source="webhook")
    assert excinfo.value.code == AUTOMATION_TASK_INVALID


def test_create_stores_definition_and_audits_metadata_only(
    service: AutomationService, space_id: str, account_dir: Path
) -> None:
    row = _create(service, space_id, source="template")

    assert row.revision == 1
    assert row.enabled is True
    assert row.schedule == CALENDAR
    assert row.next_due_at is not None
    events = _audit(account_dir)
    assert [event for event, _ in events] == ["automation.task_created"]
    payload = json.loads(events[0][1])
    assert payload == {
        "task_id": row.id,
        "name": row.name,
        "space_id": row.space_id,
        "source": "template",
        "revision": 1,
    }
    assert PROMPT not in events[0][1]


def test_task_limit_counts_non_tombstones(
    service: AutomationService, space_id: str, account_dir: Path
) -> None:
    moment = iso_utc(datetime.now(UTC))
    with tx_db(account_dir / "platform.db") as conn:
        for index in range(TASK_LIMIT):
            store.insert_definition(
                conn,
                space_id=space_id,
                name=f"任务{index}",
                schedule=CALENDAR,
                prompt=PROMPT,
                enabled=True,
                schedule_effective_at=moment,
                reconciled_through_at=moment,
                next_due_at=None,
                created_at=moment,
            )

    with pytest.raises(AutomationError) as excinfo:
        _create(service, space_id)
    assert excinfo.value.code == AUTOMATION_TASK_LIMIT_REACHED

    service.delete_task(service.list_tasks()[0].id, confirm=True)
    assert _create(service, space_id).revision == 1


def test_update_requires_at_least_one_field(
    service: AutomationService, space_id: str
) -> None:
    row = _create(service, space_id)
    with pytest.raises(AutomationError) as excinfo:
        service.update_task(row.id)
    assert excinfo.value.code == AUTOMATION_TASK_INVALID


def test_update_bumps_revision_and_resets_watermark(
    service: AutomationService, space_id: str, account_dir: Path
) -> None:
    row = _create(service, space_id)
    updated = service.update_task(row.id, name="新名称")

    assert updated.revision == 2
    assert updated.name == "新名称"
    assert updated.prompt == PROMPT
    assert updated.reconciled_through_at == updated.schedule_effective_at
    assert updated.next_due_at is not None
    assert _occurrences(account_dir, row.id) == []


def test_update_reconciles_old_revision_first(
    service: AutomationService,
    space_id: str,
    account_dir: Path,
    set_watermark: Any,
) -> None:
    row = _create(service, space_id)
    set_watermark(row.id, datetime.now(UTC) - timedelta(days=3))
    updated = service.update_task(row.id, name="新名称")

    missed = [item for item in _occurrences(account_dir, row.id) if item.status == "missed"]
    assert len(missed) == 1
    assert missed[0].definition_revision == 1
    assert missed[0].missed_count >= 1
    assert updated.revision == 2
    assert updated.reconciled_through_at == updated.schedule_effective_at


def test_disabled_interval_registers_no_missed(
    service: AutomationService,
    space_id: str,
    account_dir: Path,
    set_watermark: Any,
) -> None:
    row = _create(service, space_id)
    paused = service.update_task(row.id, enabled=False)
    assert paused.enabled is False
    assert paused.next_due_at is None

    set_watermark(row.id, datetime.now(UTC) - timedelta(days=3))
    service.update_task(row.id, name="暂停中改名")
    assert _occurrences(account_dir, row.id) == []


def _force_past_once(
    service: AutomationService, space_id: str, account_dir: Path
) -> str:
    """把单次任务的时间与水位拨到过去，模拟到点时内核未运行。"""
    row = _create(
        service,
        space_id,
        schedule={"type": "once", "at": (datetime.now(UTC) + timedelta(hours=2)).isoformat()},
    )
    past = datetime.now(UTC) - timedelta(hours=3)
    with tx_db(account_dir / "platform.db") as conn:
        store.update_definition(
            conn,
            row.id,
            name=row.name,
            prompt=row.prompt,
            schedule={"type": "once", "at": iso_utc(past)},
            space_id=space_id,
            enabled=True,
            revision=row.revision,
            schedule_effective_at=iso_utc(past - timedelta(hours=1)),
            reconciled_through_at=iso_utc(past - timedelta(hours=1)),
            next_due_at=None,
            once_consumed_at=None,
            updated_at=iso_utc(past),
            model_id=row.model_id,
            expires_at=row.expires_at,
            output_mode=row.output_mode,
            merged_session_id=row.merged_session_id,
            unattended=row.unattended,
        )
    return row.id


def test_rename_does_not_retrigger_consumed_once(
    service: AutomationService, space_id: str, account_dir: Path
) -> None:
    task_id = _force_past_once(service, space_id, account_dir)
    service.update_task(task_id, name="改名一次")
    consumed = service.list_tasks()[0]
    assert consumed.once_consumed_at is not None
    assert consumed.next_due_at is None
    assert len(_occurrences(account_dir, task_id)) == 1

    service.update_task(task_id, name="再改名")
    assert len(_occurrences(account_dir, task_id)) == 1


def test_edit_elapsed_once_accepts_unchanged_schedule(
    service: AutomationService, space_id: str, account_dir: Path
) -> None:
    task_id = _force_past_once(service, space_id, account_dir)
    stored = service.list_tasks()[0]

    updated = service.update_task(task_id, name="改名一次", schedule=stored.schedule)

    assert updated.schedule == stored.schedule
    assert updated.name == "改名一次"
    assert updated.once_consumed_at is not None
    assert updated.next_due_at is None
    assert [row.status for row in _occurrences(account_dir, task_id)] == ["missed"]


def test_edit_elapsed_once_rejects_changed_past_time(
    service: AutomationService, space_id: str, account_dir: Path
) -> None:
    task_id = _force_past_once(service, space_id, account_dir)
    past = iso_utc(datetime.now(UTC) - timedelta(hours=1))

    with pytest.raises(AutomationError) as excinfo:
        service.update_task(task_id, schedule={"type": "once", "at": past})
    assert excinfo.value.code == AUTOMATION_SCHEDULE_INVALID


def test_schedule_change_resets_once_consumption(
    service: AutomationService, space_id: str, account_dir: Path
) -> None:
    task_id = _force_past_once(service, space_id, account_dir)
    service.update_task(task_id, name="改名一次")
    assert service.list_tasks()[0].once_consumed_at is not None

    future = (datetime.now(UTC) + timedelta(days=1)).isoformat()
    updated = service.update_task(task_id, schedule={"type": "once", "at": future})
    assert updated.once_consumed_at is None
    assert updated.next_due_at is not None


def test_unknown_task_is_not_found(service: AutomationService) -> None:
    calls = (
        lambda: service.update_task("missing", name="x"),
        lambda: service.delete_task("missing", confirm=True),
        lambda: service.rerun("missing", occurrence_id="x", idempotency_id="y"),
    )
    for call in calls:
        with pytest.raises(AutomationError) as excinfo:
            call()
        assert excinfo.value.code == AUTOMATION_TASK_NOT_FOUND


def test_delete_requires_confirmation(
    service: AutomationService, space_id: str
) -> None:
    row = _create(service, space_id)
    with pytest.raises(AutomationError) as excinfo:
        service.delete_task(row.id, confirm=False)
    assert excinfo.value.code == AUTOMATION_TASK_INVALID
    assert len(service.list_tasks()) == 1


def test_tombstone_hides_task_but_keeps_history(
    service: AutomationService,
    space_id: str,
    account_dir: Path,
    set_watermark: Any,
) -> None:
    row = _create(service, space_id)
    set_watermark(row.id, datetime.now(UTC) - timedelta(days=2))
    service.update_task(row.id, name="触发对账")
    service.delete_task(row.id, confirm=True)

    assert service.list_tasks() == []
    archived = service.list_tasks(include_deleted=True)
    assert [item.id for item in archived] == [row.id]
    rows, total, _ = service.list_occurrences(task_id=row.id)
    assert total == 1
    assert rows[0].status == "missed"
    events = _audit(account_dir)
    assert events[-1][0] == "automation.task_deleted"
    assert PROMPT not in events[-1][1]
    assert "automation.task_run" not in {event for event, _ in events}


def test_occurrences_are_listed_newest_first_with_paging(
    service: AutomationService, space_id: str, account_dir: Path
) -> None:
    row = _create(service, space_id)
    with tx_db(account_dir / "platform.db") as conn:
        for index in range(3):
            planned = f"2026-12-0{index + 1}T01:00:00+00:00"
            store.insert_occurrence(
                conn,
                task_id=row.id,
                definition_revision=1,
                trigger_key=f"scheduled:1:{index}",
                trigger_type="scheduled",
                planned_at=planned,
                status="pending",
                snapshot={"prompt": PROMPT},
                created_at=planned,
            )

    rows, total, cursor = service.list_occurrences(task_id=row.id, limit=2)
    assert total == 3
    assert [item.planned_at for item in rows] == [
        "2026-12-03T01:00:00+00:00",
        "2026-12-02T01:00:00+00:00",
    ]
    assert cursor is not None
    assert rows[0].task_name == row.name
    assert rows[0].task_deleted is False
    page, total_page, tail = service.list_occurrences(
        task_id=row.id, limit=2, before=cursor
    )
    assert [item.planned_at for item in page] == ["2026-12-01T01:00:00+00:00"]
    assert total_page == 3
    assert tail is None
    assert len(service.list_occurrences(task_id=row.id, limit=999)[0]) == 3
    assert service.list_occurrences(status="done")[0] == []
    with pytest.raises(AutomationError):
        service.list_occurrences(task_id=row.id, before="not-a-cursor")


def test_rerun_creates_one_pending_per_intent(
    service: AutomationService,
    space_id: str,
    account_dir: Path,
    set_watermark: Any,
) -> None:
    task_id, missed_id = _missed_target(service, space_id, account_dir, set_watermark)
    first = service.rerun(task_id, occurrence_id=missed_id, idempotency_id="intent-1")
    again = service.rerun(task_id, occurrence_id=missed_id, idempotency_id="intent-1")

    assert first.id == again.id
    assert first.status == "pending"
    assert first.trigger_type == "manual"
    assert first.rerun_of == missed_id
    assert first.definition_snapshot["prompt"] == PROMPT
    # 补跑已产出执行记录：被接替的错过不再列进执行记录，原错过行仍在库内可追溯
    assert service.list_occurrences(task_id=task_id)[1] == 1
    assert [item.status for item in _occurrences(account_dir, task_id)] == ["pending"]
    with connect_db(account_dir / "platform.db") as conn:
        original = store.load_occurrence(conn, missed_id)
    assert original is not None and original.status == "missed"


def test_rerun_requires_missed_target(
    service: AutomationService,
    space_id: str,
    account_dir: Path,
    set_watermark: Any,
) -> None:
    task_id, missed_id = _missed_target(service, space_id, account_dir, set_watermark)
    pending = service.rerun(task_id, occurrence_id=missed_id, idempotency_id="intent-1")
    with pytest.raises(AutomationError) as excinfo:
        service.rerun(task_id, occurrence_id=pending.id, idempotency_id="intent-2")
    assert excinfo.value.code == AUTOMATION_RERUN_CONFLICT


def test_rerun_rejects_key_taken_by_other_target(
    service: AutomationService,
    space_id: str,
    account_dir: Path,
    set_watermark: Any,
) -> None:
    task_id, missed_id = _missed_target(service, space_id, account_dir, set_watermark)
    service.rerun(task_id, occurrence_id=missed_id, idempotency_id="intent-1")

    other = _create(service, space_id, name="另一个任务")
    set_watermark(other.id, datetime.now(UTC) - timedelta(days=2))
    service.update_task(other.id, name="对账")
    other_missed = [
        item for item in _occurrences(account_dir, other.id) if item.status == "missed"
    ][0]
    with pytest.raises(AutomationError) as excinfo:
        service.rerun(other.id, occurrence_id=other_missed.id, idempotency_id="intent-1")
    assert excinfo.value.code == AUTOMATION_RERUN_CONFLICT


@pytest.mark.parametrize(
    "kwargs",
    [
        {"occurrence_id": "x", "idempotency_id": ""},
        {"occurrence_id": "", "idempotency_id": "k"},
    ],
)
def test_rerun_requires_identifiers(
    service: AutomationService,
    space_id: str,
    account_dir: Path,
    set_watermark: Any,
    kwargs: dict[str, str],
) -> None:
    task_id, _ = _missed_target(service, space_id, account_dir, set_watermark)
    with pytest.raises(AutomationError) as excinfo:
        service.rerun(task_id, **kwargs)
    assert excinfo.value.code == AUTOMATION_TASK_INVALID


def test_rerun_rejects_unknown_occurrence(
    service: AutomationService,
    space_id: str,
    account_dir: Path,
    set_watermark: Any,
) -> None:
    task_id, _ = _missed_target(service, space_id, account_dir, set_watermark)
    with pytest.raises(AutomationError) as excinfo:
        service.rerun(task_id, occurrence_id="missing", idempotency_id="k")
    assert excinfo.value.code == AUTOMATION_TASK_NOT_FOUND


def test_rerun_on_tombstoned_task_is_not_found(
    service: AutomationService,
    space_id: str,
    account_dir: Path,
    set_watermark: Any,
) -> None:
    task_id, missed_id = _missed_target(service, space_id, account_dir, set_watermark)
    service.delete_task(task_id, confirm=True)
    with pytest.raises(AutomationError) as excinfo:
        service.rerun(task_id, occurrence_id=missed_id, idempotency_id="k")
    assert excinfo.value.code == AUTOMATION_TASK_NOT_FOUND
