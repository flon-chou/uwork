"""Agent 侧创建工具与内置技能（§10.12）：缺省空间、来源标注、回执与工具面可见性。"""

from __future__ import annotations

import asyncio
import json
import sqlite3
from pathlib import Path
from typing import Any

from agentscope.message import ToolResultState
from agentscope.permission import PermissionBehavior
from agentscope.tool import ToolBase, ToolGroup, Toolkit

from uwork_kernel.automation.service import AutomationService
from uwork_kernel.automation.tool import CreateAutomationTask, session_tool_factory
from uwork_kernel.capability.builtin_skills import builtin_skill_sources
from uwork_kernel.platform.assembly_timing import SCHEDULE_TOOL_GROUP, TracedAgent
from uwork_kernel.platform.db import connect_db

PROMPT = "每天把下载文件夹里超过 30 天的文件列出来"
CALENDAR = {"type": "calendar", "cron": "0 9 * * *", "timezone": "Asia/Shanghai"}
SESSION_ID = "sess-automation"


class _StubTool(ToolBase):
    """只带名字的占位工具：用于断言官方调度工具不可见。"""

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


def _schema_names(schemas: list[dict[str, Any]]) -> set[str]:
    names: set[str] = set()
    for schema in schemas:
        function = schema.get("function") if isinstance(schema, dict) else None
        holder = function if isinstance(function, dict) else schema
        name = holder.get("name") if isinstance(holder, dict) else None
        if isinstance(name, str):
            names.add(name)
    return names


def _bind_session(account_dir: Path, space_id: str) -> None:
    with sqlite3.connect(account_dir / "platform.db") as conn:
        conn.execute(
            "INSERT INTO business_space_session (session_id, workspace_id, space_id,"
            " execution_root, device_id, created_at) VALUES (?, ?, ?, '/tmp/root',"
            " 'dev-1', '2026-12-01T00:00:00')",
            (SESSION_ID, "uwdraft_automation", space_id),
        )
        conn.commit()


def _audit_payloads(account_dir: Path) -> list[str]:
    with connect_db(account_dir / "platform.db") as conn:
        rows = conn.execute(
            "SELECT payload_json FROM business_audit_outbox ORDER BY chain_index"
        ).fetchall()
    return [str(row[0]) for row in rows]


def _call(tool: CreateAutomationTask, **kwargs: Any) -> Any:
    return asyncio.run(tool.call(**kwargs))


def _text(chunk: Any) -> str:
    return str(chunk.content[0].text)


def test_tool_creates_task_with_conversation_source(
    service: AutomationService, account_dir: Path, space_id: str
) -> None:
    tool = CreateAutomationTask(service=service, default_space_id=space_id)
    chunk = _call(tool, name="整理下载文件夹", prompt=PROMPT, schedule=CALENDAR)

    assert chunk.state is ToolResultState.SUCCESS
    text = _text(chunk)
    assert "整理下载文件夹" in text
    assert "每天 09:00" in text
    assert "下次执行" in text
    rows = service.list_tasks()
    assert len(rows) == 1
    assert rows[0].space_id == space_id
    assert rows[0].prompt == PROMPT
    payloads = _audit_payloads(account_dir)
    assert json.loads(payloads[0])["source"] == "conversation"
    assert PROMPT not in payloads[0]


def test_tool_passes_optional_fields(
    service: AutomationService, space_id: str
) -> None:
    tool = CreateAutomationTask(service=service, default_space_id=space_id)
    expires = "2027-01-31T16:00:00+00:00"
    chunk = _call(
        tool,
        name="整理下载文件夹",
        prompt=PROMPT,
        schedule=CALENDAR,
        model_id="minimax/MiniMax-M4",
        expires_at=expires,
        output_mode="merged",
        unattended=False,
    )

    assert chunk.state is ToolResultState.SUCCESS
    row = service.list_tasks()[0]
    assert row.model_id == "minimax/MiniMax-M4"
    assert row.expires_at == expires
    assert row.output_mode == "merged"
    assert row.unattended is False
    properties = tool.input_schema["properties"]
    assert {"model_id", "expires_at", "output_mode", "unattended"} <= set(properties)


def test_tool_defaults_to_session_bound_space(
    service: AutomationService, account_dir: Path, space_id: str
) -> None:
    _bind_session(account_dir, space_id)
    tool = session_tool_factory(service, account_dir / "platform.db")(SESSION_ID)
    chunk = _call(tool, name="整理下载文件夹", prompt=PROMPT, schedule=CALENDAR)

    assert chunk.state is ToolResultState.SUCCESS
    assert service.list_tasks()[0].space_id == space_id


def test_tool_rejects_missing_space_binding(
    service: AutomationService, account_dir: Path
) -> None:
    tool = session_tool_factory(service, account_dir / "platform.db")("unbound-session")
    chunk = _call(tool, name="整理下载文件夹", prompt=PROMPT, schedule=CALENDAR)

    assert chunk.state is ToolResultState.ERROR
    assert "工作空间" in _text(chunk)
    assert service.list_tasks() == []


def test_tool_reports_invalid_schedule(
    service: AutomationService, space_id: str
) -> None:
    tool = CreateAutomationTask(service=service, default_space_id=space_id)
    chunk = _call(
        tool,
        name="整理下载文件夹",
        prompt=PROMPT,
        schedule={"type": "calendar", "cron": "0 9 * *"},
    )

    assert chunk.state is ToolResultState.ERROR
    assert "运行时间设置无效" in _text(chunk)
    assert service.list_tasks() == []


def test_tool_allows_without_permission_card(
    service: AutomationService, space_id: str
) -> None:
    tool = CreateAutomationTask(service=service, default_space_id=space_id)
    decision = asyncio.run(tool.check_permissions({}, None))

    assert decision.behavior is PermissionBehavior.ALLOW


def test_tool_visible_while_official_schedule_tools_are_dropped(
    service: AutomationService, space_id: str
) -> None:
    tool = CreateAutomationTask(service=service, default_space_id=space_id)
    toolkit = Toolkit(
        tools=[tool],
        tool_groups=[
            ToolGroup(
                name=SCHEDULE_TOOL_GROUP,
                description="官方调度工具",
                tools=[_StubTool("ScheduleCreate")],
            )
        ],
    )

    agent = TracedAgent(
        name="专家工作台", system_prompt="", model=object(), toolkit=toolkit
    )

    assert [group.name for group in agent.toolkit.tool_groups] == ["basic"]
    names = _schema_names(asyncio.run(agent.toolkit.get_tool_schemas(groups=["basic"])))
    assert "CreateAutomationTask" in names
    assert "ScheduleCreate" not in names


def test_builtin_skill_asset_is_discoverable() -> None:
    sources = {source.name: source for source in builtin_skill_sources()}

    assert "automation-creator" in sources
    text = (sources["automation-creator"].directory / "SKILL.md").read_text(
        encoding="utf-8"
    )
    assert text.startswith("---")
    assert "name: automation-creator" in text
    assert "CreateAutomationTask" in text
    assert "明确同意" in text
