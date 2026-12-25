"""连接器生命周期预热、轮内有界 join 与降级投影（设计 §8.17.8）。"""

from __future__ import annotations

import asyncio
import json
import sqlite3
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from agentscope.app.message_bus import InMemoryMessageBus, MessageBusKeys
from agentscope.mcp import HttpMCPConfig, MCPClient

from tests.support.schema import create_platform_schema
from uwork_kernel.connector.preheat import (
    CONNECTOR_ROUND_JOIN_TIMEOUT,
    ConnectorPreheat,
    retry_delay,
)
from uwork_kernel.connector.round import ConnectorRoundMiddleware
from uwork_kernel.turn.contract import BatchState
from uwork_kernel.turn.store import PendingReplyStore

CONNECTOR = "cccccccccccc"
CONNECTOR2 = "dddddddddddd"


class FakeWorkspace:
    state_root: str | None = None
    workdir = "."

    def __init__(self) -> None:
        self.default_mcps: list[Any] = []


class FakeRuntime:
    def __init__(
        self,
        *,
        stdio: list[str] | None = None,
        names: dict[str, str] | None = None,
        gates: dict[str, asyncio.Event] | None = None,
        failures: dict[str, str] | None = None,
    ) -> None:
        self.stdio = [CONNECTOR] if stdio is None else stdio
        self.names = names or {}
        self.gates = gates or {}
        self.failures = failures or {}
        self.calls = 0
        self.calls_by_id: dict[str, int] = {}
        self.prepare_calls = 0
        self.last_apply_errors: list[dict[str, object]] = []
        self.spec_revision = 0
        self.workspaces: list[Any] = []
        self.default_mcps: list[Any] = []
        self.prepare_gate: asyncio.Event | None = None

    async def prepare_session(
        self, workspace: Any, agent_id: str, session_id: str
    ) -> list[dict[str, object]]:
        self.prepare_calls += 1
        self.workspaces.append(workspace)
        if self.prepare_gate is not None:
            await self.prepare_gate.wait()
        return []

    async def warm_connector(
        self, workspace: Any, agent_id: str, session_id: str, capability_id: str
    ) -> None:
        self.calls += 1
        self.calls_by_id[capability_id] = self.calls_by_id.get(capability_id, 0) + 1
        gate = self.gates.get(capability_id)
        if gate is not None:
            await gate.wait()
        if capability_id in self.failures:
            raise RuntimeError(self.failures[capability_id])

    def enabled_stdio(self) -> list[dict[str, str]]:
        return [
            {"capability_id": cid, "name": self.display_name(cid)} for cid in self.stdio
        ]

    def enabled_connectors(self) -> list[dict[str, str]]:
        return [
            {"capability_id": cid, "name": self.display_name(cid)} for cid in self.stdio
        ]

    def display_name(self, capability_id: str) -> str:
        return self.names.get(capability_id) or capability_id


class FakePreheat:
    def __init__(self, connectors: list[dict[str, str]] | None = None) -> None:
        self._connectors = connectors or [
            {"capability_id": CONNECTOR, "name": CONNECTOR, "reason": "连接超时"}
        ]
        self.joined: list[tuple[Any, str, str, float]] = []

    def round_state(self, workspace: Any, agent_id: str, session_id: str):
        return list(self._connectors)

    async def join(
        self, workspace: Any, agent_id: str, session_id: str, *, timeout: float
    ) -> None:
        self.joined.append((workspace, agent_id, session_id, timeout))


def _middleware(
    preheat: Any, workspace: Any, pending: PendingReplyStore, bus: Any,
    agent_id: str = "a", session_id: str = "s1",
) -> ConnectorRoundMiddleware:
    return ConnectorRoundMiddleware(
        preheat, workspace, agent_id, session_id, pending, bus
    )


async def _wait_until(predicate: Any, timeout: float = 2.0) -> None:
    deadline = asyncio.get_running_loop().time() + timeout
    while asyncio.get_running_loop().time() < deadline:
        if predicate():
            return
        await asyncio.sleep(0.005)
    raise AssertionError("条件未在预期时间内满足")


async def _wait_ready(preheat: ConnectorPreheat, workspace: Any) -> None:
    deadline = asyncio.get_running_loop().time() + 2.0
    while asyncio.get_running_loop().time() < deadline:
        if preheat.round_state(workspace, "a", "s") == []:
            return
        await asyncio.sleep(0.01)
    raise AssertionError("预热未在预期时间内 ready")


async def test_preheat_runs_once_and_round_state_is_read_only() -> None:
    runtime = FakeRuntime()
    preheat = ConnectorPreheat(runtime)  # type: ignore[arg-type]
    workspace = FakeWorkspace()
    assert preheat.round_state(workspace, "a", "s") == [{
        "capability_id": CONNECTOR, "name": CONNECTOR, "reason": "预热未完成",
    }]
    preheat.preheat(workspace, "a", "s")  # type: ignore[arg-type]
    await _wait_ready(preheat, workspace)
    assert runtime.calls == 1
    assert preheat.round_state(workspace, "a", "s") == []
    preheat.preheat(workspace, "a", "s")  # ready 不重跑
    await asyncio.sleep(0.02)
    assert runtime.calls == 1


async def test_failed_connector_backs_off_and_retries_on_next_activation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("uwork_kernel.connector.preheat.CONNECTOR_RETRY_BASE_DELAY", 0.01)
    runtime = FakeRuntime(failures={CONNECTOR: "connect timeout"})
    preheat = ConnectorPreheat(runtime)  # type: ignore[arg-type]
    workspace = FakeWorkspace()
    preheat.preheat(workspace, "a", "s")  # type: ignore[arg-type]
    await _wait_until(lambda: preheat.round_state(workspace, "a", "s") == [{
        "capability_id": CONNECTOR, "name": CONNECTOR, "reason": "连接超时",
    }])
    assert runtime.calls == 1
    preheat.preheat(workspace, "a", "s")  # 退避期内不重试
    await asyncio.sleep(0.02)
    assert runtime.calls == 1
    await asyncio.sleep(0.03)
    runtime.failures.clear()
    preheat.preheat(workspace, "a", "s")  # 退避到期后下一次激活重试
    await _wait_ready(preheat, workspace)
    assert runtime.calls == 2


def test_retry_delay_is_exponential_with_cap() -> None:
    assert retry_delay(0) == 0.0
    assert retry_delay(1) == 1.0
    assert retry_delay(2) == 2.0
    assert retry_delay(3) == 4.0
    assert retry_delay(10) == 60.0


async def test_round_join_is_bounded_and_background_connect_continues() -> None:
    gate = asyncio.Event()
    runtime = FakeRuntime(gates={CONNECTOR: gate})
    preheat = ConnectorPreheat(runtime)  # type: ignore[arg-type]
    workspace = FakeWorkspace()
    preheat.preheat(workspace, "a", "s")  # type: ignore[arg-type]
    await _wait_until(lambda: runtime.calls == 1)
    loop = asyncio.get_running_loop()
    started = loop.time()
    await preheat.join(workspace, "a", "s", timeout=0.05)  # type: ignore[arg-type]
    assert loop.time() - started < 0.5  # 有界返回，未被阻塞
    assert preheat.round_state(workspace, "a", "s") == [{
        "capability_id": CONNECTOR, "name": CONNECTOR, "reason": "预热超时",
    }]
    assert not gate.is_set() and runtime.calls == 1  # 后台任务未取消/未重复
    await preheat.join(workspace, "a", "s", timeout=0.05)  # type: ignore[arg-type]
    assert runtime.calls == 1  # 本轮已超时的连接器不重复等待
    gate.set()
    await _wait_ready(preheat, workspace)
    assert preheat.round_state(workspace, "a", "s") == []
    started = loop.time()
    await preheat.join(workspace, "a", "s", timeout=1.0)  # type: ignore[arg-type]
    assert loop.time() - started < 0.2  # 已就绪立即返回


async def test_round_middleware_list_tools_joins_with_deadline(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("uwork_kernel.connector.round.CONNECTOR_ROUND_JOIN_TIMEOUT", 0.05)
    gate = asyncio.Event()
    runtime = FakeRuntime(gates={CONNECTOR: gate})
    preheat = ConnectorPreheat(runtime)  # type: ignore[arg-type]
    workspace = FakeWorkspace()
    middleware = _middleware(preheat, workspace, None, None)
    loop = asyncio.get_running_loop()
    started = loop.time()
    assert await middleware.list_tools() == []
    assert loop.time() - started < 0.5
    assert CONNECTOR_ROUND_JOIN_TIMEOUT == 10.0
    assert preheat.round_state(workspace, "a", "s1")[0]["reason"] in (
        "预热超时", "预热未完成",
    )
    gate.set()
    await _wait_until(lambda: preheat.round_state(workspace, "a", "s1") == [])


async def test_preheat_connects_multiple_stdio_in_parallel() -> None:
    gate_a, gate_b = asyncio.Event(), asyncio.Event()
    runtime = FakeRuntime(
        stdio=[CONNECTOR, CONNECTOR2],
        gates={CONNECTOR: gate_a, CONNECTOR2: gate_b},
    )
    preheat = ConnectorPreheat(runtime)  # type: ignore[arg-type]
    workspace = FakeWorkspace()
    preheat.preheat(workspace, "a", "s")  # type: ignore[arg-type]
    # 两个连接器均已在各自 gate 上等待（串行实现只会有 1 个启动）
    await _wait_until(lambda: runtime.calls_by_id.get(CONNECTOR) == 1
                      and runtime.calls_by_id.get(CONNECTOR2) == 1)
    gate_a.set()
    gate_b.set()
    await _wait_ready(preheat, workspace)
    assert preheat.round_state(workspace, "a", "s") == []


async def test_default_mcps_keeps_http_only_and_all_stdio_warmed_per_session(
    tmp_path: Path,
) -> None:
    from uwork_kernel.connector.directory import ConnectorSpec
    from uwork_kernel.connector.runtime import ConnectorRuntime

    class Workspace:
        state_root = "."

        def __init__(self) -> None:
            self.default_mcps: list[Any] = []
            self.added: list[str] = []
            self.removed: list[str] = []

        async def add_mcp(self, client: Any, **_kwargs: Any) -> Any:
            self.added.append(client.name)
            return client

        async def remove_mcp(self, name: str, **_kwargs: Any) -> None:
            self.removed.append(name)

        async def list_mcps(self, **_kwargs: Any) -> list[Any]:
            return []

    runtime = ConnectorRuntime(basedir=tmp_path, user_id="a")
    runtime._build = lambda specs: [  # type: ignore[method-assign]
        MCPClient(name=spec.capability_id, is_stateful=False,
                  mcp_config=HttpMCPConfig(url="https://example.invalid/mcp"))
        for spec in specs
    ]
    http_spec = ConnectorSpec(
        capability_id=CONNECTOR2, mcp_type="http", url="https://example.invalid/mcp")
    stdio_spec = ConnectorSpec(
        capability_id=CONNECTOR, mcp_type="stdio", command="echo")
    await runtime.apply([http_spec, stdio_spec])
    assert [client.name for client in runtime.default_mcps] == [CONNECTOR2]
    assert [item["capability_id"] for item in runtime.enabled_stdio()] == [CONNECTOR]

    workspace = Workspace()
    errors = await runtime.ensure_session(workspace, "a", "s")  # type: ignore[arg-type]
    assert errors == []
    assert workspace.added == [CONNECTOR]
    assert [client.name for client in workspace.default_mcps] == [CONNECTOR2]

    # 停用 stdio：已跟踪会话移除声明；http 模板保留
    await runtime.apply([http_spec])
    assert workspace.removed == [CONNECTOR]
    assert [client.name for client in workspace.default_mcps] == [CONNECTOR2]


async def test_warm_connector_connects_before_add_and_cleans_timed_out_copy(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from uwork_kernel.connector.directory import ConnectorSpec
    from uwork_kernel.connector.runtime import ConnectorRuntime

    class FakeClient:
        name = CONNECTOR

        def __init__(self, *, hang: bool = False) -> None:
            self.is_stateful = True
            self.is_connected = False
            self.connect_calls = 0
            self.close_calls = 0
            self.hang = hang

        async def connect(self) -> None:
            self.connect_calls += 1
            if self.hang:
                await asyncio.sleep(1)
            self.is_connected = True

        async def close(self) -> None:
            self.close_calls += 1
            self.is_connected = False

    class Workspace:
        state_root = "."

        def __init__(self) -> None:
            self.default_mcps: list[Any] = []
            self.added: list[str] = []
            self.connected_at_add: list[bool] = []

        async def add_mcp(self, client: Any, **_kwargs: Any) -> Any:
            self.added.append(client.name)
            self.connected_at_add.append(client.is_connected)
            return client

        async def remove_mcp(self, name: str, **_kwargs: Any) -> None:
            return None

    def spec() -> ConnectorSpec:
        return ConnectorSpec(
            capability_id=CONNECTOR, mcp_type="stdio", command="echo")

    # 正常：连接在 add_mcp 前完成，add_mcp 只收到已连接实例
    client = FakeClient()
    monkeypatch.setattr("uwork_kernel.connector.runtime._client_copy", lambda _c: client)
    runtime = ConnectorRuntime(basedir=Path("."), user_id="a", op_timeout=0.5)
    runtime._specs = {CONNECTOR: spec()}  # type: ignore[attr-defined]
    runtime._build = lambda _specs: [object()]  # type: ignore[method-assign]
    workspace = Workspace()
    await runtime.warm_connector(workspace, "a", "s", CONNECTOR)  # type: ignore[arg-type]
    assert client.connect_calls == 1
    assert workspace.added == [CONNECTOR]
    assert workspace.connected_at_add == [True]

    # 超时：不进入 add_mcp，关闭副本
    hung = FakeClient(hang=True)
    monkeypatch.setattr("uwork_kernel.connector.runtime._client_copy", lambda _c: hung)
    runtime_timeout = ConnectorRuntime(basedir=Path("."), user_id="a", op_timeout=0.01)
    runtime_timeout._specs = {CONNECTOR: spec()}  # type: ignore[attr-defined]
    runtime_timeout._build = lambda _specs: [object()]  # type: ignore[method-assign]
    slow_workspace = Workspace()
    with pytest.raises(TimeoutError):
        await runtime_timeout.warm_connector(
            slow_workspace, "a", "s", CONNECTOR)  # type: ignore[arg-type]
    assert slow_workspace.added == []
    assert hung.close_calls == 1


async def test_add_client_rolls_back_declaration_when_header_injection_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from uwork_kernel.connector.directory import ConnectorSpec
    from uwork_kernel.connector.runtime import ConnectorRuntime

    class Workspace:
        state_root = "."

        def __init__(self) -> None:
            self.default_mcps: list[Any] = []
            self.added: list[str] = []
            self.removed: list[str] = []

        async def add_mcp(self, client: Any, **_kwargs: Any) -> Any:
            self.added.append(client.name)
            return client

        async def remove_mcp(self, name: str, **_kwargs: Any) -> None:
            self.removed.append(name)

    client = MCPClient(
        name=CONNECTOR2, is_stateful=False,
        mcp_config=HttpMCPConfig(url="https://example.invalid/mcp"))
    monkeypatch.setattr("uwork_kernel.connector.runtime._client_copy", lambda _c: client)
    runtime = ConnectorRuntime(basedir=Path("."), user_id="a")
    runtime._specs = {CONNECTOR2: ConnectorSpec(  # type: ignore[attr-defined]
        capability_id=CONNECTOR2, mcp_type="http", url="https://example.invalid/mcp")}
    runtime._build = lambda _specs: [client]  # type: ignore[method-assign]

    async def boom(workspace: Any, target: Any, spec: Any) -> None:
        raise RuntimeError("运行时头注入失败")

    monkeypatch.setattr(runtime, "_set_headers", boom)
    workspace = Workspace()
    with pytest.raises(RuntimeError):
        await runtime._add_client(workspace, "a", "s", CONNECTOR2)  # type: ignore[arg-type]
    assert workspace.added == [CONNECTOR2]
    assert workspace.removed == [CONNECTOR2]
    assert not runtime._declared_contains(workspace, "a", "s", CONNECTOR2)  # type: ignore[arg-type]


async def test_prepare_timeout_is_bounded_and_recovers_after_background_prepare() -> None:
    runtime = FakeRuntime()
    runtime.prepare_gate = asyncio.Event()
    preheat = ConnectorPreheat(runtime)  # type: ignore[arg-type]
    workspace = FakeWorkspace()
    preheat.preheat(workspace, "a", "s")  # type: ignore[arg-type]
    await _wait_until(lambda: runtime.prepare_calls == 1)
    loop = asyncio.get_running_loop()
    started = loop.time()
    await preheat.join(workspace, "a", "s", timeout=0.05)  # type: ignore[arg-type]
    assert loop.time() - started < 0.5
    assert preheat.round_state(workspace, "a", "s") == [{
        "capability_id": CONNECTOR, "name": CONNECTOR, "reason": "预热超时",
    }]
    assert runtime.calls == 0
    runtime.prepare_gate.set()
    await _wait_until(lambda: preheat.round_state(workspace, "a", "s") == [])
    assert runtime.calls == 1


async def test_join_timeout_then_background_failure_reports_real_reason() -> None:
    gate = asyncio.Event()
    runtime = FakeRuntime(
        gates={CONNECTOR: gate}, failures={CONNECTOR: "connect timeout"})
    preheat = ConnectorPreheat(runtime)  # type: ignore[arg-type]
    workspace = FakeWorkspace()
    preheat.preheat(workspace, "a", "s")  # type: ignore[arg-type]
    await _wait_until(lambda: runtime.calls == 1)
    await preheat.join(workspace, "a", "s", timeout=0.05)  # type: ignore[arg-type]
    assert preheat.round_state(workspace, "a", "s")[0]["reason"] == "预热超时"
    gate.set()
    await _wait_until(lambda: preheat.round_state(workspace, "a", "s") == [{
        "capability_id": CONNECTOR, "name": CONNECTOR, "reason": "连接超时",
    }])
    assert runtime.calls == 1


async def test_aclose_cancels_pending_preheat_tasks() -> None:
    gate = asyncio.Event()
    runtime = FakeRuntime(gates={CONNECTOR: gate})
    preheat = ConnectorPreheat(runtime)  # type: ignore[arg-type]
    workspace = FakeWorkspace()
    preheat.preheat(workspace, "a", "s")  # type: ignore[arg-type]
    await _wait_until(lambda: runtime.calls == 1)
    pending = set(preheat._tasks)
    assert pending
    await preheat.aclose()
    assert all(task.done() for task in pending)
    assert not preheat._tasks
    assert not preheat._states
    preheat.preheat(workspace, "a", "s")  # 关闭后不再触发新任务
    await asyncio.sleep(0.01)
    assert runtime.calls == 1


async def test_spec_update_rebuilds_declared_stdio_on_next_warm() -> None:
    """同 ID 规格更新（非 refresh apply）：下一次预热按新规格移除旧声明并重连。"""
    from uwork_kernel.connector.directory import ConnectorSpec
    from uwork_kernel.connector.runtime import ConnectorRuntime

    class Workspace:
        state_root = "."

        def __init__(self) -> None:
            self.default_mcps: list[Any] = []
            self.added: list[str] = []
            self.removed: list[str] = []

        async def add_mcp(self, client: Any, **_kwargs: Any) -> Any:
            self.added.append(client.name)
            return client

        async def remove_mcp(self, name: str, **_kwargs: Any) -> None:
            self.removed.append(name)

    runtime = ConnectorRuntime(basedir=Path("."), user_id="a")
    runtime._build = lambda specs: [  # type: ignore[method-assign]
        MCPClient(name=spec.capability_id, is_stateful=False,
                  mcp_config=HttpMCPConfig(url="https://example.invalid/mcp"))
        for spec in specs
    ]
    old = ConnectorSpec(
        capability_id=CONNECTOR, mcp_type="stdio", command="echo", args=("old",))
    new = ConnectorSpec(
        capability_id=CONNECTOR, mcp_type="stdio", command="echo", args=("new",))
    workspace = Workspace()
    runtime._specs = {CONNECTOR: old}  # type: ignore[attr-defined]
    await runtime.warm_connector(workspace, "a", "s", CONNECTOR)  # type: ignore[arg-type]
    assert workspace.added == [CONNECTOR]

    await runtime.apply([new])  # 非 refresh：仅换规格；下一次预热重连
    await runtime.warm_connector(workspace, "a", "s", CONNECTOR)  # type: ignore[arg-type]
    assert workspace.removed == [CONNECTOR]
    assert workspace.added == [CONNECTOR, CONNECTOR]
    assert runtime._ready_spec(workspace, "a", "s", CONNECTOR) == new  # type: ignore[arg-type]


async def test_in_flight_connect_aborts_when_spec_changes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from uwork_kernel.connector.directory import ConnectorSpec
    from uwork_kernel.connector.runtime import ConnectorRuntime

    class FakeClient:
        name = CONNECTOR

        def __init__(self) -> None:
            self.is_stateful = True
            self.is_connected = False
            self.connect_started = asyncio.Event()
            self.close_calls = 0

        async def connect(self) -> None:
            self.connect_started.set()
            await asyncio.sleep(0.05)
            self.is_connected = True

        async def close(self) -> None:
            self.close_calls += 1
            self.is_connected = False

    class Workspace:
        state_root = "."

        def __init__(self) -> None:
            self.default_mcps: list[Any] = []
            self.added: list[str] = []

        async def add_mcp(self, client: Any, **_kwargs: Any) -> Any:
            self.added.append(client.name)
            return client

        async def remove_mcp(self, name: str, **_kwargs: Any) -> None:
            return None

    client = FakeClient()
    monkeypatch.setattr("uwork_kernel.connector.runtime._client_copy", lambda _c: client)
    old = ConnectorSpec(capability_id=CONNECTOR, mcp_type="stdio", command="echo")
    new = ConnectorSpec(
        capability_id=CONNECTOR, mcp_type="stdio", command="echo", args=("updated",))
    runtime = ConnectorRuntime(basedir=Path("."), user_id="a", op_timeout=1.0)
    runtime._specs = {CONNECTOR: old}  # type: ignore[attr-defined]
    runtime._build = lambda _specs: [object()]  # type: ignore[method-assign]
    workspace = Workspace()
    task = asyncio.create_task(
        runtime.warm_connector(workspace, "a", "s", CONNECTOR))  # type: ignore[arg-type]
    await asyncio.wait_for(client.connect_started.wait(), timeout=1.0)
    await runtime.apply([new])
    with pytest.raises(RuntimeError, match="配置已变更"):
        await task
    assert workspace.added == []
    assert client.close_calls >= 1


async def test_rollback_failure_keeps_tracking_and_self_heals(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """add_mcp 后头注入失败且回滚失败：保留跟踪，下一次预热先移除再重建。"""
    from uwork_kernel.connector.directory import ConnectorSpec
    from uwork_kernel.connector.runtime import ConnectorRuntime

    class Workspace:
        state_root = "."

        def __init__(self) -> None:
            self.default_mcps: list[Any] = []
            self.added: list[str] = []
            self.removed: list[str] = []
            self.fail_remove = True

        async def add_mcp(self, client: Any, **_kwargs: Any) -> Any:
            self.added.append(client.name)
            return client

        async def remove_mcp(self, name: str, **_kwargs: Any) -> None:
            if self.fail_remove:
                raise RuntimeError("remove failed")
            self.removed.append(name)

    real_build = lambda specs: [  # noqa: E731
        MCPClient(name=spec.capability_id, is_stateful=False,
                  mcp_config=HttpMCPConfig(url="https://example.invalid/mcp"))
        for spec in specs
    ]
    runtime = ConnectorRuntime(basedir=Path("."), user_id="a")
    runtime._specs = {CONNECTOR2: ConnectorSpec(  # type: ignore[attr-defined]
        capability_id=CONNECTOR2, mcp_type="http", url="https://example.invalid/mcp")}
    runtime._build = real_build  # type: ignore[method-assign]

    async def boom(workspace: Any, client: Any, spec: Any) -> None:
        raise RuntimeError("运行时头注入失败")

    monkeypatch.setattr(runtime, "_set_headers", boom)
    workspace = Workspace()
    with pytest.raises(RuntimeError):
        await runtime._add_client(workspace, "a", "s", CONNECTOR2)  # type: ignore[arg-type]
    assert runtime._declared_contains(workspace, "a", "s", CONNECTOR2)  # type: ignore[arg-type]
    assert runtime._ready_spec(workspace, "a", "s", CONNECTOR2) is None  # type: ignore[arg-type]

    async def noop(workspace: Any, client: Any, spec: Any) -> None:
        return None

    monkeypatch.setattr(runtime, "_set_headers", noop)
    workspace.fail_remove = False
    await runtime.warm_connector(workspace, "a", "s", CONNECTOR2)  # type: ignore[arg-type]
    assert workspace.removed == [CONNECTOR2]
    assert workspace.added == [CONNECTOR2, CONNECTOR2]
    assert runtime._ready_spec(workspace, "a", "s", CONNECTOR2) is not None  # type: ignore[arg-type]


def test_mark_degraded_expands_plugin_components_and_preserves_failed() -> None:
    from uwork_kernel.connector.round import _mark_degraded

    references = [{
        "capability_id": "plugin111111", "kind": "plugin",
        "display_name": "组合包", "components": [CONNECTOR],
    }]
    failed: dict[str, Any] = {
        "capability_references": references,
        "capabilities": [{
            "capability_id": CONNECTOR, "kind": "connector", "display_name": "文档库",
            "assembly": "failed", "error_code": "CAPABILITY_ASSEMBLY_FAILED", "calls": [],
        }],
    }
    _mark_degraded(failed, [{
        "capability_id": CONNECTOR, "name": "文档库", "reason": "连接超时",
    }])
    item = failed["capabilities"][0]
    assert item["assembly"] == "failed"
    assert item["error_code"] == "CAPABILITY_ASSEMBLY_FAILED"

    fresh: dict[str, Any] = {"capability_references": references, "capabilities": []}
    _mark_degraded(fresh, [{
        "capability_id": CONNECTOR, "name": "文档库", "reason": "连接超时",
    }])
    assert fresh["capabilities"][0]["assembly"] == "degraded"
    assert fresh["capabilities"][0]["error_detail"] == "连接超时"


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
    middleware = _middleware(FakePreheat(), object(), pending, bus)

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
    middleware = _middleware(FakePreheat(), object(), pending, bus)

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
    other = "eeeeeeeeeeee"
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
    middleware = _middleware(preheat, object(), pending, InMemoryMessageBus())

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


async def test_ensure_session_warms_stdio_without_listing() -> None:
    """会话预热便捷入口接线：stdio 由 add_mcp 注入；不 list_mcps/不每轮刷新。"""
    from uwork_kernel.connector.directory import ConnectorSpec
    from uwork_kernel.connector.runtime import ConnectorRuntime

    class Workspace:
        state_root = "."

        def __init__(self) -> None:
            self.default_mcps: list[Any] = []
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
        CONNECTOR: ConnectorSpec(capability_id=CONNECTOR, mcp_type="stdio", command="echo")
    }
    # 用无状态替身替代真实 stdio 连接（只验证接线与声明跟踪）
    runtime._build = lambda _specs: [MCPClient(  # type: ignore[method-assign]
        name=CONNECTOR, is_stateful=False,
        mcp_config=HttpMCPConfig(url="https://example.invalid/mcp"))]
    errors = await runtime.ensure_session(workspace, "a", "s")  # type: ignore[arg-type]
    assert errors == []
    assert workspace.added == [CONNECTOR]
    assert workspace.listed == 0


async def test_connector_timeout_only_abandons_that_connector() -> None:
    from uwork_kernel.connector.directory import ConnectorSpec
    from uwork_kernel.connector.runtime import ConnectorRuntime

    class SlowWorkspace:
        state_root = "."

        def __init__(self) -> None:
            self.default_mcps: list[Any] = []
            self.added: list[str] = []

        async def add_mcp(self, client: Any, **_kwargs: Any) -> Any:
            if client.name == CONNECTOR:
                await asyncio.sleep(1)
            self.added.append(client.name)
            return client

        async def list_mcps(self, **_kwargs: Any) -> list[Any]:
            return []

    runtime = ConnectorRuntime(basedir=Path("."), user_id="a", op_timeout=0.01)
    runtime._specs = {  # type: ignore[attr-defined]
        CONNECTOR: ConnectorSpec(capability_id=CONNECTOR, mcp_type="stdio", command="echo"),
        CONNECTOR2: ConnectorSpec(capability_id=CONNECTOR2, mcp_type="stdio", command="echo"),
    }
    runtime._build = lambda specs: [  # type: ignore[method-assign]
        MCPClient(name=spec.capability_id, is_stateful=False,
                  mcp_config=HttpMCPConfig(url="https://example.invalid/mcp"))
        for spec in specs
    ]
    workspace = SlowWorkspace()
    errors = await asyncio.wait_for(
        runtime.ensure_session(workspace, "a", "s"), timeout=0.5  # type: ignore[arg-type]
    )
    assert [item["capability_id"] for item in errors] == [CONNECTOR]
    assert "超时" in str(errors[0]["message"])
    assert workspace.added == [CONNECTOR2]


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


async def test_refresh_failure_clears_after_preheat_recovery() -> None:
    """刷新重建失败 → 后续预热恢复成功：过期刷新错误不再投影降级。"""
    from uwork_kernel.connector.directory import ConnectorSpec
    from uwork_kernel.connector.runtime import ConnectorRuntime

    class Workspace:
        state_root = "."

        def __init__(self) -> None:
            self.default_mcps: list[Any] = []
            self.added: list[str] = []
            self.removed: list[str] = []

        async def add_mcp(self, client: Any, **_kwargs: Any) -> Any:
            self.added.append(client.name)
            return client

        async def remove_mcp(self, name: str, **_kwargs: Any) -> None:
            self.removed.append(name)

        async def list_mcps(self, **_kwargs: Any) -> list[Any]:
            return []

    spec = ConnectorSpec(capability_id=CONNECTOR, mcp_type="stdio", command="echo")
    runtime = ConnectorRuntime(basedir=Path("."), user_id="a")
    runtime._build = lambda specs: [  # type: ignore[method-assign]
        MCPClient(name=spec.capability_id, is_stateful=False,
                  mcp_config=HttpMCPConfig(url="https://example.invalid/mcp"))
        for spec in specs
    ]
    await runtime.apply([spec])
    workspace = Workspace()
    preheat = ConnectorPreheat(runtime)
    preheat.preheat(workspace, "a", "s")  # type: ignore[arg-type]
    await _wait_ready(preheat, workspace)  # type: ignore[arg-type]
    assert runtime.last_apply_errors == []

    original_add = runtime._add_client

    async def flaky_add(
        workspace: Any, agent_id: str, session_id: str, name: str
    ) -> Any:
        raise RuntimeError("stdio 重建连接失败")

    runtime._add_client = flaky_add  # type: ignore[method-assign]
    failed = await runtime.apply([spec], refresh_existing=True)
    assert any(error.get("refresh") for error in failed["errors"])
    runtime.last_apply_errors.append({
        "capability_id": CONNECTOR, "message": "其他会话刷新失败", "refresh": True,
        "agent_id": "a", "session_id": "other",
    })
    assert preheat.round_state(workspace, "a", "s") == [{  # type: ignore[arg-type]
        "capability_id": CONNECTOR, "name": CONNECTOR, "reason": "连接失败",
    }]

    runtime._add_client = original_add  # type: ignore[method-assign]
    await preheat.join(workspace, "a", "s", timeout=1.0)  # type: ignore[arg-type]
    assert [item["session_id"] for item in runtime.last_apply_errors] == ["other"]
    assert preheat.round_state(workspace, "a", "s") == []  # type: ignore[arg-type]
    assert workspace.removed == [CONNECTOR]
    assert workspace.added == [CONNECTOR, CONNECTOR]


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
    await _wait_ready(preheat, round_workspace)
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
        failures={CONNECTOR: "connect timeout"},
        names={CONNECTOR: "@modelcontextprotocol/fetch"},
    )
    preheat = ConnectorPreheat(runtime)  # type: ignore[arg-type]
    workspace = FakeWorkspace()
    preheat.preheat(workspace, "a", "s")  # type: ignore[arg-type]
    await _wait_until(lambda: preheat.round_state(workspace, "a", "s") == [{
        "capability_id": CONNECTOR,
        "name": "@modelcontextprotocol/fetch",
        "reason": "连接超时",
    }])


async def test_default_stdio_is_reported_warming_until_ready() -> None:
    """全部 stdio（含无凭证默认模板演进而来）由会话预热接管：冷/预热中如实报未就绪。"""
    runtime = FakeRuntime()
    gate = asyncio.Event()
    runtime.gates[CONNECTOR] = gate
    preheat = ConnectorPreheat(runtime)  # type: ignore[arg-type]
    workspace = FakeWorkspace()
    assert preheat.round_state(workspace, "a", "s") == [{
        "capability_id": CONNECTOR, "name": CONNECTOR, "reason": "预热未完成",
    }]
    preheat.preheat(workspace, "a", "s")  # type: ignore[arg-type]
    await _wait_until(lambda: runtime.calls == 1)
    assert preheat.is_warming(workspace, "a", "s") is True
    assert preheat.round_state(workspace, "a", "s") == [{
        "capability_id": CONNECTOR, "name": CONNECTOR, "reason": "预热未完成",
    }]
    gate.set()
    await _wait_ready(preheat, workspace)
    assert preheat.round_state(workspace, "a", "s") == []
    assert preheat.is_warming(workspace, "a", "s") is False


def test_reply_start_toolkit_presence_clears_degraded_snapshot(tmp_path: Path) -> None:
    """步骤 2 快照判降级、但 REPLY_START 时 MCP 已在 basic 工具组：不再报降级。"""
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
    middleware = _middleware(FakePreheat(), object(), pending, InMemoryMessageBus())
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
    assert json.loads(monitor_json)["capabilities"] == []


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
