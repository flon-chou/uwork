"""知识检索命中结构化观测（US-CLI-76；§8.19.2 保留件 9，2026-12-25）。

代理对象包装官方 ``KnowledgeBase`` 句柄（转发全部属性；不改官方 RAGMiddleware 与
``search_knowledge`` 工具、不导入私有模块、无额外检索与费用），在 ``search`` 返回时
记录结构化候选到本轮缓冲；观测中间件把候选与最终工具结果文本（按 ``source`` 文件名
＋片段）取交集，仅把真正进入最终结果的命中经 ``retrieval_hits`` 产品事件入流
（命中来源登记见 ``hit_sources``）。
字段白名单：kb_id、kb_name、document_id、filename、chunk_index、total_chunks、
score、snippet（可选 page/slide）；事件另带 reply_id 供消息归属。不落运行日志与审计。
"""

from __future__ import annotations

import logging
from collections.abc import AsyncGenerator, Awaitable, Callable
from dataclasses import dataclass
from typing import Any

from agentscope.event import CustomEvent, ToolResultEndEvent, ToolResultTextDeltaEvent
from agentscope.middleware import MiddlewareBase

from uwork_kernel.platform.runtime_auth import KERNEL_AUTH_UNAVAILABLE
from uwork_kernel.turn.provider_error import extract_provider_error

logger = logging.getLogger("uwork_kernel.knowledge.retrieval_hits")

RETRIEVAL_HITS_EVENT = "retrieval_hits"
SNIPPET_MAX_CHARS = 300
_MATCH_TEXT_CHARS = 60
_SOURCE_PREFIX = "(source: "

# 检索失败分型（US-CLI-46 停链 vs 普通故障）
RETRIEVAL_RETRYABLE = "retryable"
RETRIEVAL_FATAL_QUOTA = "quota_exhausted"
RETRIEVAL_FATAL_AUTH = "auth_rejected"

FATAL_MARKERS = {
    "[FATAL:QUOTA]": RETRIEVAL_FATAL_QUOTA,
    "[FATAL:AUTH]": RETRIEVAL_FATAL_AUTH,
}
_QUOTA_CODES = frozenset({"BILLING_QUOTA_EXCEEDED", "BILLING_INSUFFICIENT_CREDIT"})
_AUTH_CODES = frozenset(
    {"GATEWAY_TOKEN_INVALID", "BILLING_SUBJECT_SUSPENDED", KERNEL_AUTH_UNAVAILABLE}
)


class RetrievalFailure(Exception):
    """检索失败（分类供显式化；官方工具会转为 ERROR 工具结果文本）。"""

    def __init__(self, code: str, detail: str) -> None:
        marker = (
            "[FATAL:QUOTA]"
            if code == RETRIEVAL_FATAL_QUOTA
            else "[FATAL:AUTH]"
            if code == RETRIEVAL_FATAL_AUTH
            else ""
        )
        super().__init__(f"{marker}{detail}" if marker else detail)
        self.code = code
        self.detail = detail


def _exception_chain(exc: BaseException) -> list[BaseException]:
    chain: list[BaseException] = []
    seen: set[int] = set()
    stack: list[BaseException | None] = [exc]
    while stack:
        current = stack.pop()
        while current is not None and id(current) not in seen:
            seen.add(id(current))
            chain.append(current)
            nested = getattr(current, "exceptions", None)
            if isinstance(nested, (list, tuple)):
                stack.extend(item for item in nested if isinstance(item, BaseException))
            current = current.__cause__ or current.__context__
    return chain


def classify_retrieval_fatal(exc: BaseException) -> str | None:
    """网关配额耗尽/鉴权拒绝 → fatal 分类；普通检索故障返回 None（G1）。"""
    statuses: set[int] = set()
    codes: set[str] = set()
    for item in _exception_chain(exc):
        for attr in ("status_code", "status"):
            value = getattr(item, attr, None)
            if isinstance(value, int) and not isinstance(value, bool):
                statuses.add(value)
        response = getattr(item, "response", None)
        status = getattr(response, "status_code", None)
        if isinstance(status, int) and not isinstance(status, bool):
            statuses.add(status)
        for attr in ("body", "detail"):
            raw = getattr(item, attr, None)
            if isinstance(raw, dict):
                code = raw.get("code") or raw.get("type")
                if isinstance(code, str) and code:
                    codes.add(code)
    payload = extract_provider_error(exc)
    if payload is not None:
        provider_code = str(payload.get("provider_code") or "")
        if provider_code:
            codes.add(provider_code)
        if str(payload.get("error_type") or "") in ("authentication", "permission"):
            return RETRIEVAL_FATAL_AUTH
    if codes & _QUOTA_CODES or 402 in statuses:
        return RETRIEVAL_FATAL_QUOTA
    if codes & _AUTH_CODES or statuses & {401, 403}:
        return RETRIEVAL_FATAL_AUTH
    return None


def _chunk_text(content: Any) -> str:
    if isinstance(content, str):
        return content
    text = getattr(content, "text", None)
    if isinstance(text, str):
        return text
    blocks = getattr(content, "content", None)
    if isinstance(blocks, list):
        parts: list[str] = []
        for block in blocks:
            value = (
                block.get("text")
                if isinstance(block, dict)
                else getattr(block, "text", None)
            )
            if isinstance(value, str):
                parts.append(value)
        return "\n".join(parts)
    return ""


def _int_metadata(raw: Any, *keys: str) -> dict[str, int]:
    extras: dict[str, int] = {}
    if not isinstance(raw, dict):
        return extras
    for key in keys:
        value = raw.get(key)
        if isinstance(value, int) and not isinstance(value, bool):
            extras[key] = value
    return extras


@dataclass(frozen=True)
class _Candidate:
    kb_id: str
    kb_name: str
    document_id: str
    filename: str
    chunk_index: int
    total_chunks: int
    score: float
    snippet: str
    match_text: str
    extras: dict[str, int]

    def in_result_text(self, text: str) -> bool:
        if f"(source: {self.filename})" not in text:
            return False
        if not self.match_text:
            return True
        return self.match_text in text

    def payload(self) -> dict[str, Any]:
        hit: dict[str, Any] = {
            "kb_id": self.kb_id,
            "kb_name": self.kb_name,
            "document_id": self.document_id,
            "filename": self.filename,
            "chunk_index": self.chunk_index,
            "total_chunks": self.total_chunks,
            "score": float(self.score),
            "snippet": self.snippet,
        }
        hit.update(self.extras)
        return hit


class HitsCollector:
    """本轮检索候选缓冲（候选→最终结果对账，仅入流真正进入结果的命中）。"""

    def __init__(self) -> None:
        self._pending: list[_Candidate] = []
        self._hits: list[dict[str, Any]] = []
        self._seen: set[tuple[str, str, int]] = set()

    def record_candidates(
        self, kb_id: str, kb_name: str, results: list[Any]
    ) -> None:
        for result in results:
            chunk = getattr(result, "chunk", None)
            if chunk is None:
                continue
            text = _chunk_text(getattr(chunk, "content", None))
            snippet = text.strip()[:SNIPPET_MAX_CHARS]
            match_text = snippet[:_MATCH_TEXT_CHARS].strip()
            self._pending.append(
                _Candidate(
                    kb_id=kb_id,
                    kb_name=kb_name,
                    document_id=str(getattr(result, "document_id", "")),
                    filename=str(getattr(chunk, "source", "")),
                    chunk_index=int(getattr(chunk, "chunk_index", 0) or 0),
                    total_chunks=int(getattr(chunk, "total_chunks", 0) or 0),
                    score=float(getattr(result, "score", 0.0) or 0.0),
                    snippet=snippet,
                    match_text=match_text,
                    extras=_int_metadata(
                        getattr(chunk, "metadata", None), "page", "slide"
                    ),
                )
            )

    def consume(self, result_text: str) -> None:
        """把与最终工具结果文本匹配的候选归并入流清单（未命中的丢弃）。"""
        remaining: list[_Candidate] = []
        for candidate in self._pending:
            if not candidate.in_result_text(result_text):
                remaining.append(candidate)
                continue
            key = (
                candidate.kb_id,
                candidate.document_id,
                candidate.chunk_index,
            )
            if key in self._seen:
                continue
            self._seen.add(key)
            self._hits.append(candidate.payload())
        self._pending = remaining

    def take_events(self, reply_id: str = "") -> list[CustomEvent]:
        self._pending.clear()
        if not self._hits:
            return []
        hits = list(self._hits)
        self._hits.clear()
        self._seen.clear()
        return [
            CustomEvent(
                name=RETRIEVAL_HITS_EVENT,
                value={"reply_id": reply_id, "hits": hits},
            )
        ]


class RetrievalHitsMiddleware(MiddlewareBase):
    """观测检索工具结果文本并与候选对账，回复末尾入流 ``retrieval_hits``。"""

    def __init__(
        self,
        collector: HitsCollector,
        *,
        on_hits: Callable[[str, list[dict[str, Any]]], Awaitable[None]] | None = None,
    ) -> None:
        self._collector = collector
        self._on_hits = on_hits
        self._deltas: dict[str, list[str]] = {}

    async def on_reply(
        self,
        agent: Any,
        input_kwargs: dict[str, Any],
        next_handler: Callable[[], Any],
    ) -> AsyncGenerator[Any, None]:
        reply_id = ""
        async for event in next_handler(**input_kwargs):
            event_reply_id = str(getattr(event, "reply_id", "") or "")
            if event_reply_id:
                reply_id = event_reply_id
            if isinstance(event, ToolResultTextDeltaEvent):
                self._deltas.setdefault(event.tool_call_id, []).append(event.delta)
            yield event
            if isinstance(event, ToolResultEndEvent):
                text = "".join(self._deltas.pop(event.tool_call_id, []))
                if _SOURCE_PREFIX in text:
                    self._collector.consume(text)
        for product_event in self._collector.take_events(reply_id):
            if self._on_hits is not None:
                try:
                    await self._on_hits(reply_id, list(product_event.value["hits"]))
                except Exception as exc:  # noqa: BLE001 - 观测失败不影响检索结果
                    logger.debug(
                        "kb.retrieval_monitor_record_failed error_class=%s",
                        type(exc).__name__,
                    )
            yield product_event


class ObservingKnowledgeBase:
    """官方 KnowledgeBase 句柄转发代理：记录 search 返回的候选结构（不改官方工具）。"""

    def __init__(
        self,
        inner: Any,
        *,
        kb_id: str,
        kb_name: str,
        collector: HitsCollector,
    ) -> None:
        object.__setattr__(self, "_inner", inner)
        object.__setattr__(self, "_kb_id", kb_id)
        object.__setattr__(self, "_kb_name", kb_name)
        object.__setattr__(self, "_collector", collector)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._inner, name)

    async def search(
        self,
        queries: Any,
        top_k: int = 5,
        score_threshold: Any = None,
        **kwargs: Any,
    ) -> list[Any]:
        try:
            results = await self._inner.search(
                queries,
                top_k=top_k,
                score_threshold=score_threshold,
                **kwargs,
            )
        except Exception as exc:
            fatal = classify_retrieval_fatal(exc)
            if fatal is not None:
                raise RetrievalFailure(
                    fatal, "检索依赖的模型调用配额耗尽或鉴权被拒"
                ) from exc
            raise
        try:
            self._collector.record_candidates(
                str(self._kb_id), str(self._kb_name), list(results)
            )
        except Exception as exc:  # noqa: BLE001 - 观测失败不影响检索结果
            logger.debug(
                "kb.retrieval_hits_record_failed error_class=%s", type(exc).__name__
            )
        return list(results)


__all__ = [
    "FATAL_MARKERS",
    "HitsCollector",
    "ObservingKnowledgeBase",
    "RETRIEVAL_FATAL_AUTH",
    "RETRIEVAL_FATAL_QUOTA",
    "RETRIEVAL_HITS_EVENT",
    "RETRIEVAL_RETRYABLE",
    "RetrievalFailure",
    "RetrievalHitsMiddleware",
    "SNIPPET_MAX_CHARS",
    "classify_retrieval_fatal",
]
