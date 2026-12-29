"""启动恢复与补扫（设计 §11.5）：异步读取后复核所有权/版本，单行失败跳过。"""

from __future__ import annotations

import asyncio
import contextvars
import os
from contextlib import asynccontextmanager
from typing import Any, Final

from uwork_kernel.hitl.rules import _reply_parked_status
from uwork_kernel.platform import lifecycle
from uwork_kernel.turn.auxiliary import (
    auxiliary_mode_of,
    precheck_round,
    recover_auxiliary_round,
)
from uwork_kernel.turn.contract import (
    CLOUD_TERMINAL_STATUSES,
    PARKED_STATUSES,
    BatchState,
    RunState,
    expires_at_elapsed,
    product_state_of_finished,
    record_expires_at,
)
from uwork_kernel.turn.inflight import (
    blocks_recovery,
    fresh_owned_record,
    has_pending_handoff,
    is_inflight,
    pending_handoff_expired,
    reclaim_pending_handoff,
)
from uwork_kernel.turn.ledger import parse_precheck
from uwork_kernel.turn.official_probe import OfficialReplySnapshot, OfficialRuntimeProbe
from uwork_kernel.turn.settle import SettleOutboxWorker
from uwork_kernel.turn.store import (
    PendingReplyRecord,
    PendingReplyStateError,
    PendingReplyStore,
)

__all__ = [
    "OfficialReplySnapshot",
    "OfficialRuntimeProbe",
    "RECOVERY_INTERVAL_SECONDS",
    "RoundRecoveryService",
    "chain_round_services_lifespan",
]

RECOVERY_INTERVAL_SECONDS: Final = 30.0
# 免计费轮无云端权威可核实：待接手凭证的上界（拍定的上界，非保护窗口；官方接手即撤销）
_NON_BILLABLE_HANDOFF_MAX_AGE_SECONDS: Final = 300.0
# 官方挂起态（两类 awaiting 都不是 idle，恢复不得误判 idle→error）
_OFFICIAL_PARKED: Final[frozenset[str]] = PARKED_STATUSES
_OFFICIAL_TERMINAL: Final[dict[str, tuple[str, str | None, str | None]]] = {
    "completed": ("completed", "completed", None),
    "interrupted": ("interrupted", "interrupted", None),
    "exceed_max_iters": ("completed", "completed", None),
    "error": ("error", "error", "error"),
}


class RoundRecoveryService:
    """非终态 pending 的官方/云端核对与收尾。"""

    def __init__(
        self,
        *,
        store: PendingReplyStore,
        db_path: Any,
        official: Any,
        cloud: Any,
        close: Any,
        interval_seconds: float = RECOVERY_INTERVAL_SECONDS,
    ) -> None:
        self._store = store
        self._db_path = db_path
        self._official = official
        self._cloud = cloud
        self._close = close
        self._interval = interval_seconds
        self._task: asyncio.Task[None] | None = None
        self.stopped = False

    async def start(self) -> None:
        self.stopped = False
        self._task = asyncio.create_task(self._loop())

    async def stop(self) -> None:
        self.stopped = True
        task = self._task
        self._task = None
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    async def _loop(self) -> None:
        while not self.stopped:
            try:
                await self.recover_once()
            except Exception:
                pass
            await asyncio.sleep(self._interval)

    async def recover_once(self) -> None:
        """扫描全部非终态 pending 并逐行核对（幂等；单行失败跳过）。"""
        for record in self._store.list_nonterminal():
            try:
                await self._recover_one(record)
            except Exception:
                continue

    def _owned(
        self, record: PendingReplyRecord, *, allow_pending_handoff: bool = False,
    ) -> PendingReplyRecord | None:
        """异步读取后/副作用前复核所有权与本地版本，过期观测返回 None。"""
        return fresh_owned_record(
            self._store, record.reply_id, record.local_version,
            allow_pending_handoff=allow_pending_handoff,
        )

    async def _mark_terminal(
        self, record: PendingReplyRecord, product_state: str,
        finished_reason: str | None, stop_reason: str | None,
    ) -> None:
        if (owned := self._owned(record)) is None:
            return
        record = owned
        await self._close.mark_terminal(
            reply_id=record.reply_id, product_state=product_state,
            finished_reason=finished_reason, stop_reason=stop_reason,
            expected_local_version=record.local_version,
        )

    async def _recover_one(self, record: PendingReplyRecord) -> None:
        # 进行中的调用/执行者不归恢复扫描：竞争收口会误判 admission 拒绝并泄漏云端名额。
        reply_id = record.reply_id
        if blocks_recovery(reply_id):
            return
        # 跨进程防护（§11.8）：归属进程存活时不碰；重启/死亡才接管，崩溃恢复不变。
        if await asyncio.get_running_loop().run_in_executor(
            None, contextvars.copy_context().run, _foreign_live_owner, record
        ):
            return
        mode = auxiliary_mode_of(record)
        if mode is None:
            return  # 两判据不一致 fail-closed：不按辅助轮启动、不做官方探测
        if mode == "auxiliary":
            await recover_auxiliary_round(self, record)
            return
        pending_handoff = has_pending_handoff(reply_id)
        if (owned := self._owned(record, allow_pending_handoff=pending_handoff)) is None:
            return
        record = owned
        snapshot = await self._official.snapshot(reply_id, record.session_id)
        if blocks_recovery(reply_id):
            return
        pending_handoff = has_pending_handoff(reply_id)
        if (owned := self._owned(record, allow_pending_handoff=pending_handoff)) is None:
            return
        record = owned
        if snapshot.status == "unknown":
            return
        cloud_loaded = False
        cloud_round: dict[str, Any] | None = None
        if pending_handoff:
            if record.billable:
                cloud_round = await self._cloud_round(reply_id)
                cloud_loaded = True
                if blocks_recovery(reply_id):
                    return
                if (owned := self._owned(
                    record, allow_pending_handoff=has_pending_handoff(reply_id)
                )) is None:
                    return
                record = owned
            if not _handoff_reclaimable(snapshot, cloud_round, record):
                return
            reclaim_pending_handoff(reply_id)
            if (owned := self._owned(record)) is None:
                return
            record = owned
        target_running = snapshot.status == "running" and snapshot.active_reply_id == reply_id
        # 补预检先于收口分支：unknown 行官方已终态时先补预检，否则 R-15 饿死永久 in_flight。
        if (
            record.billable and record.admission_status in ("in_progress", "unknown")
            and record.batch_state == BatchState.UNKNOWN and not target_running
        ):
            if (refreshed := await self._reprecheck(record)) is None:
                return
            record = refreshed
            cloud_loaded = False
            if record.run_state in ("terminal", "admission_rejected"):
                return
        if snapshot.finished_reason is not None:
            args = _OFFICIAL_TERMINAL.get(
                snapshot.finished_reason, ("error", "error", "error")
            )
            await self._mark_terminal(record, *args)
            return
        if not cloud_loaded:
            cloud_round = await self._cloud_round(reply_id) if record.billable else None
            if (owned := self._owned(record)) is None:
                return
            record = owned
        if cloud_round is not None and str(
            cloud_round.get("status")
        ) in CLOUD_TERMINAL_STATUSES:
            if snapshot.status == "running" and snapshot.active_reply_id == reply_id:
                await self._official.interrupt(record.session_id)
                if (owned := self._owned(record)) is None:
                    return
                record = owned
            finished = cloud_round.get("finished_reason")
            stop = cloud_round.get("stop_reason")
            await self._mark_terminal(
                record,
                product_state_of_finished(str(finished) if finished else None),
                str(finished) if finished else "error",
                str(stop) if stop else None,
            )
            return
        parked_status = snapshot.status if snapshot.status != "idle" else _reply_parked_status(
            getattr(snapshot, "reply_message", None))
        if parked_status in _OFFICIAL_PARKED:
            # 云端 running 是已获准执行的权威事实：不得逆向 CAS 或回退本地 RESUMED。
            cloud_running = (
                record.billable
                and cloud_round is not None
                and str(cloud_round.get("execution_state") or "") == "running"
            )
            if parked_status == "awaiting_permission":
                if not cloud_running and record.run_state != RunState.AWAITING_PERMISSION:
                    try:
                        record = self._store.transition(
                            reply_id, run_state=RunState.AWAITING_PERMISSION,
                            expected_local_version=record.local_version,
                        )
                    except PendingReplyStateError:
                        return
                if record.billable and cloud_round is not None and not cloud_running:
                    version = cloud_round.get("state_version")
                    if (
                        str(cloud_round.get("execution_state") or "")
                        != "awaiting_permission"
                        and isinstance(version, int)
                    ):
                        if (owned := self._owned(record)) is None:
                            return
                        record = owned
                        try:
                            await self._cloud.transition_execution(
                                reply_id, "awaiting_permission", version
                            )
                        except Exception:
                            pass
            return  # 外部执行器挂起同样不是 error，不补过期（预检未决已在上方补预检）
        if (
            record.billable
            and record.expires_at is not None
            and expires_at_elapsed(record.expires_at)
        ):
            await self._mark_terminal(record, "expired", "interrupted", "expired")
            return
        if snapshot.status == "idle":
            await self._mark_terminal(record, "error", "error", "error")

    async def _cloud_round(self, reply_id: str) -> dict[str, Any] | None:
        try:
            result: dict[str, Any] | None = await self._cloud.get_round(reply_id)
            return result
        except Exception:
            return None  # 404/401/不可达：均不作终态证据

    def _release_closed_orphan(self, reply_id: str) -> PendingReplyRecord | None:
        """本地已收口才把 accepted 证明的云批次交 release_orphan_batch 持久封账。"""
        current = self._store.get(reply_id)
        if current is None or current.run_state not in (
            RunState.TERMINAL, RunState.ADMISSION_REJECTED,
        ):
            return None
        self._close.release_orphan_batch(reply_id)
        return self._store.get(reply_id) or current

    async def _reprecheck(self, record: PendingReplyRecord) -> PendingReplyRecord | None:
        """同 reply_id 补 precheck：已有批次云端幂等回读；拒绝即 admission_rejected。"""
        if record.space_id is None or record.model_id is None:
            return None
        if is_inflight(record.reply_id):
            return None
        try:
            response = await precheck_round(self._cloud, record)
        except Exception:
            return fresh_owned_record(self._store, record.reply_id, record.local_version)
        verdict = parse_precheck(response)
        latest = fresh_owned_record(self._store, record.reply_id, record.local_version)
        if verdict.kind == "accepted":
            if latest is None:
                return self._release_closed_orphan(record.reply_id)
            try:
                self._store.transition(
                    record.reply_id, batch_state=BatchState.YES,
                    admission_status="accepted",
                    expected_local_version=latest.local_version,
                )
            except PendingReplyStateError:
                return self._release_closed_orphan(record.reply_id)
            record_expires_at(self._db_path, record.reply_id, verdict.expires_at)
            return self._store.get(record.reply_id) or latest
        if latest is None:
            return None
        if verdict.kind == "rejected":
            latest = fresh_owned_record(self._store, record.reply_id, latest.local_version)
            if latest is None:
                return None
            await self._close.mark_terminal(
                reply_id=record.reply_id, product_state="admission_rejected",
                finished_reason=None, stop_reason=verdict.code,
                expected_local_version=latest.local_version,
            )
            return self._store.get(record.reply_id) or latest
        return latest


def _foreign_live_owner(record: PendingReplyRecord) -> bool:
    """轮次是否归属另一存活内核进程（pid＋启动墙钟双要素）。"""
    pid, epoch = record.owner_pid, record.owner_epoch
    if pid is None:
        return False  # 历史未登记：按可接管处理
    if pid == os.getpid() and (epoch is None or epoch == lifecycle.owner_epoch()):
        return False
    return lifecycle.process_running(pid, epoch)


def _handoff_reclaimable(
    snapshot: OfficialReplySnapshot,
    cloud_round: dict[str, Any] | None,
    record: PendingReplyRecord,
) -> bool:
    """待接手 handoff 凭证回收判据：官方、云端与本地事实可核实无交接进行。

    云端 running 与本地 RESUMED 是已获准执行的权威事实，先于「官方非停驻」判断，
    不得因官方探测为 idle/running 就回收并把已受理的轮改判为 error。
    """
    if snapshot.finished_reason is not None:
        return True  # 官方终态证据：交恢复按终态收口
    if record.billable and record.expires_at is not None and expires_at_elapsed(record.expires_at):
        return True  # 本地租期已过：不得让凭证阻断过期/停驻收敛
    if record.billable:
        if cloud_round is None:
            return False  # 云端不可核实：保留交接保护
        if str(cloud_round.get("status") or "") in CLOUD_TERMINAL_STATUSES:
            return True  # 云端终态证据：交恢复按终态收口
        if record.run_state == RunState.RESUMED and (
            str(cloud_round.get("execution_state") or "") == "running"
        ):
            return False  # 已确认受理且云端仍 running：排队窗口保持交接
    elif record.run_state == RunState.RESUMED:
        return pending_handoff_expired(
            record.reply_id, _NON_BILLABLE_HANDOFF_MAX_AGE_SECONDS
        )
    if snapshot.status not in _OFFICIAL_PARKED:
        return True  # 官方已 running/终态/idle：按官方事实收敛
    return True


def chain_round_services_lifespan(
    app: Any, recovery: RoundRecoveryService, worker: SettleOutboxWorker,
    *, preheat: Any = None,
) -> None:
    """官方 lifespan 后启动恢复/outbox，shutdown 反序清理所有已启动服务。"""
    official_lifespan = app.router.lifespan_context

    @asynccontextmanager
    async def chained(fa_app: Any) -> Any:
        async with official_lifespan(fa_app):
            recovery_started = worker_started = False
            try:
                await recovery.start()
                recovery_started = True
                await worker.start()
                worker_started = True
                yield
            finally:
                if preheat is not None:
                    await preheat.aclose()
                try:
                    if worker_started:
                        await worker.stop()
                finally:
                    if recovery_started:
                        await recovery.stop()

    app.router.lifespan_context = chained
