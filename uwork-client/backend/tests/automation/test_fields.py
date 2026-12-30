"""定义域 2026-12-30 扩展字段（§10.2）：模型、到期、输出方式与执行授权。"""

from __future__ import annotations

import sqlite3
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from uwork_kernel.automation import records, store, validation
from uwork_kernel.automation.errors import (
    AUTOMATION_MODEL_INVALID,
    AUTOMATION_TASK_INVALID,
    AutomationError,
)
from uwork_kernel.automation.schedule import iso_utc
from uwork_kernel.automation.service import AutomationService
from uwork_kernel.platform.db import tx_db

PROMPT = "每天把下载文件夹里超过 30 天的文件列出来"
CALENDAR = {"type": "calendar", "cron": "0 9 * * *", "timezone": "Asia/Shanghai"}


def _create(service: AutomationService, space: str, **overrides: object) -> store.DefinitionRow:
    payload: dict[str, object] = {
        "name": "整理下载文件夹",
        "prompt": PROMPT,
        "schedule": CALENDAR,
        "space_id": space,
    }
    payload.update(overrides)
    return service.create_task(**payload)  # type: ignore[arg-type]


def test_field_validators_cover_output_modes() -> None:
    assert validation.OUTPUT_MODES == ("new_session", "merged")
    assert validation.clean_output_mode("merged") == "merged"


def test_create_stores_new_fields_with_defaults(
    service: AutomationService, space_id: str
) -> None:
    row = _create(service, space_id)
    assert row.model_id is None
    assert row.expires_at is None
    assert row.output_mode == "new_session"
    assert row.merged_session_id is None
    assert row.unattended is True

    expires = datetime.now(UTC) + timedelta(days=30)
    full = _create(
        service,
        space_id,
        model_id="minimax/MiniMax-M4",
        expires_at=expires.isoformat(),
        output_mode="merged",
        unattended=False,
    )
    assert full.model_id == "minimax/MiniMax-M4"
    assert full.expires_at == iso_utc(expires)
    assert full.output_mode == "merged"
    assert full.unattended is False


def test_name_and_prompt_limits(service: AutomationService, space_id: str) -> None:
    with pytest.raises(AutomationError) as excinfo:
        _create(service, space_id, name="x" * 81)
    assert excinfo.value.code == AUTOMATION_TASK_INVALID
    with pytest.raises(AutomationError) as excinfo:
        _create(service, space_id, prompt="x" * 8001)
    assert excinfo.value.code == AUTOMATION_TASK_INVALID
    assert _create(service, space_id, name="x" * 80).name == "x" * 80


def test_expires_must_be_future_and_valid(
    service: AutomationService, space_id: str
) -> None:
    past = (datetime.now(UTC) - timedelta(hours=1)).isoformat()
    with pytest.raises(AutomationError) as excinfo:
        _create(service, space_id, expires_at=past)
    assert excinfo.value.code == AUTOMATION_TASK_INVALID
    with pytest.raises(AutomationError) as excinfo:
        _create(service, space_id, expires_at="not-a-time")
    assert excinfo.value.code == AUTOMATION_TASK_INVALID


def test_next_due_is_none_when_beyond_expires(
    service: AutomationService, space_id: str
) -> None:
    expires = datetime.now(UTC) + timedelta(minutes=10)
    row = _create(
        service,
        space_id,
        schedule={"type": "interval", "every_seconds": 3600},
        expires_at=expires.isoformat(),
    )
    assert row.next_due_at is None


def test_expired_task_shows_no_next_due(
    service: AutomationService, space_id: str, account_dir: Path
) -> None:
    row = _create(service, space_id)
    assert row.next_due_at is not None
    past = (datetime.now(UTC) - timedelta(minutes=1)).isoformat()
    with sqlite3.connect(account_dir / "platform.db") as conn:
        conn.execute(
            "UPDATE business_automation_task_definition SET expires_at=? WHERE id=?",
            (past, row.id),
        )
        conn.commit()
    updated = service.update_task(row.id, name="改名称")
    assert updated.next_due_at is None


def test_reconcile_window_is_truncated_at_expires(
    service: AutomationService, space_id: str, account_dir: Path
) -> None:
    row = _create(service, space_id)
    now = datetime.now(UTC)
    expires = now - timedelta(days=5)
    watermark = now - timedelta(days=10)
    with tx_db(account_dir / "platform.db") as conn:
        conn.execute(
            "UPDATE business_automation_task_definition"
            " SET schedule_effective_at=?, reconciled_through_at=?, expires_at=?"
            " WHERE id=?",
            (iso_utc(watermark), iso_utc(watermark), iso_utc(expires), row.id),
        )
    service.update_task(row.id, name="触发对账")
    with tx_db(account_dir / "platform.db") as conn:
        rows, _, _ = records.list_occurrences(
            conn, task_id=row.id, status=None, limit=50, before=None
        )
    assert len(rows) == 1
    assert rows[0].status == "missed"
    assert rows[0].missed_count == 5
    assert rows[0].covered_through <= iso_utc(expires)
    assert rows[0].definition_snapshot["expires_at"] == iso_utc(expires)
    assert rows[0].definition_snapshot["output_mode"] == "new_session"
    assert rows[0].definition_snapshot["unattended"] is True


def test_patch_clears_nullable_fields_and_keeps_omitted(
    service: AutomationService, space_id: str
) -> None:
    expires = (datetime.now(UTC) + timedelta(days=30)).isoformat()
    row = _create(
        service, space_id, model_id="m-1", expires_at=expires, output_mode="merged"
    )
    unchanged = service.update_task(row.id, name="只改名")
    assert unchanged.model_id == "m-1"
    assert unchanged.expires_at == iso_utc(datetime.fromisoformat(expires))
    assert unchanged.output_mode == "merged"

    cleared = service.update_task(row.id, model_id=None, expires_at=None)
    assert cleared.model_id is None
    assert cleared.expires_at is None


def test_switch_back_to_new_session_or_space_clears_merged_session(
    service: AutomationService, space_id: str, account_dir: Path
) -> None:
    row = _create(service, space_id, output_mode="merged")
    with tx_db(account_dir / "platform.db") as conn:
        conn.execute(
            "UPDATE business_automation_task_definition SET merged_session_id=?"
            " WHERE id=?",
            ("sess-1", row.id),
        )
    kept = service.update_task(row.id, name="改名不换模式")
    assert kept.merged_session_id == "sess-1"
    cleared = service.update_task(row.id, output_mode="new_session")
    assert cleared.merged_session_id is None


def test_model_checker_rejects_unknown_and_skips_when_cold(
    space_id: str, account_dir: Path
) -> None:
    def checker(model_id: str) -> bool | None:
        if model_id == "known":
            return True
        return False

    strict = AutomationService(account_dir, lambda s: ("account", "x"), model_checker=checker)
    with pytest.raises(AutomationError) as excinfo:
        _create(strict, space_id, model_id="unknown")
    assert excinfo.value.code == AUTOMATION_MODEL_INVALID
    assert _create(strict, space_id, model_id="known").model_id == "known"

    cold = AutomationService(
        account_dir, lambda s: ("account", "x"), model_checker=lambda _: None
    )
    assert _create(cold, space_id, model_id="anything").model_id == "anything"


def test_invalid_output_mode_and_unattended_rejected(
    service: AutomationService, space_id: str
) -> None:
    with pytest.raises(AutomationError) as excinfo:
        _create(service, space_id, output_mode="other")
    assert excinfo.value.code == AUTOMATION_TASK_INVALID
    with pytest.raises(AutomationError) as excinfo:
        _create(service, space_id, unattended="yes")
    assert excinfo.value.code == AUTOMATION_TASK_INVALID


def test_occurrence_list_marks_tombstoned_tasks(
    service: AutomationService,
    space_id: str,
    account_dir: Path,
) -> None:
    row = _create(service, space_id)
    with tx_db(account_dir / "platform.db") as conn:
        store.insert_occurrence(
            conn,
            task_id=row.id,
            definition_revision=1,
            trigger_key="scheduled:1:0",
            trigger_type="scheduled",
            planned_at="2026-12-01T01:00:00+00:00",
            status="pending",
            snapshot={"prompt": PROMPT},
            created_at="2026-12-01T01:00:00+00:00",
        )
    service.delete_task(row.id, confirm=True)
    rows, total, _ = service.list_occurrences(task_id=row.id)
    assert total == 1
    assert rows[0].task_deleted is True
    assert rows[0].task_name == row.name
