"""标准容器解析判据（§3.20.1；PluginManifest/ComponentDecl 单源）。"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from uwork_kernel.capability.plugin_manifest import (
    CAPABILITY_MANIFEST_INVALID,
    PluginManifestError,
    component_capability_id,
    discover_components,
    parse_plugin_manifest,
)

_SCHEMA = "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json"
_MCP_SCHEMA = "https://agent-plugins.org/schemas/1.1.0/mcp.schema.json"


def _write_plugin(root: Path, manifest: dict, skills: dict[str, str] | None = None) -> None:
    root.mkdir(parents=True, exist_ok=True)
    (root / "plugin.json").write_text(json.dumps(manifest), encoding="utf-8")
    for name, desc in (skills or {}).items():
        d = root / "skills" / name
        d.mkdir(parents=True)
        (d / "SKILL.md").write_text(
            f"---\nname: {name}\ndescription: {desc}\n---\nbody\n", encoding="utf-8"
        )


def _standard(name: str = "p", version: str = "1.0.0", **extra: object) -> dict:
    payload: dict[str, object] = {"$schema": _SCHEMA, "name": name, "version": version}
    payload.update(extra)
    return payload


def test_parse_minimal_standard_plugin(tmp_path: Path) -> None:
    _write_plugin(tmp_path, _standard("hello-plugin"), skills={"greet": "Greet the user."})
    m = parse_plugin_manifest(tmp_path)
    assert m.name == "hello-plugin"
    assert m.version == "1.0.0"
    assert m.display_name == "hello-plugin"
    assert [s.name for s in m.skills] == ["greet"]
    assert m.skills[0].directory == tmp_path / "skills" / "greet"


def test_unknown_top_level_field_ignored(tmp_path: Path) -> None:
    _write_plugin(tmp_path, {**_standard("p"), "bogus_field": 1})
    m = parse_plugin_manifest(tmp_path)
    assert m.name == "p"  # 未知字段报告忽略非致命（不阻断解析）


def test_missing_schema_rejected(tmp_path: Path) -> None:
    _write_plugin(tmp_path, {"name": "p"})
    with pytest.raises(PluginManifestError) as ei:
        parse_plugin_manifest(tmp_path)
    assert ei.value.code == CAPABILITY_MANIFEST_INVALID


def test_bad_name_rejected(tmp_path: Path) -> None:
    for bad in ("Bad--Name", "-lead", "trail-", "a..b", "Upper", "x" * 65, ""):
        _write_plugin(tmp_path, {"$schema": _SCHEMA, "name": bad})
        with pytest.raises(PluginManifestError):
            parse_plugin_manifest(tmp_path)


def test_known_field_type_violation_rejected(tmp_path: Path) -> None:
    _write_plugin(tmp_path, {**_standard("p"), "author": "not-object"})
    with pytest.raises(PluginManifestError):
        parse_plugin_manifest(tmp_path)


def test_skill_name_must_match_dir(tmp_path: Path) -> None:
    _write_plugin(tmp_path, _standard("p"))
    d = tmp_path / "skills" / "greet"
    d.mkdir(parents=True)
    (d / "SKILL.md").write_text("---\nname: other\ndescription: x\n---\n", encoding="utf-8")
    with pytest.raises(PluginManifestError):
        parse_plugin_manifest(tmp_path)


def test_skill_missing_description_rejected(tmp_path: Path) -> None:
    _write_plugin(tmp_path, _standard("p"))
    d = tmp_path / "skills" / "greet"
    d.mkdir(parents=True)
    (d / "SKILL.md").write_text("---\nname: greet\n---\nbody\n", encoding="utf-8")
    with pytest.raises(PluginManifestError):
        parse_plugin_manifest(tmp_path)


def test_discover_components_skills_and_mcp(tmp_path: Path) -> None:
    _write_plugin(tmp_path, _standard("p"), skills={"greet": "x"})
    (tmp_path / "mcp.json").write_text(
        json.dumps(
            {
                "$schema": _MCP_SCHEMA,
                "mcpServers": {"srv": {"type": "stdio", "command": "./bin/s"}},
            }
        ),
        encoding="utf-8",
    )
    comps = discover_components(tmp_path)
    kinds = {(c.kind, c.name) for c in comps}
    assert ("skill", "greet") in kinds and ("connector", "srv") in kinds
    by_key = {(c.kind, c.name): c for c in comps}
    assert by_key[("skill", "greet")].version == "1.0.0"
    assert by_key[("skill", "greet")].compat_range == "1.0.0"
    assert by_key[("skill", "greet")].path == "skills/greet"
    assert by_key[("connector", "srv")].path == "mcp.json"


def test_discover_components_uses_capability_manifest_version(tmp_path: Path) -> None:
    """治理权威优先：capability.json.version 覆盖 plugin.json.version。"""
    _write_plugin(tmp_path, _standard("p", "1.0.0"), skills={"greet": "x"})
    (tmp_path / "capability.json").write_text(
        json.dumps(
            {
                "capability_id": "pluginaa2222",
                "kind": "plugin",
                "version": "2.3.4",
                "display_name": "P",
            }
        ),
        encoding="utf-8",
    )
    comp = discover_components(tmp_path)[0]
    assert comp.version == "2.3.4"
    assert comp.compat_range == "2.3.4"


def test_component_compat_extension_override(tmp_path: Path) -> None:
    _write_plugin(
        tmp_path,
        _standard(
            "p",
            extensions={"com.uwork": {"component_compat": {"skill:greet": ">=1.0 <2.0"}}},
        ),
        skills={"greet": "x"},
    )
    comp = discover_components(tmp_path)[0]
    assert comp.compat_range == ">=1.0 <2.0"
    assert comp.version == "1.0.0"


def test_component_compat_extension_invalid_rejected(tmp_path: Path) -> None:
    _write_plugin(
        tmp_path,
        _standard(
            "p",
            extensions={"com.uwork": {"component_compat": {"skill:greet": "not-a-range"}}},
        ),
        skills={"greet": "x"},
    )
    with pytest.raises(PluginManifestError):
        discover_components(tmp_path)


def test_mcp_missing_type_rejected(tmp_path: Path) -> None:
    _write_plugin(tmp_path, _standard("p"))
    (tmp_path / "mcp.json").write_text(
        json.dumps({"$schema": _MCP_SCHEMA, "mcpServers": {"srv": {"command": "s"}}}),
        encoding="utf-8",
    )
    with pytest.raises(PluginManifestError):
        parse_plugin_manifest(tmp_path)


def test_mcp_schema_required(tmp_path: Path) -> None:
    _write_plugin(tmp_path, _standard("p"))
    (tmp_path / "mcp.json").write_text(
        json.dumps({"mcpServers": {"srv": {"type": "sse", "url": "https://x/sse"}}}),
        encoding="utf-8",
    )
    with pytest.raises(PluginManifestError):
        parse_plugin_manifest(tmp_path)


def test_component_capability_id_deterministic_and_format() -> None:
    cid = component_capability_id("skill", "greet")
    assert cid == component_capability_id("skill", "greet")
    assert len(cid) == 12 and set(cid) <= set("abcdefghijklmnopqrstuvwxyz234567")
    assert cid != component_capability_id("connector", "greet")
    assert cid != component_capability_id("skill", "other")


def test_missing_plugin_json_rejected(tmp_path: Path) -> None:
    tmp_path.mkdir(exist_ok=True)
    with pytest.raises(PluginManifestError):
        parse_plugin_manifest(tmp_path)


def test_empty_skills_and_mcp_ok(tmp_path: Path) -> None:
    _write_plugin(tmp_path, _standard("p"))
    m = parse_plugin_manifest(tmp_path)
    assert m.skills == () and m.mcp_servers == ()
    assert discover_components(tmp_path) == []
