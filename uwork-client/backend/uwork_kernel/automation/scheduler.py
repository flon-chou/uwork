"""定时任务调度循环（§10.1／§10.6）：uwork 自持计时，官方 SchedulerManager 不承载。

计时只作到点信号：每轮从本地定义与水位算 next_due_at（APScheduler 触发器），
到点调用 trigger_due 与水位同事务登记 occurrence；启动时先恢复残留 running 并
对账错过点（只登记 missed），再驱动执行器消费 pending。周期上限兜住系统休眠
唤醒后的时钟跳变（迟到触发按 missed 对账，不启动模型）。
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from uwork_kernel.automation import reconcile as reconciliation
from uwork_kernel.automation import report, store, transitions, trigger
from uwork_kernel.automation.schedule import iso_utc, next_due_moment, parse_moment
from uwork_kernel.automation.store import DefinitionRow, OccurrenceRow, load_definition
from uwork_kernel.platform.audit import AuditWriter
from uwork_kernel.platform.db import connect_db, tx_db
from uwork_kernel.platform.safe_log import safe_error_name
from uwork_kernel.turn.inflight import foreign_live_owner
from uwork_kernel.turn.store import PendingReplyStore

logger = logging.getLogger(__name__)
RUN_EVENT = "automation.task_run"
MAX_IDLE_SLEEP_SECONDS = 30.0
_MIN_DELAY_SECONDS = 0.05


class AutomationScheduler:
    """自持调度薄编排：启动恢复/对账 → 计时期望点 → 触发登记 → 驱动执行器。"""

    def __init__(
        self,
        account_dir: Path,
        executor: Any,
        *,
        audit: AuditWriter | None = None,
        clock: Callable[[], datetime] | None = None,
        max_sleep: float = MAX_IDLE_SLEEP_SECONDS,
    ) -> None:
        self._db_path = account_dir / "platform.db"
        self._executor = executor
        self._audit = audit or AuditWriter()
        self._clock = clock or (lambda: datetime.now(UTC))
        self._max_sleep = max_sleep
        self._wake = asyncio.Event()
        self._task: asyncio.Task[None] | None = None
        self._stopped = True

    async def start(self) -> None:
        self._stopped = False
        now = self._now_dt()
        self.recover_running(now)
        self.reconcile_definitions(now)
        await self._executor.start()
        self._task = asyncio.create_task(self._loop())

    async def stop(self) -> None:
        self._stopped = True
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        await self._executor.stop()

    def kick(self) -> None:
        """API 变更或手动补跑后立即重算计时与队列（不等待周期醒来）。"""
        self._wake.set()

    def recover_running(self, now: datetime) -> int:
        """重启发现 running 且无存活执行会话 → failed（中断，不自动重跑）。"""
        finished_at = iso_utc(now)
        pending = PendingReplyStore(self._db_path)
        with connect_db(self._db_path) as conn:
            running = transitions.list_running(conn)
        recovered = 0
        for occurrence in running:
            if _still_executing(occurrence, pending):
                continue  # 会话仍由存活内核进程的在途轮占着：不抢占
            report_json = report.build_report(
                status="failed",
                occurrence=occurrence,
                started_at=occurrence.started_at,
                finished_at=finished_at,
                failure_reason=report.FAILURE_INTERRUPTED,
            )
            with tx_db(self._db_path) as conn:
                conn.execute("BEGIN IMMEDIATE")
                changed = transitions.finish_running(
                    conn,
                    occurrence.id,
                    status="failed",
                    finished_at=finished_at,
                    report=report_json,
                )
                if changed:
                    self._audit.append(
                        conn, RUN_EVENT, self._audit_payload(occurrence, "failed", 0)
                    )
                    recovered += 1
        if recovered:
            logger.info("automation.recovered_interrupted count=%s", recovered)
        return recovered

    def reconcile_definitions(self, now: datetime) -> int:
        """启动/重注册前按水位补齐 (reconciled_through_at, now] 的 missed 并重算 next_due。"""
        with connect_db(self._db_path) as conn:
            definitions = store.list_definitions(conn, deleted=False)
        reconciled = 0
        for definition in definitions:
            with tx_db(self._db_path) as conn:
                conn.execute("BEGIN IMMEDIATE")
                current = load_definition(conn, definition.id)
                if current is None or current.deleted_at is not None:
                    continue
                reconciliation.reconcile(conn, current, now=now)
                reconciled += 1
        return reconciled

    async def tick(self, now: datetime | None = None) -> int:
        """处理所有 next_due_at 已到的任务；返回新登记 pending 的数量。"""
        current = now or self._now_dt()
        with connect_db(self._db_path) as conn:
            definitions = store.list_definitions(conn, deleted=False)
        fired = 0
        for definition in definitions:
            if not definition.enabled:
                continue
            due = self._due_moment(definition)
            if due is None or due > current:
                continue
            with tx_db(self._db_path) as conn:
                conn.execute("BEGIN IMMEDIATE")
                latest = load_definition(conn, definition.id)
                if latest is None or latest.deleted_at is not None or not latest.enabled:
                    continue
                occurrence = trigger.trigger_due(
                    conn, latest, planned_at=due, now=current
                )
                if occurrence is not None:
                    fired += 1
        if fired:
            self._executor.kick()
        return fired

    async def _loop(self) -> None:
        while not self._stopped:
            self._wake.clear()
            try:
                await self.tick()
            except Exception as exc:
                logger.warning("automation.tick_failed error=%s", safe_error_name(exc))
            try:
                self._executor.kick()
            except Exception:
                pass
            try:
                await asyncio.wait_for(self._wake.wait(), timeout=self._sleep_delay())
            except TimeoutError:
                pass

    @staticmethod
    def _due_moment(definition: DefinitionRow) -> datetime | None:
        if definition.next_due_at is not None:
            return parse_moment(definition.next_due_at)
        if definition.once_consumed_at is not None:
            return None
        # next_due_at 只是加速位置：缺失时按水位与定义重算，不只扫 pending
        watermark = parse_moment(definition.reconciled_through_at)
        due = next_due_moment(
            definition.schedule,
            parse_moment(definition.schedule_effective_at),
            watermark,
        )
        if due is None:
            return None
        if definition.expires_at is not None and due >= parse_moment(definition.expires_at):
            return None
        return due

    def _sleep_delay(self) -> float:
        now = self._now_dt()
        with connect_db(self._db_path) as conn:
            definitions = store.list_definitions(conn, deleted=False)
        waits: list[float] = []
        for definition in definitions:
            if not definition.enabled:
                continue
            due = self._due_moment(definition)
            if due is not None:
                waits.append(max(0.0, (due - now).total_seconds()))
        if not waits:
            return self._max_sleep
        return min(self._max_sleep, max(_MIN_DELAY_SECONDS, min(waits)))

    def _audit_payload(
        self, occurrence: Any, status: str, credits: int | float
    ) -> dict[str, object]:
        snapshot = occurrence.definition_snapshot
        return {
            "task_id": occurrence.task_id,
            "occurrence_id": occurrence.id,
            "name": str(snapshot.get("name") or ""),
            "space_id": str(snapshot.get("space_id") or ""),
            "trigger_type": occurrence.trigger_type,
            "status": status,
            "credits_consumed": credits,
        }

    def _now_dt(self) -> datetime:
        moment = self._clock()
        return moment.astimezone(UTC) if moment.tzinfo else moment.replace(tzinfo=UTC)


def _still_executing(occurrence: OccurrenceRow, pending: PendingReplyStore) -> bool:
    """执行会话是否仍由另一存活内核进程跑着（§10.6 无存活执行会话才置 failed）。"""
    if not occurrence.session_id:
        return False
    record = pending.latest_for_session(occurrence.session_id)
    if record is None or record.run_state in ("terminal", "admission_rejected"):
        return False
    return foreign_live_owner(record)
