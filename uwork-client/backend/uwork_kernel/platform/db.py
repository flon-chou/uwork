"""本地双库初始化与结构拒绝门（软件设计 §2.6.2/§2.7.2）。

schema 唯一真源＝``schema/local_schema.sql``；不保留 SQLite 增量版本段、
历史升级函数或旧字段兼容读取。既有账号库缺列/缺表只经 ``assert_local_schema``
显式拒绝，处置方式是按授权备份后清库重建，不自动迁移。
"""

from __future__ import annotations

import contextlib
import os
import sqlite3
from collections.abc import Iterator
from pathlib import Path

_SCHEMA_PATH = Path(__file__).parent / "schema" / "local_schema.sql"


class LocalSchemaError(RuntimeError):
    code = "LOCAL_SCHEMA_INCOMPATIBLE"

    def __init__(self, missing: set[str]) -> None:
        detail = f"账号库缺少 {', '.join(sorted(missing))}；请备份后清库重建（不自动迁移）"
        super().__init__(f"LOCAL_SCHEMA_INCOMPATIBLE: {detail}")


def assert_local_schema(account_dir: Path) -> None:
    """启动期结构保护：缺失新列/新表只明确失败，不自动迁移（data-model §2.7.2）。"""
    with connect_db(account_dir / "platform.db") as conn:
        space_columns = {str(row[1]) for row in conn.execute("PRAGMA table_info(business_space)")}
        session_columns = {str(r[1]) for r in conn.execute(
            "PRAGMA table_info(business_space_session)")}
        pending_columns = {str(r[1]) for r in conn.execute(
            "PRAGMA table_info(business_pending_reply)")}
        outbox_columns = {str(r[1]) for r in conn.execute(
            "PRAGMA table_info(business_settle_outbox)")}
        custom_model_columns = {str(r[1]) for r in conn.execute(
            "PRAGMA table_info(business_custom_model)")}
        automation_columns = {str(r[1]) for r in conn.execute(
            "PRAGMA table_info(business_automation_task_definition)")}
        tables = {str(r[0]) for r in conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table'")}
    missing = (
        {"icon", "color"} - space_columns
    ) | (
        {"title_source", "workspace_id"} - session_columns
    ) | (
        {"round_kind"} - pending_columns
    ) | (
        {"round_kind"} - outbox_columns
    ) | (
        {"purpose", "dimensions"} - custom_model_columns
    ) | (
        # 定时任务定义域 2026-12-30 增列（§2.7.2）：缺失即不兼容，不自动迁移
        {"model_id", "expires_at", "output_mode", "merged_session_id", "unattended"}
        - automation_columns
    )
    # 能力启停本机真源表（§3.11.1）与知识库本地两表（data-model §2.7.2，2026-12-25）：
    # 缺失即不兼容，不自动补表
    required_tables = {
        "business_capability_state",
        "business_space_kb",
        "business_kb_doc_summary",
        "business_session_branch",
        "business_branch_inherited_round",
    }
    missing = missing | (required_tables - tables)
    if missing:
        raise LocalSchemaError(missing)


@contextlib.contextmanager
def connect_db(db_path: Path) -> Iterator[sqlite3.Connection]:
    conn = sqlite3.connect(db_path)
    try:
        conn.execute("PRAGMA foreign_keys=ON")
        yield conn
    finally:
        conn.close()


@contextlib.contextmanager
def tx_db(db_path: Path) -> Iterator[sqlite3.Connection]:
    with connect_db(db_path) as conn:
        with conn:
            yield conn


def enable_engine_wal(engine_db: Path) -> None:
    """engine.db 启 WAL（§1.4；官方存储建库前后均可幂等设置）。"""
    engine_db.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(engine_db) as conn:
        conn.execute("PRAGMA journal_mode=WAL")


def init_databases(account_dir: Path) -> None:
    data_root = Path(os.environ.get("UWORK_DATA_ROOT") or Path.home() / ".uwork-dev")
    script = _SCHEMA_PATH.read_text(encoding="utf-8")
    _ensure_initialized(account_dir / "platform.db", script)
    assert_local_schema(account_dir)
    init_install_db(data_root)


def init_install_db(data_root: Path) -> None:
    script = _SCHEMA_PATH.read_text(encoding="utf-8")
    _ensure_initialized(data_root / "install.db", _install_script(script))


def _install_script(script: str) -> str:
    start = script.index("CREATE TABLE business_capability_install")
    end = script.index("CREATE TABLE business_expert_install")
    return script[: script.index("CREATE TABLE ")] + script[start:end]


def _ensure_initialized(db_path: Path, script: str) -> None:
    """空库按 schema 全量建库；既有库零改动（由 assert_local_schema 拒绝缺列）。"""
    db_path.parent.mkdir(parents=True, exist_ok=True)

    if db_path.exists():
        with sqlite3.connect(db_path) as conn:
            (count,) = conn.execute(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table'"
            ).fetchone()
        if count > 0:
            return
    with sqlite3.connect(db_path) as conn:
        conn.execute("PRAGMA foreign_keys=ON")
        conn.executescript(script)
        conn.commit()
