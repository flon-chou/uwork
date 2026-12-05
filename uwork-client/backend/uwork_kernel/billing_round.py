"""轮次计费：官方网关凭证与云端轮端点客户端（§5.5/§5.6；聊天窗口重设计 Task 4）。

Task 4 改造：删除旧开轮面（RoundRef/RoundRegistry/POST /v1/chat/{id}/round，
kr ID 随之废弃）——轮登记改由 ``chat_round.PendingReplyStore`` 承担、轮生命周期
由 ``billing_gate.BillingRoundMiddleware`` 在官方 REPLY_START 内联驱动（设计 §8.3）。
本模块只保留：
- 网关模型/凭证（GatewayChatModel/GatewayCredential，逐调用注入归属头）；
- 云端客户端（RoundBilling）：precheck（含 session_id 必填）、checkpoint、
  execution-state 转换、轮读与 close（stop_reason 可空），以及预检判定的
  ProblemDetail 语义解析（RFC 9457；429/409 携带 current_state_version）。
"""

from __future__ import annotations

import secrets
from dataclasses import dataclass
from typing import Any, Literal

import httpx
from agentscope.credential import CredentialBase
from agentscope.formatter import OpenAIChatFormatter
from agentscope.message import Msg
from agentscope.model import OpenAIChatModel
from fastapi import HTTPException
from pydantic import SecretStr

from uwork_kernel.provider_errors import ProviderErrorCapture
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
BILLING_CONCURRENCY_LIMIT = "BILLING_CONCURRENCY_LIMIT"
# SPACE_SESSION_UNBOUND 复用空间域登记码（spaces_crud 为定义源，去重 2026-11-23 瘦身轮）

GATEWAY_CREDENTIAL_TYPE = "uwork_gateway_credential"

_PRECHECK_PATH = "/api/v1/billing/rounds"
_CHECKPOINT_PATH = "/api/v1/billing/rounds/{reply_id}/checkpoint"
_EXECUTION_STATE_PATH = "/api/v1/billing/rounds/{reply_id}/execution-state"
_CLOSE_PATH = "/api/v1/billing/rounds/{reply_id}/close"
_ROUND_READ_PATH = "/api/v1/me/billing/rounds/{reply_id}"

# checkpoint stop_reason（§5.6）→ 拒绝码
_STOP_CODE_BY_REASON: dict[str, str] = {
    "credit_exhausted": BILLING_INSUFFICIENT_CREDIT,
    "quota_exhausted": BILLING_QUOTA_EXCEEDED,
    "permission_revoked": BILLING_SUBJECT_SUSPENDED,
    "expired": BILLING_ROUND_INVALID,
    "error": BILLING_ROUND_INVALID,
}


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


class GatewayChatFormatter(OpenAIChatFormatter):
    """网关请求格式化（官方扩展点）：兼容 DashScope 对 assistant 消息 content 的强制要求。

    官方 OpenAI 格式化器在「仅思考＋工具调用、无正文」时输出 ``content: null``；
    DashScope OpenAI 兼容接口要求该字段存在（空字符串亦可），否则返回
    ``invalid_request``（Field required: input.messages.N.content），导致工具调用后的
    下一轮模型请求必败。这里仅在扩展点上补齐空串，不改官方消息语义。
    """

    async def format(self, msgs: list[Msg]) -> list[dict[str, Any]]:
        formatted = await super().format(msgs)
        for message in formatted:
            if message.get("role") == "assistant" and message.get("content") is None:
                message["content"] = ""
        return formatted


class GatewayChatModel(ProviderErrorCapture, OpenAIChatModel):
    """网关模型子类：逐调用注入轮/调用标识头（§5.6 协议头）＋供应商错误透传。"""

    # 官方基类钉 type=Literal['openai_chat']（实例化不传 type，类默认即生效——
    # get_model 只传 credential/model/parameters，探针同款子类自定义 type）
    type: Literal["uwork_gateway_model"] = "uwork_gateway_model"  # type: ignore[assignment]
    reply_hint: str = "unattributed"

    def __init__(self, **kwargs: Any) -> None:
        kwargs.setdefault("context_size", 100000)
        # 重放契约（§6.3.3）：关闭 SDK 自动重试，重试只留内核自身一层
        kwargs.setdefault("max_retries", 0)
        # DashScope 兼容层要求 assistant 消息 content 非 null（工具调用轮次必现，见类注释）
        kwargs.setdefault("formatter", GatewayChatFormatter())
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


class RoundBilling:
    """云端轮次端点客户端（认证状态由 RuntimeAuthState 提供）。

    方法面（Task 4 Interfaces 登记）：``precheck/checkpoint/transition_execution/
    get_round/close``。``get_round`` 按 HTTP 语义三分：404 抛
    ``CloudRoundUnavailable``、401 抛 ``CloudCredentialInvalid``，网络/其余
    非 2xx 返回 None（不可达语义，coordinator/恢复侧按 unknown 处理）；
    ``transition_execution`` 失败抛出 ``CloudRoundUnreachable``（调用方按
    尽力而为语义吞掉）。
    """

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

    async def precheck(
        self, reply_id: str, session_id: str, space_id: str, model_id: str
    ) -> httpx.Response:
        """预检登记（PrecheckRequest 四项均必填；session_id 2026-11-29 纳入）。"""
        return await self._client.post(
            _PRECHECK_PATH,
            json={
                "reply_id": reply_id,
                "session_id": session_id,
                "space_id": space_id,
                "model_id": model_id,
            },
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

    async def transition_execution(
        self, reply_id: str, execution_state: str, expected_state_version: int
    ) -> dict[str, Any]:
        """执行状态转换（CAS 必填）；版本不匹配 409＋当前版本、容量不足 429＋当前版本。"""
        auth = self.authorization()
        if auth is None:
            raise CloudRoundUnreachable("内核未持有登录态")
        try:
            response = await self._client.post(
                _EXECUTION_STATE_PATH.format(reply_id=reply_id),
                json={
                    "execution_state": execution_state,
                    "expected_state_version": expected_state_version,
                },
                headers={"Authorization": auth},
            )
        except httpx.HTTPError as exc:
            raise CloudRoundUnreachable(str(exc)) from exc
        if response.status_code // 100 != 2:
            failure = CloudRoundUnreachable(
                f"execution-state HTTP {response.status_code}"
            )
            failure.status_code = response.status_code
            raise failure
        return _json_of(response)

    async def get_round(self, reply_id: str) -> dict[str, Any] | None:
        """轮读（GET /api/v1/me/billing/rounds/{reply_id}）。

        - 404 → 抛 ``CloudRoundUnavailable``（不存在/跨账号/设备不符/非成员
          均不可判，区别于网络不可达的 None；不得据此推断无轮，§11.5/§11.6）；
        - 401 → 抛 ``CloudCredentialInvalid``（凭证失效，认证域，不折叠成不可达）；
        - 其他非 2xx/网络失败/未持有登录态 → 返回 None（不可达语义）。
        """
        auth = self.authorization()
        if auth is None:
            return None
        try:
            response = await self._client.get(
                _ROUND_READ_PATH.format(reply_id=reply_id),
                headers={"Authorization": auth},
            )
        except httpx.HTTPError:
            return None
        if response.status_code == 401:
            raise CloudCredentialInvalid(f"云端轮读取 HTTP 401：{reply_id}")
        if response.status_code == 404:
            raise CloudRoundUnavailable(f"云端轮读取 HTTP 404：{reply_id}")
        if response.status_code // 100 != 2:
            return None
        return _json_of(response)

    async def close(
        self, reply_id: str, finished_reason: str, stop_reason: str | None = None
    ) -> httpx.Response:
        """轮末封账报告（CloseRequest(finished_reason, stop_reason 可空)）。"""
        auth = self.authorization()
        if auth is None:
            auth = ""
        try:
            return await self._client.post(
                _CLOSE_PATH.format(reply_id=reply_id),
                json={"finished_reason": finished_reason, "stop_reason": stop_reason},
                headers={"Authorization": auth},
            )
        except httpx.HTTPError:
            raise CloudRoundUnreachable("close 上游不可达") from None


class CloudRoundUnreachable(RuntimeError):
    """云端轮端点不可达/失败（恢复与 outbox 按退避保留处理）。

    status_code：HTTP 语义失败时结构化携带，供容量判定等消费方使用，
    不耦合报文文本格式。
    """

    status_code: int | None = None


class CloudRoundUnavailable(RuntimeError):
    """轮读 HTTP 404：存在性未知，可能是无权访问；与网络不可达 None 区分。"""


class CloudCredentialInvalid(RuntimeError):
    """云端轮读 401：凭证失效，区别于网络不可达的 None（认证域，提示重新登录）。"""


@dataclass(frozen=True, slots=True)
class PrecheckVerdict:
    """预检判定（RFC 9457 ProblemDetail 语义解析结果）。

    kind：``accepted``＝开轮成功（expires_at 快照）；``rejected``＝云端明确拒绝
    （code 拒绝码，含 429 容量不足）；``unknown``＝网络/5xx，费用未知。
    """

    kind: Literal["accepted", "rejected", "unknown"]
    code: str | None = None
    expires_at: str | None = None
    state_version: int | None = None  # 429/409 携带 current_state_version


def parse_precheck(response: httpx.Response | None) -> PrecheckVerdict:
    """把云端预检响应解析为三值判定（明确拒绝/成功/未知）。"""
    if response is None:
        return PrecheckVerdict(kind="unknown")
    status = response.status_code
    body = _json_of(response)
    if status // 100 == 2:
        expires = body.get("expires_at")
        return PrecheckVerdict(
            kind="accepted",
            expires_at=str(expires) if expires is not None else None,
        )
    code = body.get("code")
    version = body.get("current_state_version")
    if status // 100 == 5:
        return PrecheckVerdict(kind="unknown")
    return PrecheckVerdict(
        kind="rejected",
        code=str(code) if code else BILLING_ROUND_INVALID,
        state_version=int(version) if isinstance(version, int) else None,
    )


def _json_of(response: httpx.Response) -> dict[str, Any]:
    try:
        parsed = response.json()
    except ValueError:
        return {}
    return parsed if isinstance(parsed, dict) else {}
