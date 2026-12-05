"""HITL 校验/分类/事件构造纯函数与载荷模型（2026-12-01 五轮反馈拆分；ADR-004）。

resume 与 AskUser answer 共用的无副作用判定面：冲突/等待码、官方持久快照的
ASKING/submitted 收集、快照校验（resume 子集、answer 整包）、applied 证据、
非 awaiting 分类、两种回投事件构造（UserConfirmResultEvent /
ExternalExecutionResultEvent）。编排（锁序、云端准入、失败重读收尾）留在
``chat_hitl.ChatHitlService``；本模块不做 I/O。
"""

from __future__ import annotations

import hashlib
import json
from typing import Any, Final, Literal

from agentscope.event import ConfirmResult, ExternalExecutionResultEvent, UserConfirmResultEvent
from agentscope.message import ToolCallBlock, ToolResultBlock, ToolResultState
from agentscope.permission import PermissionRule
from pydantic import BaseModel, ConfigDict, Field

from uwork_kernel.billing_round import CloudRoundUnreachable

# 冲突/等待码（result.code 字段；HTTP 面由路由层映射）
CHAT_PERMISSION_CONFLICT = "CHAT_PERMISSION_CONFLICT"
CHAT_ADMISSION_UNKNOWN = "CHAT_ADMISSION_UNKNOWN"
CHAT_CREDENTIAL_INVALID = "CHAT_CREDENTIAL_INVALID"
CHAT_ROUND_TERMINAL = "CHAT_ROUND_TERMINAL"


# applied 证据的 tool_call 态（§10.2：离开 ASKING）与终态 tool_result 态
_APPLIED_CALL_STATES: Final[frozenset[str]] = frozenset({"allowed", "submitted", "finished"})
_TERMINAL_RESULT_STATES: Final[frozenset[str]] = frozenset(
    {"success", "error", "denied", "interrupted"}
)

# AskUser 官方工具名与 parked 外部调用态（官方 ToolCallState.SUBMITTED）
_ASK_USER_TOOL: Final[str] = "AskUser"


def request_digest_of(raw_input: str) -> str:
    """权限请求摘要（§10.3-4）：合法 JSON 哈希原文，非法前缀 ``raw:``。"""
    try:
        json.loads(raw_input)
    except ValueError:
        return "raw:" + raw_input
    return hashlib.sha256(raw_input.encode("utf-8")).hexdigest()



class PermissionDecisionInput(BaseModel):
    """renderer 只回传的三个字段＋可选所选规则（§10.5；不透传工具输入原文）。

    ``rules`` 直接采用官方 ``PermissionRule``（边界校验形状），仅透传进
    ``ConfirmResult.rules``；匹配与持久由官方会话级引擎承担。
    """

    model_config = ConfigDict(extra="forbid")

    tool_call_id: str = Field(min_length=1)
    request_digest: str = Field(min_length=1)
    confirmed: bool
    rules: list[PermissionRule] | None = None


class ResumeCommand(BaseModel):
    """POST /v1/chat/{session_id}/resume 载荷。"""

    model_config = ConfigDict(extra="forbid")

    agent_id: str = Field(min_length=1)
    reply_id: str = Field(min_length=1)
    decisions: list[PermissionDecisionInput]


class AskUserAnswerInput(BaseModel):
    """单问回答（renderer 整包提交；形状同官方 ``AskUserAnswer``）。"""

    model_config = ConfigDict(extra="forbid")

    question: str = Field(min_length=1)
    selected: list[str] = Field(default_factory=list)
    other: str | None = None


class AnswerCommand(BaseModel):
    """POST /v1/chat/{session_id}/answer 载荷（五轮反馈 §10.6）。"""

    model_config = ConfigDict(extra="forbid")

    agent_id: str = Field(min_length=1)
    reply_id: str = Field(min_length=1)
    answers: list[AskUserAnswerInput] = Field(min_length=1)


class HitlResumeResult(BaseModel):
    """resume/answer 结果（§10 按域表达；失败域附登记 code）。"""

    status: Literal[
        "dispatched",
        "dispatched_pending_validation",
        "already_applied",
        "waiting_admission",
        "admission_unknown",
        "credential_invalid",
        "permission_conflict",
        "round_terminal",
        "interrupted",
    ]
    reply_id: str
    cloud_state_version: int | None = None
    code: str | None = None








# —— 校验与分类（无副作用纯函数） ——


def _validate_asking_snapshot(
    reply_id: str,
    decisions: list[PermissionDecisionInput],
    asking: dict[str, dict[str, Any]],
) -> HitlResumeResult | None:
    """子集校验（对齐官方部分确认）：decisions ⊆ ASKING＋逐条 digest 一致。

    官方只拒多余 id，子集合法、未提交的 ASKING 留待再挂起；digest 不符属
    快照漂移，同归权限域。
    """
    if not {item.tool_call_id for item in decisions} <= set(asking):
        return _conflict(reply_id, CHAT_PERMISSION_CONFLICT)
    for item in decisions:
        block = asking[item.tool_call_id]
        if request_digest_of(str(block.get("input") or "")) != item.request_digest:
            return _conflict(reply_id, CHAT_PERMISSION_CONFLICT)
    return None


def _classify_non_asking(
    reply_id: str,
    decisions: list[PermissionDecisionInput],
    reply_message: dict[str, Any] | None,
) -> HitlResumeResult | None:
    """非 awaiting 快照的分类：interrupted／already_applied／conflict。"""
    finished = reply_message.get("finished_reason") if reply_message else None
    if finished == "interrupted":
        return HitlResumeResult(status="interrupted", reply_id=reply_id)
    if (
        decisions
        and reply_message is not None
        and all(_has_applied_evidence(reply_message, item.tool_call_id) for item in decisions)
    ):
        return HitlResumeResult(status="already_applied", reply_id=reply_id)
    return _conflict(reply_id, CHAT_PERMISSION_CONFLICT)


def _assistant_message_of(
    messages: list[dict[str, Any]], reply_id: str
) -> dict[str, Any] | None:
    return next(
        (
            message
            for message in messages
            if message.get("role") == "assistant" and message.get("id") == reply_id
        ),
        None,
    )


def _asking_calls_of(message: dict[str, Any] | None) -> dict[str, dict[str, Any]]:
    """尾部 assistant 消息中 state=asking 的 tool calls（id → 块）。"""
    if message is None:
        return {}
    blocks = message.get("content")
    if not isinstance(blocks, list):
        return {}
    return {
        str(block.get("id")): block
        for block in blocks
        if isinstance(block, dict)
        and block.get("type") == "tool_call"
        and str(block.get("state")) == "asking"
    }


def _ask_user_calls_of(message: dict[str, Any] | None) -> dict[str, dict[str, Any]]:
    """尾部 assistant 消息中 state=submitted 且 name=AskUser 的 parked calls。

    AskUser 是官方 external tool（``is_external_tool=True``），parked 时官方
    持久态＝``ToolCallState.SUBMITTED``；非 AskUser 的 submitted 不收 answer。
    """
    if message is None:
        return {}
    blocks = message.get("content")
    if not isinstance(blocks, list):
        return {}
    return {
        str(block.get("id")): block
        for block in blocks
        if isinstance(block, dict)
        and block.get("type") == "tool_call"
        and str(block.get("state")) == "submitted"
        and str(block.get("name")) == _ASK_USER_TOOL
    }


def _validate_ask_snapshot(
    reply_id: str,
    answers: list[AskUserAnswerInput],
    submitted: dict[str, dict[str, Any]],
) -> HitlResumeResult | None:
    """整包校验（§10.6）：ID 集合＋question 集合与官方 AskUserParams 一致。

    - 必须存在 parked AskUser call，且回答的 question 集合与官方 input 中的
      questions 集合完全一致（官方保证批内 question 文本唯一）；
    - 官方 input 非法 JSON（无法归属）＝整包 conflict。
    """
    if not submitted:
        return _conflict(reply_id, CHAT_PERMISSION_CONFLICT)
    official_questions: set[str] = set()
    for block in submitted.values():
        parsed = _ask_questions_of(block)
        if parsed is None:
            return _conflict(reply_id, CHAT_PERMISSION_CONFLICT)
        official_questions.update(parsed)
    answer_questions = {item.question for item in answers}
    if len(answers) != len(answer_questions) or answer_questions != official_questions:
        return _conflict(reply_id, CHAT_PERMISSION_CONFLICT)
    return None


def _ask_questions_of(block: dict[str, Any]) -> set[str] | None:
    """官方 AskUser call input 中的 question 文本集合；非法 JSON 返回 None。"""
    try:
        parsed = json.loads(str(block.get("input") or ""))
        questions = parsed.get("questions")
        if not isinstance(questions, list):
            return None
        texts = set()
        for question in questions:
            if not isinstance(question, dict) or not isinstance(
                question.get("question"), str
            ):
                return None
            texts.add(question["question"])
        return texts
    except ValueError:
        return None


def _classify_non_ask(
    reply_id: str,
    reply_message: dict[str, Any] | None,
) -> HitlResumeResult | None:
    """非 awaiting_external 快照的分类：interrupted／already_applied／conflict。"""
    finished = reply_message.get("finished_reason") if reply_message else None
    if finished == "interrupted":
        return HitlResumeResult(status="interrupted", reply_id=reply_id)
    ask_ids = set(_ask_user_calls_of(reply_message)) | _settled_ask_ids_of(reply_message)
    if ask_ids and reply_message is not None and all(
        _has_applied_evidence(reply_message, call_id) for call_id in ask_ids
    ):
        return HitlResumeResult(status="already_applied", reply_id=reply_id)
    return _conflict(reply_id, CHAT_PERMISSION_CONFLICT)


def _settled_ask_ids_of(message: dict[str, Any] | None) -> set[str]:
    """历史中全部 AskUser call id（含已收口；already_applied 判据用）。"""
    if message is None:
        return set()
    blocks = message.get("content")
    if not isinstance(blocks, list):
        return set()
    return {
        str(block.get("id"))
        for block in blocks
        if isinstance(block, dict)
        and block.get("type") == "tool_call"
        and str(block.get("name")) == _ASK_USER_TOOL
    }


def _ask_answer_event(
    reply_id: str,
    submitted: dict[str, dict[str, Any]],
    answers: list[AskUserAnswerInput],
) -> dict[str, Any]:
    """ExternalExecutionResultEvent（官方字段 execution_results，已核非 external_*）。

    answers 按 question 文本归属到对应 AskUser call；metadata 满足官方
    ``AskUserMetadata``；output 为模型可读的答案文本。
    """
    question_to_call: dict[str, str] = {}
    for call_id, block in submitted.items():
        questions = _ask_questions_of(block)
        if questions is None:
            continue
        for question in questions:
            question_to_call[question] = call_id
    by_call: dict[str, list[AskUserAnswerInput]] = {}
    for answer in answers:
        by_call.setdefault(question_to_call[answer.question], []).append(answer)
    results = [
        ToolResultBlock(
            id=call_id,
            name=_ASK_USER_TOOL,
            output=_answer_text(call_answers),
            state=ToolResultState.SUCCESS,
            metadata={"answers": [item.model_dump() for item in call_answers]},
        )
        for call_id, call_answers in by_call.items()
    ]
    return ExternalExecutionResultEvent(
        reply_id=reply_id, execution_results=results
    ).model_dump(mode="json")


def _answer_text(answers: list[AskUserAnswerInput]) -> str:
    """答案文本（模型可读；选中项＋自由文本，未选显式标注）。"""
    lines: list[str] = []
    for answer in answers:
        choice = "；".join(answer.selected)
        if answer.other:
            choice = f"{choice}；其他：{answer.other}" if choice else answer.other
        lines.append(f"{answer.question} → {choice or '（未作选择）'}")
    return "\n".join(lines)


def _has_applied_evidence(message: dict[str, Any], tool_call_id: str) -> bool:
    """applied 证据：call 离开 ASKING＋同 id 终态 tool_result（§10.2）。"""
    blocks = message.get("content")
    if not isinstance(blocks, list):
        return False
    call_applied = result_settled = False
    for block in blocks:
        if not isinstance(block, dict) or block.get("id") != tool_call_id:
            continue
        state = str(block.get("state") or "")
        if block.get("type") == "tool_call" and state in _APPLIED_CALL_STATES:
            call_applied = True
        if block.get("type") == "tool_result" and state in _TERMINAL_RESULT_STATES:
            result_settled = True
    return call_applied and result_settled


def _confirm_event(
    reply_id: str,
    asking: dict[str, dict[str, Any]],
    decided: dict[str, PermissionDecisionInput],
) -> dict[str, Any]:
    """UserConfirmResultEvent：只构造已决定 call（子集确认；tool_call 用官方历史块原样回填）。"""
    results = [
        ConfirmResult(
            confirmed=item.confirmed,
            tool_call=ToolCallBlock.model_validate(asking[item.tool_call_id]),
            rules=item.rules or [],
        )
        for item in decided.values()
    ]
    return UserConfirmResultEvent(
        reply_id=reply_id, confirm_results=results
    ).model_dump(mode="json")


def _conflict(reply_id: str, code: str) -> HitlResumeResult:
    """权限域拒绝（唯一使用方；认证/传输/生命周期域各有独立 status）。"""
    return HitlResumeResult(status="permission_conflict", reply_id=reply_id, code=code)


def _admission_domain_result(reply_id: str, kind: str) -> HitlResumeResult | None:
    """云端准入非 ok/容量态的登记域结果（§10 域集；resume 与 answer 共用）。"""
    if kind == "unknown":
        return HitlResumeResult(
            status="admission_unknown", reply_id=reply_id, code=CHAT_ADMISSION_UNKNOWN
        )
    if kind == "credential_invalid":
        return HitlResumeResult(
            status="credential_invalid", reply_id=reply_id, code=CHAT_CREDENTIAL_INVALID
        )
    if kind == "round_terminal":
        return HitlResumeResult(
            status="round_terminal", reply_id=reply_id, code=CHAT_ROUND_TERMINAL
        )
    return None


def _is_capacity_rejected(exc: CloudRoundUnreachable) -> bool:
    """transition_execution 的 429 名额不足；按异常携带的状态码判定，不耦合报文格式。"""
    return exc.status_code == 429
