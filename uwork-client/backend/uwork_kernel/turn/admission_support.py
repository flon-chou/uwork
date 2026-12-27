"""计费中间件的轮内辅助：轮归属种入、云端预检与 best-effort 状态同步、异常路径收尾。

这些动作或无中间件实例状态、或只依赖单一协作者，从 ``BillingRoundMiddleware``
抽出后中间件本体只保留轮生命周期编排。
"""

from __future__ import annotations

from typing import Any

import httpx

from uwork_kernel.platform.errors import SPACE_SESSION_UNBOUND
from uwork_kernel.turn.contract import BatchState, RunState
from uwork_kernel.turn.ledger import BILLING_CONCURRENCY_LIMIT
from uwork_kernel.turn.store import PendingReplyStateError


def closed_code_of(record: Any) -> str | None:
    """本地记录已终态/准入拒绝时返回停止码（优先记录 stop_reason），否则 None。"""
    if record is None or record.run_state in (
        RunState.TERMINAL, RunState.ADMISSION_REJECTED,
    ):
        return (record.stop_reason if record is not None and record.stop_reason else
                BILLING_CONCURRENCY_LIMIT)
    return None


def locally_closed_code(pending: Any, reply_id: str) -> str | None:
    """本地已终态/准入拒绝时返回停止码（优先记录 stop_reason），否则 None。"""
    return closed_code_of(pending.get(reply_id))


def restore_precheck_unknown(pending: Any, reply_id: str) -> str | None:
    """发起新的云端预检前：本轮未收口版本条件恢复 unknown/在途认知；已收口返回停止码。

    429 只证明当次请求未建批，不能覆盖下一次在途请求的未知事实（R-15）。
    """
    while True:
        record = pending.get(reply_id)
        if (closed := closed_code_of(record)) is not None:
            return closed
        assert record is not None
        if record.batch_state == BatchState.UNKNOWN:
            return None
        try:
            pending.transition(
                reply_id, batch_state=BatchState.UNKNOWN,
                expected_local_version=record.local_version,
            )
            return None
        except PendingReplyStateError:
            continue


def mark_precheck_no_batch(pending: Any, reply_id: str) -> str | None:
    """明确预检拒绝（云端当次未建批）：在等待窗口条件落已确认 no-batch。"""
    while True:
        record = pending.get(reply_id)
        if (closed := closed_code_of(record)) is not None:
            return closed
        assert record is not None
        if record.batch_state == BatchState.NO:
            return None
        try:
            pending.transition(
                reply_id, batch_state=BatchState.NO,
                expected_local_version=record.local_version,
            )
            return None
        except PendingReplyStateError:
            continue


def restore_running(pending: Any, reply_id: str) -> str | None:
    """等待结束后恢复 run_state=running（条件写；已收口返回停止码）。"""
    while True:
        record = pending.get(reply_id)
        if (closed := closed_code_of(record)) is not None:
            return closed
        assert record is not None
        if record.run_state == RunState.RUNNING:
            return None
        try:
            pending.transition(
                reply_id, run_state=RunState.RUNNING,
                expected_local_version=record.local_version,
            )
            return None
        except PendingReplyStateError:
            continue


def latest_running_reply(pending: Any, session_id: str) -> str | None:
    """无实例轮上下文时按会话取最近非终态轮（标题/压缩等辅助调用兜底）。"""
    for record in pending.list_nonterminal():
        if record.session_id == session_id:
            return str(record.reply_id)
    return None


def seed_reply_hint(agent: Any, reply_id: str) -> None:
    """网关归属模型种入官方轮归属（X-UWork-Reply-Id 协议头同源）。

    判据：模型对象带 ``reply_hint`` 归属槽位（平台网关模型与 BYOK 网关
    模型家族同面）；非网关模型不种。
    """
    model = getattr(agent, "model", None)
    if model is None or getattr(model, "reply_hint", None) is None:
        return
    model.reply_hint = reply_id


async def precheck_or_none(
    billing: Any,
    record: Any,
    session_id: str,
    *,
    concurrency_group: str | None = None,
) -> httpx.Response | None:
    """云端预检；网络失败返回 None（parse_precheck 判 unknown）。"""
    if record.space_id is None or record.model_id is None:
        # 无空间关联的平台模型无法预检（§8.3：会话须先绑定空间）
        return httpx.Response(
            409,
            json={"code": SPACE_SESSION_UNBOUND},
            headers={"content-type": "application/problem+json"},
        )
    try:
        extra: dict[str, Any] = (
            {"concurrency_group": concurrency_group} if concurrency_group else {}
        )
        response: httpx.Response | None = await billing.precheck(
            record.reply_id,
            session_id,
            record.space_id,
            record.model_id,
            **extra,
        )
        return response
    except Exception:
        return None


async def best_effort_awaiting(billing: Any, reply_id: str) -> None:
    """云端执行状态转 awaiting_permission（新轮 state_version=1 起步）。"""
    try:
        await billing.transition_execution(reply_id, "awaiting_permission", 1)
    except Exception:
        return  # best-effort：失败不阻断 HITL，恢复/outbox 再收敛


async def mark_quietly(
    coordinator: Any, reply_id: str, args: tuple[str, str | None, str | None]
) -> None:
    """异常路径收尾：保留原始异常语义，收尾失败不掩盖主错误。"""
    try:
        await coordinator.mark_terminal(
            reply_id,
            product_state=args[0],
            finished_reason=args[1],
            stop_reason=args[2],
        )
    except Exception:
        return

class BillingStopError(Exception):
    """内核层计费拒绝（§5.6 三层拦截之内核层）。"""

    def __init__(self, code: str, message: str, stop_reason: str | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.stop_reason = stop_reason
