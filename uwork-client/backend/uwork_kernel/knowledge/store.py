"""知识库本地表存取（data-model §2.7.2；§8.19.2 保留件 7/8）。

- 文档摘要（``business_kb_doc_summary``）：文档标识变更或删库即清；
- 空间绑定（``business_space_kb``）：多对多、重复绑定幂等、空间物理删除由外键级联。
零正文：本模块只做本地读写，不写日志、不返回摘要以外的文档内容。
"""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path

from uwork_kernel.platform.db import connect_db, tx_db


def _utc_now() -> str:
    return datetime.now(UTC).isoformat()


class KbLocalStore:
    """知识库本地表（摘要＋空间绑定）唯一存取面。"""

    def __init__(self, db_path: Path) -> None:
        self._db_path = db_path

    # —— 文档摘要 ——

    def list_summaries(self, kb_id: str) -> dict[str, str]:
        with connect_db(self._db_path) as conn:
            rows = conn.execute(
                "SELECT doc_id, summary FROM business_kb_doc_summary WHERE kb_id=?",
                (kb_id,),
            ).fetchall()
        return {str(row[0]): str(row[1]) for row in rows}

    def get_summary(self, kb_id: str, doc_id: str) -> str | None:
        with connect_db(self._db_path) as conn:
            row = conn.execute(
                "SELECT summary FROM business_kb_doc_summary"
                " WHERE kb_id=? AND doc_id=?",
                (kb_id, doc_id),
            ).fetchone()
        return None if row is None else str(row[0])

    def put_summary(self, kb_id: str, doc_id: str, summary: str) -> None:
        now = _utc_now()
        with tx_db(self._db_path) as conn:
            conn.execute(
                "INSERT INTO business_kb_doc_summary"
                " (kb_id, doc_id, summary, created_at, updated_at)"
                " VALUES (?, ?, ?, ?, ?)"
                " ON CONFLICT(kb_id, doc_id) DO UPDATE SET"
                " summary=excluded.summary, updated_at=excluded.updated_at",
                (kb_id, doc_id, summary, now, now),
            )

    def delete_summary(self, kb_id: str, doc_id: str) -> None:
        with tx_db(self._db_path) as conn:
            conn.execute(
                "DELETE FROM business_kb_doc_summary WHERE kb_id=? AND doc_id=?",
                (kb_id, doc_id),
            )

    def delete_kb_summaries(self, kb_id: str) -> None:
        with tx_db(self._db_path) as conn:
            conn.execute(
                "DELETE FROM business_kb_doc_summary WHERE kb_id=?", (kb_id,)
            )

    # —— 空间↔知识库绑定 ——

    def bind_space_kb(self, space_id: str, kb_id: str) -> None:
        """绑定（重复绑定幂等：保留首绑时间）。"""
        with tx_db(self._db_path) as conn:
            conn.execute(
                "INSERT OR IGNORE INTO business_space_kb (space_id, kb_id, added_at)"
                " VALUES (?, ?, ?)",
                (space_id, kb_id, _utc_now()),
            )

    def unbind_space_kb(self, space_id: str, kb_id: str) -> None:
        with tx_db(self._db_path) as conn:
            conn.execute(
                "DELETE FROM business_space_kb WHERE space_id=? AND kb_id=?",
                (space_id, kb_id),
            )

    def list_space_kb_ids(self, space_id: str) -> list[str]:
        with connect_db(self._db_path) as conn:
            rows = conn.execute(
                "SELECT kb_id FROM business_space_kb WHERE space_id=?"
                " ORDER BY added_at, kb_id",
                (space_id,),
            ).fetchall()
        return [str(row[0]) for row in rows]

    def list_kb_space_ids(self, kb_id: str) -> list[str]:
        with connect_db(self._db_path) as conn:
            rows = conn.execute(
                "SELECT space_id FROM business_space_kb WHERE kb_id=?"
                " ORDER BY added_at, space_id",
                (kb_id,),
            ).fetchall()
        return [str(row[0]) for row in rows]

    def delete_kb_bindings(self, kb_id: str) -> None:
        with tx_db(self._db_path) as conn:
            conn.execute("DELETE FROM business_space_kb WHERE kb_id=?", (kb_id,))

    def delete_space_bindings(self, space_id: str) -> None:
        with tx_db(self._db_path) as conn:
            conn.execute(
                "DELETE FROM business_space_kb WHERE space_id=?", (space_id,)
            )


__all__ = ["KbLocalStore"]
