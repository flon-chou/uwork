"""内部轮容量等待与准入结果收口。

预检事实边界（复审阻断 2）：429 只证明当次请求未建批，睡眠窗口可沿用已确认
``batch_state=no``；每次发起新请求前按本轮未收口版本条件恢复 ``unknown``/在途
认知；新请求未决（网络/5xx）保持 unknown（R-15）。accepted 决定只由
``admission_gate`` 统一条件写（错失且已收口交 release_orphan_batch）。
"""

from __future__ import annotations

import asyncio
from typing import Any

from uwork_kernel.turn.admission_support import (
    locally_closed_code,
    mark_precheck_no_batch,
    precheck_or_none,
    restore_precheck_unknown,
    restore_running,
)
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
    *,
    billing: Any,
    pending: Any,
    record: Any,
    session_id: str,
    concurrency_group: str | None = None,
) -> PrecheckVerdict:
    if (closed := locally_closed_code(pending, record.reply_id)) is not None:
        return PrecheckVerdict(kind="rejected", code=closed)
    try:
        pending.transition(record.reply_id, run_state=RunState.WAITING_ADMISSION)
    except PendingReplyStateError:
        closed = locally_closed_code(pending, record.reply_id)
        if closed is not None:
            return PrecheckVerdict(kind="rejected", code=closed)
    delay = CAPACITY_WAIT_INITIAL
    waited = 0.0
    while True:
        # 每个新请求前恢复 unknown/在途：未决不能沿用已确认 no
        if (closed := restore_precheck_unknown(pending, record.reply_id)) is not None:
            return PrecheckVerdict(kind="rejected", code=closed)
        verdict = parse_precheck(await precheck_or_none(
            billing, record, session_id, concurrency_group=concurrency_group
        ))
        if not (
            verdict.kind == "rejected"
            and verdict.code == BILLING_CONCURRENCY_LIMIT
        ):
            break
        # 明确 429：当次云端未建批；睡眠窗口回落已确认 no（下一请求前恢复 unknown）
        if (closed := mark_precheck_no_batch(pending, record.reply_id)) is not None:
            return PrecheckVerdict(kind="rejected", code=closed)
        if waited >= CAPACITY_WAIT_LIMIT:
            break
        await asyncio.sleep(delay)
        waited += delay
        delay = min(delay * 2, CAPACITY_WAIT_MAX)
    if verdict.kind == "accepted":
        # accepted 决定由 admission_gate 统一条件写（含 run_state/batch_state/expires）
        return verdict
    if (closed := restore_running(pending, record.reply_id)) is not None:
        return PrecheckVerdict(kind="rejected", code=closed)
    return verdict
