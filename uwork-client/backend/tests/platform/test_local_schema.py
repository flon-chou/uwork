"""本地双库初始化判据（软件设计 §2.6.2/§2.7.2）。"""

import sqlite3
from pathlib import Path

import pytest

from uwork_kernel.platform.db import ensure_chat_schema, init_databases

PLATFORM_TABLES = {
    "business_space",
    "business_space_folder",
    "business_space_session",
    "business_space_member",
    "business_capability_install",
    "business_capability_install_operation",
    "business_expert_install",
    "business_custom_model",
    "business_chat_dispatch",
    "business_pending_reply",
    "business_settle_outbox",
    "business_chat_attachment",
    "business_chat_attachment_ref",
    "business_attachment_grant",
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


def test_chat_schema_migrates_legacy_pending_without_dual_read(tmp_path: Path) -> None:
    db = tmp_path / "platform.db"
    with sqlite3.connect(db) as conn:
        conn.executescript(
            "CREATE TABLE business_pending_reply ("
            "reply_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, space_id TEXT,"
            "started_at TEXT NOT NULL, committed_at TEXT, status TEXT NOT NULL,"
            "billed_msg_ids TEXT NOT NULL DEFAULT '[]');"
            "INSERT INTO business_pending_reply VALUES "
            "('r-pending','s-1',NULL,'2026-11-01T00:00:00Z',NULL,'pending','[]');"
            "INSERT INTO business_pending_reply VALUES "
            "('r-interrupted','s-2',NULL,'2026-11-01T00:00:00Z',"
            "'2026-11-01T01:00:00Z','interrupted','[]');"
        )

    ensure_chat_schema(db)

    with sqlite3.connect(db) as conn:
        columns = {row[1] for row in conn.execute("PRAGMA table_info(business_pending_reply)")}
        rows = conn.execute(
            "SELECT reply_id, run_state, batch_state, admission_status, billable,"
            " close_finished_reason, stop_reason, terminal_at, local_version"
            " FROM business_pending_reply ORDER BY reply_id",
        ).fetchall()

    assert "status" not in columns
    assert "billed_msg_ids" not in columns
    assert rows == [
        ("r-interrupted", "terminal", "unknown", "accepted", 1,
         "interrupted", None, "2026-11-01T01:00:00Z", 1),
        ("r-pending", "running", "unknown", "accepted", 1,
         None, None, None, 1),
    ]


def test_chat_schema_migrates_legacy_committed_to_completed(tmp_path: Path) -> None:
    """旧 committed 行映射 terminal＋completed，committed_at 迁入 terminal_at。"""
    db = tmp_path / "platform.db"
    with sqlite3.connect(db) as conn:
        conn.executescript(
            "CREATE TABLE business_pending_reply ("
            "reply_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, space_id TEXT,"
            "started_at TEXT NOT NULL, committed_at TEXT, status TEXT NOT NULL,"
            "billed_msg_ids TEXT NOT NULL DEFAULT '[]');"
            "INSERT INTO business_pending_reply VALUES"
            " ('r-committed','s-3',NULL,'2026-11-01T00:00:00Z',"
            "  '2026-11-01T02:00:00Z','committed','[]');"
        )

    ensure_chat_schema(db)

    with sqlite3.connect(db) as conn:
        row = conn.execute(
            "SELECT run_state, batch_state, admission_status, billable,"
            " close_finished_reason, stop_reason, terminal_at, local_version"
            " FROM business_pending_reply WHERE reply_id='r-committed'",
        ).fetchone()

    assert row == (
        "terminal", "unknown", "accepted", 1,
        "completed", None, "2026-11-01T02:00:00Z", 1,
    )


def test_chat_schema_migrates_space_tombstones_to_archived(tmp_path: Path) -> None:
    """旧空间墓碑一次性迁归档并清空软删列，不留隐形生命周期（§8.15）。"""
    db = tmp_path / "platform.db"
    with sqlite3.connect(db) as conn:
        conn.executescript(
            "CREATE TABLE business_space ("
            "id TEXT PRIMARY KEY, owner_type TEXT NOT NULL, owner_id TEXT NOT NULL,"
            "name TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL,"
            "deleted_at TEXT, purge_after TEXT,"
            "created_at TEXT NOT NULL, updated_at TEXT NOT NULL);"
            "INSERT INTO business_space (id, owner_type, owner_id, name, kind, status,"
            " created_at, updated_at, deleted_at, purge_after)"
            " VALUES ('sp-tomb', 'account', 'acc-1', '旧空间', 'normal', 'active',"
            " '2026-10-01T00:00:00+00:00', '2026-10-01T00:00:00+00:00',"
            " '2026-10-02T00:00:00+00:00', '2026-11-01T00:00:00+00:00');"
            "INSERT INTO business_space (id, owner_type, owner_id, name, kind, status,"
            " created_at, updated_at, deleted_at, purge_after)"
            " VALUES ('sp-live', 'account', 'acc-1', '活空间', 'normal', 'active',"
            " '2026-10-01T00:00:00+00:00', '2026-10-01T00:00:00+00:00', NULL, NULL);"
        )

    ensure_chat_schema(db)

    with sqlite3.connect(db) as conn:
        rows = conn.execute(
            "SELECT id, status, deleted_at, purge_after FROM business_space ORDER BY id",
        ).fetchall()
        version = conn.execute("PRAGMA user_version").fetchone()[0]

    assert rows == [
        ("sp-live", "active", None, None),
        ("sp-tomb", "archived", None, None),
    ]
    # v2 计时两列＋v3 监控/资源三列＋v4 附件去询问态＋v5 轮次归属两列同链落定
    assert version == 5


def test_chat_schema_renames_tombstone_colliding_with_new_same_name_space(
    tmp_path: Path,
) -> None:
    """软删 A 后新建同名 B：迁移不得因 uq_space_name 撞名回滚；A 确定性改名，B 不受影响。"""
    db = tmp_path / "platform.db"
    with sqlite3.connect(db) as conn:
        conn.executescript(
            "CREATE TABLE business_space ("
            "id TEXT PRIMARY KEY, owner_type TEXT NOT NULL, owner_id TEXT NOT NULL,"
            "name TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL,"
            "deleted_at TEXT, purge_after TEXT,"
            "created_at TEXT NOT NULL, updated_at TEXT NOT NULL);"
            "CREATE UNIQUE INDEX uq_space_name"
            " ON business_space (owner_type, owner_id, name) WHERE deleted_at IS NULL;"
            "INSERT INTO business_space VALUES"
            " ('sp-a','account','acc-1','政务文档','normal','active',"
            "  '2026-10-02T00:00:00+00:00','2026-11-01T00:00:00+00:00','t','t');"
            "INSERT INTO business_space VALUES"
            " ('sp-b','account','acc-1','政务文档','normal','active',"
            "  NULL,NULL,'t','t');"
            "INSERT INTO business_space VALUES"
            " ('sp-c','account','acc-1','政务文档（已归档）','normal','active',"
            "  NULL,NULL,'t','t');"
        )

    ensure_chat_schema(db)

    with sqlite3.connect(db) as conn:
        rows = conn.execute(
            "SELECT id, name, status, deleted_at, purge_after"
            " FROM business_space ORDER BY id",
        ).fetchall()

    # A 依序让位：政务文档 → （已归档）已被 sp-c 占用 → （已归档）2。
    assert rows == [
        ("sp-a", "政务文档（已归档）2", "archived", None, None),
        ("sp-b", "政务文档", "active", None, None),
        ("sp-c", "政务文档（已归档）", "active", None, None),
    ]


def test_chat_schema_skips_replay_after_migration(tmp_path: Path) -> None:
    """user_version>=1 直接返回：既有账号库不重放整段 schema。"""
    db = tmp_path / "platform.db"
    ensure_chat_schema(db)
    with sqlite3.connect(db) as conn:
        conn.execute(
            "INSERT INTO business_pending_reply (reply_id, session_id, billable,"
            " batch_state, admission_status, run_state, started_at)"
            " VALUES ('r-live', 's-9', 1, 'unknown', 'accepted', 'running',"
            " '2026-11-29T00:00:00+00:00')"
        )
        conn.commit()
        conn.execute("DROP TABLE business_chat_dispatch")
        conn.commit()

    ensure_chat_schema(db)

    with sqlite3.connect(db) as conn:
        # user_version 已是 1：直接返回，不重放建表、不触碰既有数据。
        tables = {
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table'"
            )
        }
        pending = conn.execute(
            "SELECT reply_id, run_state, local_version FROM business_pending_reply"
        ).fetchall()
    assert "business_chat_dispatch" not in tables
    assert pending == [("r-live", "running", 1)]


# ---------------------------------------------------------------------------
# 五轮反馈：user_version=2 增量迁移（worked_ms/segment_started_at 两列）
# ---------------------------------------------------------------------------


def _pending_reply_v1_shape(db: Path) -> None:
    """构造 user_version=1 的库（v1 形状 business_pending_reply，无计时两列）。"""
    with sqlite3.connect(db) as conn:
        conn.execute("PRAGMA user_version=0")
        conn.executescript(
            "DROP TABLE IF EXISTS business_pending_reply;"
            "CREATE TABLE business_pending_reply ("
            "reply_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, space_id TEXT,"
            " model_id TEXT, billable INTEGER NOT NULL CHECK (billable IN (0,1)),"
            " batch_state TEXT NOT NULL CHECK (batch_state IN ('yes','no','unknown')),"
            " admission_status TEXT NOT NULL CHECK (admission_status IN ("
            "'in_progress','accepted','rejected','unknown')),"
            " rejection_code TEXT,"
            " run_state TEXT NOT NULL CHECK (run_state IN ("
            "'running','awaiting_permission','resumed','waiting_admission',"
            "'admission_rejected','terminal')),"
            " stop_reason TEXT, expires_at TEXT,"
            " local_version INTEGER NOT NULL DEFAULT 1,"
            " close_intent TEXT, close_finished_reason TEXT,"
            " started_at TEXT NOT NULL, committed_at TEXT, terminal_at TEXT);"
            "INSERT INTO business_pending_reply (reply_id, session_id, billable,"
            " batch_state, admission_status, run_state, started_at)"
            " VALUES ('r-v1', 's-1', 1, 'yes', 'accepted', 'running',"
            " '2026-12-01T00:00:00+00:00');"
        )
        conn.execute("PRAGMA user_version=1")


def test_chat_schema_v2_adds_timing_columns_in_single_transaction(tmp_path: Path) -> None:
    """旧库（user_version=1）升级到 v5 后两列在、默认值正确、既有行保留。"""
    db = tmp_path / "platform.db"
    _pending_reply_v1_shape(db)

    ensure_chat_schema(db)

    with sqlite3.connect(db) as conn:
        (version,) = conn.execute("PRAGMA user_version").fetchone()
        columns = {
            row[1]: {"type": row[2], "dflt": row[4]}
            for row in conn.execute("PRAGMA table_info(business_pending_reply)")
        }
        row = conn.execute(
            "SELECT worked_ms, segment_started_at FROM business_pending_reply"
            " WHERE reply_id='r-v1'"
        ).fetchone()

    assert version == 5
    assert columns["monitor_json"]["type"].upper() == "TEXT"
    assert columns["worked_ms"]["type"].upper() == "INTEGER"
    assert columns["worked_ms"]["dflt"] == "0"
    assert columns["segment_started_at"]["type"].upper() == "TEXT"
    assert row == (0, None)


def test_chat_schema_v2_is_idempotent_on_fresh_and_migrated(tmp_path: Path) -> None:
    """新库直建含计时两列、监控列与附件态；user_version>=5 直接返回不重放。"""
    db = tmp_path / "platform.db"
    ensure_chat_schema(db)
    with sqlite3.connect(db) as conn:
        conn.execute(
            "INSERT INTO business_pending_reply (reply_id, session_id, billable,"
            " batch_state, admission_status, run_state, started_at)"
            " VALUES ('r-fresh', 's-1', 1, 'no', 'accepted', 'running',"
            " '2026-12-01T00:00:00+00:00')"
        )
        conn.commit()
    ensure_chat_schema(db)  # 幂等：再次调用零改动

    with sqlite3.connect(db) as conn:
        (version,) = conn.execute("PRAGMA user_version").fetchone()
        row = conn.execute(
            "SELECT worked_ms, segment_started_at FROM business_pending_reply"
            " WHERE reply_id='r-fresh'"
        ).fetchone()

    assert version == 5
    assert row == (0, None)
