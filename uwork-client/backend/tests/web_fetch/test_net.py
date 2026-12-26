"""WebFetch 网络层：超时分离、内容类型、大小上限、重定向与错误分类。"""

from __future__ import annotations

import ssl

import httpx
import pytest

from uwork_kernel.web_fetch.net import (
    WEB_FETCH_MAX_BYTES,
    WEB_FETCH_TIMEOUT,
    FetchFailure,
    classify_exception,
    failure_receipt,
    fetch_page,
    validate_url,
)


async def test_timeout_separates_connect_read_write_pool() -> None:
    assert (
        WEB_FETCH_TIMEOUT.connect,
        WEB_FETCH_TIMEOUT.read,
        WEB_FETCH_TIMEOUT.write,
        WEB_FETCH_TIMEOUT.pool,
    ) == (5.0, 15.0, 10.0, 5.0)


async def test_fetch_page_returns_html_and_final_url_after_redirect() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/start":
            return httpx.Response(302, headers={"location": "https://example.com/final"})
        assert str(request.url) == "https://example.com/final"
        return httpx.Response(
            200,
            headers={"content-type": "text/html; charset=utf-8"},
            content="<title>Hi</title><p>正文</p>".encode(),
        )

    page = await fetch_page("https://example.com/start", transport=httpx.MockTransport(handler))
    assert page.url == "https://example.com/final"
    assert "正文" in page.html


async def test_unsupported_content_type_is_failure() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, headers={"content-type": "application/pdf"}, content=b"%PDF")

    with pytest.raises(FetchFailure) as exc_info:
        await fetch_page("https://example.com/file.pdf", transport=httpx.MockTransport(handler))
    assert exc_info.value.category == "content"
    assert "application/pdf" in exc_info.value.detail


async def test_http_error_status_is_failure_with_code() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(403, request=request)

    with pytest.raises(FetchFailure) as exc_info:
        await fetch_page("https://example.com/denied", transport=httpx.MockTransport(handler))
    assert exc_info.value.category == "http"
    assert "HTTP 403" in exc_info.value.detail


async def test_body_over_cap_is_failure() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            headers={"content-type": "text/plain"},
            content=b"x" * (WEB_FETCH_MAX_BYTES + 1),
        )

    with pytest.raises(FetchFailure) as exc_info:
        await fetch_page("https://example.com/big", transport=httpx.MockTransport(handler))
    assert exc_info.value.category == "too_large"


async def test_ssl_error_single_request_no_verify_downgrade() -> None:
    calls: list[int] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        raise ssl.SSLCertVerificationError(1, "[SSL: CERTIFICATE_VERIFY_FAILED]")

    with pytest.raises(ssl.SSLCertVerificationError):
        await fetch_page("https://example.com/secure", transport=httpx.MockTransport(handler))
    assert calls == [1]


def test_validate_url_rejects_empty_or_non_http() -> None:
    for raw in ("", "   ", "ftp://example.com/x", "https:///no-host", "example.com"):
        with pytest.raises(FetchFailure) as exc_info:
            validate_url(raw)
        assert exc_info.value.category == "invalid"
    assert validate_url(" https://example.com/a?b=1 ") == "https://example.com/a?b=1"


def test_classify_exception_maps_timeout_ssl_proxy_http_and_other() -> None:
    assert classify_exception(httpx.ConnectTimeout("t")).category == "timeout"
    assert classify_exception(ssl.SSLCertVerificationError(1, "bad")).category == "certificate"
    wrapped = httpx.ConnectError("tls failed")
    wrapped.__cause__ = ssl.SSLCertVerificationError(1, "bad")
    assert classify_exception(wrapped).category == "certificate"
    assert classify_exception(httpx.ProxyError("proxy")).category == "proxy"
    assert classify_exception(httpx.ConnectError("down")).category == "network"
    other = classify_exception(RuntimeError("boom"))
    assert other.category == "other"
    assert "RuntimeError" in other.detail
    failure = FetchFailure("http", "HTTP 403")
    assert classify_exception(failure) is failure


def test_failure_receipt_is_bounded_and_host_only() -> None:
    long_host = "h" * 400 + ".example.com"
    receipt = failure_receipt(
        f"https://{long_host}/secret?token=abc",
        FetchFailure("timeout", "请求超时"),
    )
    assert len(receipt) <= 300
    assert receipt.startswith("WebFetch 失败：")
    assert "请求超时" in receipt
    assert "secret" not in receipt
    assert "token" not in receipt
    assert "abc" not in receipt
