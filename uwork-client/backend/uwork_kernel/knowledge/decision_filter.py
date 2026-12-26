"""知识检索决策模型相关性过滤（§8.19.2 保留件 10、§8.19.1；ADR-044/045）。

官方 ``KnowledgeBase`` 句柄经转发代理包装（只覆写 ``search``），不改官方
``RAGMiddleware`` 与其 ``search_knowledge`` 工具；共享 ``state`` 批量 ``noul``
判定并按概率过滤排序；失败/超时保留原向量/重排顺序并写零正文审计。
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from agentscope.classifier import (
    BinaryAnswer,
    BinaryQuestion,
    ClassifierModelBase,
    ClassifierQuestion,
)
from agentscope.message import TextBlock

from uwork_kernel.platform.audit import AuditWriter
from uwork_kernel.platform.db import connect_db

# 策略参数（代码常量，非配置面；§7 立项拍定）
KB_DECISION_FILTER_THRESHOLD = 0.5
KB_DECISION_FILTER_BATCH_SIZE = 16
KB_DECISION_FILTER_CONCURRENCY = 2
KB_DECISION_FILTER_CANDIDATE_CHARS = 2000

DECISION_ASSIST_DEGRADED_EVENT = "decision.assist_degraded"
SCENE_KB_RETRIEVAL_FILTER = "kb_retrieval_filter"
REASON_DEFAULTS_UNCONFIGURED = "defaults_unconfigured"
REASON_DEFAULTS_UNREACHABLE = "defaults_unreachable"
REASON_MODEL_UNAVAILABLE = "model_unavailable"
REASON_TIMEOUT = "timeout"
REASON_UPSTREAM_REJECTED = "upstream_rejected"

logger = logging.getLogger("uwork_kernel.knowledge.decision_filter")


class DecisionAssistAudit:
    """决策辅助降级审计（端侧哈希链，载荷白名单零正文）。"""

    def __init__(self, db_path: Path) -> None:
        self._db_path = db_path
        self._writer = AuditWriter()

    def record(
        self,
        *,
        scene: str,
        reason: str,
        error_class: str,
        space_id: str,
        session_id: str,
    ) -> None:
        payload: dict[str, object] = {
            "scene": scene,
            "reason": reason,
            "error_class": error_class,
            "space_id": space_id,
            "session_id": session_id,
        }
        with connect_db(self._db_path) as conn:
            conn.execute("BEGIN IMMEDIATE")
            try:
                self._writer.append(conn, DECISION_ASSIST_DEGRADED_EVENT, payload)
                conn.commit()
            except Exception:
                conn.rollback()
                raise


def degraded_reason(exc: BaseException) -> str:
    """降级原因分类：只取 reason 分类或异常类型，不读正文。"""
    reason = getattr(exc, "reason", None)
    if isinstance(reason, str):
        if reason in {
            REASON_DEFAULTS_UNCONFIGURED,
            REASON_DEFAULTS_UNREACHABLE,
            REASON_MODEL_UNAVAILABLE,
            REASON_TIMEOUT,
            REASON_UPSTREAM_REJECTED,
        }:
            return reason
        if reason:
            return REASON_MODEL_UNAVAILABLE
    if isinstance(exc, (TimeoutError, asyncio.TimeoutError)):
        return REASON_TIMEOUT
    status_code = getattr(exc, "status_code", None)
    if status_code == 400:
        return REASON_UPSTREAM_REJECTED
    message = str(exc)
    if "HTTP 400" in message:
        return REASON_UPSTREAM_REJECTED
    return REASON_MODEL_UNAVAILABLE


def _record_degraded(
    audit: Any,
    *,
    scene: str,
    exc: BaseException | None = None,
    reason: str | None = None,
    space_id: str,
    session_id: str,
) -> None:
    if audit is None:
        return
    try:
        audit.record(
            scene=scene,
            reason=reason if reason is not None else degraded_reason(exc or RuntimeError()),
            error_class=type(exc).__name__ if exc is not None else "Unknown",
            space_id=space_id,
            session_id=session_id,
        )
    except Exception as audit_exc:
        logger.warning(
            "decision.assist_degraded_audit_failed scene=%s error_class=%s",
            scene,
            type(audit_exc).__name__,
        )


def result_text(result: Any) -> str:
    """提取检索结果片段的纯文本（仅用于判定 state，不落日志/审计）。"""
    chunk = getattr(result, "chunk", None)
    if chunk is None:
        chunk = result
    content = getattr(chunk, "content", None)
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        return ""
    parts: list[str] = []
    for block in content:
        if isinstance(block, str):
            parts.append(block)
            continue
        text = getattr(block, "text", None)
        if isinstance(text, str):
            parts.append(text)
            continue
        if isinstance(block, Mapping) and isinstance(block.get("text"), str):
            parts.append(str(block["text"]))
    return "\n".join(parts)


def _queries_text(queries: Any) -> str:
    items = queries if isinstance(queries, list) else [queries]
    parts: list[str] = []
    for item in items:
        if isinstance(item, str):
            parts.append(item)
        elif isinstance(item, TextBlock):
            parts.append(item.text)
    return "\n".join(parts)


def _question_for(candidate_id: str) -> BinaryQuestion:
    return BinaryQuestion(
        instructions=(
            f"candidates 中 {candidate_id} 是否包含能直接帮助回答 query 的信息？"
        )
    )


async def filter_results(
    query: str,
    results: list[Any],
    model: ClassifierModelBase | None,
    *,
    audit: Any | None,
    space_id: str,
    session_id: str,
    scene: str = SCENE_KB_RETRIEVAL_FILTER,
) -> list[Any]:
    """按 noul 概率过滤并排序检索结果；失败/超时/异常保留原序并写零正文审计。"""
    if model is None or not results:
        return results
    candidates: dict[str, str] = {}
    for index, result in enumerate(results, start=1):
        candidates[f"c{index}"] = result_text(result)[:KB_DECISION_FILTER_CANDIDATE_CHARS]
    state = {"query": query, "candidates": candidates}
    candidate_ids = list(candidates)
    batches = [
        candidate_ids[offset : offset + KB_DECISION_FILTER_BATCH_SIZE]
        for offset in range(0, len(candidate_ids), KB_DECISION_FILTER_BATCH_SIZE)
    ]
    semaphore = asyncio.Semaphore(KB_DECISION_FILTER_CONCURRENCY)

    async def evaluate(batch: list[str]) -> dict[str, float]:
        questions: dict[str, ClassifierQuestion] = {
            f"q_{candidate_id}": _question_for(candidate_id)
            for candidate_id in batch
        }
        async with semaphore:
            response = await model(state, questions)
        probabilities: dict[str, float] = {}
        for candidate_id in batch:
            answer = response.content.get(f"q_{candidate_id}")
            if not isinstance(answer, BinaryAnswer):
                raise ValueError("决策过滤答案类型无效")
            probabilities[candidate_id] = answer.probability
        return probabilities

    try:
        batch_results = await asyncio.gather(*(evaluate(batch) for batch in batches))
    except Exception as exc:
        _record_degraded(
            audit,
            scene=scene,
            exc=exc,
            space_id=space_id,
            session_id=session_id,
        )
        logger.warning(
            "kb.decision_filter_degraded reason=%s error_class=%s",
            degraded_reason(exc),
            type(exc).__name__,
        )
        return results
    probabilities: dict[str, float] = {}
    for partial in batch_results:
        probabilities.update(partial)
    scored = [
        (probabilities.get(f"c{index}", 0.0), -index, result)
        for index, result in enumerate(results, start=1)
    ]
    kept = [
        result
        for probability, _neg_index, result in sorted(
            scored, key=lambda item: (item[0], item[1]), reverse=True
        )
        if probability >= KB_DECISION_FILTER_THRESHOLD
    ]
    if not kept:
        return results
    return kept


class DecisionFilteringHandle:
    """官方 KnowledgeBase 句柄转发代理：覆写 search 做相关性过滤，不改官方中间件/工具。"""

    def __init__(
        self,
        inner: Any,
        model: ClassifierModelBase,
        *,
        audit: Any | None,
        space_id: str,
        session_id: str,
    ) -> None:
        object.__setattr__(self, "_inner", inner)
        object.__setattr__(self, "_decision_model", model)
        object.__setattr__(self, "_audit", audit)
        object.__setattr__(self, "_space_id", space_id)
        object.__setattr__(self, "_session_id", session_id)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._inner, name)

    async def search(
        self,
        queries: Any,
        top_k: int = 5,
        score_threshold: Any = None,
        **kwargs: Any,
    ) -> list[Any]:
        results = await self._inner.search(
            queries,
            top_k=top_k,
            score_threshold=score_threshold,
            **kwargs,
        )
        return await filter_results(
            _queries_text(queries),
            results,
            self._decision_model,
            audit=self._audit,
            space_id=self._space_id,
            session_id=self._session_id,
        )
