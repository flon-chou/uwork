"""计费内核层：官方轮生命周期、逐调用守卫与统一收尾（§8.3/§5.5.2）。

REPLY_START 先 yield 再预检：预检完成前不放行模型/工具事件；明确拒绝先标
admission_rejected 再发 CUSTOM 事件并抛 BillingStopError；网络/5xx 未知保持
unknown 并停止模型调用（恢复/outbox 核对）。CUSTOM:chat_dispatch_started 不受
armed() 门控——它是唯一 cmid↔reply_id 映射载体，未武装运行时同样发射。
逐调用守卫：on_model_call checkpoint＋TOOL_CALL_START 前再 checkpoint。
REPLY_END 先 yield 再按 §11.4 映射调 coordinator；无 finally 无条件 close。
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncGenerator, Awaitable, Callable
from pathlib import Path
from typing import Any

from agentscope.event import CustomEvent
from agentscope.middleware import MiddlewareBase

from uwork_kernel.platform.assembly_timing import mark_assembly
from uwork_kernel.turn.admission_support import (
    best_effort_awaiting,
    latest_running_reply,
    mark_quietly,
    precheck_or_none,
    seed_reply_hint,
)
from uwork_kernel.turn.assembly import record_assembly
from uwork_kernel.turn.contract import (
    CUSTOM_ADMISSION_REJECTED,
    CUSTOM_ADMISSION_UNKNOWN,
    CUSTOM_DISPATCH_STARTED,
    UNKNOWN_ADMISSION_CODE,
    UNKNOWN_ADMISSION_DETAIL,
    UNKNOWN_ADMISSION_MESSAGE,
    BatchState,
    RoundContextResolver,
    RunState,
    admission_detail,
    billing_stop_args,
    client_message_id_of,
    dispatch_value,
    event_type,
    is_byok_model,
    official_terminal_args,
    record_expires_at,
)
from uwork_kernel.turn.ledger import (
    BILLING_CONCURRENCY_LIMIT,
    BILLING_PRECHECK_REQUIRED,
    BILLING_ROUND_INVALID,
    parse_precheck,
)
from uwork_kernel.turn.provider_error import (
    provider_error_publisher,
    register_provider_error_sink,
    unregister_provider_error_sink,
)
from uwork_kernel.turn.round import RoundCloseCoordinator
from uwork_kernel.turn.store import PendingReplyStore

logger = logging.getLogger("uwork_kernel.turn.admission")

# 官方内部唤醒轮容量等待的有界退避参数（§5.5.2）；交互轮不等待。
CAPACITY_WAIT_INITIAL = 0.5
CAPACITY_WAIT_MAX = 5.0
CAPACITY_WAIT_LIMIT = 60.0


class BillingStopError(Exception):
    """内核层计费拒绝（§5.6 三层拦截之内核层）。"""

    def __init__(self, code: str, message: str, stop_reason: str | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.stop_reason = stop_reason


def _billing_stop_args(exc: BillingStopError) -> tuple[str, str | None, str | None]:
    return billing_stop_args(exc.code, exc.stop_reason)


class BillingRoundMiddleware(MiddlewareBase):
    """官方轮生命周期入口/出口＋逐调用守卫（on_reply 洋葱层）。"""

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
    ) -> None:
        self._db_path = db_path
        self._billing = billing
        self._pending = pending
        self._coordinator = coordinator
        self._resolver = resolver
        self._session_id = session_id
        self._bus = bus
        self._user_id = user_id
        self._agent_id = agent_id
        self._workspace_id_of = workspace_id_of
        self._reply_id: str | None = None
        self._billable = False

    async def on_reply(
        self,
        agent: Any,
        input_kwargs: dict[str, Any],
        next_handler: Callable[..., Any],
    ) -> AsyncGenerator[Any, None]:
        agen = next_handler(**input_kwargs)
        # 官方续接不再发 REPLY_START，沿用原轮登记与逐调用守卫。
        inputs = input_kwargs.get("inputs")
        if event_type(inputs) in ("USER_CONFIRM_RESULT", "EXTERNAL_EXECUTION_RESULT"):
            reply_id = str(getattr(inputs, "reply_id", ""))
            record = self._pending.get(reply_id)
            if record is None or record.session_id != self._session_id:
                raise BillingStopError(BILLING_PRECHECK_REQUIRED, "续接轮登记不存在")
            self._reply_id, self._billable = reply_id, record.billable
            seed_reply_hint(agent, reply_id)
            async for event in self._forward_rest(reply_id, agen):
                yield event
            return
        # ① REPLY_START 先 yield；官方消息建立后再走预检（§8.3 时序）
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
        if not self._billing.armed():
            # 未武装开发运行时：写 billable=false/batch_state=no 后透传（§8.3）
            await self._start_local_round(reply_id, session_id, agent, billable=False)
            await self._record_assembly(reply_id, session_id)
            seed_reply_hint(agent, reply_id)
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
        if self._billable:
            verdict = parse_precheck(await precheck_or_none(self._billing, record, session_id))
            if (
                verdict.kind == "rejected"
                and verdict.code == BILLING_CONCURRENCY_LIMIT
                and client_message_id is None
            ):  # 仅内部轮等待；交互轮容量拒绝即显式失败
                verdict = await self._await_capacity(record, session_id)
            if verdict.kind == "rejected":
                # 明确拒绝：先 coordinator 标 admission_rejected，再发 CUSTOM（§8.3）
                await self._coordinator.mark_terminal(
                    reply_id,
                    product_state="admission_rejected",
                    finished_reason=None,
                    stop_reason=verdict.code,
                )
                yield CustomEvent(
                    name=CUSTOM_ADMISSION_REJECTED,
                    value={
                        "reply_id": reply_id,
                        "code": verdict.code or "",
                        "detail": admission_detail(verdict.code),
                    },
                )
                raise BillingStopError(
                    verdict.code or BILLING_ROUND_INVALID,
                    f"云端预检拒绝（{verdict.code}）：本轮不产生模型调用与费用",
                    stop_reason=verdict.code,
                )
            if verdict.kind == "unknown":
                # 网络/5xx 未知：保持 unknown 并停止模型调用，由恢复/outbox 核对
                self._pending.transition(
                    reply_id,
                    batch_state=BatchState.UNKNOWN,
                    admission_status="unknown",
                )
                yield CustomEvent(
                    name=CUSTOM_ADMISSION_UNKNOWN,
                    value={
                        "reply_id": reply_id,
                        "detail": UNKNOWN_ADMISSION_DETAIL,
                    },
                )
                raise BillingStopError(
                    UNKNOWN_ADMISSION_CODE,
                    UNKNOWN_ADMISSION_MESSAGE,
                )
            self._pending.transition(
                reply_id,
                batch_state=BatchState.YES,
                admission_status="accepted",
            )
            record_expires_at(self._db_path, reply_id, verdict.expires_at)
        # ② 预检通过：继续官方事件流（模型/工具事件自此放行）
        rest = self._forward_rest(reply_id, agen)
        try:
            async for event in rest:
                yield event
        finally:
            await rest.aclose()

    async def _forward_rest(self, reply_id: str, agen: Any) -> AsyncGenerator[Any, None]:
        """消费方关闭外层生成器时，先关闭内层流以保留已记录终态。"""
        register_provider_error_sink(
            reply_id,
            publish=provider_error_publisher(
                self._pending, self._bus, self._session_id, reply_id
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
                if etype == "REPLY_END" and finished_args is None:
                    # 先记录权威终态，仍保持先 yield、后 coordinator 的对外顺序
                    finished_args = official_terminal_args(event)
                yield event
        except BillingStopError as exc:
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
            # REPLY_END 先 yield（循环内），再按映射调 coordinator（§11.4）
            await self._coordinator.mark_terminal(
                reply_id,
                product_state=finished_args[0],
                finished_reason=finished_args[1],
                stop_reason=finished_args[2],
            )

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

    async def _await_capacity(self, record: Any, session_id: str) -> Any:
        """官方内部轮遇容量拒绝：同轮有界等待复检，不以结束回复收场（§5.5.2）。"""
        self._pending.transition(record.reply_id, run_state=RunState.WAITING_ADMISSION)
        delay = CAPACITY_WAIT_INITIAL
        waited = 0.0
        verdict = parse_precheck(await precheck_or_none(self._billing, record, session_id))
        while (
            verdict.kind == "rejected"
            and verdict.code == BILLING_CONCURRENCY_LIMIT
            and waited < CAPACITY_WAIT_LIMIT
        ):
            await asyncio.sleep(delay)
            waited += delay
            delay = min(delay * 2, CAPACITY_WAIT_MAX)
            verdict = parse_precheck(await precheck_or_none(self._billing, record, session_id))
        self._pending.transition(record.reply_id, run_state=RunState.RUNNING)
        return verdict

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

def build_billing_middleware_factory(
    billing: Any,
    pending: PendingReplyStore,
    coordinator: RoundCloseCoordinator,
    resolver: RoundContextResolver,
    db_path: Path,
    bus: Any,
    workspace_id_of: Callable[[str, str, str], Awaitable[str | None]],
) -> Callable[[str, str, str], Awaitable[list[Any]]]:
    """AgentMiddlewareFactory 公开签名（create_app extra_agent_middlewares）。"""

    async def factory(user_id: str, agent_id: str, session_id: str) -> list[Any]:
        return [
            BillingRoundMiddleware(
                billing, pending, coordinator, resolver, session_id, db_path, bus,
                user_id, agent_id, workspace_id_of,
            )
        ]

    return factory
