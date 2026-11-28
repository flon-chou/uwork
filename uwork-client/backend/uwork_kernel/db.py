import contextlib
import os
import sqlite3
from collections.abc import Iterator
from pathlib import Path

_SCHEMA_PATH = Path(__file__).parent / "schema" / "local_schema.sql"


class LocalSchemaError(RuntimeError):
    code = "LOCAL_SCHEMA_INCOMPATIBLE"

    def __init__(self, missing: set[str]) -> None:
        detail = f"business_space 缺少 {', '.join(sorted(missing))}；请备份重建或执行获批迁移"
        super().__init__(f"LOCAL_SCHEMA_INCOMPATIBLE: {detail}")


def assert_local_schema(account_dir: Path) -> None:
    with connect_db(account_dir / "platform.db") as conn:
        columns = {str(row[1]) for row in conn.execute("PRAGMA table_info(business_space)")}
    if missing := {"icon", "color"} - columns:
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
