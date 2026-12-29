"""WebFetch 网络层：匿名 HTTP GET、超时分离、内容类型/大小上限与失败分类。

目标地址复用云端 ``SourceHttpClient`` 判据：拒绝回环/私网/链路本地/云元数据/CGNAT/
基准段/IPv6 ULA/IPv4-mapped 内嵌私网等地址；重定向手动逐跳跟随（最多 5 跳）并逐跳
重验（先验后连）；域名解析一次并校验后把同一地址钉扎到连接（自定义 httpcore 网络
后端直连解析 IP，Host/SNI 保持原主机名，不再二次解析）。不自动重试、不关闭 TLS 校验
重试（避免静默弱化安全面）；失败只以分类摘要回传，不把异常原文或响应正文带入回执与日志。
"""

from __future__ import annotations

import ipaddress
import re
import socket
import ssl
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any
from urllib.parse import urljoin, urlsplit

import httpcore
import httpx

# 超时分离：不可达站 connect 快速失败，慢站 read 有独立窗口
WEB_FETCH_TIMEOUT = httpx.Timeout(connect=5.0, read=15.0, write=10.0, pool=5.0)
WEB_FETCH_MAX_BYTES = 5 * 1024 * 1024
WEB_FETCH_ERROR_MAX_CHARS = 300
MAX_REDIRECTS = 5
_REDIRECT_STATUS = frozenset({301, 302, 303, 307, 308})
_BLOCKED_MESSAGE = "目标地址不被允许（内网/回环/元数据等目标已拒）"
_IPLiteral = ipaddress.IPv4Address | ipaddress.IPv6Address
HostResolver = Callable[[str], list[str]]
_FETCH_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/120.0.0.0 Safari/537.36"
    ),
}
_ALLOWED_CONTENT_PREFIXES = ("text/", "application/xhtml", "application/xml")
_META_CHARSET = re.compile(
    rb"<meta[^>]*charset\s*=\s*[\"']?\s*([a-zA-Z0-9_\-]+)", re.IGNORECASE
)


class FetchFailure(RuntimeError):
    """可分类的抓取失败（供失败回执与日志分类使用，不携带页面正文）。"""

    def __init__(self, category: str, detail: str) -> None:
        super().__init__(detail)
        self.category = category
        self.detail = detail


@dataclass(frozen=True, slots=True)
class FetchedPage:
    url: str
    html: str


def _allowed_ip(address: _IPLiteral) -> bool:
    """与云端 SourceHttpClient.allowedAddress 同判据（IPv4-mapped 按内嵌 IPv4 判定）。"""
    if isinstance(address, ipaddress.IPv6Address):
        if address.ipv4_mapped is not None:
            return _allowed_ip(address.ipv4_mapped)
        if (address.is_loopback or address.is_unspecified
                or address.is_link_local or address.is_site_local
                or address.is_multicast):
            return False
        if (address.packed[0] & 0xFE) == 0xFC:  # fc00::/7（含云元数据 IPv6 ULA）
            return False
        return True
    if (address.is_loopback or address.is_unspecified
            or address.is_link_local or address.is_multicast
            or address.is_private):
        return False
    first, second = address.packed[0], address.packed[1]
    if first == 0:  # 0.0.0.0/8（本网络）
        return False
    if first == 100 and (second & 0xC0) == 64:  # 100.64.0.0/10（CGNAT）
        return False
    if first == 198 and (second & 0xFE) == 18:  # 198.18.0.0/15（基准测试）
        return False
    return True


def allowed_address(raw: str) -> bool:
    """单个 IP 字面量准入判定（非 IP 返回 False）。"""
    try:
        address = ipaddress.ip_address(raw)
    except ValueError:
        return False
    return _allowed_ip(address)


def _parse_ip_literal(host: str) -> _IPLiteral | None:
    try:
        return ipaddress.ip_address(host)
    except ValueError:
        return None


def system_resolve(host: str) -> list[str]:
    """系统 DNS 解析（测试经注入 resolver 替换，保持离线确定性）。"""
    try:
        infos = socket.getaddrinfo(host, None, type=socket.SOCK_STREAM)
    except OSError:
        return []
    addresses: list[str] = []
    for info in infos:
        addr = info[4][0]
        if isinstance(addr, str) and addr not in addresses:
            addresses.append(addr)
    return addresses


def _validated_addresses(host: str, resolve: HostResolver) -> list[str]:
    addresses = resolve(host)
    if not addresses:
        raise FetchFailure("network", "网络连接失败")
    allowed: list[str] = []
    for raw_address in addresses:
        try:
            parsed = ipaddress.ip_address(raw_address)
        except ValueError as exc:
            raise FetchFailure("invalid", _BLOCKED_MESSAGE) from exc
        if not _allowed_ip(parsed):
            raise FetchFailure("invalid", _BLOCKED_MESSAGE)
        allowed.append(str(parsed))
    return allowed


def _validate_target(
    raw: str, *, resolve: HostResolver | None = None
) -> tuple[str, tuple[str, str] | None]:
    """校验 URL 与目标地址；域名解析一次返回（主机名, 钉扎 IP）。"""
    target = raw.strip()
    if not target:
        raise FetchFailure("invalid", "url 为空")
    try:
        parts = urlsplit(target)
    except ValueError as exc:
        raise FetchFailure("invalid", "URL 无法解析") from exc
    if parts.scheme.lower() not in ("http", "https") or not parts.hostname:
        raise FetchFailure("invalid", "仅支持带主机名的 http/https URL")
    host = parts.hostname.rstrip(".")
    if not host:
        raise FetchFailure("invalid", "仅支持带主机名的 http/https URL")
    literal = _parse_ip_literal(host)
    if literal is not None:
        if not _allowed_ip(literal):
            raise FetchFailure("invalid", _BLOCKED_MESSAGE)
        return target, None
    if host.lower() == "localhost" or host.lower().endswith(".localhost"):
        raise FetchFailure("invalid", _BLOCKED_MESSAGE)
    if resolve is not None:
        addresses = _validated_addresses(host, resolve)
        return target, (host.lower(), addresses[0])
    return target, None


def validate_url(raw: str, *, resolve: HostResolver | None = None) -> str:
    """校验 URL 与目标地址：http/https＋主机名，拒本机/内网/元数据等目标。"""
    return _validate_target(raw, resolve=resolve)[0]


class _PinnedNetworkBackend(httpcore.AsyncNetworkBackend):
    """按已解析并校验的 IP 直连（不再二次解析；TLS SNI 仍由 httpcore 用原主机名）。"""

    def __init__(
        self,
        address: str,
        inner: httpcore.AsyncNetworkBackend | None = None,
    ) -> None:
        self._address = address
        self._inner = inner if inner is not None else httpcore.AnyIOBackend()

    async def connect_tcp(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options: Any = None,
    ) -> httpcore.AsyncNetworkStream:
        return await self._inner.connect_tcp(
            self._address,
            port,
            timeout=timeout,
            local_address=local_address,
            socket_options=socket_options,
        )

    async def connect_unix_socket(
        self,
        path: str,
        timeout: float | None = None,
        socket_options: Any = None,
    ) -> httpcore.AsyncNetworkStream:
        return await self._inner.connect_unix_socket(
            path, timeout=timeout, socket_options=socket_options)

    async def sleep(self, seconds: float) -> None:
        await self._inner.sleep(seconds)


class _PinnedAsyncTransport(httpx.AsyncHTTPTransport):
    """httpx 传输：把本次请求主机连接固定到已校验 IP，保留 Host 与 SNI。"""

    def __init__(self, address: str) -> None:
        super().__init__(trust_env=False)
        limits = httpx.Limits()
        self._pool = httpcore.AsyncConnectionPool(
            ssl_context=httpx.create_ssl_context(trust_env=False),
            max_connections=limits.max_connections,
            max_keepalive_connections=limits.max_keepalive_connections,
            keepalive_expiry=limits.keepalive_expiry,
            http1=True,
            http2=False,
            retries=0,
            network_backend=_PinnedNetworkBackend(address),
        )


async def fetch_page(
    url: str,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
    resolve: HostResolver | None = None,
) -> FetchedPage:
    """抓取页面文本；重定向逐跳重验目标地址；失败分类抛 ``FetchFailure``。

    注入自定义 transport（测试桩）且未显式给 resolver 时跳过 DNS 解析校验；
    真实网络路径始终解析主机并拒绝内网/回环等地址，且将校验通过的地址钉扎到连接。
    """
    resolver = resolve
    if resolver is None and transport is None:
        resolver = system_resolve
    current = url
    for hop in range(MAX_REDIRECTS + 1):
        # 真实网络路径：每跳解析一次并校验，再把同一地址钉扎到连接（防 DNS 重绑定）
        pin_resolver = resolver if transport is None else resolve
        current, pin = _validate_target(current, resolve=pin_resolver)
        hop_transport: httpx.AsyncBaseTransport
        if transport is not None:
            hop_transport = transport
        elif pin is not None:
            hop_transport = _PinnedAsyncTransport(pin[1])
        else:
            hop_transport = httpx.AsyncHTTPTransport(trust_env=False)
        async with httpx.AsyncClient(
            timeout=WEB_FETCH_TIMEOUT,
            follow_redirects=False,
            transport=hop_transport,
            trust_env=False,
        ) as client:
            async with client.stream("GET", current, headers=_FETCH_HEADERS) as response:
                status = response.status_code
                if status in _REDIRECT_STATUS:
                    location = response.headers.get("location")
                    if location:
                        if hop == MAX_REDIRECTS:
                            raise FetchFailure("http", "重定向次数过多")
                        try:
                            current = urljoin(str(response.url), location)
                        except ValueError as exc:
                            raise FetchFailure("invalid", "URL 无法解析") from exc
                        continue
                if not 200 <= status < 300:
                    reason = response.reason_phrase or ""
                    detail = f"HTTP {status} {reason}".strip()
                    raise FetchFailure("http", detail)
                raw_content_type = response.headers.get("content-type") or ""
                content_type = raw_content_type.split(";", 1)[0].strip().lower()
                if content_type and not content_type.startswith(
                    _ALLOWED_CONTENT_PREFIXES
                ):
                    raise FetchFailure(
                        "content", f"不支持的内容类型：{content_type[:80]}"
                    )
                declared = response.headers.get("content-length")
                if declared is not None:
                    try:
                        if int(declared) > WEB_FETCH_MAX_BYTES:
                            raise FetchFailure("too_large", "页面内容超过 5 MiB 上限")
                    except ValueError:
                        pass
                buffer = bytearray()
                async for chunk in response.aiter_bytes():
                    if len(buffer) + len(chunk) > WEB_FETCH_MAX_BYTES:
                        raise FetchFailure("too_large", "页面内容超过 5 MiB 上限")
                    buffer.extend(chunk)
                html = _decode_body(bytes(buffer), response.charset_encoding)
                return FetchedPage(url=str(response.url), html=html)
    raise FetchFailure("http", "重定向次数过多")


def _meta_charset(body: bytes) -> str | None:
    """从 HTML 头部嗅探 ``<meta charset>``（覆盖仅 meta 声明编码的中文旧站）。"""
    match = _META_CHARSET.search(body[:4096])
    if match is None:
        return None
    return match.group(1).decode("ascii").lower()


def _decode_body(body: bytes, header_charset: str | None) -> str:
    """响应头 charset → meta charset → UTF-8 严格/容错回退。"""
    candidates: list[str] = []
    if header_charset:
        candidates.append(header_charset)
    meta = _meta_charset(body)
    if meta:
        candidates.append(meta)
    candidates.append("utf-8")
    for encoding in dict.fromkeys(candidates):
        try:
            return body.decode(encoding)
        except (LookupError, UnicodeDecodeError):
            continue
    return body.decode("utf-8", errors="replace")


def _is_ssl_error(exc: BaseException) -> bool:
    current: BaseException | None = exc
    while current is not None:
        if isinstance(current, ssl.SSLError):
            return True
        if "SSL" in type(current).__name__:
            return True
        current = current.__cause__
    return False


def classify_exception(exc: BaseException) -> FetchFailure:
    """异常 → 失败分类（固定文案；不采用异常 message 以防泄露 URL/正文）。"""
    if isinstance(exc, FetchFailure):
        return exc
    if isinstance(exc, httpx.TimeoutException):
        return FetchFailure("timeout", "请求超时")
    if _is_ssl_error(exc):
        return FetchFailure("certificate", "TLS 证书校验失败")
    if isinstance(exc, httpx.ProxyError):
        return FetchFailure("proxy", "代理连接失败")
    if isinstance(exc, httpx.HTTPError):
        return FetchFailure("network", "网络连接失败")
    return FetchFailure("other", f"抓取失败（{type(exc).__name__}）")


def failure_receipt(url: str, failure: FetchFailure) -> str:
    """失败回执：主机名＋分类原因单行，≤300 字符（不含路径/查询/凭据）。"""
    try:
        host = (urlsplit(url).hostname or "").strip()[:120]
    except ValueError:
        host = ""
    text = f"WebFetch 失败：{host or '目标'}：{failure.detail}"
    return text[:WEB_FETCH_ERROR_MAX_CHARS]
