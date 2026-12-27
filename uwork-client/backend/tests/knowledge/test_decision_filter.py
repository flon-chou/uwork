"""知识检索决策模型相关性过滤（§8.19.2 保留件 10 / §8.19.1；ADR-044/045）。"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from agentscope.classifier import (
    BinaryAnswer,
    BinaryQuestion,
    ClassifierModelBase,
    ClassifierQuestion,
    ClassifierResponse,
)
from agentscope.credential import TypeSafeCredential
from agentscope.message import TextBlock
from pydantic import SecretStr

import uwork_kernel.knowledge.decision_filter as filter_module
from tests.support.schema import create_platform_schema
from uwork_kernel.knowledge.decision_filter import (
    KB_DECISION_FILTER_BATCH_SIZE,
    KB_DECISION_FILTER_CONCURRENCY,
    KB_DECISION_FILTER_THRESHOLD,
    DecisionAssistAudit,
    DecisionFilteringHandle,
    filter_results,
)
from uwork_kernel.knowledge.rag import build_rag_middleware_factory
from uwork_kernel.model.config import ModelConfigUnavailable
from uwork_kernel.platform.runtime_auth import RuntimeAuthState


def _base_handle(handle: Any) -> Any:
    from uwork_kernel.knowledge.retrieval_hits import ObservingKnowledgeBase

    while isinstance(handle, ObservingKnowledgeBase):
        handle = handle._inner  # noqa: SLF001
    return handle


class FakeDecisionModel(ClassifierModelBase):
    def __init__(
        self,
        probabilities: dict[str, float] | None = None,
        error: Exception | None = None,
        delay: float = 0.0,
    ) -> None:
        super().__init__(TypeSafeCredential(api_key=SecretStr("sk-fake")), "fake-decision")
        self.probabilities = probabilities or {}
        self.error = error
        self.delay = delay
        self.calls: list[tuple[Any, dict[str, ClassifierQuestion]]] = []
        self.active = 0
        self.max_active = 0

    async def __call__(
        self,
        state: str | dict[str, Any],
        questions: dict[str, ClassifierQuestion],
        **kwargs: Any,
    ) -> ClassifierResponse:
        del kwargs
        self.calls.append((state, dict(questions)))
        self.active += 1
        self.max_active = max(self.max_active, self.active)
        try:
            if self.delay:
                await asyncio.sleep(self.delay)
            if self.error is not None:
                raise self.error
            content = {}
            for name in questions:
                candidate_id = name.removeprefix("q_")
                content[name] = BinaryAnswer(
                    probability=self.probabilities.get(candidate_id, 0.9)
                )
            return ClassifierResponse(model="fake-decision", content=content, usage=None)
        finally:
            self.active -= 1


def _result(index: int, text: str) -> Any:
    return SimpleNamespace(
        score=1.0 - index * 0.01,
        document_id=f"doc-{index}",
        chunk=SimpleNamespace(
            chunk_index=index, content=[TextBlock(text=text)]
        ),
    )


def _results(count: int = 4) -> list[Any]:
    return [_result(i, f"片段-{i}-内容") for i in range(count)]


def _audit_db(tmp_path: Path) -> tuple[Path, DecisionAssistAudit]:
    db = tmp_path / "platform.db"
    create_platform_schema(db)
    return db, DecisionAssistAudit(db)


def _audit_events(db: Path) -> list[dict[str, Any]]:
    import sqlite3

    with sqlite3.connect(db) as conn:
        rows = conn.execute(
            "SELECT event_type, payload_json FROM business_audit_outbox ORDER BY chain_index"
        ).fetchall()
    return [{"event_type": event, **json.loads(payload)} for event, payload in rows]


async def test_filters_by_noul_probability_and_keeps_original_on_failure(
    tmp_path: Path,
) -> None:
    results = _results(4)
    model = FakeDecisionModel({"c1": 0.9, "c2": 0.4, "c3": 0.7, "c4": 0.5})
    db, audit = _audit_db(tmp_path)
    kept = await filter_results(
        "查询标记",
        results,
        model,
        audit=audit,
        space_id="space-1",
        session_id="session-1",
    )
    assert [item.document_id for item in kept] == ["doc-0", "doc-2", "doc-3"]
    state, questions = model.calls[0]
    assert state["query"] == "查询标记"
    assert set(state["candidates"]) == {"c1", "c2", "c3", "c4"}
    assert set(questions) == {"q_c1", "q_c2", "q_c3", "q_c4"}
    for question in questions.values():
        assert isinstance(question, BinaryQuestion)
        assert question.instructions is not None

    failing = FakeDecisionModel(error=TimeoutError("timeout"))
    original = await filter_results(
        "查询标记敏感",
        results,
        failing,
        audit=audit,
        space_id="space-1",
        session_id="session-1",
    )
    assert original is results
    events = [
        event for event in _audit_events(db)
        if event["event_type"] == "decision.assist_degraded"
    ]
    assert len(events) == 1
    assert events[0]["scene"] == "kb_retrieval_filter"
    assert events[0]["reason"] == "timeout"
    assert events[0]["error_class"] == "TimeoutError"
    assert events[0]["space_id"] == "space-1"
    assert events[0]["session_id"] == "session-1"
    raw_payload = json.dumps(events[0], ensure_ascii=False)
    assert "查询标记敏感" not in raw_payload
    assert "片段-" not in raw_payload

    untouched = FakeDecisionModel()
    disabled = await filter_results(
        "查询", results, None, audit=audit, space_id="s", session_id="ss"
    )
    assert disabled is results
    assert len(_audit_events(db)) == 1
    assert untouched.calls == []


async def test_batches_17_candidates_into_two_requests() -> None:
    results = _results(17)
    model = FakeDecisionModel({f"c{i + 1}": 0.9 for i in range(17)})
    kept = await filter_results("查询", results, model, audit=None, space_id="s", session_id="ss")
    assert len(kept) == 17
    assert len(model.calls) == 2
    batch_sizes = sorted(len(questions) for _, questions in model.calls)
    assert batch_sizes == [1, KB_DECISION_FILTER_BATCH_SIZE]
    for state, _questions in model.calls:
        assert state["query"] == "查询"
        assert len(state["candidates"]) == 17
    assert KB_DECISION_FILTER_CONCURRENCY == 2
    assert KB_DECISION_FILTER_THRESHOLD == 0.5


async def test_shared_state_does_not_repeat_query_per_candidate_and_respects_concurrency() -> None:
    results = _results(33)
    model = FakeDecisionModel({f"c{i + 1}": 0.9 for i in range(33)}, delay=0.01)
    await filter_results("查询", results, model, audit=None, space_id="s", session_id="ss")
    assert len(model.calls) == 3
    assert model.max_active <= KB_DECISION_FILTER_CONCURRENCY
    for state, _questions in model.calls:
        assert state["candidates"]["c1"] == "片段-0-内容"
        assert "query" in state


async def test_all_below_threshold_keeps_original_order() -> None:
    results = _results(3)
    model = FakeDecisionModel({"c1": 0.1, "c2": 0.2, "c3": 0.3})
    kept = await filter_results("查询", results, model, audit=None, space_id="s", session_id="ss")
    assert kept is results


async def test_candidate_text_truncated_and_failure_reason_classified() -> None:
    long_text = "标" * 5000
    results = [_result(0, long_text)]
    model = FakeDecisionModel(error=RuntimeError("决策调用失败（HTTP 400）"))
    audit = SimpleNamespace(records=[])

    def record(**kwargs: Any) -> None:
        audit.records.append(kwargs)

    audit.record = record  # type: ignore[attr-defined]
    kept = await filter_results(
        "查询", results, model, audit=audit, space_id="sp", session_id="se"
    )
    assert kept is results
    assert model.calls[0][0]["candidates"]["c1"] == "标" * 2000
    assert audit.records[0]["reason"] == "upstream_rejected"
    assert "标" not in json.dumps(audit.records[0], ensure_ascii=False)


async def test_decision_filtering_handle_proxies_attributes_and_filters_search() -> None:
    results = _results(2)

    class Inner:
        name = "库名"
        description = "库简介"

        def __init__(self) -> None:
            self.calls = 0

        async def search(self, queries: Any, top_k: int = 5, score_threshold: Any = None) -> Any:
            del queries, top_k, score_threshold
            self.calls += 1
            return results

    inner = Inner()
    model = FakeDecisionModel({"c1": 0.9, "c2": 0.1})
    handle = DecisionFilteringHandle(
        inner,
        model,
        audit=None,
        space_id="sp",
        session_id="se",
    )
    assert handle.name == "库名"
    assert handle.description == "库简介"
    out = await handle.search([TextBlock(text="查询文本")], top_k=5)
    assert inner.calls == 1
    assert [item.document_id for item in out] == ["doc-0"]
    assert model.calls[0][0]["query"] == "查询文本"


async def test_factory_wraps_handles_only_when_model_available_and_disclosure_confirmed(
    tmp_path: Path,
) -> None:
    handle = SimpleNamespace(
        name="库名",
        description="简介",
        embedding_model=SimpleNamespace(
            credential=SimpleNamespace(type="uwork_gateway_credential")
        ),
        searches=0,
    )

    class Manager:
        async def resolve_knowledge(self, user_id: str, kb_id: str) -> Any:
            del user_id, kb_id
            return handle

    async def kb_ids(
        _u: str, _a: str, _s: str, _w: Any = None
    ) -> list[str]:
        return ["kb-1"]

    async def provider() -> ClassifierModelBase:
        return FakeDecisionModel({"c1": 0.9})

    db, audit = _audit_db(tmp_path)
    factory = build_rag_middleware_factory(
        Manager(),
        kb_ids,
        decision_model_provider=provider,
        decision_audit=audit,
        space_id_of=lambda: "space-kb",
    )
    middlewares = await factory("user", "agent", "session-1")
    rag = next(m for m in middlewares if type(m).__name__ == "RAGMiddleware")
    assert isinstance(rag._knowledge_bases[0], DecisionFilteringHandle)

    # 平台决策模型：本地档库（非平台嵌入）未确认外发告知 → 不包装、不调用
    from uwork_kernel.model.gateway import GatewayCredential
    from uwork_kernel.model.gateway_decision import GatewayDecisionClassifierModel
    from uwork_kernel.platform import runtime_auth as auth

    previous = auth.current
    auth.current = RuntimeAuthState("login", "gateway-token")
    try:
        platform_model = GatewayDecisionClassifierModel(
            credential=GatewayCredential(
                api_key=SecretStr("placeholder"), base_url="http://gateway/v1"
            ),
            model="dashscope/decision-model",
        )
    finally:
        auth.current = previous
    async def platform_provider() -> ClassifierModelBase:
        return platform_model

    local_handle = SimpleNamespace(
        name="本地库",
        description="",
        embedding_model=SimpleNamespace(credential=SimpleNamespace(type="ollama_credential")),
        searches=0,
    )

    class LocalManager:
        async def resolve_knowledge(self, user_id: str, kb_id: str) -> Any:
            del user_id, kb_id
            return local_handle

    factory_platform = build_rag_middleware_factory(
        LocalManager(),
        kb_ids,
        decision_model_provider=platform_provider,
        decision_audit=audit,
        space_id_of=lambda: "space-kb",
    )
    unconfirmed = await factory_platform("user", "agent", "session-1")
    rag_unconfirmed = next(m for m in unconfirmed if type(m).__name__ == "RAGMiddleware")
    assert _base_handle(rag_unconfirmed._knowledge_bases[0]) is local_handle

    # 平台决策模型 + 平台嵌入库（既有告知已确认）→ 包装
    platform_kb_factory = build_rag_middleware_factory(
        Manager(),
        kb_ids,
        decision_model_provider=platform_provider,
        decision_audit=audit,
        space_id_of=lambda: "space-kb",
    )
    confirmed = await platform_kb_factory("user", "agent", "session-1")
    rag_confirmed = next(m for m in confirmed if type(m).__name__ == "RAGMiddleware")
    assert isinstance(rag_confirmed._knowledge_bases[0], DecisionFilteringHandle)

    # 工厂装配的 KbAttributionMiddleware 须把当前轮 reply_id 种入决策模型
    attribution = next(
        m for m in confirmed if type(m).__name__ == "KbAttributionMiddleware"
    )

    async def reply_stream(**kwargs: Any) -> Any:
        del kwargs
        yield SimpleNamespace(type="REPLY_START", reply_id="reply-kb-1")

    async for _ in attribution.on_reply(
        SimpleNamespace(state=SimpleNamespace(reply_id="")),
        {"inputs": None},
        reply_stream,
    ):
        pass
    assert platform_model.reply_hint == "reply-kb-1"

    async def failing_provider() -> ClassifierModelBase:
        raise ModelConfigUnavailable(
            "DECISION_MODEL_UNAVAILABLE", "不可达", reason="defaults_unreachable"
        )

    failing_factory = build_rag_middleware_factory(
        Manager(),
        kb_ids,
        decision_model_provider=failing_provider,
        decision_audit=audit,
        space_id_of=lambda: "space-kb",
    )
    failed = await failing_factory("user", "agent", "session-1")
    rag_failed = next(m for m in failed if type(m).__name__ == "RAGMiddleware")
    assert _base_handle(rag_failed._knowledge_bases[0]) is handle
    events = [
        event for event in _audit_events(db)
        if event["event_type"] == "decision.assist_degraded"
    ]
    assert events[-1]["scene"] == "kb_retrieval_filter"
    assert events[-1]["reason"] == "defaults_unreachable"
    assert events[-1]["error_class"] == "ModelConfigUnavailable"
    assert events[-1]["space_id"] == "space-kb"
    assert events[-1]["session_id"] == "session-1"

    async def none_provider() -> ClassifierModelBase | None:
        return None

    none_factory = build_rag_middleware_factory(
        Manager(),
        kb_ids,
        decision_model_provider=none_provider,
        decision_audit=audit,
        space_id_of=lambda: "space-kb",
    )
    disabled = await none_factory("user", "agent", "session-1")
    rag_disabled = next(m for m in disabled if type(m).__name__ == "RAGMiddleware")
    assert _base_handle(rag_disabled._knowledge_bases[0]) is handle
    assert (
        len([e for e in _audit_events(db) if e["event_type"] == "decision.assist_degraded"])
        == len(events)
    )
    assert filter_module.DECISION_ASSIST_DEGRADED_EVENT == "decision.assist_degraded"
