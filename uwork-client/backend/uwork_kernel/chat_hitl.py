"""HITL 原子 resume（聊天窗口重设计 Task 6；设计 §10）。

``ChatHitlService.resume`` 按 §10.3 九条顺序：per-session 进程内锁串行（独立
注册表）→ 读官方 status/history 全量持久快照 → awaiting_permission 收集尾部
ASKING tool calls 并整包校验 ID 集合与 digest → 先云端准入（transition
running；unknown 重查一次；429 本地 waiting_admission）→ 构造
``UserConfirmResultEvent``（rules=[]）调官方 /chat/ → 409/unknown 重读持久
状态分类（applied／仍 ASKING／其余 coordinator error 收尾）。

- digest：input 先校验合法 JSON，合法则 SHA-256(UTF8(raw input))，非法哈希
  ``"raw:"+input``；不重新序列化（同快照同 digest）。
- 不读内存 replay log，不建权限决策表；本地只经 ``PendingReplyStore`` 写
  产品执行状态，权限态保持 submitting 不落表。
"""

from __future__ import annotations

import asyncio
import hashlib
import json
from typing import Any, Final, Literal

from agentscope.event import ConfirmResult, ExternalExecutionResultEvent, UserConfirmResultEvent
from agentscope.message import ToolCallBlock, ToolResultBlock, ToolResultState
from pydantic import BaseModel, ConfigDict, Field

from uwork_kernel.billing_round import CloudRoundUnreachable
from uwork_kernel.official_client import OfficialClientError
from uwork_kernel.pending_reply_store import PendingReplyStateError, PendingReplyStore
from uwork_kernel.round_contract import CLOUD_TERMINAL_STATUSES, RunState

# 冲突/等待码（result.code 字段；HTTP 面由路由层映射）
CHAT_PERMISSION_CONFLICT = "CHAT_PERMISSION_CONFLICT"
CHAT_ADMISSION_UNKNOWN = "CHAT_ADMISSION_UNKNOWN"
CHAT_ADMISSION_WAIT = "CHAT_ADMISSION_WAIT"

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
    """renderer 只回传的三个字段（§10.5；不透传工具输入原文）。"""

    model_config = ConfigDict(extra="forbid")

    tool_call_id: str = Field(min_length=1)
    request_digest: str = Field(min_length=1)
    confirmed: bool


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
    """resume 结果（计划 §2.1 形状；conflict/waiting 附 code）。"""

    status: Literal[
        "dispatched",
        "dispatched_pending_validation",
        "waiting_admission",
        "already_applied",
        "conflict",
        "interrupted",
    ]
    reply_id: str
    cloud_state_version: int | None = None
    code: str | None = None


class HitlSessionLocks:
    """per-session resume 锁注册表（与 SessionEditLocks 职责分离）。

    同会话 resume 串行、异会话互斥不串；注册表随会话数只增不减（chat_locks
    同裁定：微小对象、进程生命周期内会话量级有限）。
    """

    def __init__(self) -> None:
        self._locks: dict[str, asyncio.Lock] = {}

    def for_session(self, session_id: str) -> asyncio.Lock:
        return self._locks.setdefault(session_id, asyncio.Lock())


class ChatHitlService:
    """HITL 原子 resume 编排（设计 §10.3；计划 §2.1 接口面）。

    ``official``＝OfficialClient 形制（status/history/send_chat）；``cloud``＝
    RoundBilling 形制（get_round/transition_execution）；``close``＝coordinator
    形制（mark_terminal）。
    """

    def __init__(
        self,
        *,
        official: Any,
        cloud: Any,
        close: Any,
        store: PendingReplyStore | None = None,
        locks: HitlSessionLocks | None = None,
    ) -> None:
        self._official = official
        self._cloud = cloud
        self._close = close
        self._store = store
        self._locks = locks or HitlSessionLocks()

    @property
    def official(self) -> Any:
        """官方客户端（测试/诊断只读面）。"""
        return self._official

    @property
    def cloud(self) -> Any:
        """云端轮客户端（测试/诊断只读面）。"""
        return self._cloud

    async def resume(
        self,
        session_id: str,
        agent_id: str,
        reply_id: str,
        decisions: list[PermissionDecisionInput],
    ) -> HitlResumeResult:
        """按 session 串行的原子 resume（§10.3 九条顺序）。"""
        async with self._locks.for_session(session_id):
            return await self._resume(session_id, agent_id, reply_id, decisions)

    async def answer(self, session_id: str, command: AnswerCommand) -> HitlResumeResult:
        """按 session 串行的 AskUser 问答原子回投（五轮反馈 §10.6）。

        顺序与 resume 同形制：官方持久快照→整包校验（ID 集合＋question 集合
        与官方 ``AskUserParams`` 一致）→云端准入（``_acquire_running`` 同源）
        →``ExternalExecutionResultEvent``→官方 ``/chat/``→失败重读分类。
        """
        async with self._locks.for_session(session_id):
            return await self._answer(
                session_id, command.agent_id, command.reply_id, command.answers
            )

    async def _answer(
        self,
        session_id: str,
        agent_id: str,
        reply_id: str,
        answers: list[AskUserAnswerInput],
    ) -> HitlResumeResult:
        official_status = await self._official_status(agent_id, session_id)
        messages = await self._history_all(agent_id, session_id)
        reply_message = _assistant_message_of(messages, reply_id)
        submitted = _ask_user_calls_of(reply_message)
        if official_status == "awaiting_external_result":
            failure = _validate_ask_snapshot(reply_id, answers, submitted)
            if failure is not None:
                return failure
        else:
            quick = _classify_non_ask(reply_id, reply_message)
            if quick is not None:
                return quick
        # —— 先云端准入，后官方 /chat/（同 resume §10.3-5/6）——
        store = self._require_store()
        record = store.get(reply_id)
        if record is None or record.run_state in (
            RunState.TERMINAL, RunState.ADMISSION_REJECTED,
        ):
            return _conflict(reply_id, CHAT_PERMISSION_CONFLICT)
        version: int | None = None
        if record.billable:
            kind, version = await self._acquire_running(reply_id)
            if kind == "waiting_admission":
                store.transition(reply_id, run_state=RunState.WAITING_ADMISSION)
                return HitlResumeResult(
                    status="waiting_admission", reply_id=reply_id, cloud_state_version=None
                )
            if kind == "unknown":
                return _conflict(reply_id, CHAT_ADMISSION_UNKNOWN)
            if kind == "wait":
                return _conflict(reply_id, CHAT_ADMISSION_WAIT)
        # —— 官方 /chat/：ExternalExecutionResultEvent（answers 按 call 归属）——
        event = _ask_answer_event(reply_id, submitted, answers)
        try:
            await self._official.send_chat(agent_id, session_id, event)
        except OfficialClientError:
            return await self._classify_after_answer_failure(session_id, agent_id, reply_id)
        store.transition(reply_id, run_state=RunState.RESUMED)
        return HitlResumeResult(
            status="dispatched", reply_id=reply_id, cloud_state_version=version
        )

    async def _resume(self, session_id: str, agent_id: str, reply_id: str,
                      decisions: list[PermissionDecisionInput]) -> HitlResumeResult:
        official_status = await self._official_status(agent_id, session_id)
        messages = await self._history_all(agent_id, session_id)
        reply_message = _assistant_message_of(messages, reply_id)
        asking = _asking_calls_of(reply_message)
        if official_status == "awaiting_permission":
            failure = _validate_asking_snapshot(reply_id, decisions, asking)
            if failure is not None:
                return failure
        else:
            quick = _classify_non_asking(reply_id, decisions, reply_message)
            if quick is not None:
                return quick
        # —— 先云端准入，后官方 /chat/（§10.3-5/6）——
        store = self._require_store()
        record = store.get(reply_id)
        if record is None or record.run_state in (
            RunState.TERMINAL, RunState.ADMISSION_REJECTED,
        ):
            return _conflict(reply_id, CHAT_PERMISSION_CONFLICT)
        version: int | None = None
        if record.billable:
            kind, version = await self._acquire_running(reply_id)
            if kind == "waiting_admission":
                store.transition(reply_id, run_state=RunState.WAITING_ADMISSION)
                return HitlResumeResult(
                    status="waiting_admission", reply_id=reply_id, cloud_state_version=None
                )
            if kind == "unknown":
                return _conflict(reply_id, CHAT_ADMISSION_UNKNOWN)
            if kind == "wait":
                return _conflict(reply_id, CHAT_ADMISSION_WAIT)
        # —— 官方 /chat/（§10.3-7）：从官方历史构造事件，rules 恒空 ——
        event = _confirm_event(reply_id, asking, {item.tool_call_id: item for item in decisions})
        try:
            await self._official.send_chat(agent_id, session_id, event)
        except OfficialClientError:
            return await self._classify_after_failure(
                session_id, agent_id, reply_id, decisions
            )
        store.transition(reply_id, run_state=RunState.RESUMED)
        return HitlResumeResult(
            status="dispatched", reply_id=reply_id, cloud_state_version=version
        )

    # —— 云端准入（§10.3-5/6；§10.4 幂等已获取） ——

    async def _acquire_running(self, reply_id: str) -> tuple[str, int | None]:
        """读云端轮快照并以 CAS 转 running；返回 (kind, cloud_state_version)。"""
        round_body = await self._read_round(reply_id)
        if round_body is None:
            # unknown（网络/5xx/404）：重查最新状态一次，不新建轮
            round_body = await self._read_round(reply_id)
            if round_body is None:
                return "unknown", None
        if str(round_body.get("status") or "") in CLOUD_TERMINAL_STATUSES:
            # 云端已终态：禁止重开；恢复/outbox 已在收敛本地
            return "wait", None
        version = round_body.get("state_version")
        if str(round_body.get("execution_state") or "") == "running":
            return "ok", version if isinstance(version, int) else None
        if not isinstance(version, int):
            return "unknown", None
        try:
            body = await self._cloud.transition_execution(reply_id, "running", version)
        except CloudRoundUnreachable as exc:
            if _is_capacity_rejected(exc):
                return "waiting_admission", None  # 名额不足：本地 waiting_admission
            fresh = await self._read_round(reply_id)  # unknown：重查最新状态一次
            if fresh is not None and str(fresh.get("execution_state") or "") == "running":
                fresh_version = fresh.get("state_version")
                return "ok", fresh_version if isinstance(fresh_version, int) else None
            if fresh is None:
                return "unknown", None
            return "wait", None
        new_version = body.get("state_version")
        return "ok", new_version if isinstance(new_version, int) else version

    async def _read_round(self, reply_id: str) -> dict[str, Any] | None:
        """云端轮读；不可达（None/异常）与 404 都按 unknown 重查前先读一次。"""
        try:
            result: dict[str, Any] | None = await self._cloud.get_round(reply_id)
            return result
        except Exception:
            return None  # 404/网络/5xx 均存在性未知，不据此推断

    # —— 官方失败重读分类（§10.3-8） ——

    async def _classify_after_answer_failure(
        self,
        session_id: str,
        agent_id: str,
        reply_id: str,
    ) -> HitlResumeResult:
        """answer 409/unknown 重读官方持久状态（同 resume 形制）。

        applied＝全部 AskUser call finished＋同 id 终态 result；仍
        awaiting_external 且 submitted 集未变→dispatched_pending_validation；
        其余 coordinator error 收尾＋conflict。
        """
        status = ""
        messages: list[dict[str, Any]] = []
        try:
            status = await self._official_status(agent_id, session_id)
            messages = await self._history_all(agent_id, session_id)
        except OfficialClientError:
            status, messages = "", []
        reply_message = _assistant_message_of(messages, reply_id)
        ask_ids = {
            str(block.get("id"))
            for block in ((reply_message or {}).get("content") or [])
            if isinstance(block, dict)
            and block.get("type") == "tool_call"
            and str(block.get("name")) == _ASK_USER_TOOL
        }
        if (
            ask_ids
            and reply_message is not None
            and all(_has_applied_evidence(reply_message, call_id) for call_id in ask_ids)
        ):
            return HitlResumeResult(status="already_applied", reply_id=reply_id)
        if status == "awaiting_external_result" and ask_ids:
            return HitlResumeResult(
                status="dispatched_pending_validation", reply_id=reply_id
            )
        try:
            await self._close.mark_terminal(
                reply_id,
                product_state="error",
                finished_reason="error",
                stop_reason="error",
            )
        except Exception:
            pass  # 收尾失败不掩盖 conflict 返回；恢复/outbox 兜底
        return _conflict(reply_id, CHAT_PERMISSION_CONFLICT)

    async def _classify_after_failure(self, session_id: str, agent_id: str, reply_id: str,
                                      decisions: list[PermissionDecisionInput]) -> HitlResumeResult:
        """409/unknown 重读官方持久状态：applied／仍 ASKING／其余 error 收尾。"""
        status = ""
        messages: list[dict[str, Any]] = []
        try:
            status = await self._official_status(agent_id, session_id)
            messages = await self._history_all(agent_id, session_id)
        except OfficialClientError:
            status, messages = "", []
        reply_message = _assistant_message_of(messages, reply_id)
        if reply_message is not None and all(
            _has_applied_evidence(reply_message, item.tool_call_id) for item in decisions
        ) and decisions:
            return HitlResumeResult(status="already_applied", reply_id=reply_id)
        asking = _asking_calls_of(reply_message)
        if status == "awaiting_permission" and asking and set(asking) >= {
            item.tool_call_id for item in decisions
        }:
            return HitlResumeResult(
                status="dispatched_pending_validation", reply_id=reply_id
            )
        try:
            await self._close.mark_terminal(
                reply_id,
                product_state="error",
                finished_reason="error",
                stop_reason="error",
            )
        except Exception:
            pass  # 收尾失败不掩盖 conflict 返回；恢复/outbox 兜底
        return _conflict(reply_id, CHAT_PERMISSION_CONFLICT)

    # —— 官方读取面 ——

    async def _official_status(self, agent_id: str, session_id: str) -> str:
        body = await self._official.status(agent_id, session_id)
        return str(body.get("status") or "")

    async def _history_all(self, agent_id: str, session_id: str) -> list[dict[str, Any]]:
        """分页读全官方历史（resume 判重与事件构造需要全量持久快照）。"""
        messages: list[dict[str, Any]] = []
        before: str | None = None
        while True:
            page = await self._official.history(agent_id, session_id, before=before, limit=200)
            batch = list(page.get("messages", []))
            messages = batch + messages
            if not page.get("has_more") or not batch:
                return messages
            before = str(batch[0]["id"])

    def _require_store(self) -> PendingReplyStore:
        if self._store is None:
            raise PendingReplyStateError("ChatHitlService 缺少 PendingReplyStore")
        return self._store


# —— 校验与分类（无副作用纯函数） ——


def _validate_asking_snapshot(
    reply_id: str,
    decisions: list[PermissionDecisionInput],
    asking: dict[str, dict[str, Any]],
) -> HitlResumeResult | None:
    """整包校验：ID 集合完全一致＋digest 与官方快照一致；任一不符整包拒绝。"""
    if {item.tool_call_id for item in decisions} != set(asking):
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
    """UserConfirmResultEvent（rules 恒空；tool_call 用官方历史块原样回填）。"""
    results = [
        ConfirmResult(
            confirmed=decided[call_id].confirmed,
            tool_call=ToolCallBlock.model_validate(block),
            rules=[],
        )
        for call_id, block in asking.items()
    ]
    return UserConfirmResultEvent(
        reply_id=reply_id, confirm_results=results
    ).model_dump(mode="json")


def _conflict(reply_id: str, code: str) -> HitlResumeResult:
    return HitlResumeResult(status="conflict", reply_id=reply_id, code=code)


def _is_capacity_rejected(exc: CloudRoundUnreachable) -> bool:
    """transition_execution 的 429 名额不足；按异常携带的状态码判定，不耦合报文格式。"""
    return exc.status_code == 429
