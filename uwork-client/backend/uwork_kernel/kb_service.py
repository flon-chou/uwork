"""本地知识库服务（T-c07；US-CLI-75；§8.12；Q-7 已裁：云嵌入唯一档）。

- ``create_kb``：一库一目录 ``accounts/<account_id>/knowledge_bases/<kb_id>/
  {raw/, manifest.json}``；Qdrant path 单实例每库一 collection（共用
  ``knowledge_bases/index/``）；manifest 只存库名/嵌入模型/collection/
  chunker/维度/schema_version（无密钥）；嵌入模型建库锁定不可改（换模型＝
  新建库，UI 明示）。
- ``import_docs``：官方管线状态机 ``pending→parsing→chunking→indexing→
  ready/error``；失败显式置 error＋原因（不静默）；异步不阻塞；本地
  Parser 解析阶段零外发（仅官方本地解析器；外发只发生在云嵌入阶段）。
- 云嵌入告知（US-CLI-75 边界）：导入前必须确认 ``cloud_embedding_disclosure``
  ——分别明示外发片段/目标服务/费用，未确认拒 ``KB_DISCLOSURE_REQUIRED``。
- ``delete_kb/delete_doc``：级联清理（向量＋记录＋源文件），二次确认。
- ``rebuild_index``：停句柄后一键重建派生态（源文件完好前提）。
"""

from __future__ import annotations

import asyncio
import json
import mimetypes
import secrets
import time
from collections.abc import Awaitable, Callable
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, cast

from agentscope.embedding import EmbeddingModelBase
from agentscope.rag import (
    ApproxTokenChunker,
    ExcelParser,
    ImageParser,
    PDFParser,
    PPTParser,
    TextParser,
    WordParser,
)
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from uwork_kernel.knowledge_base import KnowledgeBaseRegistry

# 错误码（本模块登记；§8.12 语义）
KB_NOT_FOUND = "KB_NOT_FOUND"
KB_EMBEDDING_LOCKED = "KB_EMBEDDING_LOCKED"
KB_CONFIRM_REQUIRED = "KB_CONFIRM_REQUIRED"
KB_DISCLOSURE_REQUIRED = "KB_DISCLOSURE_REQUIRED"

MANIFEST_SCHEMA_VERSION = 1
KB_ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567"
KB_ID_LENGTH = 12
MANIFEST_FILE = "manifest.json"
DOCS_FILE = "docs.json"
RAW_DIR = "raw"
INDEX_DIR = "index"

# 官方本地解析器注册表（MVP：无需 OCR 的可解析文本；扫描件走 §3.15 栈内服务）
LOCAL_PARSERS = (
    TextParser(),
    PDFParser(),
    WordParser(),
    ExcelParser(),
    PPTParser(),
    ImageParser(),
)

IMPORT_STATES = ("pending", "parsing", "chunking", "indexing", "ready", "error")


class KbError(Exception):
    """知识库域产品错误（code＋中文提示）。"""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass
class ImportFile:
    """一次导入的源文件（filename 用于 media type 路由与展示）。"""

    path: Path
    filename: str


@dataclass
class ImportRun:
    """文档导入状态机投影（官方管线状态；异步推进，失败显式 error）。"""

    doc_id: str
    filename: str
    status: str
    error: str | None = None
    chunks: int = 0
    started_at: float = 0.0
    finished_at: float | None = None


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


def _now() -> float:
    return time.time()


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

    # —— 建库 ——

    def create_kb(
        self, name: str, embedding_model: str, dimensions: int
    ) -> KbMeta:
        """建库（锁嵌入模型：维度建库即定，换模型＝新建库）。"""
        clean = name.strip()
        if not clean:
            raise KbError(KB_NOT_FOUND, "库名不能为空")
        if dimensions <= 0:
            raise KbError(KB_EMBEDDING_LOCKED, "嵌入维度必须为正（建库即锁定）")
        kb_id = _new_kb_id()
        kb_dir = self._root / kb_id
        (kb_dir / RAW_DIR).mkdir(parents=True, exist_ok=True)
        meta = KbMeta(
            kb_id=kb_id,
            name=clean,
            embedding_model=embedding_model,
            dimensions=dimensions,
            collection=f"kb_{kb_id}",
            created_at=_now(),
        )
        self._write_manifest(kb_dir, meta)
        self._write_docs(kb_dir, {})
        return meta

    def _kb_dir(self, kb_id: str) -> Path:
        kb_dir = self._root / kb_id
        if not (kb_dir / MANIFEST_FILE).exists():
            raise KbError(KB_NOT_FOUND, f"知识库不存在：{kb_id}")
        return kb_dir

    def _read_manifest(self, kb_id: str) -> KbMeta:
        data = json.loads(
            (self._kb_dir(kb_id) / MANIFEST_FILE).read_text(encoding="utf-8")
        )
        return KbMeta(**data)

    def _write_manifest(self, kb_dir: Path, meta: KbMeta) -> None:
        payload = asdict(meta)
        (kb_dir / MANIFEST_FILE).write_text(
            json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8"
        )

    def _read_docs(self, kb_id: str) -> dict[str, ImportRun]:
        path = self._kb_dir(kb_id) / DOCS_FILE
        data = json.loads(path.read_text(encoding="utf-8"))
        return {doc_id: ImportRun(**row) for doc_id, row in data.items()}

    def _write_docs(self, kb_dir: Path, docs: dict[str, ImportRun]) -> None:
        payload = {doc_id: asdoc(run) for doc_id, run in docs.items()}
        (kb_dir / DOCS_FILE).write_text(
            json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8"
        )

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
            docs: dict[str, Any] = (
                json.loads(docs_path.read_text(encoding="utf-8"))
                if docs_path.exists()
                else {}
            )
            states = [row.get("status") for row in docs.values()]
            index_status = (
                "error"
                if "error" in states
                else "indexing"
                if any(state in ("pending", "parsing", "chunking", "indexing")
                       for state in states)
                else "ready"
            )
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
            self._read_docs(kb_id).values(), key=lambda run: run.started_at
        )

    # —— 导入（官方管线状态机）——

    def cloud_embedding_disclosure(
        self, kb_id: str, files: list[ImportFile]
    ) -> dict[str, Any]:
        """云嵌入告知（US-CLI-75：分别明示外发片段/目标服务/费用口径）。"""
        meta = self._read_manifest(kb_id)
        return {
            "outbound": "文档分块文本片段与后续检索查询文本",
            "target_service": f"云嵌入服务（模型 {meta.embedding_model}，经模型网关）",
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
        """异步导入：状态机推进至 ready；失败显式 error（不阻塞调用方）。"""
        if not confirmed_disclosure:
            raise KbError(
                KB_DISCLOSURE_REQUIRED,
                "云嵌入告知未确认：须先确认外发片段/目标服务/费用（US-CLI-75）",
            )
        meta = self._read_manifest(kb_id)
        kb_dir = self._kb_dir(kb_id)
        docs = self._read_docs(kb_id)
        runs: list[ImportRun] = []
        for file in files:
            doc_id = secrets.token_hex(8)
            run = ImportRun(
                doc_id=doc_id,
                filename=file.filename,
                status="pending",
                started_at=_now(),
            )
            docs[doc_id] = run
            runs.append(run)
        self._write_docs(kb_dir, docs)
        # 源文件先落 raw/（删索引可留原件；索引可重建）
        for file, run in zip(files, runs, strict=True):
            target = kb_dir / RAW_DIR / f"{run.doc_id}_{file.filename}"
            target.write_bytes(Path(file.path).read_bytes())
        asyncio.create_task(self._pipeline(kb_id, meta, runs))
        return runs

    async def _pipeline(
        self, kb_id: str, meta: KbMeta, runs: list[ImportRun]
    ) -> None:
        """官方管线：本地解析（零外发）→分块→云嵌入索引（外发阶段）。"""
        kb_dir = self._root / kb_id
        for run in runs:
            try:
                docs = self._read_docs(kb_id)
                run = docs[run.doc_id]
                raw_path = kb_dir / RAW_DIR / f"{run.doc_id}_{run.filename}"
                run.status = "parsing"
                docs[run.doc_id] = run
                self._write_docs(kb_dir, docs)
                sections = await self._parse(raw_path, run.filename)
                run.status = "chunking"
                docs[run.doc_id] = run
                self._write_docs(kb_dir, docs)
                chunks = await ApproxTokenChunker().chunk(sections)
                run.status = "indexing"
                docs[run.doc_id] = run
                self._write_docs(kb_dir, docs)
                handle = await self._registry.acquire(
                    kb_id,
                    name=meta.name,
                    description=f"本地知识库 {meta.name}",
                    collection=meta.collection,
                    embedding_model_id=meta.embedding_model,
                    dimensions=meta.dimensions,
                )
                await handle.insert_document(
                    chunks,
                    document_id=run.doc_id,
                    document_metadata={
                        "filename": run.filename,
                        "kb_id": kb_id,
                    },
                )
                run.status = "ready"
                run.chunks = len(chunks)
                run.finished_at = _now()
                docs[run.doc_id] = run
                self._write_docs(kb_dir, docs)
                self._registry.release(kb_id)
            except Exception as exc:  # 显式置 error＋原因（不静默）
                docs = self._read_docs(kb_id)
                failed = docs.get(run.doc_id)
                if failed is not None:
                    failed.status = "error"
                    failed.error = f"{type(exc).__name__}: {exc}"
                    failed.finished_at = _now()
                    docs[run.doc_id] = failed
                    self._write_docs(kb_dir, docs)

    async def _parse(self, raw_path: Path, filename: str) -> list[Any]:
        media_type = mimetypes.guess_type(filename)[0] or "text/plain"
        for parser in LOCAL_PARSERS:
            if media_type in parser.supported_media_types:
                if isinstance(parser, TextParser):
                    return await parser.parse(raw_path.read_bytes(), filename)
                return await parser.parse(str(raw_path), filename)
        raise KbError(
            KB_NOT_FOUND, f"不支持的文件类型：{filename}（{media_type}）"
        )

    # —— 删除与重建 ——

    async def delete_kb(self, kb_id: str, confirm: bool) -> dict[str, Any]:
        """删库级联（向量＋记录＋源文件）；二次确认强制。"""
        if not confirm:
            raise KbError(KB_CONFIRM_REQUIRED, "删除知识库需二次确认")
        kb_dir = self._kb_dir(kb_id)
        meta = self._read_manifest(kb_id)
        removed_docs = len(self._read_docs(kb_id))
        # 向量半边：停句柄后清 collection（级联清理第一层）
        await self.drop_collection(kb_id)
        import shutil

        shutil.rmtree(kb_dir)
        return {
            "kb_id": kb_id,
            "collection_dropped": meta.collection,
            "removed_docs": removed_docs,
            "detail": "已级联清理向量、记录与源文件",
        }

    async def drop_collection(self, kb_id: str) -> None:
        """向量清理（删库/重建的向量半边；停句柄后执行）。"""
        meta = self._read_manifest(kb_id)
        await self._registry.stop_handle(kb_id)
        store = await self._registry._ensure_store()
        if await store.has_collection(meta.collection):
            await store.delete_collection(meta.collection)

    async def rebuild_index(self, kb_id: str, confirm: bool) -> list[ImportRun]:
        """一键重建（派生态）：停句柄→清向量→按 raw/ 重走管线。"""
        if not confirm:
            raise KbError(KB_CONFIRM_REQUIRED, "重建索引需确认（先停句柄）")
        docs = self._read_docs(kb_id)
        if not docs:
            return []
        await self.drop_collection(kb_id)
        raw_dir = self._kb_dir(kb_id) / RAW_DIR
        files = [
            ImportFile(
                path=raw_path,
                filename=raw_path.name.split("_", 1)[1]
                if "_" in raw_path.name
                else raw_path.name,
            )
            for raw_path in sorted(raw_dir.iterdir())
        ]
        # 记录重置为待重建
        for run in docs.values():
            run.status = "pending"
            run.error = None
        self._write_docs(self._kb_dir(kb_id), docs)
        return await self.import_docs(kb_id, files, confirmed_disclosure=True)

    async def search(
        self, kb_id: str, query: str, top_k: int = 5
    ) -> list[dict[str, Any]]:
        """检索（挂接库范围；T-c08 经 RAGMiddleware 消费同句柄）。"""
        meta = self._read_manifest(kb_id)
        handle = await self._registry.acquire(
            kb_id,
            name=meta.name,
            description=f"本地知识库 {meta.name}",
            collection=meta.collection,
            embedding_model_id=meta.embedding_model,
            dimensions=meta.dimensions,
        )
        try:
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
        finally:
            self._registry.release(kb_id)


def asdoc(run: ImportRun) -> dict[str, Any]:
    return asdict(run)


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
    """``/v1/kb`` 本地端点面（§8.13 登记；票据门后，渲染层经 IPC 消费）。

    注意：文件经 base64 载体过 IPC（preload 白名单通道形制）；产品装配
    阶段可直接传 raw 路径（导入源多为工作区文件）。
    """

    router = APIRouter()

    def _guard(call: Callable[[], Any]) -> Any:
        # 形制同 spaces 先例：KbError → HTTPException(detail={code,message})
        try:
            return call()
        except KbError as exc:
            status = 404 if exc.code == KB_NOT_FOUND else 400
            raise HTTPException(
                status_code=status,
                detail={"code": exc.code, "message": exc.message},
            ) from exc

    async def _guard_async(call: Callable[[], Awaitable[Any]]) -> Any:
        try:
            return await call()
        except KbError as exc:
            status = 404 if exc.code == KB_NOT_FOUND else 400
            raise HTTPException(
                status_code=status,
                detail={"code": exc.code, "message": exc.message},
            ) from exc

    @router.get("/v1/kb")
    def list_kbs() -> dict[str, Any]:
        return cast(dict[str, Any], _guard(lambda: {"kbs": service.list_kbs()}))

    @router.post("/v1/kb")
    async def create_kb(body: KbCreateRequest) -> dict[str, Any]:
        def call() -> dict[str, Any]:
            meta = service.create_kb(
                body.name, body.embedding_model, body.dimensions
            )
            return asdict(meta)

        return cast(dict[str, Any], _guard(call))

    @router.delete("/v1/kb/{kb_id}")
    async def delete_kb(kb_id: str, body: KbConfirmRequest) -> dict[str, Any]:
        return cast(
            dict[str, Any],
            await _guard_async(
                lambda: service.delete_kb(kb_id, confirm=body.confirm)
            ),
        )

    @router.get("/v1/kb/{kb_id}/docs")
    def list_docs(kb_id: str) -> dict[str, Any]:
        def call() -> dict[str, Any]:
            return {"docs": [asdoc(run) for run in service.list_docs(kb_id)]}

        return cast(dict[str, Any], _guard(call))

    @router.post("/v1/kb/{kb_id}/disclosure")
    def disclosure(kb_id: str, body: KbImportRequest) -> dict[str, Any]:
        def call() -> dict[str, Any]:
            files = [
                ImportFile(path=Path("/dev/null"), filename=f.filename)
                for f in body.files
            ]
            return service.cloud_embedding_disclosure(kb_id, files)

        return cast(dict[str, Any], _guard(call))

    @router.post("/v1/kb/{kb_id}/import")
    async def import_docs(kb_id: str, body: KbImportRequest) -> dict[str, Any]:
        import base64
        import tempfile

        staged: list[ImportFile] = []
        for item in body.files:
            temp_dir = Path(tempfile.mkdtemp(prefix="uwork-kb-import-"))
            path = temp_dir / item.filename
            path.write_bytes(base64.b64decode(item.content_b64))
            staged.append(ImportFile(path=path, filename=item.filename))
        runs = cast(
            list[Any],
            await _guard_async(
                lambda: service.import_docs(
                    kb_id, staged, confirmed_disclosure=body.confirmed_disclosure
                )
            ),
        )
        return {"runs": [asdoc(run) for run in runs]}

    @router.post("/v1/kb/{kb_id}/rebuild")
    async def rebuild(kb_id: str, body: KbConfirmRequest) -> dict[str, Any]:
        runs = cast(
            list[Any],
            await _guard_async(
                lambda: service.rebuild_index(kb_id, confirm=body.confirm)
            ),
        )
        return {"runs": [asdoc(run) for run in runs]}

    @router.post("/v1/kb/{kb_id}/search")
    async def search(kb_id: str, body: KbSearchRequest) -> dict[str, Any]:
        results = cast(
            list[dict[str, Any]],
            await _guard_async(
                lambda: service.search(kb_id, body.query, top_k=body.top_k)
            ),
        )
        return {"results": results}

    return router


def default_embedding_factory(
    _model_id: str, _dimensions: int
) -> EmbeddingModelBase[Any]:
    """产品默认：云嵌入经模型网关（凭证由装配方注入；本工厂仅占位报错）。"""
    raise KbError(
        KB_EMBEDDING_LOCKED,
        "云嵌入实例须经模型网关凭证构造（主进程注入），未配置时不建索引",
    )
