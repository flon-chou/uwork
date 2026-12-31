"""执行记录查询与游标分页（§10.6／§10.10）。

单任务与全局执行记录共用同一查询：task_id/status 可选过滤，before 为 planned_at/created_at/id
复合游标；返回本页记录、命中总数与下一页游标（无更多为 None）。已被补跑接替的错过记录
不列进执行记录（补跑已产出新的执行记录，原错过只是未执行的缺口，原行仍留库可追溯）。
"""

from __future__ import annotations

import base64
import binascii
import json
import sqlite3
from dataclasses import replace
from typing import Any

from uwork_kernel.automation import store
from uwork_kernel.automation.errors import AUTOMATION_TASK_INVALID, AutomationError
from uwork_kernel.automation.store import OccurrenceRow

OCCURRENCE_STATUSES = ("pending", "running", "done", "failed", "missed")
PAGE_MAX = 200

_ALIASED = ", ".join(f"o.{column.strip()}" for column in store._OCCURRENCE_COLUMNS.split(","))
_FROM = (
    " FROM business_automation_task_occurrence o"
    " JOIN business_automation_task_definition d ON d.id = o.task_id"
)


def encode_cursor(planned_at: str, created_at: str, occurrence_id: str) -> str:
    payload = json.dumps([planned_at, created_at, occurrence_id], ensure_ascii=False)
    return base64.urlsafe_b64encode(payload.encode("utf-8")).decode("ascii")


def decode_cursor(token: str) -> tuple[str, str, str]:
    try:
        raw = base64.urlsafe_b64decode(token.encode("ascii"))
        data = json.loads(raw.decode("utf-8"))
    except (binascii.Error, ValueError, UnicodeDecodeError):
        raise AutomationError(AUTOMATION_TASK_INVALID, "执行记录游标无效") from None
    if (
        not isinstance(data, list)
        or len(data) != 3
        or not all(isinstance(item, str) for item in data)
    ):
        raise AutomationError(AUTOMATION_TASK_INVALID, "执行记录游标无效")
    return data[0], data[1], data[2]


# 已被补跑接替的错过记录：§10.6 补跑新建 occurrence（不改原终态行），执行记录只看
# 真正执行过的记录，未补跑的错过保留为待补跑入口。
_NOT_RERUN_MISSED = (
    "NOT (o.status='missed' AND EXISTS ("
    "SELECT 1 FROM business_automation_task_occurrence r WHERE r.rerun_of = o.id))"
)


def _filters(task_id: str | None, status: str | None) -> tuple[str, list[Any]]:
    clauses: list[str] = [_NOT_RERUN_MISSED]
    params: list[Any] = []
    if task_id is not None:
        clauses.append("o.task_id=?")
        params.append(task_id)
    if status is not None:
        clauses.append("o.status=?")
        params.append(status)
    return " WHERE " + " AND ".join(clauses), params


def _page(
    conn: sqlite3.Connection,
    *,
    task_id: str | None,
    status: str | None,
    limit: int,
    before: tuple[str, str, str] | None,
) -> list[OccurrenceRow]:
    where, params = _filters(task_id, status)
    if before is not None:
        planned_at, created_at, occurrence_id = before
        cursor = (
            "(o.planned_at < ? OR (o.planned_at = ? AND"
            " (o.created_at < ? OR (o.created_at = ? AND o.id < ?))))"
        )
        where = f"{where} AND {cursor}"
        params += [planned_at, planned_at, created_at, created_at, occurrence_id]
    rows = conn.execute(
        f"SELECT {_ALIASED}, d.name, d.deleted_at" + _FROM
        + where + " ORDER BY o.planned_at DESC, o.created_at DESC, o.id DESC LIMIT ?",
        (*params, limit),
    ).fetchall()
    return [
        replace(
            store._occurrence(row),
            task_name=str(row[17]),
            task_deleted=row[18] is not None,
        )
        for row in rows
    ]


def _total(conn: sqlite3.Connection, *, task_id: str | None, status: str | None) -> int:
    where, params = _filters(task_id, status)
    (count,) = conn.execute("SELECT COUNT(*)" + _FROM + where, params).fetchone() or (0,)
    return int(count)


def list_occurrences(
    conn: sqlite3.Connection,
    *,
    task_id: str | None = None,
    status: str | None = None,
    limit: int = 50,
    before: str | None = None,
) -> tuple[list[OccurrenceRow], int, str | None]:
    if status is not None and status not in OCCURRENCE_STATUSES:
        raise AutomationError(AUTOMATION_TASK_INVALID, "执行记录状态无效")
    filter_task = task_id or None
    cursor = decode_cursor(before) if before else None
    size = max(1, min(int(limit), PAGE_MAX))
    rows = _page(conn, task_id=filter_task, status=status, limit=size + 1, before=cursor)
    total = _total(conn, task_id=filter_task, status=status)
    page = rows[:size]
    next_cursor = None
    if len(rows) > size and page:
        last = page[-1]
        next_cursor = encode_cursor(last.planned_at, last.created_at, last.id)
    return page, total, next_cursor
