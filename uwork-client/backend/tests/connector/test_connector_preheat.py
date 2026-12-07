"""连接器生命周期预热与轮内降级（设计 §8.17.8；阶段 4）。"""

from __future__ import annotations

import asyncio
import json
import sqlite3
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from agentscope.app.message_bus import InMemoryMessageBus

from tests.support.schema import create_platform_schema
from uwork_kernel.connector.preheat import ConnectorPreheat
from uwork_kernel.connector.round import ConnectorRoundMiddleware
from uwork_kernel.turn.contract import BatchState
from uwork_kernel.turn.store import PendingReplyStore

CONNECTOR = "cccccccccccc"


class FakeWorkspace:
    pass


class FakeRuntime:
    def __init__(self, errors: list[dict[str, object]] | None = None) -> None:
        self.errors = errors or []
        self.calls = 0
        self.gate: asyncio.Event | None = None
        self.last_apply_errors: list[dict[str, object]] = []
        self.spec_revision = 0

    async def ensure_session(
        self, workspace: Any, agent_id: str, session_id: str
    ) -> list[dict[str, object]]:
        self.calls += 1
        if self.gate is not None:
            await self.gate.wait()
        return list(self.errors)

    def enabled_connectors(self) -> list[dict[str, str]]:
        return [{"capability_id": CONNECTOR, "name": CONNECTOR}]


class FakePreheat:
    def round_state(self, workspace: Any, agent_id: str, session_id: str):
        return [{"capability_id": CONNECTOR, "name": CONNECTOR, "reason": "连接超时"}]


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


def test_connector_round_event_and_monitor_are_same_source(tmp_path: Path) -> None:
    db = tmp_path / "platform.db"
    create_platform_schema(db)
    pending = PendingReplyStore(db)
    pending.upsert_started(
        reply_id="r1", session_id="s1", space_id="sp1", model_id="m1",
        billable=False, batch_state=BatchState.NO,
    )
    bus = InMemoryMessageBus()
    middleware = ConnectorRoundMiddleware(
        FakePreheat(), object(), "a", "s1", pending, bus,  # type: ignore[arg-type]
    )

    async def next_handler(**_kwargs: Any):
        yield SimpleNamespace(type="REPLY_START", reply_id="r1")
        yield SimpleNamespace(type="REPLY_END", reply_id="r1", finished_reason="completed")

    async def run() -> list[Any]:
        return [event async for event in middleware.on_reply(object(), {}, next_handler)]

    events = asyncio.run(run())
    custom = [event for event in events if getattr(event, "name", "") == "connector_degraded"]
    assert len(custom) == 1
    assert custom[0].value["connectors"][0]["reason"] == "连接超时"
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
