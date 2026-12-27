"""轮次预检与准入结果处理。"""

from __future__ import annotations

from collections.abc import AsyncGenerator
from pathlib import Path
from typing import Any

from agentscope.event import CustomEvent

from uwork_kernel.turn.admission_support import (
    BillingStopError,
    mark_precheck_no_batch,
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
    RunState,
    admission_detail,
    record_expires_at,
)
from uwork_kernel.turn.ledger import (
    BILLING_CONCURRENCY_LIMIT,
    BILLING_INSUFFICIENT_CREDIT,
    BILLING_QUOTA_EXCEEDED,
    BILLING_ROUND_INVALID,
    BILLING_SUBJECT_SUSPENDED,
    PrecheckVerdict,
    parse_precheck,
)
from uwork_kernel.turn.store import PendingReplyStateError

_ADMISSION_STATES = (RunState.TERMINAL, RunState.ADMISSION_REJECTED)
_TERMINAL_WAKE_CODES: frozenset[str] = frozenset({
    BILLING_INSUFFICIENT_CREDIT,
    BILLING_QUOTA_EXCEEDED,
    BILLING_SUBJECT_SUSPENDED,
})


def _closed_code(record: Any) -> str:
    return record.stop_reason if record.stop_reason else BILLING_CONCURRENCY_LIMIT


def _commit_accepted(
    *, pending: Any, coordinator: Any, db_path: Path, reply_id: str,
    verdict: PrecheckVerdict,
) -> PrecheckVerdict:
    """accepted 决定条件写（run_state/batch_state/admission_status＋expires_at 同事务后置）。

    条件写错失且本地已收口／已在收口态＝已知云端批次：交 release_orphan_batch
    持久批次存在与唯一关闭意图（不改本地终态）；未收口版本变化按最新版本重试。
    """
    while True:
        record = pending.get(reply_id)
        if record is None:
            return PrecheckVerdict(kind="rejected", code=BILLING_CONCURRENCY_LIMIT)
        if record.run_state in _ADMISSION_STATES:
            coordinator.release_orphan_batch(reply_id)
            return PrecheckVerdict(kind="rejected", code=_closed_code(record))
        try:
            pending.transition(
                reply_id,
                run_state=RunState.RUNNING,
                batch_state=BatchState.YES,
                admission_status="accepted",
                expected_local_version=record.local_version,
            )
        except PendingReplyStateError:
            latest = pending.get(reply_id)
            if latest is not None and latest.run_state in _ADMISSION_STATES:
                coordinator.release_orphan_batch(reply_id)
                return PrecheckVerdict(kind="rejected", code=_closed_code(latest))
            continue
        record_expires_at(db_path, reply_id, verdict.expires_at)
        return verdict


def _mark_admission_unknown(pending: Any, reply_id: str) -> None:
    """未决（网络/5xx）：保持/转 unknown 认知；已收口不回退覆盖。"""
    while True:
        record = pending.get(reply_id)
        if record is None or record.run_state in _ADMISSION_STATES:
            return
        if record.batch_state == BatchState.UNKNOWN and record.admission_status == "unknown":
            return
        try:
            pending.transition(
                reply_id, batch_state=BatchState.UNKNOWN, admission_status="unknown",
                expected_local_version=record.local_version,
            )
            return
        except PendingReplyStateError:
            continue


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
    concurrency_group: str | None = None,
    wake_gate: Any = None,
) -> AsyncGenerator[Any, None]:
    """通过时无产出；明确拒绝/未知时 yield CUSTOM 相对事件并抛 BillingStopError。"""
    if not billable:
        return
    verdict = parse_precheck(await precheck_or_none(
        billing, record, session_id, concurrency_group=concurrency_group
    ))
    if (
        verdict.kind == "rejected"
        and verdict.code == BILLING_CONCURRENCY_LIMIT
        and client_message_id is None
    ):  # 仅内部轮等待；交互轮容量拒绝即显式失败
        # 云端明确 429 拒绝容量时未建批：睡眠窗口可沿用 no（新请求前 restore unknown）
        mark_precheck_no_batch(pending, reply_id)
        verdict = await await_capacity(
            billing=billing, pending=pending, record=record, session_id=session_id,
            concurrency_group=concurrency_group,
        )
    if verdict.kind == "accepted":
        verdict = _commit_accepted(
            pending=pending, coordinator=coordinator, db_path=db_path,
            reply_id=reply_id, verdict=verdict,
        )
    if verdict.kind == "rejected":
        if wake_gate is not None and (verdict.code or "") in _TERMINAL_WAKE_CODES:
            wake_gate.block(session_id)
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
        _mark_admission_unknown(pending, reply_id)
        yield CustomEvent(
            name=CUSTOM_ADMISSION_UNKNOWN,
            value={"reply_id": reply_id, "detail": UNKNOWN_ADMISSION_DETAIL},
        )
        raise BillingStopError(UNKNOWN_ADMISSION_CODE, UNKNOWN_ADMISSION_MESSAGE)
