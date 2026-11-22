"""连接器目录适配器判据（T-b07；§3.2.2/§3.10；GUARDRAIL-19 红验）。

- 扫描→构造（官方 StdioMCPConfig/HttpMCPConfig，类型面=P-10f 核证）→注入
  （新工作区 default_mcps／既有工作区经公开 add_mcp 持久化）；
- 凭证运行时从钥匙串取 key_ref（注入 env/headers），目录内零凭证；
- GUARDRAIL-19 红验：连接器目录全树扫描无凭证明文；清单含明文即拒；
- 唯一适配模块：agentscope.mcp 仅本模块触碰（AgentScope 升级只影响此文件）。
"""

from __future__ import annotations

import asyncio
import json
import re
from pathlib import Path

import pytest
from agentscope.mcp import HttpMCPConfig, MCPClient, StdioMCPConfig
from agentscope.workspace import LocalWorkspace

from uwork_kernel.connector_directory import (
    CONNECTOR_CREDENTIAL_IN_MANIFEST,
    ConnectorDirectory,
    ConnectorError,
    build_clients,
    build_configs,
    scan_credential_plaintext,
)

CID_STDIO = "connaaaaa222"
CID_HTTP = "connbbbbb333"


def _make_connector(root: Path, cid: str, manifest: dict) -> Path:
    directory = root / "capabilities" / "connectors" / cid
    directory.mkdir(parents=True)
    (directory / "connector.json").write_text(
        json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
    return directory


@pytest.fixture
def data_root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    root = tmp_path / "data-root"
    root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(root))
    return root


def _stdio_manifest() -> dict:
    return {"mcp_type": "stdio", "command": "/bin/echo", "args": ["--serve"],
            "env_key_refs": {"PARSER_TOKEN": "uwork/connector/parser"},
            "permissions": ["document.read"]}


def _http_manifest() -> dict:
    return {"mcp_type": "http", "url": "https://parse.internal/mcp",
            "headers_key_refs": {"Authorization": "uwork/connector/parse"},
            "timeout": 15}


# —— 扫描 ——


def test_scan_parses_manifests(data_root: Path) -> None:
    _make_connector(data_root, CID_STDIO, _stdio_manifest())
    _make_connector(data_root, CID_HTTP, _http_manifest())
    specs = ConnectorDirectory.scan(data_root / "capabilities" / "connectors")
    by_id = {s.capability_id: s for s in specs}
    assert by_id[CID_STDIO].mcp_type == "stdio"
    assert by_id[CID_STDIO].env_key_refs == {"PARSER_TOKEN": "uwork/connector/parser"}
    assert by_id[CID_HTTP].mcp_type == "http"
    assert by_id[CID_HTTP].url == "https://parse.internal/mcp"
    # 非连接器目录不扫（边界）
    assert ConnectorDirectory.scan(data_root / "capabilities" / "skills") == []


# —— 构造（官方类型面，P-10f） ——


def test_build_configs_official_types(data_root: Path) -> None:
    _make_connector(data_root, CID_STDIO, _stdio_manifest())
    _make_connector(data_root, CID_HTTP, _http_manifest())
    specs = ConnectorDirectory.scan(data_root / "capabilities" / "connectors")
    resolved = build_configs(specs, secret_fetch=lambda ref: f"secret-of-{ref}")
    stdio = next(c for c in resolved if isinstance(c, StdioMCPConfig))
    http = next(c for c in resolved if isinstance(c, HttpMCPConfig))
    assert stdio.command == "/bin/echo" and stdio.args == ["--serve"]
    assert stdio.env == {"PARSER_TOKEN": "secret-of-uwork/connector/parser"}
    assert http.url == "https://parse.internal/mcp"
    assert http.headers == {"Authorization": "secret-of-uwork/connector/parse"}
    assert http.timeout == 15.0


def test_build_clients_and_add_mcp_injection(data_root: Path) -> None:
    _make_connector(data_root, CID_STDIO, _stdio_manifest())
    _make_connector(data_root, CID_HTTP, _http_manifest())
    specs = ConnectorDirectory.scan(data_root / "capabilities" / "connectors")
    clients = build_clients(specs, secret_fetch=lambda ref: "x")
    assert len(clients) == 2 and all(isinstance(c, MCPClient) for c in clients)
    by_name = {c.name: c for c in clients}
    assert by_name[CID_STDIO].is_stateful is True  # 官方：stdio 强制 stateful
    assert by_name[CID_HTTP].is_stateful is False
    # 既有工作区：经公开 add_mcp 注入（持久化；http 无状态不经握手——
    # 官方实现仅对 stateful 客户端即时 connect）
    ws = LocalWorkspace(workdir=str(data_root / "account" / "agents" / "a1"))
    asyncio.run(_inject_all(ws, [by_name[CID_HTTP]]))
    persisted = json.loads(
        (data_root / "account" / "agents" / "a1" / ".mcp").read_text(encoding="utf-8"))
    entries = persisted["mcps"]["agent1"]["s1"]
    assert any(entry["name"] == CID_HTTP for entry in entries)


async def _inject_all(ws: LocalWorkspace, clients: list[MCPClient]) -> None:
    for client in clients:
        await ws.add_mcp(client, agent_id="agent1", session_id="s1")


def test_build_configs_without_fetcher_leaves_refs_unresolved(data_root: Path) -> None:
    """未配置钥匙串桥（主进程基建位）：构造仍成，凭证留待运行时。"""
    _make_connector(data_root, CID_HTTP, _http_manifest())
    specs = ConnectorDirectory.scan(data_root / "capabilities" / "connectors")
    (config,) = build_configs(specs)
    assert isinstance(config, HttpMCPConfig) and config.headers == {}


# —— GUARDRAIL-19：目录内零凭证明文 ——


def test_directory_tree_has_no_credentials(data_root: Path) -> None:
    _make_connector(data_root, CID_STDIO, _stdio_manifest())
    _make_connector(data_root, CID_HTTP, _http_manifest())
    leaks = scan_credential_plaintext(
        data_root / "capabilities" / "connectors")
    assert leaks == []


def test_manifest_with_plaintext_rejected(data_root: Path) -> None:
    manifest = _http_manifest() | {"headers": {"Authorization": "Bearer sk-live-abcdef0123456789"}}
    _make_connector(data_root, CID_HTTP, manifest)
    with pytest.raises(ConnectorError) as ei:
        ConnectorDirectory.scan(data_root / "capabilities" / "connectors")
    assert getattr(ei.value, "code", "") == CONNECTOR_CREDENTIAL_IN_MANIFEST


def test_plaintext_scan_detects_leak(data_root: Path) -> None:
    directory = _make_connector(data_root, CID_STDIO, _stdio_manifest())
    (directory / "notes.txt").write_text("token=sk-live-abcdef0123456789", encoding="utf-8")
    leaks = scan_credential_plaintext(data_root / "capabilities" / "connectors")
    assert [p.name for p in leaks] == ["notes.txt"]


# —— 唯一适配模块（dep-direction 断言：agentscope.mcp 仅本模块触碰） ——


def test_connector_directory_is_sole_mcp_adapter() -> None:
    kernel = Path(__file__).resolve().parents[1] / "uwork_kernel"
    offenders = [
        path.relative_to(kernel)
        for path in sorted(kernel.glob("*.py"))
        if path.name != "connector_directory.py"
        and re.search(r"from agentscope\.mcp|import agentscope\.mcp",
                      path.read_text(encoding="utf-8"))]
    assert offenders == []
