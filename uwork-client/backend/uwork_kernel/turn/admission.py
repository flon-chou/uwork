"""计费内核层：官方轮生命周期、逐调用守卫与统一收尾（§8.3/§5.5.2）。

REPLY_START 先 yield 再建立本地轮登记；预检/容量等待在 on_reasoning（官方
InboxMiddleware 消费收件箱之后、核心模型调用之前）执行，拒绝时收件箱已空，
官方不再重排孤儿唤醒。明确拒绝先标 admission_rejected 再发 CUSTOM 事件并抛
BillingStopError；网络/5xx 未知保持 unknown 并停止模型调用（恢复/outbox 核对）。
CUSTOM:chat_dispatch_started 不受 armed() 门控——它是唯一 cmid↔reply_id 映射载体。
逐调用守卫：on_model_call checkpoint＋TOOL_CALL_START 前再 checkpoint。
REPLY_END 先 yield；回复流真正耗尽后按 §11.4 映射调 coordinator 落终态（终态投影
由最外层 RoundTimingMiddleware 在耗时结算后统一补广播）；无 finally 无条件 close。
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncGenerator, Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from agentscope.event import CustomEvent
from agentscope.middleware import MiddlewareBase

from uwork_kernel.platform.assembly_timing import mark_assembly
from uwork_kernel.turn.admission_gate import admission_gate
from uwork_kernel.turn.admission_support import (
    BillingStopError,
    best_effort_awaiting,
    latest_running_reply,
    mark_quietly,
    seed_reply_hint,
)
from uwork_kernel.turn.assembly import record_assembly
from uwork_kernel.turn.contract import (
    CUSTOM_DISPATCH_STARTED,
    BatchState,
    RoundContextResolver,
    RunState,
    billing_stop_args,
    client_message_id_of,
    dispatch_value,
    event_type,
    is_byok_model,
    official_terminal_args,
)
from uwork_kernel.turn.inflight import InflightClaim, adopt_inflight, release_inflight
from uwork_kernel.turn.ledger import BILLING_PRECHECK_REQUIRED
from uwork_kernel.turn.provider_error import (
    provider_error_publisher,
    register_provider_error_sink,
    unregister_provider_error_sink,
)
from uwork_kernel.turn.round import RoundCloseCoordinator
from uwork_kernel.turn.store import PendingReplyStore

logger = logging.getLogger("uwork_kernel.turn.admission")


def _billing_stop_args(exc: BillingStopError) -> tuple[str, str | None, str | None]:
    return billing_stop_args(exc.code, exc.stop_reason)


@dataclass(slots=True)
class _AdmissionRequest:
    """首个 reasoning 步消费的预检上下文（on_reply 建立、on_reasoning 消费一次）。"""

    record: Any
    reply_id: str
    session_id: str
    client_message_id: str | None
    billable: bool


class BillingRoundMiddleware(MiddlewareBase):
    """官方轮生命周期入口/出口＋逐调用守卫（on_reply/on_reasoning 洋葱层）。"""

    def __init__(
        self,
        billing: Any,
        pending: PendingReplyStore,
        coordinator: RoundCloseCoordinator,
        resolver: RoundContextResolver,
        session_id: str,
        db_path: Path,
        bus: Any,
        user_id: str,
        agent_id: str,
        workspace_id_of: Callable[[str, str, str], Awaitable[str | None]],
        *,
        team_group_of: Callable[[str], Awaitable[str | None]] | None = None,
        wake_gate: Any = None,
    ) -> None:
        self._billing = billing
        self._pending = pending
        self._coordinator = coordinator
        self._resolver = resolver
        self._session_id = session_id
        self._db_path = db_path
        self._bus = bus
        self._user_id = user_id
        self._agent_id = agent_id
        self._workspace_id_of = workspace_id_of
        self._team_group_of = team_group_of
        self._wake_gate = wake_gate
        self._reply_id: str | None = None
        self._billable = False
        self._admission_request: _AdmissionRequest | None = None
        self._concurrency_group: str | None = None
        self._admission_stop_reply: str | None = None

    async def on_reply(
        self,
        agent: Any,
        input_kwargs: dict[str, Any],
        next_handler: Callable[..., Any],
    ) -> AsyncGenerator[Any, None]:
        """在途登记包装：本进程驱动中的回复不归恢复扫描接管（turn.inflight）。"""
        inputs = input_kwargs.get("inputs")
        reply_id = ""
        if event_type(inputs) in ("USER_CONFIRM_RESULT", "EXTERNAL_EXECUTION_RESULT"):
            reply_id = str(getattr(inputs, "reply_id", "") or "")
        claim: InflightClaim | None = (
            adopt_inflight(reply_id) if reply_id != "" else None
        )
        events = self._reply_events(agent, input_kwargs, next_handler)
        try:
            async for event in events:
                if claim is None and event_type(event) == "REPLY_START":
                    reply_id = str(getattr(event, "reply_id", "") or "")
                    if reply_id != "":
                        claim = adopt_inflight(reply_id)
                yield event
        finally:
            try:
                await events.aclose()
            finally:
                if claim is not None:
                    release_inflight(claim)

    async def on_reasoning(
        self,
        agent: Any,
        input_kwargs: dict[str, Any],
        next_handler: Callable[..., Any],
    ) -> AsyncGenerator[Any, None]:
        """首个 reasoning 步执行云端准入（位于官方 InboxMiddleware 消费收件箱之后）。"""
        request = self._admission_request
        self._admission_request = None
        if request is not None and request.billable and self._billing.armed():
            try:
                async for event in admission_gate(
                    billing=self._billing,
                    pending=self._pending,
                    coordinator=self._coordinator,
                    record=request.record,
                    reply_id=request.reply_id,
                    session_id=request.session_id,
                    billable=request.billable,
                    client_message_id=request.client_message_id,
                    db_path=self._db_path,
                    concurrency_group=self._concurrency_group,
                    wake_gate=self._wake_gate,
                ):
                    yield event
            except BillingStopError:
                # 准入拒绝/未决由 admission_gate 自发 CUSTOM 事件并自行收口，不走 billing_stopped
                self._admission_stop_reply = request.reply_id
                raise
        async for event in next_handler(**input_kwargs):
            yield event

    async def _reply_events(
        self,
        agent: Any,
        input_kwargs: dict[str, Any],
        next_handler: Callable[..., Any],
    ) -> AsyncGenerator[Any, None]:
        agen = next_handler(**input_kwargs)
        # 官方续接不发 REPLY_START（含挂起轮打断），沿用原轮登记与逐调用守卫。
        inputs = input_kwargs.get("inputs")
        if event_type(inputs) in (
            "USER_CONFIRM_RESULT", "EXTERNAL_EXECUTION_RESULT", "USER_INTERRUPT",
        ):
            reply_id = str(getattr(inputs, "reply_id", ""))
            record = self._pending.get(reply_id)
            if record is None or record.session_id != self._session_id:
                raise BillingStopError(BILLING_PRECHECK_REQUIRED, "续接轮登记不存在")
            self._reply_id, self._billable = reply_id, record.billable
            self._admission_request = None
            self._concurrency_group = None
            seed_reply_hint(agent, reply_id)
            async for event in self._forward_rest(reply_id, agen):
                yield event
            return
        # ① REPLY_START 先 yield；官方消息建立后再走本地轮登记（§8.3 时序）
        reply_id = ""
        session_id = self._session_id
        async for event in agen:
            yield event
            if event_type(event) == "REPLY_START":
                reply_id = str(getattr(event, "reply_id", "") or "")
                session_id = str(getattr(event, "session_id", "") or "") or session_id
                break
        else:
            return  # 流在 REPLY_START 前自然结束：无事可记
        if not reply_id:
            async for event in agen:
                yield event
            return
        # W0 延迟取证锚点（零正文）：send 落库→REPLY_START 的链路时间可对日志核算
        logger.info("round start reply_id=%s session_id=%s", reply_id, session_id)
        # 映射事件不受计费武装门控（2026-12-01 修正）：client_message_id↔reply_id
        # 唯一载体，未武装运行时缺失会导致 renderer 占位消息永远停留 draft。
        client_message_id = client_message_id_of(input_kwargs)
        yield CustomEvent(
            name=CUSTOM_DISPATCH_STARTED,
            value=dispatch_value(client_message_id, reply_id),
        )
        if client_message_id and self._wake_gate is not None:
            # 用户再次发送即解除该会话的后台唤醒熔断
            self._wake_gate.unblock(session_id)
        if not self._billing.armed():
            # 未武装开发运行时：写 billable=false/batch_state=no 后透传（§8.3）
            await self._start_local_round(reply_id, session_id, agent, billable=False)
            await self._record_assembly(reply_id, session_id)
            seed_reply_hint(agent, reply_id)
            self._admission_request = None
            rest = self._forward_rest(reply_id, agen)
            try:
                async for event in rest:
                    yield event
            finally:
                await rest.aclose()
            return
        record = await self._start_local_round(reply_id, session_id, agent, billable=True)
        await self._record_assembly(reply_id, session_id)
        seed_reply_hint(agent, reply_id)
        self._admission_request = _AdmissionRequest(
            record=record,
            reply_id=reply_id,
            session_id=session_id,
            client_message_id=client_message_id,
            billable=self._billable,
        )
        # ② 预检在 on_reasoning 执行（官方 InboxMiddleware 消费收件箱之后）
        rest = self._forward_rest(reply_id, agen)
        try:
            async for event in rest:
                yield event
        finally:
            self._admission_request = None
            await rest.aclose()

    async def _forward_rest(self, reply_id: str, agen: Any) -> AsyncGenerator[Any, None]:
        """消费方关闭外层生成器时，先关闭内层流以保留已记录终态。"""
        register_provider_error_sink(
            reply_id,
            publish=provider_error_publisher(
                self._pending, self._bus, self._session_id, reply_id,
                wake_gate=self._wake_gate,
            ),
        )
        stream = self._stream_rest(reply_id, agen)
        try:
            async for event in stream:
                yield event
        finally:
            unregister_provider_error_sink(reply_id)
            await stream.aclose()

    async def _stream_rest(
        self, reply_id: str, agen: Any
    ) -> AsyncGenerator[Any, None]:
        """消费 REPLY_START 之后的官方事件流并按映射收尾（armed/未武装共用）。"""
        finished_args: tuple[str, str | None, str | None] | None = None
        try:
            async for event in agen:
                etype = event_type(event)
                if self._billable and etype == "TOOL_CALL_START":
                    # 工具前守卫：should_stop 即拒发新执行（§5.5.2-5）
                    should_stop, code, reason = await self._billing.checkpoint(reply_id)
                    if should_stop:
                        raise BillingStopError(
                            code,
                            f"内核守卫拒绝新工具执行（{code}）：仅已发出的单次调用完成",
                            stop_reason=reason,
                        )
                if etype == "REQUIRE_USER_CONFIRM":
                    # 本地 awaiting＋云端 best-effort awaiting；官方事件原样 yield
                    self._pending.transition(
                        reply_id, run_state=RunState.AWAITING_PERMISSION
                    )
                    if self._billable:
                        await best_effort_awaiting(self._billing, reply_id)
                if etype == "REPLY_END":
                    # 外层框架中间件（团队续轮/步骤提交等）可吞 REPLY_END 强制续轮：以最后一次为准
                    finished_args = official_terminal_args(event)
                yield event
        except BillingStopError as exc:
            if self._admission_stop_reply == reply_id:
                self._admission_stop_reply = None
                raise
            args = finished_args or _billing_stop_args(exc)
            await mark_quietly(self._coordinator, reply_id, args)
            yield CustomEvent(
                name="billing_stopped",
                value={"code": exc.code, "stop_reason": exc.stop_reason or ""},
            )
            raise
        except asyncio.CancelledError:
            await mark_quietly(
                self._coordinator, reply_id, finished_args or ("interrupted", "interrupted", None)
            )
            raise
        except GeneratorExit:
            await mark_quietly(
                self._coordinator, reply_id, finished_args or ("interrupted", "interrupted", None)
            )
            raise
        except Exception:
            args = finished_args or ("error", "error", "error")
            await mark_quietly(self._coordinator, reply_id, args)
            raise
        if finished_args is not None:
            # REPLY_END 先 yield（循环内），流真正耗尽后按映射调 coordinator（§11.4）；
            # 终态轮投影由最外层 RoundTimingMiddleware 在耗时结算后统一补广播
            await self._coordinator.mark_terminal(
                reply_id,
                product_state=finished_args[0],
                finished_reason=finished_args[1],
                stop_reason=finished_args[2],
            )
            if self._wake_gate is not None and finished_args[0] == "completed":
                self._wake_gate.unblock(self._session_id)

    async def on_model_call(
        self,
        agent: Any,
        input_kwargs: dict[str, Any],
        next_handler: Callable[..., Any],
    ) -> Any:
        """逐调用守卫（§5.5.2-4）：should_stop 即拒发新模型调用。"""
        if not self._billing.armed():
            return await next_handler(**input_kwargs)
        reply_id = self._reply_id or latest_running_reply(self._pending, self._session_id)
        if reply_id is None:
            raise BillingStopError(
                BILLING_PRECHECK_REQUIRED, "会话无预检轮（§5.6 内核层）"
            )
        if not self._billable:
            return await next_handler(**input_kwargs)
        should_stop, code, reason = await self._billing.checkpoint(reply_id)
        if should_stop:
            raise BillingStopError(
                code,
                f"内核守卫拒绝新模型调用（{code}）：仅已发出的单次调用完成（§5.6 优雅收尾）",
                stop_reason=reason,
            )
        return await next_handler(**input_kwargs)

    # —— 内部 ——

    async def _record_assembly(self, reply_id: str, session_id: str) -> None:
        mark_assembly("reply_start", session_id)
        await record_assembly(self._pending, self._bus, reply_id, session_id)

    async def _start_local_round(
        self, reply_id: str, session_id: str, agent: Any, *, billable: bool
    ) -> Any:
        """REPLY_START 落 pending（同 reply 读既有）；免计费轮不建云端批次认知。

        计费主体按官方工作区实例解析（§8.3）：实例取自官方会话记录，团队内
        子 Agent 随 Leader 的实例落到同一空间。
        """
        effective_billable = billable and not is_byok_model(agent)
        self._reply_id = reply_id
        self._billable = effective_billable
        self._concurrency_group = await self._resolve_concurrency_group(session_id)
        workspace_id = await self._workspace_id_of(self._user_id, self._agent_id, session_id)
        ctx = self._resolver.resolve(workspace_id, agent)
        return self._pending.upsert_started(
            reply_id,
            session_id,
            space_id=ctx.space_id,
            model_id=ctx.model_id,
            billable=effective_billable,
            batch_state=BatchState.UNKNOWN if effective_billable else BatchState.NO,
            admission_status="in_progress" if effective_billable else "accepted",
        )

    async def _resolve_concurrency_group(self, session_id: str) -> str | None:
        if self._team_group_of is None:
            return None
        try:
            team_id = await self._team_group_of(session_id)
        except Exception:
            return None
        return team_id or None
