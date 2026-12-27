"""RAG 挂接（US-CLI-76；§8.12/§8.19.2；ADR-033）。

- 挂接点＝``extra_agent_middlewares``（与记忆中间件同点），每轮装配官方
  ``RAGMiddleware``；句柄来自官方知识库管理器（内核解析，不经官方自动挂接），
  挂接库范围读官方会话配置字段 ``knowledge_config.knowledge_base_ids``
  （跨重启持久化），检索范围仅挂接库（跨库不串负例必测）。
- **agentic 模式**（D-2 落定）：官方经 ``list_tools`` 暴露单一
  ``search_knowledge`` 工具——会话工具面板「知识库检索」工具行判据。
- 轮归属：``KbAttributionMiddleware`` 在每轮 REPLY_START（或续接轮官方
  ``state.reply_id``）把当前轮标识种入句柄嵌入模型的归属槽位（会话内检索
  归属当前轮）；轮外文档嵌入与显式检索经辅助轮归属（§8.19.1）。
- 检索失败显式化（A-5/S-7）：普通故障入流 ``retrieval_failed``（可重试、
  主流程不阻断）；耗尽/鉴权拒绝入流 ``retrieval_fatal``（US-CLI-46 停链）。
- rerank 默认关；开启时经 ``RecordingRerankModel`` 包装——失败保向量序并
  显式标注 ``rerank_failed``。
"""

from __future__ import annotations

import logging
from collections.abc import AsyncGenerator, Awaitable, Callable
from typing import Any, cast

from agentscope.app.rag.knowledge_base_manager import KnowledgeBaseNotFoundError
from agentscope.event import ToolResultEndEvent, ToolResultTextDeltaEvent
from agentscope.middleware import MiddlewareBase, RAGMiddleware
from agentscope.model import ChatModelBase

from uwork_kernel.knowledge.availability import KbIdsOf
from uwork_kernel.knowledge.base import log_session_read_degraded
from uwork_kernel.knowledge.retrieval_hits import (
    FATAL_MARKERS,
    RETRIEVAL_RETRYABLE,
    HitsCollector,
    ObservingKnowledgeBase,
    RetrievalHitsMiddleware,
)
from uwork_kernel.knowledge.service import KB_EMBEDDING_UNAVAILABLE, KbError

# agentic 模式（D-2 落定：工具行判据承载）
RAG_MODE_AGENTIC = "agentic"

# 续接轮不发 REPLY_START，沿用官方 AgentState 既有轮标识
_RESUME_EVENT_TYPES = frozenset({"USER_CONFIRM_RESULT", "EXTERNAL_EXECUTION_RESULT"})

logger = logging.getLogger("uwork_kernel.knowledge.rag")


class RetrievalMonitor:
    """检索失败记录（产品事件装配面；不阻断主流程）。"""

    def __init__(self) -> None:
        self.failures: list[dict[str, Any]] = []
        self.rerank_failures: list[dict[str, Any]] = []

    def record_failure(self, code: str, detail: str) -> None:
        self.failures.append({"code": code, "detail": detail})

    def record_rerank_failure(self, detail: str) -> None:
        self.rerank_failures.append({"detail": detail})


class RetrievalFailureMiddleware(MiddlewareBase):
    """回复侧显式化：观测检索工具结果，入流产品事件（不沿用记日志继续）。

    - 普通检索故障 → ``retrieval_failed``（附「重试检索」入口语义，
      retryable=true；主流程回复不阻断——事件只入流不取消）；
    - 耗尽/鉴权拒绝 → ``retrieval_fatal``（US-CLI-46 停链：客户端据此停止
      后续模型/工具调用，重试也须重新校验）；
    - rerank 失败 → ``rerank_failed``（保向量序并标注）。
    """

    def __init__(self, monitor: RetrievalMonitor) -> None:
        self._monitor = monitor
        # 工具结果文本按 tool_call_id 聚合（正文在 Delta 事件流，End 无 content）
        self._deltas: dict[str, list[str]] = {}

    async def on_reply(
        self,
        agent: Any,
        input_kwargs: dict[str, Any],
        next_handler: Callable[[], Any],
    ) -> Any:
        try:
            async for event in next_handler(**input_kwargs):
                if isinstance(event, ToolResultTextDeltaEvent):
                    self._deltas.setdefault(event.tool_call_id, []).append(event.delta)
                yield event
                if isinstance(event, ToolResultEndEvent):
                    for product_event in self._events_for(event):
                        yield product_event
            for product_event in self._flush_rerank():
                yield product_event
        finally:
            # 每轮收口清理，避免共享 monitor 随轮数只增不清
            self._monitor.failures.clear()
            self._monitor.rerank_failures.clear()

    def _events_for(self, event: ToolResultEndEvent) -> list[Any]:
        from agentscope.event import CustomEvent

        text = "".join(self._deltas.pop(event.tool_call_id, []))
        if "Search failed" not in text and "No relevant content" not in text:
            return []
        fatal = next(
            (code for marker, code in FATAL_MARKERS.items() if marker in text),
            None,
        )
        detail = text.replace("Search failed:", "").strip()
        if fatal is not None:
            self._monitor.record_failure(fatal, detail)
            return [
                CustomEvent(
                    name="retrieval_fatal",
                    value={
                        "code": fatal,
                        "detail": "余额/额度耗尽或鉴权拒绝：已停止后续调用（重试须重新校验）",
                        "retryable": False,
                    },
                )
            ]
        self._monitor.record_failure(RETRIEVAL_RETRYABLE, detail)
        return [
            CustomEvent(
                name="retrieval_failed",
                value={
                    "code": RETRIEVAL_RETRYABLE,
                    "detail": f"知识库检索失败：{detail}",
                    "retryable": True,
                },
            )
        ]

    def _flush_rerank(self) -> list[Any]:
        from agentscope.event import CustomEvent

        events = [
            CustomEvent(
                name="rerank_failed",
                value={
                    "detail": "重排失败：已保留向量序结果并标注（best-effort 口径）",
                },
            )
            for _ in self._monitor.rerank_failures
        ]
        self._monitor.rerank_failures.clear()
        return events


class RecordingRerankModel(ChatModelBase):
    """rerank 包装（ChatModelBase 代理面）：失败记录＋显式标注。

    官方 rerank 为 best-effort——失败保向量序；本包装只补「记录＋
    ``rerank_failed`` 产品事件」层，不改变回退行为。
    """

    def __init__(self, inner: ChatModelBase, monitor: RetrievalMonitor) -> None:
        # 代理形态：不复制内部状态，全部属性访问转发内层实例
        object.__setattr__(self, "_inner", inner)
        object.__setattr__(self, "_monitor", monitor)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._inner, name)

    async def __call__(self, *args: Any, **kwargs: Any) -> Any:
        try:
            return await self._inner(*args, **kwargs)
        except Exception as exc:
            self._monitor.record_rerank_failure(f"{type(exc).__name__}: {exc}")
            raise

    async def _call_api(self, *args: Any, **kwargs: Any) -> Any:
        return await self._inner._call_api(*args, **kwargs)


class KbAttributionMiddleware(MiddlewareBase):
    """会话内检索轮归属：每轮把 reply_id 种入挂接库句柄的嵌入模型与重排/决策模型。"""

    def __init__(
        self,
        handles: list[Any],
        rerank_model: Any = None,
        decision_model: Any = None,
    ) -> None:
        self._handles = handles
        self._rerank_model = rerank_model
        self._decision_model = decision_model

    def _seed(self, reply_id: str) -> None:
        for handle in self._handles:
            model = getattr(handle, "embedding_model", None)
            if model is not None and hasattr(model, "reply_hint"):
                model.reply_hint = reply_id
        if self._rerank_model is not None and hasattr(self._rerank_model, "reply_hint"):
            self._rerank_model.reply_hint = reply_id
        if self._decision_model is not None and hasattr(self._decision_model, "reply_hint"):
            self._decision_model.reply_hint = reply_id

    async def on_reply(
        self,
        agent: Any,
        input_kwargs: dict[str, Any],
        next_handler: Callable[..., Any],
    ) -> AsyncGenerator[Any, None]:
        inputs = input_kwargs.get("inputs")
        if str(getattr(inputs, "type", "") or "") in _RESUME_EVENT_TYPES:
            reply_id = str(
                getattr(getattr(agent, "state", None), "reply_id", "") or ""
            )
            if reply_id:
                self._seed(reply_id)
        async for event in next_handler(**input_kwargs):
            if str(getattr(event, "type", "") or "") == "REPLY_START":
                reply_id = str(getattr(event, "reply_id", "") or "")
                if reply_id:
                    self._seed(reply_id)
            yield event


async def resolve_platform_rerank_model(
    rerank_model_provider: Any, monitor: RetrievalMonitor
) -> ChatModelBase | None:
    """解析平台默认重排模型：未配置返回 None；不可用/目录不可达记录 rerank_failed 原因后关闭。"""
    resolver = getattr(
        rerank_model_provider, "resolve_platform_rerank_model", rerank_model_provider
    )
    try:
        return cast(ChatModelBase | None, await resolver())
    except Exception as exc:
        reason = getattr(exc, "reason", None) or type(exc).__name__
        monitor.record_rerank_failure(f"{reason}: {exc}")
        logger.warning(
            "kb.rerank_unavailable reason=%s error_class=%s",
            reason,
            type(exc).__name__,
        )
        return None


def _requires_outbound_disclosure(model: Any) -> bool:
    """平台决策模型经网关外发需既有告知确认；自定义决策模型本机直连不外发。"""
    from uwork_kernel.model.gateway_decision import GatewayDecisionClassifierModel

    return isinstance(model, GatewayDecisionClassifierModel)


def _embedding_disclosure_confirmed(handle: Any) -> bool:
    """库锁定平台嵌入模型时导入已确认查询＋片段外发；本地档库未确认平台外发。"""
    from uwork_kernel.model.gateway import GATEWAY_CREDENTIAL_TYPE

    embedding = getattr(handle, "embedding_model", None)
    credential = getattr(embedding, "credential", None)
    credential_type = getattr(credential, "type", None)
    if credential_type is None and isinstance(credential, dict):
        credential_type = credential.get("type")
    return credential_type == GATEWAY_CREDENTIAL_TYPE


def build_rag_middleware_factory(
    manager: Any,
    kb_ids_of: KbIdsOf,
    monitor: RetrievalMonitor | None = None,
    rerank_model_of: Callable[[], ChatModelBase | None] | None = None,
    rerank_model_provider: Callable[[], Awaitable[ChatModelBase | None]] | None = None,
    decision_model_provider: Any = None,
    decision_audit: Any = None,
    space_id_of: Callable[[], str] | None = None,
    hits_sink: Callable[[str, list[dict[str, Any]]], Awaitable[None]] | None = None,
) -> Callable[..., Awaitable[list[MiddlewareBase]]]:
    """RAG 工厂（agentic 模式；平台默认重排模型驱动检索，未配置时关闭）。

    可用库范围来自 ``kb_ids_of``（空间绑定 ∪ 会话挂接，按库去重）；句柄经官方
    管理器内核解析（``resolve_knowledge``），跨库不串。句柄解析失败显式
    报 ``KB_EMBEDDING_UNAVAILABLE``，不静默回退其他模型/其他库。
    """
    monitor = monitor or RetrievalMonitor()
    async def factory(
        user_id: str, agent_id: str, session_id: str, workspace: Any = None
    ) -> list[MiddlewareBase]:
        collector = HitsCollector()
        failure_middleware = RetrievalFailureMiddleware(monitor)
        try:
            kb_ids = await kb_ids_of(user_id, agent_id, session_id, workspace)
        except Exception as exc:
            log_session_read_degraded(exc)
            kb_ids = []
        if not kb_ids:
            return [failure_middleware]
        handles: list[Any] = []
        for kb_id in kb_ids:
            try:
                handle = await manager.resolve_knowledge(user_id, kb_id)
            except KnowledgeBaseNotFoundError as exc:
                raise KbError(
                    KB_EMBEDDING_UNAVAILABLE,
                    f"知识库不可用（不存在或锁定嵌入模型不可用）：{kb_id}",
                ) from exc
            except KbError:
                raise
            except Exception as exc:  # 构造失败（如网关令牌缺失）统一显式映射，不原样穿透轮装配
                logger.debug(
                    "kb.resolve_unavailable kb_id=%s error_class=%s", kb_id, type(exc).__name__
                )
                raise KbError(
                    KB_EMBEDDING_UNAVAILABLE, f"知识库不可用：{kb_id}"
                ) from exc
            handles.append(handle)
        decision_model: Any = None
        if decision_model_provider is not None:
            resolver = getattr(
                decision_model_provider, "resolve_decision_model", decision_model_provider
            )
            try:
                decision_model = await resolver()
            except Exception as exc:
                from uwork_kernel.knowledge import decision_filter

                decision_filter._record_degraded(
                    decision_audit,
                    scene=decision_filter.SCENE_KB_RETRIEVAL_FILTER,
                    exc=exc,
                    space_id=space_id_of() if space_id_of is not None else "",
                    session_id=session_id,
                )
                logger.warning(
                    "kb.decision_filter_unavailable reason=%s error_class=%s",
                    decision_filter.degraded_reason(exc),
                    type(exc).__name__,
                )
                decision_model = None
        base_handles = list(handles)
        observed = [
            ObservingKnowledgeBase(
                handle,
                kb_id=kb_id,
                kb_name=str(getattr(handle, "name", "") or kb_id),
                collector=collector,
            )
            for handle, kb_id in zip(base_handles, kb_ids, strict=True)
        ]
        handles = observed
        if decision_model is not None:
            from uwork_kernel.knowledge.decision_filter import DecisionFilteringHandle

            space_id = space_id_of() if space_id_of is not None else ""
            wrapped: list[Any] = []
            for base, handle in zip(base_handles, observed, strict=True):
                if (
                    _requires_outbound_disclosure(decision_model)
                    and not _embedding_disclosure_confirmed(base)
                ):
                    wrapped.append(handle)
                    continue
                wrapped.append(
                    DecisionFilteringHandle(
                        handle,
                        decision_model,
                        audit=decision_audit,
                        space_id=space_id,
                        session_id=session_id,
                    )
                )
            handles = wrapped
        rerank: ChatModelBase | None = None
        if rerank_model_of is not None:
            try:
                rerank = rerank_model_of()
            except Exception as exc:
                monitor.record_rerank_failure(f"{type(exc).__name__}: {exc}")
                logger.warning(
                    "kb.rerank_unavailable reason=provider_error error_class=%s",
                    type(exc).__name__,
                )
                rerank = None
        elif rerank_model_provider is not None:
            rerank = await resolve_platform_rerank_model(rerank_model_provider, monitor)
        middlewares = [
            failure_middleware,
            RetrievalHitsMiddleware(collector, on_hits=hits_sink),
            KbAttributionMiddleware(handles, rerank, decision_model),
        ]
        rag = RAGMiddleware(
            knowledge_bases=cast(Any, handles),
            parameters=RAGMiddleware.Parameters(mode="agentic", top_k=5),
            rerank_model=(
                RecordingRerankModel(rerank, monitor) if rerank is not None else None
            ),
        )
        return [*middlewares, rag]

    return factory
