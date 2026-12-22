"""产品执行轮契约：枚举、上下文解析、终态映射与 outbox 载荷（Task 4）。

真源：设计 §7.2/§8.3/§11.1/§11.4、软件设计 §2.7.2。本模块只定义无网络
副作用的轮契约与小型持久化 helper；统一封账编排由 ``chat_round`` 承担。
"""

from __future__ import annotations

import json
import secrets
import sqlite3
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from enum import StrEnum
from pathlib import Path
from typing import Any, Final

from uwork_kernel.model.custom_store import BYOK_MODEL_PREFIX
from uwork_kernel.platform.db import tx_db
from uwork_kernel.turn.ledger import (
    BILLING_INSUFFICIENT_CREDIT,
    BILLING_PRECHECK_REQUIRED,
)
from uwork_kernel.turn.store import PendingReplyRecord


class BatchState(StrEnum):
    """云端结算批次认知（business_pending_reply.batch_state 值域）。"""

    YES = "yes"
    NO = "no"
    UNKNOWN = "unknown"


class RunState(StrEnum):
    """产品执行状态（business_pending_reply.run_state 值域）。"""

    RUNNING = "running"
    AWAITING_PERMISSION = "awaiting_permission"
    RESUMED = "resumed"
    WAITING_ADMISSION = "waiting_admission"
    ADMISSION_REJECTED = "admission_rejected"
    TERMINAL = "terminal"


CUSTOM_DISPATCH_STARTED: Final = "chat_dispatch_started"
CUSTOM_ADMISSION_REJECTED: Final = "chat_admission_rejected"
CUSTOM_ADMISSION_UNKNOWN: Final = "chat_admission_unknown"

# 云端批次终态（RoundReadResponse.status；§11.5 closed/stopped/expired 即终态证据）
CLOUD_TERMINAL_STATUSES: Final[frozenset[str]] = frozenset({"closed", "stopped", "expired"})

# 官方会话停驻态（官方 status 的两值）；无本地未收尾轮时属失败轮残留的陈旧停驻
PARKED_STATUSES: Final[frozenset[str]] = frozenset(
    {"awaiting_permission", "awaiting_external_result"}
)


@dataclass(frozen=True, slots=True)
class PendingReplyView:
    """pending 行的最小投影（RoundCloseCoordinator 返回面）。"""

    reply_id: str
    session_id: str
    run_state: str
    stop_reason: str | None
    local_version: int
    batch_state: str


def view_of(record: PendingReplyRecord) -> PendingReplyView:
    return PendingReplyView(
        reply_id=record.reply_id,
        session_id=record.session_id,
        run_state=record.run_state,
        stop_reason=record.stop_reason,
        local_version=record.local_version,
        batch_state=record.batch_state,
    )


# 产品态 → 兜底 finished_reason（调用方未给出原因时按产品态推导）
_PRODUCT_FINISHED: Final[dict[str, str]] = {
    "completed": "completed",
    "interrupted": "interrupted",
    "expired": "interrupted",
    "stopped": "partial_due_to_credit",
    "error": "error",
}
_KNOWN_FINISHED: Final[frozenset[str]] = frozenset(
    {"completed", "interrupted", "exceed_max_iters", "partial_due_to_credit", "error"}
)
SAFE_STOP_REASON: Final = "billing_stopped"


def terminal_mapping(
    product_state: str,
    finished_reason: str | None,
    stop_reason: str | None,
) -> tuple[str | None, str | None]:
    """归一化 (finished_reason, stop_reason) 为云端 close 契约值域。

    ``exceed_max_iters`` 按 completed 收敛；无具体停止原因时 stopped 取安全值
    ``billing_stopped``。未知/历史异常原因按 error 处理，不得伪装成功。
    """
    if product_state == "admission_rejected":
        return None, stop_reason
    finished = finished_reason
    if finished == "exceed_max_iters":
        finished = "completed"
    elif finished is None:
        finished = _PRODUCT_FINISHED.get(product_state, "error")
    elif finished not in _KNOWN_FINISHED:
        finished = "error"
    if stop_reason is not None:
        return finished, stop_reason
    if finished in ("completed", "interrupted") and product_state not in ("expired", "stopped"):
        return finished, None
    if product_state == "expired":
        return finished, "expired"
    if finished == "partial_due_to_credit":
        return finished, SAFE_STOP_REASON
    return finished, "error"


@dataclass(frozen=True, slots=True)
class ResolvedContext:
    """一轮的计费上下文：空间归属、实际 model_id 与计费义务。"""

    space_id: str | None
    model_id: str | None
    billable: bool


WorkspaceSpaceOf = Callable[[str], "tuple[str, str] | None"]


class RoundContextResolver:
    """从工作区实例的空间归属与 agent.model 解析本轮计费上下文。"""

    def __init__(self, workspace_space_of: WorkspaceSpaceOf) -> None:
        self._workspace_space_of = workspace_space_of

    def resolve(self, workspace_id: str | None, agent: Any) -> ResolvedContext:
        space = self._workspace_space_of(workspace_id) if workspace_id else None
        space_id = space[0] if space is not None else None
        model = getattr(agent, "model", None)
        preference_key = str(getattr(model, "preference_key", "") or "")
        model_name = str(getattr(model, "model", "") or "")
        if preference_key.startswith(BYOK_MODEL_PREFIX):
            return ResolvedContext(space_id=space_id, model_id=preference_key, billable=False)
        return ResolvedContext(space_id=space_id, model_id=model_name or None, billable=True)


def is_byok_model(agent: Any) -> bool:
    """agent.model 是否 BYOK 凭证模型（byok: 前缀；同官方 reply_id、免云端）。"""
    model = getattr(agent, "model", None)
    return str(getattr(model, "preference_key", "") or "").startswith(BYOK_MODEL_PREFIX)


def _utc_now() -> str:
    return datetime.now(UTC).isoformat()


_OUTBOX_COLUMNS = (
    "id, reply_id, payload_json, status, attempt_count, next_attempt_at,"
    " created_at, round_kind"
)


def outbox_payload(
    reply_id: str,
    session_id: str,
    finished: str | None,
    stop: str | None,
    *,
    round_kind: str = "chat",
) -> str:
    """settle outbox 载荷（interrupt 同款 ``kind=round_settle`` 约定）。"""
    return json.dumps(
        {
            "kind": "round_settle",
            "reply_id": reply_id,
            "session_id": session_id,
            "finished_reason": finished,
            "stop_reason": stop,
            "round_kind": round_kind,
            "occurred_at": _utc_now(),
        },
        ensure_ascii=False,
        sort_keys=True,
    )


def insert_outbox_row(
    conn: sqlite3.Connection,
    reply_id: str,
    session_id: str,
    finished: str | None,
    stop: str | None,
    *,
    round_kind: str = "chat",
) -> bool:
    """单事务写入一条 settle outbox（reply_id 唯一，重复收尾不重复入列）。"""
    now = _utc_now()
    cursor = conn.execute(
        "INSERT OR IGNORE INTO business_settle_outbox (" + _OUTBOX_COLUMNS + ")"
        " VALUES (?, ?, ?, 'pending', 0, ?, ?, ?)",
        (
            f"stl{secrets.token_hex(5)}",
            reply_id,
            outbox_payload(
                reply_id, session_id, finished, stop, round_kind=round_kind
            ),
            now,
            now,
            round_kind,
        ),
    )
    return cursor.rowcount > 0


def record_expires_at(db_path: Path, reply_id: str, expires_at: str | None) -> None:
    """accepted 预检快照的 ``expires_at`` 落列；实际变更才递增 local_version。"""
    with tx_db(db_path) as conn:
        row = conn.execute(
            "SELECT expires_at FROM business_pending_reply WHERE reply_id=?"
            " AND run_state NOT IN ('terminal','admission_rejected')",
            (reply_id,),
        ).fetchone()
        if row is None or row[0] == expires_at:
            return
        conn.execute(
            "UPDATE business_pending_reply SET expires_at=?,"
            " local_version=local_version+1 WHERE reply_id=?",
            (expires_at, reply_id),
        )


def product_state_of_finished(finished_reason: str | None) -> str:
    """云端/本地 finished_reason → 产品态（恢复与 sweep 的反查方向）。"""
    if finished_reason in ("completed", "exceed_max_iters"):
        return "completed"
    if finished_reason == "interrupted":
        return "interrupted"
    if finished_reason == "partial_due_to_credit":
        return "stopped"
    return "error"


def event_type(event: Any) -> str:
    return str(getattr(event, "type", "") or "")


def client_message_id_of(input_kwargs: dict[str, Any]) -> str | None:
    """从官方输入消息 metadata 提取 client_message_id（无则不带）。"""
    inputs = input_kwargs.get("inputs")
    if isinstance(inputs, list):
        candidates: list[Any] = inputs
    elif inputs is not None and hasattr(inputs, "metadata"):
        candidates = [inputs]
    else:
        candidates = []
    for item in candidates:
        metadata = getattr(item, "metadata", None)
        if isinstance(metadata, dict):
            value = metadata.get("client_message_id")
            if isinstance(value, str) and value:
                return value
    return None


def official_terminal_args(event: Any) -> tuple[str, str | None, str | None]:
    """官方 REPLY_END → (product_state, finished, stop)；未知原因按 error。"""
    reason = getattr(event, "finished_reason", None)
    if reason == "completed":
        return "completed", "completed", None
    if reason == "interrupted":
        return "interrupted", "interrupted", None
    if reason == "exceed_max_iters":
        return "completed", "completed", None
    if reason == "error":
        return "error", "error", "error"
    return "error", "error", "error"


def billing_stop_args(
    code: str, stop_reason: str | None
) -> tuple[str, str | None, str | None]:
    """checkpoint 拒绝/迟到终态 → 终态映射入参（设计 §11.4 全表）。"""
    if stop_reason == "completed":
        return "completed", "completed", None
    if stop_reason == "interrupted":
        return "interrupted", "interrupted", None
    if stop_reason == "exceed_max_iters":
        return "completed", "completed", None
    if stop_reason == SAFE_STOP_REASON:
        return "stopped", "partial_due_to_credit", SAFE_STOP_REASON
    if stop_reason in ("partial_due_to_credit", "credit_exhausted"):
        stop = stop_reason if stop_reason == "credit_exhausted" else SAFE_STOP_REASON
        return "stopped", "partial_due_to_credit", stop
    if stop_reason in ("quota_exhausted", "permission_revoked"):
        return "stopped", "error", stop_reason
    if stop_reason == "expired":
        return "expired", "interrupted", "expired"
    if stop_reason == "error":
        return "error", "error", "error"
    if code == BILLING_INSUFFICIENT_CREDIT:
        return "stopped", "partial_due_to_credit", stop_reason or SAFE_STOP_REASON
    return "error", "error", "error"


def dispatch_value(client_message_id: str | None, reply_id: str) -> dict[str, str]:
    """chat_dispatch_started 载荷：只含 client_message_id/reply_id。"""
    value = {"reply_id": reply_id}
    if client_message_id:
        value["client_message_id"] = client_message_id
    return value


def admission_detail(code: str | None) -> str:
    """拒绝 CUSTOM 的安全原因文案（不透传云端原始 detail）。"""
    if code == BILLING_INSUFFICIENT_CREDIT:
        return "积分余额不足，无法开始本轮回复"
    return "云端计费预检未通过，本轮未开始"


UNKNOWN_ADMISSION_CODE: Final = BILLING_PRECHECK_REQUIRED
UNKNOWN_ADMISSION_DETAIL: Final = "云端预检不可达，费用待恢复核对"
UNKNOWN_ADMISSION_MESSAGE: Final = (
    "云端预检未决（网络/5xx）：本轮停止模型调用，由恢复/outbox 核对"
)


def expires_at_elapsed(expires_at: str) -> bool:
    """accepted 快照租期是否已过；解析失败按未过。"""
    try:
        moment = datetime.fromisoformat(expires_at)
    except ValueError:
        return False
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=UTC)
    return moment <= datetime.now(UTC)
