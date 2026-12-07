"""连接器生命周期预热与轮内降级状态（设计 §8.17.8）。

预热只发生在会话创建/进入等生命周期读路径，**不在轮次装配内等待**：
``preheat`` 立即返回并异步补齐；轮次经 ``round_state`` 只读状态，未就绪项由
连接器中间件跳过并在会话内发 ``CUSTOM:connector_degraded``（不算失败轮）。
"""

from __future__ import annotations

import asyncio
import logging
import weakref
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field

from agentscope.workspace import LocalWorkspace

from uwork_kernel.connector.runtime import ConnectorRuntime

LOGGER = logging.getLogger("uwork_kernel.connector.preheat")
WorkspaceOf = Callable[[str, str], Awaitable[LocalWorkspace]]


@dataclass(frozen=True)
class ConnectorState:
    status: str  # warming | ready | degraded
    degraded: tuple[dict[str, str], ...] = ()
    revision: int = 0


@dataclass
class _WorkspaceStates:
    by_session: dict[tuple[str, str], ConnectorState] = field(default_factory=dict)


def _reason_of(error: dict[str, object]) -> str:
    message = str(error.get("message") or "")
    lowered = message.lower()
    if "timeout" in lowered or "超时" in message:
        return "连接超时"
    if "auth" in lowered or "未授权" in message or "credential" in lowered:
        return "凭证未授权"
    return "连接失败"


class ConnectorPreheat:
    """按工作区实例缓存预热状态；工作区淘汰重建后自然回到 cold。"""

    def __init__(
        self,
        runtime: ConnectorRuntime,
        workspace_of: WorkspaceOf | None = None,
    ) -> None:
        self._runtime = runtime
        self._workspace_of = workspace_of
        self._states: weakref.WeakKeyDictionary[LocalWorkspace, _WorkspaceStates] = (
            weakref.WeakKeyDictionary()
        )
        self._tasks: set[asyncio.Task[None]] = set()

    def schedule(self, session_id: str, agent_id: str) -> None:
        """读路径（发送/快照）调度的异步预热；不得等待结果。"""
        if self._workspace_of is None:
            return
        task = asyncio.create_task(
            self._resolve_and_warm(session_id, agent_id),
            name=f"connector-preheat-resolve:{agent_id}:{session_id}",
        )
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    async def _resolve_and_warm(self, session_id: str, agent_id: str) -> None:
        assert self._workspace_of is not None
        try:
            workspace = await self._workspace_of(session_id, agent_id)
        except Exception as exc:  # 无绑定/设备未就绪：无连接器可注入
            LOGGER.debug("连接器预热跳过（%s/%s）：%s", agent_id, session_id, exc)
            return
        self.preheat(workspace, agent_id, session_id)

    def preheat(self, workspace: LocalWorkspace, agent_id: str, session_id: str) -> None:
        """触发生命周期预热；warming 去重，ready 不再重跑，degraded 下次读重试。"""
        states = self._states.setdefault(workspace, _WorkspaceStates())
        key = (agent_id, session_id)
        current = states.by_session.get(key)
        if current is not None and current.status in ("warming", "ready") \
                and current.revision == self._runtime.spec_revision:
            return
        states.by_session[key] = ConnectorState(status="warming")
        task = asyncio.create_task(
            self._warm(workspace, agent_id, session_id),
            name=f"connector-preheat:{agent_id}:{session_id}",
        )
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    async def _warm(self, workspace: LocalWorkspace, agent_id: str, session_id: str) -> None:
        states = self._states.get(workspace)
        if states is None:
            return
        key = (agent_id, session_id)
        try:
            errors = await self._runtime.ensure_session(workspace, agent_id, session_id)
        except Exception as exc:  # 预热失败只影响连接器注入
            LOGGER.warning("连接器预热异常（%s/%s）：%s", agent_id, session_id, exc)
            errors = [{"capability_id": "", "message": str(exc)}]
        if errors:
            degraded = tuple(
                {
                    "capability_id": str(item.get("capability_id") or ""),
                    "name": str(item.get("capability_id") or ""),
                    "reason": _reason_of(item),
                }
                for item in errors
            )
            states.by_session[key] = ConnectorState(
                status="degraded", degraded=degraded,
                revision=self._runtime.spec_revision,
            )
        else:
            states.by_session[key] = ConnectorState(
                status="ready", revision=self._runtime.spec_revision,
            )

    def round_state(
        self, workspace: LocalWorkspace, agent_id: str, session_id: str
    ) -> list[dict[str, str]]:
        """轮内只读投影：ready＝[]；warming/cold＝全部未就绪；degraded＝失败项。"""
        states = self._states.get(workspace)
        current = None if states is None else states.by_session.get((agent_id, session_id))
        refresh_errors = [
            item for item in self._runtime.last_apply_errors
            if item.get("capability_id")
        ]
        if current is not None and current.status == "ready" \
                and current.revision == self._runtime.spec_revision and not refresh_errors:
            return []
        degraded = list(current.degraded) if (
            current is not None and current.status == "degraded"
            and current.revision == self._runtime.spec_revision
        ) else []
        if refresh_errors:
            by_id = {item["capability_id"]: item for item in degraded}
            for error in refresh_errors:
                capability_id = str(error.get("capability_id") or "")
                by_id[capability_id] = {
                    "capability_id": capability_id,
                    "name": capability_id,
                    "reason": _reason_of(error),
                }
            degraded = list(by_id.values())
        if degraded:
            return degraded
        return [
            {**item, "reason": "预热未完成"}
            for item in self._runtime.enabled_connectors()
        ]

    def is_warming(self, workspace: LocalWorkspace, agent_id: str, session_id: str) -> bool:
        states = self._states.get(workspace)
        current = None if states is None else states.by_session.get((agent_id, session_id))
        return current is None or current.status == "warming"


__all__ = ["ConnectorPreheat", "ConnectorState"]