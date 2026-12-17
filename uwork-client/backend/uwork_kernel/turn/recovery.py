"""启动恢复与补扫（聊天窗口重设计 Task 4；设计 §11.5）。

官方 ``SessionService.get_session_status`` 与 ``Storage.list_messages`` 构造
reply 级快照：running 的 active reply 取最新 assistant Msg.id，持久
``Msg.finished_reason`` 是终态证据。探测异常/会话不可见一律 unknown 并跳过。
云端终态仅打断 active reply 与目标相同的运行；挂起状态保持不标 error。
单行失败只跳过该行，不阻断本轮其余恢复。
"""

from __future__ import annotations

import asyncio
import os
import sqlite3
from collections.abc import Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Final

from uwork_kernel.platform import lifecycle
from uwork_kernel.platform.db import connect_db
from uwork_kernel.turn.contract import (
    CLOUD_TERMINAL_STATUSES,
    PARKED_STATUSES,
    BatchState,
    RunState,
    product_state_of_finished,
    record_expires_at,
)
from uwork_kernel.turn.inflight import is_inflight
from uwork_kernel.turn.ledger import (
    CloudCredentialInvalid,
    CloudRoundUnavailable,
    parse_precheck,
)
from uwork_kernel.turn.settle import SettleOutboxWorker
from uwork_kernel.turn.store import PendingReplyRecord, PendingReplyStore

RECOVERY_INTERVAL_SECONDS: Final = 30.0
_OFFICIAL_STATUSES: Final[frozenset[str]] = frozenset({"running", "idle"}) | PARKED_STATUSES
# 官方挂起态（Task 6 P2-4 收口：判定只依据官方公开 status 值——
# SessionService.get_session_status 的四值枚举；两类 awaiting 都不是 idle，
# 恢复扫描不得把它们误判为 idle→error）
_OFFICIAL_PARKED: Final[frozenset[str]] = PARKED_STATUSES
_OFFICIAL_TERMINAL: Final[dict[str, tuple[str, str | None, str | None]]] = {
    "completed": ("completed", "completed", None),
    "interrupted": ("interrupted", "interrupted", None),
    "exceed_max_iters": ("completed", "completed", None),
    "error": ("error", "error", "error"),
}


def _utc_now() -> datetime:
    return datetime.now(UTC)


@dataclass(frozen=True, slots=True)
class OfficialReplySnapshot:
    """一次官方探测的 reply 级快照；unknown 不得被解释为 idle。"""

    status: str
    active_reply_id: str | None
    finished_reason: str | None


class OfficialRuntimeProbe:
    """官方公开服务适配器；仅在官方 lifespan 启动后经 app.state 延迟取用。"""

    def __init__(
        self,
        app: Any,
        user_id: str,
        agent_id_of: Callable[[str], str | None],
    ) -> None:
        self._app = app
        self._user_id = user_id
        self._agent_id_of = agent_id_of

    async def snapshot(self, reply_id: str, session_id: str) -> OfficialReplySnapshot:
        unknown = OfficialReplySnapshot("unknown", None, None)
        try:
            agent_id = self._agent_id_of(session_id)
            if agent_id is None:
                return unknown
            session_service = self._app.state.session_service
            storage = self._app.state.storage
            official_status = await session_service.get_session_status(
                self._user_id, agent_id, session_id
            )
            if official_status is None:
                return unknown
            status = str(official_status)
            if status not in _OFFICIAL_STATUSES:
                return unknown
            messages, _has_more = await storage.list_messages(
                self._user_id, session_id, limit=50
            )
        except Exception:
            return unknown
        target_reason: str | None = None
        active_reply_id: str | None = None
        for message in messages:
            if str(getattr(message, "role", "")) != "assistant":
                continue
            message_id = str(getattr(message, "id", "") or "")
            if status == "running" and message_id:
                active_reply_id = message_id
            if message_id == reply_id:
                reason = getattr(message, "finished_reason", None)
                target_reason = str(reason) if reason is not None else None
        return OfficialReplySnapshot(status, active_reply_id, target_reason)

    async def interrupt(self, session_id: str) -> None:
        agent_id = self._agent_id_of(session_id)
        if agent_id is None:
            return
        chat_service = self._app.state.chat_service
        await chat_service.interrupt(self._user_id, session_id, agent_id)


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

    async def _recover_one(self, record: PendingReplyRecord) -> None:
        # 在途轮（本进程中间件驱动中、尚未结束）不归恢复扫描：与其竞争收口会误判
        # admission 拒绝，随后中间件拿到 200 新建云批次却已不可写，云端名额泄漏。
        if is_inflight(record.reply_id):
            return
        # 跨进程防护（§11.8）：归属进程仍存活时不碰它的轮次——孤儿内核看不到
        # 当前进程的 bus 运行锁，误判 idle 会把在跑轮次批量标 error（毒杀根因）。
        # 归属进程死亡（含 pid 复用）才接管，崩溃恢复语义不变。
        if await asyncio.get_running_loop().run_in_executor(
            None, _foreign_live_owner, record
        ):
            return
        reply_id = record.reply_id
        snapshot = await self._official.snapshot(reply_id, record.session_id)
        if snapshot.status == "unknown":
            return
        target_running = (
            snapshot.status == "running" and snapshot.active_reply_id == reply_id
        )
        # 补预检门控先于一切收口分支：中间件 unknown 行官方已以 REPLY_END(ERROR)
        # 持久终态时，若先走终态收口，batch unknown＋轮读 404 只落 R-15
        # close_intent，补预检被饿死、会话永久 in_flight。同 reply_id 幂等登记：
        # 云端从未见过则建轮、随后按既有终态路径收口为零用量；拒绝即
        # admission_rejected；不可达不改状态（诚实 unknown，下一轮重试）。
        if (
            record.billable
            and record.admission_status in ("in_progress", "unknown")
            and record.batch_state == BatchState.UNKNOWN
            and not target_running
        ):
            await self._reprecheck(record)
            record = self._store.get(reply_id) or record
            if record.run_state in ("terminal", "admission_rejected"):
                return  # 补预检已收敛终态（拒绝），后续分支不必再走
        if snapshot.finished_reason is not None:
            args = _OFFICIAL_TERMINAL.get(
                snapshot.finished_reason, ("error", "error", "error")
            )
            await self._close.mark_terminal(
                reply_id=reply_id,
                product_state=args[0],
                finished_reason=args[1],
                stop_reason=args[2],
            )
            return
        cloud_round = await self._cloud_round(reply_id) if record.billable else None
        if cloud_round is not None and str(
            cloud_round.get("status")
        ) in CLOUD_TERMINAL_STATUSES:
            if snapshot.status == "running" and snapshot.active_reply_id == reply_id:
                await self._official.interrupt(record.session_id)
            finished = cloud_round.get("finished_reason")
            stop = cloud_round.get("stop_reason")
            await self._close.mark_terminal(
                reply_id=reply_id,
                product_state=product_state_of_finished(
                    str(finished) if finished else None
                ),
                finished_reason=str(finished) if finished else "error",
                stop_reason=str(stop) if stop else None,
            )
            return
        if snapshot.status in _OFFICIAL_PARKED:
            if snapshot.status == "awaiting_permission":
                if record.run_state != RunState.AWAITING_PERMISSION:
                    self._store.transition(reply_id, run_state=RunState.AWAITING_PERMISSION)
                if record.billable and cloud_round is not None:
                    version = cloud_round.get("state_version")
                    if (
                        str(cloud_round.get("execution_state") or "")
                        != "awaiting_permission"
                        and isinstance(version, int)
                    ):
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
            and _elapsed(record.expires_at)
        ):
            await self._close.mark_terminal(
                reply_id=reply_id,
                product_state="expired",
                finished_reason="interrupted",
                stop_reason="expired",
            )
            return
        if snapshot.status == "idle":
            await self._close.mark_terminal(
                reply_id=reply_id,
                product_state="error",
                finished_reason="error",
                stop_reason="error",
            )

    async def _cloud_round(self, reply_id: str) -> dict[str, Any] | None:
        try:
            result: dict[str, Any] | None = await self._cloud.get_round(reply_id)
            return result
        except (CloudRoundUnavailable, CloudCredentialInvalid):
            # 404 存在性未知、401 凭证失效：均不作终态证据（按不可达降级）
            return None
        except Exception:
            return None

    async def _reprecheck(self, record: PendingReplyRecord) -> None:
        """同 reply_id 补 precheck：已有批次云端幂等回读；拒绝即 admission_rejected。"""
        if record.space_id is None or record.model_id is None:
            return
        try:
            response = await self._cloud.precheck(
                record.reply_id, record.session_id, record.space_id, record.model_id
            )
        except Exception:
            return
        verdict = parse_precheck(response)
        if verdict.kind == "accepted":
            self._store.transition(
                record.reply_id,
                batch_state=BatchState.YES,
                admission_status="accepted",
            )
            record_expires_at(self._db_path, record.reply_id, verdict.expires_at)
        elif verdict.kind == "rejected":
            await self._close.mark_terminal(
                reply_id=record.reply_id,
                product_state="admission_rejected",
                finished_reason=None,
                stop_reason=verdict.code,
            )


def _foreign_live_owner(record: PendingReplyRecord) -> bool:
    """轮次是否归属另一存活内核进程（pid＋启动墙钟双要素）。"""
    pid, epoch = record.owner_pid, record.owner_epoch
    if pid is None:
        return False  # 历史未登记：按可接管处理
    if pid == os.getpid() and (epoch is None or epoch == lifecycle.owner_epoch()):
        return False
    return lifecycle.process_running(pid, epoch)


def _elapsed(expires_at: str) -> bool:
    """accepted 快照租期是否已过；解析失败按未过。"""
    try:
        moment = datetime.fromisoformat(expires_at)
    except ValueError:
        return False
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=UTC)
    return moment <= _utc_now()


def agent_id_lookup_of(account_dir: Path) -> Callable[[str], str | None]:
    """会话→归属代理解析（business_chat_dispatch 最近非空 agent_id）。"""

    def agent_id_of(session_id: str) -> str | None:
        try:
            with connect_db(account_dir / "platform.db") as conn:
                row = conn.execute(
                    "SELECT agent_id FROM business_chat_dispatch"
                    " WHERE session_id=? AND agent_id IS NOT NULL"
                    " ORDER BY updated_at DESC LIMIT 1",
                    (session_id,),
                ).fetchone()
        except sqlite3.Error:
            return None
        return str(row[0]) if row is not None else None

    return agent_id_of


def chain_round_services_lifespan(
    app: Any,
    recovery: RoundRecoveryService,
    worker: SettleOutboxWorker,
) -> None:
    """官方 lifespan 后启动恢复/outbox，shutdown 反序清理所有已启动服务。"""
    official_lifespan = app.router.lifespan_context

    @asynccontextmanager
    async def chained(fa_app: Any) -> Any:
        async with official_lifespan(fa_app):
            recovery_started = False
            worker_started = False
            try:
                await recovery.start()
                recovery_started = True
                await worker.start()
                worker_started = True
                yield
            finally:
                try:
                    if worker_started:
                        await worker.stop()
                finally:
                    if recovery_started:
                        await recovery.stop()

    app.router.lifespan_context = chained
