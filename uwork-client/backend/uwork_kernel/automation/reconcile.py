"""水位对账与 missed 合并登记（§10.6）。

T1 只提供函数：定义变更时由 service 调用；计时器注册与启动对账接线属 T2。
调用方须已在写事务内，本模块只写不提交。
"""

from __future__ import annotations

import sqlite3
from datetime import datetime
from typing import Any

from uwork_kernel.automation import store
from uwork_kernel.automation.runs import calendar_runs, interval_runs
from uwork_kernel.automation.schedule import (
    due_points,
    iso_utc,
    next_due_moment,
    parse_moment,
)
from uwork_kernel.automation.store import DefinitionRow


def _snapshot(definition: DefinitionRow) -> dict[str, Any]:
    """occurrence 定义快照（仅本地）：改定义或墓碑后历史仍按当时口径可查。"""
    return {
        "name": definition.name,
        "prompt": definition.prompt,
        "schedule": definition.schedule,
        "space_id": definition.space_id,
        "model_id": definition.model_id,
        "expires_at": definition.expires_at,
        "output_mode": definition.output_mode,
        "unattended": definition.unattended,
    }


def _next_due(
    definition: DefinitionRow,
    effective_at: datetime,
    now: datetime,
    once_consumed_at: str | None,
) -> str | None:
    if once_consumed_at is not None or not definition.enabled:
        return None
    moment = next_due_moment(definition.schedule, effective_at, now)
    if moment is None:
        return None
    if definition.expires_at is not None and moment >= parse_moment(definition.expires_at):
        return None
    return iso_utc(moment)


def reconcile(
    conn: sqlite3.Connection, definition: DefinitionRow, *, now: datetime
) -> str | None:
    """把 (reconciled_through_at, now] 的应触发点补齐为 missed 并推进水位。

    停用区间只推进水位、不登记 missed；once 产生 missed 或已被 scheduled 覆盖后
    写 once_consumed_at 且 next_due_at=NULL；水位单调不倒退；同键重跑不重复补记。
    返回对账后的 once 消费时刻（未消费为 None），供定义变更沿用。
    """
    watermark = parse_moment(definition.reconciled_through_at)
    if now <= watermark:
        return definition.once_consumed_at
    # 到期后不再登记任何发生：窗口上界截断到 expires_at（§10.2/§10.6）
    window_end = now
    if definition.expires_at is not None:
        expires = parse_moment(definition.expires_at)
        if expires < window_end:
            window_end = expires
    effective_at = parse_moment(definition.schedule_effective_at)
    scheduled = {
        parse_moment(point)
        for point in store.scheduled_points(conn, definition.id, definition.revision)
    }
    intervals = [
        (parse_moment(start), parse_moment(end))
        for start, end in store.missed_intervals(conn, definition.id)
    ]
    runs: list[tuple[datetime, datetime, int]] = []
    covered_by_scheduled = False
    if definition.enabled and window_end > watermark:
        kind = definition.schedule.get("type")
        if kind in ("interval", "calendar"):
            excluded: list[tuple[datetime, datetime]] = [
                *intervals,
                *((point, point) for point in scheduled),
            ]
            runs = (
                interval_runs(
                    definition.schedule, effective_at, watermark, window_end, excluded
                )
                if kind == "interval"
                else calendar_runs(
                    definition.schedule, effective_at, watermark, window_end, excluded
                )
            )
        else:
            current: tuple[datetime, datetime, int] | None = None
            for point in due_points(
                definition.schedule, effective_at, watermark, window_end
            ):
                if point in scheduled:
                    covered_by_scheduled = True
                elif not any(start <= point <= end for start, end in intervals):
                    if current is None:
                        current = (point, point, 1)
                    else:
                        current = (current[0], point, current[2] + 1)
                    continue
                if current is not None:
                    runs.append(current)
                    current = None
            if current is not None:
                runs.append(current)
    created_at = iso_utc(now)
    for start, end, count in runs:
        key = f"missed:{definition.revision}:{iso_utc(start)}:{iso_utc(end)}"
        if store.occurrence_exists(conn, definition.id, key):
            continue  # 崩溃重跑：同任务同键已登记，不重复补记
        store.insert_occurrence(
            conn,
            task_id=definition.id,
            definition_revision=definition.revision,
            trigger_key=key,
            trigger_type="reconciliation",
            # 计划时刻取最近一次错过点，错过区间由 covered_from/covered_through 表达
            planned_at=iso_utc(end),
            status="missed",
            snapshot=_snapshot(definition),
            created_at=created_at,
            covered_from=iso_utc(start),
            covered_through=iso_utc(end),
            missed_count=count,
        )
    once_consumed_at = definition.once_consumed_at
    if (
        definition.schedule.get("type") == "once"
        and once_consumed_at is None
        and (runs or covered_by_scheduled)
    ):
        once_consumed_at = created_at
    store.advance_watermark(
        conn,
        definition.id,
        reconciled_through_at=created_at,
        next_due_at=_next_due(definition, effective_at, now, once_consumed_at),
        once_consumed_at=once_consumed_at,
    )
    return once_consumed_at
