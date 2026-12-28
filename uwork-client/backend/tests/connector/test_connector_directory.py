"""连接器目录适配器判据（T-b07；§3.2.2/§3.10；GUARDRAIL-19 红验；C1 运行时注入）。

- 扫描→构造（官方 StdioMCPConfig/HttpMCPConfig，类型面=P-10f 核证）→注入
  （新工作区 default_mcps／既有工作区经公开 add_mcp 持久化）；
- 契约锚（§3.10 2026-12-02 纠错）：env_key_refs/headers_key_refs 为 name→key_ref
  映射；数组形态拒 CONNECTOR_MANIFEST_INVALID；auth_type 与键元数据同锚解析；
- 运行时（§3.18 D11）：ConnectorRuntime 按交集重建 default_mcps 活列表并对既有
  工作区已分叉会话 add_mcp/remove_mcp；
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
from agentscope.app.workspace_manager import LocalWorkspaceManager
from agentscope.mcp import HttpMCPConfig, MCPClient, StdioMCPConfig
from agentscope.workspace import LocalWorkspace

from tests.support.paths import BACKEND
from uwork_kernel.connector.directory import (
    CONNECTOR_CREDENTIAL_IN_MANIFEST,
    CONNECTOR_MANIFEST_INVALID,
    ConnectorDirectory,
    ConnectorError,
    build_clients,
    build_configs,
    existing_agent_ids,
    load_specs,
    scan_credential_plaintext,
)
from uwork_kernel.connector.runtime import ConnectorRuntime
from uwork_kernel.connector.secrets import runtime_headers

CID_STDIO = "connaaaaa222"
CID_HTTP = "connbbbbb333"


def _make_connector(root: Path, cid: str, manifest: dict) -> Path:
    directory = root / "capabilities" / "connectors" / cid
    directory.mkdir(parents=True, exist_ok=True)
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
            "auth_type": "none",
            "env_key_refs": {"PARSER_TOKEN": f"uwork:connector:{CID_STDIO}:PARSER_TOKEN"},
            "credential_keys": [{"key": "PARSER_TOKEN", "name": "PARSER_TOKEN",
                                 "description": "解析服务令牌", "isRequired": True,
                                 "isSecret": True, "prefix": ""}],
            "permissions": ["document.read"]}


def _http_manifest() -> dict:
    return {"mcp_type": "http", "url": "https://parse.internal/mcp",
            "auth_type": "custom-header",
            "headers_key_refs": {"X-API-Key": f"uwork:connector:{CID_HTTP}:API_KEY"},
            "credential_keys": [{"key": "API_KEY", "name": "X-API-Key",
                                 "description": "租户密钥", "isRequired": True,
                                 "isSecret": True, "prefix": ""}],
            "timeout": 15}


# —— 扫描 ——


def test_scan_parses_manifests(data_root: Path) -> None:
    _make_connector(data_root, CID_STDIO, _stdio_manifest())
    _make_connector(data_root, CID_HTTP, _http_manifest())
    specs = ConnectorDirectory.scan(data_root / "capabilities" / "connectors")
    by_id = {s.capability_id: s for s in specs}
    assert by_id[CID_STDIO].mcp_type == "stdio"
    # §3.10 纠错锚：name→key_ref 映射（非数组）
    assert by_id[CID_STDIO].env_key_refs == {
        "PARSER_TOKEN": f"uwork:connector:{CID_STDIO}:PARSER_TOKEN"}
    assert by_id[CID_STDIO].auth_type == "none"
    assert by_id[CID_STDIO].credential_keys[0].name == "PARSER_TOKEN"
    assert by_id[CID_STDIO].credential_keys[0].description == "解析服务令牌"
    assert by_id[CID_HTTP].mcp_type == "http"
    assert by_id[CID_HTTP].url == "https://parse.internal/mcp"
    assert by_id[CID_HTTP].auth_type == "custom-header"
    assert by_id[CID_HTTP].headers_key_refs == {
        "X-API-Key": f"uwork:connector:{CID_HTTP}:API_KEY"}
    # 非连接器目录不扫（边界）
    assert ConnectorDirectory.scan(data_root / "capabilities" / "skills") == []


def test_scan_validates_optional_declared_name(data_root: Path) -> None:
    """入口清单 name（V38）：可选；存在须字符串/非空/≤128，畸形拒；合法与缺失均通过。"""
    for bad in (123, "", "   ", "x" * 129):
        _make_connector(data_root, CID_STDIO, _stdio_manifest() | {"name": bad})
        with pytest.raises(ConnectorError) as ei:
            ConnectorDirectory.scan(data_root / "capabilities" / "connectors")
        assert ei.value.code == CONNECTOR_MANIFEST_INVALID

    _make_connector(data_root, CID_STDIO, _stdio_manifest() | {"name": "fetch"})
    (spec,) = ConnectorDirectory.scan(data_root / "capabilities" / "connectors")
    assert spec.capability_id == CID_STDIO

    for valid in (_stdio_manifest() | {"name": None}, _stdio_manifest()):
        _make_connector(data_root, CID_STDIO, valid)
        (spec,) = ConnectorDirectory.scan(data_root / "capabilities" / "connectors")
        assert spec.capability_id == CID_STDIO


def test_scan_rejects_legacy_array_key_refs(data_root: Path) -> None:
    """旧数组形态负例（开发期不留兼容）：含空数组亦拒 CONNECTOR_MANIFEST_INVALID。"""
    for key_refs in (["uwork:connector:cnnaaaaaaaa:API_KEY"], []):
        manifest = _stdio_manifest() | {"env_key_refs": key_refs}
        _make_connector(data_root, CID_STDIO, manifest)
        with pytest.raises(ConnectorError) as ei:
            ConnectorDirectory.scan(data_root / "capabilities" / "connectors")
        assert ei.value.code == CONNECTOR_MANIFEST_INVALID


def test_scan_rejects_oauth2_reserved(data_root: Path) -> None:
    """oauth2 为预留（本期不支持）：内核解析即拒（fail-closed）。"""
    _make_connector(data_root, CID_HTTP, _http_manifest() | {"auth_type": "oauth2"})
    with pytest.raises(ConnectorError) as ei:
        ConnectorDirectory.scan(data_root / "capabilities" / "connectors")
    assert ei.value.code == CONNECTOR_MANIFEST_INVALID


def test_scan_rejects_malformed_credential_keys(data_root: Path) -> None:
    for bad in ("not-a-list", [{"name": "X"}], [{"key": "A", "name": "X", "isRequired": "yes"}]):
        manifest = _http_manifest() | {"credential_keys": bad}
        _make_connector(data_root, CID_HTTP, manifest)
        with pytest.raises(ConnectorError) as ei:
            ConnectorDirectory.scan(data_root / "capabilities" / "connectors")
        assert ei.value.code == CONNECTOR_MANIFEST_INVALID


def test_scan_rejects_invalid_credential_prefix(data_root: Path) -> None:
    """SEC3 M2／§3.17 D9：解析面 prefix 同锚——无 CR/LF、可见 ASCII、≤32；非法即拒。"""
    for bad in ("Bearer\r\nX-Evil: 1", "Bearer\n", "令牌", "A" * 33, 123):
        manifest = _http_manifest() | {"credential_keys": [{
            "key": "API_KEY", "name": "X-API-Key", "prefix": bad}]}
        _make_connector(data_root, CID_HTTP, manifest)
        with pytest.raises(ConnectorError) as ei:
            ConnectorDirectory.scan(data_root / "capabilities" / "connectors")
        assert ei.value.code == CONNECTOR_MANIFEST_INVALID

    # 合法前缀（含空格）与缺失/null 均可解析
    for good in ("Bearer ", "Basic ", None):
        manifest = _http_manifest() | {"credential_keys": [{
            "key": "API_KEY", "name": "X-API-Key", "prefix": good}]}
        _make_connector(data_root, CID_HTTP, manifest)
        (spec,) = ConnectorDirectory.scan(data_root / "capabilities" / "connectors")
        assert spec.credential_keys[0].prefix == (good or "")


def test_load_reads_single_capability_dir(data_root: Path) -> None:
    directory = _make_connector(data_root, CID_HTTP, _http_manifest())
    (directory / "capability.json").write_text(
        json.dumps({"capability_id": CID_HTTP, "display_name": "检索连接器"}),
        encoding="utf-8",
    )
    spec = ConnectorDirectory.load(directory)
    assert spec.capability_id == CID_HTTP and spec.auth_type == "custom-header"
    assert spec.display_name == "检索连接器"
    (specs,) = load_specs([directory])
    assert specs == spec


# —— 构造（官方类型面，P-10f） ——


def test_build_configs_official_types(data_root: Path) -> None:
    _make_connector(data_root, CID_STDIO, _stdio_manifest())
    _make_connector(data_root, CID_HTTP, _http_manifest())
    specs = ConnectorDirectory.scan(data_root / "capabilities" / "connectors")
    resolved = build_configs(specs)
    stdio = next(c for c in resolved if isinstance(c, StdioMCPConfig))
    http = next(c for c in resolved if isinstance(c, HttpMCPConfig))
    assert stdio.command == "/bin/echo" and stdio.args == ["--serve"]
    # §3.18 间接层：静态 env 恒空（凭证只经 spawn-env 换取，不落 .mcp）
    assert stdio.env == {}
    assert http.url == "https://parse.internal/mcp"
    # §1.4 红线：静态配置不落凭证（add_mcp 会持久化 mcp_config）；http 凭证只走运行时头
    assert http.headers == {}
    assert http.timeout == 15.0
    http_spec = next(s for s in specs if s.capability_id == CID_HTTP)
    assert runtime_headers(http_spec, lambda ref: f"secret-of-{ref}") == {
        "X-API-Key": f"secret-of-uwork:connector:{CID_HTTP}:API_KEY"}


def test_build_clients_and_add_mcp_injection(data_root: Path) -> None:
    _make_connector(data_root, CID_STDIO, _stdio_manifest())
    _make_connector(data_root, CID_HTTP, _http_manifest())
    specs = ConnectorDirectory.scan(data_root / "capabilities" / "connectors")
    clients = build_clients(specs)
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


def test_build_configs_stdio_override_for_launcher(data_root: Path) -> None:
    """stdio 声明凭证：装配面以启动器命令替换真实 command/args，env 保持空。"""
    _make_connector(data_root, CID_STDIO, _stdio_manifest())
    specs = ConnectorDirectory.scan(data_root / "capabilities" / "connectors")
    (config,) = build_configs(
        specs, stdio_override=lambda spec: ("/opt/uwork-connector-launch",
                                            ["--spawn-token", "t-1"]))
    assert isinstance(config, StdioMCPConfig)
    assert config.command == "/opt/uwork-connector-launch"
    assert config.args == ["--spawn-token", "t-1"] and config.env == {}


# —— 运行时增量注入（§3.18 D11） ——


async def test_runtime_injects_and_revokes_existing_workspace(data_root: Path) -> None:
    """http 模板随 apply 更新并作用于既有会话默认面；停用后下一轮可见面清空。"""
    account_dir = data_root / "accounts" / "acct"
    account_dir.mkdir(parents=True)
    workdir = account_dir / "agentA"
    (workdir / "skills").mkdir(parents=True)
    (account_dir / "agents" / workdir.name / "skills").mkdir(parents=True, exist_ok=True)
    _make_connector(data_root, CID_HTTP, _http_manifest())
    specs = ConnectorDirectory.scan(data_root / "capabilities" / "connectors")
    live: list[MCPClient] = []
    manager = LocalWorkspaceManager(basedir=str(account_dir))
    runtime = ConnectorRuntime(basedir=account_dir, user_id="acct",
                               manager=manager, default_mcps=live,
                               secret_fetch=lambda ref: "tok")
    workspace = await manager.get_workspace("acct", "agentA", "s1")

    first = await runtime.apply(specs)
    assert first["errors"] == []
    assert [c.name for c in live] == [CID_HTTP]  # 活列表（新工作区播种面）
    await runtime.prepare_session(workspace, "agentA", "s1")
    assert [c.name for c in await workspace.list_mcps(
        agent_id="agentA", session_id="s1")] == [CID_HTTP]
    assert not (workdir / ".mcp").exists()  # 声明不落盘

    second = await runtime.apply([])  # 停用/卸载：下一轮默认面清空
    assert live == []
    assert second["errors"] == []
    assert await workspace.list_mcps(agent_id="agentA", session_id="s1") == []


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
    """适配器分层（C2/间接层）：目录解析面 connector_directory＋凭证声明面
    connector_secrets＋运行时注入面 connector_runtime；其余内核模块一律不得触碰
    agentscope.mcp（AgentScope 升级只影响这三个文件）。"""
    kernel = BACKEND / "uwork_kernel"
    adapter_modules = {"connector_directory.py", "connector_secrets.py",
                       "connector_runtime.py"}
    offenders = [
        path.relative_to(kernel)
        for path in sorted(kernel.glob("*.py"))
        if path.name not in adapter_modules
        and re.search(r"from agentscope\.mcp|import agentscope\.mcp",
                      path.read_text(encoding="utf-8"))]
    assert offenders == []

def test_existing_agent_ids_does_not_depend_on_official_skill_dir(tmp_path: Path) -> None:
    """既有 agent 枚举不再依赖官方技能分区目录（自持技能目录上线后该目录会被清理）。"""
    (tmp_path / "agents" / "a1" / "skills").mkdir(parents=True)
    (tmp_path / "agents" / "a2" / "sessions").mkdir(parents=True)
    (tmp_path / "agents" / "stray.txt").write_text("x", encoding="utf-8")
    assert existing_agent_ids(tmp_path) == ["a1", "a2"]
