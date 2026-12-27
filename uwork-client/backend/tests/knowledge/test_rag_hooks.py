"""知识库检索与治理判据（US-CLI-76/103；§8.12/§8.19.2；ADR-033）。

- 挂接库范围读官方会话配置字段 ``knowledge_config.knowledge_base_ids``
  （跨重启保持），句柄来自官方管理器；内核在 ``extra_agent_middlewares`` 装
  配官方 ``RAGMiddleware``（agentic 模式＝工具行判据）；官方自动挂接路径被
  ``KbManager`` 门控拒绝（避免重复装配并保留重排与失败显式化）；
- 轮归属：``KbAttributionMiddleware`` 在 REPLY_START/续接轮种入 reply_id；
- 检索失败显式化：``retrieval_failed``（可重试、不阻断）/
  ``retrieval_fatal``（US-CLI-46 停链）；rerank 默认关，失败保向量序并标注；
- 跨库不串（负例必测）；无挂载只装配失败显式化中间件。
"""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from agentscope.app.rag.knowledge_base_manager import KnowledgeBaseNotFoundError
from agentscope.app.storage import AsyncSQLAlchemyStorage
from agentscope.event import (
    CustomEvent,
    ToolResultEndEvent,
    ToolResultTextDeltaEvent,
)
from agentscope.message import DataBlock, TextBlock, ToolResultState
from agentscope.middleware import RAGMiddleware
from agentscope.model import ChatModelBase
from agentscope.rag import Chunk, KnowledgeBase, VectorSearchResult

from tests.support.knowledge_fake_cloud import FakeCloud
from tests.support.knowledge_stack import (
    ACCOUNT,
    official_kb_stack,
    wait_docs,
    write_import_file,
)
from uwork_kernel.knowledge.availability import build_kb_ids_of
from uwork_kernel.knowledge.base import session_kb_ids_reader
from uwork_kernel.knowledge.rag import (
    KbAttributionMiddleware,
    RecordingRerankModel,
    RetrievalFailureMiddleware,
    RetrievalMonitor,
    build_rag_middleware_factory,
)
from uwork_kernel.knowledge.retrieval_hits import (
    RETRIEVAL_FATAL_AUTH,
    RETRIEVAL_FATAL_QUOTA,
    RETRIEVAL_RETRYABLE,
    HitsCollector,
    ObservingKnowledgeBase,
    RetrievalFailure,
    classify_retrieval_fatal,
)
from uwork_kernel.knowledge.store import KbLocalStore
from uwork_kernel.model import gateway as gateway_module
from uwork_kernel.model.config import ModelConfigUnavailable
from uwork_kernel.model.descriptor import REASON_MODEL_UNAVAILABLE
from uwork_kernel.model.gateway import GatewayCredential, GatewayRerankModel
from uwork_kernel.platform.db import tx_db
from uwork_kernel.platform.runtime_auth import RuntimeAuthState


@pytest.fixture(autouse=True)
def _gateway_auth(monkeypatch: pytest.MonkeyPatch) -> None:
    from uwork_kernel.platform import runtime_auth as auth

    monkeypatch.setattr(auth, "current", RuntimeAuthState("login-token", "gateway-token"))


@pytest.fixture()
def cloud() -> FakeCloud:
    server = FakeCloud().start()
    try:
        yield server
    finally:
        server.stop()


async def _make_kb_with_doc(
    stack: Any, tmp_path: Path, name: str, keyword: str
) -> tuple[str, str]:
    meta = await stack.service.create_kb(name)
    source = write_import_file(
        tmp_path,
        f"{keyword}.md",
        f"{keyword} 独有素材：独特内容标记 {keyword}。" * 200,
    )
    runs = await stack.service.import_docs(
        meta.kb_id, [source]
    )
    doc_id = runs[0]["doc_id"]
    settled = await wait_docs(stack.service, meta.kb_id, [doc_id])
    assert settled[0]["state"] == "ready", settled[0]["error_detail"]
    return meta.kb_id, doc_id


async def _attach_session(
    app: Any, *, name: str, kb_ids: list[str]
) -> tuple[str, str]:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://kernel",
        headers={"x-user-id": ACCOUNT},
        trust_env=False,
    ) as client:
        agent = await client.post("/agent/", json={"name": f"{name}-agent"})
        assert agent.status_code == 201, agent.text
        agent_id = agent.json()["agent_id"]
        session = await client.post(
            "/sessions/", json={"agent_id": agent_id, "name": f"{name}-session"}
        )
        assert session.status_code == 201, session.text
        session_id = session.json()["session_id"]
        patched = await client.patch(
            f"/sessions/{session_id}",
            params={"agent_id": agent_id},
            json={"knowledge_config": {"knowledge_base_ids": kb_ids}},
        )
        assert patched.status_code == 200, patched.text
    return agent_id, session_id


def _text_of(chunk: Any) -> str:
    return " ".join(block.text for block in chunk.content if hasattr(block, "text"))


def _resolver(stack: Any) -> Any:
    return build_kb_ids_of(
        storage=stack.storage,
        local_store=KbLocalStore(stack.platform_db),
        workspace_space_status=stack.spaces.workspace_space_status,
    )


async def test_agentic_mode_and_cross_kb_isolation_from_session_config(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    async with official_kb_stack(tmp_path, cloud) as stack:
        kb_a, doc_a = await _make_kb_with_doc(stack, tmp_path, "甲库", "AlphaMark")
        kb_b, doc_b = await _make_kb_with_doc(stack, tmp_path, "乙库", "BetaMark")
        agent_id, session_a = await _attach_session(
            stack.app, name="attach-a", kb_ids=[kb_a]
        )
        _agent_b, session_b = await _attach_session(
            stack.app, name="attach-b", kb_ids=[kb_b]
        )
        factory = build_rag_middleware_factory(stack.manager, _resolver(stack))
        middlewares = await factory(ACCOUNT, agent_id, session_a)
        rag = next(m for m in middlewares if type(m).__name__ == "RAGMiddleware")
        assert any(isinstance(m, RetrievalFailureMiddleware) for m in middlewares)
        tools = await rag.list_tools()
        tool = next(
            tool for tool in tools if getattr(tool, "name", "") == "search_knowledge"
        )
        chunk = await tool.call("AlphaMark 独特内容")
        text = _text_of(chunk)
        assert "AlphaMark" in text
        assert "BetaMark" not in text, "未挂接库不得串入检索结果（跨库不串红线）"
        assert "甲库" in tool.description and "乙库" not in tool.description

        middlewares_b = await factory(ACCOUNT, _agent_b, session_b)
        rag_b = next(
            m for m in middlewares_b if type(m).__name__ == "RAGMiddleware"
        )
        tools_b = await rag_b.list_tools()
        tool_b = next(
            tool for tool in tools_b if getattr(tool, "name", "") == "search_knowledge"
        )
        text_b = _text_of(await tool_b.call("BetaMark 独特内容"))
        assert "BetaMark" in text_b
        assert "AlphaMark" not in text_b
        assert doc_a and doc_b


async def test_no_attachment_assembles_only_failure_middleware(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    async with official_kb_stack(tmp_path, cloud) as stack:
        async def no_kb_ids(
            _user: str, _agent: str, _session: str, _workspace: Any = None
        ) -> list[str]:
            return []

        factory = build_rag_middleware_factory(stack.manager, no_kb_ids)
        middlewares = await factory(ACCOUNT, "agent-1", "session-none")
        assert len(middlewares) == 1
        assert isinstance(middlewares[0], RetrievalFailureMiddleware)
        assert not any(type(m).__name__ == "RAGMiddleware" for m in middlewares)


async def test_session_kb_read_failure_degrades_to_no_kb_without_blocking_assembly(
    tmp_path: Path, cloud: FakeCloud, caplog: pytest.LogCaptureFixture
) -> None:
    async with official_kb_stack(tmp_path, cloud) as stack:
        meta = await stack.service.create_kb("降级库")
        uninitialized = AsyncSQLAlchemyStorage(
            url=f"sqlite+aiosqlite:///{tmp_path / 'uninit.db'}"
        )
        factory = build_rag_middleware_factory(
            stack.manager,
            build_kb_ids_of(
                storage=uninitialized,
                local_store=KbLocalStore(stack.platform_db),
            ),
        )
        caplog.clear()
        with caplog.at_level(logging.WARNING, logger="uwork_kernel.knowledge.base"):
            middlewares = await factory(ACCOUNT, "agent-1", "session-1")
        assert len(middlewares) == 1
        assert isinstance(middlewares[0], RetrievalFailureMiddleware)
        assert not any(
            type(m).__name__ in ("RAGMiddleware", "KbAttributionMiddleware")
            for m in middlewares
        )
        messages = [
            record.getMessage()
            for record in caplog.records
            if record.name == "uwork_kernel.knowledge.base"
            and "kb.session_read_degraded" in record.getMessage()
        ]
        assert len(messages) == 1
        assert "exception=RuntimeError" in messages[0]
        assert "reason=storage_unavailable" in messages[0]
        assert "initialised" not in messages[0]
        assert str(tmp_path) not in messages[0]
        assert meta.kb_id  # 有库存在也不得回退为全部库

        async def broken_provider(
            _u: str, _a: str, _s: str, _w: Any = None
        ) -> list[str]:
            raise ValueError("boom-body")

        broken_factory = build_rag_middleware_factory(stack.manager, broken_provider)
        caplog.clear()
        with caplog.at_level(logging.WARNING, logger="uwork_kernel.knowledge.base"):
            broken_middlewares = await broken_factory(ACCOUNT, "agent-1", "session-1")
        assert len(broken_middlewares) == 1
        assert isinstance(broken_middlewares[0], RetrievalFailureMiddleware)
        assert not any(
            type(m).__name__ in ("RAGMiddleware", "KbAttributionMiddleware")
            for m in broken_middlewares
        )
        broken_messages = [
            record.getMessage()
            for record in caplog.records
            if record.name == "uwork_kernel.knowledge.base"
            and "kb.session_read_degraded" in record.getMessage()
        ]
        assert len(broken_messages) == 1
        assert "exception=ValueError" in broken_messages[0]
        assert "reason=read_failed" in broken_messages[0]
        assert "boom-body" not in broken_messages[0]


async def test_official_auto_attach_path_is_blocked_but_index_worker_allowed(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    async with official_kb_stack(tmp_path, cloud) as stack:
        meta = await stack.service.create_kb("门控库")
        with pytest.raises(KnowledgeBaseNotFoundError):
            await stack.manager.get_knowledge(stack.account, meta.kb_id)
        record = await stack.manager.get_knowledge_base(stack.account, meta.kb_id)
        assert record is not None
        handle = await stack.manager.get_knowledge(stack.account, meta.kb_id)
        assert isinstance(handle, KnowledgeBase)
        resolved = await stack.manager.resolve_knowledge(stack.account, meta.kb_id)
        assert isinstance(resolved, KnowledgeBase)


async def test_kb_attribution_middleware_seeds_reply_hint() -> None:
    model = SimpleNamespace(reply_hint="unattributed")
    handle = SimpleNamespace(embedding_model=model)
    agent = SimpleNamespace(
        state=SimpleNamespace(context=[], reply_id="reply-continued-1")
    )

    async def stream(**kwargs: Any) -> AsyncIterator[Any]:
        del kwargs
        yield SimpleNamespace(type="REPLY_START", reply_id="reply-round-1")
        yield SimpleNamespace(type="REPLY_END")

    rerank = SimpleNamespace(reply_hint="unattributed")
    decision = SimpleNamespace(reply_hint="unattributed")
    middleware = KbAttributionMiddleware([handle], rerank, decision)
    events = []
    async for event in middleware.on_reply(agent, {"inputs": None}, stream):
        events.append(event)
    assert [event.type for event in events] == ["REPLY_START", "REPLY_END"]
    assert model.reply_hint == "reply-round-1"
    assert rerank.reply_hint == "reply-round-1"
    assert decision.reply_hint == "reply-round-1"

    async def stream_resume(**kwargs: Any) -> AsyncIterator[Any]:
        del kwargs
        yield SimpleNamespace(type="REPLY_END")

    inputs = SimpleNamespace(type="USER_CONFIRM_RESULT")
    async for _ in middleware.on_reply(agent, {"inputs": inputs}, stream_resume):
        pass
    assert model.reply_hint == "reply-continued-1"
    assert rerank.reply_hint == "reply-continued-1"
    assert decision.reply_hint == "reply-continued-1"


async def test_retrieval_failure_explicit_retryable_event() -> None:
    monitor = RetrievalMonitor()
    mw = RetrievalFailureMiddleware(monitor)
    delta = ToolResultTextDeltaEvent(
        reply_id="r1", tool_call_id="t1", delta="Search failed: 连接超时"
    )
    end = ToolResultEndEvent(
        reply_id="r1", tool_call_id="t1", state=ToolResultState.ERROR
    )
    events = await _collect(
        mw, _stream_of(CustomEvent(name="x", value={}), delta, end)
    )
    names = [e.name for e in events if isinstance(e, CustomEvent)]
    assert "retrieval_failed" in names
    failed = next(e for e in events if getattr(e, "name", "") == "retrieval_failed")
    assert failed.value["retryable"] is True
    assert monitor.failures == [], "每轮收口清理 monitor，避免只增不清"


async def test_retrieval_fatal_quota_and_auth_stop_chain() -> None:
    for code, marker in (
        (RETRIEVAL_FATAL_QUOTA, "[FATAL:QUOTA]"),
        (RETRIEVAL_FATAL_AUTH, "[FATAL:AUTH]"),
    ):
        monitor = RetrievalMonitor()
        mw = RetrievalFailureMiddleware(monitor)
        delta = ToolResultTextDeltaEvent(
            reply_id="r1",
            tool_call_id="t1",
            delta=f"Search failed: {marker}余额不足",
        )
        end = ToolResultEndEvent(
            reply_id="r1", tool_call_id="t1", state=ToolResultState.ERROR
        )
        events = await _collect(mw, _stream_of(delta, end))
        fatal = next(
            e for e in events if getattr(e, "name", "") == "retrieval_fatal"
        )
        assert fatal.value["code"] == code
        assert fatal.value["retryable"] is False
        assert "停止后续调用" in fatal.value["detail"]
        assert monitor.failures == [], "每轮收口清理 monitor，避免只增不清"


def _stream_of(*events: Any) -> Any:
    async def handler(**_kwargs: Any) -> AsyncIterator[Any]:
        for event in events:
            yield event

    return handler


async def _collect(middleware: Any, handler: Any) -> list[Any]:
    async def call() -> list[Any]:
        collected = []
        async for event in middleware.on_reply(object(), {}, handler):
            collected.append(event)
        return collected

    return await call()


class _FailingRerank(ChatModelBase):
    def __init__(self) -> None:
        pass

    async def __call__(self, *args: Any, **kwargs: Any) -> Any:
        raise RuntimeError("重排服务不可用")

    async def _call_api(self, *args: Any, **kwargs: Any) -> Any:
        raise RuntimeError("重排服务不可用")


async def test_rerank_default_off_and_failure_keeps_vector_order(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    async with official_kb_stack(tmp_path, cloud) as stack:
        meta = await stack.service.create_kb("重排库")

        async def session_ids(
            _u: str, _a: str, _s: str, _w: Any = None
        ) -> list[str]:
            return [meta.kb_id]

        factory = build_rag_middleware_factory(stack.manager, session_ids)
        middlewares = await factory(ACCOUNT, "a", "session-r")
        rag = next(m for m in middlewares if type(m).__name__ == "RAGMiddleware")
        assert rag._rerank_model is None, "rerank 默认关"
        with_rerank = build_rag_middleware_factory(
            stack.manager, session_ids, rerank_model_of=_FailingRerank
        )
        middlewares_wr = await with_rerank(ACCOUNT, "a", "session-r")
        rag_wr = next(
            m for m in middlewares_wr if type(m).__name__ == "RAGMiddleware"
        )
        assert isinstance(rag_wr._rerank_model, RecordingRerankModel)

        monitor = RetrievalMonitor()
        wrapped = RecordingRerankModel(_FailingRerank(), monitor)
        with pytest.raises(RuntimeError):
            await wrapped([TextBlock(text="重排查询")])
        assert monitor.rerank_failures, "重排失败必须记录（显式标注层）"


async def test_platform_rerank_model_provider_assembly_and_unavailable_event(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    async with official_kb_stack(tmp_path, cloud) as stack:
        meta = await stack.service.create_kb("平台重排库")

        async def session_ids(
            _u: str, _a: str, _s: str, _w: Any = None
        ) -> list[str]:
            return [meta.kb_id]

        rerank_obj = SimpleNamespace(model="dashscope/qwen3-rerank", reply_hint="unattributed")

        async def provider_ok() -> Any:
            return rerank_obj

        monitor = RetrievalMonitor()
        factory = build_rag_middleware_factory(
            stack.manager,
            session_ids,
            monitor=monitor,
            rerank_model_provider=provider_ok,
        )
        middlewares = await factory(ACCOUNT, "a", "session-rr-1")
        rag = next(m for m in middlewares if type(m).__name__ == "RAGMiddleware")
        assert isinstance(rag._rerank_model, RecordingRerankModel)
        assert rag._rerank_model._inner is rerank_obj
        assert not monitor.rerank_failures

        async def provider_unconfigured() -> Any:
            return None

        factory_off = build_rag_middleware_factory(
            stack.manager,
            session_ids,
            rerank_model_provider=provider_unconfigured,
        )
        middlewares_off = await factory_off(ACCOUNT, "a", "session-rr-2")
        rag_off = next(m for m in middlewares_off if type(m).__name__ == "RAGMiddleware")
        assert rag_off._rerank_model is None

        async def provider_fail() -> Any:
            raise ModelConfigUnavailable(
                "RERANK_MODEL_UNAVAILABLE",
                "重排模型不可用：dashscope/qwen3-rerank",
                reason=REASON_MODEL_UNAVAILABLE,
            )

        monitor_fail = RetrievalMonitor()
        factory_fail = build_rag_middleware_factory(
            stack.manager,
            session_ids,
            monitor=monitor_fail,
            rerank_model_provider=provider_fail,
        )
        middlewares_fail = await factory_fail(ACCOUNT, "a", "session-rr-3")
        rag_fail = next(m for m in middlewares_fail if type(m).__name__ == "RAGMiddleware")
        assert rag_fail._rerank_model is None
        assert monitor_fail.rerank_failures, "默认重排不可用必须显式记录，不能静默关闭"
        events = await _collect(middlewares_fail[0], _stream_of())
        names = [e.name for e in events if isinstance(e, CustomEvent)]
        assert "rerank_failed" in names


async def test_rag_rerank_skips_non_text_candidate_and_keeps_vector_tail(
    tmp_path: Path, cloud: FakeCloud, monkeypatch: pytest.MonkeyPatch
) -> None:
    del tmp_path, cloud
    captured: dict[str, Any] = {}

    class FakeResponse:
        status_code = 200

        def json(self) -> Any:
            return {
                "results": [
                    {"index": 1, "relevance_score": 0.99},
                    {"index": 0, "relevance_score": 0.5},
                ]
            }

    class FakeClient:
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            del args, kwargs

        async def __aenter__(self) -> FakeClient:
            return self

        async def __aexit__(self, *args: Any) -> bool:
            del args
            return False

        async def post(
            self, url: str, *, json: Any = None, headers: dict[str, str] | None = None
        ) -> FakeResponse:
            captured["url"] = url
            captured["json"] = json
            captured["headers"] = headers or {}
            return FakeResponse()

    monkeypatch.setattr(gateway_module.httpx, "AsyncClient", FakeClient)

    class FakeKb:
        name = "重排候选库"
        description = "重排候选测试库"

        async def search(
            self, queries: Any, top_k: int, score_threshold: Any
        ) -> list[VectorSearchResult]:
            del queries, top_k, score_threshold
            return [
                VectorSearchResult(
                    score=0.9,
                    document_id="d1",
                    chunk=Chunk(
                        content=TextBlock(text="文本候选一"),
                        source="s1",
                        chunk_index=0,
                        total_chunks=1,
                    ),
                ),
                VectorSearchResult(
                    score=0.8,
                    document_id="d2",
                    chunk=Chunk(
                        content=DataBlock(
                            source={
                                "type": "base64",
                                "data": "AA==",
                                "media_type": "image/png",
                            }
                        ),
                        source="s2",
                        chunk_index=0,
                        total_chunks=1,
                    ),
                ),
                VectorSearchResult(
                    score=0.7,
                    document_id="d3",
                    chunk=Chunk(
                        content=TextBlock(text="文本候选三"),
                        source="s3",
                        chunk_index=0,
                        total_chunks=1,
                    ),
                ),
            ]

    rerank_model = GatewayRerankModel(
        credential=GatewayCredential(api_key="sk-test-token", base_url="http://gateway/v1"),
        model="dashscope/qwen3-rerank",
    )
    rag = RAGMiddleware(
        knowledge_bases=[FakeKb()],
        parameters=RAGMiddleware.Parameters(mode="agentic", top_k=5),
        rerank_model=rerank_model,
    )
    tool = (await rag.list_tools())[0]
    result = await tool.call(query="问题")
    text = "\n".join(getattr(block, "text", "") for block in result.content)
    assert captured["json"]["documents"] == ["文本候选一", "文本候选三"]
    assert "(source: s3)" in text and "(source: s1)" in text and "(source: s2)" in text
    assert text.index("(source: s3)") < text.index("(source: s1)") < text.index("(source: s2)")


def test_retrieval_failure_marker_strings() -> None:
    quota = RetrievalFailure(RETRIEVAL_FATAL_QUOTA, "额度耗尽")
    assert "[FATAL:QUOTA]" in str(quota)
    auth = RetrievalFailure(RETRIEVAL_FATAL_AUTH, "鉴权拒绝")
    assert "[FATAL:AUTH]" in str(auth)
    normal = RetrievalFailure(RETRIEVAL_RETRYABLE, "连接超时")
    assert "[FATAL" not in str(normal)


class _GatewayError(RuntimeError):
    def __init__(self, status_code: int, body: dict[str, Any] | None = None) -> None:
        super().__init__("gateway call failed")
        self.status_code = status_code
        self.body = body or {}


class _FailingSearchKb:
    def __init__(self, error: Exception) -> None:
        self.name = "kb-fatal"
        self.description = ""
        self._error = error

    async def search(self, _queries: Any, **_kwargs: Any) -> list[Any]:
        raise self._error


async def test_gateway_quota_and_auth_errors_raise_fatal_marker() -> None:
    cases = [
        (_GatewayError(402, {"code": "BILLING_INSUFFICIENT_CREDIT"}), RETRIEVAL_FATAL_QUOTA),
        (_GatewayError(200, {"code": "BILLING_QUOTA_EXCEEDED"}), RETRIEVAL_FATAL_QUOTA),
        (_GatewayError(401, {"code": "GATEWAY_TOKEN_INVALID"}), RETRIEVAL_FATAL_AUTH),
        (_GatewayError(403), RETRIEVAL_FATAL_AUTH),
        (RuntimeError("连接超时"), None),
    ]
    for error, expected in cases:
        assert classify_retrieval_fatal(error) == expected
        collector = HitsCollector()
        proxy = ObservingKnowledgeBase(
            _FailingSearchKb(error), kb_id="kb-1", kb_name="库", collector=collector
        )
        if expected is None:
            with pytest.raises(RuntimeError):
                await proxy.search(["问题"])
            continue
        with pytest.raises(RetrievalFailure) as exc:
            await proxy.search(["问题"])
        assert exc.value.code == expected
        assert "[FATAL:" in str(exc.value)


async def test_retrieval_fatal_marker_reaches_official_tool_result() -> None:
    class _FakeManager:
        async def resolve_knowledge(self, _user_id: str, _kb_id: str) -> Any:
            return _FailingSearchKb(_GatewayError(402, {"code": "BILLING_QUOTA_EXCEEDED"}))

    async def kb_ids_of(
        _u: str, _a: str, _s: str, _w: Any = None
    ) -> list[str]:
        return ["kb-1"]

    factory = build_rag_middleware_factory(_FakeManager(), kb_ids_of)
    middlewares = await factory(ACCOUNT, "agent", "session-fatal")
    rag = next(m for m in middlewares if type(m).__name__ == "RAGMiddleware")
    tool = (await rag.list_tools())[0]
    result = await tool.call(query="问题")
    text = "".join(getattr(block, "text", "") for block in result.content)
    assert "[FATAL:QUOTA]" in text


async def test_session_attachments_persist_across_restart(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    async with official_kb_stack(tmp_path, cloud) as stack:
        meta = await stack.service.create_kb("持久库")
        agent_id, session_id = await _attach_session(
            stack.app, name="persist", kb_ids=[meta.kb_id]
        )
    async with official_kb_stack(tmp_path, cloud) as reopened:
        session = await reopened.storage.get_session(ACCOUNT, agent_id, session_id)
        assert session is not None
        config = session.config.knowledge_config
        assert config is not None
        assert config.knowledge_base_ids == [meta.kb_id]
        reader = session_kb_ids_reader(reopened.storage)
        assert await reader(ACCOUNT, agent_id, session_id) == [meta.kb_id]
        assert await reader(ACCOUNT, agent_id, "no-such-session") == []
        factory = build_rag_middleware_factory(reopened.manager, _resolver(reopened))
        middlewares = await factory(ACCOUNT, agent_id, session_id)
        assert any(type(m).__name__ == "RAGMiddleware" for m in middlewares)


async def _create_session_with_workspace(
    app: Any, *, name: str, workspace_id: str
) -> tuple[str, str]:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://kernel",
        headers={"x-user-id": ACCOUNT},
        trust_env=False,
    ) as client:
        agent = await client.post("/agent/", json={"name": f"{name}-agent"})
        assert agent.status_code == 201, agent.text
        agent_id = agent.json()["agent_id"]
        session = await client.post(
            "/sessions/",
            json={
                "agent_id": agent_id,
                "name": f"{name}-session",
                "workspace_id": workspace_id,
            },
        )
        assert session.status_code == 201, session.text
        return agent_id, session.json()["session_id"]


def _bind_session_workspace_to_space(
    stack: Any, *, workspace_id: str, space_id: str
) -> None:
    with tx_db(stack.platform_db) as conn:
        conn.execute(
            "INSERT INTO business_space_session"
            " (session_id, workspace_id, space_id, execution_root, device_id, created_at)"
            " VALUES (?, ?, ?, ?, 'dev-1', 't')",
            (f"session-{workspace_id}", workspace_id, space_id, str(stack.account_dir)),
        )


async def test_available_kbs_union_space_bound_and_session_attached_dedup(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    async with official_kb_stack(tmp_path, cloud) as stack:
        kb_a, _doc_a = await _make_kb_with_doc(stack, tmp_path, "甲库", "AlphaMark")
        kb_b, _doc_b = await _make_kb_with_doc(stack, tmp_path, "乙库", "BetaMark")
        kb_c, _doc_c = await _make_kb_with_doc(stack, tmp_path, "丙库", "GammaMark")
        space = stack.spaces.create_space("空间")
        await stack.service.bindings.bind_space_kb(space.id, kb_a)
        workspace_id = "ws-union-1"
        _bind_session_workspace_to_space(
            stack, workspace_id=workspace_id, space_id=space.id
        )
        agent_id, session_id = await _create_session_with_workspace(
            stack.app, name="union", workspace_id=workspace_id
        )
        # 会话挂接乙库（重复项去重）；丙库未绑定未挂接
        await stack.service.bindings.set_session_kb_ids(session_id, [kb_b, kb_b])
        workspace = SimpleNamespace(workspace_id=workspace_id)
        resolver = _resolver(stack)
        assert await resolver(ACCOUNT, agent_id, session_id, workspace) == [
            kb_a,
            kb_b,
        ]

        factory = build_rag_middleware_factory(stack.manager, resolver)
        middlewares = await factory(ACCOUNT, agent_id, session_id, workspace)
        rag = next(m for m in middlewares if type(m).__name__ == "RAGMiddleware")
        tool = next(
            tool
            for tool in await rag.list_tools()
            if getattr(tool, "name", "") == "search_knowledge"
        )
        assert "甲库" in tool.description and "乙库" in tool.description
        assert "丙库" not in tool.description, "未绑定且未挂接的库不参与检索"
        text = _text_of(await tool.call("AlphaMark 独特内容"))
        assert "AlphaMark" in text and "GammaMark" not in text
        assert kb_c and kb_b

        # 空间归档后其绑定不再参与检索（会话显式挂接不受影响）
        stack.spaces.archive_space(space.id)
        assert await resolver(ACCOUNT, agent_id, session_id, workspace) == [kb_b]
        archived_middlewares = await factory(ACCOUNT, agent_id, session_id, workspace)
        rag_archived = next(
            m for m in archived_middlewares if type(m).__name__ == "RAGMiddleware"
        )
        tool_archived = next(
            tool
            for tool in await rag_archived.list_tools()
            if getattr(tool, "name", "") == "search_knowledge"
        )
        assert "甲库" not in tool_archived.description
        assert "乙库" in tool_archived.description


async def test_rag_factory_wraps_handles_with_observing_proxy_and_hits_event(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    from uwork_kernel.knowledge.retrieval_hits import RetrievalHitsMiddleware

    async with official_kb_stack(tmp_path, cloud) as stack:
        kb_id, _doc_id = await _make_kb_with_doc(stack, tmp_path, "观测库", "ObserveMark")

        async def session_ids(
            _u: str, _a: str, _s: str, _w: Any = None
        ) -> list[str]:
            return [kb_id]

        reported: list[tuple[str, list[dict[str, Any]]]] = []

        async def hits_sink(reply_id: str, hits: list[dict[str, Any]]) -> None:
            reported.append((reply_id, hits))

        factory = build_rag_middleware_factory(
            stack.manager, session_ids, hits_sink=hits_sink
        )
        middlewares = await factory(ACCOUNT, "agent-1", "session-1")
        rag = next(m for m in middlewares if type(m).__name__ == "RAGMiddleware")
        hits_mw = next(m for m in middlewares if isinstance(m, RetrievalHitsMiddleware))
        tool = next(
            tool
            for tool in await rag.list_tools()
            if getattr(tool, "name", "") == "search_knowledge"
        )
        embedding_before = len(cloud.embedding_snapshot())
        chunk = await tool.call("ObserveMark 独特内容")
        result_text = "\n".join(
            getattr(block, "text", "") for block in chunk.content
        )
        assert "(source: ObserveMark.md)" in result_text
        assert len(cloud.embedding_snapshot()) == embedding_before + 1

        delta = ToolResultTextDeltaEvent(
            reply_id="r1", tool_call_id="t1", delta=result_text
        )
        end = ToolResultEndEvent(
            reply_id="r1", tool_call_id="t1", state=ToolResultState.SUCCESS
        )

        async def stream(**_kwargs: Any) -> AsyncIterator[Any]:
            yield delta
            yield end

        events = [event async for event in hits_mw.on_reply(object(), {}, stream)]
        assert isinstance(events[0], ToolResultTextDeltaEvent), "原事件原样放行"
        assert isinstance(events[1], ToolResultEndEvent)
        hit_events = [event for event in events if isinstance(event, CustomEvent)]
        assert len(hit_events) == 1
        assert hit_events[0].value["reply_id"] == "r1"
        hits = hit_events[0].value["hits"]
        assert reported == [("r1", hits)], "命中同步登记到本轮监控来源"
        assert hits, "最终结果中的命中必须入流"
        assert hits[0]["kb_id"] == kb_id
        assert hits[0]["kb_name"] == "观测库"
        assert hits[0]["filename"] == "ObserveMark.md"
        assert hits[0]["snippet"].startswith("ObserveMark")
        assert set(hits[0]) <= {
            "kb_id", "kb_name", "document_id", "filename",
            "chunk_index", "total_chunks", "score", "snippet", "page", "slide",
        }
        assert len(cloud.embedding_snapshot()) == embedding_before + 1, "无额外检索调用"


async def test_handle_resolution_construction_failure_maps_kb_embedding_unavailable() -> None:
    from fastapi import HTTPException

    from uwork_kernel.knowledge.service import KB_EMBEDDING_UNAVAILABLE, KbError

    class _BadManager:
        async def resolve_knowledge(self, _user_id: str, _kb_id: str) -> Any:
            raise HTTPException(
                status_code=503,
                detail={"code": "KERNEL_AUTH_UNAVAILABLE", "message": "内核未持有网关令牌"},
            )

    async def kb_ids_of(
        _u: str, _a: str, _s: str, _w: Any = None
    ) -> list[str]:
        return ["kb-1"]

    factory = build_rag_middleware_factory(_BadManager(), kb_ids_of)
    with pytest.raises(KbError) as exc:
        await factory(ACCOUNT, "agent", "session-map")
    assert exc.value.code == KB_EMBEDDING_UNAVAILABLE
