from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest

from uwork_kernel.platform import db
from uwork_kernel.session.title import SessionTitleStore


def test_legacy_migration_surface_is_removed() -> None:
    for name in (
        "ensure_chat_schema",
        "ensure_custom_model_table",
        "_upgrade_pending_reply_v2",
        "_upgrade_monitor_v3",
        "_upgrade_attachment_v4",
        "_upgrade_owner_v5",
        "_migrate_space_tombstones",
        "_copy_legacy_pending_reply",
    ):
        assert not hasattr(db, name), f"历史迁移面仍存在：{name}"


def test_title_store_does_not_soft_read_missing_title_source(tmp_path: Path) -> None:
    account_dir = tmp_path / "account"
    account_dir.mkdir()
    with sqlite3.connect(account_dir / "platform.db") as conn:
        conn.execute(
            "CREATE TABLE business_space_session (session_id TEXT PRIMARY KEY)"
        )

    with pytest.raises(sqlite3.OperationalError):
        SessionTitleStore(account_dir / "platform.db").source_of("session-a")


def test_existing_space_table_without_metadata_is_rejected(tmp_path: Path) -> None:
    account_dir = tmp_path / "account"
    account_dir.mkdir()
    with sqlite3.connect(account_dir / "platform.db") as conn:
        conn.execute("CREATE TABLE business_space (id TEXT PRIMARY KEY)")

    with pytest.raises(db.LocalSchemaError, match="LOCAL_SCHEMA_INCOMPATIBLE") as exc:
        db.assert_local_schema(account_dir)

    assert exc.value.code == "LOCAL_SCHEMA_INCOMPATIBLE"


def test_existing_session_table_without_title_source_is_rejected(tmp_path: Path) -> None:
    account_dir = tmp_path / "account"
    account_dir.mkdir()
    with sqlite3.connect(account_dir / "platform.db") as conn:
        conn.execute(
            "CREATE TABLE business_space (id TEXT PRIMARY KEY, icon TEXT, color TEXT)"
        )
        conn.execute(
            "CREATE TABLE business_space_session (session_id TEXT PRIMARY KEY)"
        )

    with pytest.raises(db.LocalSchemaError, match="title_source") as exc:
        db.assert_local_schema(account_dir)

    assert exc.value.code == "LOCAL_SCHEMA_INCOMPATIBLE"


@pytest.mark.parametrize(
    ("table", "column"),
    [
        ("business_pending_reply", "round_kind"),
        ("business_settle_outbox", "round_kind"),
        ("business_custom_model", "purpose"),
        ("business_custom_model", "dimensions"),
    ],
)
def test_existing_tables_without_new_columns_are_rejected(
    tmp_path: Path, table: str, column: str
) -> None:
    columns: dict[str, set[str]] = {
        "business_space": {"id", "icon", "color"},
        "business_space_session": {"session_id", "title_source", "workspace_id"},
        "business_capability_state": {"capability_id"},
        "business_pending_reply": {"reply_id", "round_kind"},
        "business_settle_outbox": {"reply_id", "round_kind"},
        "business_custom_model": {"id", "purpose", "dimensions"},
    }
    columns[table].discard(column)
    account_dir = tmp_path / "account"
    account_dir.mkdir()
    with sqlite3.connect(account_dir / "platform.db") as conn:
        for name, names in columns.items():
            definition = ", ".join(f"{item} TEXT" for item in sorted(names))
            conn.execute(f"CREATE TABLE {name} ({definition})")

    with pytest.raises(db.LocalSchemaError, match=column) as exc:
        db.assert_local_schema(account_dir)

    assert exc.value.code == "LOCAL_SCHEMA_INCOMPATIBLE"


def test_fresh_database_passes_schema_check(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data_root = tmp_path / "data-root"
    monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
    account_dir = data_root / "accounts" / "account"

    db.init_databases(account_dir)

    db.assert_local_schema(account_dir)
