"""插件表单标准容器装配判据（§3.20.1；staging 拆出模块直测）。"""

from __future__ import annotations

import json
import zipfile
from pathlib import Path

import pytest

from uwork_kernel.capability.staging import stage_custom_archive
from uwork_kernel.capability.staging_plugin import (
    PluginFormError,
    build_plugin_form_files,
)

_SCHEMA = "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json"


def test_build_plugin_form_files_standard_container() -> None:
    payload: dict[str, object] = {
        "kind": "plugin",
        "display_name": "组合包",
        "components": [
            {
                "kind": "skill",
                "compat_range": ">=1.0 <2.0",
                "files": {
                    "SKILL.md": "---\nname: greet\ndescription: 演示\n---\n正文\n",
                    "scripts/run.py": "print('ok')",
                },
            },
            {
                "kind": "connector",
                "files": {
                    "connector.json": json.dumps(
                        {
                            "name": "srv",
                            "mcp_type": "stdio",
                            "command": "srv-bin",
                            "args": ["--serve"],
                            "env_key_refs": {"TOKEN": "uwork:connector:old:TOKEN"},
                        }
                    )
                },
            },
        ],
    }
    files = build_plugin_form_files(payload, display="组合包", cid="pluginaaaaa2",
                                    version="1.0.0")
    plugin = json.loads(files["plugin.json"])
    assert plugin["$schema"] == _SCHEMA
    assert plugin["name"] == "plugin-pluginaaaaa2"
    assert plugin["displayName"] == "组合包"
    assert plugin["extensions"]["com.uwork"]["component_compat"] == {
        "skill:greet": ">=1.0 <2.0"}
    assert "skills/greet/SKILL.md" in files
    assert "skills/greet/scripts/run.py" in files
    mcp = json.loads(files["mcp.json"])
    assert mcp["mcpServers"]["srv"]["type"] == "stdio"
    assert mcp["mcpServers"]["srv"]["command"] == "srv-bin"
    assert mcp["mcpServers"]["srv"]["env"] == {"TOKEN": ""}  # 值不复制


def test_build_plugin_form_files_requires_components() -> None:
    with pytest.raises(PluginFormError):
        build_plugin_form_files({"kind": "plugin"}, display="P", cid="pluginaaaaa2",
                                version="1.0.0")


def test_build_plugin_form_files_rejects_bad_component(tmp_path: Path) -> None:
    with pytest.raises(PluginFormError):
        build_plugin_form_files(
            {"components": [{"kind": "skill", "files": {"SKILL.md": "no frontmatter"}}]},
            display="P", cid="pluginaaaaa2", version="1.0.0",
        )


def test_stage_custom_archive_plugin_form_emits_standard_container(tmp_path: Path) -> None:
    payload: dict[str, object] = {
        "kind": "plugin",
        "display_name": "组合包",
        "components": [],
        "resources": {"entry.txt": b"r"},
    }
    archive = stage_custom_archive(
        payload, "plugin", "pluginaaaaa2", data_root=tmp_path,
        next_version=lambda cid: "1.0.0")
    with zipfile.ZipFile(archive) as zf:
        names = set(zf.namelist())
        plugin = json.loads(zf.read("plugin.json"))
        capability = json.loads(zf.read("capability.json"))
    assert {"plugin.json", "capability.json", "resources/entry.txt"} <= names
    assert plugin["$schema"] == _SCHEMA
    assert plugin["version"] == "1.0.0"
    assert capability["version"] == "1.0.0"
    assert capability["kind"] == "plugin"
