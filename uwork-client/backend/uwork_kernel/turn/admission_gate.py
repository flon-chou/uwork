"""轮次预检与准入结果处理。"""

from __future__ import annotations

from collections.abc import AsyncGenerator
from pathlib import Path
from typing import Any

from agentscope.event import CustomEvent

from uwork_kernel.turn.admission_support import (
    BillingStopError,
    locally_closed_code,
    precheck_or_none,
)
from uwork_kernel.turn.capacity_wait import await_capacity
from uwork_kernel.turn.contract import (
    CUSTOM_ADMISSION_REJECTED,
    CUSTOM_ADMISSION_UNKNOWN,
    UNKNOWN_ADMISSION_CODE,
    UNKNOWN_ADMISSION_DETAIL,
    UNKNOWN_ADMISSION_MESSAGE,
    BatchState,
    admission_detail,
    record_expires_at,
)
from uwork_kernel.turn.ledger import (
    BILLING_CONCURRENCY_LIMIT,
    BILLING_ROUND_INVALID,
    PrecheckVerdict,
    parse_precheck,
)


async def admission_gate(
    *,
    billing: Any,
    pending: Any,
    coordinator: Any,
    record: Any,
    reply_id: str,
    session_id: str,
    billable: bool,
    client_message_id: str | None,
    db_path: Path,
) -> AsyncGenerator[Any, None]:
    """通过时无产出；明确拒绝/未知时 yield CUSTOM 相对事件并抛 BillingStopError。"""
    if not billable:
        return
    verdict = parse_precheck(await precheck_or_none(billing, record, session_id))
    if (
        verdict.kind == "rejected"
        and verdict.code == BILLING_CONCURRENCY_LIMIT
        and client_message_id is None
    ):  # 仅内部轮等待；交互轮容量拒绝即显式失败
        verdict = await await_capacity(
            billing=billing, pending=pending, coordinator=coordinator,
            record=record, session_id=session_id,
        )
    if verdict.kind == "accepted":
        closed = locally_closed_code(pending, reply_id)
        if closed is not None:
            # 预检已建云批次而本地已收口：只持久关闭意图，交由 outbox 统一投递
            coordinator.release_orphan_batch(reply_id)
            verdict = PrecheckVerdict(kind="rejected", code=closed)
    if verdict.kind == "rejected":
        # 明确拒绝：先 coordinator 标 admission_rejected，再发 CUSTOM（§8.3）
        await coordinator.mark_terminal(
            reply_id,
            product_state="admission_rejected",
            finished_reason=None,
            stop_reason=verdict.code,
        )
        yield CustomEvent(
            name=CUSTOM_ADMISSION_REJECTED,
            value={
                "reply_id": reply_id,
                "code": verdict.code or "",
                "detail": admission_detail(verdict.code),
            },
        )
        raise BillingStopError(
            verdict.code or BILLING_ROUND_INVALID,
            f"云端预检拒绝（{verdict.code}）：本轮不产生模型调用与费用",
            stop_reason=verdict.code,
        )
    if verdict.kind == "unknown":
        # 网络/5xx 未知：保持 unknown 并停止模型调用，由恢复/outbox 核对
        pending.transition(
            reply_id, batch_state=BatchState.UNKNOWN, admission_status="unknown",
        )
        yield CustomEvent(
            name=CUSTOM_ADMISSION_UNKNOWN,
            value={"reply_id": reply_id, "detail": UNKNOWN_ADMISSION_DETAIL},
        )
        raise BillingStopError(UNKNOWN_ADMISSION_CODE, UNKNOWN_ADMISSION_MESSAGE)
    pending.transition(
        reply_id, batch_state=BatchState.YES, admission_status="accepted",
    )
    record_expires_at(db_path, reply_id, verdict.expires_at)
