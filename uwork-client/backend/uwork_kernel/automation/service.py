"""自动任务定义域编排（§10.2／§10.6／§10.10）：创建、编辑、启停、墓碑与补跑。

T1 不触发执行：只落定义与补跑 occurrence，不注册计时器、不建会话。
"""

from __future__ import annotations

import sqlite3
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from uwork_kernel.automation import reconcile as reconciliation
from uwork_kernel.automation import store
from uwork_kernel.automation.errors import (
    AUTOMATION_RERUN_CONFLICT,
    AUTOMATION_SPACE_REQUIRED,
    AUTOMATION_TASK_INVALID,
    AUTOMATION_TASK_LIMIT_REACHED,
    AUTOMATION_TASK_NOT_FOUND,
    AutomationError,
)
from uwork_kernel.automation.schedule import iso_utc, next_due_moment, normalize_schedule
from uwork_kernel.automation.store import DefinitionRow, OccurrenceRow
from uwork_kernel.platform.audit import AuditWriter
from uwork_kernel.platform.db import connect_db, tx_db

TASK_LIMIT = 64
SOURCES = ("blank", "template", "conversation")
CREATED_EVENT = "automation.task_created"
DELETED_EVENT = "automation.task_deleted"
OCCURRENCE_PAGE_MAX = 200

SpaceOwner = Callable[[str], tuple[str, str] | None]


def _require_text(value: object, label: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise AutomationError(AUTOMATION_TASK_INVALID, f"{label}不能为空")
    return value.strip()


def _next_due(
    schedule: dict[str, Any],
    effective_at: datetime,
    after: datetime,
    *,
    consumed: bool,
    enabled: bool,
) -> str | None:
    if consumed or not enabled:
        return None
    moment = next_due_moment(schedule, effective_at, after)
    return None if moment is None else iso_utc(moment)


def _require_task(conn: sqlite3.Connection, task_id: str) -> DefinitionRow:
    row = store.load_definition(conn, task_id)
    if row is None or row.deleted_at is not None:
        raise AutomationError(AUTOMATION_TASK_NOT_FOUND, "定时任务不存在")
    return row


def _schedule_change(
    schedule: object, current: dict[str, Any], now: datetime
) -> dict[str, Any] | None:
    """编辑的计划变更；与原样回传的既有计划相同则不视为变更。

    已过点的单次任务只改名称时客户端会原样回传原计划，先结构规范化再比较，
    相同就不重跑「单次执行时间必须晚于当前时刻」校验（§10.6 改名不重触）。
    """
    if schedule is None:
        return None
    candidate = normalize_schedule(schedule, now=now, check_future_once=False)
    if candidate == current:
        return None
    return normalize_schedule(schedule, now=now)


class AutomationService:
    """定义域编排；空间归属由调用方注入（装配层传 spaces_manager.space_owner）。"""

    def __init__(self, account_dir: Path, space_owner: SpaceOwner) -> None:
        self._db_path = account_dir / "platform.db"
        self._space_owner = space_owner
        self._audit = AuditWriter()

    def _require_space(self, space_id: object) -> str:
        if not isinstance(space_id, str) or not space_id.strip():
            raise AutomationError(AUTOMATION_SPACE_REQUIRED, "请选择工作空间")
        clean = space_id.strip()
        if self._space_owner(clean) is None:
            raise AutomationError(AUTOMATION_SPACE_REQUIRED, "工作空间不存在或不可用")
        return clean

    def create_task(
        self,
        *,
        name: object,
        prompt: object,
        schedule: object,
        space_id: object,
        enabled: bool = True,
        source: str = "blank",
    ) -> DefinitionRow:
        clean_name = _require_text(name, "任务名称")
        clean_prompt = _require_text(prompt, "任务指令")
        if source not in SOURCES:
            raise AutomationError(AUTOMATION_TASK_INVALID, "创建来源无效")
        normalized = normalize_schedule(schedule)
        clean_space = self._require_space(space_id)
        now = datetime.now(UTC)
        moment = iso_utc(now)
        with tx_db(self._db_path) as conn:
            if store.count_active_definitions(conn) >= TASK_LIMIT:
                raise AutomationError(
                    AUTOMATION_TASK_LIMIT_REACHED,
                    f"定时任务已达上限 {TASK_LIMIT} 个，请先删除不用的任务",
                )
            row = store.insert_definition(
                conn,
                space_id=clean_space,
                name=clean_name,
                schedule=normalized,
                prompt=clean_prompt,
                enabled=bool(enabled),
                schedule_effective_at=moment,
                reconciled_through_at=moment,
                next_due_at=_next_due(
                    normalized, now, now, consumed=False, enabled=bool(enabled)
                ),
                created_at=moment,
            )
            # 审计只记元数据：不含指令正文与输出正文（REQ-QUALITY-04）
            self._audit.append(
                conn,
                CREATED_EVENT,
                {
                    "task_id": row.id,
                    "name": row.name,
                    "space_id": row.space_id,
                    "source": source,
                    "revision": row.revision,
                },
            )
        return row

    def update_task(
        self,
        task_id: str,
        *,
        name: object = None,
        prompt: object = None,
        schedule: object = None,
        space_id: object = None,
        enabled: bool | None = None,
    ) -> DefinitionRow:
        if (
            name is None
            and prompt is None
            and schedule is None
            and space_id is None
            and enabled is None
        ):
            raise AutomationError(AUTOMATION_TASK_INVALID, "须至少修改一项")
        clean_name = None if name is None else _require_text(name, "任务名称")
        clean_prompt = None if prompt is None else _require_text(prompt, "任务指令")
        clean_space = None if space_id is None else self._require_space(space_id)
        now = datetime.now(UTC)
        moment = iso_utc(now)
        with tx_db(self._db_path) as conn:
            current = _require_task(conn, task_id)
            new_schedule = _schedule_change(schedule, current.schedule, now)
            # 先按旧 revision 对账至变更时刻，再落新 revision（§10.6）
            consumed = reconciliation.reconcile(conn, current, now=now)
            target_schedule = current.schedule if new_schedule is None else new_schedule
            schedule_changed = new_schedule is not None and new_schedule != current.schedule
            # 只有明确改运行时间才重置 once 消费态；改名称等不重触（§10.6）
            once_consumed_at = None if schedule_changed else consumed
            new_enabled = current.enabled if enabled is None else bool(enabled)
            return store.update_definition(
                conn,
                task_id,
                name=current.name if clean_name is None else clean_name,
                prompt=current.prompt if clean_prompt is None else clean_prompt,
                schedule=target_schedule,
                space_id=current.space_id if clean_space is None else clean_space,
                enabled=new_enabled,
                revision=current.revision + 1,
                schedule_effective_at=moment,
                reconciled_through_at=moment,
                next_due_at=_next_due(
                    target_schedule,
                    now,
                    now,
                    consumed=once_consumed_at is not None,
                    enabled=new_enabled,
                ),
                once_consumed_at=once_consumed_at,
                updated_at=moment,
            )

    def delete_task(self, task_id: str, *, confirm: object) -> None:
        if confirm is not True:
            raise AutomationError(AUTOMATION_TASK_INVALID, "删除定时任务需二次确认")
        moment = iso_utc(datetime.now(UTC))
        with tx_db(self._db_path) as conn:
            current = _require_task(conn, task_id)
            store.tombstone_definition(
                conn, task_id, deleted_at=moment, updated_at=moment
            )
            self._audit.append(
                conn,
                DELETED_EVENT,
                {
                    "task_id": current.id,
                    "name": current.name,
                    "space_id": current.space_id,
                },
            )

    def list_tasks(self, *, include_deleted: bool = False) -> list[DefinitionRow]:
        with connect_db(self._db_path) as conn:
            return store.list_definitions(conn, deleted=include_deleted)

    def list_occurrences(
        self, task_id: str, *, limit: int = 50, offset: int = 0
    ) -> tuple[list[OccurrenceRow], int]:
        with connect_db(self._db_path) as conn:
            if store.load_definition(conn, task_id) is None:
                raise AutomationError(AUTOMATION_TASK_NOT_FOUND, "定时任务不存在")
            rows = store.list_occurrences(
                conn,
                task_id,
                limit=max(1, min(int(limit), OCCURRENCE_PAGE_MAX)),
                offset=max(0, int(offset)),
            )
            return rows, store.count_occurrences(conn, task_id)

    def rerun(
        self, task_id: str, *, occurrence_id: object, idempotency_id: object
    ) -> OccurrenceRow:
        trigger_key = f"manual:{_require_text(idempotency_id, '补跑标识')}"
        target_id = _require_text(occurrence_id, "执行记录标识")
        moment = iso_utc(datetime.now(UTC))
        with tx_db(self._db_path) as conn:
            _require_task(conn, task_id)
            target = store.load_occurrence(conn, target_id)
            if target is None or target.task_id != task_id:
                raise AutomationError(AUTOMATION_TASK_NOT_FOUND, "执行记录不存在")
            existing = store.find_occurrences_by_key(conn, trigger_key)
            for row in existing:
                if row.task_id == task_id and row.rerun_of == target_id:
                    return row  # 同一意图重复点击：返回既有记录，至多创建一次
            if existing:
                raise AutomationError(
                    AUTOMATION_RERUN_CONFLICT, "该补跑标识已被其他任务或执行记录占用"
                )
            if target.status != "missed":
                raise AutomationError(
                    AUTOMATION_RERUN_CONFLICT, "只有已错过的执行记录可以补跑"
                )
            return store.insert_occurrence(
                conn,
                task_id=task_id,
                definition_revision=target.definition_revision,
                trigger_key=trigger_key,
                trigger_type="manual",
                planned_at=moment,
                status="pending",
                # 补跑沿用原 missed 的定义快照，不复活终态行（§10.6）
                snapshot=target.definition_snapshot,
                created_at=moment,
                rerun_of=target_id,
            )
