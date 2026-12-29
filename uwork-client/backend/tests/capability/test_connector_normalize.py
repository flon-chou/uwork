"""连接器归一化共享 helper 直测（transport 缺省/认证推导/key_ref 映射/Bearer 占位）。"""

from __future__ import annotations

import pytest

from uwork_kernel.capability.connector_normalize import (
    derive_auth_type_from_headers,
    derive_auth_type_from_key_refs,
    effective_transport,
    is_sse_url,
    mask_header_values,
    normalize_key_ref_map,
    placeholder_headers,
    resolve_auth_type,
)


def test_transport_url_heuristics() -> None:
    assert is_sse_url("https://x.example/sse") is True
    assert is_sse_url("https://x.example/messages/?k=1") is True
    assert is_sse_url("https://x.example/mcp") is False
    assert effective_transport("stdio", "https://x.example/sse") == "stdio"
    assert effective_transport("http", "https://x.example/sse") == "sse"
    assert effective_transport("http", "https://x.example/mcp") == "streamable-http"


def test_auth_type_derivation_and_header_masking() -> None:
    assert derive_auth_type_from_headers({}) == "none"
    assert derive_auth_type_from_headers({"Authorization": "Bearer token"}) == "bearer"
    assert derive_auth_type_from_headers({"X-Key": "value"}) == "custom-header"
    assert derive_auth_type_from_key_refs({"authorization": "ref"}) == "bearer"
    assert derive_auth_type_from_key_refs({"X-Key": "ref"}) == "custom-header"
    assert resolve_auth_type("custom-header", {"Authorization": "ref"}) == "custom-header"
    assert mask_header_values({
        "Authorization": "Bearer secret",
        "X-Key": "secret",
    }) == {"Authorization": "Bearer ", "X-Key": ""}
    assert placeholder_headers(
        ["Authorization", "X-Key"], auth_type="bearer",
    ) == {"Authorization": "Bearer ", "X-Key": ""}


def test_normalize_key_ref_map_shape() -> None:
    """name→key_ref 映射归一：缺失/null 视为未声明，非映射（数组形态）拒。"""
    assert normalize_key_ref_map(None, "headers_key_refs") == {}
    assert normalize_key_ref_map({}, "headers_key_refs") == {}
    refs = {"Authorization": "uwork:connector:abcdabcdabcd:AUTHORIZATION"}
    assert normalize_key_ref_map(refs, "headers_key_refs") == refs
    with pytest.raises(ValueError, match="数组形态已拒"):
        normalize_key_ref_map(["AUTHORIZATION"], "headers_key_refs")
    with pytest.raises(ValueError):
        normalize_key_ref_map("AUTHORIZATION", "headers_key_refs")
