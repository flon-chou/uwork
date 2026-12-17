"""内部轮容量等待与准入结果收口。"""

from __future__ import annotations

import asyncio
from typing import Any

from uwork_kernel.turn.admission_support import locally_closed_code, precheck_or_none
from uwork_kernel.turn.contract import RunState
from uwork_kernel.turn.ledger import (
    BILLING_CONCURRENCY_LIMIT,
    PrecheckVerdict,
    parse_precheck,
)
from uwork_kernel.turn.store import PendingReplyStateError

CAPACITY_WAIT_INITIAL = 0.5
CAPACITY_WAIT_MAX = 5.0
CAPACITY_WAIT_LIMIT = 60.0


async def await_capacity(
    *, billing: Any, pending: Any, coordinator: Any, record: Any, session_id: str,
) -> PrecheckVerdict:
    if (closed := locally_closed_code(pending, record.reply_id)) is not None:
        return PrecheckVerdict(kind="rejected", code=closed)
    pending.transition(record.reply_id, run_state=RunState.WAITING_ADMISSION)
    delay = CAPACITY_WAIT_INITIAL
    waited = 0.0
    verdict = parse_precheck(await precheck_or_none(billing, record, session_id))
    while (
        verdict.kind == "rejected"
        and verdict.code == BILLING_CONCURRENCY_LIMIT
        and waited < CAPACITY_WAIT_LIMIT
    ):
        if (closed := locally_closed_code(pending, record.reply_id)) is not None:
            return PrecheckVerdict(kind="rejected", code=closed)
        await asyncio.sleep(delay)
        waited += delay
        delay = min(delay * 2, CAPACITY_WAIT_MAX)
        # 睡眠期间本地可能已终态/拒绝：不得再发起新的云端预检
        if (closed := locally_closed_code(pending, record.reply_id)) is not None:
            return PrecheckVerdict(kind="rejected", code=closed)
        verdict = parse_precheck(await precheck_or_none(billing, record, session_id))
    if verdict.kind == "accepted":
        if (closed := locally_closed_code(pending, record.reply_id)) is not None:
            coordinator.release_orphan_batch(record.reply_id)
            return PrecheckVerdict(kind="rejected", code=closed)
        try:
            pending.transition(record.reply_id, run_state=RunState.RUNNING)
        except PendingReplyStateError:
            closed = locally_closed_code(pending, record.reply_id)
            if closed is None:
                return PrecheckVerdict(kind="rejected", code=BILLING_CONCURRENCY_LIMIT)
            coordinator.release_orphan_batch(record.reply_id)
            return PrecheckVerdict(kind="rejected", code=closed)
        return verdict
    if (closed := locally_closed_code(pending, record.reply_id)) is not None:
        return PrecheckVerdict(kind="rejected", code=closed)
    pending.transition(record.reply_id, run_state=RunState.RUNNING)
    return verdict
