"""自动任务两张本地表的读写（§2.7.2／§10.2／§10.3）。

全部函数接受调用方连接：定义变更、触发登记与水位推进必须同事务，本模块不自行提交。
"""

from __future__ import annotations

import json
import secrets
import sqlite3
from dataclasses import dataclass
from typing import Any

_ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567"
_ID_LENGTH = 12

_DEFINITION_COLUMNS = (
    "id, space_id, name, schedule_json, revision, schedule_effective_at,"
    " reconciled_through_at, next_due_at, once_consumed_at, prompt, enabled,"
    " deleted_at, created_at, updated_at, model_id, expires_at, output_mode,"
    " merged_session_id, unattended"
)
_OCCURRENCE_COLUMNS = (
    "id, task_id, definition_revision, trigger_key, trigger_type, planned_at,"
    " covered_from, covered_through, missed_count, definition_snapshot_json,"
    " rerun_of, session_id, status, started_at, finished_at, report_json, created_at"
)


@dataclass(frozen=True)
class DefinitionRow:
    id: str
    space_id: str
    name: str
    schedule: dict[str, Any]
    revision: int
    schedule_effective_at: str
    reconciled_through_at: str
    next_due_at: str | None
    once_consumed_at: str | None
    prompt: str
    enabled: bool
    deleted_at: str | None
    created_at: str
    updated_at: str
    model_id: str | None
    expires_at: str | None
    output_mode: str
    merged_session_id: str | None
    unattended: bool


@dataclass(frozen=True)
class OccurrenceRow:
    id: str
    task_id: str
    definition_revision: int
    trigger_key: str
    trigger_type: str
    planned_at: str
    covered_from: str | None
    covered_through: str | None
    missed_count: int
    definition_snapshot: dict[str, Any]
    rerun_of: str | None
    session_id: str | None
    status: str
    started_at: str | None
    finished_at: str | None
    report: dict[str, Any] | None
    created_at: str
    # 全局执行记录列表连带的任务信息（单条查询不填）
    task_name: str | None = None
    task_deleted: bool = False


def new_id() -> str:
    return "".join(secrets.choice(_ID_ALPHABET) for _ in range(_ID_LENGTH))


def _definition(row: tuple[Any, ...]) -> DefinitionRow:
    return DefinitionRow(
        id=str(row[0]),
        space_id=str(row[1]),
        name=str(row[2]),
        schedule=json.loads(str(row[3])),
        revision=int(row[4]),
        schedule_effective_at=str(row[5]),
        reconciled_through_at=str(row[6]),
        next_due_at=None if row[7] is None else str(row[7]),
        once_consumed_at=None if row[8] is None else str(row[8]),
        prompt=str(row[9]),
        enabled=bool(int(row[10])),
        deleted_at=None if row[11] is None else str(row[11]),
        created_at=str(row[12]),
        updated_at=str(row[13]),
        model_id=None if row[14] is None else str(row[14]),
        expires_at=None if row[15] is None else str(row[15]),
        output_mode=str(row[16]),
        merged_session_id=None if row[17] is None else str(row[17]),
        unattended=bool(int(row[18])),
    )


def _occurrence(row: tuple[Any, ...]) -> OccurrenceRow:
    report = row[15]
    return OccurrenceRow(
        id=str(row[0]),
        task_id=str(row[1]),
        definition_revision=int(row[2]),
        trigger_key=str(row[3]),
        trigger_type=str(row[4]),
        planned_at=str(row[5]),
        covered_from=None if row[6] is None else str(row[6]),
        covered_through=None if row[7] is None else str(row[7]),
        missed_count=int(row[8]),
        definition_snapshot=json.loads(str(row[9])),
        rerun_of=None if row[10] is None else str(row[10]),
        session_id=None if row[11] is None else str(row[11]),
        status=str(row[12]),
        started_at=None if row[13] is None else str(row[13]),
        finished_at=None if row[14] is None else str(row[14]),
        report=None if report is None else json.loads(str(report)),
        created_at=str(row[16]),
    )


def _load_definition(conn: sqlite3.Connection, task_id: str) -> DefinitionRow:
    row = load_definition(conn, task_id)
    if row is None:
        raise RuntimeError("自动任务定义写入后读取失败")
    return row


def insert_definition(
    conn: sqlite3.Connection,
    *,
    space_id: str,
    name: str,
    schedule: dict[str, Any],
    prompt: str,
    enabled: bool,
    schedule_effective_at: str,
    reconciled_through_at: str,
    next_due_at: str | None,
    created_at: str,
    model_id: str | None = None,
    expires_at: str | None = None,
    output_mode: str = "new_session",
    unattended: bool = True,
) -> DefinitionRow:
    task_id = new_id()
    conn.execute(
        "INSERT INTO business_automation_task_definition"
        " (id, space_id, name, schedule_json, revision, schedule_effective_at,"
        "  reconciled_through_at, next_due_at, once_consumed_at, prompt, enabled,"
        "  deleted_at, created_at, updated_at, model_id, expires_at, output_mode,"
        "  merged_session_id, unattended)"
        " VALUES (?, ?, ?, ?, 1, ?, ?, ?, NULL, ?, ?, NULL, ?, ?, ?, ?, ?, NULL, ?)",
        (
            task_id,
            space_id,
            name,
            json.dumps(schedule, ensure_ascii=False),
            schedule_effective_at,
            reconciled_through_at,
            next_due_at,
            prompt,
            1 if enabled else 0,
            created_at,
            created_at,
            model_id,
            expires_at,
            output_mode,
            1 if unattended else 0,
        ),
    )
    return _load_definition(conn, task_id)


def load_definition(conn: sqlite3.Connection, task_id: str) -> DefinitionRow | None:
    row = conn.execute(
        f"SELECT {_DEFINITION_COLUMNS} FROM business_automation_task_definition"
        " WHERE id=?",
        (task_id,),
    ).fetchone()
    return None if row is None else _definition(row)


def list_definitions(conn: sqlite3.Connection, *, deleted: bool) -> list[DefinitionRow]:
    """deleted=False 只返回非墓碑；deleted=True 只返回墓碑（已删除归档视图）。"""
    clause = "deleted_at IS NOT NULL" if deleted else "deleted_at IS NULL"
    rows = conn.execute(
        f"SELECT {_DEFINITION_COLUMNS} FROM business_automation_task_definition"
        f" WHERE {clause} ORDER BY created_at, id"
    ).fetchall()
    return [_definition(row) for row in rows]


def count_active_definitions(conn: sqlite3.Connection) -> int:
    (count,) = conn.execute(
        "SELECT COUNT(*) FROM business_automation_task_definition"
        " WHERE deleted_at IS NULL"
    ).fetchone() or (0,)
    return int(count)


def update_definition(
    conn: sqlite3.Connection,
    task_id: str,
    *,
    name: str,
    prompt: str,
    schedule: dict[str, Any],
    space_id: str,
    enabled: bool,
    revision: int,
    schedule_effective_at: str,
    reconciled_through_at: str,
    next_due_at: str | None,
    once_consumed_at: str | None,
    updated_at: str,
    model_id: str | None,
    expires_at: str | None,
    output_mode: str,
    merged_session_id: str | None,
    unattended: bool,
) -> DefinitionRow:
    conn.execute(
        "UPDATE business_automation_task_definition SET name=?, prompt=?,"
        " schedule_json=?, space_id=?, enabled=?, revision=?, schedule_effective_at=?,"
        " reconciled_through_at=?, next_due_at=?, once_consumed_at=?, updated_at=?,"
        " model_id=?, expires_at=?, output_mode=?, merged_session_id=?, unattended=?"
        " WHERE id=?",
        (
            name,
            prompt,
            json.dumps(schedule, ensure_ascii=False),
            space_id,
            1 if enabled else 0,
            revision,
            schedule_effective_at,
            reconciled_through_at,
            next_due_at,
            once_consumed_at,
            updated_at,
            model_id,
            expires_at,
            output_mode,
            merged_session_id,
            1 if unattended else 0,
            task_id,
        ),
    )
    return _load_definition(conn, task_id)


def tombstone_definition(
    conn: sqlite3.Connection, task_id: str, *, deleted_at: str, updated_at: str
) -> None:
    conn.execute(
        "UPDATE business_automation_task_definition SET deleted_at=?, updated_at=?"
        " WHERE id=? AND deleted_at IS NULL",
        (deleted_at, updated_at, task_id),
    )


def advance_watermark(
    conn: sqlite3.Connection,
    task_id: str,
    *,
    reconciled_through_at: str,
    next_due_at: str | None,
    once_consumed_at: str | None,
) -> None:
    conn.execute(
        "UPDATE business_automation_task_definition SET reconciled_through_at=?,"
        " next_due_at=?, once_consumed_at=? WHERE id=?",
        (reconciled_through_at, next_due_at, once_consumed_at, task_id),
    )


def insert_occurrence(
    conn: sqlite3.Connection,
    *,
    task_id: str,
    definition_revision: int,
    trigger_key: str,
    trigger_type: str,
    planned_at: str,
    status: str,
    snapshot: dict[str, Any],
    created_at: str,
    covered_from: str | None = None,
    covered_through: str | None = None,
    missed_count: int = 0,
    rerun_of: str | None = None,
) -> OccurrenceRow:
    occurrence_id = new_id()
    conn.execute(
        "INSERT INTO business_automation_task_occurrence"
        " (id, task_id, definition_revision, trigger_key, trigger_type, planned_at,"
        "  covered_from, covered_through, missed_count, definition_snapshot_json,"
        "  rerun_of, session_id, status, started_at, finished_at, report_json,"
        "  created_at)"
        " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, NULL, NULL, ?)",
        (
            occurrence_id,
            task_id,
            definition_revision,
            trigger_key,
            trigger_type,
            planned_at,
            covered_from,
            covered_through,
            missed_count,
            json.dumps(snapshot, ensure_ascii=False),
            rerun_of,
            status,
            created_at,
        ),
    )
    row = load_occurrence(conn, occurrence_id)
    if row is None:
        raise RuntimeError("执行记录写入后读取失败")
    return row


def load_occurrence(
    conn: sqlite3.Connection, occurrence_id: str
) -> OccurrenceRow | None:
    row = conn.execute(
        f"SELECT {_OCCURRENCE_COLUMNS} FROM business_automation_task_occurrence"
        " WHERE id=?",
        (occurrence_id,),
    ).fetchone()
    return None if row is None else _occurrence(row)


def find_occurrences_by_key(
    conn: sqlite3.Connection, trigger_key: str
) -> list[OccurrenceRow]:
    """按触发键跨任务查（补跑幂等键占用与崩溃重跑防重都靠它）。"""
    rows = conn.execute(
        f"SELECT {_OCCURRENCE_COLUMNS} FROM business_automation_task_occurrence"
        " WHERE trigger_key=? ORDER BY created_at, id",
        (trigger_key,),
    ).fetchall()
    return [_occurrence(row) for row in rows]


def occurrence_exists(
    conn: sqlite3.Connection, task_id: str, trigger_key: str
) -> bool:
    """同任务同触发键是否已登记（唯一约束按任务维度，崩溃重跑防重须带 task_id）。"""
    row = conn.execute(
        "SELECT 1 FROM business_automation_task_occurrence"
        " WHERE task_id=? AND trigger_key=? LIMIT 1",
        (task_id, trigger_key),
    ).fetchone()
    return row is not None


def scheduled_points(
    conn: sqlite3.Connection, task_id: str, revision: int
) -> set[str]:
    rows = conn.execute(
        "SELECT planned_at FROM business_automation_task_occurrence"
        " WHERE task_id=? AND definition_revision=? AND trigger_type='scheduled'",
        (task_id, revision),
    ).fetchall()
    return {str(row[0]) for row in rows}


def missed_intervals(
    conn: sqlite3.Connection, task_id: str
) -> list[tuple[str, str]]:
    rows = conn.execute(
        "SELECT covered_from, covered_through FROM business_automation_task_occurrence"
        " WHERE task_id=? AND status='missed'"
        "   AND covered_from IS NOT NULL AND covered_through IS NOT NULL",
        (task_id,),
    ).fetchall()
    return [(str(row[0]), str(row[1])) for row in rows]
