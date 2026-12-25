"""产品执行轮统一封账 coordinator（聊天窗口重设计 Task 4；设计 §11.4）。

全部终态路径共享 ``RoundCloseCoordinator.mark_terminal``：幂等、billable 才读
云端轮；batch unknown 且轮读不可达/404 时保留 unknown/close_intent，由 settle
outbox 再核对。可确认本地终态时单事务更新 pending 与 settle outbox；云端终态
只由 outbox 在官方运行真正结束（会话锁释放，含官方锁内命名完成）后置位
（§8.14/§8.17.5 裁定 13）。BYOK 与 admission_rejected 不创建财务 close。
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from uwork_kernel.platform.db import tx_db
from uwork_kernel.platform.safe_log import safe_error_name
from uwork_kernel.turn.contract import (
    BatchState,
    PendingReplyView,
    RunState,
    insert_outbox_row,
    terminal_mapping,
    view_of,
)
from uwork_kernel.turn.store import (
    PendingReplyStateError,
    PendingReplyStore,
)

logger = logging.getLogger(__name__)


def _utc_now() -> str:
    return datetime.now(UTC).isoformat()


class RoundCloseCoordinator:
    """全部终态路径的唯一收口（设计 §11.4；计划 §2.1 接口面）。

    ``cloud`` 为鸭子类型：``get_round(reply_id) -> dict | None``（None＝不可达）；
    云端终态由 settle outbox 在官方运行结束后 ``close``，协调器不提前 transition。
    轮读 404 抛 ``CloudRoundUnavailable``，与 None 一样只能证明存在性未知。
    """

    def __init__(
        self,
        store: PendingReplyStore,
        db_path: Path,
        cloud: Any,
        on_terminal: Callable[[], None] | None = None,
    ) -> None:
        self._store = store
        self._db_path = db_path
        self._cloud = cloud
        self._on_terminal = on_terminal

    async def mark_terminal(
        self,
        reply_id: str,
        *,
        product_state: str,
        finished_reason: str | None,
        stop_reason: str | None,
        expected_local_version: int | None = None,
    ) -> PendingReplyView:
        view = await self._mark_terminal(
            reply_id,
            product_state=product_state,
            finished_reason=finished_reason,
            stop_reason=stop_reason,
            expected_local_version=expected_local_version,
        )
        self._notify_terminal()
        return view

    def _notify_terminal(self) -> None:
        if self._on_terminal is None:
            return
        try:
            self._on_terminal()
        except Exception as exc:
            logger.warning("会话终态通知失败 error=%s", safe_error_name(exc))

    async def _mark_terminal(
        self,
        reply_id: str,
        *,
        product_state: str,
        finished_reason: str | None,
        stop_reason: str | None,
        expected_local_version: int | None = None,
    ) -> PendingReplyView:
        record = self._store.get(reply_id)
        if record is None:
            raise PendingReplyStateError(f"pending 不存在：{reply_id}")
        if record.run_state in (RunState.TERMINAL, RunState.ADMISSION_REJECTED):
            return view_of(record)
        if expected_local_version is not None and record.local_version != expected_local_version:
            return view_of(record)
        if product_state == "admission_rejected":
            try:
                updated = self._store.transition(
                    reply_id,
                    run_state=RunState.ADMISSION_REJECTED,
                    admission_status="rejected",
                    rejection_code=stop_reason,
                    stop_reason=stop_reason,
                    batch_state=BatchState.NO,
                    expected_local_version=expected_local_version,
                )
            except PendingReplyStateError:
                latest = self._store.get(reply_id)
                if latest is None:
                    raise
                return view_of(latest)
            return view_of(updated)
        finished, stop = terminal_mapping(product_state, finished_reason, stop_reason)
        cloud_round: dict[str, Any] | None = None
        # 仅 batch unknown 需先读云端定收口分支（不可达保留 unknown/close_intent）；
        # batch yes / no 直接本地终态入 outbox，不把网络依赖挂在结束时间落库前。
        if record.billable and record.batch_state == BatchState.UNKNOWN:
            cloud_round = await self._cloud_round(reply_id)
            # 轮读是异步边界：期间本地可能已续接或收口，过期观测不得再写终态
            latest = self._store.get(reply_id)
            if latest is None:
                raise PendingReplyStateError(f"pending 不存在：{reply_id}")
            if latest.run_state in (RunState.TERMINAL, RunState.ADMISSION_REJECTED):
                return view_of(latest)
            if (
                expected_local_version is not None
                and latest.local_version != expected_local_version
            ):
                return view_of(latest)
            record = latest
        if record.batch_state == BatchState.UNKNOWN and cloud_round is None:
            if not record.billable:
                self._close_locally_and_enqueue(
                    record.reply_id,
                    record.session_id,
                    finished,
                    stop,
                    enqueue=False,
                    batch_state=BatchState.NO,
                    expected_local_version=expected_local_version,
                    round_kind=record.round_kind,
                )
                latest = self._store.get(reply_id)
                assert latest is not None
                return view_of(latest)
            # R-15：404/不可达均不能证明无轮；保留 unknown/close_intent 等重查
            try:
                updated = self._store.transition(
                    reply_id,
                    close_intent="pending_close",
                    close_finished_reason=finished,
                    stop_reason=stop,
                    expected_local_version=expected_local_version,
                )
            except PendingReplyStateError:
                latest = self._store.get(reply_id)
                if latest is None:
                    raise
                return view_of(latest)
            return view_of(updated)
        self._close_locally_and_enqueue(
            record.reply_id,
            record.session_id,
            finished,
            stop,
            enqueue=record.billable and record.batch_state != BatchState.NO,
            expected_local_version=expected_local_version,
            round_kind=record.round_kind,
        )
        latest = self._store.get(reply_id)
        assert latest is not None
        return view_of(latest)

    def release_orphan_batch(self, reply_id: str) -> PendingReplyView:
        """预检已接受而本地已终态/拒绝：标批次存在并入列唯一关闭意图，不改本地终态。"""
        with tx_db(self._db_path) as conn:
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute(
                "SELECT session_id, batch_state, round_kind FROM business_pending_reply"
                " WHERE reply_id=? AND run_state IN ('terminal','admission_rejected')",
                (reply_id,),
            ).fetchone()
            if row is None:
                raise PendingReplyStateError(f"仅已收口轮可释放孤儿批次：{reply_id}")
            if str(row[1]) != BatchState.YES:
                conn.execute(
                    "UPDATE business_pending_reply SET batch_state=?,"
                    " local_version=local_version+1 WHERE reply_id=?",
                    (BatchState.YES, reply_id),
                )
            insert_outbox_row(
                conn, reply_id, str(row[0]), "interrupted", None,
                round_kind=str(row[2]),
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

    def _close_locally_and_enqueue(
        self,
        reply_id: str,
        session_id: str,
        finished: str | None,
        stop: str | None,
        *,
        enqueue: bool,
        batch_state: str | None = None,
        expected_local_version: int | None = None,
        round_kind: str = "chat",
    ) -> None:
        """单事务：pending 落 terminal＋settle outbox 入列（reply_id 唯一）。"""
        where = " WHERE reply_id=? AND run_state NOT IN ('terminal','admission_rejected')"
        params: list[object] = [stop, finished, _utc_now(), batch_state, reply_id]
        if expected_local_version is not None:
            where += " AND local_version=?"
            params.append(expected_local_version)
        with tx_db(self._db_path) as conn:
            cursor = conn.execute(
                "UPDATE business_pending_reply SET run_state='terminal',"
                " stop_reason=?, close_finished_reason=?,"
                " terminal_at=COALESCE(terminal_at, ?),"
                " batch_state=COALESCE(?, batch_state),"
                " local_version=local_version+1" + where,
                params,
            )
            if cursor.rowcount == 0:
                return
            if enqueue:
                insert_outbox_row(
                    conn, reply_id, session_id, finished, stop, round_kind=round_kind
                )
