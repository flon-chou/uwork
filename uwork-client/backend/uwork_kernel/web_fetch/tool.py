"""内置 WebFetch 工具：只读公网网页抓取（参考 Workdeck / QwenPaw 实现）。

- URL 校验与重定向跟随按 QwenPaw 口径（仅 http/https＋主机名，不拦截本机/内网）；
- 回执治理取 Workdeck 口径：单回执 20,000 字符窗口，截断尾部标记总量与
  ``start_index`` 续读偏移；失败回执 ≤300 字符单行（主机名＋原因分类）；
- 只读工具经官方 PermissionEngine 只读快路径自动放行（``PASSTHROUGH``），
  不注入产品权限规则；成功经 ``ToolChunk.metadata`` 带最终 URL 与标题供监控
  资源适配；失败日志只记分类与耗时，零 URL/主机名/正文/异常 message（§12.9）。
"""

from __future__ import annotations

import logging
import time
from typing import Any

import httpx
from agentscope.message import TextBlock, ToolResultState
from agentscope.permission import (
    PermissionBehavior,
    PermissionContext,
    PermissionDecision,
)
from agentscope.tool import ParamsBase, ToolBase, ToolChunk
from pydantic import Field

from uwork_kernel.web_fetch.html import extract_title, html_to_text
from uwork_kernel.web_fetch.net import (
    FetchedPage,
    FetchFailure,
    classify_exception,
    failure_receipt,
    fetch_page,
    validate_url,
)

LOGGER = logging.getLogger("uwork_kernel.web_fetch.tool")
RECEIPT_MAX_CHARS = 20_000


class _WebFetchParams(ParamsBase):
    url: str = Field(description="要抓取的 http/https 网页地址。")
    start_index: int = Field(
        default=0,
        ge=0,
        description=(
            "正文起始字符偏移（0 起）。回执被截断时，按尾部标记给出的 "
            "start_index 再次调用可继续读取。"
        ),
    )


def _chunk(
    text: str, state: ToolResultState, metadata: dict[str, Any] | None = None
) -> ToolChunk:
    return ToolChunk(
        content=[TextBlock(type="text", text=text)],
        state=state,
        metadata=metadata or {},
    )


def _start_index_of(raw: Any) -> int | None:
    if raw is None:
        return 0
    if isinstance(raw, bool) or not isinstance(raw, int):
        return None
    return raw if raw >= 0 else None


class WebFetchTool(ToolBase):
    """网页内容抓取（只读、无副作用；不做浏览器渲染与脚本执行）。"""

    name: str = "WebFetch"
    description: str = (
        "抓取指定 http/https 网页内容并转换为可读的 Markdown 文本，"
        "适用于读取与分析网页正文。\n\n"
        "- URL 必须是带主机名的完整 http:// 或 https:// 地址。\n"
        "- 工具只读、无副作用；不支持登录认证、POST、二进制/PDF/媒体内容。\n"
        "- 长页面会被截断；按回执尾部标记给出的 start_index 再次调用可继续读取。\n"
    )
    input_schema: dict[str, Any] = _WebFetchParams.model_json_schema()
    is_read_only: bool = True
    is_concurrency_safe: bool = True

    def __init__(self, *, transport: httpx.AsyncBaseTransport | None = None) -> None:
        super().__init__()
        self._transport = transport

    async def check_permissions(
        self, tool_input: dict[str, Any], context: PermissionContext
    ) -> PermissionDecision:
        """只读工具：直通交官方引擎只读快路径评估。"""
        return PermissionDecision(
            behavior=PermissionBehavior.PASSTHROUGH,
            message="WebFetch 为只读网页抓取，由官方只读快路径放行。",
        )

    async def call(
        self, *, url: str = "", start_index: int | None = None
    ) -> ToolChunk:
        target = (url or "").strip()
        if not target:
            return _chunk("错误：url 为空。", ToolResultState.ERROR)
        start = _start_index_of(start_index)
        if start is None:
            return _chunk("错误：start_index 必须为非负整数。", ToolResultState.ERROR)
        try:
            normalized = validate_url(target)
        except FetchFailure as invalid:
            return _chunk(f"错误：URL 无效（{invalid.detail}）。", ToolResultState.ERROR)
        started = time.monotonic()
        try:
            page = await fetch_page(normalized, transport=self._transport)
            title = extract_title(page.html)
            text = html_to_text(page.html)
            metadata = {"url": page.url, "title": title}
            if not text:
                return _chunk(
                    "未从页面提取到正文内容。", ToolResultState.SUCCESS, metadata
                )
            return self._windowed_receipt(page, text, start, metadata)
        except Exception as exc:
            failure = classify_exception(exc)
            LOGGER.warning(
                "web_fetch.failed category=%s duration_ms=%d",
                failure.category,
                int((time.monotonic() - started) * 1000),
            )
            return _chunk(
                failure_receipt(normalized, failure), ToolResultState.ERROR
            )

    @staticmethod
    def _windowed_receipt(
        page: FetchedPage,
        text: str,
        start_index: int,
        metadata: dict[str, Any],
    ) -> ToolChunk:
        total = len(text)
        if start_index >= total:
            return _chunk(
                f"错误：start_index={start_index} 超出正文长度（共 {total} 字符），"
                "无可返回内容。",
                ToolResultState.ERROR,
            )
        window = text[start_index : start_index + RECEIPT_MAX_CHARS]
        end = start_index + len(window)
        if end < total:
            window += (
                f"\n\n[已截断：显示 {start_index + 1}–{end} / 共 {total} 字符；"
                f"带 start_index={end} 续读]"
            )
        return _chunk(window, ToolResultState.SUCCESS, metadata)
