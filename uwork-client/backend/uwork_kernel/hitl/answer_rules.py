"""AskUser answer 边界模型、校验与官方 ExternalExecutionResult 构造（ADR-004 拆分）。

answer 专属；resume 共用状态/结果模型仍在 ``hitl.rules``。按官方 tool_call_id
归属，不按题干全局反查。
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import Awaitable, Callable
from typing import Any

from agentscope.event import ExternalExecutionResultEvent
from agentscope.message import ToolResultBlock, ToolResultState
from agentscope.tool import AskUserAnswer, AskUserMetadata
from pydantic import BaseModel, ConfigDict, Field

from uwork_kernel.hitl.rules import (
    _ASK_USER_TOOL,
    CHAT_PERMISSION_CONFLICT,
    HitlResumeResult,
    _assistant_message_of,
    _conflict,
    _reply_parked_status,
)


class AskUserAnswerInput(BaseModel):
    """单问回答（renderer 整包提交；形状同官方 ``AskUserAnswer``）。"""

    model_config = ConfigDict(extra="forbid")

    question: str = Field(min_length=1)
    selected: list[str] = Field(default_factory=list)
    other: str | None = None


class AskUserCallAnswers(BaseModel):
    """单个 AskUser tool_call 的完整答案包（按官方调用 ID 归属）。"""

    model_config = ConfigDict(extra="forbid")

    tool_call_id: str = Field(min_length=1)
    answers: list[AskUserAnswerInput] = Field(min_length=1)


class AnswerCommand(BaseModel):
    """POST /v1/chat/{session_id}/answer 载荷（按 call ID 归属；§8.14）。"""

    model_config = ConfigDict(extra="forbid")

    agent_id: str = Field(min_length=1)
    reply_id: str = Field(min_length=1)
    results: list[AskUserCallAnswers] = Field(min_length=1)



LEASE_REREAD_ATTEMPTS = 20
LEASE_REREAD_DELAY_SECONDS = 0.05


async def read_ask_snapshot(
    reply_id: str,
    status_of: Callable[[], Awaitable[str]],
    history_of: Callable[[], Awaitable[list[dict[str, Any]]]],
) -> tuple[str, dict[str, Any] | None]:
    """读 AskUser 产品派生停放快照（§8.14 reply 派生单源与租约重读）。

    官方 status 仅作租约计时：租约持有期间恒返 running（持久快照可能已停在
    submitted AskUser）；记忆命中在 context 尾部追加 assistant(name=memory)
    又使官方 derive_parked_status 只看尾消息误返 idle。停放态一律由 reply
    消息内容派生（_reply_parked_status）。running 时有界重读等租约释放，也等
    parked 调用持久化（卡片 SSE 可能先于历史）；awaiting_external_result 而
    reply 尚未见 parked 同样待持久化；上界耗尽仍 running 保留租约信号。
    """
    status = await status_of()
    reply_message = _assistant_message_of(await history_of(), reply_id)
    for _ in range(LEASE_REREAD_ATTEMPTS):
        awaiting_persist = (
            status == "awaiting_external_result"
            and _reply_parked_status(reply_message) == "idle"
        )
        if status != "running" and not awaiting_persist:
            break
        await asyncio.sleep(LEASE_REREAD_DELAY_SECONDS)
        status = await status_of()
        reply_message = _assistant_message_of(await history_of(), reply_id)
    if status == "running":
        return status, reply_message
    return _reply_parked_status(reply_message), reply_message


def _validate_ask_snapshot(
    reply_id: str,
    results: list[AskUserCallAnswers],
    submitted: dict[str, dict[str, Any]],
) -> HitlResumeResult | None:
    """按官方当前待答调用校验：ID 子集＋每调用答案包完整且标签/基数合法。

    不同调用允许相同题干，因此只按 tool_call_id 归属；官方自身只拒额外调用 ID，
    合法子集可恢复，不强制提交全会话所有待答调用。每个提交调用必须完整回答
    该调用的问题集合（产品卡整包 UX）。
    """
    if not submitted or not results:
        return _conflict(reply_id, CHAT_PERMISSION_CONFLICT)
    result_ids = [item.tool_call_id for item in results]
    if len(result_ids) != len(set(result_ids)) or not set(result_ids) <= set(submitted):
        return _conflict(reply_id, CHAT_PERMISSION_CONFLICT)
    for result in results:
        parsed = _ask_params_of(submitted[result.tool_call_id])
        if parsed is None or not _answers_match_params(result.answers, parsed):
            return _conflict(reply_id, CHAT_PERMISSION_CONFLICT)
    return None


def _ask_params_of(block: dict[str, Any]) -> list[dict[str, Any]] | None:
    """官方 AskUser call input 的问题白名单（question/options/multi_select）。"""
    try:
        parsed = json.loads(str(block.get("input") or ""))
    except ValueError:
        return None
    questions = parsed.get("questions") if isinstance(parsed, dict) else None
    if not isinstance(questions, list):
        return None
    normalized: list[dict[str, Any]] = []
    for question in questions:
        if not isinstance(question, dict) or not isinstance(
            question.get("question"), str
        ):
            return None
        options = question.get("options")
        if not isinstance(options, list):
            return None
        labels = {
            option.get("label") for option in options
            if isinstance(option, dict) and isinstance(option.get("label"), str)
        }
        if len(labels) != len(options):
            return None
        normalized.append({
            "question": question["question"],
            "labels": labels,
            "multi_select": question.get("multi_select") is True,
        })
    return normalized


def _answers_match_params(
    answers: list[AskUserAnswerInput],
    params: list[dict[str, Any]],
) -> bool:
    """单调用完整作答：question 集合一致、无重复、selected 属原标签且基数合法。"""
    if len(answers) != len(params):
        return False
    by_question = {str(item["question"]): item for item in params}
    if len(by_question) != len(params):
        return False
    if {answer.question for answer in answers} != set(by_question):
        return False
    for answer in answers:
        question = by_question[answer.question]
        if len(answer.selected) != len(set(answer.selected)):
            return False
        if not set(answer.selected) <= question["labels"]:
            return False
        if not question["multi_select"] and len(answer.selected) > 1:
            return False
    return True



def _ask_answer_event(
    reply_id: str,
    submitted: dict[str, dict[str, Any]],
    results: list[AskUserCallAnswers],
) -> dict[str, Any]:
    """ExternalExecutionResultEvent：按提交的官方 call ID 直接构造，不按题干反查。"""
    blocks: list[ToolResultBlock] = []
    for result in results:
        if result.tool_call_id not in submitted:
            continue
        blocks.append(
            ToolResultBlock(
                id=result.tool_call_id,
                name=_ASK_USER_TOOL,
                output=_answer_text(result.answers),
                state=ToolResultState.SUCCESS,
                # 官方公开 AskUserMetadata/AskUserAnswer（字段完全一致），不自造 metadata 形状
                metadata=AskUserMetadata(answers=[
                    AskUserAnswer(
                        question=item.question, selected=list(item.selected), other=item.other
                    )
                    for item in result.answers
                ]).model_dump(),
            )
        )
    return ExternalExecutionResultEvent(
        reply_id=reply_id, execution_results=blocks
    ).model_dump(mode="json")


def _ask_failure_event(reply_id: str, call_ids: list[str]) -> dict[str, Any]:
    """送达失败回报：按官方 call ID 下发工具失败结果（state=error，不带 answers 元数据）。

    不是重发答案——官方 ``check_external_result`` 只对 success 校验 metadata schema，
    失败结果无需 metadata；轮据此处继续，由 LLM 决定是否重新提问。
    """
    blocks = [
        ToolResultBlock(
            id=call_id,
            name=_ASK_USER_TOOL,
            output="答案未送达：本次回答提交失败，请重新提问或改用其他方式。",
            state=ToolResultState.ERROR,
        )
        for call_id in call_ids
    ]
    return ExternalExecutionResultEvent(
        reply_id=reply_id, execution_results=blocks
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


