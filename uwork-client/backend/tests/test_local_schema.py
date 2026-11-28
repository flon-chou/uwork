"""本地双库初始化判据（软件设计 §2.6.2/§2.7.2）。"""

import sqlite3
from pathlib import Path

import pytest

from uwork_kernel.db import init_databases

PLATFORM_TABLES = {
    "business_space",
    "business_space_folder",
    "business_space_session",
    "business_space_member",
    "business_capability_install",
    "business_capability_install_operation",
    "business_expert_install",
    "business_custom_model",
    "business_pending_reply",
    "business_settle_outbox",
    "business_audit_outbox",
    "system_preference_cache",
    "business_automation_task_definition",
    "business_automation_task_occurrence",
}

INSTALL_TABLES = {
    "business_capability_install",
    "business_capability_install_operation",
}


@pytest.fixture(autouse=True)
def data_root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    root = tmp_path / "data-root"
    monkeypatch.setenv("UWORK_DATA_ROOT", str(root))
    return root


def _tables(db: Path) -> set[str]:
    with sqlite3.connect(db) as conn:
        return {
            row[0]
            for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")
        }


def test_init_creates_platform_and_install_databases(
    tmp_path: Path, data_root: Path
) -> None:
    account_dir = tmp_path / "accounts" / "qz4m2xk7ab3c"
    init_databases(account_dir)
    platform = _tables(account_dir / "platform.db")
    install = _tables(data_root / "install.db")
    assert platform == PLATFORM_TABLES
    assert install == INSTALL_TABLES
    assert all(t.startswith(("business_", "system_")) for t in platform | install)
    assert "business_audit_outbox" in platform


def test_init_is_idempotent(tmp_path: Path, data_root: Path) -> None:
    account_dir = tmp_path / "accounts" / "qz4m2xk7ab3c"
    init_databases(account_dir)
    first = _tables(account_dir / "platform.db")
    init_databases(account_dir)
    assert _tables(account_dir / "platform.db") == first
    assert _tables(data_root / "install.db") == INSTALL_TABLES
