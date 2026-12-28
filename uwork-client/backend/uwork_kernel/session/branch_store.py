"""消息级分支任务本地存储（US-CLI-215；§8.14.1；data-model §2.7.2）。

``business_session_branch``：分支请求幂等与来源回链（同请求键同来源同目标幂等
返回既有目标；preparing/created 两态；失败清理删除本次行）。
``business_branch_inherited_round``：只读继承原轮终态时刻与净执行耗时；不复制任务
监控、计费、结算与授权；按新会话隔离，不与源会话 ``business_pending_reply`` 撞主键。
"""

from __future__ import annotations

import sqlite3
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from uwork_kernel.platform.db import connect_db, tx_db

_BRANCH_COLUMNS = (
    "branch_request_id, account_id, source_session_id, source_agent_id,"
    " source_message_id, source_title, target_session_id, target_agent_id,"
    " status, created_at, updated_at"
)


@dataclass(frozen=True, slots=True)
class BranchRequestRecord:
    """``business_session_branch`` 行投影（字段与 DDL 一一对应）。"""

    branch_request_id: str
    account_id: str
    source_session_id: str
    source_agent_id: str
    source_message_id: str
    source_title: str
    target_session_id: str | None
    target_agent_id: str | None
    status: str
    created_at: str
    updated_at: str


def _utc_now() -> str:
    return datetime.now(UTC).isoformat()


def _record_from_row(row: tuple[object, ...]) -> BranchRequestRecord:
    return BranchRequestRecord(
        branch_request_id=str(row[0]),
        account_id=str(row[1]),
        source_session_id=str(row[2]),
        source_agent_id=str(row[3]),
        source_message_id=str(row[4]),
        source_title=str(row[5]),
        target_session_id=None if row[6] is None else str(row[6]),
        target_agent_id=None if row[7] is None else str(row[7]),
        status=str(row[8]),
        created_at=str(row[9]),
        updated_at=str(row[10]),
    )


class BranchStore:
    """分支请求幂等、来源回链与继承轮证据读写（单账号运行时）。"""

    def __init__(self, db_path: Path) -> None:
        self._db_path = db_path

    def get_request(self, branch_request_id: str) -> BranchRequestRecord | None:
        with connect_db(self._db_path) as conn:
            row = conn.execute(
                "SELECT " + _BRANCH_COLUMNS + " FROM business_session_branch"
                " WHERE branch_request_id=?",
                (branch_request_id,),
            ).fetchone()
        return _record_from_row(row) if row is not None else None

    def put_preparing(
        self,
        *,
        account_id: str,
        branch_request_id: str,
        source_session_id: str,
        source_agent_id: str,
        source_message_id: str,
        source_title: str,
    ) -> tuple[BranchRequestRecord, bool]:
        """落 preparing 意图行；已存在同键行时返回既有记录（不覆盖）。"""
        now = _utc_now()
        created = True
        with tx_db(self._db_path) as conn:
            try:
                conn.execute(
                    "INSERT INTO business_session_branch (" + _BRANCH_COLUMNS + ")"
                    " VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, 'preparing', ?, ?)",
                    (
                        branch_request_id,
                        account_id,
                        source_session_id,
                        source_agent_id,
                        source_message_id,
                        source_title,
                        now,
                        now,
                    ),
                )
            except sqlite3.IntegrityError:
                created = False
        record = self.get_request(branch_request_id)
        assert record is not None
        return record, created

    def bind_target(
        self,
        branch_request_id: str,
        target_session_id: str,
        target_agent_id: str,
    ) -> BranchRequestRecord:
        with tx_db(self._db_path) as conn:
            cursor = conn.execute(
                "UPDATE business_session_branch SET target_session_id=?,"
                " target_agent_id=?, status='created', updated_at=?"
                " WHERE branch_request_id=?",
                (target_session_id, target_agent_id, _utc_now(), branch_request_id),
            )
            if cursor.rowcount == 0:
                raise LookupError(branch_request_id)
        record = self.get_request(branch_request_id)
        assert record is not None
        return record

    def delete_request(self, branch_request_id: str) -> None:
        with tx_db(self._db_path) as conn:
            conn.execute(
                "DELETE FROM business_session_branch WHERE branch_request_id=?",
                (branch_request_id,),
            )

    def origin_of(self, target_session_id: str) -> dict[str, str] | None:
        """分支来源回链投影（非分支会话/未完成创建返回 None）。"""
        with connect_db(self._db_path) as conn:
            row = conn.execute(
                "SELECT source_session_id, source_agent_id, source_message_id,"
                " source_title FROM business_session_branch"
                " WHERE target_session_id=? AND status='created'",
                (target_session_id,),
            ).fetchone()
        if row is None:
            return None
        return {
            "source_session_id": str(row[0]),
            "source_agent_id": str(row[1]),
            "source_message_id": str(row[2]),
            "source_title": str(row[3]),
        }

    def insert_inherited_rounds(
        self, session_id: str, rows: list[tuple[str, str, int]]
    ) -> None:
        """写入继承轮只读证据（message_id, terminal_at, worked_ms）。"""
        if not rows:
            return
        now = _utc_now()
        with tx_db(self._db_path) as conn:
            conn.executemany(
                "INSERT OR REPLACE INTO business_branch_inherited_round"
                " (session_id, message_id, terminal_at, worked_ms, created_at)"
                " VALUES (?, ?, ?, ?, ?)",
                [(session_id, mid, terminal_at, int(worked_ms), now)
                 for mid, terminal_at, worked_ms in rows],
            )

    def delete_inherited_rounds(self, session_id: str) -> None:
        with tx_db(self._db_path) as conn:
            conn.execute(
                "DELETE FROM business_branch_inherited_round WHERE session_id=?",
                (session_id,),
            )

    def inherited_rounds(
        self, session_id: str, message_ids: list[str]
    ) -> list[dict[str, Any]]:
        """按消息 ID 读取继承轮，合成与 ``monitor_view`` 同形的只读轮投影。"""
        if not message_ids:
            return []
        marks = ",".join("?" for _ in message_ids)
        with connect_db(self._db_path) as conn:
            rows = conn.execute(
                "SELECT message_id, terminal_at, worked_ms"
                " FROM business_branch_inherited_round"
                f" WHERE session_id=? AND message_id IN ({marks})"
                " ORDER BY terminal_at, message_id",
                (session_id, *message_ids),
            ).fetchall()
        return [
            {
                "session_id": session_id,
                "reply_id": str(row[0]),
                "local_version": 1,
                "started_at": None,
                "run_state": "terminal",
                "finished_reason": "",
                "stop_reason": None,
                "worked_ms": int(row[2]),
                "segment_started_at": None,
                "terminal_at": str(row[1]),
                "monitor": None,
            }
            for row in rows
        ]
