"""自动任务执行报告构建与终态判定（§10.7）。"""

from __future__ import annotations

import math
import re
from typing import Any

from uwork_kernel.automation.schedule import parse_moment
from uwork_kernel.automation.store import OccurrenceRow
from uwork_kernel.turn.ledger import (
    BILLING_QUOTA_EXCEEDED,
    BILLING_ROUND_INVALID,
    BILLING_SUBJECT_SUSPENDED,
)

SUMMARY_MAX = 500
FAILURE_INTERRUPTED = "interrupted"
FAILURE_TASK_DISABLED = "task_disabled"
FAILURE_TASK_DELETED = "task_deleted"
FAILURE_EXECUTION = "execution_error"
FAILURE_EXPIRED = "expired"

_FALLBACK_DONE = "任务已完成。"
_FALLBACK_PARTIAL = "积分不足，已提前收尾。"
_FALLBACK_FAILED = "任务执行失败，未生成回复。"


def _clean(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def truncate_summary(text: str) -> str:
    collapsed = _clean(text)
    if len(collapsed) <= SUMMARY_MAX:
        return collapsed
    return collapsed[: SUMMARY_MAX - 1] + "…"


def extract_reply_text(message: dict[str, Any] | None) -> str:
    """从官方 assistant 消息提取文本块（忽略工具调用等非文本块）。"""
    if not isinstance(message, dict):
        return ""
    content = message.get("content")
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        return ""
    parts: list[str] = []
    for block in content:
        if not isinstance(block, dict):
            continue
        if block.get("type") == "text" and isinstance(block.get("text"), str):
            parts.append(str(block["text"]))
    return "\n".join(parts)


def summary_from_history(history: dict[str, Any] | None, reply_id: str | None) -> str | None:
    """从已有回复提取摘要；不额外发起模型总结调用（§10.7）。

    reply_id 是紧邻本轮用户消息的首条 assistant 消息，多步工具轮次下它往往只有
    工具调用块；最终答复在本轮末尾，故取到下一条用户消息为止的最后一条正文。
    """
    if not history or not reply_id:
        return None
    messages = history.get("messages", [])
    start = next(
        (index for index, item in enumerate(messages)
         if str(item.get("id")) == str(reply_id)),
        None,
    )
    if start is None:
        return None
    text = ""
    for item in messages[start:]:
        if item.get("role") == "user":
            break
        if item.get("role") != "assistant":
            continue
        extracted = extract_reply_text(item)
        if extracted.strip():
            text = extracted
    return truncate_summary(text) if text else None


def outcome_from_record(record: Any) -> tuple[str, str | None, bool]:
    """本地 pending 行 → (occurrence 状态, failure_reason, partial_due_to_credit)。"""
    if record.run_state == "admission_rejected":
        return "failed", record.stop_reason or BILLING_ROUND_INVALID, False
    if record.run_state != "terminal":
        return "failed", FAILURE_EXECUTION, False
    finished = record.close_finished_reason
    stop = record.stop_reason
    if finished == "partial_due_to_credit" or stop in (
        "billing_stopped",
        "partial_due_to_credit",
        "credit_exhausted",
    ):
        return "done", None, True
    if stop == "quota_exhausted":
        return "failed", BILLING_QUOTA_EXCEEDED, False
    if stop == "permission_revoked":
        return "failed", BILLING_SUBJECT_SUSPENDED, False
    if finished in (None, "", "completed", "exceed_max_iters") and stop in (None, ""):
        return "done", None, False
    if finished == "interrupted" or stop == "interrupted":
        return "failed", FAILURE_INTERRUPTED, False
    if stop == "expired" or finished == "expired":
        return "failed", FAILURE_EXPIRED, False
    if stop in (None, "", "error"):
        return "failed", FAILURE_EXECUTION, False
    return "failed", str(stop), False


def failure_code_of(exc: BaseException, *, default: str = FAILURE_EXECUTION) -> str:
    code = getattr(exc, "code", None)
    return str(code) if isinstance(code, str) and code else default


def _number(value: Any) -> int | float:
    if isinstance(value, bool) or value is None:
        return 0
    if isinstance(value, int):
        return value
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return 0
    if not math.isfinite(parsed) or parsed == 0:
        return 0
    if parsed.is_integer():
        return int(parsed)
    return round(parsed, 4)


def credits_of_round(cloud_round: Any) -> int | float:
    """云端轮读 → 本轮消耗。终态轮取已结算值，未结算取累计/观测值（§10.7）。"""
    if not isinstance(cloud_round, dict):
        return 0
    status = str(cloud_round.get("status") or "")
    settled = cloud_round.get("settled_credits")
    if status in ("closed", "stopped", "expired") or cloud_round.get("settled_at") is not None:
        value = settled if settled is not None else cloud_round.get("accrued_credits")
    else:
        value = cloud_round.get("accrued_credits")
        if value is None:
            value = cloud_round.get("observed_credits")
        if value is None:
            value = settled
    return _number(value)


def _queued_ms(created_at: str, started_at: str | None) -> int:
    if started_at is None:
        return 0
    queued = parse_moment(started_at) - parse_moment(created_at)
    return max(0, int(queued.total_seconds() * 1000))


def build_report(
    *,
    status: str,
    occurrence: OccurrenceRow,
    started_at: str | None,
    finished_at: str,
    credits_consumed: int | float = 0,
    failure_reason: str | None = None,
    summary: str | None = None,
    partial_due_to_credit: bool = False,
) -> dict[str, Any]:
    if status not in ("done", "failed"):
        raise ValueError(f"非法执行终态：{status!r}")
    text = truncate_summary(summary) if isinstance(summary, str) and summary.strip() else ""
    if not text:
        if status == "done":
            text = _FALLBACK_PARTIAL if partial_due_to_credit else _FALLBACK_DONE
        else:
            text = _FALLBACK_FAILED
    report: dict[str, Any] = {
        "status": status,
        "partial_due_to_credit": bool(partial_due_to_credit),
        "planned_at": occurrence.planned_at,
        "started_at": started_at,
        "finished_at": finished_at,
        "queued_ms": _queued_ms(occurrence.created_at, started_at),
        "credits_consumed": credits_consumed,
        "summary": text,
    }
    if failure_reason is not None:
        report["failure_reason"] = failure_reason
    if occurrence.rerun_of is not None:
        report["rerun_of"] = occurrence.rerun_of
    return report
