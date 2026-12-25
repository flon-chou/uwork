"""连接器生命周期预热与轮内降级状态（设计 §8.17.8）。

预热只发生在会话创建/进入等生命周期读路径，**不在轮次装配内等待**：
``preheat`` 立即返回并异步补齐；轮次经 ``round_state`` 只读状态，未就绪项由
连接器中间件跳过并将 ``assembly=degraded`` 写入 ``monitor.capabilities``（不算
失败轮；告警由任务监控面板展示，不另发轮内提示事件）。
"""

from __future__ import annotations

import asyncio
import logging
import weakref
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field

from agentscope.workspace import LocalWorkspace

from uwork_kernel.connector.directory import declared_mcp_sessions
from uwork_kernel.connector.runtime import ConnectorRuntime, workspace_state_root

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


def _applies_to_session(error: dict[str, object], agent_id: str, session_id: str) -> bool:
    """刷新错误按会话归属过滤；无归属（装配级缺授权等）全局生效。"""
    scoped_agent = error.get("agent_id")
    scoped_session = error.get("session_id")
    if isinstance(scoped_agent, str) and scoped_agent != agent_id:
        return False
    if isinstance(scoped_session, str) and scoped_session != session_id:
        return False
    return True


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
            errors = [
                {"capability_id": item["capability_id"], "message": str(exc)}
                for item in self._pending_injection(workspace, agent_id, session_id)
            ]
        if errors:
            names = self._display_names()
            degraded = tuple(
                {
                    "capability_id": str(item.get("capability_id") or ""),
                    "name": names.get(str(item.get("capability_id") or ""), "")
                    or str(item.get("capability_id") or ""),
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
        """轮内只读投影：ready＝[]；degraded＝失败项；cold/warming＝仅依赖预热补齐的未就绪项。"""
        states = self._states.get(workspace)
        current = None if states is None else states.by_session.get((agent_id, session_id))
        refresh_errors = [
            item for item in self._runtime.last_apply_errors
            if item.get("capability_id") and _applies_to_session(item, agent_id, session_id)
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
            names = self._display_names()
            for error in refresh_errors:
                capability_id = str(error.get("capability_id") or "")
                by_id[capability_id] = {
                    "capability_id": capability_id,
                    "name": names.get(capability_id, "") or capability_id,
                    "reason": _reason_of(error),
                }
            degraded = list(by_id.values())
        if degraded:
            return degraded
        return [
            {**item, "reason": "预热未完成"}
            for item in self._pending_injection(workspace, agent_id, session_id)
        ]

    def _pending_injection(
        self, workspace: LocalWorkspace, agent_id: str, session_id: str
    ) -> list[dict[str, str]]:
        """冷/预热中仍依赖会话级注入的连接器：默认继承或已分叉声明的默认连接器不受预热影响。"""
        declared = declared_mcp_sessions(workspace_state_root(workspace))
        explicit = declared.get((agent_id, session_id))
        defaults = {
            str(getattr(client, "name", ""))
            for client in getattr(self._runtime, "default_mcps", ())
        }
        pending: list[dict[str, str]] = []
        for item in self._runtime.enabled_connectors():
            capability_id = str(item.get("capability_id") or "")
            if capability_id in defaults and (explicit is None or capability_id in explicit):
                continue
            pending.append(item)
        return pending

    def _display_names(self) -> dict[str, str]:
        return {
            str(item.get("capability_id") or ""): str(item.get("name") or "")
            for item in self._runtime.enabled_connectors()
        }

    def is_warming(self, workspace: LocalWorkspace, agent_id: str, session_id: str) -> bool:
        states = self._states.get(workspace)
        current = None if states is None else states.by_session.get((agent_id, session_id))
        return current is None or current.status == "warming"


__all__ = ["ConnectorPreheat", "ConnectorState"]