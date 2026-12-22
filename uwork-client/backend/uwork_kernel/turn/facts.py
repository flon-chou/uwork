"""产品执行轮事实补记与查询（设计 §8.17.7）。

business_pending_reply 的轮次状态机在 turn/store（列清单 PENDING_COLUMNS 为表形状
唯一真源）；本模块只放事实类操作：失活受理对账需要补记的终态事实（官方已写失败
终态轮但内核未开轮），以及会话轮次事实的聚合查询（最近开轮时刻、进行中轮会话）。
补记走免计费口径：不建云端批次认知、不产生财务 close，terminal_at 不代填。
"""

from __future__ import annotations

from pathlib import Path

from uwork_kernel.platform.db import tx_db
from uwork_kernel.turn.store import PENDING_COLUMNS


def latest_started_at_by_session(db_path: Path) -> dict[str, str]:
    """各会话最近一次开轮时刻（无轮不在结果中）。"""
    with tx_db(db_path) as conn:
        rows = conn.execute(
            "SELECT session_id, MAX(started_at) FROM business_pending_reply"
            " WHERE round_kind='chat' GROUP BY session_id"
        ).fetchall()
    return {str(row[0]): str(row[1]) for row in rows if row[1] is not None}


def sessions_with_active_round(db_path: Path) -> set[str]:
    """存在进行中轮（未终态）的会话集合。"""
    with tx_db(db_path) as conn:
        rows = conn.execute(
            "SELECT DISTINCT session_id FROM business_pending_reply"
            " WHERE round_kind='chat'"
            " AND run_state NOT IN ('terminal','admission_rejected')"
        ).fetchall()
    return {str(row[0]) for row in rows}


def record_terminal_fact(
    db_path: Path,
    reply_id: str,
    session_id: str,
    *,
    started_at: str,
    finished_reason: str,
    stop_reason: str | None,
) -> None:
    """补记本地终态事实：官方已有终态轮但内核未开轮（装配阶段失败，§8.17.7）。

    免计费口径：不建云端批次认知（batch_state=no），不产生财务 close；
    terminal_at 不代填（无权威结束时刻）。同 reply 已有行时不动（幂等）。
    """
    with tx_db(db_path) as conn:
        conn.execute(
            "INSERT INTO business_pending_reply (" + PENDING_COLUMNS + ") VALUES"
            " (?, ?, NULL, NULL, 0, 'no', 'accepted', NULL, 'terminal', ?,"
            " NULL, 1, NULL, ?, ?, NULL, NULL, 0, NULL, NULL, NULL, NULL, 'chat')"
            " ON CONFLICT(reply_id) DO NOTHING",
            (reply_id, session_id, stop_reason, finished_reason, started_at),
        )
