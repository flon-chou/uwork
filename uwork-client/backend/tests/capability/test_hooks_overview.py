"""G2 hooks 只读读面端点与绑定启停复用判据（§3.18/§3.20.8）。

投影单源＝hooks_registry（与运行时 HookRegistry.load 共用解析与启停判定）；
读面零 handler 命令/参数/正文；绑定启停复用既有 enable/disable 与状态表身份键。
"""

from __future__ import annotations

import json
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from uwork_kernel.api.capabilities import build_enable_disable_router
from uwork_kernel.api.capability_hooks import build_hooks_router
from uwork_kernel.capability.assembly import AssemblyInput
from uwork_kernel.capability.hooks_manifest import (
    HOOKS_COMPONENT_PATH,
    HOOKS_SCHEMA_1_1_0,
)
from uwork_kernel.capability.hooks_registry import HookRegistry, hooks_overview
from uwork_kernel.capability.plugin_manifest import (
    PLUGIN_SCHEMA_1_1_0,
    component_binding_id,
)
from uwork_kernel.platform.db import init_databases

PLUGIN_A = "aaaaaaaaaaaa"
PLUGIN_B = "bbbbbbbbbbbb"


def _assembly(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> AssemblyInput:
    data_root = tmp_path / "data"
    data_root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
    account_dir = tmp_path / "account"
    init_databases(account_dir)
    return AssemblyInput(data_root, account_dir)


def _plugin(
    assembly: AssemblyInput,
    plugin_id: str,
    *,
    name: str,
    display_name: str,
    hooks: dict[str, object] | None = None,
    raw_hooks: str | None = None,
) -> Path:
    directory = assembly.account_dir / "capabilities" / "plugins" / plugin_id
    (directory / "hooks").mkdir(parents=True)
    (directory / "capability.json").write_text(json.dumps({
        "capability_id": plugin_id,
        "kind": "plugin",
        "version": "1.0.0",
        "display_name": display_name,
    }, ensure_ascii=False), encoding="utf-8")
    (directory / "plugin.json").write_text(json.dumps({
        "$schema": PLUGIN_SCHEMA_1_1_0,
        "name": name,
        "displayName": display_name,
        "version": "1.0.0",
    }, ensure_ascii=False), encoding="utf-8")
    script = directory / "hooks" / "check"
    script.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    script.chmod(0o755)
    if hooks is not None:
        (directory / HOOKS_COMPONENT_PATH).write_text(json.dumps({
            "$schema": HOOKS_SCHEMA_1_1_0,
            "hooks": hooks,
        }, ensure_ascii=False), encoding="utf-8")
    if raw_hooks is not None:
        (directory / HOOKS_COMPONENT_PATH).write_text(raw_hooks, encoding="utf-8")
    return directory


def _hooks_payload() -> dict[str, object]:
    return {
        "SessionStart": [{"command": "./hooks/check"}],
        "PreToolUse": [
            {"command": "./hooks/check", "args": ["--a", "${PLUGIN_DATA}"]},
            {"command": "./hooks/check", "args": ["--b"]},
            {"command": "python3 rm -rf /"},
        ],
        "UnknownEvent": [{"command": "./hooks/check"}],
    }


def test_hooks_overview_projection_and_endpoint(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """按插件×事件计数＋启停态＋skipped；与运行时加载同源；端点零命令/参数。"""
    assembly = _assembly(tmp_path, monkeypatch)
    _plugin(assembly, PLUGIN_A, name="demo-plugin", display_name="演示插件",
            hooks=_hooks_payload())
    _plugin(assembly, PLUGIN_B, name="no-hooks", display_name="无 hooks 插件")

    overview = hooks_overview(assembly)
    rows = overview["hooks"]
    assert [row["plugin_id"] for row in rows] == [PLUGIN_A]
    row = rows[0]
    assert row["plugin_name"] == "demo-plugin"
    assert row["display_name"] == "演示插件"
    assert row["plugin_enabled"] is True
    assert row["binding_enabled"] is True
    assert row["binding_id"] == f"plugin:{PLUGIN_A}:hooks.json"
    assert row["events"] == [
        {"event": "SessionStart", "count": 1},
        {"event": "PreToolUse", "count": 2},
    ]
    assert set(row["skipped"]) == {"event:UnknownEvent", "handler:PreToolUse:2"}
    assert set(overview["skipped"]) == {
        f"{PLUGIN_A}:event:UnknownEvent",
        f"{PLUGIN_A}:handler:PreToolUse:2",
    }
    assert "error_code" not in row

    registry = HookRegistry.load(assembly)
    assert len(registry.bindings("SessionStart")) == 1
    assert len(registry.bindings("PreToolUse")) == 2

    app = FastAPI()
    app.include_router(build_hooks_router(assembly))
    response = TestClient(app).get("/v1/capabilities/hooks")
    assert response.status_code == 200, response.text
    assert response.json() == overview
    assert "./hooks/check" not in json.dumps(response.json())
    assert "--a" not in json.dumps(response.json())


def test_hooks_overview_reflects_enable_states(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """插件停用与绑定停用分别投影；运行时加载按两者共同过滤。"""
    assembly = _assembly(tmp_path, monkeypatch)
    _plugin(assembly, PLUGIN_A, name="demo-plugin", display_name="演示插件",
            hooks=_hooks_payload())
    _plugin(assembly, PLUGIN_B, name="other-plugin", display_name="另一插件",
            hooks=_hooks_payload())
    assembly.state.set_enabled(
        component_binding_id(PLUGIN_A, HOOKS_COMPONENT_PATH), False)
    assembly.state.set_enabled(PLUGIN_B, False)

    rows = {row["plugin_id"]: row for row in hooks_overview(assembly)["hooks"]}
    assert rows[PLUGIN_A]["plugin_enabled"] is True
    assert rows[PLUGIN_A]["binding_enabled"] is False
    assert rows[PLUGIN_B]["plugin_enabled"] is False
    assert rows[PLUGIN_B]["binding_enabled"] is True
    assert HookRegistry.load(assembly).events == {}


def test_hooks_overview_invalid_config_reported(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """hooks.json 外层非法：该插件事件为空并带 error_code，整体 skipped 披露。"""
    assembly = _assembly(tmp_path, monkeypatch)
    _plugin(assembly, PLUGIN_A, name="demo-plugin", display_name="演示插件",
            raw_hooks="not-json")

    overview = hooks_overview(assembly)
    row = overview["hooks"][0]
    assert row["plugin_id"] == PLUGIN_A
    assert row["error_code"] == "HOOKS_CONFIG_INVALID"
    assert row["events"] == []
    assert overview["skipped"] == [f"{PLUGIN_A}:HOOKS_CONFIG_INVALID"]


async def test_binding_enable_disable_via_existing_endpoint(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """绑定启停复用既有 enable/disable：身份键 plugin:<id>:hooks.json，不触发连接器同步。"""
    assembly = _assembly(tmp_path, monkeypatch)
    _plugin(assembly, PLUGIN_A, name="demo-plugin", display_name="演示插件",
            hooks=_hooks_payload())

    class _CountingRuntime:
        def __init__(self) -> None:
            self.syncs = 0

        async def apply_connectors(self) -> dict[str, object]:
            self.syncs += 1
            return {"applied": [], "removed": [], "errors": []}

    runtime = _CountingRuntime()
    app = FastAPI()
    app.include_router(build_enable_disable_router(
        assembly, org_fetch=lambda token: {}, runtime=runtime,  # type: ignore[arg-type]
    ))
    binding_id = component_binding_id(PLUGIN_A, HOOKS_COMPONENT_PATH)
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://kernel") as client:
        disabled = await client.post(f"/v1/capabilities/{binding_id}/disable")
        assert disabled.status_code == 200, disabled.text
        assert assembly.state.is_enabled(binding_id) is False
        assert runtime.syncs == 0
        assert HookRegistry.load(assembly).bindings("SessionStart") == ()

        enabled = await client.post(f"/v1/capabilities/{binding_id}/enable")
        assert enabled.status_code == 200, enabled.text
        assert assembly.state.is_enabled(binding_id) is True
        assert runtime.syncs == 0
        assert len(HookRegistry.load(assembly).bindings("SessionStart")) == 1

        missing = await client.post(
            f"/v1/capabilities/plugin:{PLUGIN_A}:missing.json/enable")
        assert missing.status_code == 404
        assert missing.json()["detail"]["code"] == "CAPABILITY_NOT_INSTALLED"
