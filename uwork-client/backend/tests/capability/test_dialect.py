"""第三方方言识别与归一化判据（§3.20.5；dialect.py 直测）。

覆盖方言闭集识别、标准容器产物（过 parse_plugin_manifest）、.mcp.json 补 type、
com.uwork commands/agents 映射、hooks/bin/不支持组件 skipped 披露、env/headers
零明文与不可识别方言拒绝；guided-setup 映射见 Task 4 用例。
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from uwork_kernel.capability import dialect_normalize
from uwork_kernel.capability.dialect import (
    CAPABILITY_DIALECT_INVALID,
    DialectError,
    detect_dialect,
    normalize_to_standard,
)
from uwork_kernel.capability.plugin_manifest import (
    CAPABILITY_MANIFEST_INVALID,
    PluginManifestError,
    parse_plugin_manifest,
)

_SCHEMA_1_1_0 = "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json"
_SCHEMA_1_0_0 = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json"
_MCP_SCHEMA_1_0_0 = "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json"


def _write_skill(root: Path, name: str, desc: str = "demo") -> None:
    d = root / "skills" / name
    d.mkdir(parents=True, exist_ok=True)
    (d / "SKILL.md").write_text(
        f"---\nname: {name}\ndescription: {desc}\n---\nbody\n", encoding="utf-8"
    )


def _claude_plugin(
    root: Path,
    *,
    manifest: dict | None = None,
    skills: dict[str, str] | None = None,
    mcp: dict | None = None,
    commands: dict[str, str] | None = None,
    agents: dict[str, str] | None = None,
    hooks: dict | None = None,
) -> None:
    root.mkdir(parents=True, exist_ok=True)
    (root / ".claude-plugin").mkdir(exist_ok=True)
    (root / ".claude-plugin" / "plugin.json").write_text(
        json.dumps(manifest or {"name": "p"}), encoding="utf-8"
    )
    for name, desc in (skills or {}).items():
        _write_skill(root, name, desc)
    if mcp is not None:
        (root / ".mcp.json").write_text(json.dumps({"mcpServers": mcp}), encoding="utf-8")
    for kind, entries in (("commands", commands), ("agents", agents)):
        if entries is not None:
            d = root / kind
            d.mkdir(exist_ok=True)
            for name, body in entries.items():
                (d / f"{name}.md").write_text(
                    f"---\ndescription: {name}\n---\n{body}\n", encoding="utf-8"
                )
    if hooks is not None:
        d = root / "hooks"
        d.mkdir(exist_ok=True)
        (d / "hooks.json").write_text(json.dumps(hooks), encoding="utf-8")


def _qoder_plugin(
    root: Path,
    *,
    manifest: dict | None = None,
    skills: dict[str, str] | None = None,
    mcp: dict | None = None,
    commands: dict[str, str] | None = None,
) -> None:
    root.mkdir(parents=True, exist_ok=True)
    (root / ".qoder-plugin").mkdir(exist_ok=True)
    payload = manifest or {"name": "p"}
    (root / ".qoder-plugin" / "plugin.json").write_text(
        json.dumps(payload), encoding="utf-8"
    )
    for name, desc in (skills or {}).items():
        _write_skill(root, name, desc)
    if mcp is not None:
        (root / ".mcp.json").write_text(json.dumps({"mcpServers": mcp}), encoding="utf-8")
    if commands is not None:
        d = root / "commands"
        d.mkdir(exist_ok=True)
        for name, body in commands.items():
            (d / f"{name}.md").write_text(
                f"---\ndescription: {name}\n---\n{body}\n", encoding="utf-8"
            )


def _workdeck_plugin(
    root: Path,
    *,
    manifest: dict | None = None,
    skills: dict[str, str] | None = None,
    mcp: dict | None = None,
) -> None:
    root.mkdir(parents=True, exist_ok=True)
    payload = manifest or {
        "$schema": _SCHEMA_1_0_0,
        "name": "workdeck.demo",
        "version": "1.0.0",
        "extensions": {"io.workdeck": {"displayName": "演示套件"}},
    }
    (root / "plugin.json").write_text(json.dumps(payload), encoding="utf-8")
    for name, desc in (skills or {}).items():
        _write_skill(root, name, desc)
    if mcp is not None:
        (root / "mcp.json").write_text(json.dumps({
            "$schema": _MCP_SCHEMA_1_0_0, "mcpServers": mcp,
        }), encoding="utf-8")


# —— 识别 ——


def test_detect_claude_code(tmp_path: Path) -> None:
    (tmp_path / ".claude-plugin").mkdir()
    (tmp_path / ".claude-plugin/plugin.json").write_text('{"name":"p"}', encoding="utf-8")
    assert detect_dialect(tmp_path) == "claude-code"


def test_detect_qoder(tmp_path: Path) -> None:
    (tmp_path / ".qoder-plugin").mkdir()
    (tmp_path / ".qoder-plugin/plugin.json").write_text('{"name":"p"}', encoding="utf-8")
    assert detect_dialect(tmp_path) == "qoder"


def test_detect_workdeck(tmp_path: Path) -> None:
    (tmp_path / "plugin.json").write_text(json.dumps({
        "$schema": _SCHEMA_1_0_0, "name": "p",
        "extensions": {"io.workdeck": {"displayName": "W"}},
    }), encoding="utf-8")
    assert detect_dialect(tmp_path) == "workdeck"


def test_detect_standard(tmp_path: Path) -> None:
    (tmp_path / "plugin.json").write_text(json.dumps({
        "$schema": _SCHEMA_1_1_0, "name": "p",
    }), encoding="utf-8")
    assert detect_dialect(tmp_path) == "standard"


def test_detect_unknown(tmp_path: Path) -> None:
    assert detect_dialect(tmp_path) == "unknown"
    (tmp_path / "plugin.json").write_text(json.dumps({
        "$schema": _SCHEMA_1_0_0, "name": "p",
    }), encoding="utf-8")
    assert detect_dialect(tmp_path) == "unknown"


# —— Claude Code 归一化 ——


def test_normalize_claude_code_to_standard(tmp_path: Path) -> None:
    _claude_plugin(
        tmp_path,
        skills={"greet": "x"},
        mcp={"srv": {"command": "node", "args": ["s.js"]}},
        commands={"status": "do status"},
        agents={"reviewer": "review"},
    )
    target = tmp_path / "out"
    res = normalize_to_standard(tmp_path, target)
    assert res.dialect == "claude-code"
    assert "hooks" not in res.skipped
    m = parse_plugin_manifest(target)
    assert m.name == "p"
    assert [s.name for s in m.skills] == ["greet"]
    assert m.mcp_servers[0].transport == "stdio"
    assert (target / "com.uwork/commands/status.md").is_file()
    assert (target / "com.uwork/agents/reviewer.md").is_file()
    plugin = json.loads((target / "plugin.json").read_text(encoding="utf-8"))
    assert plugin["$schema"] == _SCHEMA_1_1_0
    com = plugin["extensions"]["com.uwork"]
    assert com["source"] == {"dialect": "claude-code"}
    assert com["commands"] == ["status"]
    assert com["agents"] == ["reviewer"]
    assert {"skill:greet", "connector:srv", "command:status", "agent:reviewer"} <= set(
        res.components
    )


def test_hooks_skipped(tmp_path: Path) -> None:
    _claude_plugin(tmp_path, hooks={"PreToolUse": []})
    target = tmp_path / "out"
    res = normalize_to_standard(tmp_path, target)
    assert "hooks" in res.skipped
    assert not (target / "hooks.json").exists()
    assert not (target / "hooks").exists()


def test_mcp_url_sse_type(tmp_path: Path) -> None:
    _claude_plugin(tmp_path, mcp={"evt": {"url": "https://x.example/sse"}})
    res = normalize_to_standard(tmp_path, tmp_path / "out")
    assert res.dialect == "claude-code"
    m = parse_plugin_manifest(tmp_path / "out")
    assert m.mcp_servers[0].transport == "sse"


def test_mcp_url_messages_suffix_is_sse(tmp_path: Path) -> None:
    _claude_plugin(tmp_path, mcp={"evt": {"url": "https://x.example/messages/"}})
    m = parse_plugin_manifest(
        _normalize(tmp_path)
    )
    assert m.mcp_servers[0].transport == "sse"


def test_mcp_url_default_streamable_http(tmp_path: Path) -> None:
    _claude_plugin(tmp_path, mcp={"api": {"url": "https://x.example/mcp"}})
    m = parse_plugin_manifest(_normalize(tmp_path))
    assert m.mcp_servers[0].transport == "streamable-http"


def _normalize(src: Path) -> Path:
    target = src / "out"
    normalize_to_standard(src, target)
    return target


def test_mcp_env_headers_values_not_copied(tmp_path: Path) -> None:
    _claude_plugin(tmp_path, mcp={"srv": {
        "command": "node",
        "env": {"API_TOKEN": "sk-live-secret-value-123456"},
        "headers": {"Authorization": "Bearer raw-secret"},
    }})
    target = _normalize(tmp_path)
    raw = (target / "mcp.json").read_text(encoding="utf-8")
    assert "sk-live-secret-value-123456" not in raw
    assert "raw-secret" not in raw
    mcp = json.loads(raw)
    assert mcp["$schema"] == "https://agent-plugins.org/schemas/1.1.0/mcp.schema.json"
    server = mcp["mcpServers"]["srv"]
    assert server["env"] == {"API_TOKEN": ""}
    # 只保留 Bearer 方案前缀（提取器推导 auth_type=bearer，非凭证值）
    assert server["headers"] == {"Authorization": "Bearer "}


def test_bin_and_unsupported_components_skipped(tmp_path: Path) -> None:
    _claude_plugin(tmp_path)
    (tmp_path / "bin").mkdir()
    (tmp_path / "bin/tool.sh").write_text("#!/bin/sh\n", encoding="utf-8")
    (tmp_path / "output-styles").mkdir()
    (tmp_path / "output-styles/compact.md").write_text("style\n", encoding="utf-8")
    (tmp_path / ".lsp.json").write_text(
        json.dumps({"typescript": {"command": "tsserver"}}), encoding="utf-8"
    )
    res = normalize_to_standard(tmp_path, tmp_path / "out")
    assert {"bin", "output-styles:compact", "lsp:typescript"} <= set(res.skipped)
    assert not (tmp_path / "out/bin").exists()
    assert not (tmp_path / "out/output-styles").exists()


# —— Qoder / WorkDeck ——


def test_normalize_qoder_manifest_mapping(tmp_path: Path) -> None:
    _qoder_plugin(
        tmp_path,
        manifest={
            "name": "legal-toolkit",
            "displayName": "法务助手",
            "version": "1.2.0",
            "description": "Legal toolkit",
            "descriptionZh": "法务工具集",
            "author": {"name": "Qoder"},
            "tags": ["legal", "contract"],
            "skills": ["skills/review"],
        },
        skills={"review": "审查合同"},
        mcp={"srv": {"command": "npx", "args": ["-y", "@demo/server"]}},
        commands={"check": "check"},
    )
    target = tmp_path / "out"
    res = normalize_to_standard(tmp_path, target)
    assert res.dialect == "qoder"
    plugin = json.loads((target / "plugin.json").read_text(encoding="utf-8"))
    assert plugin["name"] == "legal-toolkit"
    assert plugin["displayName"] == "法务助手"
    assert plugin["description"] == "Legal toolkit"
    assert plugin["version"] == "1.2.0"
    assert plugin["keywords"] == ["legal", "contract"]
    assert plugin["extensions"]["com.uwork"]["source"] == {"dialect": "qoder"}
    assert plugin["extensions"]["com.uwork"]["commands"] == ["check"]
    m = parse_plugin_manifest(target)
    assert m.name == "legal-toolkit"
    assert m.mcp_servers[0].transport == "stdio"


def test_normalize_workdeck_to_standard(tmp_path: Path) -> None:
    _workdeck_plugin(
        tmp_path,
        skills={"report": "生成报告"},
        mcp={"docs": {"type": "stdio", "command": "./bin/docs-server"}},
    )
    (tmp_path / "bin").mkdir()
    (tmp_path / "bin/dws").write_text("#!/bin/sh\n", encoding="utf-8")
    io = tmp_path / "io.workdeck"
    io.mkdir()
    (io / "cli.json").write_text(json.dumps({
        "binaryName": "dws", "entry": "bin/dws", "runtime": "shell",
    }), encoding="utf-8")
    target = tmp_path / "out"
    res = normalize_to_standard(tmp_path, target)
    assert res.dialect == "workdeck"
    assert {"bin", "cli"} <= set(res.skipped)
    plugin = json.loads((target / "plugin.json").read_text(encoding="utf-8"))
    assert plugin["$schema"] == _SCHEMA_1_1_0
    assert plugin["displayName"] == "演示套件"
    assert plugin["extensions"]["com.uwork"]["source"] == {"dialect": "workdeck"}
    m = parse_plugin_manifest(target)
    assert m.name == "workdeck.demo"
    assert m.mcp_servers[0].transport == "stdio"
    assert [s.name for s in m.skills] == ["report"]


# —— Qoder guided-setup 映射（Task 4） ——


def test_qoder_guided_setup_to_keyref(tmp_path: Path) -> None:
    from uwork_kernel.capability.plugin_manifest import component_capability_id

    _qoder_plugin(tmp_path, mcp={
        "钉钉文档": {
            "type": "guided-setup",
            "_setup": {
                "url": "https://aihub.dingtalk.com/#/mcp",
                "description": "1. Open DingTalk AI Hub",
                "descriptionZh": "1. 打开钉钉 AI 能力中心",
                "token": "should-not-copy",
            },
        },
        "local": {"command": "node", "args": ["x.js"]},
    })
    target = tmp_path / "out"
    res = normalize_to_standard(tmp_path, target)
    assert res.dialect == "qoder"
    plugin = json.loads((target / "plugin.json").read_text(encoding="utf-8"))
    guide = plugin["extensions"]["com.uwork"]["setup_guide"]["钉钉文档"]
    cid = component_capability_id("connector", "钉钉文档")
    assert guide["url"] == "https://aihub.dingtalk.com/#/mcp"
    assert guide["description"] == "1. Open DingTalk AI Hub"
    assert guide["descriptionZh"] == "1. 打开钉钉 AI 能力中心"
    assert guide["capability_id"] == cid
    key_meta = guide["credential_keys"][0]
    assert key_meta["key"] == "CONFIG"
    assert key_meta["name"] == "配置"
    assert key_meta["is_required"] is True and key_meta["is_secret"] is True
    assert key_meta["key_ref"] == f"uwork:connector:{cid}:CONFIG"
    raw = (target / "plugin.json").read_text(encoding="utf-8")
    assert "should-not-copy" not in raw  # 凭证零明文：_setup 其他值不复制
    m = parse_plugin_manifest(target)
    assert [s.name for s in m.mcp_servers] == ["local"]  # guided-setup 不伪造成可加载 server
    assert "connector:钉钉文档" not in res.components


def test_qoder_guided_setup_only_omits_mcp_json(tmp_path: Path) -> None:
    _qoder_plugin(tmp_path, mcp={
        "钉钉文档": {
            "type": "guided-setup",
            "_setup": {"url": "https://aihub.dingtalk.com/#/mcp"},
        },
    })
    target = tmp_path / "out"
    res = normalize_to_standard(tmp_path, target)
    assert not (target / "mcp.json").exists()
    m = parse_plugin_manifest(target)
    assert m.mcp_servers == ()
    plugin = json.loads((target / "plugin.json").read_text(encoding="utf-8"))
    assert "钉钉文档" in plugin["extensions"]["com.uwork"]["setup_guide"]
    assert res.dialect == "qoder"


def test_qoder_guided_setup_missing_setup_url_rejected(tmp_path: Path) -> None:
    _qoder_plugin(tmp_path, mcp={"钉钉文档": {"type": "guided-setup", "_setup": {}}})
    with pytest.raises(DialectError) as ei:
        normalize_to_standard(tmp_path, tmp_path / "out")
    assert ei.value.code == CAPABILITY_DIALECT_INVALID


def test_dialect_normalize_module_entry(tmp_path: Path) -> None:
    """拆分后实现模块可独立消费（dialect 公开入口委托同一实现）。"""
    _claude_plugin(tmp_path)
    res = dialect_normalize.normalize_to_standard(tmp_path, tmp_path / "out")
    assert res.dialect == "claude-code"


# —— 负例 ——


def test_unknown_dialect_rejected(tmp_path: Path) -> None:
    (tmp_path / "plugin.json").write_text(json.dumps({
        "$schema": _SCHEMA_1_0_0, "name": "p",
    }), encoding="utf-8")
    with pytest.raises(DialectError) as ei:
        normalize_to_standard(tmp_path, tmp_path / "out")
    assert ei.value.code == CAPABILITY_DIALECT_INVALID


def test_dialect_manifest_missing_name_rejected(tmp_path: Path) -> None:
    _claude_plugin(tmp_path, manifest={"version": "1.0.0"})
    with pytest.raises(DialectError) as ei:
        normalize_to_standard(tmp_path, tmp_path / "out")
    assert ei.value.code == CAPABILITY_DIALECT_INVALID


def test_dialect_skill_name_mismatch_rejected_by_standard_parse(tmp_path: Path) -> None:
    _claude_plugin(tmp_path)
    d = tmp_path / "skills" / "greet"
    d.mkdir(parents=True)
    (d / "SKILL.md").write_text(
        "---\nname: other\ndescription: x\n---\nbody\n", encoding="utf-8"
    )
    with pytest.raises(PluginManifestError) as ei:
        normalize_to_standard(tmp_path, tmp_path / "out")
    assert ei.value.code == CAPABILITY_MANIFEST_INVALID
