"""网关模型与凭证（§5.5/§5.6）：逐调用注入轮/调用归属头，供应商错误透传。"""

from __future__ import annotations

import secrets
from typing import Any, Literal

from agentscope.credential import CredentialBase
from agentscope.embedding import EmbeddingResponse, OpenAIEmbeddingModel
from agentscope.formatter import OpenAIChatFormatter
from agentscope.message import Msg
from agentscope.model import OpenAIChatModel
from fastapi import HTTPException
from pydantic import SecretStr

from uwork_kernel.platform import runtime_auth as auth
from uwork_kernel.platform.assembly_timing import mark_assembly
from uwork_kernel.platform.observability import outbound_trace_headers
from uwork_kernel.platform.runtime_auth import (
    GATEWAY_TOKEN_PLACEHOLDER,
    KERNEL_AUTH_UNAVAILABLE,
)
from uwork_kernel.turn.provider_error import ProviderErrorCapture

GATEWAY_CREDENTIAL_TYPE = "uwork_gateway_credential"


def gateway_headers(reply_hint: str) -> dict[str, str]:
    """网关逐调用归属头（§5.6 协议头）＋ trace 关联头（§12.3.2）。"""
    return {
        "X-UWork-Request-Id": f"krq{secrets.token_hex(6)}",
        "X-UWork-Reply-Id": reply_hint,
        **outbound_trace_headers(),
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

    @classmethod
    def get_embedding_model_class(cls) -> Any:
        return GatewayEmbeddingModel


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
        mark_assembly("model")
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
            token = auth.current.snapshot().gateway_token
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


class GatewayEmbeddingModel(OpenAIEmbeddingModel):
    """网关嵌入模型子类：逐调用注入轮归属与调用标识头（§6.5.6 统一嵌入出口）。"""

    reply_hint: str = "unattributed"

    def __init__(self, **kwargs: Any) -> None:
        mark_assembly("model")
        # 重放契约（§6.3.3）：关闭 SDK 自动重试，重试只留内核自身一层
        kwargs.setdefault("max_retries", 0)
        credential = kwargs.get("credential")
        if (
            isinstance(credential, GatewayCredential)
            and credential.api_key.get_secret_value() == GATEWAY_TOKEN_PLACEHOLDER
        ):
            token = auth.current.snapshot().gateway_token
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

    async def _call_api(self, inputs: Any, **kwargs: Any) -> EmbeddingResponse:
        extra_headers = {**self._gateway_headers(), **kwargs.pop("extra_headers", {})}
        return await super()._call_api(
            inputs, extra_headers=extra_headers, **kwargs
        )
