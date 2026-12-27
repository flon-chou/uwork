"""检索命中监控来源登记判据（US-CLI-76；§8.16.3/§8.19.2 保留件 9）。

- 代理句柄转发全部属性并记录 search 候选，不改官方工具、无额外调用；
- 候选与最终工具结果文本按 source 文件名＋片段对账，仅登记最终命中的文档标识；
- 多处命中按轮归并去重；未命中/失败不产生回调；不携片段正文、不落日志与审计。
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from agentscope.event import CustomEvent, ToolResultEndEvent, ToolResultTextDeltaEvent
from agentscope.message import TextBlock, ToolResultState
from agentscope.rag import Chunk, VectorSearchResult

from uwork_kernel.knowledge.hit_sources import hit_resources, record_hits_monitor
from uwork_kernel.knowledge.retrieval_hits import (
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
    proxy = ObservingKnowledgeBase(inner, kb_id="kb-1", collector=collector)

    assert proxy.name == "库名"
    assert proxy.description == "库简介"
    assert proxy.embedding_model is inner.embedding_model
    assert proxy.vector_store is inner.vector_store
    returned = await proxy.search(["查询"], top_k=5, score_threshold=0.1)
    assert returned == results
    assert inner.calls == [
        {"queries": ["查询"], "top_k": 5, "score_threshold": 0.1}
    ]

    # 与最终结果文本（按 source 文件名＋片段）取交集：仅最终出现的命中登记
    collector.consume(_formatted([results[0]]))
    hits = collector.take_hits()
    assert hits == [
        {
            "kb_id": "kb-1",
            "document_id": "doc-1",
            "filename": "通知.pdf",
        }
    ]
    assert collector.take_hits() == [], "命中取走后清空且不重复"


async def test_middleware_merges_multiple_searches_and_reports_once() -> None:
    results = [_result("doc-1", "a.md", "第一段内容"), _result("doc-2", "b.md", "第二段内容")]
    collector = HitsCollector()
    inner = _InnerKb(results)
    proxy = ObservingKnowledgeBase(inner, kb_id="kb-1", collector=collector)
    reported: list[tuple[str, list[dict[str, Any]]]] = []

    async def on_hits(reply_id: str, hits: list[dict[str, Any]]) -> None:
        reported.append((reply_id, hits))

    mw = RetrievalHitsMiddleware(collector, on_hits=on_hits)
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
    assert not any(isinstance(event, CustomEvent) for event in events), "不再入流产品事件"
    assert len(reported) == 1, "一轮多次检索按 reply_id 归并为一次登记"
    assert reported[0][0] == "r1"
    assert [hit["document_id"] for hit in reported[0][1]] == ["doc-1", "doc-2"]


async def test_no_hits_or_failure_emits_no_event() -> None:
    collector = HitsCollector()
    inner = _InnerKb([_result("doc-1", "a.md", "内容")])
    proxy = ObservingKnowledgeBase(inner, kb_id="kb-1", collector=collector)
    reported: list[tuple[str, list[dict[str, Any]]]] = []

    async def on_hits(reply_id: str, hits: list[dict[str, Any]]) -> None:
        reported.append((reply_id, hits))

    mw = RetrievalHitsMiddleware(collector, on_hits=on_hits)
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
    assert reported == []


async def test_final_text_without_matching_source_emits_no_hit() -> None:
    collector = HitsCollector()
    inner = _InnerKb([_result("doc-1", "a.md", "甲片段")])
    proxy = ObservingKnowledgeBase(inner, kb_id="kb-1", collector=collector)
    reported: list[tuple[str, list[dict[str, Any]]]] = []

    async def on_hits(reply_id: str, hits: list[dict[str, Any]]) -> None:
        reported.append((reply_id, hits))

    mw = RetrievalHitsMiddleware(collector, on_hits=on_hits)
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
    assert reported == []


async def test_middleware_reports_hits_to_monitor_sink_and_resources_dedupe_documents() -> None:
    results = [
        _result("doc-1", "通知.pdf", "第一段内容", chunk_index=0),
        _result("doc-1", "通知.pdf", "第二段内容", chunk_index=1),
        _result("doc-2", "批复.docx", "另一文档"),
    ]
    collector = HitsCollector()
    inner = _InnerKb(results)
    proxy = ObservingKnowledgeBase(inner, kb_id="kb-1", collector=collector)
    reported: list[tuple[str, list[dict[str, Any]]]] = []

    async def on_hits(reply_id: str, hits: list[dict[str, Any]]) -> None:
        reported.append((reply_id, hits))

    mw = RetrievalHitsMiddleware(collector, on_hits=on_hits)
    await proxy.search(["q"])

    async def handler(**_kwargs: Any) -> AsyncIterator[Any]:
        yield ToolResultTextDeltaEvent(
            reply_id="r1", tool_call_id="t1", delta=_formatted(results)
        )
        yield ToolResultEndEvent(
            reply_id="r1", tool_call_id="t1", state=ToolResultState.SUCCESS
        )

    events = [event async for event in mw.on_reply(object(), {}, handler)]
    assert not any(isinstance(event, CustomEvent) for event in events)
    assert len(reported) == 1 and reported[0][0] == "r1"
    hits = reported[0][1]
    assert hits == [
        {"kb_id": "kb-1", "document_id": "doc-1", "filename": "通知.pdf"},
        {"kb_id": "kb-1", "document_id": "doc-2", "filename": "批复.docx"},
    ], "同一文档多分块只登记一条命中"
    resources = hit_resources("r1", hits)
    assert len(resources) == 2
    assert {item["title"] for item in resources} == {"通知.pdf", "批复.docx"}
    for item in resources:
        assert item["role"] == "source"
        assert item["origin"] == "knowledge_base"
        assert item["entry_kind"] == "file"
        assert item["kb_id"] == "kb-1"
        assert item["evidence"] == [
            {"reply_id": "r1", "fact": "retrieved", "state": "succeeded"}
        ]
        assert "snippet" not in item, "监控来源不落片段正文"
        assert str(item["resource_id"]).startswith("source_kb_")


async def test_record_hits_monitor_merges_document_resources_without_snippet(
    tmp_path: Path,
) -> None:
    from tests.support.schema import create_platform_schema
    from uwork_kernel.turn.store import PendingReplyStore

    class _Bus:
        def __init__(self) -> None:
            self.logged: list[dict[str, Any]] = []
            self.published: list[dict[str, Any]] = []

        async def log_append(
            self, _key: str, payload: dict[str, Any], max_len: int = 0
        ) -> str:
            self.logged.append(payload)
            return "e1"

        async def publish(self, _key: str, payload: dict[str, Any]) -> None:
            self.published.append(payload)

    db = tmp_path / "platform.db"
    create_platform_schema(db)
    pending = PendingReplyStore(db)
    pending.upsert_started(
        "r1", "s1", billable=False, batch_state="no", admission_status="accepted"
    )
    bus = _Bus()
    hits = [
        {
            "kb_id": "kb-1", "document_id": "doc-1", "filename": "通知.pdf",
        },
        {
            "kb_id": "kb-1", "document_id": "doc-1", "filename": "通知.pdf",
        },
        {
            "kb_id": "kb-1", "document_id": "doc-2", "filename": "批复.docx",
        },
    ]
    await record_hits_monitor(pending, bus, "r1", hits)
    record = pending.get("r1")
    assert record is not None and record.monitor_json is not None
    monitor = json.loads(record.monitor_json)
    assert len(monitor["resources"]) == 2
    first = monitor["resources"][0]
    assert first["role"] == "source"
    assert first["origin"] == "knowledge_base"
    assert first["title"] == "通知.pdf"
    assert first["kb_id"] == "kb-1"
    assert first["document_id"] == "doc-1"
    assert first["evidence"] == [
        {"reply_id": "r1", "fact": "retrieved", "state": "succeeded"}
    ]
    assert "snippet" not in json.dumps(monitor, ensure_ascii=False)
    assert any(
        item.get("name") == "chat_monitor_updated" for item in bus.published
    )


def test_hit_resources_skips_incomplete_hits() -> None:
    assert hit_resources("r1", [{"kb_id": "kb-1", "document_id": "", "filename": "a.md"}]) == []
    assert hit_resources("r1", []) == []
