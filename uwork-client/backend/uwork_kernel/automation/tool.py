"""Agent 侧定时任务创建工具（§10.12）：CreateAutomationTask。

创建入口唯一：官方 schedule_tools 不进 Agent 工具面（§10.1）。工具只落定义、
不触发执行；创建前的复述确认由内置技能 automation-creator 约束，本工具不弹权限卡。
"""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

from agentscope.message import TextBlock, ToolResultState
from agentscope.permission import (
    PermissionBehavior,
    PermissionContext,
    PermissionDecision,
)
from agentscope.tool import ParamsBase, ToolBase, ToolChunk
from pydantic import Field
from tzlocal import get_localzone

from uwork_kernel.automation.errors import AutomationError
from uwork_kernel.automation.schedule import parse_moment
from uwork_kernel.automation.schedule_text import schedule_text
from uwork_kernel.automation.service import AutomationService
from uwork_kernel.capability.hooks_product import session_space_id


class _CreateParams(ParamsBase):
    name: str = Field(description="任务名称：用户可见，简短明确。")
    prompt: str = Field(
        description="任务指令正文：到点后新会话里只有这条指令，必须自足、可独立执行。"
    )
    schedule: dict[str, Any] = Field(
        description=(
            "运行时间设置，三种形态之一："
            '{"type":"once","at":"2027-01-01T09:00:00+08:00"}（带时区偏移的未来时刻）；'
            '{"type":"interval","every_seconds":3600}；'
            '{"type":"calendar","cron":"0 9 * * 1-5","timezone":"Asia/Shanghai"}'
            "（timezone 可省略，由内核按本机时区补齐）。"
        )
    )
    space_id: str | None = Field(
        default=None, description="工作空间 ID；省略时用当前会话绑定的工作空间。"
    )
    enabled: bool = Field(default=True, description="创建后是否立即启用；缺省启用。")
    model_id: str | None = Field(
        default=None, description="模型 ID；省略时沿用账号当前默认模型。"
    )
    expires_at: str | None = Field(
        default=None,
        description="到期时间（带时区偏移的 ISO8601；到期后不再创建执行）；省略则不到期。",
    )
    output_mode: str = Field(
        default="new_session",
        description=(
            "任务输出方式：new_session（独立任务输出，默认）"
            "或 merged（合并任务输出，写入同一会话）。"
        ),
    )
    unattended: bool = Field(
        default=True,
        description=(
            "执行授权：true（默认）无人值守自动放行工作目录内写入；"
            "false 沿用账号默认权限档。"
        ),
    )


def _chunk(
    text: str, state: ToolResultState, metadata: dict[str, Any] | None = None
) -> ToolChunk:
    return ToolChunk(
        content=[TextBlock(type="text", text=text)],
        state=state,
        metadata=metadata or {},
    )


class CreateAutomationTask(ToolBase):
    """创建定时任务（只落定义，不触发执行）。"""

    name: str = "CreateAutomationTask"
    description: str = (
        "创建一个定时任务：按给定名称、指令、运行时间与工作空间落一条任务定义。\n\n"
        "- 指令必须自足：到点后会在新会话里单独执行这条指令。\n"
        "- 运行时间用三型结构描述；时区可省略，由内核按本机时区补齐。\n"
        "- 工作空间省略时用当前会话绑定的工作空间。\n"
        "- 调用前必须已向用户复述名称、指令、运行时间与工作空间并取得明确同意。\n"
    )
    input_schema: dict[str, Any] = _CreateParams.model_json_schema()
    is_read_only: bool = False
    is_concurrency_safe: bool = False

    def __init__(
        self,
        *,
        service: AutomationService,
        default_space_id: str | None = None,
        space_name_of: Callable[[str], str] | None = None,
    ) -> None:
        super().__init__()
        self._service = service
        self._default_space_id = default_space_id
        self._space_name_of = space_name_of

    async def check_permissions(
        self, tool_input: dict[str, Any], context: PermissionContext
    ) -> PermissionDecision:
        """不弹权限卡：创建前的复述确认由内置技能约束（§10.12）。"""
        return PermissionDecision(
            behavior=PermissionBehavior.ALLOW,
            message="定时任务创建由对话确认流程保证，不再弹权限卡。",
        )

    async def call(
        self,
        *,
        name: str = "",
        prompt: str = "",
        schedule: dict[str, Any] | None = None,
        space_id: str | None = None,
        enabled: bool = True,
        model_id: str | None = None,
        expires_at: str | None = None,
        output_mode: str = "new_session",
        unattended: bool = True,
    ) -> ToolChunk:
        try:
            row = self._service.create_task(
                name=name,
                prompt=prompt,
                schedule=schedule,
                space_id=space_id or self._default_space_id,
                enabled=enabled,
                source="conversation",
                model_id=model_id,
                expires_at=expires_at,
                output_mode=output_mode,
                unattended=unattended,
            )
        except AutomationError as exc:
            return _chunk(f"创建失败：{exc.message}", ToolResultState.ERROR)
        return _chunk(
            self._receipt(row.id, row.name, row.schedule, row.next_due_at, row.space_id),
            ToolResultState.SUCCESS,
            {"task_id": row.id, "space_id": row.space_id},
        )

    def _receipt(
        self,
        task_id: str,
        name: str,
        schedule: dict[str, Any],
        next_due_at: str | None,
        space_id: str,
    ) -> str:
        lines = [
            f"已创建定时任务「{name}」。",
            f"- 任务编号：{task_id}",
            f"- 运行时间：{schedule_text(schedule)}",
            f"- 下次执行：{self._next_text(next_due_at)}",
            f"- 工作空间：{self._space_label(space_id)}",
            "可以在「定时任务」列表里查看、编辑或停用。",
        ]
        return "\n".join(lines)

    @staticmethod
    def _next_text(next_due_at: str | None) -> str:
        if next_due_at is None:
            return "已暂停，暂不执行"
        moment = parse_moment(next_due_at).astimezone(get_localzone())
        return f"{moment.year}年{moment.month}月{moment.day}日 {moment:%H:%M}"

    def _space_label(self, space_id: str) -> str:
        if self._space_name_of is not None:
            try:
                return self._space_name_of(space_id)
            except LookupError:
                pass
        return space_id


def session_tool_factory(
    service: AutomationService,
    db_path: Path,
    space_name_of: Callable[[str], str] | None = None,
) -> Callable[[str], CreateAutomationTask]:
    """按会话装配工具实例：缺省空间取会话绑定（business_space_session 唯一真源）。"""

    def build(session_id: str) -> CreateAutomationTask:
        return CreateAutomationTask(
            service=service,
            default_space_id=session_space_id(db_path, session_id),
            space_name_of=space_name_of,
        )

    return build
