"""失活受理对账（设计 §8.17.4/§8.17.7）。

派发受理后内核可能永远等不到本地轮行，两类形态：
- 装配失败：官方已写该派发的失败终态轮（装配阶段失败、无 ``REPLY_START``）→
  以官方 ``reply_id`` 补记本地终态事实，派发置 ``failed``
  （``CHAT_DISPATCH_SETUP_FAILED``）。
- 无痕失活：官方既无队列项也无该派发痕迹 → 派发置 ``failed``
  （``CHAT_DISPATCH_ORPHANED``）。

判定只在官方给出证据时生效（不做超时推断）；在途受理（队列仍有条目、官方在跑、
本地有未收尾轮或该派发其后已开轮）不动。读取路径与状态扫描共用本模块的同一判定。

成本口径：候选集由聚合查询一次算出（与历史会话量无关），官方读单独设上限且不
进状态通道锁——对账慢不得拖住状态推送与首帧快照。
"""

from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from uwork_kernel.dispatch.history import read_history
from uwork_kernel.session.store import ChatStore, DispatchRecord
from uwork_kernel.transport.client import history_message, queue_evidence, reply_after
from uwork_kernel.turn.facts import (
    latest_started_at_by_session,
    record_terminal_fact,
    sessions_with_active_round,
)

ORPHANED_ERROR = "CHAT_DISPATCH_ORPHANED"
SETUP_FAILED_ERROR = "CHAT_DISPATCH_SETUP_FAILED"

# 官方在跑/停驻＝存在进行中轮（装配阶段尚未发 REPLY_START 的窗口）
_ACTIVE_STATUSES = ("running", "awaiting_permission", "awaiting_external_result")

# 在途受理的重试节流：同一派发判为「在途」后的下次判定间隔
RETRY_THROTTLE_SECONDS = 5.0

# 单次官方读的上限：超限按「不可确认」处理（不得凭不可达推断失活）
READ_TIMEOUT_SECONDS = 5.0


@dataclass(frozen=True, slots=True)
class StaleVerdict:
    """失活判定结论；``reply_id`` 非空＝装配失败支，需补记本地终态事实。"""

    error_code: str
    reply_id: str | None = None


class DispatchReconciler:
    """已受理派发的失活判定与收敛（§8.17.7）。"""

    def __init__(
        self,
        *,
        account_id: str,
        db_path: Path,
        official: Any,
        throttle_seconds: float = RETRY_THROTTLE_SECONDS,
        read_timeout: float = READ_TIMEOUT_SECONDS,
    ) -> None:
        self._account = account_id
        self._db_path = db_path
        self._store = ChatStore(db_path)
        self._official = official
        self._throttle = throttle_seconds
        self._read_timeout = read_timeout
        self._checked_at: dict[str, float] = {}

    async def reconcile(self, client_message_id: str) -> DispatchRecord:
        """单派发对账（读取路径入口）；非失活受理原样返回。"""
        record = self._store.get(client_message_id)
        if record is None or record.account_id != self._account:
            raise LookupError(client_message_id)
        if record.status != "accepted":
            return record
        verdict = await self._judge(record, *self._round_facts())
        if verdict is None:
            return record
        return self._settle(record, verdict)

    async def reconcile_candidates(self) -> list[DispatchRecord]:
        """候选集对账（状态扫描入口）；返回本次收敛的派发行。

        判为「在途受理」或官方不可达的派发按节流重试，不反复打官方读面。
        """
        settled: list[DispatchRecord] = []
        now = time.monotonic()
        latest, active = self._round_facts()
        for record in self._candidates(latest, active):
            last = self._checked_at.get(record.client_message_id)
            if last is not None and now - last < self._throttle:
                continue
            self._checked_at[record.client_message_id] = now
            verdict = await self._judge(record, latest, active)
            if verdict is None:
                continue
            settled.append(self._settle(record, verdict))
        return settled

    def _candidates(
        self, latest: dict[str, str], active: set[str]
    ) -> list[DispatchRecord]:
        """失活候选：已受理、其后无本地轮行、且该会话无进行中轮。

        候选集一次算出（聚合查询），不随历史会话量线性放大。
        """
        out: list[DispatchRecord] = []
        for record in self._store.list_accepted(self._account):
            if self._linked_to_round(record, latest, active):
                continue
            out.append(record)
        return out

    def _round_facts(self) -> tuple[dict[str, str], set[str]]:
        """会话轮次事实（最近开轮时刻、进行中轮会话）：每轮对账取一次。"""
        return (
            latest_started_at_by_session(self._db_path),
            sessions_with_active_round(self._db_path),
        )

    @staticmethod
    def _linked_to_round(
        record: DispatchRecord, latest: dict[str, str], active: set[str]
    ) -> bool:
        """该派发是否已关联本地轮：其后开过轮，或该会话有进行中轮。"""
        session_id = record.session_id
        if session_id is None:
            return True
        if session_id in active:
            return True
        started = latest.get(session_id)
        return started is not None and started >= record.updated_at

    async def _judge(
        self,
        record: DispatchRecord,
        latest: dict[str, str],
        active: set[str],
    ) -> StaleVerdict | None:
        """失活判定；返回 None＝不是失活受理（保持 accepted）。"""
        agent_id, session_id = record.agent_id, record.session_id
        if agent_id is None or session_id is None:
            return None
        if self._linked_to_round(record, latest, active):
            return None
        status = await self._read(self._official.status(agent_id, session_id))
        if status is None:
            return None  # 官方不可达：不能确认失活
        queue = await self._read(self._official.queue(agent_id, session_id))
        if queue is None:
            return None
        if str(status.get("status") or "") in _ACTIVE_STATUSES:
            return None
        if queue_evidence(queue, record.client_message_id) is not None:
            return None  # 仍在官方待发送队列：在途受理
        history = await self._read(read_history(self._official, agent_id, session_id))
        if history is None:
            return None
        message = history_message(history, record.client_message_id)
        if message is None:
            return StaleVerdict(ORPHANED_ERROR)  # 无痕失活
        reply_id = reply_after(history, message)
        if reply_id is None:
            return StaleVerdict(ORPHANED_ERROR)  # 有受理无终态轮：受理失活
        if not _is_failed_reply(history, reply_id):
            return None  # 官方已有成功终态轮：轮次成立
        if not _is_adjacent_reply(history, message, reply_id):
            # 失败终态轮不紧邻本受理：归属不可证（可能属于更晚的受理）
            return StaleVerdict(ORPHANED_ERROR)
        return StaleVerdict(SETUP_FAILED_ERROR, reply_id)

    async def _read(self, coro: Any) -> Any:
        """官方读：超时或异常一律按「不可确认」处理（不得凭不可达推断失活）。"""
        try:
            return await asyncio.wait_for(coro, timeout=self._read_timeout)
        except Exception:
            return None

    def _settle(self, record: DispatchRecord, verdict: StaleVerdict) -> DispatchRecord:
        """装配失败支先补记本地终态事实（官方终态即本地事实），再收敛派发。"""
        if verdict.reply_id is not None and record.session_id is not None:
            record_terminal_fact(
                self._db_path,
                verdict.reply_id,
                record.session_id,
                started_at=record.updated_at,
                finished_reason="error",
                stop_reason="error",
            )
        return self._store.mark_failed(record.client_message_id, verdict.error_code)


def _is_failed_reply(history: dict[str, Any], reply_id: str) -> bool:
    """官方终态轮是否失败（装配阶段失败：finished_reason=error）。"""
    for item in history.get("messages", []):
        if str(item.get("id")) == reply_id:
            return str(item.get("finished_reason") or "") == "error"
    return False


def _is_adjacent_reply(
    history: dict[str, Any], message: dict[str, Any], reply_id: str
) -> bool:
    """失败终态轮是否紧邻该受理消息（轮相邻性＝归属证据）。"""
    messages = history.get("messages", [])
    index = next(
        (i for i, item in enumerate(messages) if item.get("id") == message.get("id")),
        None,
    )
    if index is None or index + 1 >= len(messages):
        return False
    nxt = messages[index + 1]
    return nxt.get("role") == "assistant" and str(nxt.get("id")) == reply_id
