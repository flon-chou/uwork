"""网关嵌入模型子类（§6.5.6 统一嵌入出口；§8.19.2 保留件 4）。

逐调用注入轮归属与调用标识头；按平台上游条数上限分批并限制并发批数；
对非文本输入显式快速失败；网关 400 拒绝转成可读原因供失败文档展示。
"""

from __future__ import annotations

import asyncio
from typing import Any

from agentscope.embedding import EmbeddingResponse, OpenAIEmbeddingModel
from fastapi import HTTPException
from pydantic import SecretStr

from uwork_kernel.model.gateway import GatewayCredential, gateway_headers
from uwork_kernel.platform import runtime_auth as auth
from uwork_kernel.platform.assembly_timing import mark_assembly
from uwork_kernel.platform.runtime_auth import (
    GATEWAY_TOKEN_PLACEHOLDER,
    KERNEL_AUTH_UNAVAILABLE,
)


class GatewayRequestRejected(RuntimeError):
    """网关以 400 显式拒绝向量请求（参数非法或上游拒收）；保留可读原因供失败文档展示。"""


class UnsupportedEmbeddingInput(RuntimeError):
    """输入含非文本块（图片等）：统一嵌入出口只收文本，显式快速失败、不静默跳过。"""


def _gateway_rejection_detail(exc: Exception) -> str | None:
    """从网关 RFC 9457 错误体取可读原因（code/detail）；取不到返回 None。"""
    body = getattr(exc, "body", None)
    if not isinstance(body, dict):
        return None
    detail = body.get("detail")
    if isinstance(detail, dict):
        detail = detail.get("message")
    parts = [
        part
        for part in (body.get("code"), detail)
        if isinstance(part, str) and part
    ]
    return "：".join(parts) or None


def _require_text_inputs(inputs: Any) -> None:
    """非文本块（图片解析产物）显式拒绝；原因措辞按 §8.12 归入扫描件类。"""
    items = inputs if isinstance(inputs, list) else [inputs]
    if not all(isinstance(item, str) for item in items):
        raise UnsupportedEmbeddingInput(
            "这份文件是图片或扫描件，没有可读取的文字，无法用于检索"
        )


class GatewayEmbeddingModel(OpenAIEmbeddingModel):
    """网关嵌入模型子类：逐调用注入轮归属与调用标识头（§6.5.6 统一嵌入出口）。"""

    reply_hint: str = "unattributed"

    # 官方默认批大小 2048 会把整篇文档的分块塞进一次请求；平台上游按条数限流
    # （百炼单次最多 20 条、text-embedding-v4 为 10 条），超限直接 400 且重试必然同样失败。
    _TEXT_BATCH_SIZE: int = 10
    # 分批后官方基类全量并发，并发数随块数线性上涨会触发上游限流；这里限制并发批数。
    _MAX_CONCURRENT_BATCHES: int = 4

    def __init__(self, **kwargs: Any) -> None:
        mark_assembly("model")
        # 重放契约（§6.3.3）：关闭模型层与 SDK 内置重试，重试只由网关渠道层承担
        kwargs.setdefault("max_retries", 0)
        raw_credential = kwargs.get("credential")
        if (
            isinstance(raw_credential, GatewayCredential)
            and raw_credential.api_key.get_secret_value() == GATEWAY_TOKEN_PLACEHOLDER
        ):
            token = auth.current.snapshot().gateway_token
            if not token:
                raise HTTPException(
                    status_code=503,
                    detail={"code": KERNEL_AUTH_UNAVAILABLE,
                            "message": "内核未持有网关令牌"},
                )
            kwargs["credential"] = raw_credential.model_copy(
                update={"api_key": SecretStr(token)}
            )
        super().__init__(**kwargs)
        # 官方 OpenAIEmbeddingModel 不透传 client_kwargs；显式重建关闭 SDK 重试的共享 client
        import openai

        credential = kwargs["credential"]
        client_kwargs: dict[str, Any] = {"max_retries": 0}
        if getattr(credential, "base_url", None) is not None:
            client_kwargs["base_url"] = credential.base_url
        if getattr(credential, "organization", None) is not None:
            client_kwargs["organization"] = credential.organization
        self.client = openai.AsyncClient(
            api_key=credential.api_key.get_secret_value(),
            **client_kwargs,
        )

    def _gateway_headers(self) -> dict[str, str]:
        return gateway_headers(self.reply_hint)

    async def _call_batches(
        self, batches: list[list[Any]], /, **kwargs: Any
    ) -> EmbeddingResponse:
        semaphore = asyncio.Semaphore(self._MAX_CONCURRENT_BATCHES)

        async def run(batch: list[Any]) -> EmbeddingResponse:
            async with semaphore:
                return await self._call_with_retry(batch, **kwargs)

        tasks = [asyncio.create_task(run(batch)) for batch in batches]
        try:
            results = await asyncio.gather(*tasks)
        except BaseException:
            # 与官方基类同口径：先收拢兄弟批次的清理，再把首个失败抛给调用方。
            for task in tasks:
                if not task.done() and not task.cancelling():
                    task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            raise
        return self._merge_responses(results)

    async def _call_api(self, inputs: Any, **kwargs: Any) -> EmbeddingResponse:
        _require_text_inputs(inputs)
        extra_headers = {**self._gateway_headers(), **kwargs.pop("extra_headers", {})}
        try:
            return await super()._call_api(
                inputs, extra_headers=extra_headers, **kwargs
            )
        except Exception as exc:
            # 官方只保留「异常类名: 首行」，而 SDK 只拼 error.message；网关 400 走 RFC 9457
            # 没有该字段，文档失败原因会退化成 "BadRequestError: Error code: 400"。
            if getattr(exc, "status_code", None) == 400:
                detail = _gateway_rejection_detail(exc)
                if detail is not None:
                    raise GatewayRequestRejected(
                        f"平台拒绝了向量请求（HTTP 400）：{detail}"
                    ) from exc
            raise


__all__ = [
    "GatewayEmbeddingModel",
    "GatewayRequestRejected",
    "UnsupportedEmbeddingInput",
]
