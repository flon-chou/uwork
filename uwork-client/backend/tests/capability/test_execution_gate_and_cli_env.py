"""B1 执行门接线与 E1 CLI 凭证环境隔离（DEC-A/DEC-B；§3.20.7）。"""

from __future__ import annotations

import json
import os
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from agentscope.permission import (
    AdditionalWorkingDirectory,
    PermissionBehavior,
    PermissionContext,
    PermissionDecision,
    PermissionEngine,
    PermissionMode,
)
from agentscope.tool import Write

from uwork_kernel.capability.assembly import AssemblyInput
from uwork_kernel.capability.cli_runtime import CliRuntime, cli_spawn_scope
from uwork_kernel.capability.hooks_middleware import HooksMiddleware
from uwork_kernel.capability.hooks_registry import HookRegistry
from uwork_kernel.connector.launcher import SpawnPlan, exec_env
from uwork_kernel.connector.secrets import ConnectorSecretStore
from uwork_kernel.platform.db import init_databases
from uwork_kernel.platform.path_policy import hard_denied
from uwork_kernel.space.policy import apply_space_policy

PID = "pluginbbbb22"
PLUGIN_NAME = "gate-plugin"
SCHEMA = "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json"


def _env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> tuple[Path, AssemblyInput]:
    data_root = tmp_path / "data"
    data_root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
    account_dir = tmp_path / "account"
    init_databases(account_dir)
    return data_root, AssemblyInput(data_root, account_dir)


async def _check_bash(
    mw: HooksMiddleware, command: str
) -> PermissionDecision:
    async def base(**_kwargs: Any) -> PermissionDecision:
        return PermissionDecision(PermissionBehavior.ASK, "ask")

    call = SimpleNamespace(id="call-1", name="Bash", state=None)
    return await mw.on_check_permission(
        SimpleNamespace(), {"tool_call": call, "tool_input": {"command": command}}, base)


def _plugin_bin(data_root: Path) -> Path:
    target = (
        data_root / "capabilities" / "plugins" / PID / "com.uwork" / "cli" / "bin"
        / "demo-cli"
    )
    target.parent.mkdir(parents=True)
    target.write_text("#!/bin/sh\necho ok\n", encoding="utf-8")
    target.chmod(0o755)
    return target


async def test_bash_unregistered_capabilities_executable_denied(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data_root, _ = _env(tmp_path, monkeypatch)
    binary = _plugin_bin(data_root)
    mw = HooksMiddleware(lambda: HookRegistry(), cwd=str(tmp_path))
    decision = await _check_bash(mw, f"'{binary}' --run")
    assert decision.behavior == PermissionBehavior.DENY
    assert "策略" in (decision.message or "")


async def test_bash_registered_cli_bin_allowed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data_root, _ = _env(tmp_path, monkeypatch)
    binary = _plugin_bin(data_root)
    managed = data_root / "managed-bin"
    managed.mkdir()
    (managed / "registry.json").write_text(json.dumps({"version": 1, "entries": [
        {"name": "demo-cli", "bin_path": str(binary.resolve())},
    ]}), encoding="utf-8")
    mw = HooksMiddleware(lambda: HookRegistry(), cwd=str(tmp_path))
    decision = await _check_bash(mw, f"'{binary}' --run")
    assert decision.behavior == PermissionBehavior.ASK  # 登记 bin 精确豁免，沿用引擎决策


async def test_bash_other_capabilities_file_denied(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data_root, _ = _env(tmp_path, monkeypatch)
    other = data_root / "capabilities" / "plugins" / PID / "plugin.json"
    other.parent.mkdir(parents=True)
    other.write_text("{}", encoding="utf-8")
    mw = HooksMiddleware(lambda: HookRegistry(), cwd=str(tmp_path))
    decision = await _check_bash(mw, f"cat '{other}'")
    assert decision.behavior == PermissionBehavior.DENY


async def test_managed_bin_write_hard_denied(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data_root, _ = _env(tmp_path, monkeypatch)
    managed = data_root / "managed-bin"
    managed.mkdir()
    registry = managed / "registry.json"
    registry.write_text("{}", encoding="utf-8")
    assert hard_denied(str(registry), data_root) is True
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    context = PermissionContext(mode=PermissionMode.DEFAULT)
    context.working_directories[str(workspace)] = AdditionalWorkingDirectory(
        path=str(workspace), source="session")
    apply_space_policy(context, execution_root=workspace, folder_paths=[])
    decision = await PermissionEngine(context).check_permission(
        Write(), {"file_path": str(registry)})
    assert decision.behavior == PermissionBehavior.DENY
    # Bash 重定向写入同样被路径门拒（防绕文件工具自我豁免）
    mw = HooksMiddleware(lambda: HookRegistry(), cwd=str(tmp_path))
    bash_decision = await _check_bash(mw, f"echo bad > '{registry}'")
    assert bash_decision.behavior == PermissionBehavior.DENY


def test_cli_runtime_does_not_inject_secrets_into_kernel_env(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data_root, assembly = _env(tmp_path, monkeypatch)
    plugin = data_root / "capabilities" / "plugins" / PID
    cli_dir = plugin / "com.uwork" / "cli"
    (cli_dir / "bin").mkdir(parents=True)
    (plugin / "plugin.json").write_text(json.dumps({
        "$schema": SCHEMA, "name": PLUGIN_NAME, "version": "1.0.0",
    }), encoding="utf-8")
    (cli_dir / "cli.json").write_text(json.dumps({
        "name": "demo-cli", "command": "bin/demo-cli",
        "env": {"DEMO_PROFILE": "default"},
        "credentials": {"API_TOKEN": f"uwork:cli:{PLUGIN_NAME}:API_TOKEN"},
    }), encoding="utf-8")
    binary = cli_dir / "bin" / "demo-cli"
    binary.write_text("#!/bin/sh\necho ok\n", encoding="utf-8")
    binary.chmod(0o755)
    store = ConnectorSecretStore()
    store.replace({f"uwork:cli:{PLUGIN_NAME}:API_TOKEN": "cli-secret-value"})
    runtime = CliRuntime(assembly, secret_fetch=store.fetch)
    runtime.refresh()
    assert "API_TOKEN" not in os.environ and "DEMO_PROFILE" not in os.environ
    scope = cli_spawn_scope(PID, "com.uwork/cli/cli.json")
    payload = runtime.spawn_payload(scope)
    assert payload == {
        "command": str(binary.resolve()),
        "args": [],
        "env": {"DEMO_PROFILE": "default", "API_TOKEN": "cli-secret-value"},
    }
    assembly.state.set_enabled(PID, False)
    runtime.refresh()
    assert runtime.spawn_payload(scope) is None


def test_launcher_exec_env_overlays_own_env_on_base() -> None:
    plan = SpawnPlan(
        command="python",
        args=[],
        env={"PARSER_TOKEN": "connector-secret", "COLLIDE": "own"},
    )
    env = exec_env(plan, {
        "PATH": "/usr/bin",
        "COLLIDE": "base",
    })
    assert env == {
        "PATH": "/usr/bin",
        "PARSER_TOKEN": "connector-secret",
        "COLLIDE": "own",
    }
