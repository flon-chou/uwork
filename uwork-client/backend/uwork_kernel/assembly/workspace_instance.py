"""会话→官方工作区实例（官方会话记录唯一来源，§8.3）。

官方会话记录的 workspace_id 是实例身份的唯一官方来源：官方团队流程给成员会话
写入 Leader 的实例，故子 Agent 会话在此解析到 Leader 的实例，与官方工作区管理器
同源；产品绑定表只以实例为键，不自建会话→实例映射。
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

from agentscope.app.message_bus import MessageBusKeys
from agentscope.app.workspace_manager import LocalWorkspaceManager

from uwork_kernel.space.execution_root import ExecutionWorkspaceManager


def build_workspace_id_of(
    storage: Any,
) -> Callable[[str, str, str], Awaitable[str | None]]:
    """按官方会话记录解析会话的工作区实例（§8.3）。"""

    async def workspace_id_of(
        user_id: str, agent_id: str, session_id: str
    ) -> str | None:
        record = await storage.get_session(user_id, agent_id, session_id)
        if record is None:
            return None
        workspace_id = record.config.workspace_id
        if not isinstance(workspace_id, str) or workspace_id == "":
            return None
        return workspace_id

    return workspace_id_of


def build_workspace_manager(
    *,
    basedir: str,
    spaces_manager: Any | None,
    message_bus: Any,
    skill_store: Any,
    default_mcps: Any,
) -> Any:
    """账号运行时按官方工作区实例解析执行根；引导运行时回落官方本地管理器。"""
    if spaces_manager is not None:
        status_of = getattr(spaces_manager, "workspace_space_status", None)

        def _space_id_of(workspace_id: str) -> str | None:
            if not callable(status_of):
                return None
            status = status_of(workspace_id)
            return str(status[0]) if isinstance(status, tuple) and status else None

        return ExecutionWorkspaceManager(
            basedir,
            resolve_execution_root=lambda workspace_id: (
                None
                if (root := spaces_manager.resolve_execution_root(workspace_id)) is None
                else str(root)
            ),
            run_active=lambda session_id: message_bus.is_locked(
                MessageBusKeys.session_lock(session_id)
            ),
            skills=skill_store,
            space_id_of=_space_id_of,
            default_mcps=default_mcps,
        )
    return LocalWorkspaceManager(basedir=basedir, default_mcps=default_mcps)
