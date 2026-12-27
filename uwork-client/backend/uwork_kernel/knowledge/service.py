"""本地知识库服务（US-CLI-75/103/206/208；§8.19.2；ADR-033/038/040）：官方管理器/索引
worker 承载记录与索引，内核保留告知确认门、锁模型、端点调用、辅助轮、摘要与重建。
"""

from __future__ import annotations

import mimetypes
import shutil
from pathlib import Path
from typing import Any

from agentscope.app.rag.knowledge_base_manager import KnowledgeBaseNotFoundError

from uwork_kernel.knowledge.base import (
    KB_CONFIRM_REQUIRED,
    KB_DISCLOSURE_REQUIRED,
    KB_EMBEDDING_LOCKED,
    KB_EMBEDDING_UNAVAILABLE,
    KB_NOT_FOUND,
    KbError,
    KbMeta,
    require_disclosure,
    require_locked_embedding_available,
)
from uwork_kernel.knowledge.bindings import KbBindings
from uwork_kernel.knowledge.disclosure import build_disclosure
from uwork_kernel.knowledge.documents import KbDocuments
from uwork_kernel.knowledge.importer import (
    RAW_DIR,
    ImportFile,
    OfficialKbError,
    sanitize_filename,
)
from uwork_kernel.knowledge.metadata import KbMetadata
from uwork_kernel.knowledge.projection import (
    project_document,
    project_kb,
    project_uploaded_document,
    timestamp_of,
)
from uwork_kernel.knowledge.provisioning import KbProvisioner
from uwork_kernel.knowledge.store import KbLocalStore
from uwork_kernel.knowledge.summary import KbSummaryService

__all__ = [
    "KB_NOT_FOUND",
    "KB_EMBEDDING_LOCKED",
    "KB_EMBEDDING_UNAVAILABLE",
    "KB_CONFIRM_REQUIRED",
    "KB_DISCLOSURE_REQUIRED",
    "RAW_DIR",
    "ImportFile",
    "KbError",
    "KbMeta",
    "KbService",
    "require_disclosure",
]


class KbService:
    """账号级知识库编排（官方管理器/存储＋官方端点调用＋内核补齐件）。"""

    def __init__(
        self,
        *,
        account_id: str,
        account_dir: Path,
        official: Any,
        kb_api: Any,
        manager: Any,
        storage: Any,
        vector_store: Any,
        blob_store: Any,
        account_models: Any,
        aux_round: Any,
        space_id_of: Any,
        server_url: str = "",
        spaces_manager: Any = None,
    ) -> None:
        self._account_id = account_id
        self._account_dir = account_dir
        self._official = official
        self._kb_api = kb_api
        self._manager = manager
        self._storage = storage
        self._vector_store = vector_store
        self._blob_store = blob_store
        self._account_models = account_models
        self._aux_round = aux_round
        self._space_id_of = space_id_of
        self._server_url = server_url.rstrip("/")
        self.store = KbLocalStore(account_dir / "platform.db")
        self._summaries = KbSummaryService(
            account_id=account_id,
            storage=storage,
            local_store=self.store,
            blob_store=blob_store,
            kb_api=kb_api,
            account_models=account_models,
            aux_round=aux_round,
            space_id_of=space_id_of,
        )
        self._backfill_requested: set[str] = set()
        self.bindings = KbBindings(
            account_id=account_id,
            storage=storage,
            local_store=self.store,
            spaces_manager=spaces_manager,
        )
        self._provisioner = KbProvisioner(
            account_id=account_id,
            account_dir=account_dir,
            official=official,
            kb_api=kb_api,
            manager=manager,
            storage=storage,
            account_models=account_models,
            server_url=self._server_url,
        )
        self.documents = KbDocuments(
            account_id=account_id,
            kb_api=kb_api,
            storage=storage,
            blob_store=blob_store,
            manager=manager,
            local_store=self.store,
            on_documents_changed=self._on_documents_changed,
        )
        self.metadata = KbMetadata(
            account_id=account_id,
            kb_api=kb_api,
            storage=storage,
        )

    def _on_documents_changed(self, kb_id: str) -> None:
        self._summaries.schedule(kb_id)

    # —— 错误映射 ——

    @staticmethod
    def _api_error(exc: OfficialKbError) -> KbError:
        if exc.status_code == 404:
            return KbError(KB_NOT_FOUND, "知识库不存在或已删除")
        return KbError(KB_EMBEDDING_UNAVAILABLE, f"官方知识库调用失败（HTTP {exc.status_code}）")

    async def _require_record(self, kb_id: str) -> Any:
        record = await self._storage.get_knowledge_base(self._account_id, kb_id)
        if record is None:
            raise KbError(KB_NOT_FOUND, f"知识库不存在：{kb_id}")
        return record

    async def _ensure_embedding_available(self, record: Any) -> None:
        await require_locked_embedding_available(
            self._storage, self._account_id, self._account_models, record
        )

    # —— 建库 ——

    async def create_kb(self, name: str) -> KbMeta:
        return await self._provisioner.create_kb(name)

    # —— 清单与文档 ——

    async def list_kbs(self) -> list[dict[str, Any]]:
        try:
            views = await self._kb_api.list_knowledge_bases()
        except OfficialKbError as exc:
            raise self._api_error(exc) from exc
        records = {
            record.id
            for record in await self._storage.list_knowledge_bases(self._account_id)
        }
        return [
            project_kb(view)
            for view in views
            if str(view.get("id", "")) in records
        ]

    async def list_docs(
        self, kb_id: str, *, keyword: str | None = None
    ) -> list[dict[str, Any]]:
        try:
            rows = await self._kb_api.list_documents(kb_id, keywords=keyword)
        except OfficialKbError as exc:
            raise self._api_error(exc) from exc
        ordered = sorted(rows, key=lambda row: timestamp_of(row.get("created_at")))
        summaries = self.store.list_summaries(kb_id)
        docs = [
            project_document(row, summary=summaries.get(str(row.get("id", "")), ""))
            for row in ordered
        ]
        if any(doc["state"] == "ready" and not doc["summary"] for doc in docs):
            self._request_backfill(kb_id)
        return docs

    def _request_backfill(self, kb_id: str) -> None:
        # 库内缺摘要补齐：每库每进程至多从读路径触发一次（失败静默不反复重试）
        if kb_id in self._backfill_requested:
            return
        self._backfill_requested.add(kb_id)
        self._summaries.schedule(kb_id)

    # —— 导入（官方 worker 与状态机） ——

    async def cloud_embedding_disclosure(
        self, kb_id: str, files: list[ImportFile]
    ) -> dict[str, Any]:
        record = await self._require_record(kb_id)
        return await build_disclosure(record, self._account_models, len(files))

    async def import_docs(
        self,
        kb_id: str,
        files: list[ImportFile],
        confirmed_disclosure: bool,
    ) -> list[dict[str, Any]]:
        require_disclosure(confirmed_disclosure)
        record = await self._require_record(kb_id)
        await self._ensure_embedding_available(record)
        runs: list[dict[str, Any]] = []
        for file in files:
            clean = sanitize_filename(file.filename)
            content = Path(file.path).read_bytes()
            content_type = mimetypes.guess_type(clean)[0]
            try:
                body = await self._kb_api.upload_document(
                    kb_id, clean, content, content_type
                )
            except OfficialKbError as exc:
                raise self._api_error(exc) from exc
            runs.append(
                project_uploaded_document(
                    doc_id=str(body.get("document_id", "")),
                    filename=str(body.get("filename", clean)),
                    size=len(content),
                    content_type=content_type,
                    status=body.get("status", "pending"),
                )
            )
        if runs:
            # 全部库一律生成摘要与库简介（不按向量模型档位区分；失败静默不阻断导入）
            self._on_documents_changed(kb_id)
        return runs

    # —— 删除、摘要级联与重建 ——

    async def delete_kb(self, kb_id: str, confirm: bool) -> dict[str, Any]:
        if not confirm:
            raise KbError(KB_CONFIRM_REQUIRED, "删除知识库需二次确认")
        await self._require_record(kb_id)
        docs = await self._storage.list_knowledge_documents(self._account_id, kb_id)
        try:
            await self._kb_api.delete_knowledge_base(kb_id)
        except OfficialKbError as exc:
            raise self._api_error(exc) from exc
        self._summaries.cancel(kb_id)
        self.store.delete_kb_summaries(kb_id)
        self.store.delete_kb_bindings(kb_id)
        await self.bindings.clear_kb_from_sessions(kb_id)
        self._backfill_requested.discard(kb_id)
        shutil.rmtree(self._account_dir / "knowledge_bases" / kb_id, ignore_errors=True)
        return {"kb_id": kb_id, "removed_docs": len(docs)}

    async def _read_blob(self, blob_uri: str) -> bytes:
        chunks: list[bytes] = []
        async with self._blob_store.open(blob_uri) as handle:
            while True:
                chunk = await handle.read(1 << 20)
                if not chunk:
                    break
                chunks.append(chunk)
        return b"".join(chunks)

    async def rebuild_index(self, kb_id: str, confirm: bool) -> list[dict[str, Any]]:
        if not confirm:
            raise KbError(KB_CONFIRM_REQUIRED, "重建索引需确认（先停句柄）")
        record = await self._require_record(kb_id)
        await self._ensure_embedding_available(record)
        docs = await self._storage.list_knowledge_documents(self._account_id, kb_id)
        if not docs:
            return []
        staged: list[tuple[str, str | None, bytes]] = []
        for doc in docs:
            content = await self._read_blob(doc.data.blob_uri)
            staged.append((doc.data.filename, doc.data.content_type, content))
        collection = record.data.collection_name
        if await self._vector_store.has_collection(collection):
            await self._vector_store.delete_collection(collection)
        runs: list[dict[str, Any]] = []
        for filename, content_type, content in staged:
            try:
                body = await self._kb_api.upload_document(
                    kb_id, filename, content, content_type
                )
            except OfficialKbError as exc:
                raise self._api_error(exc) from exc
            runs.append(
                project_uploaded_document(
                    doc_id=str(body.get("document_id", "")),
                    filename=str(body.get("filename", filename)),
                    size=len(content),
                    content_type=content_type,
                    status=body.get("status", "pending"),
                )
            )
        for doc in docs:
            await self._storage.delete_knowledge_document(
                self._account_id, kb_id, doc.id
            )
            try:
                await self._blob_store.delete(doc.data.blob_uri)
            except Exception:
                pass  # 旧源文件清理为 best-effort；新源文件已落盘
        if runs:
            self._on_documents_changed(kb_id)
        return runs

    # —— 检索（轮外辅助轮归属） ——

    async def _search_with_round(
        self, kb_id: str, query: str, top_k: int, reply_id: str
    ) -> list[dict[str, Any]]:
        try:
            handle = await self._manager.resolve_knowledge(self._account_id, kb_id)
        except KnowledgeBaseNotFoundError as exc:
            raise KbError(
                KB_EMBEDDING_UNAVAILABLE,
                "建库锁定的嵌入模型不可用，不回落其他模型",
            ) from exc
        model = getattr(handle, "embedding_model", None)
        if model is not None and hasattr(model, "reply_hint"):
            model.reply_hint = reply_id
        results = await handle.search([query], top_k=top_k)
        return [
            {
                "document_id": result.document_id,
                "chunk_index": result.chunk.chunk_index,
                "source": result.chunk.source,
                "score": result.score,
                "text": getattr(result.chunk.content, "text", ""),
            }
            for result in results
        ]

    async def search(
        self, kb_id: str, query: str, top_k: int = 5
    ) -> list[dict[str, Any]]:
        record = await self._require_record(kb_id)
        await self._ensure_embedding_available(record)
        model_id = record.data.embedding_model_config.model
        async with self._aux_round.open(
            space_id=self._space_id_of(), model_id=model_id
        ) as reply_id:
            return await self._search_with_round(kb_id, query, top_k, reply_id)
