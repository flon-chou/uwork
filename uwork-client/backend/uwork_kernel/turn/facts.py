"""产品执行轮事实补记与查询（设计 §8.17.7）。

business_pending_reply 的轮次状态机在 turn/store；本模块只放两类事实操作：
失活受理对账需要补记的终态事实（官方已写失败终态轮但内核未开轮），以及会话
最近开轮时刻查询。补记走免计费口径：不建云端批次认知、不产生财务 close，
terminal_at 不代填。
"""

from __future__ import annotations

from pathlib import Path

from uwork_kernel.platform.db import tx_db

_PENDING_COLUMNS = (
    "reply_id, session_id, space_id, model_id, billable, batch_state,"
    " admission_status, rejection_code, run_state, stop_reason, expires_at,"
    " local_version, close_intent, close_finished_reason, started_at,"
    " committed_at, terminal_at, worked_ms, segment_started_at, monitor_json,"
    " owner_pid, owner_epoch"
)


def latest_started_at(db_path: Path, session_id: str) -> str | None:
    """会话最近一次开轮时刻（无轮返回 None）。"""
    with tx_db(db_path) as conn:
        row = conn.execute(
            "SELECT MAX(started_at) FROM business_pending_reply WHERE session_id=?",
            (session_id,),
        ).fetchone()
    return None if row is None or row[0] is None else str(row[0])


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
            "INSERT INTO business_pending_reply (" + _PENDING_COLUMNS + ") VALUES"
            " (?, ?, NULL, NULL, 0, 'no', 'accepted', NULL, 'terminal', ?,"
            " NULL, 1, NULL, ?, ?, NULL, NULL, 0, NULL, NULL, NULL, NULL)"
            " ON CONFLICT(reply_id) DO NOTHING",
            (reply_id, session_id, stop_reason, finished_reason, started_at),
        )
