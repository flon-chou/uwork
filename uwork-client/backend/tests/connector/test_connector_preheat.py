"""连接器生命周期预热与轮内降级（设计 §8.17.8；阶段 4）。"""

from __future__ import annotations

import asyncio
import json
import sqlite3
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from agentscope.app.message_bus import InMemoryMessageBus, MessageBusKeys

from tests.support.schema import create_platform_schema
from uwork_kernel.connector.preheat import ConnectorPreheat
from uwork_kernel.connector.round import ConnectorRoundMiddleware
from uwork_kernel.turn.contract import BatchState
from uwork_kernel.turn.store import PendingReplyStore

CONNECTOR = "cccccccccccc"


class FakeWorkspace:
    state_root: str | None = None
    workdir = "."


class FakeRuntime:
    def __init__(
        self,
        errors: list[dict[str, object]] | None = None,
        names: dict[str, str] | None = None,
    ) -> None:
        self.errors = errors or []
        self.names = names or {}
        self.calls = 0
        self.gate: asyncio.Event | None = None
        self.last_apply_errors: list[dict[str, object]] = []
        self.spec_revision = 0
        self.workspaces: list[Any] = []
        self.default_mcps: list[Any] = []

    async def ensure_session(
        self, workspace: Any, agent_id: str, session_id: str
    ) -> list[dict[str, object]]:
        self.calls += 1
        self.workspaces.append(workspace)
        if self.gate is not None:
            await self.gate.wait()
        return list(self.errors)

    def display_name(self, capability_id: str) -> str:
        return self.names.get(capability_id) or capability_id

    def enabled_connectors(self) -> list[dict[str, str]]:
        return [{"capability_id": CONNECTOR, "name": self.display_name(CONNECTOR)}]


class FakePreheat:
    def __init__(self, connectors: list[dict[str, str]] | None = None) -> None:
        self._connectors = connectors or [
            {"capability_id": CONNECTOR, "name": CONNECTOR, "reason": "连接超时"}
        ]

    def round_state(self, workspace: Any, agent_id: str, session_id: str):
        return list(self._connectors)


async def _wait_ready(preheat: ConnectorPreheat, workspace: Any) -> None:
    for _ in range(100):
        if preheat.round_state(workspace, "a", "s") == []:
            return
        await asyncio.sleep(0.01)
    raise AssertionError("预热未在预期时间内 ready")


async def test_preheat_runs_once_and_round_state_is_read_only() -> None:
    runtime = FakeRuntime()
    preheat = ConnectorPreheat(runtime)  # type: ignore[arg-type]
    workspace = FakeWorkspace()
    preheat.preheat(workspace, "a", "s")  # type: ignore[arg-type]
    assert preheat.round_state(workspace, "a", "s")[0]["reason"] == "预热未完成"
    await _wait_ready(preheat, workspace)
    assert runtime.calls == 1
    preheat.preheat(workspace, "a", "s")  # ready 不重跑
    await asyncio.sleep(0.02)
    assert runtime.calls == 1


async def test_preheat_degraded_reports_reason_and_retries_on_next_activation() -> None:
    runtime = FakeRuntime(errors=[{"capability_id": CONNECTOR, "message": "connect timeout"}])
    preheat = ConnectorPreheat(runtime)  # type: ignore[arg-type]
    workspace = FakeWorkspace()
    preheat.preheat(workspace, "a", "s")  # type: ignore[arg-type]
    for _ in range(100):
        degraded = preheat.round_state(workspace, "a", "s")
        if degraded and degraded[0]["reason"] == "连接超时":
            break
        await asyncio.sleep(0.01)
    assert degraded == [{
        "capability_id": CONNECTOR, "name": CONNECTOR, "reason": "连接超时",
    }]
    preheat.preheat(workspace, "a", "s")  # degraded 下次激活重试
    await asyncio.sleep(0.02)
    assert runtime.calls == 2


def test_connector_round_records_degraded_monitor_without_inline_event(tmp_path: Path) -> None:
    db = tmp_path / "platform.db"
    create_platform_schema(db)
    pending = PendingReplyStore(db)
    pending.upsert_started(
        reply_id="r1", session_id="s1", space_id="sp1", model_id="m1",
        billable=False, batch_state=BatchState.NO,
    )
    pending.update_monitor("r1", lambda monitor: monitor.update(capability_references=[{
        "capability_id": CONNECTOR, "kind": "connector", "display_name": "文档库",
    }]))
    bus = InMemoryMessageBus()
    middleware = ConnectorRoundMiddleware(
        FakePreheat(), object(), "a", "s1", pending, bus,  # type: ignore[arg-type]
    )

    async def next_handler(**_kwargs: Any):
        yield SimpleNamespace(type="REPLY_START", reply_id="r1")
        yield SimpleNamespace(type="REPLY_END", reply_id="r1", finished_reason="completed")

    async def run() -> tuple[list[Any], list[Any]]:
        events = [event async for event in middleware.on_reply(object(), {}, next_handler)]
        entries = await bus.log_read(MessageBusKeys.session_events("s1"))
        return events, entries

    events, entries = asyncio.run(run())
    assert [getattr(event, "type", "") for event in events] == ["REPLY_START", "REPLY_END"]
    assert not [event for event in events if getattr(event, "name", "") == "connector_degraded"]
    with sqlite3.connect(db) as conn:
        (monitor_json,) = conn.execute(
            "SELECT monitor_json FROM business_pending_reply WHERE reply_id='r1'"
        ).fetchone()
    monitor = json.loads(monitor_json)
    degraded = next(
        item for item in monitor["capabilities"] if item["capability_id"] == CONNECTOR
    )
    assert degraded["assembly"] == "degraded"
    assert degraded["error_code"] == "CONNECTOR_DEGRADED"
    assert degraded["error_detail"] == "连接超时"
    # 降级状态随 chat_monitor_updated 推送（监控面板告警同源）
    pushed = [
        payload["value"] for _, payload in entries
        if payload.get("name") == "chat_monitor_updated"
    ]
    assert any(
        any(
            item.get("capability_id") == CONNECTOR
            and item.get("assembly") == "degraded"
            and item.get("error_detail") == "连接超时"
            for item in value.get("monitor", {}).get("capabilities", [])
        )
        for value in pushed
    )


def test_unreferenced_connector_never_projected_degraded(tmp_path: Path) -> None:
    """新任务未引入连接器：预热降级不写 monitor.capabilities，也不推送降级告警。"""
    db = tmp_path / "platform.db"
    create_platform_schema(db)
    pending = PendingReplyStore(db)
    pending.upsert_started(
        reply_id="r0", session_id="s1", space_id="sp1", model_id="m1",
        billable=False, batch_state=BatchState.NO,
    )
    pending.update_monitor("r0", lambda monitor: monitor.update(capability_references=[]))
    bus = InMemoryMessageBus()
    middleware = ConnectorRoundMiddleware(
        FakePreheat(), object(), "a", "s1", pending, bus,  # type: ignore[arg-type]
    )

    async def next_handler(**_kwargs: Any):
        yield SimpleNamespace(type="REPLY_START", reply_id="r0")
        yield SimpleNamespace(type="REPLY_END", reply_id="r0", finished_reason="completed")

    async def run() -> list[Any]:
        _ = [event async for event in middleware.on_reply(object(), {}, next_handler)]
        return await bus.log_read(MessageBusKeys.session_events("s1"))

    entries = asyncio.run(run())
    with sqlite3.connect(db) as conn:
        (monitor_json,) = conn.execute(
            "SELECT monitor_json FROM business_pending_reply WHERE reply_id='r0'"
        ).fetchone()
    assert json.loads(monitor_json)["capabilities"] == []
    assert not [
        value for _, payload in entries
        if payload.get("name") == "chat_monitor_updated"
        for value in [payload["value"]]
        if value.get("monitor", {}).get("capabilities")
    ]


def test_only_referenced_degraded_connector_is_projected(tmp_path: Path) -> None:
    """同轮多个连接器降级时，只投影本轮引入（已引用）的那一个。"""
    other = "dddddddddddd"
    db = tmp_path / "platform.db"
    create_platform_schema(db)
    pending = PendingReplyStore(db)
    pending.upsert_started(
        reply_id="r2", session_id="s1", space_id="sp1", model_id="m1",
        billable=False, batch_state=BatchState.NO,
    )
    pending.update_monitor("r2", lambda monitor: monitor.update(capability_references=[{
        "capability_id": CONNECTOR, "kind": "connector", "display_name": "文档库",
    }]))
    preheat = FakePreheat([
        {"capability_id": CONNECTOR, "name": "文档库", "reason": "连接超时"},
        {"capability_id": other, "name": "未引入连接器", "reason": "连接超时"},
    ])
    middleware = ConnectorRoundMiddleware(
        preheat, object(), "a", "s1", pending, InMemoryMessageBus(),  # type: ignore[arg-type]
    )

    async def next_handler(**_kwargs: Any):
        yield SimpleNamespace(type="REPLY_START", reply_id="r2")
        yield SimpleNamespace(type="REPLY_END", reply_id="r2", finished_reason="completed")

    async def run() -> None:
        _ = [event async for event in middleware.on_reply(object(), {}, next_handler)]

    asyncio.run(run())
    with sqlite3.connect(db) as conn:
        (monitor_json,) = conn.execute(
            "SELECT monitor_json FROM business_pending_reply WHERE reply_id='r2'"
        ).fetchone()
    degraded = json.loads(monitor_json)["capabilities"]
    assert [item["capability_id"] for item in degraded] == [CONNECTOR]
    assert degraded[0]["error_detail"] == "连接超时"


@pytest.mark.asyncio
async def test_ensure_session_does_not_refresh_live_instances() -> None:
    """删除每轮无条件的凭证刷新：预热只补齐，不 list/刷新运行时实例。"""
    from uwork_kernel.connector.directory import ConnectorSpec
    from uwork_kernel.connector.runtime import ConnectorRuntime

    class Workspace:
        state_root = "."

        def __init__(self) -> None:
            self.added: list[str] = []
            self.listed = 0

        async def add_mcp(self, client: Any, **_kwargs: Any) -> Any:
            self.added.append(client.name)
            return client

        async def list_mcps(self, **_kwargs: Any) -> list[Any]:
            self.listed += 1
            return []

    workspace = Workspace()
    runtime = ConnectorRuntime(basedir=Path("."), user_id="a")
    runtime._specs = {  # type: ignore[attr-defined]
        CONNECTOR: ConnectorSpec(
            capability_id=CONNECTOR, mcp_type="stdio", command="echo",
            env_key_refs={"X": "x"},
        )
    }
    errors = await runtime.ensure_session(workspace, "a", "s")  # type: ignore[arg-type]
    assert errors == []
    assert workspace.added == [CONNECTOR]
    assert workspace.listed == 0

async def test_warming_connector_does_not_block_round_start(tmp_path: Path) -> None:
    """预热任务阻塞时，轮内只读状态并降级，REPLY_START 不被推迟。"""
    db = tmp_path / "platform.db"
    create_platform_schema(db)
    pending = PendingReplyStore(db)
    pending.upsert_started(
        reply_id="r-fast", session_id="s-fast", space_id="sp", model_id="m",
        billable=False, batch_state=BatchState.NO,
    )
    runtime = FakeRuntime()
    runtime.gate = asyncio.Event()
    preheat = ConnectorPreheat(runtime)  # type: ignore[arg-type]
    workspace = FakeWorkspace()
    preheat.preheat(workspace, "a", "s-fast")  # type: ignore[arg-type]
    middleware = ConnectorRoundMiddleware(
        preheat, workspace, "a", "s-fast", pending, InMemoryMessageBus(),  # type: ignore[arg-type]
    )

    async def next_handler(**_kwargs: Any):
        yield SimpleNamespace(type="REPLY_START", reply_id="r-fast")
        yield SimpleNamespace(type="REPLY_END", reply_id="r-fast", finished_reason="completed")

    # 只取首个事件：若轮内等待预热，0.5s 内拿不到 REPLY_START。
    first = await asyncio.wait_for(
        middleware.on_reply(object(), {}, next_handler).__anext__(), timeout=0.5
    )
    assert first.type == "REPLY_START"
    runtime.gate.set()
    await asyncio.sleep(0.05)


async def test_credential_refresh_errors_are_projected_degraded() -> None:
    runtime = FakeRuntime()
    preheat = ConnectorPreheat(runtime)  # type: ignore[arg-type]
    workspace = FakeWorkspace()
    preheat.preheat(workspace, "a", "s")  # type: ignore[arg-type]
    await _wait_ready(preheat, workspace)
    runtime.last_apply_errors = [
        {"capability_id": CONNECTOR, "message": "凭证注入失败", "refresh": True}
    ]
    degraded = preheat.round_state(workspace, "a", "s")
    assert degraded == [{
        "capability_id": CONNECTOR, "name": CONNECTOR, "reason": "连接失败",
    }]


@pytest.mark.asyncio
async def test_connector_timeout_only_abandons_that_connector() -> None:
    from uwork_kernel.connector.directory import ConnectorSpec
    from uwork_kernel.connector.runtime import ConnectorRuntime

    class SlowWorkspace:
        state_root = "."

        async def add_mcp(self, client: Any, **_kwargs: Any) -> Any:
            await asyncio.sleep(1)
            return client

    runtime = ConnectorRuntime(basedir=Path("."), user_id="a", op_timeout=0.01)
    runtime._specs = {  # type: ignore[attr-defined]
        CONNECTOR: ConnectorSpec(
            capability_id=CONNECTOR, mcp_type="stdio", command="echo",
            env_key_refs={"X": "x"},
        )
    }
    errors = await asyncio.wait_for(
        runtime.ensure_session(SlowWorkspace(), "a", "s"), timeout=0.5  # type: ignore[arg-type]
    )
    assert errors[0]["capability_id"] == CONNECTOR
    assert "超时" in str(errors[0]["message"])


async def test_spec_revision_change_invalidates_ready_state() -> None:
    runtime = FakeRuntime()
    preheat = ConnectorPreheat(runtime)  # type: ignore[arg-type]
    workspace = FakeWorkspace()
    preheat.preheat(workspace, "a", "s")  # type: ignore[arg-type]
    await _wait_ready(preheat, workspace)
    runtime.spec_revision += 1  # 启用集合/凭证变更
    assert preheat.round_state(workspace, "a", "s")[0]["reason"] == "预热未完成"
    preheat.preheat(workspace, "a", "s")  # type: ignore[arg-type]
    await _wait_ready(preheat, workspace)
    assert runtime.calls == 2


async def test_wiring_preheats_the_round_workspace_instance() -> None:
    """预热必须按会话持久化的 workspace_id 取实例：否则按会话隔离的新发实例
    与轮次实际工作区不是同一对象，预热状态永远查不到（轮内误报连接器不可用）。"""
    from uwork_kernel.assembly.connectors import build_connector_wiring

    round_workspace = FakeWorkspace()
    other_workspace = FakeWorkspace()
    resolved: list[tuple[str, str, str, str | None]] = []

    class Manager:
        async def get_workspace(
            self, user_id: str, agent_id: str, session_id: str,
            workspace_id: str | None = None,
        ) -> Any:
            resolved.append((user_id, agent_id, session_id, workspace_id))
            return round_workspace

    async def workspace_id_of(
        _user_id: str, _agent_id: str, _session_id: str
    ) -> str | None:
        return "uwdraft_ws1"

    runtime = FakeRuntime()
    preheat, _factory, _tools = build_connector_wiring(
        connectors=runtime, pending=None, bus=None, workspace_manager=Manager(),
        account_id="acct", attachment_tools=None, workspace_id_of=workspace_id_of,
    )
    preheat.schedule("s", "a")
    for _ in range(100):
        if preheat.round_state(round_workspace, "a", "s") == []:  # type: ignore[arg-type]
            break
        await asyncio.sleep(0.01)
    assert resolved == [("acct", "a", "s", "uwdraft_ws1")]
    assert runtime.workspaces == [round_workspace]
    # 别的实例不共享该状态（状态按工作区实例归属）
    assert preheat.round_state(other_workspace, "a", "s")[0]["reason"] == "预热未完成"  # type: ignore[arg-type]


async def test_wiring_skips_preheat_when_session_has_no_workspace_binding() -> None:
    from uwork_kernel.assembly.connectors import build_connector_wiring

    class Manager:
        async def get_workspace(self, *_args: Any, **_kwargs: Any) -> Any:
            raise AssertionError("未绑定不得按缺省 id 取工作区（会新发实例）")

    async def workspace_id_of(
        _user_id: str, _agent_id: str, _session_id: str
    ) -> str | None:
        return None

    runtime = FakeRuntime()
    preheat, _factory, _tools = build_connector_wiring(
        connectors=runtime, pending=None, bus=None, workspace_manager=Manager(),
        account_id="acct", attachment_tools=None, workspace_id_of=workspace_id_of,
    )
    preheat.schedule("s", "a")
    await asyncio.sleep(0.02)
    assert runtime.calls == 0


async def test_refresh_error_for_other_session_does_not_degrade() -> None:
    runtime = FakeRuntime()
    preheat = ConnectorPreheat(runtime)  # type: ignore[arg-type]
    workspace = FakeWorkspace()
    preheat.preheat(workspace, "a", "s")  # type: ignore[arg-type]
    await _wait_ready(preheat, workspace)
    runtime.last_apply_errors = [{
        "capability_id": CONNECTOR, "message": "凭证注入失败", "refresh": True,
        "agent_id": "a", "session_id": "other-session",
    }]
    assert preheat.round_state(workspace, "a", "s") == []  # type: ignore[arg-type]
    assert preheat.round_state(workspace, "a", "other-session")[0]["capability_id"] == CONNECTOR  # type: ignore[arg-type]


async def test_degraded_entries_use_connector_display_name() -> None:
    runtime = FakeRuntime(
        errors=[{"capability_id": CONNECTOR, "message": "connect timeout"}],
        names={CONNECTOR: "@modelcontextprotocol/fetch"},
    )
    preheat = ConnectorPreheat(runtime)  # type: ignore[arg-type]
    workspace = FakeWorkspace()
    preheat.preheat(workspace, "a", "s")  # type: ignore[arg-type]
    for _ in range(100):
        degraded = preheat.round_state(workspace, "a", "s")
        if degraded and degraded[0]["reason"] == "连接超时":
            break
        await asyncio.sleep(0.01)
    assert degraded == [{
        "capability_id": CONNECTOR, "name": "@modelcontextprotocol/fetch", "reason": "连接超时",
    }]


async def test_default_inherited_connector_never_reported_as_warming(tmp_path: Path) -> None:
    """默认模板继承的连接器不依赖预热：冷态/预热中都不报不可用（新会话首轮竞态不误报）。"""
    runtime = FakeRuntime()
    runtime.default_mcps = [SimpleNamespace(name=CONNECTOR)]
    preheat = ConnectorPreheat(runtime)  # type: ignore[arg-type]
    workspace = FakeWorkspace()
    assert preheat.round_state(workspace, "a", "s") == []  # 冷态：默认面已在场
    runtime.gate = asyncio.Event()
    preheat.preheat(workspace, "a", "s")  # type: ignore[arg-type]
    await asyncio.sleep(0)
    assert runtime.calls == 1
    assert preheat.is_warming(workspace, "a", "s") is True
    assert preheat.round_state(workspace, "a", "s") == []  # 预热中：默认继承不受影响
    runtime.gate.set()
    await asyncio.sleep(0.01)
    assert preheat.round_state(workspace, "a", "s") == []


async def test_forked_session_missing_connector_still_reports_warming(tmp_path: Path) -> None:
    """已分叉会话的 .mcp 声明缺该连接器时，预热未完成仍如实报降级。"""
    workspace = FakeWorkspace()
    workspace.workdir = "."
    workspace.state_root = str(tmp_path)
    (tmp_path / ".mcp").write_text(
        json.dumps({"version": 2, "mcps": {"a": {"s": []}}}), encoding="utf-8",
    )
    runtime = FakeRuntime()
    runtime.default_mcps = [SimpleNamespace(name=CONNECTOR)]
    runtime.gate = asyncio.Event()
    preheat = ConnectorPreheat(runtime)  # type: ignore[arg-type]
    preheat.preheat(workspace, "a", "s")  # type: ignore[arg-type]
    assert preheat.round_state(workspace, "a", "s") == [{
        "capability_id": CONNECTOR, "name": CONNECTOR, "reason": "预热未完成",
    }]
    runtime.gate.set()
    await _wait_ready(preheat, workspace)
    assert preheat.round_state(workspace, "a", "s") == []


async def test_forked_session_declared_connector_is_not_reported_as_warming(tmp_path: Path) -> None:
    workspace = FakeWorkspace()
    workspace.workdir = "."
    workspace.state_root = str(tmp_path)
    (tmp_path / ".mcp").write_text(
        json.dumps({"version": 2, "mcps": {"a": {"s": [{"name": CONNECTOR}]}}}),
        encoding="utf-8",
    )
    runtime = FakeRuntime()
    runtime.default_mcps = [SimpleNamespace(name=CONNECTOR)]
    runtime.gate = asyncio.Event()
    preheat = ConnectorPreheat(runtime)  # type: ignore[arg-type]
    preheat.preheat(workspace, "a", "s")  # type: ignore[arg-type]
    assert preheat.round_state(workspace, "a", "s") == []
    runtime.gate.set()
    await _wait_ready(preheat, workspace)


def test_reply_start_toolkit_presence_clears_degraded_snapshot(tmp_path: Path) -> None:
    """步骤 2 快照判降级、但 REPLY_START 时 MCP 已在 basic 工具组：不再报降级。"""
    db = tmp_path / "platform.db"
    create_platform_schema(db)
    pending = PendingReplyStore(db)
    pending.upsert_started(
        reply_id="r2", session_id="s1", space_id="sp1", model_id="m1",
        billable=False, batch_state=BatchState.NO,
    )
    middleware = ConnectorRoundMiddleware(
        FakePreheat(), object(), "a", "s1", pending, InMemoryMessageBus(),  # type: ignore[arg-type]
    )
    agent = SimpleNamespace(toolkit=SimpleNamespace(tool_groups=[
        SimpleNamespace(mcps=[SimpleNamespace(name=CONNECTOR)]),
    ]))

    async def next_handler(**_kwargs: Any):
        yield SimpleNamespace(type="REPLY_START", reply_id="r2")
        yield SimpleNamespace(type="REPLY_END", reply_id="r2", finished_reason="completed")

    async def run() -> None:
        _ = [event async for event in middleware.on_reply(agent, {}, next_handler)]

    asyncio.run(run())
    with sqlite3.connect(db) as conn:
        (monitor_json,) = conn.execute(
            "SELECT monitor_json FROM business_pending_reply WHERE reply_id='r2'"
        ).fetchone()
    assert monitor_json is None


def test_bootstrap_ineligible_connector_projected_degraded(tmp_path: Path) -> None:
    """启动播种的缺授权连接器登记进 last_apply_errors，轮内降级投影可见。"""
    from uwork_kernel.connector.runtime import ConnectorRuntime

    directory = tmp_path / "connectors" / CONNECTOR
    directory.mkdir(parents=True)
    (directory / "connector.json").write_text(json.dumps({
        "mcp_type": "http",
        "url": "https://mcp.example.com/mcp",
        "auth_type": "bearer",
        "headers_key_refs": {"Authorization": f"uwork:connector:{CONNECTOR}:TOKEN"},
        "credential_keys": [{"key": "TOKEN", "name": "Authorization", "isRequired": True}],
    }), encoding="utf-8")

    def deny(_ref: str) -> str:
        raise RuntimeError("secret missing")

    runtime = ConnectorRuntime(basedir=tmp_path / "acct", user_id="a", secret_fetch=deny)
    runtime.bootstrap([directory])
    assert any(
        item.get("capability_id") == CONNECTOR for item in runtime.last_apply_errors
    )
    preheat = ConnectorPreheat(runtime)  # type: ignore[arg-type]
    assert preheat.round_state(FakeWorkspace(), "a", "s") == [{
        "capability_id": CONNECTOR, "name": CONNECTOR, "reason": "凭证未授权",
    }]  # type: ignore[arg-type]


def test_degraded_snapshot_never_overwrites_assembled_capability() -> None:
    """能力装配晚于 REPLY_START 成功时，快照降级不得覆盖已装配结果；未引入的不投影。"""
    from uwork_kernel.connector.round import _mark_degraded

    referenced = [{
        "capability_id": CONNECTOR, "kind": "connector", "display_name": "文档库",
    }]
    monitor: dict[str, Any] = {
        "capability_references": referenced,
        "capabilities": [{
            "capability_id": CONNECTOR, "kind": "connector", "display_name": "文档库",
            "assembly": "assembled", "tools": [f"mcp__{CONNECTOR}__fetch"], "calls": [],
        }],
    }
    _mark_degraded(monitor, [{
        "capability_id": CONNECTOR, "name": "文档库", "reason": "预热未完成",
    }])
    item = monitor["capabilities"][0]
    assert item["assembly"] == "assembled"
    assert "error_code" not in item

    fresh: dict[str, Any] = {"capability_references": referenced, "capabilities": []}
    _mark_degraded(fresh, [{
        "capability_id": CONNECTOR, "name": "文档库", "reason": "预热未完成",
    }])
    assert fresh["capabilities"][0]["assembly"] == "degraded"
    assert fresh["capabilities"][0]["error_detail"] == "预热未完成"

    unreferenced: dict[str, Any] = {"capability_references": [], "capabilities": []}
    _mark_degraded(unreferenced, [{
        "capability_id": CONNECTOR, "name": "文档库", "reason": "预热未完成",
    }])
    assert unreferenced["capabilities"] == []
