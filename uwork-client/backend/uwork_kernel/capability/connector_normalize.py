"""连接器声明归一化共享 helper（§3.2.2/§3.20.1/§3.20.5）。

transport 缺省按官方 URL 路径启发式（`/sse` 或 `/messages/` 结尾为 sse，否则
streamable-http）；auth_type 由显式声明或 headers/headers_key_refs 推导；
标准 mcp.json 凭证值不复制，仅保留 Bearer 方案前缀供提取器推导 bearer。
方言归一化、表单装配、组件提取与目录解析四处共用本模块杜绝口径漂移。
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from urllib.parse import urlsplit

AUTH_TYPES = ("none", "bearer", "custom-header")  # oauth2 预留：本期内核不支持即拒
HTTP_TRANSPORTS = ("streamable-http", "sse")


def is_sse_url(url: str) -> bool:
    """官方 MCPClient._is_sse 的 URL 路径启发式（仅看 path，query 不影响）。"""
    path = urlsplit(url).path
    return path.endswith("/sse") or path.endswith("/messages/")


def effective_transport(mcp_type: str, url: str | None) -> str:
    if mcp_type == "stdio":
        return "stdio"
    return "sse" if is_sse_url(url or "") else "streamable-http"


def derive_auth_type_from_headers(headers: object) -> str:
    """由标准 mcp.json headers 声明值推导（Authorization 以 Bearer 开头 → bearer）。"""
    if not isinstance(headers, Mapping) or not headers:
        return "none"
    for raw_name, value in headers.items():
        if (
            str(raw_name).lower() == "authorization"
            and isinstance(value, str)
            and value.strip().lower().startswith("bearer")
        ):
            return "bearer"
    return "custom-header"


def derive_auth_type_from_key_refs(headers_key_refs: object) -> str:
    """由 connector.json headers_key_refs 键名推导（Authorization → bearer）。"""
    if not isinstance(headers_key_refs, Mapping) or not headers_key_refs:
        return "none"
    if any(str(name).lower() == "authorization" for name in headers_key_refs):
        return "bearer"
    return "custom-header"


def resolve_auth_type(explicit: object, headers_key_refs: object) -> str:
    """显式 auth_type 优先，缺省按 headers_key_refs 推导（调用方负责非法值拒绝）。"""
    if explicit is None:
        return derive_auth_type_from_key_refs(headers_key_refs)
    return str(explicit)


def normalize_key_ref_map(raw: object, field_name: str) -> dict[str, str]:
    """name→key_ref 映射归一（§3.10 纠错同锚）：缺失/null 视为未声明；

    非映射（含数组形态）抛 ValueError，由调用方映射为各自域错误码。
    """
    if raw is None:
        return {}
    if not isinstance(raw, Mapping):
        raise ValueError(f"{field_name} 须为 name→key_ref 映射（数组形态已拒）")
    return {str(name): str(ref) for name, ref in raw.items()}


def mask_header_values(values: Mapping[str, object]) -> dict[str, str]:
    """标准 mcp.json headers 占位（零凭证值；仅 Bearer 方案保留前缀）。"""
    return {
        str(name): (
            "Bearer "
            if isinstance(value, str) and value.strip().lower().startswith("bearer")
            else ""
        )
        for name, value in values.items()
    }


def placeholder_headers(names: Iterable[str], *, auth_type: str) -> dict[str, str]:
    """表单 headers_key_refs 键名→标准 mcp.json 占位（bearer 仅 Authorization 留前缀）。"""
    return {
        str(name): (
            "Bearer "
            if auth_type == "bearer" and str(name).lower() == "authorization"
            else ""
        )
        for name in names
    }
