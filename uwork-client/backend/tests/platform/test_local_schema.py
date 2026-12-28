"""本地双库初始化判据（软件设计 §2.6.2/§2.7.2）。"""

import sqlite3
from pathlib import Path

import pytest

from uwork_kernel.platform.db import init_databases

PLATFORM_TABLES = {
    "business_space",
    "business_space_folder",
    "business_space_session",
    "business_space_kb",
    "business_kb_doc_summary",
    "business_space_member",
    "business_capability_install",
    "business_capability_install_operation",
    "business_capability_state",
    "business_expert_install",
    "business_custom_model",
    "business_chat_dispatch",
    "business_pending_reply",
    "business_settle_outbox",
    "business_chat_attachment",
    "business_chat_attachment_ref",
    "business_attachment_grant",
    "business_session_branch",
    "business_branch_inherited_round",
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


def _columns(db: Path, table: str) -> set[str]:
    with sqlite3.connect(db) as conn:
        return {str(row[1]) for row in conn.execute(f"PRAGMA table_info({table})")}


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


def test_fresh_schema_is_only_source_and_has_no_migration_version(
    tmp_path: Path, data_root: Path
) -> None:
    """新库直接由 local_schema.sql 建成：当前列齐备、无 user_version 迁移轴。"""
    account_dir = tmp_path / "accounts" / "qz4m2xk7ab3c"
    init_databases(account_dir)
    platform = account_dir / "platform.db"

    assert "title_source" in _columns(platform, "business_space_session")
    pending = _columns(platform, "business_pending_reply")
    assert {
        "worked_ms", "segment_started_at", "monitor_json", "owner_pid", "owner_epoch",
    } <= pending
    attachment = _columns(platform, "business_chat_attachment")
    assert {"registration_origin", "entry_kind"} <= attachment
    dispatch = _columns(platform, "business_chat_dispatch")
    assert "reply_id" not in dispatch
    with sqlite3.connect(platform) as conn:
        ddl = conn.execute(
            "SELECT sql FROM sqlite_master WHERE name='business_chat_dispatch'"
        ).fetchone()[0]
        (version,) = conn.execute("PRAGMA user_version").fetchone()
    assert "'failed'" in ddl
    assert version == 0  # 不再以 user_version 承载迁移状态
