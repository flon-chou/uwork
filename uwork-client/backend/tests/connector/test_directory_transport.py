"""连接器 transport/auth_type/SSE 适配判据（S1-B 风险①②；§3.2.2）。"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from agentscope.mcp import HttpMCPConfig

from uwork_kernel.connector.directory import (
    CONNECTOR_MANIFEST_INVALID,
    ConnectorDirectory,
    ConnectorError,
    ConnectorSpec,
    build_configs,
)
from uwork_kernel.connector.runtime import ConnectorRuntime
from uwork_kernel.connector.secrets import runtime_headers

CID_HTTP = "connbbbbb333"
CID_SSE = "connsssss444"
KEY_AUTH = f"uwork:connector:{CID_HTTP}:AUTHORIZATION"
KEY_SSE = f"uwork:connector:{CID_SSE}:AUTHORIZATION"


def _write(tmp_path: Path, cid: str, manifest: dict[str, Any]) -> Path:
    import tempfile

    # 目录名即能力 ID（ConnectorDirectory.load 以目录名作 capability_id）
    root = Path(tempfile.mkdtemp(dir=tmp_path))
    directory = root / cid
    directory.mkdir()
    (directory / "connector.json").write_text(
        json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
    return directory


def _http_manifest(**extra: Any) -> dict[str, Any]:
    return {
        "mcp_type": "http",
        "url": "https://parse.internal/mcp",
        "headers_key_refs": {"X-API-Key": f"uwork:connector:{CID_HTTP}:API_KEY"},
        "credential_keys": [{"key": "API_KEY", "name": "X-API-Key"}],
    } | extra


def _sse_manifest() -> dict[str, Any]:
    return {
        "mcp_type": "http",
        "transport": "sse",
        "url": "https://mcp.example.invalid/sse",
        "headers_key_refs": {"Authorization": KEY_SSE},
        "credential_keys": [{"key": "AUTHORIZATION", "name": "Authorization"}],
    }


def test_bearer_auth_type_derived_from_headers(tmp_path: Path) -> None:
    """风险①：connector.json 缺 auth_type 时由 headers 推导（Authorization→bearer）。"""
    directory = _write(tmp_path, CID_HTTP, _http_manifest(
        headers_key_refs={"Authorization": KEY_AUTH},
        credential_keys=[{"key": "AUTHORIZATION", "name": "Authorization"}],
    ))
    spec = ConnectorDirectory.load(directory)
    assert spec.auth_type == "bearer"

    custom = _write(tmp_path, CID_HTTP, _http_manifest())
    assert ConnectorDirectory.load(custom).auth_type == "custom-header"

    none = _write(tmp_path, CID_HTTP, {
        "mcp_type": "http", "url": "https://parse.internal/mcp",
    })
    assert ConnectorDirectory.load(none).auth_type == "none"


def test_auth_type_explicit_value_wins(tmp_path: Path) -> None:
    directory = _write(tmp_path, CID_HTTP, _http_manifest(
        auth_type="custom-header",
        headers_key_refs={"Authorization": KEY_AUTH},
        credential_keys=[{"key": "AUTHORIZATION", "name": "Authorization"}],
    ))
    assert ConnectorDirectory.load(directory).auth_type == "custom-header"


def test_bearer_derived_auth_type_restores_bearer_prefix(tmp_path: Path) -> None:
    """风险①闭合：推导出的 bearer 使 secrets 前缀拼接恢复 Bearer 语义。"""
    directory = _write(tmp_path, CID_HTTP, _http_manifest(
        headers_key_refs={"Authorization": KEY_AUTH},
        credential_keys=[{"key": "AUTHORIZATION", "name": "Authorization"}],
    ))
    spec = ConnectorDirectory.load(directory)
    headers = runtime_headers(spec, lambda ref: "raw-token")
    assert headers == {"Authorization": "Bearer raw-token"}


def test_transport_sse_consumed(tmp_path: Path) -> None:
    """显式 sse 被消费为 ConnectorSpec.transport，不再回落 URL 启发式默认值。"""
    spec = ConnectorDirectory.load(_write(tmp_path, CID_SSE, _sse_manifest()))
    assert spec.transport == "sse"
    # 官方仅检查 URL 路径：query 不影响 SSE 判定
    query_spec = ConnectorDirectory.load(_write(tmp_path, CID_SSE, _sse_manifest() | {
        "url": "https://mcp.example.invalid/sse?key=1",
    }))
    assert query_spec.transport == "sse"


def test_transport_default_and_validation(tmp_path: Path) -> None:
    spec = ConnectorDirectory.load(_write(tmp_path, CID_HTTP, _http_manifest()))
    assert spec.transport == "streamable-http"

    stdio = _write(tmp_path, CID_HTTP, {
        "mcp_type": "stdio", "command": "/bin/echo", "transport": "stdio",
    })
    assert ConnectorDirectory.load(stdio).transport == "stdio"

    for bad in (
        _http_manifest(transport="sse"),  # sse 但 URL 非 /sse 或 /messages/ 结尾
        _http_manifest(transport="streamable-http", url="https://h.invalid/sse"),
        _http_manifest(transport="websocket"),
        {"mcp_type": "stdio", "command": "/bin/echo", "transport": "sse"},
    ):
        directory = _write(tmp_path, CID_HTTP, bad)
        with pytest.raises(ConnectorError) as ei:
            ConnectorDirectory.load(directory)
        assert ei.value.code == CONNECTOR_MANIFEST_INVALID


def test_streamable_http_build_config_keeps_headers_empty(tmp_path: Path) -> None:
    """streamable-http 凭证走官方 set_runtime_headers，静态配置零凭证。"""
    directory = _write(tmp_path, CID_HTTP, _http_manifest())
    (spec,) = [ConnectorDirectory.load(directory)]
    (cfg,) = build_configs(
        [spec], header_provider=lambda _spec: {"X-API-Key": "must-not-embed"})
    assert isinstance(cfg, HttpMCPConfig)
    assert cfg.headers == {}


def test_sse_build_config_embeds_initial_headers(tmp_path: Path) -> None:
    """SSE 凭证注入经初始 HttpMCPConfig.headers（官方 set_runtime_headers 拒 SSE）。"""
    spec = ConnectorDirectory.load(_write(tmp_path, CID_SSE, _sse_manifest()))
    (cfg,) = build_configs(
        [spec], header_provider=lambda _spec: runtime_headers(spec, lambda _ref: "tok"))
    assert isinstance(cfg, HttpMCPConfig)
    assert cfg.headers == {"Authorization": "Bearer tok"}
    (bare,) = build_configs([spec])
    assert isinstance(bare, HttpMCPConfig) and bare.headers == {}


async def test_runtime_sse_injects_initial_headers_and_refreshes_by_rebuild() -> None:
    class Workspace:
        state_root = "."

        def __init__(self) -> None:
            self.default_mcps: list[Any] = []
            self.added: list[Any] = []
            self.removed: list[str] = []

        async def add_mcp(self, client: Any, **_kwargs: Any) -> Any:
            self.added.append(client)
            return client

        async def remove_mcp(self, name: str, **_kwargs: Any) -> None:
            self.removed.append(name)

        async def list_mcps(self, **_kwargs: Any) -> list[Any]:
            return []

    secrets = {KEY_SSE: "first"}
    spec = ConnectorSpec(
        capability_id=CID_SSE,
        mcp_type="http",
        transport="sse",
        url="https://mcp.example.invalid/sse",
        headers_key_refs={"Authorization": KEY_SSE},
        credential_keys=(),
    )
    runtime = ConnectorRuntime(
        basedir=Path("."), user_id="a", secret_fetch=secrets.__getitem__)
    await runtime.apply([spec])
    assert runtime.default_mcps[0].mcp_config.headers == {"Authorization": "first"}
    workspace = Workspace()
    await runtime._add_client(workspace, "a", "s", CID_SSE)  # type: ignore[arg-type]
    assert workspace.added[-1].mcp_config.headers == {"Authorization": "first"}
    # SSE 不走默认模板继承：工作区模板按当前凭证重建
    assert workspace.default_mcps[0].mcp_config.headers == {"Authorization": "first"}

    secrets[KEY_SSE] = "second"
    result = await runtime.apply([spec], refresh_existing=True)
    assert result["errors"] == []
    assert workspace.removed == [CID_SSE]
    assert workspace.added[-1].mcp_config.headers == {"Authorization": "second"}


async def test_set_headers_skips_sse_client() -> None:
    """SSE 客户端调用官方 set_runtime_headers 会 ValueError；运行时必须跳过。"""
    from agentscope.mcp import MCPClient

    client = MCPClient(
        name=CID_SSE,
        is_stateful=False,
        mcp_config=HttpMCPConfig(
            url="https://mcp.example.invalid/sse", headers={"Authorization": "t"}),
    )
    spec = ConnectorSpec(
        capability_id=CID_SSE,
        mcp_type="http",
        transport="sse",
        url="https://mcp.example.invalid/sse",
        headers_key_refs={"Authorization": KEY_SSE},
    )
    runtime = ConnectorRuntime(
        basedir=Path("."), user_id="a", secret_fetch=lambda _ref: "t")
    await runtime._set_headers(None, client, spec)  # type: ignore[arg-type]
