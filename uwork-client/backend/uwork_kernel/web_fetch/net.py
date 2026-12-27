"""WebFetch 网络层：匿名 HTTP GET、超时分离、内容类型/大小上限与失败分类。

按 QwenPaw 口径只校验 http/https 与主机名并跟随重定向；不拦截本机/内网地址。
不自动重试、不关闭 TLS 校验重试（避免静默弱化安全面）；失败只以分类摘要
回传，不把异常原文或响应正文带入回执与日志。
"""

from __future__ import annotations

import re
import ssl
from dataclasses import dataclass
from urllib.parse import urlsplit

import httpx

# 超时分离：不可达站 connect 快速失败，慢站 read 有独立窗口
WEB_FETCH_TIMEOUT = httpx.Timeout(connect=5.0, read=15.0, write=10.0, pool=5.0)
WEB_FETCH_MAX_BYTES = 5 * 1024 * 1024
WEB_FETCH_ERROR_MAX_CHARS = 300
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


def validate_url(raw: str) -> str:
    """按 QwenPaw 口径校验 URL：非空且为带主机名的 http/https 地址。"""
    target = raw.strip()
    if not target:
        raise FetchFailure("invalid", "url 为空")
    try:
        parts = urlsplit(target)
    except ValueError as exc:
        raise FetchFailure("invalid", "URL 无法解析") from exc
    if parts.scheme.lower() not in ("http", "https") or not parts.hostname:
        raise FetchFailure("invalid", "仅支持带主机名的 http/https URL")
    return target


async def fetch_page(
    url: str,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> FetchedPage:
    """抓取页面文本；内容类型/状态码/大小校验不通过抛 ``FetchFailure``。"""
    target = validate_url(url)
    async with httpx.AsyncClient(
        timeout=WEB_FETCH_TIMEOUT,
        follow_redirects=True,
        transport=transport,
        trust_env=False,
    ) as client:
        async with client.stream("GET", target, headers=_FETCH_HEADERS) as response:
            status = response.status_code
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
