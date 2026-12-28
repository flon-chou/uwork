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
    assert items == ({"label": "组件绑定", "values": bindings},)


def test_scan_payload_rejects_plaintext_secret() -> None:
    import pytest

    from uwork_kernel.capability.staging_manifest import (
        CAPABILITY_CUSTOM_SCAN_REJECTED,
        CustomCapabilityError,
    )

    with pytest.raises(CustomCapabilityError) as ei:
        scan_payload(b"token=sk-live-abcdef1234567890", "SKILL.md")
    assert ei.value.code == CAPABILITY_CUSTOM_SCAN_REJECTED
