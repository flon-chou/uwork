"""自动任务定义域编排（§10.2／§10.6／§10.10）：创建、编辑、启停、墓碑与补跑。

T1 不触发执行：只落定义与补跑 occurrence，不注册计时器、不建会话。
"""

from __future__ import annotations

import sqlite3
from collections.abc import Callable
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from uwork_kernel.automation import reconcile as reconciliation
from uwork_kernel.automation import records, store
from uwork_kernel.automation.errors import (
    AUTOMATION_MODEL_INVALID,
    AUTOMATION_RERUN_CONFLICT,
    AUTOMATION_SPACE_REQUIRED,
    AUTOMATION_TASK_INVALID,
    AUTOMATION_TASK_LIMIT_REACHED,
    AUTOMATION_TASK_NOT_FOUND,
    AutomationError,
)
from uwork_kernel.automation.schedule import (
    iso_utc,
    next_due_moment,
    normalize_schedule,
)
from uwork_kernel.automation.store import DefinitionRow, OccurrenceRow
from uwork_kernel.automation.validation import (
    NAME_MAX,
    PROMPT_MAX,
    clean_model_id,
    clean_output_mode,
    expires_moment,
    normalize_expires,
    require_text,
)
from uwork_kernel.automation.validation import (
    clean_unattended as unattended_flag,
)
from uwork_kernel.platform.audit import AuditWriter
from uwork_kernel.platform.db import connect_db, tx_db

TASK_LIMIT = 64
SOURCES = ("blank", "template", "conversation")
CREATED_EVENT = "automation.task_created"
DELETED_EVENT = "automation.task_deleted"

SpaceOwner = Callable[[str], tuple[str, str] | None]
ModelChecker = Callable[[str], bool | None]

# 编辑请求里「未提供」与「显式置空」必须可区分（model_id/expires_at 置空＝清除）
UNSET: Any = object()



def _next_due(
    schedule: dict[str, Any],
    effective_at: datetime,
    after: datetime,
    *,
    consumed: bool,
    enabled: bool,
    expires_at: datetime | None = None,
) -> str | None:
    if consumed or not enabled:
        return None
    moment = next_due_moment(schedule, effective_at, after)
    if moment is None:
        return None
    if expires_at is not None and moment >= expires_at:
        return None
    return iso_utc(moment)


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

    def __init__(
        self,
        account_dir: Path,
        space_owner: SpaceOwner,
        model_checker: ModelChecker | None = None,
        *,
        on_changed: Callable[[], None] | None = None,
    ) -> None:
        self._db_path = account_dir / "platform.db"
        self._space_owner = space_owner
        # 返回 None 表示目录快照尚未加载（不判），False 表示明确不存在/不可用
        self._model_checker = model_checker
        self._audit = AuditWriter()
        self._on_changed = on_changed

    def set_on_changed(self, callback: Callable[[], None] | None) -> None:
        """调度器就绪后注入变更唤醒（创建/编辑/删除/补跑后立即重算计时与队列）。"""
        self._on_changed = callback

    def _notify_changed(self) -> None:
        if self._on_changed is None:
            return
        try:
            self._on_changed()
        except Exception:
            return  # 唤醒失败由调度周期兜底，不影响定义写入结果

    def _require_model(self, model_id: str | None) -> None:
        if model_id is None or self._model_checker is None:
            return
        if self._model_checker(model_id) is False:
            raise AutomationError(AUTOMATION_MODEL_INVALID, "所选模型不存在或不可用")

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
        model_id: object = None,
        expires_at: object = None,
        output_mode: object = "new_session",
        unattended: object = True,
    ) -> DefinitionRow:
        clean_name = require_text(name, "任务名称", NAME_MAX)
        clean_prompt = require_text(prompt, "任务指令", PROMPT_MAX)
        if source not in SOURCES:
            raise AutomationError(AUTOMATION_TASK_INVALID, "创建来源无效")
        now = datetime.now(UTC)
        clean_model = clean_model_id(model_id)
        self._require_model(clean_model)
        clean_expires = normalize_expires(expires_at, now)
        clean_mode = clean_output_mode(output_mode)
        clean_unattended = unattended_flag(unattended)
        normalized = normalize_schedule(schedule)
        clean_space = self._require_space(space_id)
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
                    normalized,
                    now,
                    now,
                    consumed=False,
                    enabled=bool(enabled),
                    expires_at=expires_moment(clean_expires),
                ),
                created_at=moment,
                model_id=clean_model,
                expires_at=clean_expires,
                output_mode=clean_mode,
                unattended=clean_unattended,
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
        self._notify_changed()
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
        model_id: object = UNSET,
        expires_at: object = UNSET,
        output_mode: object = UNSET,
        unattended: object = UNSET,
    ) -> DefinitionRow:
        if (
            name is None
            and prompt is None
            and schedule is None
            and space_id is None
            and enabled is None
            and model_id is UNSET
            and expires_at is UNSET
            and output_mode is UNSET
            and unattended is UNSET
        ):
            raise AutomationError(AUTOMATION_TASK_INVALID, "须至少修改一项")
        clean_name = None if name is None else require_text(name, "任务名称", NAME_MAX)
        clean_prompt = None if prompt is None else require_text(prompt, "任务指令", PROMPT_MAX)
        clean_space = None if space_id is None else self._require_space(space_id)
        now = datetime.now(UTC)
        model_provided = model_id is not UNSET
        expires_provided = expires_at is not UNSET
        mode_provided = output_mode is not UNSET
        unattended_provided = unattended is not UNSET
        clean_model = clean_model_id(model_id) if model_provided else None
        if model_provided:
            self._require_model(clean_model)
        clean_expires = normalize_expires(expires_at, now) if expires_provided else None
        clean_mode = clean_output_mode(output_mode) if mode_provided else None
        clean_unattended = unattended_flag(unattended) if unattended_provided else None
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
            target_space = current.space_id if clean_space is None else clean_space
            space_changed = clean_space is not None and clean_space != current.space_id
            target_model = current.model_id if not model_provided else clean_model
            target_expires = current.expires_at if not expires_provided else clean_expires
            target_mode = current.output_mode if not mode_provided else str(clean_mode)
            target_unattended = (
                current.unattended if not unattended_provided else bool(clean_unattended)
            )
            # 合并输出绑定的任务会话随空间变更或改回独立输出作废（§10.2）
            merged_session_id = current.merged_session_id
            if target_mode != "merged" or space_changed:
                merged_session_id = None
            updated = store.update_definition(
                conn,
                task_id,
                name=current.name if clean_name is None else clean_name,
                prompt=current.prompt if clean_prompt is None else clean_prompt,
                schedule=target_schedule,
                space_id=target_space,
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
                    expires_at=expires_moment(target_expires),
                ),
                once_consumed_at=once_consumed_at,
                updated_at=moment,
                model_id=target_model,
                expires_at=target_expires,
                output_mode=target_mode,
                merged_session_id=merged_session_id,
                unattended=target_unattended,
            )
        self._notify_changed()
        return updated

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
        self._notify_changed()

    def list_tasks(self, *, include_deleted: bool = False) -> list[DefinitionRow]:
        with connect_db(self._db_path) as conn:
            return store.list_definitions(conn, deleted=include_deleted)

    def list_occurrences(
        self,
        *,
        task_id: str | None = None,
        status: str | None = None,
        limit: int = 50,
        before: str | None = None,
    ) -> tuple[list[OccurrenceRow], int, str | None]:
        with connect_db(self._db_path) as conn:
            return records.list_occurrences(
                conn, task_id=task_id, status=status, limit=limit, before=before
            )

    def rerun(
        self, task_id: str, *, occurrence_id: object, idempotency_id: object
    ) -> OccurrenceRow:
        trigger_key = f"manual:{require_text(idempotency_id, '补跑标识')}"
        target_id = require_text(occurrence_id, "执行记录标识")
        moment = iso_utc(datetime.now(UTC))
        with tx_db(self._db_path) as conn:
            current = _require_task(conn, task_id)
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
            created = store.insert_occurrence(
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
            view = replace(created, task_name=current.name, task_deleted=False)
        self._notify_changed()
        return view
