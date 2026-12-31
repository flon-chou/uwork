"""调度循环 + 执行器端到端：到点登记 pending、消费并落终态（§10.4／§10.6）。"""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from uwork_kernel.automation import records, store
from uwork_kernel.automation.executor import OccurrenceExecutor
from uwork_kernel.automation.runner import RunOutcome
from uwork_kernel.automation.schedule import iso_utc
from uwork_kernel.automation.scheduler import AutomationScheduler
from uwork_kernel.platform.db import connect_db, tx_db

DUE = datetime(2026, 12, 31, 23, 30, tzinfo=UTC)
CALENDAR = {"type": "calendar", "cron": "30 7 * * *", "timezone": "Asia/Shanghai"}


class _Runner:
    def __init__(self) -> None:
        self.calls: list[str] = []

    async def run(
        self, occurrence: store.OccurrenceRow, definition: store.DefinitionRow,
        *, started_at: str, on_session: Any = None,
    ) -> RunOutcome:
        self.calls.append(occurrence.id)
        if on_session is not None:
            on_session(occurrence, "sess-e2e", True)
        return RunOutcome(status="done", summary="端到端完成", credits_consumed=0)


async def test_scheduler_executor_loop_runs_due_occurrence(
    account_dir: Path, space_id: str
) -> None:
    with tx_db(account_dir / "platform.db") as conn:
        definition = store.insert_definition(
            conn,
            space_id=space_id,
            name="每日天气与出行提醒",
            schedule=CALENDAR,
            prompt="查天气",
            enabled=True,
            schedule_effective_at=iso_utc(DUE - timedelta(days=1)),
            reconciled_through_at=iso_utc(DUE - timedelta(days=1)),
            next_due_at=iso_utc(DUE),
            created_at=iso_utc(DUE - timedelta(days=1)),
        )
    now = [DUE - timedelta(seconds=5)]
    runner = _Runner()
    executor = OccurrenceExecutor(account_dir, runner, clock=lambda: now[0])
    scheduler = AutomationScheduler(
        account_dir, executor, clock=lambda: now[0], max_sleep=0.01
    )
    await scheduler.start()
    try:
        now[0] = DUE + timedelta(seconds=1)
        scheduler.kick()
        rows: list[store.OccurrenceRow] = []
        for _ in range(200):
            with connect_db(account_dir / "platform.db") as conn:
                rows, _, _ = records.list_occurrences(
                    conn, task_id=definition.id, status=None, limit=20, before=None
                )
            if rows and rows[0].status == "done":
                break
            await asyncio.sleep(0.01)
    finally:
        await scheduler.stop()

    assert len(rows) == 1
    assert rows[0].status == "done"
    assert rows[0].session_id == "sess-e2e"
    assert rows[0].report is not None
    assert rows[0].report["summary"] == "端到端完成"
    assert runner.calls == [rows[0].id]
