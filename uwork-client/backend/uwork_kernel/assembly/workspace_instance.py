"""会话→官方工作区实例（官方会话记录唯一来源，§8.3）。

官方会话记录的 workspace_id 是实例身份的唯一官方来源：官方团队流程给成员会话
写入 Leader 的实例，故子 Agent 会话在此解析到 Leader 的实例，与官方工作区管理器
同源；产品绑定表只以实例为键，不自建会话→实例映射。
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any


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
