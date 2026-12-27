"""知识库官方承载基础设施（M7/M8；§8.19.2；ADR-033）。

- ``KbBlobStore``：官方 ``LocalBlobStore`` 子类，保持数据根布局
  ``knowledge_bases/<kb_id>/raw/<doc_id>``（官方键 ``kb/<kb_id>/<doc_id>``）。
- ``KbManager``：官方 ``CollectionPerKbManager`` 子类（一库一 collection），
  句柄供内核检索装配与官方索引 worker 使用；官方 ``ChatService``/
  ``RealtimeService`` 按会话 ``knowledge_config`` 自动挂接的路径被显式拒绝
  （内核检索中间件保留重排与失败显式化），索引 worker 的文档嵌入走辅助轮归属。
- ``KbRuntime``：账号级知识库装配产物（管理器/blob/解析器/分块器/检索工厂，
  绑定官方应用后提供 ``KbService``）。
"""

from __future__ import annotations

import contextvars
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from agentscope.app.rag.blob_store import LocalBlobStore
from agentscope.app.rag.knowledge_base_manager import (
    CollectionPerKbManager,
    KnowledgeBaseNotFoundError,
)
from agentscope.app.storage import KnowledgeBaseRecord
from agentscope.rag import ApproxTokenChunker, Chunk, ChunkerBase, KnowledgeBase, QdrantStore

from uwork_kernel.knowledge.importer import LOCAL_PARSERS, OfficialKbApi
from uwork_kernel.model import config as model_config
from uwork_kernel.model.catalog import ModelCatalogUnavailable
from uwork_kernel.model.config import AccountMemoryModels
from uwork_kernel.model.custom import configured_custom_models
from uwork_kernel.model.descriptor import platform_catalog_entry
from uwork_kernel.model.gateway import GATEWAY_CREDENTIAL_TYPE
from uwork_kernel.platform.errors import CodeMessageError
from uwork_kernel.turn.auxiliary import AuxiliaryRoundService

# 官方 IndexWorker 同任务内先取库记录再取句柄；该标记只放行索引 worker，
# 阻止官方 ChatService/RealtimeService 自动挂接 RAGMiddleware。
_INDEX_SCOPE: contextvars.ContextVar[bool] = contextvars.ContextVar(
    "uwork_kb_index_scope", default=False
)

logger = logging.getLogger("uwork_kernel.knowledge.base")


def log_session_read_degraded(exc: Exception) -> None:
    """会话挂库读取降级日志：只记异常类名与原因分类（零正文/路径）。"""
    if isinstance(exc, RuntimeError):
        reason = "storage_unavailable"
    elif isinstance(exc, TimeoutError):
        reason = "timeout"
    else:
        reason = "read_failed"
    logger.warning(
        "kb.session_read_degraded exception=%s reason=%s",
        type(exc).__name__,
        reason,
    )

SessionKbIdsOf = Callable[[str, str, str], Awaitable[list[str]]]
SpaceIdOf = Callable[[], str]

# 错误码（§8.19.4 唯一登记）
KB_NOT_FOUND = "KB_NOT_FOUND"
KB_EMBEDDING_LOCKED = "KB_EMBEDDING_LOCKED"
KB_EMBEDDING_UNAVAILABLE = "KB_EMBEDDING_UNAVAILABLE"
KB_CONFIRM_REQUIRED = "KB_CONFIRM_REQUIRED"


class KbError(CodeMessageError):
    """知识库域产品错误（code＋中文提示）。"""


@dataclass
class KbMeta:
    """建库结果投影（无密钥；配置以官方库记录为准）。"""

    kb_id: str
    name: str
    embedding_model: str
    dimensions: int
    collection: str
    created_at: float = 0.0
    description: str = ""


class KbBlobStore(LocalBlobStore):
    """官方本地 blob store：官方键 ``kb/<kb_id>/<doc_id>`` 映射到库内 ``raw/``。"""

    def _path_for(self, key: str) -> Path:
        parts = Path(key).parts
        if len(parts) == 3 and parts[0] == "kb":
            kb_id, doc_id = parts[1], parts[2]
            if kb_id in ("", ".", "..") or doc_id in ("", ".", ".."):
                raise ValueError(f"Invalid blob key: {key!r}")
            path = (self._root / kb_id / "raw" / doc_id).resolve()
            if self._root not in path.parents:
                raise ValueError(f"Blob key {key!r} escapes the root directory.")
            return path
        return super()._path_for(key)


def _require_local_embedding_available(cfg: Any) -> None:
    """本地档建库锁定校验：依赖在位、自定义登记仍启用且维度一致（不回落其他模型）。"""
    if not model_config.ollama_available():
        raise KbError(KB_EMBEDDING_UNAVAILABLE, "建库锁定的嵌入模型不可用（本地依赖缺失）")
    credential_id = str(cfg.credential_id)
    if not credential_id.startswith(model_config.LOCAL_EMBEDDING_CREDENTIAL_PREFIX):
        return
    row_id = credential_id.removeprefix(model_config.LOCAL_EMBEDDING_CREDENTIAL_PREFIX)
    accessor = configured_custom_models()
    row = None if accessor is None else accessor[0].get(row_id)
    if row is None or not row.enabled or row.purpose != "embedding":
        raise KbError(KB_EMBEDDING_UNAVAILABLE, "建库锁定的嵌入模型不可用（已停用或删除）")
    if row.dimensions != cfg.dimensions:
        raise KbError(KB_EMBEDDING_UNAVAILABLE, "建库锁定的嵌入模型不可用（维度不一致）")


async def require_locked_embedding_available(
    storage: Any, account_id: str, account_models: Any, record: Any
) -> None:
    """建库锁定嵌入模型仍可用（凭据存在；平台模型须在云端目录且可用；本地档须登记可用）。"""
    cfg = record.data.embedding_model_config
    credential = await storage.get_credential(account_id, cfg.credential_id)
    if credential is None:
        raise KbError(KB_EMBEDDING_UNAVAILABLE, "建库锁定的嵌入模型不可用（凭据缺失）")
    if cfg.type == model_config.OLLAMA_CREDENTIAL_TYPE:
        _require_local_embedding_available(cfg)
        return
    if cfg.type != GATEWAY_CREDENTIAL_TYPE:
        return
    try:
        rows = await account_models.read_models_catalog()
    except ModelCatalogUnavailable as exc:
        raise KbError(
            KB_EMBEDDING_UNAVAILABLE, f"建库锁定的嵌入模型不可用：{cfg.model}"
        ) from exc
    entry = platform_catalog_entry(rows, cfg.model)
    if (
        entry is None
        or not entry.is_available
        or entry.model_purpose != "embedding"
        or entry.billing_profile != "embedding_input"
    ):
        raise KbError(KB_EMBEDDING_UNAVAILABLE, f"建库锁定的嵌入模型不可用：{cfg.model}")


class IndexingKnowledgeBase(KnowledgeBase):
    """索引 worker 句柄：插入文档（嵌入调用）包在辅助轮归属内。"""

    def __init__(
        self,
        inner: KnowledgeBase,
        aux_round: Any,
        space_id_of: SpaceIdOf,
    ) -> None:
        super().__init__(
            name=inner.name,
            description=inner.description,
            embedding_model=inner.embedding_model,
            vector_store=inner.vector_store,
            collection=inner.collection,
            metadata_filter=inner.metadata_filter,
        )
        self._aux_round = aux_round
        self._space_id_of = space_id_of

    async def insert_document(
        self,
        chunks: list[Chunk],
        document_id: str | None = None,
        document_metadata: dict[str, Any] | None = None,
    ) -> str:
        model = self.embedding_model
        credential = getattr(model, "credential", None)
        if getattr(credential, "type", None) == model_config.OLLAMA_CREDENTIAL_TYPE:
            # 本地档本机直连：不收费、不建辅助轮
            return await super().insert_document(
                chunks, document_id=document_id, document_metadata=document_metadata
            )
        model_id = str(getattr(model, "model", ""))
        async with self._aux_round.open(
            space_id=self._space_id_of(), model_id=model_id
        ) as reply_id:
            if hasattr(model, "reply_hint"):
                model.reply_hint = reply_id
            return await super().insert_document(
                chunks, document_id=document_id, document_metadata=document_metadata
            )


class KbManager(CollectionPerKbManager):
    """官方一库一 collection 管理器子类：句柄门控＋索引辅助轮归属。"""

    def __init__(
        self,
        storage: Any,
        vector_store: Any,
        *,
        aux_round: Any,
        space_id_of: SpaceIdOf,
    ) -> None:
        super().__init__(storage, vector_store)
        self._aux_round = aux_round
        self._space_id_of = space_id_of

    async def get_knowledge_base(
        self, user_id: str, knowledge_base_id: str
    ) -> KnowledgeBaseRecord | None:
        # 官方 IndexWorker 的固定调用序列（先取库记录再取句柄）在此打标
        _INDEX_SCOPE.set(True)
        return await super().get_knowledge_base(user_id, knowledge_base_id)

    async def get_knowledge(
        self, user_id: str, knowledge_base_id: str
    ) -> KnowledgeBase:
        if not _INDEX_SCOPE.get():
            raise KnowledgeBaseNotFoundError(
                f"Knowledge base {knowledge_base_id!r} 的句柄仅由内核检索装配解析"
            )
        handle = await super().get_knowledge(user_id, knowledge_base_id)
        return IndexingKnowledgeBase(handle, self._aux_round, self._space_id_of)

    async def resolve_knowledge(
        self, user_id: str, knowledge_base_id: str
    ) -> KnowledgeBase:
        """内核检索装配与显式检索的句柄解析（不经官方自动挂接路径）。"""
        return await super().get_knowledge(user_id, knowledge_base_id)


def session_kb_ids_reader(storage: Any) -> SessionKbIdsOf:
    """官方会话配置字段 ``knowledge_config.knowledge_base_ids`` 读取器。

    存储未初始化或读取异常按本轮无挂接库降级（返回空，不回落全部库），
    不阻断整轮装配。
    """

    async def read(user_id: str, agent_id: str, session_id: str) -> list[str]:
        try:
            session = await storage.get_session(user_id, agent_id, session_id)
        except Exception as exc:
            log_session_read_degraded(exc)
            return []
        if session is None:
            return []
        config = session.config.knowledge_config
        return list(config.knowledge_base_ids) if config is not None else []

    return read


def space_id_provider(spaces_manager: Any, account_id: str) -> SpaceIdOf:
    """辅助轮真实空间标识：知识库为账号级，取本账号活跃空间，无空间时回落账号键。

    云端预检对个人主体只记录 space_id（组织空间才解析组织主体）；知识库账号级
    调用按个人账号计费，尚无本地空间的新账号仍需可建可导。
    """

    def resolve() -> str:
        spaces = spaces_manager.list_spaces()
        if spaces:
            return str(spaces[0].id)
        return account_id

    return resolve


class KbRuntime:
    """账号级知识库装配产物（官方管理器＋blob＋解析器＋检索工厂＋服务）。"""

    def __init__(
        self,
        *,
        account_id: str,
        account_dir: Path,
        storage: Any,
        vector_store: Any,
        blob_store: KbBlobStore,
        manager: KbManager,
        account_models: AccountMemoryModels,
        aux_round: Any,
        space_id_of: SpaceIdOf,
        platform_db: Path,
        server_url: str,
        spaces_manager: Any = None,
        hits_sink: Any = None,
    ) -> None:
        self.account_id = account_id
        self._account_dir = account_dir
        self._storage = storage
        self._vector_store = vector_store
        self._blob_store = blob_store
        self.manager = manager
        self._account_models = account_models
        self._aux_round = aux_round
        self._space_id_of = space_id_of
        self._server_url = server_url
        self._spaces_manager = spaces_manager
        self.parsers = list(LOCAL_PARSERS)
        self.chunkers: list[type[ChunkerBase]] = [ApproxTokenChunker]
        self.blob_store = blob_store
        self._service: Any = None
        from uwork_kernel.knowledge.availability import build_kb_ids_of
        from uwork_kernel.knowledge.decision_filter import DecisionAssistAudit
        from uwork_kernel.knowledge.rag import build_rag_middleware_factory
        from uwork_kernel.knowledge.store import KbLocalStore

        kb_ids_of = build_kb_ids_of(
            storage=storage,
            local_store=KbLocalStore(platform_db),
            workspace_space_status=(
                spaces_manager.workspace_space_status
                if spaces_manager is not None
                else None
            ),
        )
        self.rag_factory = build_rag_middleware_factory(
            manager,
            kb_ids_of,
            rerank_model_provider=self._account_models.resolve_platform_rerank_model,
            decision_model_provider=self._account_models,
            decision_audit=DecisionAssistAudit(platform_db),
            space_id_of=space_id_of,
            hits_sink=hits_sink,
        )

    def bind_app(self, app: Any, secret: bytes) -> None:
        from uwork_kernel.knowledge.service import KbService
        from uwork_kernel.transport.client import OfficialClient

        self._service = KbService(
            account_id=self.account_id,
            account_dir=self._account_dir,
            official=OfficialClient(app, self.account_id, secret=secret),
            kb_api=OfficialKbApi(app, self.account_id, secret=secret),
            manager=self.manager,
            storage=self._storage,
            vector_store=self._vector_store,
            blob_store=self._blob_store,
            account_models=self._account_models,
            aux_round=self._aux_round,
            space_id_of=self._space_id_of,
            server_url=self._server_url,
            spaces_manager=self._spaces_manager,
        )

    @property
    def service(self) -> Any:
        if self._service is None:
            raise RuntimeError("KbRuntime 尚未绑定应用")
        return self._service


def build_kb_runtime(
    *,
    account_id: str,
    account_dir: Path,
    storage: Any,
    server_url: str,
    auth_state: Any,
    billing: Any,
    pending: Any,
    coordinator: Any,
    platform_db: Path,
    spaces_manager: Any,
    hits_sink: Any = None,
) -> KbRuntime:
    """账号级知识库装配：官方管理器用一库一 collection，向量库与 raw 落账号目录。"""
    index_dir = account_dir / "knowledge_bases" / "index"
    index_dir.mkdir(parents=True, exist_ok=True)
    vector_store = QdrantStore(path=str(index_dir))
    blob_store = KbBlobStore(account_dir / "knowledge_bases")
    aux_round = AuxiliaryRoundService(
        billing=billing,
        pending=pending,
        coordinator=coordinator,
        db_path=platform_db,
    )
    space_id_of = space_id_provider(spaces_manager, account_id)
    manager = KbManager(
        storage, vector_store, aux_round=aux_round, space_id_of=space_id_of
    )
    account_models = AccountMemoryModels(server_url, auth_state=auth_state)
    return KbRuntime(
        account_id=account_id,
        account_dir=account_dir,
        storage=storage,
        vector_store=vector_store,
        blob_store=blob_store,
        manager=manager,
        account_models=account_models,
        aux_round=aux_round,
        space_id_of=space_id_of,
        platform_db=platform_db,
        server_url=server_url,
        spaces_manager=spaces_manager, hits_sink=hits_sink,
    )
