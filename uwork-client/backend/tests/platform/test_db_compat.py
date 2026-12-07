from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest

from uwork_kernel.platform import db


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


def test_fresh_database_passes_schema_check(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data_root = tmp_path / "data-root"
    monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
    account_dir = data_root / "accounts" / "account"

    db.init_databases(account_dir)

    db.assert_local_schema(account_dir)
