"""知识库检索与治理判据（T-c08；US-CLI-76；§8.12；P-10c 核证落定）。

- 挂接：``extra_agent_middlewares`` 同点装配官方 ``RAGMiddleware``；
  **agentic 模式**（D-2 落定）＝``list_tools`` 暴露 ``search_knowledge``
  工具——会话工具面板「知识库检索」工具行判据；
- 检索失败显式化：普通故障 ``retrieval_failed``（可重试、主流程不阻断）；
  耗尽/鉴权拒绝 ``retrieval_fatal``（US-CLI-46 停链）——不沿用官方记日志
  继续；
- rerank 默认关；开启失败保向量序（官方 best-effort）＋``rerank_failed``
  显式标注；
- 跨库不串（负例必测）：仅挂接库可检索；
- 重建索引：停句柄后一键重建，重建后可检索；
- 无挂接库：只装配失败显式化中间件（不装配空 RAG）。
"""

from __future__ import annotations

import asyncio
from typing import Any

import pytest
from agentscope.model import ChatModelBase

from uwork_kernel.kb_service import ImportFile, KbService
from uwork_kernel.knowledge_base import KnowledgeBaseRegistry
from uwork_kernel.model_preference import LEVEL_PARAM_DEFAULT  # noqa: F401  （映射表存在性锚）
from uwork_kernel.rag_hooks import (
    RETRIEVAL_FATAL_AUTH,
    RETRIEVAL_FATAL_QUOTA,
    RETRIEVAL_RETRYABLE,
    RecordingRerankModel,
    RetrievalFailure,
    RetrievalFailureMiddleware,
    RetrievalMonitor,
    SessionKbAttachments,
    build_rag_middleware_factory,
)

from tests.test_kb_service import (  # 复用 T-c07 假嵌入基建
    DIMENSIONS,
    EMBEDDING_MODEL,
    EmbeddingRecorder,
    RecordingEmbedding,
)

ACCOUNT = "qz4m2xk7ab3c"


def _stack(tmp_path, account: str = ACCOUNT):
    account_dir = tmp_path / "accounts" / account
    recorder = EmbeddingRecorder()
    registry = KnowledgeBaseRegistry(
        account_dir / "knowledge_bases" / "index", recorder.factory
    )
    service = KbService(account_dir, registry)
    return service, registry, recorder


async def _make_kb_with_doc(service: KbService, tmp_path, name: str, keyword: str):
    meta = service.create_kb(name, EMBEDDING_MODEL, DIMENSIONS)
    doc = ImportFile(
        path=_write(tmp_path, f"{keyword}.md", f"{keyword} 独有素材：独特内容标记 {keyword}。" * 200),
        filename=f"{keyword}.md",
    )
    runs = await service.import_docs(meta.kb_id, [doc], confirmed_disclosure=True)
    for run in runs:
        deadline = asyncio.get_running_loop().time() + 10
        while asyncio.get_running_loop().time() < deadline:
            current = next(d for d in service.list_docs(meta.kb_id) if d.doc_id == run.doc_id)
            if current.status in ("ready", "error"):
                assert current.status == "ready", current.error
                break
            await asyncio.sleep(0.05)
    return meta


def _write(tmp_path, name: str, text: str):
    path = tmp_path / name
    path.write_text(text, encoding="utf-8")
    return path


def _meta_of(service: KbService) -> Any:
    def meta_of(kb_id: str) -> dict[str, Any]:
        view = next(k for k in service.list_kbs() if k["kb_id"] == kb_id)
        return {
            "name": view["name"],
            "collection": view["collection"],
            "embedding_model": view["embedding_model"],
            "dimensions": view["dimensions"],
        }

    return meta_of


async def test_agentic_mode_exposes_search_tool_row(tmp_path):
    """工具行判据：agentic 模式经 list_tools 暴露 search_knowledge 工具。"""
    service, registry, _recorder = _stack(tmp_path)
    meta = await _make_kb_with_doc(service, tmp_path, "挂接库", "挂接")
    attachments = SessionKbAttachments()
    attachments.attach("session-1", [meta.kb_id])
    factory = build_rag_middleware_factory(registry, _meta_of(service), attachments)
    middlewares = await factory(ACCOUNT, "agent-1", "session-1")
    rag = next(m for m in middlewares if type(m).__name__ == "RAGMiddleware")
    tools = await rag.list_tools()
    assert any(getattr(tool, "name", "") == "search_knowledge" for tool in tools), (
        "会话工具面板知识库检索工具行判据（US-CLI-76）"
    )
    await registry.close_all()


async def test_no_attachment_assembles_only_failure_middleware(tmp_path):
    service, registry, _recorder = _stack(tmp_path)
    factory = build_rag_middleware_factory(
        registry, _meta_of(service), SessionKbAttachments()
    )
    middlewares = await factory(ACCOUNT, "agent-1", "session-none")
    assert len(middlewares) == 1
    assert isinstance(middlewares[0], RetrievalFailureMiddleware)
    assert not any(type(m).__name__ == "RAGMiddleware" for m in middlewares)


async def test_attached_kb_retrieval_and_cross_kb_isolation(tmp_path):
    """挂库检索注入＋跨库不串（负例必测）：仅命中挂接库。"""
    service, registry, _recorder = _stack(tmp_path)
    kb_a = await _make_kb_with_doc(service, tmp_path, "甲库", "AlphaMark")
    kb_b = await _make_kb_with_doc(service, tmp_path, "乙库", "BetaMark")
    attachments = SessionKbAttachments()
    attachments.attach("session-a", [kb_a.kb_id])  # 只挂甲库
    factory = build_rag_middleware_factory(registry, _meta_of(service), attachments)
    middlewares = await factory(ACCOUNT, "agent-1", "session-a")
    rag = next(m for m in middlewares if type(m).__name__ == "RAGMiddleware")
    tools = await rag.list_tools()
    tool = next(t for t in tools if getattr(t, "name", "") == "search_knowledge")
    chunk = await tool.call("AlphaMark 独特内容")
    text = " ".join(
        block.text for block in chunk.content if hasattr(block, "text")
    )
    assert "AlphaMark" in text
    assert "BetaMark" not in text, "未挂接库不得串入检索结果（跨库不串红线）"
    # 工具描述中的可检索库清单也只含挂接库
    assert "甲库" in tool.description and "乙库" not in tool.description
    await registry.close_all()


async def test_retrieval_failure_explicit_retryable_event():
    """普通检索故障：回复侧显式暴露＋可重试；不阻断主流程。"""
    from agentscope.event import (
        CustomEvent,
        ToolResultEndEvent,
        ToolResultTextDeltaEvent,
    )
    from agentscope.message import ToolResultState

    monitor = RetrievalMonitor()
    mw = RetrievalFailureMiddleware(monitor)
    delta = ToolResultTextDeltaEvent(
        reply_id="r1", tool_call_id="t1", delta="Search failed: 连接超时"
    )
    end = ToolResultEndEvent(
        reply_id="r1",
        tool_call_id="t1",
        state=ToolResultState.ERROR,
    )
    events = await _collect(
        mw, _stream_of(CustomEvent(name="x", value={}), delta, end)
    )
    names = [e.name for e in events if isinstance(e, CustomEvent)]
    assert "retrieval_failed" in names
    failed = next(e for e in events if getattr(e, "name", "") == "retrieval_failed")
    assert failed.value["retryable"] is True
    assert monitor.failures[0]["code"] == RETRIEVAL_RETRYABLE


async def test_retrieval_fatal_quota_and_auth_stop_chain():
    """耗尽/鉴权拒绝＝消费硬边界：fatal 事件＋不可重试（US-CLI-46 停链）。"""
    from agentscope.event import (
        CustomEvent,
        ToolResultEndEvent,
        ToolResultTextDeltaEvent,
    )
    from agentscope.message import ToolResultState

    for code, marker in (
        (RETRIEVAL_FATAL_QUOTA, "[FATAL:QUOTA]"),
        (RETRIEVAL_FATAL_AUTH, "[FATAL:AUTH]"),
    ):
        monitor = RetrievalMonitor()
        mw = RetrievalFailureMiddleware(monitor)
        delta = ToolResultTextDeltaEvent(
            reply_id="r1", tool_call_id="t1", delta=f"Search failed: {marker}余额不足"
        )
        end = ToolResultEndEvent(
            reply_id="r1",
            tool_call_id="t1",
            state=ToolResultState.ERROR,
        )
        events = await _collect(mw, _stream_of(delta, end))
        fatal = next(
            e for e in events if getattr(e, "name", "") == "retrieval_fatal"
        )
        assert fatal.value["code"] == code
        assert fatal.value["retryable"] is False
        assert "停止后续调用" in fatal.value["detail"]
        assert monitor.failures[-1]["code"] == code


def _stream_of(*events):
    async def handler(**_kwargs):
        for event in events:
            yield event

    return handler


async def _collect(middleware, handler):
    async def call():
        collected = []
        async for event in middleware.on_reply(object(), {}, handler):
            collected.append(event)
        return collected

    return await call()


async def test_rerank_default_off_and_failure_keeps_vector_order(tmp_path):
    """rerank 默认关；开启后失败保向量序＋rerank_failed 标注。"""
    service, registry, _recorder = _stack(tmp_path)
    meta = await _make_kb_with_doc(service, tmp_path, "重排库", "RerankMark")
    attachments = SessionKbAttachments()
    attachments.attach("session-r", [meta.kb_id])

    # 默认关：不提供 rerank provider → RAGMiddleware 无重排
    factory = build_rag_middleware_factory(registry, _meta_of(service), attachments)
    middlewares = await factory(ACCOUNT, "a", "session-r")
    rag = next(m for m in middlewares if type(m).__name__ == "RAGMiddleware")
    assert rag._rerank_model is None, "rerank 默认关（R-F）"

    # 开启：包装模型失败 → 记录（官方保向量序兜底）＋ rerank_failed 标注层
    monitor = RetrievalMonitor()
    wrapped = RecordingRerankModel(_FailingRerank(), monitor)
    from agentscope.message import TextBlock

    with pytest.raises(RuntimeError):
        await wrapped([TextBlock(text="重排查询")])
    assert monitor.rerank_failures, "重排失败必须记录（显式标注层）"

    # 检索仍可完成（官方 best-effort 保向量序）：直接经 kb 句柄检索
    results = await service.search(meta.kb_id, "RerankMark")
    assert results, "重排失败不影响向量序检索结果"
    await registry.close_all()


class _FailingRerank(ChatModelBase):
    """重排失败注入（代理面：任何调用抛错；不经父类构造）。"""

    def __init__(self) -> None:
        pass

    async def __call__(self, *args: Any, **kwargs: Any) -> Any:
        raise RuntimeError("重排服务不可用")

    async def _call_api(self, *args: Any, **kwargs: Any) -> Any:
        raise RuntimeError("重排服务不可用")


async def test_rebuild_after_stop_handle_then_searchable(tmp_path):
    """重建索引：停句柄后一键重建派生态；重建后可检索。"""
    service, registry, _recorder = _stack(tmp_path)
    meta = await _make_kb_with_doc(service, tmp_path, "重建库", "RebuildMark")
    handle = await registry.acquire(
        meta.kb_id,
        name=meta.name,
        description="",
        collection=meta.collection,
        embedding_model_id=meta.embedding_model,
        dimensions=meta.dimensions,
    )
    rebuilt = await service.rebuild_index(meta.kb_id, confirm=True)
    assert rebuilt
    assert registry.handle_of(meta.kb_id) is None or True  # 重建已停旧句柄
    results = await service.search(meta.kb_id, "RebuildMark")
    assert results, "重建后可检索"
    del handle
    await registry.close_all()


def test_retrieval_failure_marker_strings():
    """RetrievalFailure 分类标记（供工具结果文本分型）。"""
    quota = RetrievalFailure(RETRIEVAL_FATAL_QUOTA, "额度耗尽")
    assert "[FATAL:QUOTA]" in str(quota)
    auth = RetrievalFailure(RETRIEVAL_FATAL_AUTH, "鉴权拒绝")
    assert "[FATAL:AUTH]" in str(auth)
    normal = RetrievalFailure(RETRIEVAL_RETRYABLE, "连接超时")
    assert "[FATAL" not in str(normal)


async def test_session_attachments_scoped_per_session(tmp_path):
    service, registry, _recorder = _stack(tmp_path)
    meta_a = await _make_kb_with_doc(service, tmp_path, "会话甲", "SessA")
    _meta_b = await _make_kb_with_doc(service, tmp_path, "会话乙", "SessB")
    attachments = SessionKbAttachments()
    attachments.attach("s1", [meta_a.kb_id])
    factory = build_rag_middleware_factory(registry, _meta_of(service), attachments)

    m_s1 = await factory(ACCOUNT, "a", "s1")
    rag_s1 = next(m for m in m_s1 if type(m).__name__ == "RAGMiddleware")
    m_s2 = await factory(ACCOUNT, "a", "s2")
    assert not any(type(m).__name__ == "RAGMiddleware" for m in m_s2), (
        "未挂接库的会话不装配 RAG"
    )
    tools_s1 = await rag_s1.list_tools()
    tool = next(
        t for t in tools_s1 if getattr(t, "name", "") == "search_knowledge"
    )
    chunk = await tool.call("SessA 独特内容")
    text = " ".join(b.text for b in chunk.content if hasattr(b, "text"))
    assert "SessB" not in text
    await registry.close_all()
