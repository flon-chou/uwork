"""定义域写操作后的调度器唤醒回调（§10.6／§10.10）。"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from uwork_kernel.automation import records
from uwork_kernel.automation.service import AutomationService
from uwork_kernel.platform.db import connect_db

CALENDAR = {"type": "calendar", "cron": "30 7 * * *", "timezone": "Asia/Shanghai"}


def test_service_notifies_scheduler_after_mutations(
    account_dir: Path, space_id: str, space_owner: Any, set_watermark: Any
) -> None:
    calls: list[str] = []
    service = AutomationService(
        account_dir, space_owner, on_changed=lambda: calls.append("changed")
    )
    row = service.create_task(
        name="每日天气", prompt="查天气", schedule=CALENDAR, space_id=space_id
    )
    assert len(calls) == 1
    service.update_task(row.id, name="改名")
    assert len(calls) == 2

    set_watermark(row.id, datetime.now(UTC) - timedelta(days=2))
    service.update_task(row.id, name="对账")
    assert len(calls) == 3
    with connect_db(account_dir / "platform.db") as conn:
        missed, _, _ = records.list_occurrences(
            conn, task_id=row.id, status="missed", limit=50, before=None
        )
    service.rerun(row.id, occurrence_id=missed[0].id, idempotency_id="intent-1")
    assert len(calls) == 4

    service.delete_task(row.id, confirm=True)
    assert len(calls) == 5


def test_service_swallows_notify_failure(
    account_dir: Path, space_id: str, space_owner: Any
) -> None:
    def broken() -> None:
        raise RuntimeError("sed wake failed")

    service = AutomationService(account_dir, space_owner, on_changed=broken)
    row = service.create_task(
        name="每日天气", prompt="查天气", schedule=CALENDAR, space_id=space_id
    )
    assert row.id
    assert row.next_due_at is not None
