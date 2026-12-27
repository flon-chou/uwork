"""知识库文档文本视图桥接（§8.13；US-CLI-205/208）。

复用附件文本视图抽取（官方解析器；Text 族原文 UTF-8），供文档阅读与文档摘要
共用；不建缓存。无文字视图的格式（图片／扫描件等）统一返回 None 由调用方决定
显式失败（阅读区）或跳过摘要（摘要生成）。
"""

from __future__ import annotations

import mimetypes
import tempfile
from pathlib import Path

from agentscope.rag import TextParser

from uwork_kernel.attachment.extract import AttachmentExtractError, text_view_bytes

_TEXT_MEDIA_TYPES = frozenset(TextParser().supported_media_types)


def mime_of(content_type: str | None, filename: str) -> str:
    if content_type:
        return content_type.split(";", 1)[0].strip().lower()
    guessed = mimetypes.guess_type(filename)[0]
    return guessed.lower() if guessed else ""


async def text_view_text(
    content: bytes, filename: str, content_type: str | None
) -> str | None:
    """原件字节 → 纯文本视图；无解析器或解码失败返回 None（不抛异常）。"""
    mime = mime_of(content_type, filename)
    if mime in _TEXT_MEDIA_TYPES:
        try:
            return content.decode("utf-8")
        except UnicodeDecodeError:
            return None
    name = Path(filename).name or "document"
    with tempfile.TemporaryDirectory(prefix="uwork-kb-text-") as tmp:
        path = Path(tmp) / name
        path.write_bytes(content)
        try:
            view = await text_view_bytes(path, mime)
        except AttachmentExtractError:
            return None
    if view is None:
        return None
    try:
        return view.decode("utf-8")
    except UnicodeDecodeError:
        return None


__all__ = ["mime_of", "text_view_text"]
