"""会话可用知识库解析（US-CLI-206；§8.19.2 保留件 8；ADR-038）。

会话可用知识库＝所属工作空间绑定的库 ∪ 会话显式挂接的库（按库标识去重）；
未绑定且未挂接的库不参与检索；空间已删除或已归档时其绑定不参与检索。
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

from uwork_kernel.knowledge.base import session_kb_ids_reader
from uwork_kernel.knowledge.store import KbLocalStore

KbIdsOf = Callable[[str, str, str, Any], Awaitable[list[str]]]
SpaceStatusOf = Callable[[str], tuple[str, str] | None]


def build_kb_ids_of(
    *,
    storage: Any,
    local_store: KbLocalStore,
    workspace_space_status: SpaceStatusOf | None = None,
) -> KbIdsOf:
    """构造可注入 RAG 工厂的可用库解析器（空间绑定在前、会话挂接在后、按库去重）。"""
    read_attached = session_kb_ids_reader(storage)

    async def resolve(
        user_id: str, agent_id: str, session_id: str, workspace: Any = None
    ) -> list[str]:
        attached = await read_attached(user_id, agent_id, session_id)
        bound: list[str] = []
        workspace_id = getattr(workspace, "workspace_id", None)
        if (
            workspace_space_status is not None
            and isinstance(workspace_id, str)
            and workspace_id
        ):
            bound_space = workspace_space_status(workspace_id)
            if bound_space is not None and bound_space[1] == "active":
                bound = local_store.list_space_kb_ids(bound_space[0])
        return list(dict.fromkeys([*bound, *attached]))

    return resolve


__all__ = ["KbIdsOf", "SpaceStatusOf", "build_kb_ids_of"]
