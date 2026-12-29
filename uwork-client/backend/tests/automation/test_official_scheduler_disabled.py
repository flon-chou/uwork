"""官方调度面关闭（§10.1／§10.9）：计时器不启用、工具面无 schedule_tools、/schedule 404。"""

from __future__ import annotations

import asyncio
from typing import Any

import httpx
from agentscope.tool import ToolBase, ToolGroup, Toolkit
from fastapi import FastAPI

from uwork_kernel.assembly.app import build_app
from uwork_kernel.automation.surface import ScheduleSurfaceBlocker
from uwork_kernel.platform.assembly_timing import (
    SCHEDULE_TOOL_GROUP,
    TracedAgent,
    drop_official_schedule_tools,
)

OFFICIAL_SCHEDULE_TOOLS = (
    "ScheduleCreate",
    "ScheduleView",
    "ScheduleList",
    "ScheduleDelete",
)
SECRET = b"automation-surface-secret-0123456789"


class _StubTool(ToolBase):
    """只带名字的占位工具：用于断言工具面可见性，不参与调用。"""

    def __init__(self, name: str) -> None:
        super().__init__()
        self.name = name
        self.description = "占位工具"
        self.input_schema = {"type": "object", "properties": {}}
        self.is_concurrency_safe = True
        self.is_read_only = True

    async def call(self, **kwargs: Any) -> Any:
        raise NotImplementedError

    async def check_permissions(self, tool_input: dict[str, Any], context: Any) -> Any:
        raise NotImplementedError


def _toolkit_with_schedule_tools() -> Toolkit:
    return Toolkit(
        tools=[_StubTool("Bash")],
        tool_groups=[
            ToolGroup(
                name=SCHEDULE_TOOL_GROUP,
                description="官方调度工具",
                tools=[_StubTool(name) for name in OFFICIAL_SCHEDULE_TOOLS],
            )
        ],
    )


def _schema_names(schemas: list[dict[str, Any]]) -> set[str]:
    names: set[str] = set()
    for schema in schemas:
        function = schema.get("function") if isinstance(schema, dict) else None
        holder = function if isinstance(function, dict) else schema
        name = holder.get("name") if isinstance(holder, dict) else None
        if isinstance(name, str):
            names.add(name)
    return names


def test_schedule_tool_group_removed_in_place() -> None:
    toolkit = _toolkit_with_schedule_tools()
    # 元工具 ResetTools 持同一列表引用：只有就地改写才能让它不再暴露该组
    assert toolkit.builtin_meta_tool.tool.groups is toolkit.tool_groups

    drop_official_schedule_tools(toolkit)

    assert [group.name for group in toolkit.tool_groups] == ["basic"]
    meta_schema = toolkit.builtin_meta_tool.tool.input_schema
    assert SCHEDULE_TOOL_GROUP not in meta_schema.get("properties", {})


def test_schedule_tool_names_invisible_after_filter() -> None:
    toolkit = _toolkit_with_schedule_tools()
    before = asyncio.run(toolkit.get_tool_schemas(groups=[SCHEDULE_TOOL_GROUP]))
    assert set(OFFICIAL_SCHEDULE_TOOLS) <= _schema_names(before)

    drop_official_schedule_tools(toolkit)

    after = asyncio.run(toolkit.get_tool_schemas(groups=[SCHEDULE_TOOL_GROUP]))
    assert _schema_names(after).isdisjoint(OFFICIAL_SCHEDULE_TOOLS)


def test_traced_agent_drops_schedule_tools() -> None:
    toolkit = _toolkit_with_schedule_tools()

    agent = TracedAgent(name="专家工作台", system_prompt="", model=object(), toolkit=toolkit)

    assert [group.name for group in agent.toolkit.tool_groups] == ["basic"]


def test_drop_rejects_unknown_toolkit_shape() -> None:
    class _Foreign:
        tool_groups = "not-a-list"

    try:
        drop_official_schedule_tools(_Foreign())
    except RuntimeError as exc:
        assert "schedule_tools" in str(exc)
    else:  # 形状不符必须显式失败，不得静默放行官方调度工具
        raise AssertionError("未按预期拒绝未知 toolkit 形状")


def test_schedule_surface_returns_404() -> None:
    app = FastAPI()

    async def official() -> dict[str, bool]:
        return {"official": True}

    async def ping() -> dict[str, bool]:
        return {"ok": True}

    for path in ("/schedule", "/schedule/", "/schedule/{schedule_id}"):
        app.add_api_route(
            path, official, methods=["GET", "POST", "PATCH", "DELETE"]
        )
    app.add_api_route("/v1/ping", ping, methods=["GET"])
    app.add_middleware(ScheduleSurfaceBlocker)

    async def run() -> None:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://kernel") as client:
            for method in ("GET", "POST", "PATCH", "DELETE"):
                for path in ("/schedule", "/schedule/", "/schedule/abc"):
                    response = await client.request(method, path)
                    assert response.status_code == 404, (method, path, response.text)
            assert (await client.get("/v1/ping")).status_code == 200

    asyncio.run(run())


def test_kernel_app_disables_official_scheduler(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path / "data-root"))
    app = build_app(tmp_path / "data", secret=SECRET, account_id=None)

    assert app.state.enable_scheduler is False

    async def run() -> None:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://kernel") as client:
            assert (await client.get("/schedule/")).status_code == 404

    asyncio.run(run())
