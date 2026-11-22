"""轮次计费内核半边（阶段 5 T-a08/T-d06；US-CLI-43/46；§5.5/§5.6 消费链）。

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
- 轮登记与云端端点客户端（预检/checkpoint/封账）在本模块；会话入口门与
  逐调用守卫中间件拆至 ``billing_gate.py``（单文件 ≤400 行，P-1 拆分）。

未持登录态（未 armed）＝开发/离线形态：计费门不武装、云端网关仍是唯一
计费真源（漏报端侧结束不影响网关收费，§5.5.2-7）。
"""

from __future__ import annotations

import os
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

# 错误码（§5.6 登记；内核层拒绝沿用云端同一码面）
BILLING_PRECHECK_REQUIRED = "BILLING_PRECHECK_REQUIRED"
BILLING_INSUFFICIENT_CREDIT = "BILLING_INSUFFICIENT_CREDIT"
BILLING_QUOTA_EXCEEDED = "BILLING_QUOTA_EXCEEDED"
BILLING_SUBJECT_SUSPENDED = "BILLING_SUBJECT_SUSPENDED"
BILLING_ROUND_INVALID = "BILLING_ROUND_INVALID"
SPACE_SESSION_UNBOUND = "SPACE_SESSION_UNBOUND"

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

    async def checkpoint(self, reply_id: str) -> tuple[bool, str, str | None]:
        """工具前守卫查询（§5.6 checkpoint 协议）：返回 (should_stop, code, stop_reason)。

        拿不到守卫结果按拒绝新执行处理（§5.5.2-5）；非 200 映射云端 problem
        码（409 BILLING_PRECHECK_REQUIRED=轮不存在等）。
        """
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
        if response.status_code != 200:
            print(f"DIAG checkpoint {reply_id} -> {response.status_code} {response.text[:300]}")
        if response.status_code == 200:
            body = _json_of(response)
            if body.get("should_stop"):
                reason = str(body.get("stop_reason") or "error")
                return True, _STOP_CODE_BY_REASON.get(reason, BILLING_ROUND_INVALID), reason
            return False, "", None
        return True, str(_json_of(response).get("code") or BILLING_ROUND_INVALID), None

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
