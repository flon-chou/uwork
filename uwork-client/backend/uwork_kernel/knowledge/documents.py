"""知识库文档操作（US-CLI-205；§8.13／§8.19.4；ADR-037）。

文档删除、原件读取、文本视图、支持类型与失败重试统一走官方知识库能力；
内核只补齐归属校验、用户语言错误码与文本视图桥接（复用附件解析器）。
零正文：本模块不写日志，不落文档名、正文或保存路径。
"""

from __future__ import annotations

import mimetypes
import tempfile
from pathlib import Path
from urllib.parse import quote

from agentscope.rag import TextParser

from uwork_kernel.attachment.extract import AttachmentExtractError, text_view_bytes
from uwork_kernel.knowledge.base import (
    KB_EMBEDDING_UNAVAILABLE,
    KB_NOT_FOUND,
    KbError,
)
from uwork_kernel.knowledge.importer import OfficialKbError
from uwork_kernel.knowledge.projection import doc_state_of

# §8.19.4 唯一登记（本模块消费；不新增平行错误码体系）
KB_DOC_NOT_FOUND = "KB_DOC_NOT_FOUND"
KB_DOC_TEXT_UNAVAILABLE = "KB_DOC_TEXT_UNAVAILABLE"
KB_DOC_RETRY_UNSUPPORTED = "KB_DOC_RETRY_UNSUPPORTED"

_TEXT_MEDIA_TYPES = frozenset(TextParser().supported_media_types)


def _mime_of(content_type: str | None, filename: str) -> str:
    if content_type:
        return content_type.split(";", 1)[0].strip().lower()
    guessed = mimetypes.guess_type(filename)[0]
    return guessed.lower() if guessed else ""


def _doc_api_error(exc: OfficialKbError) -> KbError:
    if exc.status_code == 404:
        return KbError(KB_DOC_NOT_FOUND, "文档不存在或已删除")
    return KbError(
        KB_EMBEDDING_UNAVAILABLE, f"官方知识库调用失败（HTTP {exc.status_code}）"
    )


class KbDocuments:
    """文档面用例：归属校验、官方调用与用户可见返回。"""

    def __init__(
        self,
        *,
        account_id: str,
        kb_api: object,
        storage: object,
        blob_store: object,
        manager: object,
    ) -> None:
        self._account_id = account_id
        self._kb_api = kb_api
        self._storage = storage
        self._blob_store = blob_store
        self._manager = manager

    async def _require_kb(self, kb_id: str) -> object:
        record = await self._storage.get_knowledge_base(self._account_id, kb_id)  # type: ignore[attr-defined]
        if record is None:
            raise KbError(KB_NOT_FOUND, "知识库不存在或已删除")
        return record

    async def _require_doc(self, kb_id: str, doc_id: str) -> object:
        await self._require_kb(kb_id)
        record = await self._storage.get_knowledge_document(  # type: ignore[attr-defined]
            self._account_id, kb_id, doc_id
        )
        if record is None:
            raise KbError(KB_DOC_NOT_FOUND, "文档不存在或已删除")
        return record

    async def _read_blob(self, blob_uri: str) -> bytes:
        chunks: list[bytes] = []
        async with self._blob_store.open(blob_uri) as handle:  # type: ignore[attr-defined]
            while True:
                chunk = await handle.read(1 << 20)
                if not chunk:
                    break
                chunks.append(chunk)
        return b"".join(chunks)

    async def supported_content_types(self) -> dict[str, object]:
        try:
            body = await self._kb_api.supported_content_types()  # type: ignore[attr-defined]
        except OfficialKbError as exc:
            raise _doc_api_error(exc) from exc
        return {
            "media_types": list(body.get("media_types", [])),
            "extensions": list(body.get("extensions", [])),
        }

    async def _open_official_access(self, kb_id: str) -> None:
        # 官方 KnowledgeBaseService 内部经管理器取句柄；沿用既有门控标记，
        # 只放行官方服务路径，不放行会话自动挂接（ADR-033）。
        await self._manager.get_knowledge_base(  # type: ignore[attr-defined]
            self._account_id, kb_id
        )

    async def delete_document(self, kb_id: str, doc_id: str) -> dict[str, object]:
        await self._require_doc(kb_id, doc_id)
        await self._open_official_access(kb_id)
        try:
            await self._kb_api.delete_document(kb_id, doc_id)  # type: ignore[attr-defined]
        except OfficialKbError as exc:
            raise _doc_api_error(exc) from exc
        return {"doc_id": doc_id}

    async def document_content(
        self, kb_id: str, doc_id: str
    ) -> tuple[bytes, str, str]:
        record = await self._require_doc(kb_id, doc_id)
        try:
            content, headers = await self._kb_api.read_document(  # type: ignore[attr-defined]
                kb_id, doc_id
            )
        except OfficialKbError as exc:
            raise _doc_api_error(exc) from exc
        data = record.data  # type: ignore[attr-defined]
        media_type = (
            headers.get("content-type")
            or data.content_type
            or "application/octet-stream"
        )
        disposition = headers.get("content-disposition") or (
            f"attachment; filename*=UTF-8''{quote(data.filename or 'download')}"
        )
        return content, media_type, disposition

    async def document_text(self, kb_id: str, doc_id: str) -> dict[str, object]:
        record = await self._require_doc(kb_id, doc_id)
        data = record.data  # type: ignore[attr-defined]
        content, _media_type, _disposition = await self.document_content(
            kb_id, doc_id
        )
        mime = _mime_of(data.content_type, data.filename)
        view: bytes | None
        if mime in _TEXT_MEDIA_TYPES:
            view = content
        else:
            view = await self._office_text_view(content, data.filename, mime)
        if view is None:
            raise KbError(KB_DOC_TEXT_UNAVAILABLE, "此格式暂不支持在线查看")
        try:
            text = view.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise KbError(KB_DOC_TEXT_UNAVAILABLE, "此格式暂不支持在线查看") from exc
        return {"text": text, "text_size": len(view)}

    async def _office_text_view(
        self, content: bytes, filename: str, mime: str
    ) -> bytes | None:
        name = Path(filename).name or "document"
        with tempfile.TemporaryDirectory(prefix="uwork-kb-text-") as tmp:
            path = Path(tmp) / name
            path.write_bytes(content)
            try:
                return await text_view_bytes(path, mime)
            except AttachmentExtractError as exc:
                raise KbError(
                    KB_DOC_TEXT_UNAVAILABLE, "此格式暂不支持在线查看"
                ) from exc

    async def retry_document(self, kb_id: str, doc_id: str) -> dict[str, object]:
        record = await self._require_doc(kb_id, doc_id)
        if record.status != "error":  # type: ignore[attr-defined]
            raise KbError(KB_DOC_RETRY_UNSUPPORTED, "只有处理失败的文档可以重试")
        data = record.data  # type: ignore[attr-defined]
        try:
            content = await self._read_blob(data.blob_uri)
        except Exception as exc:  # noqa: BLE001 - 源文件不可用统一显式拒绝
            raise KbError(KB_DOC_RETRY_UNSUPPORTED, "源文件不可用，无法重试") from exc
        await self._open_official_access(kb_id)
        # 先重传再删旧：官方删除连源文件一并删，先删后传会在重传失败时永久丢文档。
        try:
            body = await self._kb_api.upload_document(  # type: ignore[attr-defined]
                kb_id, data.filename, content, data.content_type
            )
        except OfficialKbError as exc:
            raise _doc_api_error(exc) from exc
        try:
            await self._kb_api.delete_document(kb_id, doc_id)  # type: ignore[attr-defined]
        except OfficialKbError:
            # 新文档已建成、重试目标达成；旧失败文档留在列表里由用户自行删除，
            # 不因清理失败回滚已成功的重传。
            pass
        return {
            "doc_id": str(body.get("document_id", "")),
            "state": doc_state_of(body.get("status", "pending")),
        }


__all__ = [
    "KB_DOC_NOT_FOUND",
    "KB_DOC_RETRY_UNSUPPORTED",
    "KB_DOC_TEXT_UNAVAILABLE",
    "KbDocuments",
]
