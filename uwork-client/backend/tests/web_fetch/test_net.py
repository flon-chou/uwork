"""WebFetch 网络层：超时分离、内容类型、大小上限、重定向与错误分类。"""

from __future__ import annotations

import asyncio
import ssl

import httpx
import pytest

from uwork_kernel.web_fetch.net import (
    MAX_REDIRECTS,
    WEB_FETCH_MAX_BYTES,
    WEB_FETCH_TIMEOUT,
    FetchFailure,
    allowed_address,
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


@pytest.mark.parametrize(
    "url",
    [
        "http://127.0.0.1/",
        "http://127.0.0.2:8080/x",
        "http://10.0.0.5/",
        "http://172.16.0.1/",
        "http://192.168.1.10/",
        "http://169.254.169.254/latest/meta-data/",
        "http://100.64.0.1/",
        "http://198.18.0.1/",
        "http://0.0.0.0/",
        "http://[::1]/",
        "http://[fc00::1]/",
        "http://[fd00:ec2::254]/",
        "http://[fe80::1]/",
        "http://[::ffff:127.0.0.1]/",
        "http://[::ffff:10.0.0.1]/",
        "http://localhost:3000/",
        "http://sub.localhost/",
    ],
)
def test_validate_url_blocks_internal_and_metadata_targets(url: str) -> None:
    with pytest.raises(FetchFailure) as exc_info:
        validate_url(url)
    assert exc_info.value.category == "invalid"


@pytest.mark.parametrize(
    "address,expected",
    [
        ("8.8.8.8", True),
        ("1.1.1.1", True),
        ("93.184.216.34", True),
        ("2606:4700:4700::1111", True),
        ("172.32.0.1", True),
        ("198.20.0.1", True),
        ("127.0.0.1", False),
        ("10.1.2.3", False),
        ("172.16.0.1", False),
        ("192.168.0.1", False),
        ("169.254.169.254", False),
        ("100.127.255.255", False),
        ("198.19.0.1", False),
        ("0.1.2.3", False),
        ("224.0.0.1", False),
        ("::1", False),
        ("fc00::1", False),
        ("fd00:ec2::254", False),
        ("fe80::1", False),
        ("::ffff:127.0.0.1", False),
        ("::ffff:8.8.8.8", True),
        ("not-an-ip", False),
    ],
)
def test_allowed_address_matches_cloud_source_http_client(
    address: str, expected: bool
) -> None:
    assert allowed_address(address) is expected


def test_validate_url_resolves_domain_and_rejects_private_or_unknown() -> None:
    with pytest.raises(FetchFailure) as private:
        validate_url("https://internal.example/a", resolve=lambda _host: ["10.0.0.8"])
    assert private.value.category == "invalid"
    with pytest.raises(FetchFailure) as unknown:
        validate_url("https://missing.example/a", resolve=lambda _host: [])
    assert unknown.value.category == "network"
    assert validate_url(
        "https://public.example/a", resolve=lambda _host: ["93.184.216.34"]
    ) == "https://public.example/a"


async def test_fetch_page_blocks_redirect_to_private_ip_without_connecting() -> None:
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(str(request.url))
        return httpx.Response(302, headers={"location": "http://127.0.0.1/secret"})

    with pytest.raises(FetchFailure) as exc_info:
        await fetch_page(
            "https://example.com/start", transport=httpx.MockTransport(handler))
    assert exc_info.value.category == "invalid"
    assert calls == ["https://example.com/start"]


async def test_fetch_page_revalidates_redirect_domain_on_each_hop() -> None:
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(str(request.url))
        if request.url.host == "public.example":
            return httpx.Response(302, headers={"location": "https://internal.example/x"})
        return httpx.Response(200, headers={"content-type": "text/plain"}, content=b"x")

    def resolve(host: str) -> list[str]:
        return ["93.184.216.34"] if host == "public.example" else ["192.168.1.5"]

    with pytest.raises(FetchFailure) as exc_info:
        await fetch_page(
            "https://public.example/start",
            transport=httpx.MockTransport(handler),
            resolve=resolve,
        )
    assert exc_info.value.category == "invalid"
    assert calls == ["https://public.example/start"]


async def test_fetch_page_redirect_limit_counts_hops() -> None:
    calls: list[int] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        return httpx.Response(
            302, headers={"location": f"https://example.com/hop/{len(calls)}"})

    with pytest.raises(FetchFailure) as exc_info:
        await fetch_page(
            "https://example.com/start", transport=httpx.MockTransport(handler))
    assert exc_info.value.category == "http"
    assert len(calls) == MAX_REDIRECTS + 1


async def test_fetch_page_follows_relative_redirect() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/a":
            return httpx.Response(302, headers={"location": "/b"})
        assert request.url.path == "/b"
        return httpx.Response(200, headers={"content-type": "text/html"}, content=b"ok")

    page = await fetch_page(
        "https://example.com/a", transport=httpx.MockTransport(handler))
    assert page.url == "https://example.com/b"
    assert page.html == "ok"


async def test_fetch_page_pins_resolved_ip_and_does_not_reresolve(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """DNS 重绑定负例：解析一次并固定连接该 IP，连接阶段不再二次解析。"""
    received: list[str] = []

    async def handle(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        raw = await reader.readuntil(b"\r\n\r\n")
        received.append(raw.decode("latin1"))
        writer.write(
            b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n"
            b"Content-Length: 2\r\nConnection: close\r\n\r\nok"
        )
        await writer.drain()
        writer.close()
        await writer.wait_closed()

    server = await asyncio.start_server(handle, "127.0.0.1", 0)
    port = server.sockets[0].getsockname()[1]
    calls: list[str] = []

    def resolver(host: str) -> list[str]:
        calls.append(host)
        if len(calls) > 1:
            raise AssertionError("连接阶段不应二次解析 DNS（重绑定窗口）")
        return ["127.0.0.1"]

    import uwork_kernel.web_fetch.net as net_module

    original_allowed_ip = net_module._allowed_ip
    monkeypatch.setattr(
        net_module,
        "_allowed_ip",
        lambda address: str(address) == "127.0.0.1" or original_allowed_ip(address),
    )
    try:
        page = await fetch_page(
            f"http://public.example:{port}/x", resolve=resolver)
    finally:
        server.close()
        await server.wait_closed()
    assert page.html == "ok"
    assert calls == ["public.example"]
    assert received and f"Host: public.example:{port}".lower() in received[0].lower()


async def test_fetch_page_pins_each_redirect_hop_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    received: list[str] = []

    async def handle(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        raw = await reader.readuntil(b"\r\n\r\n")
        text = raw.decode("latin1")
        received.append(text)
        if "Host: first.example" in text:
            writer.write(
                b"HTTP/1.1 302 Found\r\n"
                + f"Location: http://second.example:{port}/final\r\n".encode()
                + b"Content-Length: 0\r\nConnection: close\r\n\r\n"
            )
        else:
            writer.write(
                b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n"
                b"Content-Length: 4\r\nConnection: close\r\n\r\ndone"
            )
        await writer.drain()
        writer.close()
        await writer.wait_closed()

    server = await asyncio.start_server(handle, "127.0.0.1", 0)
    port = server.sockets[0].getsockname()[1]
    calls: list[str] = []

    def resolver(host: str) -> list[str]:
        calls.append(host)
        return ["127.0.0.1"]

    import uwork_kernel.web_fetch.net as net_module

    original_allowed_ip = net_module._allowed_ip
    monkeypatch.setattr(
        net_module,
        "_allowed_ip",
        lambda address: str(address) == "127.0.0.1" or original_allowed_ip(address),
    )
    try:
        page = await fetch_page(
            f"http://first.example:{port}/start", resolve=resolver)
    finally:
        server.close()
        await server.wait_closed()
    assert page.url == f"http://second.example:{port}/final"
    assert page.html == "done"
    assert calls == ["first.example", "second.example"]
    assert len(received) == 2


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
