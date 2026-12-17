"""内部轮容量等待与准入结果收口。"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

from uwork_kernel.turn.admission_support import precheck_or_none
from uwork_kernel.turn.contract import RunState
from uwork_kernel.turn.ledger import (
    BILLING_CONCURRENCY_LIMIT,
    PrecheckVerdict,
    parse_precheck,
)
from uwork_kernel.turn.store import PendingReplyStateError

logger = logging.getLogger("uwork_kernel.turn.capacity_wait")

CAPACITY_WAIT_INITIAL = 0.5
CAPACITY_WAIT_MAX = 5.0
CAPACITY_WAIT_LIMIT = 60.0


def _locally_closed(pending: Any, reply_id: str) -> str | None:
    """本地已被他方收口（terminal/admission_rejected）时返回停止码，否则 None。"""
    record = pending.get(reply_id)
    if record is None or record.run_state in (
        RunState.TERMINAL, RunState.ADMISSION_REJECTED,
    ):
        return (record.stop_reason if record is not None and record.stop_reason else
                BILLING_CONCURRENCY_LIMIT)
    return None


async def _release_orphan_batch(billing: Any, reply_id: str) -> None:
    """预检已建云批次而本地已不可写入：尽力封账，不让名额泄漏。"""
    try:
        await billing.close(reply_id, "interrupted", None)
    except Exception:
        logger.exception("capacity wait orphan batch close failed reply_id=%s", reply_id)


async def await_capacity(
    *, billing: Any, pending: Any, record: Any, session_id: str,
) -> PrecheckVerdict:
    pending.transition(record.reply_id, run_state=RunState.WAITING_ADMISSION)
    delay = CAPACITY_WAIT_INITIAL
    waited = 0.0
    verdict = parse_precheck(await precheck_or_none(billing, record, session_id))
    while (
        verdict.kind == "rejected"
        and verdict.code == BILLING_CONCURRENCY_LIMIT
        and waited < CAPACITY_WAIT_LIMIT
    ):
        if (closed := _locally_closed(pending, record.reply_id)) is not None:
            return PrecheckVerdict(kind="rejected", code=closed)
        await asyncio.sleep(delay)
        waited += delay
        delay = min(delay * 2, CAPACITY_WAIT_MAX)
        verdict = parse_precheck(await precheck_or_none(billing, record, session_id))
    if verdict.kind == "accepted":
        if (closed := _locally_closed(pending, record.reply_id)) is not None:
            await _release_orphan_batch(billing, record.reply_id)
            return PrecheckVerdict(kind="rejected", code=closed)
        try:
            pending.transition(record.reply_id, run_state=RunState.RUNNING)
        except PendingReplyStateError:
            await _release_orphan_batch(billing, record.reply_id)
            return PrecheckVerdict(
                kind="rejected",
                code=_locally_closed(pending, record.reply_id) or BILLING_CONCURRENCY_LIMIT,
            )
        return verdict
    pending.transition(record.reply_id, run_state=RunState.RUNNING)
    return verdict
