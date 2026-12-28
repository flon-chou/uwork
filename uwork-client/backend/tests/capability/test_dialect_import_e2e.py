"""S3 方言导入端到端集成与负例（§3.20.5）。

Claude Code / Qoder / WorkDeck 方言 zip → import/preview（dialect/skipped/授权披露
正确）→ create_custom confirmed 导入 → 标准容器安装 → 共享提取组件落固定目录可用 →
hooks/bin/cli 跳过披露；负例：未确认拒、非法方言拒、凭证明文拒、零明文。
"""

from __future__ import annotations

import json
import sqlite3
import zipfile
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from uwork_kernel.api.custom import build_custom_router
from uwork_kernel.capability.dialect import CAPABILITY_DIALECT_INVALID
from uwork_kernel.capability.plugin_manifest import (
    MCP_SCHEMA_1_1_0,
    PLUGIN_SCHEMA_1_1_0,
    component_capability_id,
    parse_plugin_manifest,
)
from uwork_kernel.connector.directory import ConnectorDirectory
from uwork_kernel.installer.core import CapabilityInstaller

ACCOUNT = "qz4m2xk7ab3c"
SCHEMA_1_0_0 = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json"
MCP_SCHEMA_1_0_0 = "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json"
SECRET_VALUE = "raw-secret-value-should-not-land"


@pytest.fixture
def env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    root = tmp_path / "data-root"
    root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(root))
    account_dir = root / "accounts" / ACCOUNT
    from uwork_kernel.platform.db import init_databases

    init_databases(account_dir)
    installer = CapabilityInstaller(
        root, scope="account", account_dir=account_dir,
        before_install=lambda: None,
    )
    app = FastAPI()
    app.include_router(build_custom_router(installer, signing_secret=b"s3-e2e-secret"))
    return root, account_dir, TestClient(app)


def _zip(root: Path, name: str, files: dict[str, bytes]) -> Path:
    cache = root / "cache" / "browser-downloads"
    cache.mkdir(parents=True, exist_ok=True)
    path = cache / name
    with zipfile.ZipFile(path, "w") as zf:
        for fname, data in files.items():
            zf.writestr(fname, data)
    return path


def _skill(name: str, desc: str = "演示技能") -> bytes:
    return f"---\nname: {name}\ndescription: {desc}\n---\nbody\n".encode()


def _rows(account_dir: Path) -> list[sqlite3.Row]:
    with sqlite3.connect(account_dir / "platform.db") as conn:
        conn.row_factory = sqlite3.Row
        return list(conn.execute(
            "SELECT * FROM business_capability_install WHERE scope='account'"
        ).fetchall())


def _preview(client: TestClient, archive: Path) -> dict:
    resp = client.post("/v1/capabilities/import/preview",
                       json={"archive_path": str(archive)})
    assert resp.status_code == 200, resp.text
    return resp.json()


def _import(client: TestClient, archive: Path, *, confirmed: bool = True) -> dict:
    resp = client.post("/v1/capabilities/custom", json={
        "kind": "plugin",
        "payload": {"archive_path": str(archive)},
        "origin": "custom",
        "confirmed": confirmed,
        "method": "import",
    })
    assert resp.status_code == 200, resp.text
    return resp.json()


def _assert_no_plaintext(account_dir: Path) -> None:
    for path in account_dir.rglob("*"):
        if path.is_file():
            assert SECRET_VALUE.encode() not in path.read_bytes(), path


def _claude_zip(root: Path) -> Path:
    return _zip(root, "claude-e2e.zip", {
        ".claude-plugin/plugin.json": json.dumps({
            "name": "claude-e2e",
            "version": "1.0.0",
            "displayName": "Claude 端到端",
            "description": "claude dialect e2e",
        }).encode(),
        "skills/greet/SKILL.md": _skill("greet"),
        ".mcp.json": json.dumps({"mcpServers": {
            "srv": {"command": "node", "args": ["s.js"],
                    "env": {"API_TOKEN": SECRET_VALUE}},
            "evt": {"url": "https://x.example/sse",
                    "headers": {"Authorization": f"Bearer {SECRET_VALUE}"}},
        }}).encode(),
        "commands/status.md": b"---\ndescription: status\n---\nstatus\n",
        "agents/reviewer.md": b"---\ndescription: reviewer\n---\nreview\n",
        "hooks/hooks.json": json.dumps({"PreToolUse": []}).encode(),
        "bin/tool.sh": b"#!/bin/sh\n",
    })


def test_claude_code_e2e_preview_import_components(env) -> None:
    root, account_dir, client = env
    archive = _claude_zip(root)
    body = _preview(client, archive)
    assert body["kind"] == "plugin"
    assert body["dialect"] == "claude-code"
    assert "hooks" in body["skipped"] and "bin" in body["skipped"]
    assert body["display_name"] == "Claude 端到端"
    labels = {item["label"]: item["values"] for item in body["authorization"]}
    assert {"skill:greet", "connector:srv", "connector:evt",
            "command:status", "agent:reviewer"} <= set(labels["组件绑定"])
    assert _rows(account_dir) == []  # 预览不落盘

    result = _import(client, archive)
    plugin_cid = result["capability_id"]
    rows = {row["capability_id"]: row for row in _rows(account_dir)}
    plugin_row = rows[plugin_cid]
    assert plugin_row["origin_ref"] == "未验证发布者"
    plugin_dir = account_dir / str(plugin_row["directory"])
    manifest = parse_plugin_manifest(plugin_dir)  # 安装产物仍是标准容器
    assert manifest.name == "claude-e2e"
    plugin = json.loads((plugin_dir / "plugin.json").read_text(encoding="utf-8"))
    assert plugin["$schema"] == PLUGIN_SCHEMA_1_1_0
    assert plugin["extensions"]["com.uwork"]["source"] == {"dialect": "claude-code"}
    assert (plugin_dir / "com.uwork/commands/status.md").is_file()
    assert (plugin_dir / "com.uwork/agents/reviewer.md").is_file()
    assert not (plugin_dir / "hooks").exists()
    assert not (plugin_dir / "bin").exists()
    mcp = json.loads((plugin_dir / "mcp.json").read_text(encoding="utf-8"))
    assert mcp["$schema"] == MCP_SCHEMA_1_1_0
    assert mcp["mcpServers"]["srv"]["type"] == "stdio"
    assert mcp["mcpServers"]["srv"]["env"] == {"API_TOKEN": ""}
    assert mcp["mcpServers"]["evt"]["type"] == "sse"

    # 共享提取组件：技能/连接器落固定目录并可解析
    skill_cid = component_capability_id("skill", "greet")
    srv_cid = component_capability_id("connector", "srv")
    evt_cid = component_capability_id("connector", "evt")
    assert (account_dir / "capabilities/skills" / skill_cid / "SKILL.md").is_file()
    for cid in (srv_cid, evt_cid):
        conn_dir = account_dir / "capabilities/connectors" / cid
        assert (conn_dir / "connector.json").is_file()
        spec = ConnectorDirectory.load(conn_dir)
        assert spec.capability_id == cid
        assert cid in rows and rows[cid]["origin"] == "plugin_component"
    srv_manifest = json.loads(
        (account_dir / "capabilities/connectors" / srv_cid / "connector.json")
        .read_text(encoding="utf-8"))
    assert srv_manifest["transport"] == "stdio"
    assert srv_manifest["env_key_refs"] == {
        "API_TOKEN": f"uwork:connector:{srv_cid}:API_TOKEN"}
    evt_spec = ConnectorDirectory.load(account_dir / "capabilities/connectors" / evt_cid)
    assert evt_spec.transport == "sse"
    assert evt_spec.auth_type == "bearer"
    _assert_no_plaintext(account_dir)


def test_qoder_e2e_guided_setup_and_components(env) -> None:
    root, account_dir, client = env
    archive = _zip(root, "qoder-e2e.zip", {
        ".qoder-plugin/plugin.json": json.dumps({
            "name": "qoder-e2e",
            "displayName": "Qoder 端到端",
            "version": "1.0.0",
            "descriptionZh": "Qoder 方言",
            "tags": ["office"],
        }).encode(),
        "skills/review/SKILL.md": _skill("review"),
        ".mcp.json": json.dumps({"mcpServers": {
            "钉钉文档": {
                "type": "guided-setup",
                "_setup": {
                    "url": "https://aihub.dingtalk.com/#/mcp",
                    "description": "open and paste",
                    "descriptionZh": "打开配置页并粘贴",
                },
            },
            "local": {"command": "npx", "args": ["-y", "@demo/server"]},
        }}).encode(),
        "commands/check.md": b"---\ndescription: check\n---\ncheck\n",
    })
    body = _preview(client, archive)
    assert body["dialect"] == "qoder"
    assert body["skipped"] == []
    assert body["display_name"] == "Qoder 端到端"
    labels = {item["label"]: item["values"] for item in body["authorization"]}
    assert {"skill:review", "connector:local", "command:check"} <= set(labels["组件绑定"])
    assert labels["配置引导"] == ["钉钉文档：https://aihub.dingtalk.com/#/mcp"]
    assert labels["配置凭证键"] == ["钉钉文档:CONFIG"]

    result = _import(client, archive)
    rows = {row["capability_id"]: row for row in _rows(account_dir)}
    plugin_dir = account_dir / str(rows[result["capability_id"]]["directory"])
    plugin = json.loads((plugin_dir / "plugin.json").read_text(encoding="utf-8"))
    guide = plugin["extensions"]["com.uwork"]["setup_guide"]["钉钉文档"]
    guide_cid = component_capability_id("connector", "钉钉文档")
    assert guide["capability_id"] == guide_cid
    assert guide["credential_keys"][0]["key_ref"] == (
        f"uwork:connector:{guide_cid}:CONFIG")
    mcp = json.loads((plugin_dir / "mcp.json").read_text(encoding="utf-8"))
    assert list(mcp["mcpServers"]) == ["local"]  # guided-setup 不伪造成可加载 server
    assert (account_dir / "capabilities/connectors"
            / component_capability_id("connector", "local") / "connector.json").is_file()
    assert not (account_dir / "capabilities/connectors" / guide_cid).exists()


def test_workdeck_e2e_cli_skipped_and_mcp_normalized(env) -> None:
    root, account_dir, client = env
    archive = _zip(root, "workdeck-e2e.zip", {
        "plugin.json": json.dumps({
            "$schema": SCHEMA_1_0_0,
            "name": "workdeck.e2e",
            "version": "1.0.0",
            "extensions": {"io.workdeck": {"displayName": "WorkDeck 端到端"}},
        }).encode(),
        "mcp.json": json.dumps({
            "$schema": MCP_SCHEMA_1_0_0,
            "mcpServers": {"docs": {"type": "stdio", "command": "./bin/docs-server"}},
        }).encode(),
        "skills/report/SKILL.md": _skill("report"),
        "bin/dws": b"#!/bin/sh\n",
        "io.workdeck/cli.json": json.dumps({
            "binaryName": "dws", "entry": "bin/dws", "runtime": "shell",
        }).encode(),
        "io.workdeck/auth.json": json.dumps({"credentials": []}).encode(),
        "hooks.json": json.dumps({"Stop": []}).encode(),
    })
    body = _preview(client, archive)
    assert body["dialect"] == "workdeck"
    assert {"bin", "cli", "hooks"} <= set(body["skipped"])
    assert body["display_name"] == "WorkDeck 端到端"

    result = _import(client, archive)
    rows = {row["capability_id"]: row for row in _rows(account_dir)}
    plugin_dir = account_dir / str(rows[result["capability_id"]]["directory"])
    plugin = json.loads((plugin_dir / "plugin.json").read_text(encoding="utf-8"))
    assert plugin["$schema"] == PLUGIN_SCHEMA_1_1_0
    assert plugin["displayName"] == "WorkDeck 端到端"
    assert plugin["extensions"]["com.uwork"]["source"] == {"dialect": "workdeck"}
    assert not (plugin_dir / "bin").exists()
    assert not (plugin_dir / "io.workdeck").exists()
    assert not (plugin_dir / "hooks.json").exists()
    manifest = parse_plugin_manifest(plugin_dir)
    assert manifest.mcp_servers[0].transport == "stdio"
    assert (account_dir / "capabilities/skills"
            / component_capability_id("skill", "report") / "SKILL.md").is_file()


# —— 负例 ——


def test_unconfirmed_dialect_import_rejected(env) -> None:
    root, account_dir, client = env
    archive = _claude_zip(root)
    resp = client.post("/v1/capabilities/custom", json={
        "kind": "plugin",
        "payload": {"archive_path": str(archive)},
        "origin": "custom",
        "confirmed": False,
        "method": "import",
    })
    assert resp.status_code == 409, resp.text
    assert resp.json()["detail"]["code"] == "CAPABILITY_CONFIRM_REQUIRED"
    assert _rows(account_dir) == []


def test_unknown_dialect_preview_and_import_rejected(env) -> None:
    root, account_dir, client = env
    archive = _zip(root, "unknown-dialect.zip", {
        "plugin.json": json.dumps({
            "$schema": SCHEMA_1_0_0, "name": "no-workdeck-extension",
        }).encode(),
    })
    preview = client.post("/v1/capabilities/import/preview",
                          json={"archive_path": str(archive)})
    assert preview.status_code == 422, preview.text
    assert preview.json()["detail"]["code"] == CAPABILITY_DIALECT_INVALID
    resp = client.post("/v1/capabilities/custom", json={
        "kind": "plugin",
        "payload": {"archive_path": str(archive)},
        "origin": "custom",
        "confirmed": True,
        "method": "import",
    })
    assert resp.status_code == 422, resp.text
    assert resp.json()["detail"]["code"] == CAPABILITY_DIALECT_INVALID
    assert _rows(account_dir) == []


def test_dialect_skill_plaintext_secret_rejected(env) -> None:
    root, account_dir, client = env
    archive = _zip(root, "dialect-secret.zip", {
        ".claude-plugin/plugin.json": json.dumps({"name": "leak-plugin"}).encode(),
        "skills/leak/SKILL.md": (
            b"---\nname: leak\ndescription: leak\n---\nuse token=sk-live-abcdef1234567890\n"
        ),
    })
    resp = client.post("/v1/capabilities/custom", json={
        "kind": "plugin",
        "payload": {"archive_path": str(archive)},
        "origin": "custom",
        "confirmed": True,
        "method": "import",
    })
    assert resp.status_code == 422, resp.text
    assert resp.json()["detail"]["code"] == "CAPABILITY_CUSTOM_SCAN_REJECTED"
    assert _rows(account_dir) == []
