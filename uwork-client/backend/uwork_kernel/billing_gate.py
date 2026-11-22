"""计费拦截内核层（阶段 5 T-d06；US-CLI-46；§5.6 三层拦截之内核层）。

- 会话入口校验 ``ChatEntryBillingGate``：``POST /chat/`` 无预检轮直接 409
  ``BILLING_PRECHECK_REQUIRED``（绕过前端直调内核被拒——三层拦截之内核拒；
  未持登录态不武装，开发/离线内核不受门约束）。
- 逐调用守卫 ``on_model_call``：前置 checkpoint（§5.6 工具前守卫协议），
  should_stop 即抛 ``BillingStopError`` 收束——仅已发出的单次模型调用完成
  （优雅收尾）；守卫结果不可得按拒绝新执行处理（§5.5.2-5）。
- 轮中间件 ``on_reply``：归属种入（reply_hint）＋轮末经 ``/close`` 封账
  （finished_reason＝completed/interrupted/partial_due_to_credit/error）。
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import Awaitable, Callable
from typing import Any

from agentscope.event import CustomEvent
from agentscope.middleware import MiddlewareBase
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from uwork_kernel.billing_round import (
    BILLING_INSUFFICIENT_CREDIT,
    BILLING_PRECHECK_REQUIRED,
    GatewayChatModel,
    RoundBilling,
    RoundRegistry,
)

Armed = Callable[[], bool]


class BillingStopError(Exception):
    """内核层计费拒绝（§5.6 三层拦截之内核层）。"""

    def __init__(self, code: str, message: str, stop_reason: str | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.stop_reason = stop_reason


def _finish_reason_of(exc: BillingStopError) -> str:
    """计费拒绝→封账 finished_reason（§5.6 收尾唯一语义；CHECK 约束四值域）。"""
    if exc.code == BILLING_INSUFFICIENT_CREDIT:
        return "partial_due_to_credit"
    return "error"


class BillingRoundMiddleware(MiddlewareBase):
    """轮归属种入＋逐调用守卫＋轮末封账（on_reply 洋葱入口/出口）。"""

    def __init__(self, billing: RoundBilling, registry: RoundRegistry, session_id: str) -> None:
        self._billing = billing
        self._registry = registry
        self._session_id = session_id

    async def on_reply(
        self,
        agent: Any,
        input_kwargs: dict[str, Any],
        next_handler: Callable[..., Any],
    ) -> Any:
        if not self._billing.armed():
            async for event in next_handler(**input_kwargs):
                yield event
            return
        ref = self._registry.running(self._session_id)
        if ref is None:
            raise BillingStopError(
                BILLING_PRECHECK_REQUIRED,
                "会话无预检轮：先经 POST /v1/chat/{session_id}/round 开轮（§5.6 内核层）",
            )
        model = getattr(agent, "model", None)
        if isinstance(model, GatewayChatModel):
            model.reply_hint = ref.reply_id
        self._registry.set_state(self._session_id, "inflight")
        finished = "completed"
        try:
            async for event in next_handler(**input_kwargs):
                yield event
        except BillingStopError as exc:
            finished = _finish_reason_of(exc)
            yield CustomEvent(
                name="billing_stopped",
                value={"code": exc.code, "stop_reason": exc.stop_reason or ""},
            )
            raise
        except asyncio.CancelledError:
            finished = "interrupted"
            raise
        except Exception:
            finished = "error"
            raise
        finally:
            self._registry.set_state(self._session_id, "done")
            await self._billing.close(ref.reply_id, finished)

    async def on_model_call(
        self,
        agent: Any,
        input_kwargs: dict[str, Any],
        next_handler: Callable[..., Any],
    ) -> Any:
        """逐调用守卫（§5.6 工具前守卫）：should_stop 即拒发新调用。"""
        if not self._billing.armed():
            return await next_handler(**input_kwargs)
        ref = self._registry.running(self._session_id)
        if ref is None:
            raise BillingStopError(
                BILLING_PRECHECK_REQUIRED, "会话无预检轮（§5.6 内核层）"
            )
        should_stop, code, reason = await self._billing.checkpoint(ref.reply_id)
        if should_stop:
            raise BillingStopError(
                code,
                f"内核守卫拒绝新模型调用（{code}）：仅已发出的单次调用完成（§5.6 优雅收尾）",
                stop_reason=reason,
            )
        return await next_handler(**input_kwargs)


def build_billing_middleware_factory(
    billing: RoundBilling, registry: RoundRegistry
) -> Callable[[str, str, str], Awaitable[list[Any]]]:
    """AgentMiddlewareFactory 公开签名（create_app extra_agent_middlewares）。"""

    async def factory(user_id: str, agent_id: str, session_id: str) -> list[Any]:
        return [BillingRoundMiddleware(billing, registry, session_id)]

    return factory


def _session_of(body: bytes) -> str | None:
    """请求体 session_id 提取（官方 POST /chat/ 载荷；解析失败交由下游校验）。"""
    try:
        parsed = json.loads(body.decode("utf-8")) if body else None
    except (UnicodeDecodeError, json.JSONDecodeError):
        return None
    if isinstance(parsed, dict):
        session_id = parsed.get("session_id")
        if isinstance(session_id, str) and session_id:
            return session_id
    return None


async def _send_precheck_required(send: Send, session_id: str | None) -> None:
    detail = {
        "code": BILLING_PRECHECK_REQUIRED,
        "message": (
            f"会话 {session_id or '?'} 无预检轮：先经 POST /v1/chat/"
            "{{session_id}}/round 开轮（§5.6 三层拦截之内核层）"
        ),
    }
    body = json.dumps(detail, ensure_ascii=False).encode("utf-8")
    await send(
        {
            "type": "http.response.start",
            "status": 409,
            "headers": [
                (b"content-type", b"application/json; charset=utf-8"),
                (b"content-length", str(len(body)).encode("ascii")),
            ],
        }
    )
    await send({"type": "http.response.body", "body": body})


class ChatEntryBillingGate:
    """会话入口计费门（T-d06）：官方 ``POST /chat/`` 无预检轮 409 拒绝。

    仅拦截该入口（产品发送面）；其余官方路径原样透传（票据壳层鉴权不变）。
    体读取后回放（§8.5 L4 ASGI 过滤器同形制）。
    """

    def __init__(self, app: ASGIApp, registry: RoundRegistry, armed: Armed) -> None:
        self.app = app
        self._registry = registry
        self._armed = armed

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if (
            scope.get("type") != "http"
            or scope.get("method") != "POST"
            or scope.get("path") != "/chat/"
            or not self._armed()
        ):
            await self.app(scope, receive, send)
            return
        body = bytearray()
        while True:
            message: Message = await receive()
            if message["type"] != "http.request":
                break
            body.extend(message.get("body", b""))
            if not message.get("more_body"):
                break
        session_id = _session_of(bytes(body))
        if session_id is None or self._registry.running(session_id) is not None:
            await self._replay(scope, receive, send, bytes(body))
            return
        await _send_precheck_required(send, session_id)

    async def _replay(
        self, scope: Scope, receive: Receive, send: Send, buffered: bytes
    ) -> None:
        sent = False

        async def replay() -> Message:
            nonlocal sent
            if not sent:
                sent = True
                return {"type": "http.request", "body": buffered, "more_body": False}
            return {"type": "http.disconnect"}

        await self.app(scope, replay, send)
