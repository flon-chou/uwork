"""附件文本视图提取（官方解析器桥接；2026-12-01 五轮反馈，设计 §13.5）。

照 ``kb_import.parse`` 形制按 ``supported_media_types`` 路由官方
``agentscope.rag`` 解析器同款实例；工具路径 ``WordParser(include_image=False)``
避免 base64 图片 DataBlock 噪音。``Section.content`` 为 TextBlock 取
``text`` 以 ``\n\n`` 拼接；DataBlock（图片等富媒体段）跳过。

口径（用户 2026-12-01 裁定）：office 家族（PDF/Word/Excel/PPT）经官方解析器
建文本视图；Text 族经 TextParser 与原文同文（原样返回已取证），按裁定
「纯文本＝原文 UTF-8（现行为）」落工具原始字节路径（UTF-8 解码错误文案
维持现行为），本模块对 Text 族返回 None 即是该语义——裁定集全量覆盖、
行为按视图语义分流。

全量解析每次调用执行、不建缓存（小文件成本，校准项登记设计 §13.5）；
不自研解析管线，解析失败显式抛 ``AttachmentExtractError`` 由工具映射
错误块。
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Final

from agentscope.message import TextBlock
from agentscope.rag import (
    ExcelParser,
    PDFParser,
    PPTParser,
    WordParser,
)

# 文本视图路由表（官方解析器实例；Word 关图片避免 base64 进文本视图；
# Text 族不在此表——其视图＝原文，由工具原始字节路径承载，见模块口径）
_VIEW_PARSERS: Final[tuple[Any, ...]] = (
    PDFParser(),
    WordParser(include_image=False),
    ExcelParser(),
    PPTParser(),
)


class AttachmentExtractError(RuntimeError):
    """官方解析器解析失败（工具映射 ERROR 块，不泄露内部栈）。"""


def view_parser_of(mime: str) -> Any | None:
    """按 mime 路由官方解析器；无解析器返回 None（调用方落原文行为）。"""
    for parser in _VIEW_PARSERS:
        if mime in parser.supported_media_types:
            return parser
    return None


async def text_view_bytes(path: Path, mime: str) -> bytes | None:
    """文本视图 UTF-8 字节；mime 无解析器时返回 None（纯文本/二进制原文路径）。

    office mime＝解析后拼接文本。解析失败抛 ``AttachmentExtractError``。
    """
    parser = view_parser_of(mime)
    if parser is None:
        return None
    try:
        sections = await parser.parse(str(path), path.name)
    except Exception as exc:  # 官方解析器异常统一转产品错误（不静默）
        raise AttachmentExtractError(f"文本视图解析失败：{type(exc).__name__}") from exc
    text = "\n\n".join(
        section.content.text
        for section in sections
        if isinstance(section.content, TextBlock)
    )
    return text.encode("utf-8")
