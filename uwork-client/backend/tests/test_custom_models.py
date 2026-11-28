"""自定义模型（BYOK）本地登记判据。"""

from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest

from uwork_kernel.db import init_databases


def test_init_databases_adds_custom_model_table_to_existing_db(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path / "data-root"))
    account_dir = tmp_path / "accounts" / "acct"
    account_dir.mkdir(parents=True)
    with sqlite3.connect(account_dir / "platform.db") as conn:
        conn.execute("CREATE TABLE business_space (id TEXT PRIMARY KEY, icon TEXT, color TEXT)")

    init_databases(account_dir)
    init_databases(account_dir)

    with sqlite3.connect(account_dir / "platform.db") as conn:
        columns = {row[1] for row in conn.execute("PRAGMA table_info(business_custom_model)")}
    assert {"id", "credential_id", "enabled", "base_url"} <= columns
    assert "api_key" not in columns
