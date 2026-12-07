"""测试用建库：按唯一真源 local_schema.sql 全量建库（无历史迁移段）。"""

from __future__ import annotations

import sqlite3
from pathlib import Path

SCHEMA_PATH = (
    Path(__file__).parents[2] / "uwork_kernel" / "platform" / "schema" / "local_schema.sql"
)


def create_platform_schema(db_path: Path) -> None:
    """空路径按 schema 全量建库；调用方负责传入尚不存在/空的路径。"""
    db_path.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(db_path) as conn:
        conn.executescript(SCHEMA_PATH.read_text(encoding="utf-8"))
        conn.commit()
