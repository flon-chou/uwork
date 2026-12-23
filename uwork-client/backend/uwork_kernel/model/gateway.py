"""网关模型与凭证（§5.5/§5.6）：逐调用注入轮/调用归属头，供应商错误透传。"""

from __future__ import annotations

import re
import secrets
from typing import Any, Literal

import httpx
from agentscope.credential import CredentialBase
from agentscope.embedding import EmbeddingResponse, OpenAIEmbeddingModel
from agentscope.formatter import OpenAIChatFormatter
from agentscope.message import Msg, TextBlock
from agentscope.model import ChatModelBase, OpenAIChatModel, StructuredResponse
from fastapi import HTTPException
from pydantic import BaseModel, SecretStr

from uwork_kernel.platform import runtime_auth as auth
from uwork_kernel.platform.assembly_timing import mark_assembly
from uwork_kernel.platform.observability import outbound_trace_headers, trace_event_hooks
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


_QUERY_RE = re.compile(r"<user-query>\s*(.*?)\s*</user-query>", re.DOTALL)
_CANDIDATE_RE = re.compile(
    r'^<candidate id="(c\d+)"[^>]*>\n(.*)\n</candidate>$', re.DOTALL
)


def _text_blocks(messages: Any) -> list[str]:
    texts: list[str] = []
    for message in messages or []:
        content = getattr(message, "content", None)
        if content is None and isinstance(message, dict):
            content = message.get("content")
        if isinstance(content, str):
            texts.append(content)
        elif isinstance(content, list):
            for block in content:
                if isinstance(block, TextBlock):
                    texts.append(block.text)
    return texts


def extract_rerank_inputs(messages: Any) -> tuple[str, list[tuple[str, str]]]:
    """解析官方 rerank 消息：``<user-query>`` 与纯文本 ``<candidate id="cN">`` 文本块。

    非文本候选（仅 header 文本块＋DataBlock）不进入 documents；query 或文本候选
    缺失抛 ValueError（由上层 RecordingRerankModel 记 rerank_failed 保向量序）。
    """
    query: str | None = None
    candidates: list[tuple[str, str]] = []
    for text in _text_blocks(messages):
        if query is None:
            match = _QUERY_RE.search(text)
            if match is not None:
                query = match.group(1)
                continue
        candidate = _CANDIDATE_RE.match(text)
        if candidate is not None:
            candidates.append((candidate.group(1), candidate.group(2)))
    if query is None:
        raise ValueError("rerank 消息缺少 user-query")
    if not candidates:
        raise ValueError("rerank 消息缺少文本候选")
    return query, candidates


class GatewayRerankModel(ChatModelBase):
    """网关重排模型：适配官方 ``RAGMiddleware.rerank_model`` 公开契约（§6.5.7）。"""

    type: Literal["uwork_gateway_rerank"] = "uwork_gateway_rerank"
    reply_hint: str = "unattributed"

    class Parameters(BaseModel):
        pass

    def __init__(
        self, *, credential: GatewayCredential, model: str, **kwargs: Any
    ) -> None:
        mark_assembly("model")
        kwargs.setdefault("max_retries", 0)
        transport = kwargs.pop("transport", None)
        if credential.api_key.get_secret_value() == GATEWAY_TOKEN_PLACEHOLDER:
            token = auth.current.snapshot().gateway_token
            if not token:
                raise HTTPException(
                    status_code=503,
                    detail={"code": KERNEL_AUTH_UNAVAILABLE,
                            "message": "内核未持有网关令牌"},
                )
            credential = credential.model_copy(update={"api_key": SecretStr(token)})
        super().__init__(
            credential=credential,
            model=model,
            parameters=self.Parameters(),
            stream=False,
            **kwargs,
        )
        self._token = credential.api_key.get_secret_value()
        self._transport: Any = transport

    def _gateway_headers(self) -> dict[str, str]:
        return {
            **gateway_headers(self.reply_hint),
            "Authorization": f"Bearer {self._token}",
        }

    async def _call_api(self, *args: Any, **kwargs: Any) -> Any:
        raise RuntimeError("GatewayRerankModel 仅支持 generate_structured_output")

    async def generate_structured_output(
        self, messages: Any, structured_model: Any, **kwargs: Any
    ) -> StructuredResponse:
        del structured_model, kwargs
        query, candidates = extract_rerank_inputs(messages)
        base_url = str(getattr(self.credential, "base_url", "") or "").rstrip("/")
        async with httpx.AsyncClient(
            trust_env=False,
            transport=self._transport,
            timeout=30,
            event_hooks=trace_event_hooks(),
        ) as client:
            response = await client.post(
                f"{base_url}/reranks",
                json={
                    "model": self.model,
                    "query": query,
                    "documents": [text for _, text in candidates],
                },
                headers=self._gateway_headers(),
            )
        if response.status_code != 200:
            raise RuntimeError(f"重排网关调用失败：HTTP {response.status_code}")
        try:
            body = response.json()
        except ValueError as exc:
            raise RuntimeError("重排网关响应非 JSON") from exc
        results = body.get("results") if isinstance(body, dict) else None
        if not isinstance(results, list):
            raise RuntimeError("重排网关响应缺少 results")
        ids: list[str] = []
        for item in results:
            if not isinstance(item, dict):
                continue
            index = item.get("index")
            if isinstance(index, bool) or not isinstance(index, int):
                continue
            if 0 <= index < len(candidates):
                candidate_id = candidates[index][0]
                if candidate_id not in ids:
                    ids.append(candidate_id)
        return StructuredResponse(content={"ids": ids})
