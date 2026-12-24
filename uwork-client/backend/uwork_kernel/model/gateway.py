"""网关模型与凭证（§5.5/§5.6）：逐调用注入轮/调用归属头，供应商错误透传。"""

from __future__ import annotations

import re
import secrets
from typing import Any, Literal

import httpx
from agentscope.credential import CredentialBase
from agentscope.embedding import EmbeddingResponse, OpenAIEmbeddingModel
from agentscope.formatter import OpenAIChatFormatter
from agentscope.message import Msg
from agentscope.model import ChatModelBase, OpenAIChatModel, StructuredResponse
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


class GatewayRerankModel(ChatModelBase):
    """重排模型网关子类：适配官方 RAGMiddleware.rerank_model 的生成契约（§6.5.7）。

    解析官方重排消息中的 <user-query> 与 <candidate id="cN"> 候选，调用统一重排出口 /reranks，
    将结果 index 映射回候选 id 返回 StructuredResponse(content={"ids": [...]})；
    非文本候选（内容为空）不发送给上游，由官方 RAG 按向量序补尾。
    """

    def __init__(
        self,
        *,
        credential: GatewayCredential,
        model: str,
        reply_hint: str = "unattributed",
        **kwargs: Any,
    ) -> None:
        mark_assembly("model")
        if (
            credential.api_key.get_secret_value() == GATEWAY_TOKEN_PLACEHOLDER
        ):
            token = auth.current.snapshot().gateway_token
            if not token:
                raise HTTPException(
                    status_code=503,
                    detail={"code": KERNEL_AUTH_UNAVAILABLE,
                            "message": "内核未持有网关令牌"},
                )
            credential = credential.model_copy(
                update={"api_key": SecretStr(token)}
            )
        super().__init__(
            credential=credential,
            model=model,
            parameters=ChatModelBase.Parameters(),
            stream=False,
            max_retries=0,
        )
        self._gateway_credential = credential
        self.reply_hint = reply_hint

    async def _call_api(
        self,
        model_name: str,
        messages: list[Msg],
        tools: list[dict[str, Any]] | None = None,
        tool_choice: Any = None,
        **kwargs: Any,
    ) -> Any:
        """重排模型不提供对话补全能力；官方 RAG 契约仅走 generate_structured_output。"""
        raise NotImplementedError(
            f"GatewayRerankModel 不支持对话补全：model={model_name}"
        )

    def _gateway_headers(self) -> dict[str, str]:
        return gateway_headers(self.reply_hint)

    @staticmethod
    def _message_texts(messages: Any) -> list[str]:
        """按块顺序展开消息文本；非文本块（DataBlock 等）无文本则跳过。"""
        texts: list[str] = []
        for message in messages or []:
            content = getattr(message, "content", None)
            if content is None and isinstance(message, dict):
                content = message.get("content")
            if isinstance(content, str):
                texts.append(content)
                continue
            if not isinstance(content, list):
                continue
            for block in content:
                if isinstance(block, str):
                    texts.append(block)
                    continue
                text = getattr(block, "text", None)
                if not isinstance(text, str) and isinstance(block, dict):
                    text = block.get("text")
                if isinstance(text, str):
                    texts.append(text)
        return texts

    @staticmethod
    def parse_rerank_messages(
        messages: Any,
    ) -> tuple[str, list[tuple[str, str]], list[str]]:
        """解析官方重排消息，返回 (query, [(candidate_id, text)], skipped_ids)。

        官方消息结构：query 在 <user-query>...</user-query>；候选为
        <candidate id="cN" source="..."> 与 </candidate> 包裹的文本块；
        仅含头部与闭合标签、无文本的候选（非文本/多模态被 formatter 丢弃）进入 skipped_ids。
        """
        joined = "\n".join(GatewayRerankModel._message_texts(messages))
        query_match = re.search(r"<user-query>\s*(.*?)\s*</user-query>", joined, re.S)
        if query_match is None:
            raise ValueError("重排消息缺少 <user-query>")
        query = query_match.group(1).strip()
        candidates: list[tuple[str, str]] = []
        skipped: list[str] = []
        for match in re.finditer(
            r'<candidate id="([^"]+)"[^>]*>(.*?)</candidate>', joined, re.S
        ):
            candidate_id = match.group(1)
            inner = match.group(2)
            if inner.startswith("\n"):
                inner = inner[1:]
            if inner.endswith("\n"):
                inner = inner[:-1]
            if inner.strip():
                candidates.append((candidate_id, inner))
            else:
                skipped.append(candidate_id)
        return query, candidates, skipped

    async def generate_structured_output(
        self, messages: Any, structured_model: Any = None, **kwargs: Any
    ) -> StructuredResponse:
        query, candidates, _skipped = self.parse_rerank_messages(messages)
        if not candidates:
            return StructuredResponse(content={"ids": []})
        joined = "\n".join(self._message_texts(messages))
        top_k_match = re.search(r"ids of the (\d+) most relevant", joined)
        valid_ids = [candidate_id for candidate_id, _ in candidates]
        documents = [text for _, text in candidates]
        limit = len(documents)
        if top_k_match is not None:
            limit = max(1, min(limit, int(top_k_match.group(1))))
        payload = {
            "model": self.model,
            "query": query,
            "documents": documents,
            "top_n": limit,
        }
        base_url = str(self._gateway_credential.base_url or "").rstrip("/")
        headers = {
            "Authorization": "Bearer "
            f"{self._gateway_credential.api_key.get_secret_value()}",
            **self._gateway_headers(),
        }
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(120.0), trust_env=False
        ) as client:
            response = await client.post(
                f"{base_url}/reranks", json=payload, headers=headers
            )
        if response.status_code != 200:
            raise RuntimeError(f"重排网关返回 HTTP {response.status_code}")
        try:
            body = response.json()
        except Exception as exc:
            raise ValueError("重排网关响应非 JSON") from exc
        results = body.get("results") if isinstance(body, dict) else None
        if not isinstance(results, list):
            raise ValueError("重排网关响应缺少 results")
        ordered_ids: list[str] = []
        for item in results:
            if not isinstance(item, dict):
                continue
            index = item.get("index")
            if isinstance(index, bool) or not isinstance(index, int):
                continue
            if index < 0 or index >= len(valid_ids):
                continue
            candidate_id = valid_ids[index]
            if candidate_id not in ordered_ids:
                ordered_ids.append(candidate_id)
        return StructuredResponse(content={"ids": ordered_ids})
