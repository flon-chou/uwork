"""RAG 挂接（T-c08；US-CLI-76；§8.12；P-10c 核证落定：agentic 模式）。

- 挂接点＝``extra_agent_middlewares``（与记忆中间件同点，§8.7/§8.12 先例），
  每轮装配官方 ``RAGMiddleware``；句柄经 ``KnowledgeBaseRegistry`` 单例复用
  （禁每轮新建），检索范围仅挂接库（跨库不串负例必测）。
- **agentic 模式**（D-2 落定 2026-11-23）：官方经 ``list_tools`` 暴露单一
  ``search_knowledge`` 工具——会话工具面板「知识库检索」工具行的判据承载
  （US-CLI-76）；static 每轮自动注入非判据要求，不采用。
- 检索失败显式化（A-5/S-7）：官方 static 模式失败＝记日志继续，本平台在
  回复侧暴露＋「重试检索」入口——``RetrievalFailureMiddleware`` 观测工具
  结果事件，普通检索故障入流 ``retrieval_failed`` 产品事件（可重试、主流程
  不阻断）；耗尽/鉴权拒绝为消费硬边界（US-CLI-46 停链），入流
  ``retrieval_fatal`` 事件（fatal 标记，后续模型/工具调用由客户端停链）。
- rerank 默认关（R-F）；开启时 rerank 模型经 ``RecordingRerankModel`` 包装
  ——失败保向量序（官方 best-effort 口径）并显式标注 ``rerank_failed``。
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

from agentscope.event import ToolResultEndEvent, ToolResultTextDeltaEvent
from agentscope.middleware import MiddlewareBase, RAGMiddleware
from agentscope.model import ChatModelBase

# 检索失败分型（US-CLI-46 停链 vs 普通故障）
RETRIEVAL_RETRYABLE = "retryable"
RETRIEVAL_FATAL_QUOTA = "quota_exhausted"
RETRIEVAL_FATAL_AUTH = "auth_rejected"

_FATAL_MARKERS = {
    "[FATAL:QUOTA]": RETRIEVAL_FATAL_QUOTA,
    "[FATAL:AUTH]": RETRIEVAL_FATAL_AUTH,
}

# agentic 模式（D-2 落定 2026-11-23：工具行判据承载；官方 Parameters 的
# Literal["static","agentic"]——装配处以字面量注入避免宽化）
RAG_MODE_AGENTIC = "agentic"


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
        async for event in next_handler():
            if isinstance(event, ToolResultTextDeltaEvent):
                self._deltas.setdefault(event.tool_call_id, []).append(event.delta)
            yield event
            if isinstance(event, ToolResultEndEvent):
                for product_event in self._events_for(event):
                    yield product_event
        for product_event in self._flush_rerank():
            yield product_event

    def _events_for(self, event: ToolResultEndEvent) -> list[Any]:
        from agentscope.event import CustomEvent

        text = "\n".join(self._deltas.pop(event.tool_call_id, []))
        if "Search failed" not in text and "No relevant content" not in text:
            return []
        fatal = next(
            (code for marker, code in _FATAL_MARKERS.items() if marker in text),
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


class SessionKbAttachments:
    """会话→挂接库清单（内存态；挂接端点/界面接线由统筹落，§8.13 面）。"""

    def __init__(self) -> None:
        self._by_session: dict[str, list[str]] = {}

    def attach(self, session_id: str, kb_ids: list[str]) -> None:
        self._by_session[session_id] = list(kb_ids)

    def detach(self, session_id: str) -> None:
        self._by_session.pop(session_id, None)

    def of(self, session_id: str) -> list[str]:
        return list(self._by_session.get(session_id, []))


def build_rag_middleware_factory(
    registry: Any,
    meta_of: Callable[[str], dict[str, Any]],
    attachments: SessionKbAttachments,
    monitor: RetrievalMonitor | None = None,
    rerank_model_of: Callable[[], ChatModelBase | None] | None = None,
) -> Callable[[str, str, str], Awaitable[list[MiddlewareBase]]]:
    """RAG 工厂（agentic 模式；rerank 默认关——provider 为 None 即不开启）。

    ``meta_of(kb_id)`` 供给 name/collection/embedding_model/dimensions
    （kb_service manifest 视图）；``attachments.of(session_id)`` 决定挂接库
    （跨库不串：仅装配挂接库句柄）。
    """
    monitor = monitor or RetrievalMonitor()

    async def factory(
        user_id: str, agent_id: str, session_id: str
    ) -> list[MiddlewareBase]:
        middlewares: list[MiddlewareBase] = [RetrievalFailureMiddleware(monitor)]
        kb_ids = attachments.of(session_id)
        if not kb_ids:
            return middlewares
        handles = []
        for kb_id in kb_ids:
            meta = meta_of(kb_id)
            handle = await registry.acquire(
                kb_id,
                name=meta["name"],
                description=f"本地知识库 {meta['name']}",
                collection=meta["collection"],
                embedding_model_id=meta["embedding_model"],
                dimensions=meta["dimensions"],
            )
            handles.append(handle)
        rerank = rerank_model_of() if rerank_model_of is not None else None
        rag = RAGMiddleware(
            knowledge_bases=handles,
            parameters=RAGMiddleware.Parameters(
                mode="agentic",  # D-2 落定：工具行判据承载（P-10c）
                top_k=5,
            ),
            rerank_model=(
                RecordingRerankModel(rerank, monitor) if rerank is not None else None
            ),
        )
        return [*middlewares, rag]

    return factory
