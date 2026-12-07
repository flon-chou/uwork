import contextlib
import os
import sqlite3
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path

_SCHEMA_PATH = Path(__file__).parent / "schema" / "local_schema.sql"

# 聊天执行域在 local_schema.sql 中的标记段（唯一登记：软件设计 §2.7.2）。
_CHAT_SECTION_START = "-- >>> 聊天执行域"
_CHAT_SECTION_END = "-- <<< 聊天执行域结束"
# 聊天执行域 schema 门版本：>=5 直接返回；v3 补监控/资源三列，v4 附件去询问态，
# v5 轮次归属进程两列（§11.8 恢复扫描跨进程防护）。
_CHAT_SCHEMA_VERSION = 5
# 旧形状 business_pending_reply 迁移期的临时表名。
_LEGACY_PENDING_TABLE = "business_pending_reply_legacy"
# v4 重建附件表的新表名（SQLite 修改 CHECK 值域的唯一途径）。
_ATTACHMENT_REBUILD_TABLES = ("business_chat_attachment", "business_attachment_grant")


class LocalSchemaError(RuntimeError):
    code = "LOCAL_SCHEMA_INCOMPATIBLE"

    def __init__(self, missing: set[str]) -> None:
        detail = f"账号库缺少 {', '.join(sorted(missing))}；请备份重建或执行获批迁移"
        super().__init__(f"LOCAL_SCHEMA_INCOMPATIBLE: {detail}")


def assert_local_schema(account_dir: Path) -> None:
    """启动期结构保护：缺失新列只明确失败，不自动迁移（data-model §2.7.2）。"""
    with connect_db(account_dir / "platform.db") as conn:
        space_columns = {str(row[1]) for row in conn.execute("PRAGMA table_info(business_space)")}
        session_columns = {str(r[1]) for r in conn.execute(
            "PRAGMA table_info(business_space_session)")}
    missing = ({"icon", "color"} - space_columns) | ({"title_source"} - session_columns)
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
    ensure_custom_model_table(account_dir / "platform.db")
    ensure_chat_schema(account_dir / "platform.db")
    assert_local_schema(account_dir)
    init_install_db(data_root)


def ensure_custom_model_table(db_path: Path) -> None:
    """既有账号库只在空库时执行整段脚本，后加的表在此幂等补建。"""
    script = _SCHEMA_PATH.read_text(encoding="utf-8")
    start = script.index("CREATE TABLE business_custom_model")
    end = script.index(";", start) + 1
    statement = script[start:end].replace(
        "CREATE TABLE business_custom_model", "CREATE TABLE IF NOT EXISTS business_custom_model", 1
    )
    db_path.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(db_path) as conn:
        conn.executescript(statement)
        conn.commit()


def ensure_chat_schema(db_path: Path) -> None:
    """聊天执行域 schema 门（软件设计 §2.7.2 一次性迁移；db.py 唯一实现）。

- ``PRAGMA user_version>=4`` 直接返回：既有账号库不重放整段 schema；
    - v2 库先补 monitor_json/registration_origin/entry_kind（v3 段），再走 v4 附件重建；
    - 新库/旧库（user_version<4）在单个事务内完成：
      ① 幂等补建聊天执行域各表（新装库已由整段脚本建好，此处为 no-op）；
      ② 旧形状 ``business_pending_reply`` 重命名→按终态映射复制→删旧表
        （旧 pending→running；旧 interrupted→terminal＋interrupted；
        旧 committed→terminal＋completed；committed_at→terminal_at；
        batch_state=unknown、admission_status=accepted（红测登记口径）、
        billable=1、local_version=1）；
      ③ 旧空间墓碑（deleted_at 非空）迁 status='archived' 并清空
        deleted_at/purge_after，不留隐形软删行；
      ④ user_version=2 增量段：``business_pending_reply`` 幂等补
        ``worked_ms``/``segment_started_at`` 两列；
      ⑤ user_version=4 增量段：附件去询问中间态（``_upgrade_attachment_v4``：
        ask_required→ready、一次性 attachment_add 授权行清除、两表 CHECK 重建）；
      ⑥ user_version=5 增量段：``business_pending_reply`` 补轮次归属进程两列
        （``_upgrade_owner_v5``：owner_pid/owner_epoch，恢复扫描跨进程防护）；
      ⑦ 置 ``user_version=5``。
    """
    db_path.parent.mkdir(parents=True, exist_ok=True)
    with connect_db(db_path) as conn:
        (version,) = conn.execute("PRAGMA user_version").fetchone()
        if version >= _CHAT_SCHEMA_VERSION:
            return
        statements = _chat_domain_statements()
        # 附件表重建删父表时不得触发子表级联删除；外键只能在事务外临时关闭。
        conn.execute("PRAGMA foreign_keys=OFF")
        conn.execute("BEGIN IMMEDIATE")
        try:
            if version < 2:
                _rename_legacy_pending_reply(conn)
                for statement in statements:
                    conn.execute(statement)
                _copy_legacy_pending_reply(conn)
                _migrate_space_tombstones(conn)
                _upgrade_pending_reply_v2(conn)
            _upgrade_monitor_v3(conn)
            _upgrade_attachment_v4(conn)
            _upgrade_owner_v5(conn)
            conn.execute(f"PRAGMA user_version={_CHAT_SCHEMA_VERSION}")
        except BaseException:
            conn.rollback()
            conn.execute("PRAGMA foreign_keys=ON")
            raise
        conn.commit()
        conn.execute("PRAGMA foreign_keys=ON")
        if conn.execute("PRAGMA foreign_key_check").fetchall():
            raise RuntimeError("聊天执行域迁移后外键一致性校验失败")


def _upgrade_attachment_v4(conn: sqlite3.Connection) -> None:
    """user_version=4 增量段（§2.7.2）：附件域上传即同意归一与 CHECK 重建。

    存量 ``ask_required`` 归一 ``ready``；一次性 ``attachment_add`` 授权行随
    值域删除（瞬时授权无保留语义）；两表 CHECK 值域经建新表→复制→删旧→改名
    重建，DDL 与索引取自 schema 文件同源定义。
    """
    conn.execute(
        "UPDATE business_chat_attachment SET status='ready' WHERE status='ask_required'"
    )
    conn.execute("DELETE FROM business_attachment_grant WHERE operation='attachment_add'")
    for table in _ATTACHMENT_REBUILD_TABLES:
        _rebuild_table(conn, table)


def _rebuild_table(conn: sqlite3.Connection, table: str) -> None:
    """按 schema 同源 DDL 重建单表（SQLite 修改 CHECK 值域的唯一途径）。

    旧库列面可能落后于 schema（如后续增量列由更早迁移段补齐），按旧表实际
    列名交集复制，避免列序错位导致 NOT NULL 违例。
    """
    temp = f"{table}__v4"
    conn.execute(_table_ddl(table, as_name=temp))
    columns = [str(row[1]) for row in conn.execute(f"PRAGMA table_info({table})")]
    column_list = ", ".join(columns)
    conn.execute(
        f"INSERT INTO {temp} ({column_list}) SELECT {column_list} FROM {table}"
    )
    conn.execute(f"DROP TABLE {table}")
    conn.execute(f"ALTER TABLE {temp} RENAME TO {table}")
    for statement in _index_statements(table):
        conn.execute(statement)


def _table_ddl(table: str, *, as_name: str) -> str:
    """截取 schema 文件中单表 DDL 并按新表名改写（不平行维护第二份）。"""
    script = _SCHEMA_PATH.read_text(encoding="utf-8")
    start = script.index(f"CREATE TABLE {table} ")
    end = script.index(";", start) + 1
    return script[start:end].replace(
        f"CREATE TABLE {table} ", f"CREATE TABLE {as_name} ", 1
    )


def _index_statements(table: str) -> list[str]:
    """schema 中某表的索引语句（建表重建后按原名补建）。"""
    statements: list[str] = []
    for statement in _executable_statements(_schema_section()):
        if "INDEX " not in statement or f" ON {table} " not in statement:
            continue
        statements.append(
            statement.replace("CREATE UNIQUE INDEX ", "CREATE UNIQUE INDEX IF NOT EXISTS ", 1)
            .replace("CREATE INDEX ", "CREATE INDEX IF NOT EXISTS ", 1)
        )
    return statements


def _upgrade_owner_v5(conn: sqlite3.Connection) -> None:
    """轮次归属进程两列（§11.8）：旧行 NULL＝历史未登记，恢复按可接管处理。"""
    columns = {
        str(row[1]) for row in conn.execute("PRAGMA table_info(business_pending_reply)")
    }
    for name, declaration in (
        ("owner_pid", "INTEGER"),
        ("owner_epoch", "TEXT"),
    ):
        if name not in columns:
            conn.execute(
                f"ALTER TABLE business_pending_reply ADD COLUMN {name} {declaration}"
            )


def _upgrade_monitor_v3(conn: sqlite3.Connection) -> None:
    """仅补设计登记的三列；旧行保留原值，监控不伪造历史。"""
    for table, name, declaration in (
        ("business_pending_reply", "monitor_json", "TEXT"),
        ("business_chat_attachment", "registration_origin",
         "TEXT NOT NULL DEFAULT 'upload' CHECK (registration_origin IN ('upload','tool'))"),
        ("business_chat_attachment", "entry_kind",
         "TEXT NOT NULL DEFAULT 'file' CHECK (entry_kind IN ('file','directory'))"),
    ):
        columns = {str(row[1]) for row in conn.execute(f"PRAGMA table_info({table})")}
        if name not in columns:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {name} {declaration}")


def _upgrade_pending_reply_v2(conn: sqlite3.Connection) -> None:
    """user_version=2 增量段（§2.7）：计时两列幂等补齐。

    新库由更新后的整段脚本直建（两列已存在→跳过）；v1 既有库经
    ALTER TABLE ADD COLUMN 补齐；无数据行改写。
    """
    columns = {
        str(row[1]) for row in conn.execute("PRAGMA table_info(business_pending_reply)")
    }
    if "worked_ms" not in columns:
        conn.execute(
            "ALTER TABLE business_pending_reply"
            " ADD COLUMN worked_ms INTEGER NOT NULL DEFAULT 0"
        )
    if "segment_started_at" not in columns:
        conn.execute(
            "ALTER TABLE business_pending_reply ADD COLUMN segment_started_at TEXT"
        )


def _schema_section() -> str:
    """local_schema.sql 聊天执行域标记段原文（DDL 唯一登记处）。"""
    script = _SCHEMA_PATH.read_text(encoding="utf-8")
    return script[script.index(_CHAT_SECTION_START) : script.index(_CHAT_SECTION_END)]


def _chat_domain_statements() -> list[str]:
    """提取 local_schema.sql 聊天执行域标记段并改写为幂等建表语句。

    整段 DDL 唯一登记在 schema 文件（对齐软件设计 §2.7.2），此处只做
    CREATE TABLE/INDEX → IF NOT EXISTS 改写，不平行维护第二份 DDL。
    """
    section = _schema_section()
    section = section.replace("CREATE TABLE ", "CREATE TABLE IF NOT EXISTS ")
    section = section.replace("CREATE UNIQUE INDEX ", "CREATE UNIQUE INDEX IF NOT EXISTS ")
    section = section.replace("CREATE INDEX ", "CREATE INDEX IF NOT EXISTS ")
    return _executable_statements(section)


def _executable_statements(script: str) -> list[str]:
    """按 sqlite3.complete_statement 切分脚本为单条可执行语句（跳过注释行）。

    不用 executescript：它在执行前隐式 COMMIT，会破坏迁移的单事务语义。
    """
    statements: list[str] = []
    buffer: list[str] = []
    for line in script.splitlines():
        if line.strip().startswith("--"):
            continue
        buffer.append(line)
        if sqlite3.complete_statement("\n".join(buffer)):
            text = "\n".join(buffer).strip()
            if text:
                statements.append(text)
            buffer.clear()
    tail = "\n".join(buffer).strip()
    if tail:
        statements.append(tail)
    return statements


def _rename_legacy_pending_reply(conn: sqlite3.Connection) -> None:
    """旧形状探测：含 status/billed_msg_ids 任一旧列即重命名让位于新形状建表。"""
    columns = {
        str(row[1]) for row in conn.execute("PRAGMA table_info(business_pending_reply)")
    }
    if columns & {"status", "billed_msg_ids"}:
        conn.execute(
            f"ALTER TABLE business_pending_reply RENAME TO {_LEGACY_PENDING_TABLE}"
        )


def _copy_legacy_pending_reply(conn: sqlite3.Connection) -> None:
    """按终态映射复制旧 pending 行后删除旧表；无旧表（新库/新形状）为 no-op。"""
    tables = {
        str(row[0])
        for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")
    }
    if _LEGACY_PENDING_TABLE not in tables:
        return
    conn.execute(
        "INSERT INTO business_pending_reply ("
        " reply_id, session_id, space_id, model_id, billable, batch_state,"
        " admission_status, run_state, close_finished_reason, started_at,"
        " terminal_at, local_version) "
        "SELECT reply_id, session_id, space_id, NULL, 1, 'unknown', 'accepted',"
        " CASE WHEN status='pending' THEN 'running' ELSE 'terminal' END,"
        " CASE status WHEN 'interrupted' THEN 'interrupted'"
        "  WHEN 'committed' THEN 'completed' END,"
        " started_at, committed_at, 1"
        f" FROM {_LEGACY_PENDING_TABLE}"
    )
    conn.execute(f"DROP TABLE {_LEGACY_PENDING_TABLE}")


def _migrate_space_tombstones(conn: sqlite3.Connection) -> None:
    """旧空间墓碑一次性迁归档并清空软删列（回收站作废，§8.15）。

    撞名兜底：软删期间新建的同名空间占住 ``uq_space_name`` 部分索引，直接清
    ``deleted_at`` 会 IntegrityError 并回滚整个迁移、阻断账号初始化——对撞名
    归档行确定性改名（追加「（已归档）」，仍撞则续加序号）后再清列。
    """
    tables = {
        str(row[0])
        for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")
    }
    if "business_space" not in tables:
        return
    columns = {
        str(row[1]) for row in conn.execute("PRAGMA table_info(business_space)")
    }
    if not {"owner_type", "owner_id", "name", "status", "deleted_at", "purge_after"} <= columns:
        return  # 极旧形状（缺状态/软删列）：无墓碑可迁
    tombstones = conn.execute(
        "SELECT id, owner_type, owner_id, name FROM business_space"
        " WHERE deleted_at IS NOT NULL ORDER BY rowid"
    ).fetchall()
    now = datetime.now(UTC).isoformat()
    for space_id, owner_type, owner_id, name in tombstones:
        final_name = str(name)
        if _space_name_taken(conn, str(owner_type), str(owner_id), final_name, str(space_id)):
            base = f"{final_name}（已归档）"
            final_name = base
            suffix = 2
            while _space_name_taken(
                conn, str(owner_type), str(owner_id), final_name, str(space_id)
            ):
                final_name = f"{base}{suffix}"
                suffix += 1
        conn.execute(
            "UPDATE business_space SET status='archived', deleted_at=NULL,"
            " purge_after=NULL, name=?, updated_at=? WHERE id=?",
            (final_name, now, str(space_id)),
        )


def _space_name_taken(
    conn: sqlite3.Connection, owner_type: str, owner_id: str, name: str, space_id: str
) -> bool:
    """候选名是否已被同 owner 下未软删行占用（含本次迁移已清列的行）。"""
    row = conn.execute(
        "SELECT 1 FROM business_space WHERE owner_type=? AND owner_id=? AND name=?"
        " AND id<>? AND deleted_at IS NULL LIMIT 1",
        (owner_type, owner_id, name, space_id),
    ).fetchone()
    return row is not None


def init_install_db(data_root: Path) -> None:
    script = _SCHEMA_PATH.read_text(encoding="utf-8")
    _ensure_initialized(data_root / "install.db", _install_script(script))


def _install_script(script: str) -> str:
    start = script.index("CREATE TABLE business_capability_install")
    end = script.index("CREATE TABLE business_expert_install")
    return script[: script.index("CREATE TABLE ")] + script[start:end]


def _ensure_initialized(db_path: Path, script: str) -> None:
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
