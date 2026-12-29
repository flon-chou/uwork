"""自动任务域测试夹具：临时账号库＋可用空间＋定义域服务。"""

from __future__ import annotations

import sqlite3
from collections.abc import Callable
from datetime import datetime
from pathlib import Path

import pytest

from uwork_kernel.automation import store
from uwork_kernel.automation.schedule import iso_utc
from uwork_kernel.automation.service import AutomationService
from uwork_kernel.platform.db import init_databases, tx_db

ACCOUNT = "qz4m2xk7ab3c"
SPACE_ID = "sp-automation"
FOREIGN_SPACE_ID = "sp-foreign"

SpaceOwner = Callable[[str], tuple[str, str] | None]


@pytest.fixture
def account_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path / "data-root"))
    account_dir = tmp_path / "accounts" / ACCOUNT
    account_dir.mkdir(parents=True, exist_ok=True)
    init_databases(account_dir)
    with sqlite3.connect(account_dir / "platform.db") as conn:
        for space_id, name in (
            (SPACE_ID, "自动化测试空间"),
            (FOREIGN_SPACE_ID, "非本账号空间"),
        ):
            conn.execute(
                "INSERT INTO business_space (id, owner_type, owner_id, name, kind,"
                " status, created_at, updated_at)"
                " VALUES (?, 'account', ?, ?, 'normal', 'active',"
                " '2026-12-01T00:00:00', '2026-12-01T00:00:00')",
                (space_id, ACCOUNT, name),
            )
        conn.commit()
    return account_dir


@pytest.fixture
def space_id() -> str:
    return SPACE_ID


@pytest.fixture
def space_owner() -> SpaceOwner:
    def owner(candidate: str) -> tuple[str, str] | None:
        return ("account", ACCOUNT) if candidate == SPACE_ID else None

    return owner


@pytest.fixture
def service(account_dir: Path, space_owner: SpaceOwner) -> AutomationService:
    return AutomationService(account_dir, space_owner)


@pytest.fixture
def set_watermark(account_dir: Path) -> Callable[[str, datetime], None]:
    """把水位拨到指定时刻（模拟离线/休眠后重新对账）。"""

    def apply(task_id: str, moment: datetime) -> None:
        with tx_db(account_dir / "platform.db") as conn:
            store.advance_watermark(
                conn,
                task_id,
                reconciled_through_at=iso_utc(moment),
                next_due_at=None,
                once_consumed_at=None,
            )

    return apply
