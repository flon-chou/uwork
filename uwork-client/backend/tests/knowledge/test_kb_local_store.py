"""知识库本地表存取判据（data-model §2.7.2；§8.19.2 保留件 7/8）。

- 文档摘要按 (kb_id, doc_id) 幂等写；删除文档摘要与删库级联；
- 空间绑定多对多、重复绑定幂等；空间物理删除外键级联清理绑定；
- 缺表账号库启动期显式 LOCAL_SCHEMA_INCOMPATIBLE（不自动补表）。
"""

from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest

from uwork_kernel.knowledge.store import KbLocalStore
from uwork_kernel.platform.db import (
    LocalSchemaError,
    assert_local_schema,
    init_databases,
    tx_db,
)

ACCOUNT = "qz4m2xk7ab3c"


@pytest.fixture()
def store(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> KbLocalStore:
    root = tmp_path / "data-root"
    monkeypatch.setenv("UWORK_DATA_ROOT", str(root))
    account_dir = tmp_path / "accounts" / ACCOUNT
    init_databases(account_dir)
    return KbLocalStore(account_dir / "platform.db")


def test_doc_summary_upsert_and_delete(store: KbLocalStore) -> None:
    store.put_summary("kb-1", "doc-1", "第一句摘要")
    store.put_summary("kb-1", "doc-2", "第二句摘要")
    store.put_summary("kb-1", "doc-1", "改写后的摘要")
    assert store.get_summary("kb-1", "doc-1") == "改写后的摘要"
    assert store.list_summaries("kb-1") == {
        "doc-1": "改写后的摘要",
        "doc-2": "第二句摘要",
    }
    store.delete_summary("kb-1", "doc-1")
    assert store.get_summary("kb-1", "doc-1") is None
    with sqlite3.connect(store._db_path) as conn:  # noqa: SLF001
        created, updated = conn.execute(
            "SELECT created_at, updated_at FROM business_kb_doc_summary"
            " WHERE kb_id='kb-1' AND doc_id='doc-2'"
        ).fetchone()
    assert created == updated

    store.delete_kb_summaries("kb-1")
    assert store.list_summaries("kb-1") == {}


def test_space_binding_many_to_many_idempotent_and_cascade(
    store: KbLocalStore,
) -> None:
    with tx_db(store._db_path) as conn:  # noqa: SLF001
        for space_id, kind in (("space-a", "normal"), ("space-b", "normal")):
            conn.execute(
                "INSERT INTO business_space (id, owner_type, owner_id, name, kind,"
                " status, folder_limit, created_at, updated_at)"
                " VALUES (?, 'account', ?, ?, ?, 'active', 16, 't', 't')",
                (space_id, ACCOUNT, space_id, kind),
            )
    store.bind_space_kb("space-a", "kb-1")
    store.bind_space_kb("space-a", "kb-2")
    store.bind_space_kb("space-b", "kb-1")
    store.bind_space_kb("space-a", "kb-1")  # 重复绑定幂等
    assert store.list_space_kb_ids("space-a") == ["kb-1", "kb-2"]
    assert store.list_kb_space_ids("kb-1") == ["space-a", "space-b"]

    store.unbind_space_kb("space-a", "kb-2")
    assert store.list_space_kb_ids("space-a") == ["kb-1"]

    store.delete_kb_bindings("kb-1")
    assert store.list_kb_space_ids("kb-1") == []
    assert store.list_space_kb_ids("space-b") == []

    store.bind_space_kb("space-b", "kb-3")
    with tx_db(store._db_path) as conn:  # noqa: SLF001
        conn.execute("DELETE FROM business_space WHERE id='space-b'")
    assert store.list_space_kb_ids("space-b") == []
    assert store.list_kb_space_ids("kb-3") == []


def test_missing_new_tables_rejects_account_db(tmp_path: Path) -> None:
    account_dir = tmp_path / "account"
    account_dir.mkdir(parents=True)
    db_path = account_dir / "platform.db"
    with sqlite3.connect(db_path) as conn:
        conn.executescript(
            """
            CREATE TABLE business_space (id TEXT, icon TEXT, color TEXT);
            CREATE TABLE business_space_session (
              session_id TEXT, title_source TEXT, workspace_id TEXT);
            CREATE TABLE business_pending_reply (reply_id TEXT, round_kind TEXT);
            CREATE TABLE business_settle_outbox (id TEXT, round_kind TEXT);
            CREATE TABLE business_custom_model (
              id TEXT, purpose TEXT, dimensions INTEGER);
            CREATE TABLE business_capability_state (id TEXT);
            """
        )
    with pytest.raises(LocalSchemaError) as exc:
        assert_local_schema(account_dir)
    message = str(exc.value)
    assert "LOCAL_SCHEMA_INCOMPATIBLE" in message
    assert "business_space_kb" in message
    assert "business_kb_doc_summary" in message
