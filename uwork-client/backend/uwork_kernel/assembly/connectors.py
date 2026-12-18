"""连接器生命周期预热与轮内降级装配（设计 §8.17.8）。"""

from __future__ import annotations

from typing import Any

from agentscope.tool import AskUser

from uwork_kernel.connector.preheat import ConnectorPreheat
from uwork_kernel.connector.round import build_connector_round_factory
from uwork_kernel.platform.assembly_timing import mark_assembly


def build_connector_wiring(
    *,
    connectors: Any,
    pending: Any,
    bus: Any,
    workspace_manager: Any,
    account_id: str,
    attachment_tools: Any,
) -> tuple[ConnectorPreheat, Any, Any]:
    """返回预热器、轮内降级中间件工厂与带步骤 3 打点的工具工厂。"""

    preheat = ConnectorPreheat(
        connectors,
        workspace_of=lambda session_id, agent_id: workspace_manager.get_workspace(
            account_id, agent_id, session_id
        ),
    )
    round_factory = build_connector_round_factory(preheat, pending, bus)
    traced_tools = attachment_tools
    if attachment_tools is not None:
        base_tools = attachment_tools

        async def traced_tools(
            user_id: str, agent_id: str, session_id: str
        ) -> list[Any]:
            mark_assembly("tools", session_id)
            # 官方公开 AskUser 全量装配（官方 inbox 唤醒的委派 worker 也可见）
            return [*await base_tools(user_id, agent_id, session_id), AskUser()]

    return preheat, round_factory, traced_tools