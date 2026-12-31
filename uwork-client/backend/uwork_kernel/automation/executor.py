"""发生执行器：空间执行锁、待办队列与结果落库（§10.3／§10.4／§10.7）。

同一空间同时至多一个自动任务运行（进程内锁）；后到者保持 pending 排队，锁释放
后按 planned_at 顺序继续。终态写 occurrence 与审计事件同事务落库。
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from uwork_kernel.automation import report, transitions
from uwork_kernel.automation.runner import OccurrenceRunner, RunOutcome
from uwork_kernel.automation.store import DefinitionRow, OccurrenceRow, load_definition
from uwork_kernel.platform.audit import AuditWriter
from uwork_kernel.platform.db import connect_db, tx_db
from uwork_kernel.platform.safe_log import safe_error_name

logger = logging.getLogger(__name__)
RUN_EVENT = "automation.task_run"
IDLE_WAIT_SECONDS = 5.0


class OccurrenceExecutor:
    """待办队列调度与单次执行生命周期（不新建执行引擎，执行交 OccurrenceRunner）。"""

    def __init__(
        self,
        account_dir: Path,
        runner: OccurrenceRunner | Any,
        *,
        audit: AuditWriter | None = None,
        clock: Callable[[], datetime] | None = None,
        idle_wait: float = IDLE_WAIT_SECONDS,
    ) -> None:
        self._db_path = account_dir / "platform.db"
        self._runner = runner
        self._audit = audit or AuditWriter()
        self._clock = clock or (lambda: datetime.now(UTC))
        self._idle_wait = idle_wait
        self._locked: set[str] = set()
        self._tasks: dict[str, asyncio.Task[None]] = {}
        self._wake = asyncio.Event()
        self._loop_task: asyncio.Task[None] | None = None
        self._stopped = True

    async def start(self) -> None:
        self._stopped = False
        self._loop_task = asyncio.create_task(self._loop())

    async def stop(self) -> None:
        self._stopped = True
        loop_task, self._loop_task = self._loop_task, None
        if loop_task is not None:
            loop_task.cancel()
            await asyncio.gather(loop_task, return_exceptions=True)
        running = list(self._tasks.values())
        for task in running:
            task.cancel()
        if running:
            await asyncio.gather(*running, return_exceptions=True)
        self._locked.clear()
        self._tasks.clear()

    def kick(self) -> None:
        """立即唤醒队列扫描（API 变更、触发到点与锁释放后调用）。"""
        self._wake.set()

    async def _loop(self) -> None:
        while not self._stopped:
            self._wake.clear()
            try:
                await self.process_pending()
            except Exception as exc:
                logger.warning("automation.queue_failed error=%s", safe_error_name(exc))
            try:
                await asyncio.wait_for(self._wake.wait(), timeout=self._idle_wait)
            except TimeoutError:
                pass

    async def process_pending(self) -> None:
        """按 planned_at 顺序取 pending；同空间占用则保持排队（不阻塞其他空间）。"""
        with connect_db(self._db_path) as conn:
            pending = transitions.list_pending(conn)
        for occurrence in pending:
            if occurrence.id in self._tasks:
                continue
            definition = self._load_definition(occurrence.task_id)
            if definition is None or definition.deleted_at is not None:
                self._reject_pending(occurrence, report.FAILURE_TASK_DELETED)
                continue
            if not definition.enabled:
                self._reject_pending(occurrence, report.FAILURE_TASK_DISABLED)
                continue
            space_id = self._space_of(occurrence, definition)
            if space_id in self._locked:
                continue
            self._locked.add(space_id)
            started_at = self._now()
            if not self._mark_running(occurrence.id, started_at):
                self._locked.discard(space_id)
                continue
            task = asyncio.create_task(
                self._run(occurrence, definition, started_at, space_id)
            )
            self._tasks[occurrence.id] = task

    async def wait_for_tasks(self) -> None:
        """等待当前已启动的执行任务结束（测试与收尾用）。"""
        while self._tasks:
            await asyncio.gather(*list(self._tasks.values()), return_exceptions=True)

    def bind_session(
        self, occurrence: OccurrenceRow, session_id: str, is_new_session: bool
    ) -> None:
        """执行会话一创建即回写；合并输出任务首次执行绑定任务会话。"""
        with tx_db(self._db_path) as conn:
            conn.execute("BEGIN IMMEDIATE")
            transitions.attach_session(conn, occurrence.id, session_id)
            if (
                is_new_session
                and occurrence.definition_snapshot.get("output_mode") == "merged"
            ):
                space_id = str(occurrence.definition_snapshot.get("space_id") or "")
                transitions.set_merged_session(
                    conn, occurrence.task_id, space_id=space_id, session_id=session_id
                )

    async def _run(
        self,
        occurrence: OccurrenceRow,
        definition: DefinitionRow,
        started_at: str,
        space_id: str,
    ) -> None:
        try:
            try:
                outcome = await self._runner.run(
                    occurrence,
                    definition,
                    started_at=started_at,
                    on_session=self.bind_session,
                )
            except asyncio.CancelledError:
                self._finish(
                    occurrence,
                    started_at,
                    RunOutcome(failure_reason=report.FAILURE_INTERRUPTED),
                )
                raise
            except Exception as exc:
                logger.warning(
                    "automation.run_failed occurrence=%s error=%s",
                    occurrence.id,
                    safe_error_name(exc),
                )
                outcome = RunOutcome(failure_reason=report.failure_code_of(exc))
            self._finish(occurrence, started_at, outcome)
        finally:
            self._tasks.pop(occurrence.id, None)
            self._locked.discard(space_id)
            self.kick()

    def _finish(
        self, occurrence: OccurrenceRow, started_at: str, outcome: RunOutcome
    ) -> None:
        finished_at = self._now()
        status = outcome.status if outcome.status in ("done", "failed") else "failed"
        failure_reason = (
            outcome.failure_reason or report.FAILURE_EXECUTION
            if status == "failed"
            else None
        )
        report_json = report.build_report(
            status=status,
            occurrence=occurrence,
            started_at=started_at,
            finished_at=finished_at,
            credits_consumed=outcome.credits_consumed,
            failure_reason=failure_reason,
            summary=outcome.summary,
            partial_due_to_credit=outcome.partial_due_to_credit,
        )
        with tx_db(self._db_path) as conn:
            conn.execute("BEGIN IMMEDIATE")
            changed = transitions.finish_running(
                conn,
                occurrence.id,
                status=status,
                finished_at=finished_at,
                report=report_json,
            )
            if changed:
                self._audit.append(
                    conn,
                    RUN_EVENT,
                    self._audit_payload(occurrence, status, outcome.credits_consumed),
                )
        logger.info(
            "automation.run_finished occurrence=%s status=%s changed=%s",
            occurrence.id,
            status,
            changed,
        )

    def _reject_pending(self, occurrence: OccurrenceRow, reason: str) -> None:
        finished_at = self._now()
        report_json = report.build_report(
            status="failed",
            occurrence=occurrence,
            started_at=None,
            finished_at=finished_at,
            failure_reason=reason,
        )
        with tx_db(self._db_path) as conn:
            conn.execute("BEGIN IMMEDIATE")
            changed = transitions.fail_pending(
                conn,
                occurrence.id,
                finished_at=finished_at,
                report=report_json,
            )
            if changed:
                self._audit.append(
                    conn,
                    RUN_EVENT,
                    self._audit_payload(occurrence, "failed", 0),
                )
        logger.info(
            "automation.run_rejected occurrence=%s reason=%s changed=%s",
            occurrence.id,
            reason,
            changed,
        )

    def _audit_payload(
        self, occurrence: OccurrenceRow, status: str, credits: int | float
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

    def _load_definition(self, task_id: str) -> DefinitionRow | None:
        with connect_db(self._db_path) as conn:
            return load_definition(conn, task_id)

    @staticmethod
    def _space_of(occurrence: OccurrenceRow, definition: DefinitionRow) -> str:
        return str(occurrence.definition_snapshot.get("space_id") or definition.space_id)

    def _mark_running(self, occurrence_id: str, started_at: str) -> bool:
        with tx_db(self._db_path) as conn:
            conn.execute("BEGIN IMMEDIATE")
            return transitions.mark_running(conn, occurrence_id, started_at=started_at)

    def _now(self) -> str:
        return self._clock().astimezone(UTC).isoformat()
