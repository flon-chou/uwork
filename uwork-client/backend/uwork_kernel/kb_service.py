"""本地知识库服务（T-c07；US-CLI-75；§8.12；Q-7 已裁：云嵌入唯一档）。

- ``create_kb``：一库一目录 ``accounts/<account_id>/knowledge_bases/<kb_id>/
  {raw/, manifest.json}``；Qdrant path 单实例每库一 collection（共用
  ``knowledge_bases/index/``）；manifest 只存库名/嵌入模型/collection/
  chunker/维度/schema_version（无密钥）；嵌入模型建库锁定不可改（换模型＝
  新建库，UI 明示）。
- ``import_docs``：确认 ``cloud_embedding_disclosure`` 后派发导入（H-1：b64
  物化时点在告知确认之后）；状态机由 kb_import.ImportPipeline 承载（单文件
  上限拆分，随泳道 c）——本模块重导出其公共面保持既有接口不变。
- ``delete_kb``：级联清理（向量＋记录＋源文件），二次确认；rebuild 重建派生态。
"""

from __future__ import annotations

import inspect
import json
import secrets
import shutil
import time
from collections.abc import Callable
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, cast

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from uwork_kernel.errors import CodeMessageError
from uwork_kernel.kb_import import (
    DOCS_FILE,
    IMPORT_STATES,
    LOCAL_PARSERS,
    RAW_DIR,
    ImportFile,
    ImportPipeline,
    ImportRun,
    ImportTarget,
    asdoc,
    index_status_of,
    materialize_b64,
    raw_files_of,
    read_docs,
    write_docs,
)
from uwork_kernel.knowledge_base import (
    KnowledgeBaseRegistry,
)
from uwork_kernel.knowledge_base import (
    default_embedding_factory as default_embedding_factory,
)

__all__ = [
    "KB_NOT_FOUND", "KB_EMBEDDING_LOCKED", "KB_CONFIRM_REQUIRED",
    "KB_DISCLOSURE_REQUIRED", "IMPORT_STATES", "LOCAL_PARSERS", "RAW_DIR", "DOCS_FILE",
    "ImportFile", "ImportRun", "KbError", "KbMeta", "KbService", "asdoc",
    "build_kb_router", "default_embedding_factory",
]

# 错误码（本模块登记；§8.12 语义）
KB_NOT_FOUND = "KB_NOT_FOUND"
KB_EMBEDDING_LOCKED = "KB_EMBEDDING_LOCKED"
KB_CONFIRM_REQUIRED = "KB_CONFIRM_REQUIRED"
KB_DISCLOSURE_REQUIRED = "KB_DISCLOSURE_REQUIRED"


def require_disclosure(confirmed: bool) -> None:
    """云嵌入告知确认门（H-1：b64 物化前先过门，未确认零落盘）。"""
    if confirmed:
        return
    raise KbError(KB_DISCLOSURE_REQUIRED,
                  "云嵌入告知未确认：须先确认外发片段/目标服务/费用（US-CLI-75）")

MANIFEST_SCHEMA_VERSION = 1
KB_ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567"
KB_ID_LENGTH = 12
MANIFEST_FILE = "manifest.json"


class KbError(CodeMessageError):
    """知识库域产品错误（code＋中文提示）。"""


@dataclass
class KbMeta:
    """manifest.json 载体（无密钥红线：只存建库配置）。"""

    kb_id: str
    name: str
    embedding_model: str
    dimensions: int
    collection: str
    chunker: str = "approx_token"
    schema_version: int = MANIFEST_SCHEMA_VERSION
    created_at: float = 0.0


def _new_kb_id() -> str:
    return "".join(secrets.choice(KB_ID_ALPHABET) for _ in range(KB_ID_LENGTH))


class KbService:
    """账号级知识库编排（一库一目录；句柄经注册表单例复用）。"""

    def __init__(
        self,
        account_dir: Path,
        registry: KnowledgeBaseRegistry,
    ) -> None:
        self._root = account_dir / "knowledge_bases"
        self._registry = registry
        self._pipeline = ImportPipeline(
            registry,
            kb_dir_of=self._kb_dir,
            read_docs=lambda kb_id: read_docs(self._kb_dir(kb_id)),
            write_docs=write_docs,
        )  # 状态机持久化与句柄获取下沉 kb_import

    # —— 建库 ——

    def create_kb(
        self, name: str, embedding_model: str, dimensions: int
    ) -> KbMeta:
        """建库（锁嵌入模型：维度建库即定，换模型＝新建库）。"""
        clean = name.strip()
        if not clean:
            raise KbError(KB_NOT_FOUND, "库名不能为空")
        if dimensions <= 0:
            raise KbError(
                KB_EMBEDDING_LOCKED, "嵌入维度必须为正（建库即锁定）"
            )
        kb_id = _new_kb_id()
        kb_dir = self._root / kb_id
        (kb_dir / RAW_DIR).mkdir(parents=True, exist_ok=True)
        meta = KbMeta(
            kb_id=kb_id, name=clean, embedding_model=embedding_model,
            dimensions=dimensions, collection=f"kb_{kb_id}", created_at=time.time(),
        )
        self._write_manifest(kb_dir, meta)
        write_docs(kb_dir, {})
        return meta

    def _kb_dir(self, kb_id: str) -> Path:
        kb_dir = self._root / kb_id
        if not (kb_dir / MANIFEST_FILE).exists():
            raise KbError(KB_NOT_FOUND, f"知识库不存在：{kb_id}")
        return kb_dir

    def _target(self, kb_id: str) -> ImportTarget:
        meta = self._read_manifest(kb_id)
        return ImportTarget(
            kb_id=kb_id, name=meta.name, collection=meta.collection,
            embedding_model=meta.embedding_model, dimensions=meta.dimensions,
        )

    def _read_manifest(self, kb_id: str) -> KbMeta:
        data = json.loads(
            (self._kb_dir(kb_id) / MANIFEST_FILE).read_text(encoding="utf-8")
        )
        return KbMeta(**data)

    def _write_manifest(self, kb_dir: Path, meta: KbMeta) -> None:
        payload = asdict(meta)
        text = json.dumps(payload, ensure_ascii=False, indent=1)
        (kb_dir / MANIFEST_FILE).write_text(text, encoding="utf-8")

    # —— 清单 ——

    def list_kbs(self) -> list[dict[str, Any]]:
        """库卡片视图（名称/文档数/嵌入模型/索引状态）。"""
        if not self._root.exists():
            return []
        views = []
        for kb_dir in sorted(self._root.iterdir()):
            manifest = kb_dir / MANIFEST_FILE
            if not manifest.exists():
                continue
            meta = KbMeta(**json.loads(manifest.read_text(encoding="utf-8")))
            docs_path = kb_dir / DOCS_FILE
            docs: dict[str, Any] = {}
            if docs_path.exists():
                docs = json.loads(docs_path.read_text(encoding="utf-8"))
            index_status = index_status_of(docs)
            views.append(
                {
                    **asdict(meta),
                    "doc_count": len(docs),
                    "index_status": index_status,
                }
            )
        return views

    def list_docs(self, kb_id: str) -> list[ImportRun]:
        return sorted(
            read_docs(self._kb_dir(kb_id)).values(), key=lambda run: run.started_at
        )

    # —— 导入（官方管线状态机）——

    def cloud_embedding_disclosure(
        self, kb_id: str, files: list[ImportFile]
    ) -> dict[str, Any]:
        """云嵌入告知（US-CLI-75：分别明示外发片段/目标服务/费用口径）。"""
        return self._pipeline.disclosure(self._target(kb_id), files)

    async def import_docs(
        self,
        kb_id: str,
        files: list[ImportFile],
        confirmed_disclosure: bool,
    ) -> list[ImportRun]:
        """异步导入：派发管线（不阻塞调用方）；失败显式 error。"""
        require_disclosure(confirmed_disclosure)
        runs = self._pipeline.stage(kb_id, files)
        self._pipeline.spawn(self._target(kb_id), runs)
        return runs

    # —— 删除与重建 ——

    async def delete_kb(self, kb_id: str, confirm: bool) -> dict[str, Any]:
        """删库级联（向量＋记录＋源文件）；二次确认强制。"""
        if not confirm:
            raise KbError(KB_CONFIRM_REQUIRED, "删除知识库需二次确认")
        kb_dir = self._kb_dir(kb_id)
        meta = self._read_manifest(kb_id)
        removed_docs = len(read_docs(self._kb_dir(kb_id)))
        # 向量半边：停句柄后清 collection（级联清理第一层）
        await self.drop_collection(kb_id)
        shutil.rmtree(kb_dir)
        return {
            "kb_id": kb_id, "collection_dropped": meta.collection,
            "removed_docs": removed_docs,
            "detail": "已级联清理向量、记录与源文件",
        }

    async def drop_collection(self, kb_id: str) -> None:
        """向量清理（删库/重建的向量半边；停句柄后）。"""
        meta = self._read_manifest(kb_id)
        await self._registry.stop_handle(kb_id)
        store = await self._registry._ensure_store()
        if await store.has_collection(meta.collection):
            await store.delete_collection(meta.collection)

    async def rebuild_index(self, kb_id: str, confirm: bool) -> list[ImportRun]:
        """一键重建（派生态）：停句柄→清向量→按 raw/ 重走管线。"""
        if not confirm:
            raise KbError(KB_CONFIRM_REQUIRED, "重建索引需确认（先停句柄）")
        docs = read_docs(self._kb_dir(kb_id))
        if not docs:
            return []
        await self.drop_collection(kb_id)
        files = raw_files_of(self._kb_dir(kb_id))
        # 记录重置为待重建
        for run in docs.values():
            run.status, run.error = "pending", None
        write_docs(self._kb_dir(kb_id), docs)
        return await self.import_docs(kb_id, files, confirmed_disclosure=True)

    async def search(
        self, kb_id: str, query: str, top_k: int = 5
    ) -> list[dict[str, Any]]:
        """检索（挂接库范围；T-c08 经 RAGMiddleware 消费同句柄）。"""
        meta = self._read_manifest(kb_id)
        handle = await self._registry.acquire(
            kb_id, name=meta.name,
            description=f"本地知识库 {meta.name}", collection=meta.collection,
            embedding_model_id=meta.embedding_model, dimensions=meta.dimensions,
        )
        try:
            results = await handle.search([query], top_k=top_k)
            return [
                {
                    "document_id": r.document_id,
                    "chunk_index": r.chunk.chunk_index,
                    "source": r.chunk.source,
                    "score": r.score,
                    "text": getattr(r.chunk.content, "text", ""),
                }
                for r in results
            ]
        finally:
            self._registry.release(kb_id)


class KbCreateRequest(BaseModel):
    name: str
    embedding_model: str
    dimensions: int


class KbImportRequest(BaseModel):
    files: list[ImportFilePayload]
    confirmed_disclosure: bool


class ImportFilePayload(BaseModel):
    filename: str
    content_b64: str


class KbConfirmRequest(BaseModel):
    confirm: bool


class KbSearchRequest(BaseModel):
    query: str
    top_k: int = 5


def build_kb_router(service: KbService) -> APIRouter:
    """``/v1/kb`` 本地端点面（§8.13；票据门后）——文件经 b64 载体过 IPC。"""

    router = APIRouter()

    async def _guard(call: Callable[[], Any]) -> dict[str, Any]:
        # 形制同 spaces 先例：KbError→HTTPException(detail={code,message})；兼容同步与协程
        try:
            result = call()
            if inspect.isawaitable(result):
                result = await result
            return cast(dict[str, Any], result)
        except KbError as exc:
            status = 404 if exc.code == KB_NOT_FOUND else 400
            raise HTTPException(
                status_code=status,
                detail={"code": exc.code, "message": exc.message},
            ) from exc

    @router.get("/v1/kb")
    async def list_kbs() -> dict[str, Any]:
        return await _guard(lambda: {"kbs": service.list_kbs()})

    @router.post("/v1/kb")
    async def create_kb(body: KbCreateRequest) -> dict[str, Any]:
        return await _guard(
            lambda: asdict(
                service.create_kb(
                    body.name, body.embedding_model, body.dimensions
                )
            )
        )

    @router.delete("/v1/kb/{kb_id}")
    async def delete_kb(kb_id: str, body: KbConfirmRequest) -> dict[str, Any]:
        return await _guard(
            lambda: service.delete_kb(kb_id, confirm=body.confirm)
        )

    @router.get("/v1/kb/{kb_id}/docs")
    async def list_docs(kb_id: str) -> dict[str, Any]:
        def call() -> dict[str, Any]:
            return {"docs": [asdoc(run) for run in service.list_docs(kb_id)]}

        return await _guard(call)

    @router.post("/v1/kb/{kb_id}/disclosure")
    async def disclosure(kb_id: str, body: KbImportRequest) -> dict[str, Any]:
        def call() -> dict[str, Any]:
            files = [
                ImportFile(path=Path("/dev/null"), filename=f.filename)
                for f in body.files
            ]
            return service.cloud_embedding_disclosure(kb_id, files)

        return await _guard(call)

    @router.post("/v1/kb/{kb_id}/import")
    async def import_docs(kb_id: str, body: KbImportRequest) -> dict[str, Any]:
        async def call() -> dict[str, Any]:  # H-1：确认门先行，b64 物化后移至门后
            require_disclosure(body.confirmed_disclosure)
            staged = materialize_b64(
                [(item.filename, item.content_b64) for item in body.files])
            return {"runs": await service.import_docs(
                kb_id, staged, confirmed_disclosure=True)}

        try:
            payload = await _guard(call)
        except ValueError as exc:  # 非法文件名拒（422，零落盘）
            raise HTTPException(422, detail={"message": str(exc)}) from exc
        return {"runs": [asdoc(run) for run in payload["runs"]]}

    @router.post("/v1/kb/{kb_id}/rebuild")
    async def rebuild(kb_id: str, body: KbConfirmRequest) -> dict[str, Any]:
        async def call() -> dict[str, Any]:  # 协程在 _guard 内先 await 再装帧
            return {"runs": await service.rebuild_index(kb_id, confirm=body.confirm)}

        payload = await _guard(call)
        return {"runs": [asdoc(run) for run in payload["runs"]]}

    @router.post("/v1/kb/{kb_id}/search")
    async def search(kb_id: str, body: KbSearchRequest) -> dict[str, Any]:
        return {"results": await _guard(
            lambda: service.search(kb_id, body.query, top_k=body.top_k)
        )}

    return router
