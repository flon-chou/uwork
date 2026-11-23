"""本地双库初始化（真源=软件设计 §2.7.2；platform.db 全量，install.db 裁剪两表两索引）。

幂等：已建库（含表）跳过；开发期改表=改脚本重建库（§2.7）。
连接样板收敛（瘦身轮 a5，audit-kernel-budget-2026-11.md §4.3-5）：
``connect_db``＝只读（外键 PRAGMA＋用后关闭）、``tx_db``＝事务（异常回滚/
成功提交），替换各管理器同构 ``_connect``＋``contextlib.closing`` 双层包裹。
"""

import contextlib
import os
import sqlite3
from collections.abc import Iterator
from pathlib import Path

_SCHEMA_PATH = Path(__file__).parent / "schema" / "local_schema.sql"

_INSTALL_SEGMENT_START = "CREATE TABLE business_capability_install"
_INSTALL_SEGMENT_END = "CREATE TABLE business_expert_install"


@contextlib.contextmanager
def connect_db(db_path: Path) -> Iterator[sqlite3.Connection]:
    """只读连接（外键 PRAGMA＋用后关闭）；写路径用 ``tx_db``。"""
    conn = sqlite3.connect(db_path)
    try:
        conn.execute("PRAGMA foreign_keys=ON")
        yield conn
    finally:
        conn.close()


@contextlib.contextmanager
def tx_db(db_path: Path) -> Iterator[sqlite3.Connection]:
    """事务连接（异常回滚、成功提交；外键 PRAGMA；用后关闭）。"""
    with connect_db(db_path) as conn:
        with conn:
            yield conn


def init_databases(account_dir: Path) -> None:
    account_dir.mkdir(parents=True, exist_ok=True)
    data_root = Path(os.environ.get("UWORK_DATA_ROOT") or Path.home() / ".uwork-dev")
    data_root.mkdir(parents=True, exist_ok=True)
    script = _SCHEMA_PATH.read_text(encoding="utf-8")
    _ensure_initialized(account_dir / "platform.db", script)
    init_install_db(data_root)


def init_install_db(data_root: Path) -> None:
    """设备级 install.db 单独就位（安装器在无账号上下文时使用；幂等，T-b01）。"""
    data_root.mkdir(parents=True, exist_ok=True)
    script = _SCHEMA_PATH.read_text(encoding="utf-8")
    _ensure_initialized(data_root / "install.db", _install_script(script))


def _install_script(script: str) -> str:
    first_create = script.index("CREATE TABLE ")
    start = script.index(_INSTALL_SEGMENT_START)
    end = script.index(_INSTALL_SEGMENT_END)
    return script[:first_create] + script[start:end]


def _ensure_initialized(db_path: Path, script: str) -> None:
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
