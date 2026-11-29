"""轮次计费：官方网关凭证、轮登记与云端预检/守卫/封账（§5.5/§5.6）。"""

from __future__ import annotations

import secrets
import threading
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Literal

import httpx
from agentscope.credential import CredentialBase
from agentscope.model import OpenAIChatModel
from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, SecretStr

from uwork_kernel.custom_model_store import BYOK_MODEL_PREFIX
from uwork_kernel.runtime_auth import (
    GATEWAY_TOKEN_PLACEHOLDER,
    KERNEL_AUTH_UNAVAILABLE,
    RuntimeAuthState,
    runtime_auth,
)

# 错误码（§5.6 登记；内核层拒绝沿用云端同一码面）
BILLING_PRECHECK_REQUIRED = "BILLING_PRECHECK_REQUIRED"
BILLING_INSUFFICIENT_CREDIT = "BILLING_INSUFFICIENT_CREDIT"
BILLING_QUOTA_EXCEEDED = "BILLING_QUOTA_EXCEEDED"
BILLING_SUBJECT_SUSPENDED = "BILLING_SUBJECT_SUSPENDED"
BILLING_ROUND_INVALID = "BILLING_ROUND_INVALID"
# SPACE_SESSION_UNBOUND 复用空间域登记码（spaces_crud 为定义源，去重 2026-11-23 瘦身轮）
from uwork_kernel.spaces_crud import SPACE_SESSION_UNBOUND  # noqa: E402

GATEWAY_CREDENTIAL_TYPE = "uwork_gateway_credential"

_PRECHECK_PATH = "/api/v1/billing/rounds"
_CHECKPOINT_PATH = "/api/v1/billing/rounds/{reply_id}/checkpoint"
_CLOSE_PATH = "/api/v1/billing/rounds/{reply_id}/close"

# checkpoint stop_reason（§5.6）→ 拒绝码
_STOP_CODE_BY_REASON: dict[str, str] = {
    "credit_exhausted": BILLING_INSUFFICIENT_CREDIT,
    "quota_exhausted": BILLING_QUOTA_EXCEEDED,
    "permission_revoked": BILLING_SUBJECT_SUSPENDED,
    "expired": BILLING_ROUND_INVALID,
    "error": BILLING_ROUND_INVALID,
}

SpaceStatusOf = Callable[[str], "tuple[str, str] | None"]


def gateway_headers(reply_hint: str) -> dict[str, str]:
    """网关逐调用归属头（§5.6 协议头）。"""
    return {
        "X-UWork-Request-Id": f"krq{secrets.token_hex(6)}",
        "X-UWork-Reply-Id": reply_hint,
    }


class GatewayCredential(CredentialBase):
    """官方凭证注册面；api_key 只存占位串，真实令牌构造模型时解析。"""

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
        kwargs.setdefault("context_size", 100000)
        # 重放契约（§6.3.3）：关闭 SDK 自动重试，重试只留内核自身一层
        kwargs.setdefault("max_retries", 0)
        credential = kwargs.get("credential")
        if (
            isinstance(credential, GatewayCredential)
            and credential.api_key.get_secret_value() == GATEWAY_TOKEN_PLACEHOLDER
        ):
            token = runtime_auth.snapshot().gateway_token
            if not token:
                raise HTTPException(
                    status_code=503,
                    detail={"code": KERNEL_AUTH_UNAVAILABLE,
                            "message": "内核未持有网关令牌"},
                )
            kwargs["credential"] = credential.model_copy(
                update={"api_key": SecretStr(token)}
            )
        super().__init__(**kwargs)

    def _gateway_headers(self) -> dict[str, str]:
        return gateway_headers(self.reply_hint)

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
    billable: bool = True


class RoundRegistry:
    """会话→在途轮内存登记（单账号运行时；新开轮覆盖旧轮）。"""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._rounds: dict[str, RoundRef] = {}

    def open(
        self,
        session_id: str,
        reply_id: str,
        space_id: str,
        model_id: str,
        billable: bool = True,
    ) -> RoundRef:
        with self._lock:
            ref = RoundRef(
                reply_id=reply_id,
                space_id=space_id,
                model_id=model_id,
                billable=billable,
            )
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


class RoundBilling:
    """云端轮次端点客户端（认证状态由 RuntimeAuthState 提供）。"""

    def __init__(
        self,
        server_url: str,
        transport: httpx.AsyncBaseTransport | None = None,
        auth_state: RuntimeAuthState | None = None,
    ) -> None:
        self._client = httpx.AsyncClient(
            base_url=server_url, trust_env=False, transport=transport, timeout=15
        )
        self._auth = auth_state or runtime_auth

    @classmethod
    def configure_auth(cls, state: RuntimeAuthState) -> None:
        global runtime_auth
        runtime_auth = state

    def authorization(self) -> str | None:
        return self._auth.authorization()

    def armed(self) -> bool:
        return self.authorization() is not None

    async def precheck(self, reply_id: str, space_id: str, model_id: str) -> httpx.Response:
        return await self._client.post(
            _PRECHECK_PATH,
            json={"reply_id": reply_id, "space_id": space_id, "model_id": model_id},
            headers={"Authorization": self.authorization() or ""},
        )

    async def checkpoint(self, reply_id: str) -> tuple[bool, str, str | None]:
        """工具前守卫：拿不到结果按拒绝新执行处理。"""
        auth = self.authorization()
        if auth is None:
            return True, BILLING_PRECHECK_REQUIRED, None
        try:
            response = await self._client.post(
                _CHECKPOINT_PATH.format(reply_id=reply_id),
                headers={"Authorization": auth},
            )
        except httpx.HTTPError:
            return True, BILLING_PRECHECK_REQUIRED, None
        if response.status_code == 200:
            body = _json_of(response)
            if body.get("should_stop"):
                reason = str(body.get("stop_reason") or "error")
                return True, _STOP_CODE_BY_REASON.get(reason, BILLING_ROUND_INVALID), reason
            return False, "", None
        return True, str(_json_of(response).get("code") or BILLING_ROUND_INVALID), None

    async def close(self, reply_id: str, finished_reason: str) -> None:
        """轮末封账；失败由云端租期扫描收尾。"""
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
    """开轮端点（§8.13）；票据鉴权复用壳层。"""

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
        ref = registry.running(session_id)
        if ref is not None:
            # 同 reply_id 云端预检幂等
            return {
                "session_id": session_id,
                "reply_id": ref.reply_id,
                "space_id": ref.space_id,
                "model_id": ref.model_id,
                "state": ref.state,
                "billable": ref.billable,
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
        if payload.model_id.startswith(BYOK_MODEL_PREFIX):
            ref = registry.open(
                session_id,
                f"kr{secrets.token_hex(6)}",
                space[0],
                payload.model_id,
                billable=False,
            )
            return {
                "session_id": session_id,
                "reply_id": ref.reply_id,
                "space_id": ref.space_id,
                "model_id": ref.model_id,
                "state": ref.state,
                "billable": False,
            }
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
            "billable": True,
        }

    return router
