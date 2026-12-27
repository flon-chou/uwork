"""检索命中结构化观测判据（US-CLI-76；§8.19.2 保留件 9）。

- 代理句柄转发全部属性并记录 search 候选，不改官方工具、无额外调用；
- 候选与最终工具结果文本按 source 文件名＋片段对账，仅入流最终命中；
- 多处命中按轮归并去重；未命中/失败不产生事件；字段白名单零凭据。
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from types import SimpleNamespace
from typing import Any

from agentscope.event import (
    CustomEvent,
    ToolResultEndEvent,
    ToolResultTextDeltaEvent,
)
from agentscope.message import TextBlock, ToolResultState
from agentscope.rag import Chunk, VectorSearchResult

from uwork_kernel.knowledge.retrieval_hits import (
    RETRIEVAL_HITS_EVENT,
    SNIPPET_MAX_CHARS,
    HitsCollector,
    ObservingKnowledgeBase,
    RetrievalHitsMiddleware,
)


def _result(
    document_id: str,
    filename: str,
    text: str,
    *,
    chunk_index: int = 0,
    total_chunks: int = 2,
    score: float = 0.9,
    metadata: dict[str, Any] | None = None,
) -> VectorSearchResult:
    return VectorSearchResult(
        score=score,
        document_id=document_id,
        chunk=Chunk(
            content=TextBlock(text=text),
            source=filename,
            chunk_index=chunk_index,
            total_chunks=total_chunks,
            metadata=metadata or {},
        ),
    )


def _formatted(results: list[VectorSearchResult]) -> str:
    entries: list[str] = []
    for index, result in enumerate(results, start=1):
        prefix = f"[{index}] (source: {result.chunk.source})\n"
        content = result.chunk.content
        entries.append(prefix + (content.text if isinstance(content, TextBlock) else ""))
        if index != len(results):
            entries.append("\n\n")
    return "".join(entries)


class _InnerKb:
    name = "库名"
    description = "库简介"
    embedding_model = SimpleNamespace(reply_hint="unattributed")
    vector_store = object()

    def __init__(self, results: list[VectorSearchResult]) -> None:
        self._results = results
        self.calls: list[dict[str, Any]] = []

    async def search(
        self, queries: Any, top_k: int = 5, score_threshold: Any = None
    ) -> list[VectorSearchResult]:
        self.calls.append(
            {"queries": queries, "top_k": top_k, "score_threshold": score_threshold}
        )
        return list(self._results)


async def test_proxy_forwards_attributes_and_records_candidates() -> None:
    results = [
        _result("doc-1", "通知.pdf", "这是片段正文 " * 80, metadata={"page": 3}),
        _result("doc-2", "批复.docx", "另一片段", chunk_index=1, score=0.7),
    ]
    inner = _InnerKb(results)
    collector = HitsCollector()
    proxy = ObservingKnowledgeBase(
        inner, kb_id="kb-1", kb_name="甲库", collector=collector
    )

    assert proxy.name == "库名"
    assert proxy.description == "库简介"
    assert proxy.embedding_model is inner.embedding_model
    assert proxy.vector_store is inner.vector_store
    returned = await proxy.search(["查询"], top_k=5, score_threshold=0.1)
    assert returned == results
    assert inner.calls == [
        {"queries": ["查询"], "top_k": 5, "score_threshold": 0.1}
    ]

    # 与最终结果文本（按 source 文件名＋片段）取交集：仅最终出现的命中入流
    collector.consume(_formatted([results[0]]))
    events = collector.take_events()
    assert len(events) == 1
    assert events[0].name == RETRIEVAL_HITS_EVENT
    hits = events[0].value["hits"]
    assert hits == [
        {
            "kb_id": "kb-1",
            "kb_name": "甲库",
            "document_id": "doc-1",
            "filename": "通知.pdf",
            "chunk_index": 0,
            "total_chunks": 2,
            "score": 0.9,
            "snippet": ("这是片段正文 " * 80).strip()[:SNIPPET_MAX_CHARS],
            "page": 3,
        }
    ]
    assert set(hits[0]) <= {
        "kb_id",
        "kb_name",
        "document_id",
        "filename",
        "chunk_index",
        "total_chunks",
        "score",
        "snippet",
        "page",
        "slide",
    }
    assert collector.take_events() == [], "事件取走后清空且不重复"


async def test_middleware_merges_multiple_searches_and_emits_once() -> None:
    results = [_result("doc-1", "a.md", "第一段内容"), _result("doc-2", "b.md", "第二段内容")]
    collector = HitsCollector()
    inner = _InnerKb(results)
    proxy = ObservingKnowledgeBase(inner, kb_id="kb-1", kb_name="库", collector=collector)
    mw = RetrievalHitsMiddleware(collector)
    await proxy.search(["q1"])
    text_one = _formatted([results[0]])
    await proxy.search(["q2"])
    text_two = _formatted([results[1]])

    async def handler(**_kwargs: Any) -> AsyncIterator[Any]:
        yield ToolResultTextDeltaEvent(reply_id="r1", tool_call_id="t1", delta=text_one)
        yield ToolResultEndEvent(
            reply_id="r1", tool_call_id="t1", state=ToolResultState.SUCCESS
        )
        yield ToolResultTextDeltaEvent(reply_id="r1", tool_call_id="t2", delta=text_two)
        yield ToolResultEndEvent(
            reply_id="r1", tool_call_id="t2", state=ToolResultState.SUCCESS
        )

    events = [event async for event in mw.on_reply(object(), {}, handler)]
    custom = [event for event in events if isinstance(event, CustomEvent)]
    assert len(custom) == 1, "一轮多次检索按 reply_id 归并为单一事件"
    hits = custom[0].value["hits"]
    assert [hit["document_id"] for hit in hits] == ["doc-1", "doc-2"]


async def test_no_hits_or_failure_emits_no_event() -> None:
    collector = HitsCollector()
    inner = _InnerKb([_result("doc-1", "a.md", "内容")])
    proxy = ObservingKnowledgeBase(inner, kb_id="kb-1", kb_name="库", collector=collector)
    mw = RetrievalHitsMiddleware(collector)
    await proxy.search(["q"])

    async def handler(**_kwargs: Any) -> AsyncIterator[Any]:
        yield ToolResultTextDeltaEvent(
            reply_id="r1",
            tool_call_id="t1",
            delta="Search failed: 连接超时",
        )
        yield ToolResultEndEvent(
            reply_id="r1", tool_call_id="t1", state=ToolResultState.ERROR
        )
        yield ToolResultTextDeltaEvent(
            reply_id="r1",
            tool_call_id="t2",
            delta="No relevant content found.",
        )
        yield ToolResultEndEvent(
            reply_id="r1", tool_call_id="t2", state=ToolResultState.SUCCESS
        )

    events = [event async for event in mw.on_reply(object(), {}, handler)]
    assert not any(isinstance(event, CustomEvent) for event in events)


async def test_final_text_without_matching_source_emits_no_hit() -> None:
    collector = HitsCollector()
    inner = _InnerKb([_result("doc-1", "a.md", "甲片段")])
    proxy = ObservingKnowledgeBase(inner, kb_id="kb-1", kb_name="库", collector=collector)
    mw = RetrievalHitsMiddleware(collector)
    await proxy.search(["q"])

    async def handler(**_kwargs: Any) -> AsyncIterator[Any]:
        yield ToolResultTextDeltaEvent(
            reply_id="r1",
            tool_call_id="t1",
            delta="[1] (source: other.md)\n乙片段",
        )
        yield ToolResultEndEvent(
            reply_id="r1", tool_call_id="t1", state=ToolResultState.SUCCESS
        )

    events = [event async for event in mw.on_reply(object(), {}, handler)]
    assert not any(isinstance(event, CustomEvent) for event in events)
