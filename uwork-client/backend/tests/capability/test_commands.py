"""插件命令（com.uwork/commands/*.md）：解析、可用集、slash 注入与 allowed-tools 权限。

判据来源：软件设计 §3.20.7（S2a 提示级命令）；注入复用官方 user_message 消息与
metadata，allowed-tools 经官方 PermissionRule/PermissionEngine 生效。
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from agentscope.permission import (
    PermissionBehavior,
    PermissionContext,
    PermissionEngine,
    PermissionMode,
)
from agentscope.tool import Bash, Write

from uwork_kernel.capability.assembly import AssemblyInput
from uwork_kernel.capability.commands import (
    command_metadata_from_inputs,
    expand_slash_command,
    list_command_catalog,
    parse_command,
    plugin_commands,
    prepare_user_message,
)
from uwork_kernel.capability.plugin_manifest import CAPABILITY_MANIFEST_INVALID, PluginManifestError
from uwork_kernel.platform.db import init_databases
from uwork_kernel.space.policy import apply_space_policy
from uwork_kernel.transport.messages import user_message

ACCOUNT = "qz4m2xk7ab3c"
PID = "pluginbbbb22"
SCHEMA = "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json"


def _plugin(root: Path, commands: dict[str, str], *, name: str = "demo-plugin") -> Path:
    directory = root / "capabilities" / "plugins" / PID
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "plugin.json").write_text(
        json.dumps({"$schema": SCHEMA, "name": name, "version": "1.0.0"}),
        encoding="utf-8",
    )
    for cname, content in commands.items():
        target = directory / "com.uwork" / "commands" / f"{cname}.md"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
    return directory


def _env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> tuple[Path, AssemblyInput]:
    data_root = tmp_path / "data"
    data_root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
    account_dir = tmp_path / "account"
    init_databases(account_dir)
    return data_root, AssemblyInput(data_root, account_dir)


def test_parse_command_frontmatter_and_body(tmp_path: Path) -> None:
    _plugin(
        tmp_path,
        {"status": "---\ndescription: 查看状态\nargument-hint: <范围>\n"
         "allowed-tools: Read Bash(git status:*)\n---\n# 状态检查\n处理 $ARGUMENTS\n"},
    )
    command = parse_command(tmp_path / "capabilities/plugins" / PID, "status")
    assert command.plugin == "demo-plugin"
    assert command.name == "status"
    assert command.description == "查看状态"
    assert command.argument_hint == "<范围>"
    assert [(t.tool_name, t.rule_content) for t in command.allowed_tools] == [
        ("Read", None), ("Bash", "git status:*")
    ]
    assert command.body == "# 状态检查\n处理 $ARGUMENTS"
    assert command.source_path == "com.uwork/commands/status.md"


def test_parse_command_rejects_traversal_and_bad_yaml(tmp_path: Path) -> None:
    _plugin(tmp_path, {"status": "---\ndescription: ok\n---\nbody"})
    plugin_dir = tmp_path / "capabilities/plugins" / PID
    with pytest.raises(PluginManifestError) as exc:
        parse_command(plugin_dir, "../escape")
    assert exc.value.code == CAPABILITY_MANIFEST_INVALID
    (plugin_dir / "com.uwork/commands/bad.md").write_text(
        "---\ndescription: [unclosed\n---\nbody", encoding="utf-8")
    with pytest.raises(PluginManifestError):
        parse_command(plugin_dir, "bad")


def test_available_commands_respect_plugin_and_component_state(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data_root, assembly = _env(tmp_path, monkeypatch)
    plugin_dir = _plugin(
        data_root, {"status": "---\ndescription: 状态\n---\nstatus body"}
    )
    commands = plugin_commands(plugin_dir, plugin_id=PID)
    assert [c.key for c in commands] == ["demo-plugin:status"]
    assert [row["key"] for row in list_command_catalog(assembly)] == ["demo-plugin:status"]
    assembly.state.set_enabled(PID, False)
    assert list_command_catalog(assembly) == []
    assembly.state.set_enabled(PID, True)
    assembly.state.set_enabled(f"plugin:{PID}:com.uwork/commands/status.md", False)
    assert list_command_catalog(assembly) == []


def test_slash_expansion_injects_body_and_metadata(tmp_path: Path) -> None:
    plugin_dir = _plugin(
        tmp_path,
        {"status": "---\ndescription: 状态\nallowed-tools: Read\n---\n# 状态\n范围=$ARGUMENTS"},
        name="demo-plugin",
    )
    command = plugin_commands(plugin_dir, plugin_id=PID)[0]
    expanded = expand_slash_command("/demo-plugin:status 今日任务", [command])
    assert expanded is not None
    assert expanded.text == "# 状态\n范围=今日任务"
    meta = expanded.metadata["command"]
    assert meta["plugin"] == "demo-plugin"
    assert meta["plugin_id"] == PID
    assert meta["name"] == "status"
    assert meta["source_path"] == "com.uwork/commands/status.md"
    assert meta["allowed_tools"] == [{"tool_name": "Read", "rule_content": None}]
    # 未命中/非起始 slash 保持普通文本（不报错不注入）
    assert expand_slash_command("/demo-plugin:missing x", [command]) is None
    assert expand_slash_command("前缀 /demo-plugin:status", [command]) is None


def test_expansion_appends_args_without_placeholder(tmp_path: Path) -> None:
    plugin_dir = _plugin(
        tmp_path,
        {"status": "---\ndescription: 状态\n---\n正文"},
    )
    command = plugin_commands(plugin_dir, plugin_id=PID)[0]
    expanded = expand_slash_command("/demo-plugin:status 补充参数", [command])
    assert expanded is not None and expanded.text == "正文\n\n补充参数"


def test_prepare_user_message_and_metadata(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    data_root, assembly = _env(tmp_path, monkeypatch)
    _plugin(data_root, {"status": "---\ndescription: 状态\n---\n命令正文"})
    prepared = prepare_user_message(
        assembly,
        "/demo-plugin:status",
        [{"type": "text", "text": "/demo-plugin:status"}],
    )
    assert prepared.text == "命令正文"
    assert prepared.content_parts == [{"type": "text", "text": "命令正文"}]
    assert prepared.extra_metadata is not None
    message, _ = user_message(
        "11111111-1111-4111-8111-111111111111",
        prepared.text,
        [],
        content_parts=prepared.content_parts,
        extra_metadata=prepared.extra_metadata,
    )
    metadata = message["metadata"]
    assert metadata["command"]["plugin"] == "demo-plugin"
    assert metadata["command"]["name"] == "status"
    assert metadata["content_parts"] == [{"type": "text", "text": "命令正文"}]


def test_command_metadata_from_inputs() -> None:
    from types import SimpleNamespace

    item = SimpleNamespace(metadata={"command": {"plugin": "p", "name": "c", "allowed_tools": []}})
    assert command_metadata_from_inputs([item])["plugin"] == "p"
    assert command_metadata_from_inputs(None) is None


async def test_allowed_tools_applied_as_official_permission_rules(tmp_path: Path) -> None:
    root = tmp_path / "space"
    root.mkdir()
    context = PermissionContext(mode=PermissionMode.DEFAULT)
    engine = PermissionEngine(context)
    # 基线：工作区内 Write 无命令规则需询问
    context.working_directories[str(root)] = __import__(
        "agentscope.permission", fromlist=["AdditionalWorkingDirectory"]
    ).AdditionalWorkingDirectory(path=str(root), source="session")
    assert (await engine.check_permission(Write(), {"file_path": str(root / "a.txt")})).behavior == (
        PermissionBehavior.ASK
    )
    # 命令允许 Write：当轮 ALLOW
    apply_space_policy(
        context,
        execution_root=root,
        folder_paths=[],
        command_metadata={
            "plugin": "demo-plugin", "name": "status",
            "allowed_tools": [{"tool_name": "Write", "rule_content": None}],
        },
    )
    assert (await PermissionEngine(context).check_permission(
        Write(), {"file_path": str(root / "a.txt")}
    )).behavior == PermissionBehavior.ALLOW
    assert (await PermissionEngine(context).check_permission(
        Bash(), {"command": "echo hi"}
    )).behavior in (PermissionBehavior.ALLOW, PermissionBehavior.ASK)
    # 下一轮无命令规则：命令规则被清理，回到基线
    apply_space_policy(context, execution_root=root, folder_paths=[])
    assert (await PermissionEngine(context).check_permission(
        Write(), {"file_path": str(root / "a.txt")}
    )).behavior == PermissionBehavior.ASK


async def test_allowed_tools_do_not_override_deny(tmp_path: Path) -> None:
    root = tmp_path / "space"
    root.mkdir()
    context = PermissionContext(mode=PermissionMode.DEFAULT)
    apply_space_policy(
        context,
        execution_root=root,
        folder_paths=[],
        command_metadata={
            "plugin": "demo-plugin", "name": "status",
            "allowed_tools": [{"tool_name": "Bash", "rule_content": None}],
        },
    )
    decision = await PermissionEngine(context).check_permission(
        Bash(), {"command": "cat ~/.ssh/id_rsa"}
    )
    assert decision.behavior == PermissionBehavior.DENY
