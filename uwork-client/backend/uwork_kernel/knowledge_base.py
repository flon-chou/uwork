"""知识库句柄注册表（T-c07；US-CLI-75；§8.12）。

KB 句柄单例注册表（同 §8.7 记忆注册表模式）：``registry[kb_id]=(句柄,
引用计数)``，禁每轮新建；Qdrant ``path`` 单实例（全账号共用
``knowledge_bases/index/``、每库一 collection，裁定 R-E）；切账号关闭全部
句柄；重建/删索引前先停句柄（§1.7 操作影响矩阵）。

嵌入模型建库锁定（Q-7：云嵌入唯一档，经模型网关）——``embedding_factory``
由装配方注入（产品形态＝网关凭证构造 ``OpenAIEmbeddingModel``；测试注入
假嵌入），注册表不持凭证（manifest 无密钥红线）。
"""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

from agentscope.embedding import EmbeddingModelBase
from agentscope.rag import KnowledgeBase, QdrantStore


class KnowledgeBaseRegistry:
    """官方 ``KnowledgeBase`` 句柄的账号级单例注册表。"""

    def __init__(
        self,
        index_dir: Path,
        embedding_factory: Callable[[str, int], EmbeddingModelBase[Any]],
    ) -> None:
        self._index_dir = index_dir
        self._embedding_factory = embedding_factory
        self._store: QdrantStore | None = None
        self._handles: dict[str, tuple[KnowledgeBase, int]] = {}

    @property
    def index_dir(self) -> Path:
        return self._index_dir

    async def _ensure_store(self) -> QdrantStore:
        """Qdrant path 单实例：懒建一次，全库共用（每库一 collection）。"""
        if self._store is None:
            self._index_dir.mkdir(parents=True, exist_ok=True)
            store = QdrantStore(path=str(self._index_dir))
            await store.__aenter__()
            self._store = store
        return self._store

    async def acquire(
        self,
        kb_id: str,
        name: str,
        description: str,
        collection: str,
        embedding_model_id: str,
        dimensions: int,
    ) -> KnowledgeBase:
        """取句柄（存在即复用＋引用计数；不存在经官方构造装配）。"""
        entry = self._handles.get(kb_id)
        if entry is not None:
            self._handles[kb_id] = (entry[0], entry[1] + 1)
            return entry[0]
        store = await self._ensure_store()
        embedding = self._embedding_factory(embedding_model_id, dimensions)
        handle = KnowledgeBase(
            name=name,
            description=description,
            embedding_model=embedding,
            vector_store=store,
            collection=collection,
        )
        self._handles[kb_id] = (handle, 1)
        return handle

    def release(self, kb_id: str) -> None:
        entry = self._handles.get(kb_id)
        if entry is None:
            return
        handle, count = entry
        if count <= 1:
            del self._handles[kb_id]
        else:
            self._handles[kb_id] = (handle, count - 1)

    async def stop_handle(self, kb_id: str) -> None:
        """停句柄（重建/删索引前；引用计数清零后移除）。"""
        self._handles.pop(kb_id, None)

    def handle_of(self, kb_id: str) -> KnowledgeBase | None:
        entry = self._handles.get(kb_id)
        return entry[0] if entry else None

    async def close_all(self) -> None:
        """切账号/关停：关全部句柄并退出 Qdrant 单实例。"""
        self._handles.clear()
        if self._store is not None:
            await self._store.__aexit__(None, None, None)
            self._store = None

    def snapshot(self) -> dict[str, dict[str, Any]]:
        """注册表视图（治理信息：句柄数与引用计数）。"""
        return {
            kb_id: {"collection": handle.collection, "refs": count}
            for kb_id, (handle, count) in self._handles.items()
        }


def default_embedding_factory(
    _model_id: str, _dimensions: int
) -> EmbeddingModelBase[Any]:
    """产品默认：云嵌入经模型网关（凭证由装配方注入；本工厂仅占位报错）。"""
    raise ValueError(
        "云嵌入实例须经模型网关凭证构造（主进程注入），未配置时不建索引"
    )
