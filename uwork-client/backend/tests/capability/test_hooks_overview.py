"""hooks 统一清单与插件正文投影判据（§3.18/§3.20.8）。

投影单源＝hooks_registry（与运行时 HookRegistry.load 共用解析与启停判定）；
统一清单按来源标注＋事件→handler 明细（本地设置 UI 可展示命令）；绑定启停复用既有 enable/disable。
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
from uwork_kernel.capability.hooks_overview import hooks_overview, plugin_hooks_body
from uwork_kernel.capability.hooks_registry import HookRegistry
from uwork_kernel.capability.plugin_manifest import (
    PLUGIN_SCHEMA_1_1_0,
    component_binding_id,
)
from uwork_kernel.capability.user_hooks import save_user_hooks
from uwork_kernel.platform.db import init_databases

PLUGIN_A = "aaaaaaaaaaaa"
PLUGIN_B = "bbbbbbbbbbbb"
ACCOUNT = "qz4m2xk7ab3c"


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


def test_plugin_overview_projection_and_endpoint(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """插件行带来源标注＋事件→handler 明细（command/args）＋启停态＋skipped；端点同源。"""
    assembly = _assembly(tmp_path, monkeypatch)
    _plugin(assembly, PLUGIN_A, name="demo-plugin", display_name="演示插件",
            hooks=_hooks_payload())
    _plugin(assembly, PLUGIN_B, name="no-hooks", display_name="无 hooks 插件")

    overview = hooks_overview(assembly)
    rows = overview["hooks"]
    assert [row["plugin_id"] for row in rows] == [PLUGIN_A]
    row = rows[0]
    assert row["source"] == "plugin"
    assert row["plugin_name"] == "demo-plugin"
    assert row["display_name"] == "演示插件"
    assert row["plugin_enabled"] is True
    assert row["binding_enabled"] is True
    assert row["binding_id"] == f"plugin:{PLUGIN_A}:hooks.json"
    events = {e["event"]: e for e in row["events"]}
    assert events["SessionStart"]["count"] == 1
    assert events["PreToolUse"]["count"] == 2
    pre_handlers = events["PreToolUse"]["handlers"]
    assert pre_handlers[0]["command"] == "./hooks/check"
    assert pre_handlers[0]["args"] == ["--a", "${PLUGIN_DATA}"]
    assert pre_handlers[0]["enabled"] is True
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


def test_user_row_in_overview(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """用户级行来源标注＋handler 明细（matcher/timeout/async/enabled）＋位置键。"""
    assembly = _assembly(tmp_path, monkeypatch)
    save_user_hooks(ACCOUNT, {"hooks": {"PostToolUse": [{"matcher": "Write", "hooks": [
        {"type": "command", "command": "echo hi"},
        {"type": "command", "command": "node", "args": ["a.js"],
         "timeout": 5, "async": True},
    ]}]}, "state": {"PostToolUse:0:0": False}})
    overview = hooks_overview(assembly, ACCOUNT)
    rows = overview["hooks"]
    assert rows[0]["source"] == "user"
    assert rows[0]["display_name"] == "用户级"
    handlers = rows[0]["events"][0]["handlers"]
    assert handlers[0]["command"] == "echo hi"
    assert handlers[0]["matcher"] == "Write"
    assert handlers[0]["timeout"] == 600.0
    assert handlers[0]["enabled"] is False
    assert handlers[0]["group"] == 0 and handlers[0]["handler"] == 0
    assert handlers[1]["timeout"] == 5.0 and handlers[1]["async"] is True
    assert handlers[1]["enabled"] is True


def test_user_row_projects_extended_events_and_subagent_skipped(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """用户级行按生命周期序投影 15 可执行事件；子代理事件仍入 skipped 披露。"""
    assembly = _assembly(tmp_path, monkeypatch)
    handler = [{"hooks": [{"type": "command", "command": "echo hi"}]}]
    save_user_hooks(ACCOUNT, {"hooks": {
        "PostModelSwitch": handler,
        "SessionEnd": handler,
        "Notification": handler,
        "PreModelSwitch": handler,
        "PreCompact": handler,
        "SubagentStart": handler,
        "SubagentStop": handler,
    }})
    overview = hooks_overview(assembly, ACCOUNT)
    row = overview["hooks"][0]
    assert [e["event"] for e in row["events"]] == [
        "PreCompact", "SessionEnd", "Notification", "PreModelSwitch", "PostModelSwitch",
    ]
    assert set(row["skipped"]) == {"event:SubagentStart", "event:SubagentStop"}
    assert "user:event:SubagentStart" in overview["skipped"]


def test_user_outer_invalid_only_disables_user_source(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """用户文件外层非法：用户行带 error_code，插件源不受影响。"""
    assembly = _assembly(tmp_path, monkeypatch)
    _plugin(assembly, PLUGIN_A, name="demo-plugin", display_name="演示插件",
            hooks={"SessionStart": [{"command": "./hooks/check"}]})
    from uwork_kernel.platform import runtime_paths
    path = runtime_paths.account_user_hooks_file(ACCOUNT)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("{bad", encoding="utf-8")
    overview = hooks_overview(assembly, ACCOUNT)
    rows = overview["hooks"]
    assert rows[0]["source"] == "user"
    assert rows[0]["error_code"] == "USER_HOOKS_CONFIG_INVALID"
    assert rows[0]["events"] == []
    assert rows[1]["source"] == "plugin"
    assert rows[1]["events"][0]["count"] == 1
    assert "user:USER_HOOKS_CONFIG_INVALID" in overview["skipped"]


def test_overview_reflects_enable_states(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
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


def test_overview_invalid_config_reported(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    assembly = _assembly(tmp_path, monkeypatch)
    _plugin(assembly, PLUGIN_A, name="demo-plugin", display_name="演示插件",
            raw_hooks="not-json")
    overview = hooks_overview(assembly)
    row = overview["hooks"][0]
    assert row["plugin_id"] == PLUGIN_A
    assert row["error_code"] == "HOOKS_CONFIG_INVALID"
    assert row["events"] == []
    assert overview["skipped"] == [f"{PLUGIN_A}:HOOKS_CONFIG_INVALID"]


def test_plugin_hooks_body_readonly(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """插件正文投影：事件→handler command/args/extensions＋skipped；无 hooks 空态。"""
    assembly = _assembly(tmp_path, monkeypatch)
    _plugin(assembly, PLUGIN_A, name="demo-plugin", display_name="演示插件",
            hooks={"PreToolUse": [{"command": "./hooks/check", "args": ["--a"]}]})
    body = plugin_hooks_body(assembly, PLUGIN_A)
    assert body["plugin_id"] == PLUGIN_A
    assert body["events"][0]["event"] == "PreToolUse"
    handler = body["events"][0]["handlers"][0]
    assert handler["command"] == "./hooks/check"
    assert handler["args"] == ["--a"]
    assert "extensions" in handler
    assert plugin_hooks_body(assembly, PLUGIN_B) == {
        "plugin_id": PLUGIN_B, "events": [], "skipped": []}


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