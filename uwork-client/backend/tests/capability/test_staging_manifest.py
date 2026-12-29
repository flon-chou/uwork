"""导入解析投影与授权披露直测（staging_manifest；§3.20.5）。"""

from __future__ import annotations

import json
from pathlib import Path

from uwork_kernel.capability.staging_manifest import (
    authorization,
    display_name,
    plugin_bindings,
    scan_payload,
)


def test_plugin_display_falls_back_to_plugin_json(tmp_path: Path) -> None:
    contents = {"plugin.json": json.dumps({
        "name": "demo", "displayName": "演示插件",
    }).encode()}
    assert display_name(tmp_path / "archive.zip", "plugin", contents) == "演示插件"


def test_plugin_bindings_include_com_uwork_commands_and_agents() -> None:
    entries = (
        "com.uwork/agents/reviewer.md",
        "com.uwork/commands/status.md",
        "plugin.json",
        "skills/greet/SKILL.md",
    )
    contents = {"mcp.json": json.dumps({
        "mcpServers": {"srv": {"type": "stdio", "command": "s"}},
    }).encode()}
    bindings = plugin_bindings(contents, entries)
    assert bindings == [
        "agent:reviewer", "command:status", "skill:greet", "connector:srv",
    ]
    items = authorization("plugin", {
        **contents,
        "plugin.json": json.dumps({
            "$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
            "name": "p",
        }).encode(),
    }, entries, "P")
    assert items[0] == {"label": "组件绑定", "values": bindings}
    assert {"label": "连接器 srv · 命令", "values": ["s"]} in items


def test_plugin_bindings_include_cli_and_hooks() -> None:
    entries = (
        "com.uwork/cli/cli.json",
        "hooks.json",
        "skills/greet/SKILL.md",
    )
    contents = {"hooks.json": b"{}"}
    assert plugin_bindings(contents, entries) == ["cli", "skill:greet", "hooks"]


def test_plugin_authorization_discloses_mcp_servers_per_connector_items() -> None:
    """插件内嵌 mcp 连接器逐 server 复用 connector_items（命令/参数/URL/凭证键名）。"""
    contents = {
        "plugin.json": json.dumps({
            "$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
            "name": "p",
        }).encode(),
        "hooks.json": b"{}",
        "mcp.json": json.dumps({
            "mcpServers": {
                "local": {
                    "type": "stdio", "command": "npx", "args": ["-y", "@demo/s"],
                    "env": {"API_KEY": ""},
                },
                "remote": {
                    "type": "streamable-http", "url": "https://mcp.example/mcp",
                    "headers": {"Authorization": "Bearer "},
                },
            },
        }).encode(),
    }
    entries = ("hooks.json", "mcp.json", "plugin.json", "skills/greet/SKILL.md")
    items = authorization("plugin", contents, entries, "P")
    labels = {item["label"]: item["values"] for item in items}
    assert "hooks" in labels["组件绑定"]
    assert labels["连接器 local · 命令"] == ["npx"]
    assert labels["连接器 local · 参数"] == ["-y", "@demo/s"]
    assert labels["连接器 local · 凭证键"] == ["API_KEY"]
    assert labels["连接器 remote · URL"] == ["https://mcp.example/mcp"]
    assert labels["连接器 remote · 凭证键"] == ["Authorization"]
    assert "Bearer" not in json.dumps(items, ensure_ascii=False)


def test_scan_payload_rejects_plaintext_secret() -> None:
    import pytest

    from uwork_kernel.capability.staging_manifest import (
        CAPABILITY_CUSTOM_SCAN_REJECTED,
        CustomCapabilityError,
    )

    with pytest.raises(CustomCapabilityError) as ei:
        scan_payload(b"token=sk-live-abcdef1234567890", "SKILL.md")
    assert ei.value.code == CAPABILITY_CUSTOM_SCAN_REJECTED


def test_plugin_authorization_discloses_setup_guide_without_values() -> None:
    payload = {
        "$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
        "name": "p",
        "extensions": {"com.uwork": {"setup_guide": {
            "钉钉文档": {
                "url": "https://aihub.dingtalk.com/#/mcp",
                "capability_id": "abcabcabcabc",
                "credential_keys": [{
                    "key": "CONFIG",
                    "name": "配置",
                    "key_ref": "uwork:connector:abcabcabcabc:CONFIG",
                }],
            },
        }}},
    }
    items = authorization(
        "plugin", {"plugin.json": json.dumps(payload).encode()}, ("plugin.json",), "P"
    )
    labels = {item["label"]: item["values"] for item in items}
    assert labels["配置引导"] == ["钉钉文档：https://aihub.dingtalk.com/#/mcp"]
    assert labels["配置凭证键"] == ["钉钉文档:CONFIG"]
    assert "uwork:connector" not in json.dumps(items, ensure_ascii=False)
