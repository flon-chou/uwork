"""到点触发与水位推进（§10.6）。

计时信号只作到点提示：触发时重新读取定义与持久化水位，在同事务内核验启用、
到期、once 消费与已覆盖区间，写 scheduled occurrence(pending) 并推进水位与
next_due_at。超过容忍窗口的迟到触发按启动对账口径登记 missed，不启动模型。
"""

from __future__ import annotations

import sqlite3
from datetime import datetime, timedelta

from uwork_kernel.automation import reconcile as reconciliation
from uwork_kernel.automation import store
from uwork_kernel.automation.reconcile import _snapshot
from uwork_kernel.automation.schedule import iso_utc, next_due_moment, parse_moment
from uwork_kernel.automation.store import DefinitionRow, OccurrenceRow

# 正常调度抖动（事件循环/线程唤醒）远小于该窗口；超过即视为休眠或进程停滞，
# 按「错过不自动补跑」只登记 missed，不启动模型（§10.6）。
ON_TIME_GRACE_SECONDS = 30.0
_MICROSECOND = timedelta(microseconds=1)


def _effective_at(definition: DefinitionRow) -> datetime:
    return parse_moment(definition.schedule_effective_at)


def _next_due_after(definition: DefinitionRow, moment: datetime) -> str | None:
    due = next_due_moment(definition.schedule, _effective_at(definition), moment)
    if due is None:
        return None
    expires = parse_moment(definition.expires_at) if definition.expires_at else None
    if expires is not None and due >= expires:
        return None
    return iso_utc(due)


def _is_due_point(definition: DefinitionRow, point: datetime) -> bool:
    """point 是否为当前计划的应触发点（用 APScheduler 触发器核验，不自研时间解析）。"""
    candidate = next_due_moment(
        definition.schedule, _effective_at(definition), point - _MICROSECOND
    )
    return candidate == point


def _covered_by_missed(conn: sqlite3.Connection, task_id: str, point: datetime) -> bool:
    return any(
        parse_moment(start) <= point <= parse_moment(end)
        for start, end in store.missed_intervals(conn, task_id)
    )


def trigger_due(
    conn: sqlite3.Connection,
    definition: DefinitionRow,
    *,
    planned_at: datetime,
    now: datetime,
) -> OccurrenceRow | None:
    """到点信号处理入口；返回新登记的 pending occurrence，无动作返回 None。

    调用方须已在写事务内（建议 BEGIN IMMEDIATE 串行化触发与水位推进）。
    """
    if definition.deleted_at is not None:
        return None
    if not definition.enabled:
        reconciliation.reconcile(conn, definition, now=now)
        return None
    if definition.schedule.get("type") == "once" and definition.once_consumed_at is not None:
        reconciliation.reconcile(conn, definition, now=now)
        return None
    watermark = parse_moment(definition.reconciled_through_at)
    if planned_at <= watermark:
        # 已被水位覆盖的迟到触发：不创建 pending，但把水位与 next_due 收口到当前
        reconciliation.reconcile(conn, definition, now=now)
        return None
    if now - planned_at > timedelta(seconds=ON_TIME_GRACE_SECONDS):
        reconciliation.reconcile(conn, definition, now=now)
        return None
    expires = parse_moment(definition.expires_at) if definition.expires_at else None
    if expires is not None and (planned_at >= expires or now >= expires):
        reconciliation.reconcile(conn, definition, now=now)
        return None
    if not _is_due_point(definition, planned_at):
        # 计划已变（旧 revision 的计时信号）：按对账收口水位并重算 next_due，避免旧点复发
        reconciliation.reconcile(conn, definition, now=now)
        return None
    key = f"scheduled:{definition.revision}:{iso_utc(planned_at)}"
    if _covered_by_missed(conn, definition.id, planned_at) or store.occurrence_exists(
        conn, definition.id, key
    ):
        # 已覆盖或同键已登记：不重复创建 pending，水位推进交给对账收口
        reconciliation.reconcile(conn, definition, now=now)
        return None
    if planned_at - watermark > _MICROSECOND:
        # 乱序触发先补齐前面的遗漏点（(watermark, planned_at) 内），再登记本点
        reconciliation.reconcile(conn, definition, now=planned_at - _MICROSECOND)
    created_at = iso_utc(now)
    occurrence = store.insert_occurrence(
        conn,
        task_id=definition.id,
        definition_revision=definition.revision,
        trigger_key=key,
        trigger_type="scheduled",
        planned_at=iso_utc(planned_at),
        status="pending",
        snapshot=_snapshot(definition),
        created_at=created_at,
    )
    consumed: str | None
    next_due: str | None
    if definition.schedule.get("type") == "once":
        consumed = created_at
        next_due = None
    else:
        consumed = definition.once_consumed_at
        next_due = _next_due_after(definition, planned_at)
    store.advance_watermark(
        conn,
        definition.id,
        reconciled_through_at=iso_utc(planned_at),
        next_due_at=next_due,
        once_consumed_at=consumed,
    )
    return occurrence
