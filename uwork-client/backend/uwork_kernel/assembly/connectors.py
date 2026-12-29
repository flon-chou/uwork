"""连接器生命周期预热与轮内降级装配（设计 §8.17.8）。"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

from agentscope.tool import AskUser

from uwork_kernel.connector.preheat import ConnectorPreheat
from uwork_kernel.connector.round import build_connector_round_factory
from uwork_kernel.platform.assembly_timing import mark_assembly
from uwork_kernel.web_fetch.tool import WebFetchTool


def build_connector_wiring(
    *,
    connectors: Any,
    pending: Any,
    bus: Any,
    workspace_manager: Any,
    account_id: str,
    attachment_tools: Any,
    workspace_id_of: Callable[[str, str, str], Awaitable[str | None]],
    automation_tool: Callable[[str], Any] | None = None,
) -> tuple[ConnectorPreheat, Any, Any]:
    """返回预热器、轮内降级中间件工厂与带步骤 3 打点的工具工厂。"""

    async def workspace_of(session_id: str, agent_id: str) -> Any:
        # 必须用官方会话记录的 workspace_id 取实例：按会话隔离的工作区管理器在
        # 缺省 id 时会现发新实例，预热状态便挂不到轮次实际使用的工作区上。
        workspace_id = await workspace_id_of(account_id, agent_id, session_id)
        if workspace_id is None:
            raise LookupError(f"会话未绑定官方工作区实例：{session_id}")
        return await workspace_manager.get_workspace(
            account_id, agent_id, session_id, workspace_id
        )

    preheat = ConnectorPreheat(connectors, workspace_of=workspace_of)
    round_factory = build_connector_round_factory(preheat, pending, bus)
    traced_tools = attachment_tools
    if attachment_tools is not None:
        base_tools = attachment_tools

        async def traced_tools(
            user_id: str, agent_id: str, session_id: str
        ) -> list[Any]:
            mark_assembly("tools", session_id)
            # 官方公开 AskUser 全量装配（官方 inbox 唤醒的委派 worker 也可见）；
            # WebFetch 为只读内置工具，与官方内置工具同级恒装配（§8.16.5）
            tools = [
                *await base_tools(user_id, agent_id, session_id),
                AskUser(),
                WebFetchTool(),
            ]
            if automation_tool is not None:
                # 定时任务创建入口唯一（§10.12）：官方 schedule_tools 不进工具面
                tools.append(automation_tool(session_id))
            return tools

    return preheat, round_factory, traced_tools
