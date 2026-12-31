"""发生执行器：队列调度、空间执行锁、状态落库与审计（§10.3／§10.4／§10.7）。"""

from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from uwork_kernel.automation import store
from uwork_kernel.automation.executor import OccurrenceExecutor
from uwork_kernel.automation.runner import RunOutcome
from uwork_kernel.automation.schedule import iso_utc
from uwork_kernel.platform.db import connect_db, tx_db

NOW = datetime(2026, 12, 31, 7, 30, tzinfo=UTC)
PROMPT = "仅本地保存的指令正文"


def _definition(
    conn: Any,
    space_id: str,
    *,
    enabled: bool = True,
    output_mode: str = "new_session",
    name: str = "每日天气",
) -> store.DefinitionRow:
    return store.insert_definition(
        conn,
        space_id=space_id,
        name=name,
        schedule={"type": "calendar", "cron": "30 7 * * *", "timezone": "Asia/Shanghai"},
        prompt=PROMPT,
        enabled=enabled,
        schedule_effective_at=iso_utc(NOW),
        reconciled_through_at=iso_utc(NOW),
        next_due_at="2026-12-31T23:30:00+00:00",
        created_at=iso_utc(NOW),
        output_mode=output_mode,
    )


def _pending(
    conn: Any,
    definition: store.DefinitionRow,
    *,
    key: str,
    space_id: str | None = None,
    output_mode: str | None = None,
    name: str | None = None,
    planned_at: datetime | None = None,
) -> store.OccurrenceRow:
    return store.insert_occurrence(
        conn,
        task_id=definition.id,
        definition_revision=definition.revision,
        trigger_key=key,
        trigger_type="scheduled",
        planned_at=iso_utc(planned_at or NOW),
        status="pending",
        snapshot={
            "name": name or definition.name,
            "prompt": PROMPT,
            "space_id": space_id or definition.space_id,
            "model_id": None,
            "output_mode": output_mode or definition.output_mode,
            "unattended": True,
        },
        created_at=iso_utc(NOW),
    )


def _load(account_dir: Path, occurrence_id: str) -> store.OccurrenceRow:
    with connect_db(account_dir / "platform.db") as conn:
        row = store.load_occurrence(conn, occurrence_id)
        assert row is not None
        return row


def _audit(account_dir: Path) -> list[tuple[str, dict[str, Any]]]:
    with connect_db(account_dir / "platform.db") as conn:
        rows = conn.execute(
            "SELECT event_type, payload_json FROM business_audit_outbox ORDER BY chain_index"
        ).fetchall()
    return [(str(row[0]), json.loads(str(row[1]))) for row in rows]


class _Runner:
    def __init__(
        self,
        *,
        outcome: RunOutcome | None = None,
        error: Exception | None = None,
        gates: list[asyncio.Event] | None = None,
        bind_session: str | None = None,
    ) -> None:
        self._outcome = outcome or RunOutcome(status="done", summary="ok", credits_consumed=1)
        self._error = error
        self._gates = gates or []
        self._bind_session = bind_session
        self.calls: list[str] = []
        self.entered: list[str] = []
        self.start_times: list[str] = []

    async def run(
        self, occurrence: store.OccurrenceRow, definition: store.DefinitionRow,
        *, started_at: str, on_session: Any = None,
    ) -> RunOutcome:
        index = len(self.calls)
        self.calls.append(occurrence.id)
        self.entered.append(occurrence.id)
        self.start_times.append(started_at)
        if index < len(self._gates):
            await self._gates[index].wait()
        if self._error is not None:
            raise self._error
        if self._bind_session is not None and on_session is not None:
            on_session(occurrence, self._bind_session, True)
        return self._outcome


async def _until(predicate: Any) -> None:
    for _ in range(200):
        if predicate():
            return
        await asyncio.sleep(0.005)
    raise AssertionError("条件未在预期时间内成立")


async def test_executor_persists_done_report_session_and_audit(
    account_dir: Path, space_id: str
) -> None:
    with tx_db(account_dir / "platform.db") as conn:
        definition = _definition(conn, space_id)
        occurrence = _pending(conn, definition, key="scheduled:1:test")
    runner = _Runner(bind_session="sess-1")
    executor = OccurrenceExecutor(account_dir, runner, clock=lambda: NOW)

    await executor.process_pending()
    await executor.wait_for_tasks()

    stored = _load(account_dir, occurrence.id)
    assert stored.status == "done"
    assert stored.started_at == iso_utc(NOW)
    assert stored.finished_at == iso_utc(NOW)
    assert stored.session_id == "sess-1"
    assert stored.report == {
        "status": "done",
        "partial_due_to_credit": False,
        "planned_at": iso_utc(NOW),
        "started_at": iso_utc(NOW),
        "finished_at": iso_utc(NOW),
        "queued_ms": 0,
        "credits_consumed": 1,
        "summary": "ok",
    }
    events = _audit(account_dir)
    assert len(events) == 1
    event_type, payload = events[0]
    assert event_type == "automation.task_run"
    assert payload == {
        "task_id": definition.id,
        "occurrence_id": occurrence.id,
        "name": definition.name,
        "space_id": space_id,
        "trigger_type": "scheduled",
        "status": "done",
        "credits_consumed": 1,
    }
    assert PROMPT not in json.dumps(payload, ensure_ascii=False)
    assert runner.start_times == [iso_utc(NOW)]


async def test_space_lock_serializes_same_space_and_releases_for_next(
    account_dir: Path, space_id: str
) -> None:
    with tx_db(account_dir / "platform.db") as conn:
        definition = _definition(conn, space_id)
        first = _pending(
            conn, definition, key="scheduled:1:a", name="先到",
            planned_at=NOW - timedelta(seconds=1),
        )
        second = _pending(conn, definition, key="scheduled:1:b", name="后到")
    gate_first, gate_second = asyncio.Event(), asyncio.Event()
    runner = _Runner(gates=[gate_first, gate_second])
    executor = OccurrenceExecutor(account_dir, runner, clock=lambda: NOW)

    await executor.process_pending()
    await _until(lambda: len(runner.entered) == 1)
    assert runner.calls == [first.id]
    assert _load(account_dir, first.id).status == "running"
    assert _load(account_dir, second.id).status == "pending"

    gate_first.set()
    await executor.wait_for_tasks()
    assert _load(account_dir, first.id).status == "done"
    assert _load(account_dir, second.id).status == "pending"

    await executor.process_pending()
    await _until(lambda: len(runner.entered) == 2)
    assert runner.calls == [first.id, second.id]
    gate_second.set()
    await executor.wait_for_tasks()
    assert _load(account_dir, second.id).status == "done"


async def test_different_spaces_do_not_block_each_other(
    account_dir: Path, space_id: str
) -> None:
    other_space = "sp-other"
    with tx_db(account_dir / "platform.db") as conn:
        definition = _definition(conn, space_id)
        first = _pending(conn, definition, key="scheduled:1:a")
        second = _pending(conn, definition, key="scheduled:1:b", space_id=other_space)
    gate_a, gate_b = asyncio.Event(), asyncio.Event()
    runner = _Runner(gates=[gate_a, gate_b])
    executor = OccurrenceExecutor(account_dir, runner, clock=lambda: NOW)

    await executor.process_pending()
    await _until(lambda: len(runner.entered) == 2)
    assert set(runner.calls) == {first.id, second.id}
    gate_a.set()
    gate_b.set()
    await executor.wait_for_tasks()


async def test_disabled_and_deleted_tasks_fail_pending_before_start(
    account_dir: Path, space_id: str
) -> None:
    with tx_db(account_dir / "platform.db") as conn:
        disabled = _definition(conn, space_id, enabled=False, name="停用任务")
        pending_disabled = _pending(conn, disabled, key="manual:disabled")
        deleted = _definition(conn, space_id, name="删除任务")
        pending_deleted = _pending(conn, deleted, key="manual:deleted")
        store.tombstone_definition(
            conn, deleted.id, deleted_at=iso_utc(NOW), updated_at=iso_utc(NOW)
        )
    runner = _Runner()
    executor = OccurrenceExecutor(account_dir, runner, clock=lambda: NOW)

    await executor.process_pending()
    await executor.wait_for_tasks()

    assert runner.calls == []
    failed_disabled = _load(account_dir, pending_disabled.id)
    failed_deleted = _load(account_dir, pending_deleted.id)
    assert failed_disabled.status == "failed"
    assert failed_disabled.started_at is None
    assert failed_disabled.report is not None
    assert failed_disabled.report["failure_reason"] == "task_disabled"
    assert failed_disabled.report["credits_consumed"] == 0
    assert failed_deleted.report is not None
    assert failed_deleted.report["failure_reason"] == "task_deleted"
    events = _audit(account_dir)
    assert [payload["status"] for _, payload in events] == ["failed", "failed"]


async def test_runner_exception_marks_execution_error(
    account_dir: Path, space_id: str
) -> None:
    with tx_db(account_dir / "platform.db") as conn:
        definition = _definition(conn, space_id)
        occurrence = _pending(conn, definition, key="scheduled:1:boom")
    runner = _Runner(error=RuntimeError("boom"))
    executor = OccurrenceExecutor(account_dir, runner, clock=lambda: NOW)

    await executor.process_pending()
    await executor.wait_for_tasks()

    stored = _load(account_dir, occurrence.id)
    assert stored.status == "failed"
    assert stored.report is not None
    assert stored.report["failure_reason"] == "execution_error"


async def test_cancel_marks_running_occurrence_interrupted(
    account_dir: Path, space_id: str
) -> None:
    with tx_db(account_dir / "platform.db") as conn:
        definition = _definition(conn, space_id)
        occurrence = _pending(conn, definition, key="scheduled:1:cancel")
    gate = asyncio.Event()
    runner = _Runner(gates=[gate])
    executor = OccurrenceExecutor(account_dir, runner, clock=lambda: NOW)

    await executor.process_pending()
    await _until(lambda: len(runner.entered) == 1)
    await executor.stop()

    stored = _load(account_dir, occurrence.id)
    assert stored.status == "failed"
    assert stored.report is not None
    assert stored.report["failure_reason"] == "interrupted"


async def test_merged_session_binding_updates_definition_and_occurrence(
    account_dir: Path, space_id: str
) -> None:
    with tx_db(account_dir / "platform.db") as conn:
        definition = _definition(conn, space_id, output_mode="merged")
        occurrence = _pending(conn, definition, key="scheduled:1:merged")
    runner = _Runner(bind_session="sess-merged")
    executor = OccurrenceExecutor(account_dir, runner, clock=lambda: NOW)

    await executor.process_pending()
    await executor.wait_for_tasks()

    assert _load(account_dir, occurrence.id).session_id == "sess-merged"
    with connect_db(account_dir / "platform.db") as conn:
        updated = store.load_definition(conn, definition.id)
    assert updated is not None
    assert updated.merged_session_id == "sess-merged"
