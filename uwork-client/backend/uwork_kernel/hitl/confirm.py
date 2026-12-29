"""HITL 原子 resume 与 AskUser answer 编排（设计 §10：resume §10.3、answer §10.6）。

resume 按 §10.3：per-session 锁串行→官方 status/history 全量快照→ASKING 子集
校验（规则/分类/事件构造在 ``hitl.rules``/``hitl.answer_rules``，经 re-export
保持既有 import 面）→先云端准入→官方 /chat/→失败重读分类；answer 同形制。
续接所有权：准入前取 handoff 凭证覆盖排队窗口，返回受理态转待接手、
on_reply 接手撤销，未受理/异常释放（turn.inflight）。
"""

from __future__ import annotations

import asyncio
from typing import Any, Final

from uwork_kernel.hitl.answer_rules import (
    AnswerCommand,
    AskUserAnswerInput,
    AskUserCallAnswers,
    _ask_answer_event,
    _ask_failure_event,
    _validate_ask_snapshot,
    read_ask_snapshot,
)
from uwork_kernel.hitl.rules import (  # re-export（既有 import 面稳定）
    CHAT_ADMISSION_UNKNOWN,
    CHAT_CREDENTIAL_INVALID,
    CHAT_PERMISSION_CONFLICT,
    CHAT_ROUND_TERMINAL,
    HitlResumeResult,
    PermissionDecisionInput,
    ResumeCommand,
    _admission_domain_result,
    _ask_user_calls_of,
    _asking_calls_of,
    _assistant_message_of,
    _classify_non_ask,
    _classify_non_asking,
    _confirm_event,
    _conflict,
    _has_applied_evidence,
    _is_capacity_rejected,
    _reply_parked_status,
    _validate_asking_snapshot,
    request_digest_of,
)
from uwork_kernel.transport.client import OfficialClientError
from uwork_kernel.turn.contract import CLOUD_TERMINAL_STATUSES, RunState
from uwork_kernel.turn.inflight import acquire_inflight, complete_handoff, release_inflight
from uwork_kernel.turn.ledger import (
    CloudCredentialInvalid,
    CloudRoundUnavailable,
    CloudRoundUnreachable,
)
from uwork_kernel.turn.store import PendingReplyStateError, PendingReplyStore

# 官方已受理或可能已排队（含超时/送达未知）保持交接所有权至 on_reply 接手；未受理/终态/异常释放。
_HANDOFF_KEEP_STATUSES: Final[frozenset[str]] = frozenset({
    "dispatched", "dispatched_pending_validation", "reported_failed", "delivery_unknown",
})

__all__ = [
    "CHAT_ADMISSION_UNKNOWN", "CHAT_CREDENTIAL_INVALID", "CHAT_PERMISSION_CONFLICT",
    "CHAT_ROUND_TERMINAL",
    "AnswerCommand", "AskUserAnswerInput", "HitlResumeResult", "HitlSessionLocks",
    "PermissionDecisionInput", "ResumeCommand", "ChatHitlService", "request_digest_of",
]


class HitlSessionLocks:
    """per-session resume 锁注册表（与 SessionEditLocks 职责分离）。

    同会话 resume 串行、异会话互斥不串；注册表随会话数只增不减（chat_locks
    同裁定：微小对象、进程生命周期内会话量级有限）。"""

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
        self, session_id: str, agent_id: str, reply_id: str,
        decisions: list[PermissionDecisionInput],
    ) -> HitlResumeResult:
        """按 session 串行的原子 resume（§10.3 九条顺序）。"""
        claim = acquire_inflight(reply_id, "handoff")
        try:
            async with self._locks.for_session(session_id):
                result = await self._resume(session_id, agent_id, reply_id, decisions)
        except BaseException:
            release_inflight(claim)
            raise
        complete_handoff(claim, keep=result.status in _HANDOFF_KEEP_STATUSES)
        return result

    async def answer(self, session_id: str, command: AnswerCommand) -> HitlResumeResult:
        """按 session 串行的 AskUser 问答原子回投（五轮反馈 §10.6）。

        顺序与 resume 同形制：官方持久快照→整包校验（ID 集合＋question 集合
        与官方 ``AskUserParams`` 一致）→云端准入（``_acquire_running`` 同源）
        →``ExternalExecutionResultEvent``→官方 ``/chat/``→失败重读分类。
        """
        claim = acquire_inflight(command.reply_id, "handoff")
        try:
            async with self._locks.for_session(session_id):
                result = await self._answer(
                    session_id, command.agent_id, command.reply_id, command.results
                )
        except BaseException:
            release_inflight(claim)
            raise
        complete_handoff(claim, keep=result.status in _HANDOFF_KEEP_STATUSES)
        return result

    async def _answer(
        self, session_id: str, agent_id: str, reply_id: str,
        results: list[AskUserCallAnswers],
    ) -> HitlResumeResult:
        parked_status, reply_message = await read_ask_snapshot(
            reply_id, lambda: self._official_status(agent_id, session_id),
            lambda: self._history_all(agent_id, session_id))
        submitted = _ask_user_calls_of(reply_message)
        if parked_status == "awaiting_external_result":
            failure = _validate_ask_snapshot(reply_id, results, submitted)
            if failure is not None:
                return failure
        else:
            quick = _classify_non_ask(reply_id, reply_message)
            if quick is not None:
                return quick
        # —— 先云端准入，后官方 /chat/（同 resume §10.3-5/6）——
        store = self._require_store()
        record = store.get(reply_id)
        if record is None or record.run_state in (RunState.TERMINAL, RunState.ADMISSION_REJECTED):
            return _conflict(reply_id, CHAT_PERMISSION_CONFLICT)
        version: int | None = None
        if record.billable:
            kind, version = await self._acquire_running(reply_id)
            if kind == "waiting_admission":
                store.transition(reply_id, run_state=RunState.WAITING_ADMISSION)
                return HitlResumeResult(
                    status="waiting_admission", reply_id=reply_id, cloud_state_version=None
                )
            domain = _admission_domain_result(reply_id, kind)
            if domain is not None:
                return domain
        # —— 官方 /chat/：ExternalExecutionResultEvent（answers 按 call 归属）——
        event = _ask_answer_event(reply_id, submitted, results)
        try:
            await self._official.send_chat(agent_id, session_id, event)
        except OfficialClientError:
            return await self._classify_after_answer_failure(
                session_id, agent_id, reply_id,
                [result.tool_call_id for result in results],
            )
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
        if record is None or record.run_state in (RunState.TERMINAL, RunState.ADMISSION_REJECTED):
            return _conflict(reply_id, CHAT_PERMISSION_CONFLICT)
        version: int | None = None
        if record.billable:
            kind, version = await self._acquire_running(reply_id)
            if kind == "waiting_admission":
                store.transition(reply_id, run_state=RunState.WAITING_ADMISSION)
                return HitlResumeResult(
                    status="waiting_admission", reply_id=reply_id, cloud_state_version=None
                )
            domain = _admission_domain_result(reply_id, kind)
            if domain is not None:
                return domain
        # —— 官方 /chat/（§10.3-7）：从官方历史构造事件，只含已决定 call ——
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
        """读云端轮快照并以 CAS 转 running；返回 (kind, cloud_state_version)。

        kind ∈ ok/waiting_admission/unknown/credential_invalid/round_terminal
        （§10 登记域集）；401 凭证失效独立成域，不再折叠成准入未知。
        """
        try:
            return await self._acquire_running_cas(reply_id)
        except CloudCredentialInvalid:
            return "credential_invalid", None

    async def _acquire_running_cas(self, reply_id: str) -> tuple[str, int | None]:
        round_body = await self._read_round(reply_id)
        if round_body is None:
            # unknown（网络/5xx/404）：重查最新状态一次，不新建轮
            round_body = await self._read_round(reply_id)
            if round_body is None:
                return "unknown", None
        if str(round_body.get("status") or "") in CLOUD_TERMINAL_STATUSES:
            # 云端已终态：禁止重开；恢复/outbox 已在收敛本地
            return "round_terminal", None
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
            fresh = await self._read_round(reply_id)  # 失败后重查最新状态一次
            if fresh is None:
                return "unknown", None
            if str(fresh.get("execution_state") or "") == "running":
                fresh_version = fresh.get("state_version")
                return "ok", fresh_version if isinstance(fresh_version, int) else None
            if str(fresh.get("status") or "") in CLOUD_TERMINAL_STATUSES or (
                str(fresh.get("execution_state") or "") == "terminal"
            ):
                return "round_terminal", None
            if str(fresh.get("execution_state") or "") == "waiting_admission":
                return "waiting_admission", None
            return "unknown", None
        new_version = body.get("state_version")
        return "ok", new_version if isinstance(new_version, int) else version

    async def _read_round(self, reply_id: str) -> dict[str, Any] | None:
        """云端轮读；404 按存在性未知处理，401 凭证失效向上抛给准入域映射。"""
        try:
            result: dict[str, Any] | None = await self._cloud.get_round(reply_id)
            return result
        except CloudRoundUnavailable:
            return None

    # —— 官方失败重读分类（§10.3-8） ——

    async def _classify_after_answer_failure(
        self, session_id: str, agent_id: str, reply_id: str, result_ids: list[str],
    ) -> HitlResumeResult:
        """answer 下发异常后先核对官方实际状态再处置（2026-12-09 用户裁定：不锁卡）。

        全部调用结果在案 → already_applied；轮 interrupted/terminal → 生命周期域；
        核对成功且本次调用仍挂起（确认未送达）→ 回报**工具失败结果**（非重发答案）
        让轮继续，返回 reported_failed；核对读本身失败 → 不得下发任何结果（盲目补发
        即双答），保持 delivery_unknown。不自动重投、不调用封账协调器。
        """
        status = ""
        messages: list[dict[str, Any]] = []
        verified = True
        try:
            status = await self._official_status(agent_id, session_id)
            messages = await self._history_all(agent_id, session_id)
        except OfficialClientError:
            verified, status, messages = False, "", []
        reply_message = _assistant_message_of(messages, reply_id)
        if result_ids and reply_message is not None and all(
            _has_applied_evidence(reply_message, call_id) for call_id in result_ids
        ):
            return HitlResumeResult(status="already_applied", reply_id=reply_id)
        finished = reply_message.get("finished_reason") if reply_message else None
        if finished == "interrupted":
            return HitlResumeResult(status="interrupted", reply_id=reply_id)
        if status in ("idle", "running") and finished not in (None, ""):
            return HitlResumeResult(status="round_terminal", reply_id=reply_id)
        unknown = HitlResumeResult(
            status="delivery_unknown", reply_id=reply_id, code="CHAT_RESULT_UNKNOWN"
        )
        if not verified or reply_message is None or (
            _reply_parked_status(reply_message) != "awaiting_external_result"
        ):
            return unknown
        # 只对仍挂起的调用回报失败；已有结果的调用一律不碰（防覆盖已答）
        pending = _ask_user_calls_of(reply_message)
        unreached = [call_id for call_id in result_ids if call_id in pending]
        if not unreached:
            return unknown
        try:
            await self._official.send_chat(
                agent_id, session_id, _ask_failure_event(reply_id, unreached)
            )
        except OfficialClientError:
            return unknown
        return HitlResumeResult(status="reported_failed", reply_id=reply_id)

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
