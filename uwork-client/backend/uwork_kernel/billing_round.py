"""轮次计费内核半边（阶段 5 T-a08；US-CLI-43；§5.5/§5.6 消费链）。

内核消费链最小接线（官方公开扩展面，P-10 探针先例形态）：

- 产品网关凭据 ``uwork_gateway_credential``：经官方 ``create_app(
  extra_credentials=...)`` 注册面装配；模型子类 ``GatewayChatModel`` 在
  ``__call__``（主链/工具循环）与 ``generate_structured_output``（标题/
  压缩）两条调用路径逐调用注入 ``X-UWork-Reply-Id``/``X-UWork-Request-Id``
  （§5.6 协议头）——模型出网只经云端模型网关（架构铁律），轮归属经实例
  属性 ``reply_hint`` 传递（探针实证：标题/压缩调用不经 on_model_call，
  归属只能经模型实例属性覆盖）。
- 开轮端点 ``POST /v1/chat/{session_id}/round``：内核代发云端预检（§5.6
  协议：reply_id 内核生成、space_id 取本地空间关联、model_id 调用方声明；
  Bearer 经主进程注入 ``UWORK_KERNEL_BEARER``，内核不持有账号凭据）；
  云端拒绝原样透传（RFC 9457 problem 体）。
- 轮中间件 ``BillingRoundMiddleware``：``on_reply`` 洋葱入口种入 reply_hint、
  轮末经 ``/close`` 封账（completed/interrupted/partial_due_to_credit/error）；
  未持登录态（未 armed）全程透传——开发/离线内核不受计费门约束，云端
  网关仍是唯一计费真源（漏报端侧结束不影响网关收费，§5.5.2-7）。
"""

from __future__ import annotations

import asyncio
import os
import secrets
import threading
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any, Literal

import httpx
from agentscope.credential import CredentialBase
from agentscope.event import CustomEvent
from agentscope.middleware import MiddlewareBase
from agentscope.model import OpenAIChatModel
from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, SecretStr

# 错误码（§5.6 登记；内核层拒绝沿用云端同一码面）
BILLING_PRECHECK_REQUIRED = "BILLING_PRECHECK_REQUIRED"
BILLING_INSUFFICIENT_CREDIT = "BILLING_INSUFFICIENT_CREDIT"
SPACE_SESSION_UNBOUND = "SPACE_SESSION_UNBOUND"

GATEWAY_CREDENTIAL_TYPE = "uwork_gateway_credential"

_PRECHECK_PATH = "/api/v1/billing/rounds"
_CLOSE_PATH = "/api/v1/billing/rounds/{reply_id}/close"

SpaceStatusOf = Callable[[str], "tuple[str, str] | None"]


class GatewayCredential(CredentialBase):
    """产品网关凭据（官方 extra_credentials 注册面；探针先例字段形态）。

    ``api_key``＝网关令牌（OS 钥匙串经客户端写入官方凭据存储）；
    ``base_url``＝云端模型网关 OpenAI 出口基址
    （``<server>/api/v1/model-gateway/v1``）。
    """

    model_config = {"title": "UWork Model Gateway"}

    type: Literal["uwork_gateway_credential"] = "uwork_gateway_credential"
    api_key: SecretStr
    base_url: str | None = None
    organization: str | None = None  # OpenAIChatModel.__init__ 读取，须对齐官方字段面

    @classmethod
    def get_chat_model_class(cls) -> Any:  # 官方签名 Type[ChatModelBase]；type 字段遮蔽内建名
        return GatewayChatModel


class GatewayChatModel(OpenAIChatModel):
    """网关模型子类：逐调用注入轮/调用标识头（§5.6 协议头）。"""

    # 官方基类钉 type=Literal['openai_chat']（实例化不传 type，类默认即生效——
    # get_model 只传 credential/model/parameters，探针同款子类自定义 type）
    type: Literal["uwork_gateway_model"] = "uwork_gateway_model"  # type: ignore[assignment]
    reply_hint: str = "unattributed"

    def __init__(self, **kwargs: Any) -> None:
        # 官方 get_model 不传 context_size 时构造默认压过子类字段——探针同款兜底
        kwargs.setdefault("context_size", 100000)
        super().__init__(**kwargs)

    def _gateway_headers(self) -> dict[str, str]:
        return {
            "X-UWork-Request-Id": f"krq{secrets.token_hex(6)}",
            "X-UWork-Reply-Id": self.reply_hint,
        }

    async def __call__(
        self,
        messages: Any,
        tools: Any = None,
        tool_choice: Any = None,
        **kwargs: Any,
    ) -> Any:
        return await super().__call__(
            messages,
            tools=tools,
            tool_choice=tool_choice,
            extra_headers=self._gateway_headers(),
            **kwargs,
        )

    async def generate_structured_output(
        self, messages: Any, structured_model: Any, **kwargs: Any
    ) -> Any:
        return await super().generate_structured_output(
            messages,
            structured_model,
            extra_headers=self._gateway_headers(),
            **kwargs,
        )


@dataclass
class RoundRef:
    """会话在途轮登记项（state：open=已预检未发轮；inflight=轮运行中；done=已封账）。"""

    reply_id: str
    space_id: str
    model_id: str
    state: str = "open"


class RoundRegistry:
    """会话→在途轮内存登记（单账号运行时；新开轮覆盖旧轮）。"""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._rounds: dict[str, RoundRef] = {}

    def open(self, session_id: str, reply_id: str, space_id: str, model_id: str) -> RoundRef:
        with self._lock:
            ref = RoundRef(reply_id=reply_id, space_id=space_id, model_id=model_id)
            self._rounds[session_id] = ref
            return ref

    def running(self, session_id: str) -> RoundRef | None:
        """可发轮引用（open/inflight）；无登记或已封账返回 None。"""
        with self._lock:
            ref = self._rounds.get(session_id)
            return ref if ref is not None and ref.state != "done" else None

    def set_state(self, session_id: str, state: str) -> None:
        with self._lock:
            ref = self._rounds.get(session_id)
            if ref is not None:
                ref.state = state


class BillingStopError(Exception):
    """内核层计费拒绝（§5.6 三层拦截之内核层）。"""

    def __init__(self, code: str, message: str, stop_reason: str | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.stop_reason = stop_reason


class RoundBilling:
    """云端轮次端点客户端（Bearer 经主进程注入 ``UWORK_KERNEL_BEARER``）。"""

    def __init__(self, server_url: str, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self._client = httpx.AsyncClient(
            base_url=server_url, trust_env=False, transport=transport, timeout=15
        )

    @staticmethod
    def authorization() -> str | None:
        token = os.environ.get("UWORK_KERNEL_BEARER")
        if not token:
            return None
        return token if " " in token else f"Bearer {token}"

    @classmethod
    def armed(cls) -> bool:
        """计费门武装条件：内核持有登录态（无登录态＝开发/离线形态，透传）。"""
        return cls.authorization() is not None

    async def precheck(self, reply_id: str, space_id: str, model_id: str) -> httpx.Response:
        return await self._client.post(
            _PRECHECK_PATH,
            json={"reply_id": reply_id, "space_id": space_id, "model_id": model_id},
            headers={"Authorization": self.authorization() or ""},
        )

    async def close(self, reply_id: str, finished_reason: str) -> None:
        """轮末封账（best-effort：失败由云端租期扫描收尾，不阻塞回复流）。"""
        auth = self.authorization()
        if auth is None:
            return
        try:
            await self._client.post(
                _CLOSE_PATH.format(reply_id=reply_id),
                json={"finished_reason": finished_reason},
                headers={"Authorization": auth},
            )
        except httpx.HTTPError:
            return


def _finish_reason_of(exc: BillingStopError) -> str:
    """计费拒绝→封账 finished_reason（§5.6 收尾唯一语义；CHECK 约束四值域）。"""
    if exc.code == BILLING_INSUFFICIENT_CREDIT:
        return "partial_due_to_credit"
    if exc.code == BILLING_PRECHECK_REQUIRED:
        return "error"
    return "error"


class BillingRoundMiddleware(MiddlewareBase):
    """轮归属种入＋轮末封账（on_reply 洋葱入口/出口）。"""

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


def build_billing_middleware_factory(
    billing: RoundBilling, registry: RoundRegistry
) -> Callable[[str, str, str], Awaitable[list[Any]]]:
    """AgentMiddlewareFactory 公开签名（create_app extra_agent_middlewares）。"""

    async def factory(user_id: str, agent_id: str, session_id: str) -> list[Any]:
        return [BillingRoundMiddleware(billing, registry, session_id)]

    return factory


class RoundPayload(BaseModel):
    """开轮请求体：model_id 调用方声明（客户端已知所选模型）。"""

    model_id: str


def _json_of(response: httpx.Response) -> dict[str, Any]:
    try:
        parsed = response.json()
    except ValueError:
        return {}
    return parsed if isinstance(parsed, dict) else {}


def build_billing_router(
    billing: RoundBilling,
    registry: RoundRegistry,
    space_status_of: SpaceStatusOf,
) -> APIRouter:
    """开轮端点（POST /v1/chat/{session_id}/round；票据鉴权复用壳层）。"""

    router = APIRouter()

    @router.post("/v1/chat/{session_id}/round", response_model=None)
    async def open_round(
        session_id: str, payload: RoundPayload
    ) -> dict[str, Any] | Response:
        if not billing.armed():
            raise HTTPException(
                status_code=409,
                detail={
                    "code": BILLING_PRECHECK_REQUIRED,
                    "message": "内核未持有登录态（UWORK_KERNEL_BEARER 未注入），无法预检开轮",
                },
            )
        existing = registry.running(session_id)
        if existing is not None:
            # 幂等重放：云端预检同 reply_id 幂等（touch 活跃），返回在途轮
            return {
                "session_id": session_id,
                "reply_id": existing.reply_id,
                "space_id": existing.space_id,
                "model_id": existing.model_id,
                "state": existing.state,
            }
        space = space_status_of(session_id)
        if space is None:
            raise HTTPException(
                status_code=409,
                detail={
                    "code": SPACE_SESSION_UNBOUND,
                    "message": "会话未建立空间关联：先经 POST /v1/sessions/{id}/bind 绑定空间",
                },
            )
        reply_id = f"kr{secrets.token_hex(6)}"
        try:
            response = await billing.precheck(reply_id, space[0], payload.model_id)
        except httpx.HTTPError as exc:
            raise HTTPException(
                status_code=502, detail={"message": f"预检上游不可达：{exc}"}
            ) from exc
        if response.status_code // 100 != 2:
            # 云端拒绝原样透传（RFC 9457 problem 体；余额/权限语义由云端裁决）
            return Response(
                content=response.content,
                status_code=response.status_code,
                media_type=response.headers.get("content-type", "application/problem+json"),
            )
        ref = registry.open(session_id, reply_id, space[0], payload.model_id)
        body = _json_of(response)
        return {
            "session_id": session_id,
            "reply_id": ref.reply_id,
            "space_id": ref.space_id,
            "model_id": ref.model_id,
            "rules_version": body.get("rules_version"),
            "rate_version": body.get("rate_version"),
            "expires_at": body.get("expires_at"),
        }

    return router
