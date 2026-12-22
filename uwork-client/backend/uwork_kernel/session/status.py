"""官方会话状态收敛：陈旧停驻态的判定与官方 interrupt 收尾。

官方 ``get_session_status`` 由持久化 ``AgentState.context`` 尾部推导停驻态；
失败轮可能在回复已终态后留下 ASKING 工具调用，使会话永久停在
``awaiting_permission/awaiting_external_result``，且重启不消失。产品侧以
``business_pending_reply`` 未终态行判定「确有未收尾执行轮」：没有未收尾轮
的停驻态是残留，按 idle 语义放行删除/编辑，并在快照、重试时经官方幂等
``interrupt`` 收敛（补假工具结果、关闭 ASKING，空闲时 no-op）。
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

from uwork_kernel.platform.safe_log import safe_error_name, safe_stack_frames
from uwork_kernel.turn.contract import PARKED_STATUSES

logger = logging.getLogger(__name__)

_REPAIR_ATTEMPTS = 10
_REPAIR_INTERVAL_SECONDS = 0.1


def has_unresolved_round(
    pending: Any,
    store: Any,
    account_id: str,
    session_id: str,
    *,
    exclude_client_message_id: str | None = None,
) -> bool:
    """本地未收尾轮：非终态 pending 或 dispatching/unknown dispatch（可排除对账自身）。"""
    if any(record.session_id == session_id for record in pending.list_nonterminal()):
        return True
    return any(
        dispatch.status in ("dispatching", "unknown")
        and dispatch.client_message_id != exclude_client_message_id
        for dispatch in store.list_by_owner(account_id, "session", session_id)
    )


def effective_status(raw_status: str, *, has_unresolved_round: bool) -> str:
    """停驻态仅在存在未收尾执行轮时成立；否则按 idle 处理。"""
    if raw_status in PARKED_STATUSES and not has_unresolved_round:
        return "idle"
    return raw_status


async def _read_status(official: Any, agent_id: str, session_id: str) -> str | None:
    try:
        body = await official.status(agent_id, session_id)
    except Exception as exc:
        logger.info(
            "官方状态读取失败 session=%s error=%s stack=%s",
            session_id, safe_error_name(exc), safe_stack_frames(exc),
        )
        return None
    return str(body.get("status") or "")


async def repair_stale_parked(
    official: Any,
    pending: Any,
    store: Any,
    account_id: str,
    agent_id: str,
    session_id: str,
    *,
    raw_status: str,
    exclude_client_message_id: str | None = None,
    attempts: int = _REPAIR_ATTEMPTS,
    interval_seconds: float = _REPAIR_INTERVAL_SECONDS,
) -> str:
    """无未收尾轮的停驻态经官方 interrupt 收敛，返回产品有效状态。

    interrupt 前紧邻重读状态并复查本地未收尾轮，缩小与并发新轮的竞态；
    轮询只把 idle 当收敛（running 可能是清理运行，继续等）。超时或中断失败
    按 idle 投影（产品真源是无未收尾轮），原始停驻值只进日志。
    """
    if raw_status not in PARKED_STATUSES:
        return raw_status
    if has_unresolved_round(
        pending, store, account_id, session_id,
        exclude_client_message_id=exclude_client_message_id,
    ):
        return raw_status
    latest = await _read_status(official, agent_id, session_id)
    if latest is None:
        return "idle"
    if latest not in PARKED_STATUSES:
        return latest
    if has_unresolved_round(
        pending, store, account_id, session_id,
        exclude_client_message_id=exclude_client_message_id,
    ):
        return latest
    try:
        await official.interrupt(agent_id, session_id)
    except Exception as exc:
        logger.warning(
            "官方停驻态收尾失败 session=%s error=%s stack=%s",
            session_id, safe_error_name(exc), safe_stack_frames(exc),
        )
        return "idle"
    for _ in range(attempts):
        latest = await _read_status(official, agent_id, session_id)
        if latest == "idle":
            return latest
        if latest is None:
            return "idle"
        if has_unresolved_round(
            pending, store, account_id, session_id,
            exclude_client_message_id=exclude_client_message_id,
        ):
            return latest
        await asyncio.sleep(interval_seconds)
    logger.info("官方停驻态未在等待窗口内收敛 session=%s", session_id)
    return "idle"


async def repair_stale_parked_before_send(
    official: Any,
    pending: Any,
    store: Any,
    account_id: str,
    agent_id: str,
    session_id: str,
    exclude_client_message_id: str | None = None,
) -> str | None:
    """发送/对账前陈旧停驻自愈；真实 HITL 挂起与其他在途 dispatch 不动。"""
    if has_unresolved_round(
        pending, store, account_id, session_id,
        exclude_client_message_id=exclude_client_message_id,
    ):
        return None
    raw = await _read_status(official, agent_id, session_id)
    if raw in PARKED_STATUSES:
        return await repair_stale_parked(
            official,
            pending,
            store,
            account_id,
            agent_id,
            session_id,
            raw_status=raw,
            exclude_client_message_id=exclude_client_message_id,
        )
    return raw


async def edit_block_reason(
    official: Any,
    pending: Any,
    store: Any,
    account_id: str,
    agent_id: str,
    session_id: str,
) -> str | None:
    """编辑前置拒绝原因：官方 running/真实停驻/队列非空；陈旧停驻放行。"""
    body = await official.status(agent_id, session_id)
    raw = str(body.get("status") or "")
    if raw in PARKED_STATUSES:
        if has_unresolved_round(pending, store, account_id, session_id):
            return "会话存在未收尾执行轮，禁止编辑"
    elif raw != "idle":
        return "会话非 idle，禁止编辑"
    if await official.queue(agent_id, session_id):
        return "官方待发送队列非空，禁止编辑"
    return None