"""产品执行轮统一封账 coordinator（聊天窗口重设计 Task 4；设计 §11.4）。

全部终态路径共享 ``RoundCloseCoordinator.mark_terminal``：幂等、billable 才读
云端轮；batch unknown 且轮读不可达/404 时保留 unknown/close_intent，由 settle
outbox 再核对。可确认本地终态时单事务更新 pending 与 settle outbox；BYOK 与
admission_rejected 不创建财务 close。轮契约与 helper 见 ``round_contract``。
"""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from uwork_kernel.db import tx_db
from uwork_kernel.pending_reply_store import (
    PendingReplyStateError,
    PendingReplyStore,
)
from uwork_kernel.round_contract import (
    CLOUD_TERMINAL_STATUSES,
    BatchState,
    PendingReplyView,
    RunState,
    insert_outbox_row,
    terminal_mapping,
    view_of,
)


def _utc_now() -> str:
    return datetime.now(UTC).isoformat()


class RoundCloseCoordinator:
    """全部终态路径的唯一收口（设计 §11.4；计划 §2.1 接口面）。

    ``cloud`` 为鸭子类型：``get_round(reply_id) -> dict | None``（None＝不可达）
    与 ``transition_execution(reply_id, state, expected_state_version) -> dict``。
    轮读 404 抛 ``CloudRoundUnavailable``，与 None 一样只能证明存在性未知。
    """

    def __init__(
        self,
        store: PendingReplyStore,
        db_path: Path,
        cloud: Any,
    ) -> None:
        self._store = store
        self._db_path = db_path
        self._cloud = cloud

    async def mark_terminal(
        self,
        reply_id: str,
        *,
        product_state: str,
        finished_reason: str | None,
        stop_reason: str | None,
    ) -> PendingReplyView:
        record = self._store.get(reply_id)
        if record is None:
            raise PendingReplyStateError(f"pending 不存在：{reply_id}")
        if record.run_state in (RunState.TERMINAL, RunState.ADMISSION_REJECTED):
            return view_of(record)
        if product_state == "admission_rejected":
            updated = self._store.transition(
                reply_id,
                run_state=RunState.ADMISSION_REJECTED,
                admission_status="rejected",
                rejection_code=stop_reason,
                stop_reason=stop_reason,
                batch_state=BatchState.NO,
            )
            return view_of(updated)
        finished, stop = terminal_mapping(product_state, finished_reason, stop_reason)
        cloud_round: dict[str, Any] | None = None
        if record.billable:
            cloud_round = await self._cloud_round(reply_id)
        if record.batch_state == BatchState.UNKNOWN and cloud_round is None:
            if not record.billable:
                self._close_locally_and_enqueue(
                    record.reply_id,
                    record.session_id,
                    finished,
                    stop,
                    enqueue=False,
                    batch_state=BatchState.NO,
                )
                latest = self._store.get(reply_id)
                assert latest is not None
                return view_of(latest)
            # R-15：404/不可达均不能证明无轮；保留 unknown/close_intent 等重查
            updated = self._store.transition(
                reply_id,
                close_intent="pending_close",
                close_finished_reason=finished,
                stop_reason=stop,
            )
            return view_of(updated)
        if record.billable and cloud_round is not None and str(
            cloud_round.get("status")
        ) not in CLOUD_TERMINAL_STATUSES:
            await self._try_transition_terminal(reply_id, cloud_round)
        self._close_locally_and_enqueue(
            record.reply_id,
            record.session_id,
            finished,
            stop,
            enqueue=record.billable,
        )
        latest = self._store.get(reply_id)
        assert latest is not None
        return view_of(latest)

    async def _cloud_round(self, reply_id: str) -> dict[str, Any] | None:
        """轮读；404 与不可达折叠为 unknown，绝不推断无批次。"""
        try:
            result: dict[str, Any] | None = await self._cloud.get_round(reply_id)
            return result
        except Exception:
            return None

    async def _try_transition_terminal(self, reply_id: str, cloud_round: dict[str, Any]) -> None:
        version = cloud_round.get("state_version")
        if not isinstance(version, int):
            return
        try:
            await self._cloud.transition_execution(reply_id, "terminal", version)
        except Exception:
            return  # 尽力而为：失败不阻断本地收尾，由 close outbox 再置

    def _close_locally_and_enqueue(
        self,
        reply_id: str,
        session_id: str,
        finished: str | None,
        stop: str | None,
        *,
        enqueue: bool,
        batch_state: str | None = None,
    ) -> None:
        """单事务：pending 落 terminal＋settle outbox 入列（reply_id 唯一）。"""
        with tx_db(self._db_path) as conn:
            cursor = conn.execute(
                "UPDATE business_pending_reply SET run_state='terminal',"
                " stop_reason=?, close_finished_reason=?,"
                " terminal_at=COALESCE(terminal_at, ?),"
                " batch_state=COALESCE(?, batch_state),"
                " local_version=local_version+1"
                " WHERE reply_id=? AND run_state NOT IN"
                " ('terminal','admission_rejected')",
                (stop, finished, _utc_now(), batch_state, reply_id),
            )
            if cursor.rowcount == 0:
                return
            if enqueue:
                insert_outbox_row(conn, reply_id, session_id, finished, stop)
