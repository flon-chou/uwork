"""单次发生执行：发送链建会话、等待本轮终态、汇总报告数据（§10.4／§10.7）。

只走官方会话与 ChatSendService 发送链；等待终态复用本地 pending 轮与官方
历史/派发对账，不新建执行引擎、不为报告额外发起模型调用。
"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Literal

from uwork_kernel.automation import report
from uwork_kernel.automation.errors import AUTOMATION_MODEL_INVALID
from uwork_kernel.automation.schedule import iso_utc, parse_moment
from uwork_kernel.automation.store import DefinitionRow, OccurrenceRow
from uwork_kernel.dispatch.history import read_history
from uwork_kernel.dispatch.send import ChatSendService, SendCommand
from uwork_kernel.hitl.mode import (
    DEFAULT_SEND_PERMISSION_MODE,
    UNATTENDED_PERMISSION_MODE,
    validate_ui_mode,
)
from uwork_kernel.model.config import ModelConfigUnavailable
from uwork_kernel.session.contract import ChatSendPayload
from uwork_kernel.transport.client import history_message, reply_after
from uwork_kernel.turn.contract import PARKED_STATUSES

FAILURE_SEND = "CHAT_SEND_FAILED"

SessionBound = Callable[[OccurrenceRow, str, bool], None]


@dataclass(frozen=True, slots=True)
class RunOutcome:
    """一次发生的执行结论（报告元数据由执行器按 occurrence 行组装）。"""

    status: str = "failed"
    failure_reason: str | None = None
    partial_due_to_credit: bool = False
    summary: str | None = None
    credits_consumed: int | float = 0


@dataclass(frozen=True, slots=True)
class _RoundResult:
    record: Any | None
    reply_id: str | None
    failure_reason: str | None = None


class OccurrenceRunner:
    """单次执行编排：模型解析 → 发送链 → 等待终态 → 摘要/消耗。"""

    def __init__(
        self,
        *,
        official: Any,
        send: ChatSendService,
        pending: Any,
        billing: Any,
        model_choice: Any,
        models: Any | None = None,
        default_permission: Callable[[], str | None] | None = None,
        poll_interval: float = 0.5,
        reconcile_interval: float = 5.0,
        clock: Callable[[], datetime] | None = None,
    ) -> None:
        self._official = official
        self._send = send
        self._pending = pending
        self._billing = billing
        self._model_choice = model_choice
        self._models = models
        self._default_permission = default_permission
        self._poll_interval = poll_interval
        self._reconcile_interval = reconcile_interval
        self._clock = clock or (lambda: datetime.now(UTC))

    async def run(
        self,
        occurrence: OccurrenceRow,
        definition: DefinitionRow,
        *,
        started_at: str,
        on_session: SessionBound | None = None,
    ) -> RunOutcome:
        del started_at  # 时间元数据由执行器落库；本方法只产出执行结论
        snapshot = occurrence.definition_snapshot
        space_id = str(snapshot.get("space_id") or definition.space_id)
        try:
            model_id = await self._model_choice.resolve(
                snapshot.get("model_id"), space_id=space_id
            )
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            return RunOutcome(
                failure_reason=report.failure_code_of(exc, default=AUTOMATION_MODEL_INVALID)
            )
        output_mode = str(snapshot.get("output_mode") or "new_session")
        merged_id = definition.merged_session_id if output_mode == "merged" else None
        owner_type: Literal["draft", "session"]
        if merged_id:
            owner_type, owner_id = "session", merged_id
            failure = await self._sync_merged_model(merged_id, model_id)
            if failure is not None:
                return RunOutcome(failure_reason=failure)
        else:
            owner_type, owner_id = "draft", occurrence.id
        name = str(snapshot.get("name") or definition.name or "")
        unattended = snapshot.get("unattended", True) is not False
        mode = UNATTENDED_PERMISSION_MODE if unattended else self._default_mode()
        prompt = str(snapshot.get("prompt") or "")
        if not prompt:
            return RunOutcome(failure_reason=report.FAILURE_EXECUTION)
        cmid = str(uuid.uuid4())
        sent_since = iso_utc(self._clock())
        payload = ChatSendPayload(text=prompt, model_id=model_id, space_id=space_id)
        try:
            dispatch = await self._send.send(
                SendCommand(
                    client_message_id=cmid,
                    owner_type=owner_type,
                    owner_id=owner_id,
                    payload=payload,
                ),
                session_name=name if owner_type == "draft" else None,
                session_mode=mode,
            )
        except asyncio.CancelledError:
            raise
        except ModelConfigUnavailable:
            return RunOutcome(failure_reason=AUTOMATION_MODEL_INVALID)
        except Exception as exc:
            return RunOutcome(failure_reason=report.failure_code_of(exc, default=FAILURE_SEND))
        if dispatch.status != "accepted":
            return RunOutcome(failure_reason=dispatch.error_code or FAILURE_SEND)
        session_id, agent_id = dispatch.session_id, dispatch.agent_id
        if not session_id or not agent_id:
            return RunOutcome(failure_reason=FAILURE_SEND)
        if on_session is not None:
            try:
                on_session(occurrence, session_id, owner_type == "draft")
            except Exception:
                pass  # 回写失败不阻断执行；终态报告仍会记录本次结果
        try:
            result = await self._await_round(
                cmid, session_id, agent_id, sent_since,
                verify_reply=owner_type == "session",
            )
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            return RunOutcome(failure_reason=report.failure_code_of(exc, default=FAILURE_SEND))
        if result.failure_reason is not None or result.record is None:
            return RunOutcome(failure_reason=result.failure_reason or FAILURE_SEND)
        status, failure_reason, partial = report.outcome_from_record(result.record)
        summary = await self._summary(agent_id, session_id, result.reply_id)
        credits: int | float = 0
        if (
            result.reply_id is not None
            and result.record.billable
            and result.record.run_state != "admission_rejected"
        ):
            credits = await self._credits(result.reply_id)
        return RunOutcome(
            status=status,
            failure_reason=failure_reason,
            partial_due_to_credit=partial,
            summary=summary,
            credits_consumed=credits,
        )

    def _default_mode(self) -> str:
        """unattended=0：沿用账号当前默认权限档（与新建会话草稿同一解析，§10.4）。"""
        remembered = (
            self._default_permission() if self._default_permission is not None else None
        )
        if remembered is not None and validate_ui_mode(remembered):
            return remembered
        return DEFAULT_SEND_PERMISSION_MODE

    async def _sync_merged_model(self, session_id: str, model_id: str) -> str | None:
        """合并会话复用既有会话：任务模型变更时先经官方会话接口切换再发送。"""
        if self._models is None:
            return None
        try:
            resolved = self._models.resolve(model_id)
        except Exception:
            return AUTOMATION_MODEL_INVALID
        view = await self._official.locate_session(session_id)
        if view is None:
            return FAILURE_SEND
        session = view.get("session", view)
        config = session.get("config", {}) if isinstance(session, dict) else {}
        chat = config.get("chat_model_config", {}) if isinstance(config, dict) else {}
        current = str(chat.get("model") or "") if isinstance(chat, dict) else ""
        target = str(resolved.get("config", resolved).get("model") or "")
        if current == target:
            return None
        agent_id = str(view.get("agent_id") or session.get("agent_id") or "")
        if not agent_id:
            return FAILURE_SEND
        try:
            credential_id = await self._official.ensure_credential(resolved["credential_data"])
            await self._official.patch_session(
                agent_id, session_id,
                {**resolved.get("config", resolved), "credential_id": credential_id},
            )
        except Exception as exc:
            if getattr(exc, "status_code", None) == 409:
                return "MODEL_SWITCH_CONFLICT"
            return AUTOMATION_MODEL_INVALID
        return None

    async def _await_round(
        self,
        cmid: str,
        session_id: str,
        agent_id: str,
        sent_since: str,
        *,
        verify_reply: bool,
    ) -> _RoundResult:
        """等待本轮进入本地终态/准入拒绝；派发失活与停驻等待按失败显式收口。

        停驻（等待人工确认/外部结果）在无人值守下无人可答，会永久占住空间执行锁：
        发现即打断官方轮次，由官方收尾路径落终态；打断后仍停驻则直接按中断收口。
        """
        loop = asyncio.get_running_loop()
        last_reconcile = loop.time()
        lookup_at = loop.time()
        reply_id: str | None = None
        interrupted = False
        while True:
            now = loop.time()
            if now - last_reconcile >= self._reconcile_interval:
                last_reconcile = now
                try:
                    dispatch = await self._send.read(cmid)
                except Exception:
                    dispatch = None
                if dispatch is not None and dispatch.status == "failed":
                    return _RoundResult(
                        None, None, dispatch.error_code or FAILURE_SEND
                    )
                if await self._parked(agent_id, session_id):
                    if interrupted:
                        return _RoundResult(None, reply_id, report.FAILURE_INTERRUPTED)
                    await self._interrupt(agent_id, session_id)
                    interrupted = True
            if verify_reply and reply_id is None and now >= lookup_at:
                lookup_at = now + self._reconcile_interval
                reply_id = await self._reply_from_history(agent_id, session_id, cmid)
            if verify_reply:
                record = None if reply_id is None else self._pending.get(reply_id)
            else:
                record = self._pending.latest_for_session(session_id)
                if record is not None and not _not_before(record.started_at, sent_since):
                    record = None
            if record is not None and record.run_state in ("terminal", "admission_rejected"):
                return _RoundResult(record, record.reply_id)
            await asyncio.sleep(self._poll_interval)

    async def _parked(self, agent_id: str, session_id: str) -> bool:
        """官方会话是否停驻等待人工（此类轮次无人值守下永远不会自行结束）。"""
        try:
            body = await self._official.status(agent_id, session_id)
        except Exception:
            return False
        return str(body.get("status") or "") in PARKED_STATUSES

    async def _interrupt(self, agent_id: str, session_id: str) -> None:
        try:
            await self._official.interrupt(agent_id, session_id)
        except Exception:
            pass  # 打断失败下一周期仍停驻即按中断收口，不空等

    async def _reply_from_history(
        self, agent_id: str, session_id: str, cmid: str
    ) -> str | None:
        page = await self._read_history(agent_id, session_id)
        if page is None:
            return None
        message = history_message(page, cmid)
        if message is None:
            return None
        return reply_after(page, message)

    async def _read_history(
        self, agent_id: str, session_id: str
    ) -> dict[str, Any] | None:
        """分页读全官方历史（单页在长轮次下会漏掉本轮用户消息）。"""
        try:
            return await read_history(self._official, agent_id, session_id)
        except Exception:
            return None

    async def _summary(
        self, agent_id: str, session_id: str, reply_id: str | None
    ) -> str | None:
        if reply_id is None:
            return None
        for attempt in range(3):
            history = await self._read_history(agent_id, session_id)
            summary = report.summary_from_history(history, reply_id)
            if summary:
                return summary
            if attempt < 2:
                await asyncio.sleep(self._poll_interval)
        return None

    async def _credits(self, reply_id: str) -> int | float:
        cloud_round: Any = None
        for attempt in range(4):
            try:
                cloud_round = await self._billing.get_round(reply_id)
            except Exception:
                break
            if isinstance(cloud_round, dict):
                status = str(cloud_round.get("status") or "")
                if (
                    status in ("closed", "stopped", "expired")
                    or cloud_round.get("settled_at") is not None
                ):
                    break
            if attempt < 3:
                await asyncio.sleep(self._poll_interval)
        return report.credits_of_round(cloud_round)


def _not_before(started_at: str | None, sent_since: str) -> bool:
    if not started_at:
        return False
    try:
        return parse_moment(started_at) >= parse_moment(sent_since)
    except Exception:
        return False
