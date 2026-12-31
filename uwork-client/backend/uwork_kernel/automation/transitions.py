"""发生记录状态迁移与待办队列读取（§10.3／§10.4／§10.6）。

所有状态更新都带期望源状态（CAS）：终态不可逆由本地表触发器兜底，调用方用
写事务包住「状态迁移＋审计写入」保证同生共死。
"""

from __future__ import annotations

import json
import sqlite3
from typing import Any

from uwork_kernel.automation.store import (
    _OCCURRENCE_COLUMNS,
    OccurrenceRow,
    _occurrence,
)


def _rows(conn: sqlite3.Connection, where: str, order: str) -> list[OccurrenceRow]:
    rows = conn.execute(
        f"SELECT {_OCCURRENCE_COLUMNS} FROM business_automation_task_occurrence"
        f" WHERE {where} ORDER BY {order}"
    ).fetchall()
    return [_occurrence(row) for row in rows]


def list_pending(conn: sqlite3.Connection) -> list[OccurrenceRow]:
    """待执行队列：按 planned_at 顺序取件（§10.3 空间执行锁的排队依据）。"""
    return _rows(conn, "status='pending'", "planned_at, created_at, id")


def list_running(conn: sqlite3.Connection) -> list[OccurrenceRow]:
    """本进程启动时仍为 running 的行即上次进程的残留（§10.6 启动恢复）。"""
    return _rows(conn, "status='running'", "planned_at, created_at, id")


def mark_running(conn: sqlite3.Connection, occurrence_id: str, *, started_at: str) -> bool:
    cursor = conn.execute(
        "UPDATE business_automation_task_occurrence SET status='running', started_at=?"
        " WHERE id=? AND status='pending'",
        (started_at, occurrence_id),
    )
    return cursor.rowcount == 1


def attach_session(conn: sqlite3.Connection, occurrence_id: str, session_id: str) -> bool:
    """执行会话一创建即回写 session_id，运行中即可从执行记录打开原会话。"""
    cursor = conn.execute(
        "UPDATE business_automation_task_occurrence SET session_id=?"
        " WHERE id=? AND status='running' AND session_id IS NULL",
        (session_id, occurrence_id),
    )
    return cursor.rowcount == 1


def finish_running(
    conn: sqlite3.Connection,
    occurrence_id: str,
    *,
    status: str,
    finished_at: str,
    report: dict[str, Any],
) -> bool:
    if status not in ("done", "failed"):
        raise ValueError(f"非法终态：{status!r}")
    cursor = conn.execute(
        "UPDATE business_automation_task_occurrence SET status=?, finished_at=?, report_json=?"
        " WHERE id=? AND status='running'",
        (status, finished_at, json.dumps(report, ensure_ascii=False), occurrence_id),
    )
    return cursor.rowcount == 1


def fail_pending(
    conn: sqlite3.Connection,
    occurrence_id: str,
    *,
    finished_at: str,
    report: dict[str, Any],
) -> bool:
    """排队项执行前明确拒绝（任务停用/墓碑、模型不可用）直接 pending→failed。"""
    cursor = conn.execute(
        "UPDATE business_automation_task_occurrence SET status='failed',"
        " finished_at=?, report_json=? WHERE id=? AND status='pending'",
        (finished_at, json.dumps(report, ensure_ascii=False), occurrence_id),
    )
    return cursor.rowcount == 1


def set_merged_session(
    conn: sqlite3.Connection, task_id: str, *, space_id: str, session_id: str
) -> bool:
    """合并任务输出：首次执行经发送链建会话后绑定；定义或空间已变则不回写。"""
    cursor = conn.execute(
        "UPDATE business_automation_task_definition SET merged_session_id=?"
        " WHERE id=? AND output_mode='merged' AND space_id=? AND merged_session_id IS NULL",
        (session_id, task_id, space_id),
    )
    return cursor.rowcount == 1
