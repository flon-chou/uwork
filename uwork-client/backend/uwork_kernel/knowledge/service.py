"""本地知识库服务（US-CLI-75/103；§8.19.2；ADR-033）：官方管理器/索引
worker 承载记录与索引，内核保留告知确认门、锁模型、端点调用、辅助轮与重建。
"""

from __future__ import annotations

import mimetypes
import shutil
import time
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
    embedding_card_of,
    require_disclosure,
)
from uwork_kernel.knowledge.importer import (
    IMPORT_STATES,
    RAW_DIR,
    ImportFile,
    ImportRun,
    OfficialKbError,
    asdoc,
    index_status_of,
    run_of,
    sanitize_filename,
)
from uwork_kernel.model.config import (
    PLATFORM_CREDENTIAL_ID,
    VECTOR_MODEL_REQUIRED,
    ModelConfigUnavailable,
)
from uwork_kernel.model.custom_store import BYOK_MODEL_PREFIX
from uwork_kernel.model.gateway import GATEWAY_CREDENTIAL_TYPE
from uwork_kernel.transport.client import OfficialClientError

__all__ = [
    "KB_NOT_FOUND",
    "KB_EMBEDDING_LOCKED",
    "KB_EMBEDDING_UNAVAILABLE",
    "KB_CONFIRM_REQUIRED",
    "KB_DISCLOSURE_REQUIRED",
    "IMPORT_STATES",
    "RAW_DIR",
    "ImportFile",
    "ImportRun",
    "KbError",
    "KbMeta",
    "KbService",
    "asdoc",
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
        cfg = record.data.embedding_model_config
        credential = await self._storage.get_credential(self._account_id, cfg.credential_id)
        if credential is None:
            raise KbError(KB_EMBEDDING_UNAVAILABLE, "建库锁定的嵌入模型不可用（凭据缺失）")
        if cfg.type == GATEWAY_CREDENTIAL_TYPE and embedding_card_of(cfg.model) is None:
            raise KbError(KB_EMBEDDING_UNAVAILABLE, f"建库锁定的嵌入模型不可用：{cfg.model}")

    # —— 建库 ——

    async def _resolve_account_embedding_model(self) -> tuple[str, int]:
        if self._account_models is None:
            raise ModelConfigUnavailable(VECTOR_MODEL_REQUIRED, "账号级向量模型解析器未装配")
        try:
            defaults = await self._account_models.read_defaults()
        except Exception as exc:
            raise ModelConfigUnavailable(VECTOR_MODEL_REQUIRED, "账号级向量模型不可用") from exc
        model_id = (defaults.embedding_model_id or "").strip()
        if not model_id:
            raise ModelConfigUnavailable(VECTOR_MODEL_REQUIRED, "账号级向量模型未配置")
        if model_id.startswith(BYOK_MODEL_PREFIX):
            raise ModelConfigUnavailable(
                VECTOR_MODEL_REQUIRED, f"本地档向量模型尚未接入，不回落其他模型：{model_id}"
            )
        card = embedding_card_of(model_id)
        if card is None:
            raise ModelConfigUnavailable(VECTOR_MODEL_REQUIRED, f"缺少官方模型卡：{model_id}")
        policy = await self._manager.get_dimension_policy()
        if policy.filter_card(card) is None or not policy.accepts(card.dimensions):
            raise KbError(KB_EMBEDDING_LOCKED, "嵌入维度不符合官方维度策略")
        return model_id, int(card.dimensions)

    async def _ensure_platform_credential(self, model_id: str) -> str:
        config = {
            "type": GATEWAY_CREDENTIAL_TYPE,
            "credential_id": PLATFORM_CREDENTIAL_ID,
            "base_url": f"{self._server_url}/api/v1/model-gateway/v1",
            "model": model_id,
            "model_class": "",
            "parameters": {},
        }
        try:
            credential_id = await self._official.ensure_credential(config)
        except OfficialClientError as exc:
            raise KbError(KB_EMBEDDING_UNAVAILABLE, "平台向量模型凭据未就绪") from exc
        return str(credential_id)

    async def create_kb(self, name: str, description: str = "") -> KbMeta:
        clean = name.strip()
        if not clean:
            raise KbError(KB_NOT_FOUND, "库名不能为空")
        model_id, dimensions = await self._resolve_account_embedding_model()
        credential_id = await self._ensure_platform_credential(model_id)
        payload = {
            "name": clean,
            "description": description.strip(),
            "embedding_model_config": {
                "type": GATEWAY_CREDENTIAL_TYPE,
                "credential_id": credential_id,
                "model": model_id,
                "dimensions": dimensions,
                "parameters": {},
            },
            "chunker_config": {"type": "approx_token", "parameters": {}},
        }
        try:
            kb_id = await self._kb_api.create_knowledge_base(payload)
        except OfficialKbError as exc:
            raise self._api_error(exc) from exc
        (self._account_dir / "knowledge_bases" / kb_id / RAW_DIR).mkdir(parents=True, exist_ok=True)
        record = await self._storage.get_knowledge_base(self._account_id, kb_id)
        collection = record.data.collection_name if record is not None else f"kb_{kb_id}"
        return KbMeta(
            kb_id=kb_id,
            name=clean,
            embedding_model=model_id,
            dimensions=dimensions,
            collection=collection,
            created_at=time.time(),
            description=description.strip(),
        )

    # —— 清单 ——

    async def list_kbs(self) -> list[dict[str, Any]]:
        try:
            views = await self._kb_api.list_knowledge_bases()
        except OfficialKbError as exc:
            raise self._api_error(exc) from exc
        records = {
            record.id: record
            for record in await self._storage.list_knowledge_bases(self._account_id)
        }
        result: list[dict[str, Any]] = []
        for view in views:
            kb_id = str(view.get("id", ""))
            record = records.get(kb_id)
            if record is None:
                continue
            cfg = record.data.embedding_model_config
            source = "platform" if cfg.type == GATEWAY_CREDENTIAL_TYPE else "local"
            result.append(
                {
                    "kb_id": kb_id,
                    "name": str(view.get("name", record.data.name)),
                    "description": str(
                        view.get("description", record.data.description)
                    ),
                    "embedding_model": cfg.model,
                    "dimensions": cfg.dimensions,
                    "embedding_source": source,
                    "collection": record.data.collection_name,
                    "created_at": str(view.get("created_at", "")),
                    "doc_count": int(view.get("document_count") or 0),
                    "index_status": index_status_of(view.get("status_counts")),
                }
            )
        return result

    async def list_docs(self, kb_id: str) -> list[ImportRun]:
        try:
            rows = await self._kb_api.list_documents(kb_id)
        except OfficialKbError as exc:
            raise self._api_error(exc) from exc
        runs = sorted((run_of(row) for row in rows), key=lambda run: run.started_at)
        return runs

    # —— 导入（官方 worker 与状态机） ——

    async def cloud_embedding_disclosure(
        self, kb_id: str, files: list[ImportFile]
    ) -> dict[str, Any]:
        record = await self._require_record(kb_id)
        cfg = record.data.embedding_model_config
        if cfg.type != GATEWAY_CREDENTIAL_TYPE:
            return {
                "outbound": "本机直连，不外发",
                "target_service": f"本地嵌入模型（模型 {cfg.model}）",
                "cost": "本地档不收费",
                "file_count": len(files),
                "requires_confirmation": False,
            }
        return {
            "outbound": "文档分块文本片段与后续检索查询文本",
            "target_service": (
                f"云嵌入服务（模型 {cfg.model}，经模型网关）"
            ),
            "cost": "嵌入调用按 token 计费、独立计费项单列（经网关计量）",
            "file_count": len(files),
            "requires_confirmation": True,
        }

    async def import_docs(
        self,
        kb_id: str,
        files: list[ImportFile],
        confirmed_disclosure: bool,
    ) -> list[ImportRun]:
        require_disclosure(confirmed_disclosure)
        record = await self._require_record(kb_id)
        await self._ensure_embedding_available(record)
        runs: list[ImportRun] = []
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
                ImportRun(
                    doc_id=str(body.get("document_id", "")),
                    filename=str(body.get("filename", clean)),
                    status=str(body.get("status", "pending")),
                    started_at=time.time(),
                )
            )
        return runs

    # —— 删除与重建 ——

    async def delete_kb(self, kb_id: str, confirm: bool) -> dict[str, Any]:
        if not confirm:
            raise KbError(KB_CONFIRM_REQUIRED, "删除知识库需二次确认")
        record = await self._require_record(kb_id)
        docs = await self._storage.list_knowledge_documents(self._account_id, kb_id)
        try:
            await self._kb_api.delete_knowledge_base(kb_id)
        except OfficialKbError as exc:
            raise self._api_error(exc) from exc
        shutil.rmtree(self._account_dir / "knowledge_bases" / kb_id, ignore_errors=True)
        return {
            "kb_id": kb_id,
            "collection_dropped": record.data.collection_name,
            "removed_docs": len(docs),
            "detail": "已级联清理向量、记录与源文件",
        }

    async def _read_blob(self, blob_uri: str) -> bytes:
        chunks: list[bytes] = []
        async with self._blob_store.open(blob_uri) as handle:
            while True:
                chunk = await handle.read(1 << 20)
                if not chunk:
                    break
                chunks.append(chunk)
        return b"".join(chunks)

    async def rebuild_index(self, kb_id: str, confirm: bool) -> list[ImportRun]:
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
        runs: list[ImportRun] = []
        for filename, content_type, content in staged:
            try:
                body = await self._kb_api.upload_document(
                    kb_id, filename, content, content_type
                )
            except OfficialKbError as exc:
                raise self._api_error(exc) from exc
            runs.append(
                ImportRun(
                    doc_id=str(body.get("document_id", "")),
                    filename=str(body.get("filename", filename)),
                    status=str(body.get("status", "pending")),
                    started_at=time.time(),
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

