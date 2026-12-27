"""内置 WebFetch 工具：回执窗口续读、失败回执、日志红线、官方权限与装配。"""

from __future__ import annotations

import json
import logging
import ssl
from collections.abc import Callable
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from agentscope.message import TextBlock, ToolCallBlock, ToolResultState
from agentscope.permission import (
    PermissionBehavior,
    PermissionContext,
    PermissionEngine,
    PermissionMode,
)
from agentscope.state import AgentState
from agentscope.tool import Toolkit, ToolResponse

from uwork_kernel.web_fetch.html import html_to_text
from uwork_kernel.web_fetch.tool import RECEIPT_MAX_CHARS, WebFetchTool

_URL = "https://example.com/page"


def _handler_for(body: str) -> Callable[[httpx.Request], httpx.Response]:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            headers={"content-type": "text/html; charset=utf-8"},
            content=body.encode(),
        )

    return handler


def _tool(body: str) -> WebFetchTool:
    return WebFetchTool(transport=httpx.MockTransport(_handler_for(body)))


def _text_of(chunk: Any) -> str:
    return str(chunk.content[0].text)


async def test_tool_contract_and_official_read_only_fast_path() -> None:
    tool = WebFetchTool()
    assert tool.name == "WebFetch"
    assert tool.is_read_only is True
    assert tool.is_concurrency_safe is True
    assert tool.input_schema["required"] == ["url"]

    for mode in (PermissionMode.DEFAULT, PermissionMode.EXPLORE, PermissionMode.DONT_ASK):
        decision = await PermissionEngine(PermissionContext(mode=mode)).check_permission(
            tool, {"url": _URL}
        )
        assert decision.behavior == PermissionBehavior.ALLOW


async def test_small_page_returns_whole_with_metadata() -> None:
    raw = "<html><head><title>Small</title></head><body><p>hello web</p></body></html>"
    chunk = await _tool(raw).call(url=_URL)
    assert chunk.state == ToolResultState.SUCCESS
    assert _text_of(chunk) == "# Small\n\nhello web"
    assert chunk.metadata == {"url": _URL, "title": "Small"}
    assert "已截断" not in _text_of(chunk)


async def test_large_page_windowed_with_resume_marker() -> None:
    raw = (
        "<html><head><title>Big</title></head><body><p>"
        + "x" * 45_000
        + "</p></body></html>"
    )
    full = html_to_text(raw)
    assert len(full) > RECEIPT_MAX_CHARS
    tool = _tool(raw)

    first = await tool.call(url=_URL)
    assert first.state == ToolResultState.SUCCESS
    receipt = _text_of(first)
    assert receipt.startswith(full[:RECEIPT_MAX_CHARS])
    marker = receipt.removeprefix(full[:RECEIPT_MAX_CHARS])
    assert f"共 {len(full)} 字符" in marker
    assert f"start_index={RECEIPT_MAX_CHARS} 续读" in marker
    assert first.metadata == {"url": _URL, "title": "Big"}

    second = await tool.call(url=_URL, start_index=RECEIPT_MAX_CHARS)
    assert second.state == ToolResultState.SUCCESS
    assert _text_of(second).startswith(
        full[RECEIPT_MAX_CHARS : RECEIPT_MAX_CHARS * 2]
    )

    tail_start = len(full) - 5
    tail = await tool.call(url=_URL, start_index=tail_start)
    assert tail.state == ToolResultState.SUCCESS
    assert _text_of(tail) == full[tail_start:]
    assert "已截断" not in _text_of(tail)


async def test_input_validation_and_out_of_range_start_index() -> None:
    tool = _tool("<html><body><p>short page</p></body></html>")
    assert "url 为空" in _text_of(await tool.call(url=""))
    assert "URL 无效" in _text_of(await tool.call(url="ftp://example.com/x"))
    assert "start_index" in _text_of(await tool.call(url=_URL, start_index=-1))
    assert "start_index" in _text_of(
        await tool.call(url=_URL, start_index="2")  # type: ignore[arg-type]
    )
    total = len(html_to_text("<html><body><p>short page</p></body></html>"))
    over = await tool.call(url=_URL, start_index=total + 10)
    assert over.state == ToolResultState.ERROR
    assert "超出正文长度" in _text_of(over)
    assert str(total) in _text_of(over)


async def test_empty_extraction_is_success_without_body() -> None:
    raw = "<html><head></head><body><script>secret()</script></body></html>"
    chunk = await _tool(raw).call(url=_URL)
    assert chunk.state == ToolResultState.SUCCESS
    assert "未从页面提取到正文内容" in _text_of(chunk)
    assert chunk.metadata == {"url": _URL, "title": ""}
    assert "secret" not in _text_of(chunk)


async def test_failure_receipts_capped_and_logged_without_url_or_body(
    caplog: pytest.LogCaptureFixture,
) -> None:
    secret_marker = "UNIQUE_SECRET_MARKER"
    url = f"https://example.com/{secret_marker}?token={secret_marker}"

    def timeout_handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectTimeout("connect timed out")

    with caplog.at_level(logging.WARNING, logger="uwork_kernel.web_fetch.tool"):
        chunk = await WebFetchTool(
            transport=httpx.MockTransport(timeout_handler)
        ).call(url=url)
    assert chunk.state == ToolResultState.ERROR
    receipt = _text_of(chunk)
    assert len(receipt) <= 300
    assert "example.com" in receipt
    assert "请求超时" in receipt
    assert "curl" not in receipt.lower()
    assert secret_marker not in receipt
    logs = "\n".join(record.getMessage() for record in caplog.records)
    assert "web_fetch.failed" in logs
    assert "category=timeout" in logs
    assert "duration_ms=" in logs
    assert secret_marker not in logs
    assert "example.com" not in logs

    def status_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(403, content=b"SECRET_BODY", request=request)

    status_chunk = await WebFetchTool(
        transport=httpx.MockTransport(status_handler)
    ).call(url=_URL)
    assert status_chunk.state == ToolResultState.ERROR
    assert "HTTP 403" in _text_of(status_chunk)
    assert "SECRET_BODY" not in _text_of(status_chunk)

    def content_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, headers={"content-type": "application/pdf"}, content=b"%PDF")

    content_chunk = await WebFetchTool(
        transport=httpx.MockTransport(content_handler)
    ).call(url=_URL)
    assert content_chunk.state == ToolResultState.ERROR
    assert "不支持的内容类型" in _text_of(content_chunk)


async def test_meta_charset_decodes_legacy_chinese_page() -> None:
    html_bytes = (
        '<html><head><meta charset="gbk"><title>中文标题</title></head>'
        "<body><p>中文正文</p></body></html>"
    ).encode("gbk")

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200, headers={"content-type": "text/html"}, content=html_bytes
        )

    chunk = await WebFetchTool(transport=httpx.MockTransport(handler)).call(url=_URL)
    assert chunk.state == ToolResultState.SUCCESS
    assert "中文标题" in _text_of(chunk)
    assert "中文正文" in _text_of(chunk)
    assert chunk.metadata == {"url": _URL, "title": "中文标题"}


async def test_ssl_failure_has_no_verify_downgrade_retry() -> None:
    calls: list[int] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        wrapped = httpx.ConnectError("tls handshake failed")
        wrapped.__cause__ = ssl.SSLCertVerificationError(
            1, "[SSL: CERTIFICATE_VERIFY_FAILED]"
        )
        raise wrapped

    chunk = await WebFetchTool(transport=httpx.MockTransport(handler)).call(url=_URL)
    assert chunk.state == ToolResultState.ERROR
    assert calls == [1]
    assert "TLS 证书校验失败" in _text_of(chunk)


async def test_toolkit_preserves_metadata_for_monitor_adapter() -> None:
    raw = "<html><head><title>Small</title></head><body><p>hello web</p></body></html>"
    toolkit = Toolkit(tools=[_tool(raw)])
    call = ToolCallBlock(id="c1", name="WebFetch", input=json.dumps({"url": _URL}))
    chunks = [chunk async for chunk in toolkit.call_tool(call, AgentState(session_id="s-1"))]
    response = chunks[-1]
    assert isinstance(response, ToolResponse)
    assert response.state == ToolResultState.SUCCESS
    assert response.metadata == {"url": _URL, "title": "Small"}
    assert isinstance(response.content[0], TextBlock)
    assert response.content[0].text == "# Small\n\nhello web"


async def test_connector_wiring_assembles_webfetch_with_askuser() -> None:
    from uwork_kernel.assembly.connectors import build_connector_wiring

    async def attachment_tools(
        user_id: str, agent_id: str, session_id: str
    ) -> list[Any]:
        return []

    async def no_workspace_id(
        user_id: str, agent_id: str, session_id: str
    ) -> str | None:
        return None

    _preheat, _round_factory, factory = build_connector_wiring(
        connectors=SimpleNamespace(),
        pending=None,
        bus=None,
        workspace_manager=SimpleNamespace(),
        account_id="acct",
        attachment_tools=attachment_tools,
        workspace_id_of=no_workspace_id,
    )
    tools = await factory("user", "agent", "session")
    names = [tool.name for tool in tools]
    assert "AskUser" in names
    assert "WebFetch" in names
