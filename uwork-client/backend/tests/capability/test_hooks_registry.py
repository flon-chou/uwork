"""启用插件 hooks 绑定发现（插件启停＋绑定启停键＋失败隔离）。"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from uwork_kernel.capability.assembly import AssemblyInput
from uwork_kernel.capability.hooks_manifest import HOOKS_COMPONENT_PATH, HOOKS_SCHEMA_1_1_0
from uwork_kernel.capability.hooks_registry import HookRegistry
from uwork_kernel.capability.plugin_manifest import (
    PLUGIN_SCHEMA_1_1_0,
    component_binding_id,
)
from uwork_kernel.capability.user_hooks import save_user_hooks
from uwork_kernel.platform import runtime_paths
from uwork_kernel.platform.db import init_databases

PLUGIN_ID = "aaaaaaaaaaaa"
ACCOUNT = "qz4m2xk7ab3c"


def _assembly(tmp_path: Path) -> AssemblyInput:
    data_root = tmp_path / "data"
    data_root.mkdir()
    account_dir = tmp_path / "account"
    init_databases(account_dir)
    return AssemblyInput(data_root, account_dir)


def _plugin(assembly: AssemblyInput, hooks: dict[str, object] | None) -> Path:
    directory = assembly.account_dir / "capabilities" / "plugins" / PLUGIN_ID
    (directory / "hooks").mkdir(parents=True)
    (directory / "plugin.json").write_text(
        json.dumps({"$schema": PLUGIN_SCHEMA_1_1_0, "name": "hooks-test", "version": "1.0.0"}),
        encoding="utf-8",
    )
    script = directory / "hooks" / "check"
    script.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    script.chmod(0o755)
    if hooks is not None:
        (directory / "hooks.json").write_text(
            json.dumps({"$schema": HOOKS_SCHEMA_1_1_0, "hooks": hooks}, ensure_ascii=False),
            encoding="utf-8",
        )
    return directory


def test_load_enabled_plugin_hooks_bindings(tmp_path: Path) -> None:
    assembly = _assembly(tmp_path)
    _plugin(assembly, {"PreToolUse": [{"command": "./hooks/check", "args": ["--x"]}]})
    registry = HookRegistry.load(assembly)
    bindings = registry.bindings("PreToolUse")
    assert len(bindings) == 1
    binding = bindings[0]
    assert binding.plugin_id == PLUGIN_ID
    assert binding.plugin_root == assembly.account_dir / "capabilities" / "plugins" / PLUGIN_ID
    assert binding.plugin_data == assembly.data_root / "plugin-data" / PLUGIN_ID
    assert binding.handler.args == ("--x",)
    assert registry.bindings("Stop") == ()


def test_plugin_disable_and_component_disable_hide_hooks(tmp_path: Path) -> None:
    assembly = _assembly(tmp_path)
    _plugin(assembly, {"Stop": [{"command": "./hooks/check"}]})
    assert len(HookRegistry.load(assembly).bindings("Stop")) == 1
    assembly.state.set_enabled(
        component_binding_id(PLUGIN_ID, HOOKS_COMPONENT_PATH), False
    )
    assert HookRegistry.load(assembly).bindings("Stop") == ()
    assembly.state.set_enabled(
        component_binding_id(PLUGIN_ID, HOOKS_COMPONENT_PATH), True
    )
    assembly.state.set_enabled(PLUGIN_ID, False)
    assert HookRegistry.load(assembly).bindings("Stop") == ()


def test_invalid_outer_hooks_disables_component_only(tmp_path: Path) -> None:
    assembly = _assembly(tmp_path)
    directory = _plugin(assembly, None)
    (directory / "hooks.json").write_text("not-json", encoding="utf-8")
    registry = HookRegistry.load(assembly)
    assert registry.bindings("PreToolUse") == ()
    assert registry.skipped == (f"{PLUGIN_ID}:HOOKS_CONFIG_INVALID",)


def test_missing_hooks_json_is_quiet_empty(tmp_path: Path) -> None:
    assembly = _assembly(tmp_path)
    _plugin(assembly, None)
    registry = HookRegistry.load(assembly)
    assert registry.events == {} and registry.skipped == ()
    assert HookRegistry.load(None).events == {}


def _user_payload() -> dict[str, object]:
    return {"hooks": {"PreToolUse": [{"matcher": "Write", "hooks": [
        {"type": "command", "command": "echo hi"},
    ]}]}}


def test_user_source_loads_all_space(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """用户源账号级全空间生效：plugin_gate 全禁（allowed_plugins 空）仍加载。"""
    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path / "data"))
    assembly = _assembly(tmp_path)
    save_user_hooks(ACCOUNT, _user_payload())
    registry = HookRegistry.load(assembly, allowed_plugins=set(), account_id=ACCOUNT)
    bindings = registry.bindings("PreToolUse")
    assert len(bindings) == 1
    binding = bindings[0]
    assert binding.source == "user" and binding.plugin_id == "user"
    assert binding.shell_command == "echo hi"
    assert binding.var_names == ("HOOK_ROOT", "HOOK_DATA")
    assert binding.matcher is not None and binding.matcher.kind == "exact"


def test_user_disabled_handler_excluded(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path / "data"))
    assembly = _assembly(tmp_path)
    save_user_hooks(ACCOUNT, {**_user_payload(), "state": {"PreToolUse:0:0": False}})
    assert HookRegistry.load(assembly, account_id=ACCOUNT).bindings("PreToolUse") == ()


def test_user_outer_invalid_only_disables_user_source(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path / "data"))
    assembly = _assembly(tmp_path)
    _plugin(assembly, {"Stop": [{"command": "./hooks/check"}]})
    path = runtime_paths.account_user_hooks_file(ACCOUNT)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("{bad", encoding="utf-8")
    registry = HookRegistry.load(assembly, account_id=ACCOUNT)
    assert len(registry.bindings("Stop")) == 1
    assert "user:USER_HOOKS_CONFIG_INVALID" in registry.skipped


def test_no_account_id_no_user_source(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path / "data"))
    assembly = _assembly(tmp_path)
    save_user_hooks(ACCOUNT, _user_payload())
    assert HookRegistry.load(assembly).bindings("PreToolUse") == ()
