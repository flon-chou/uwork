"""计费内核层：官方轮生命周期、逐调用守卫与统一收尾（聊天窗口重设计 Task 4）。

设计 §8.3 REPLY_START 预检时序：``REPLY_START`` 先 yield，随后发
``CUSTOM:chat_dispatch_started``（只含 client_message_id/reply_id；2026-12-01
修正＝唯一 cmid↔reply_id 映射载体，未武装运行时同样发射，不受 ``armed()``
门控）；预检完成前不放行模型/工具事件。新 reply 建 pending→resolve→precheck：明确拒绝先 coordinator
标 admission_rejected 再发 ``CUSTOM:chat_admission_rejected`` 并抛
``BillingStopError``；网络/5xx 未知发 ``CUSTOM:chat_admission_unknown``、保持
unknown 并停止模型调用（恢复/outbox 核对）。逐调用守卫：on_model_call checkpoint
＋TOOL_CALL_START 前再 checkpoint；REQUIRE_USER_CONFIRM 本地 awaiting＋云端
best-effort（官方事件原样 yield 不投影）。``REPLY_END`` 先 yield 再按 §11.4 映射
调 coordinator；无 finally 无条件 close。

旧 ``ChatEntryBillingGate``（POST /chat/ 入口门）随 Task 4 删除：无预检轮的
拒绝改由中间件在 REPLY_START 内联完成，入口不再先行拦截。
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncGenerator, Awaitable, Callable
from pathlib import Path
from typing import Any

import httpx
from agentscope.event import CustomEvent
from agentscope.middleware import MiddlewareBase

from uwork_kernel import provider_errors
from uwork_kernel.billing_round import (
    BILLING_PRECHECK_REQUIRED,
    BILLING_ROUND_INVALID,
    parse_precheck,
)
from uwork_kernel.chat_round import RoundCloseCoordinator
from uwork_kernel.pending_reply_store import PendingReplyStore
from uwork_kernel.round_contract import (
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
from uwork_kernel.spaces_crud import SPACE_SESSION_UNBOUND

logger = logging.getLogger("uwork_kernel.billing_gate")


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
    ) -> None:
        self._db_path = db_path
        self._billing = billing
        self._pending = pending
        self._coordinator = coordinator
        self._resolver = resolver
        self._session_id = session_id
        self._bus = bus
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
            self._seed_reply_hint(agent, reply_id)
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
            self._start_local_round(reply_id, session_id, agent, billable=False)
            self._seed_reply_hint(agent, reply_id)
            rest = self._forward_rest(reply_id, agen)
            try:
                async for event in rest:
                    yield event
            finally:
                await rest.aclose()
            return
        record = self._start_local_round(reply_id, session_id, agent, billable=True)
        self._seed_reply_hint(agent, reply_id)
        if self._billable:
            verdict = parse_precheck(await self._precheck_or_none(record, session_id))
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
        stream = self._stream_rest(reply_id, agen)
        try:
            async for event in stream:
                yield event
        finally:
            provider_errors.unregister_provider_error_sink(reply_id)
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
                        await self._best_effort_awaiting(reply_id)
                if etype == "REPLY_END" and finished_args is None:
                    # 先记录权威终态，仍保持先 yield、后 coordinator 的对外顺序
                    finished_args = official_terminal_args(event)
                yield event
        except BillingStopError as exc:
            await self._mark_quietly(reply_id, finished_args or _billing_stop_args(exc))
            yield CustomEvent(
                name="billing_stopped",
                value={"code": exc.code, "stop_reason": exc.stop_reason or ""},
            )
            raise
        except asyncio.CancelledError:
            await self._mark_quietly(
                reply_id, finished_args or ("interrupted", "interrupted", None)
            )
            raise
        except GeneratorExit:
            await self._mark_quietly(
                reply_id, finished_args or ("interrupted", "interrupted", None)
            )
            raise
        except Exception:
            await self._mark_quietly(reply_id, finished_args or ("error", "error", "error"))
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
        reply_id = self._reply_id or self._latest_running_reply()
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

    def _start_local_round(
        self, reply_id: str, session_id: str, agent: Any, *, billable: bool
    ) -> Any:
        """REPLY_START 落 pending（同 reply 读既有）；免计费轮不建云端批次认知。"""
        effective_billable = billable and not is_byok_model(agent)
        self._reply_id = reply_id
        self._billable = effective_billable
        ctx = self._resolver.resolve(session_id, agent)
        return self._pending.upsert_started(
            reply_id,
            session_id,
            space_id=ctx.space_id,
            model_id=ctx.model_id,
            billable=effective_billable,
            batch_state=BatchState.UNKNOWN if effective_billable else BatchState.NO,
            admission_status="in_progress" if effective_billable else "accepted",
        )

    def _latest_running_reply(self) -> str | None:
        """无实例轮上下文时按会话取最近非终态轮（标题/压缩等辅助调用兜底）。"""
        for record in self._pending.list_nonterminal():
            if record.session_id == self._session_id:
                return record.reply_id
        return None

    def _seed_reply_hint(self, agent: Any, reply_id: str) -> None:
        """网关归属模型种入官方轮归属（X-UWork-Reply-Id 协议头同源）。

        判据：模型对象带 ``reply_hint`` 归属槽位（平台网关模型与 BYOK 网关
        模型家族同面）；非网关模型不种。
        """
        provider_errors.register_provider_error_sink(
            reply_id, bus=self._bus, pending=self._pending, session_id=self._session_id
        )
        model = getattr(agent, "model", None)
        if model is None or getattr(model, "reply_hint", None) is None:
            return
        model.reply_hint = reply_id

    async def _precheck_or_none(
        self, record: Any, session_id: str
    ) -> httpx.Response | None:
        """云端预检；网络失败返回 None（parse_precheck 判 unknown）。"""
        if record.space_id is None or record.model_id is None:
            # 无空间关联的平台模型无法预检（§8.3：会话须先绑定空间）
            return httpx.Response(
                409,
                json={"code": SPACE_SESSION_UNBOUND},
                headers={"content-type": "application/problem+json"},
            )
        try:
            response: httpx.Response | None = await self._billing.precheck(
                record.reply_id, session_id, record.space_id, record.model_id
            )
            return response
        except Exception:
            return None

    async def _best_effort_awaiting(self, reply_id: str) -> None:
        """云端执行状态转 awaiting_permission（新轮 state_version=1 起步）。"""
        try:
            await self._billing.transition_execution(reply_id, "awaiting_permission", 1)
        except Exception:
            return  # best-effort：失败不阻断 HITL，恢复/outbox 再收敛

    async def _mark_quietly(
        self, reply_id: str, args: tuple[str, str | None, str | None]
    ) -> None:
        """异常路径收尾：保留原始异常语义，收尾失败不掩盖主错误。"""
        try:
            await self._coordinator.mark_terminal(
                reply_id,
                product_state=args[0],
                finished_reason=args[1],
                stop_reason=args[2],
            )
        except Exception:
            return


def build_billing_middleware_factory(
    billing: Any,
    pending: PendingReplyStore,
    coordinator: RoundCloseCoordinator,
    resolver: RoundContextResolver,
    db_path: Path,
    bus: Any,
) -> Callable[[str, str, str], Awaitable[list[Any]]]:
    """AgentMiddlewareFactory 公开签名（create_app extra_agent_middlewares）。"""

    async def factory(user_id: str, agent_id: str, session_id: str) -> list[Any]:
        return [
            BillingRoundMiddleware(
                billing, pending, coordinator, resolver, session_id, db_path, bus
            )
        ]

    return factory
