"""轮内连接器有界 join 与降级投影（设计 §8.17.6/§8.17.8）。

``list_tools()`` 在官方 ``get_toolkit`` 调用 ``workspace.list_mcps`` 前触发预热并做
共享截止时间的有界 join（到期不取消后台连接，本轮显式降级）。仅对本轮引入
（``capability_references`` 已引用）的连接器写入 ``monitor.capabilities`` 的
``assembly=degraded`` 条目（``error_code`` 与 ``error_detail`` 同源），由任务监控
面板在对应能力后告警。未引入连接器的预热/刷新失败与当前任务无关，不投影。
轮次继续，不按失败轮处理。
"""

from __future__ import annotations

from collections.abc import AsyncGenerator, Awaitable, Callable
from functools import partial
from typing import Any

from agentscope.middleware import MiddlewareBase
from agentscope.workspace import LocalWorkspace

from uwork_kernel.connector.preheat import (
    CONNECTOR_ROUND_JOIN_TIMEOUT,
    ConnectorPreheat,
)
from uwork_kernel.turn.contract import event_type
from uwork_kernel.turn.monitor import record_monitor
from uwork_kernel.turn.store import PendingReplyStore


def _referenced_ids(monitor: dict[str, Any]) -> set[str]:
    references = monitor.get("capability_references")
    if not isinstance(references, list):
        return set()
    ids: set[str] = set()
    for item in references:
        if not isinstance(item, dict):
            continue
        capability_id = item.get("capability_id")
        if capability_id:
            ids.add(str(capability_id))
        components = item.get("components")
        if isinstance(components, list):
            for child in components:
                if isinstance(child, str) and child:
                    ids.add(child)
                elif isinstance(child, dict) and child.get("capability_id"):
                    ids.add(str(child["capability_id"]))
    return ids


def _mark_degraded(monitor: dict[str, Any], connectors: list[dict[str, str]]) -> None:
    """只投影本轮引入（capability_references 已引用）的连接器降级。"""
    referenced = _referenced_ids(monitor)
    targets = [item for item in connectors if item["capability_id"] in referenced]
    if not targets:
        return
    capabilities = monitor.setdefault("capabilities", [])
    by_id = {
        str(item.get("capability_id")): item
        for item in capabilities
        if isinstance(item, dict)
    }
    for connector in targets:
        capability_id = connector["capability_id"]
        error_detail = str(connector.get("reason") or "")
        existing = by_id.get(capability_id)
        if existing is not None:
            if existing.get("assembly") in ("assembled", "loaded", "failed"):
                # 已证实可用或续接 fail-closed 失败快照：不得被降级快照改写
                continue
            existing["assembly"] = "degraded"
            existing["error_code"] = "CONNECTOR_DEGRADED"
            existing["error_detail"] = error_detail
            continue
        entry = {
            "capability_id": capability_id,
            "kind": "connector",
            "display_name": connector["name"] or capability_id,
            "summary": "",
            "icon_key": "",
            "version": "",
            "origin": "",
            "selectable": False,
            "components": [],
            "assembly": "degraded",
            "error_code": "CONNECTOR_DEGRADED",
            "error_detail": error_detail,
            "tools": [],
            "calls": [],
        }
        capabilities.append(entry)
        by_id[capability_id] = entry


class ConnectorRoundMiddleware(MiddlewareBase):
    """轮内有界 join 预热；降级提示与 monitor 同源。"""

    def __init__(
        self,
        preheat: ConnectorPreheat,
        workspace: LocalWorkspace,
        agent_id: str,
        session_id: str,
        pending: PendingReplyStore,
        bus: Any,
    ) -> None:
        self._preheat = preheat
        self._workspace = workspace
        self._agent_id = agent_id
        self._session_id = session_id
        self._pending = pending
        self._bus = bus
        # 装配第 2 步快照；list_tools join 后刷新，REPLY_START 时再按实际 toolkit
        # 复核（步骤 2–3 间预热补齐的连接器已注入，不再报降级）
        self._degraded = preheat.round_state(workspace, agent_id, session_id)

    async def list_tools(self) -> list[Any]:
        """官方 get_toolkit 在 workspace.list_mcps 前调用：触发预热并做有界 join。"""
        await self._preheat.join(
            self._workspace, self._agent_id, self._session_id,
            timeout=CONNECTOR_ROUND_JOIN_TIMEOUT,
        )
        self._degraded = self._preheat.round_state(
            self._workspace, self._agent_id, self._session_id)
        return []

    def _verified_degraded(self, agent: Any) -> list[dict[str, str]]:
        """按实际 toolkit 复核降级快照：已在 basic 工具组挂载的 MCP 不算不可用。"""
        present: set[str] = set()
        toolkit = getattr(agent, "toolkit", None)
        for group in getattr(toolkit, "tool_groups", None) or []:
            for client in getattr(group, "mcps", None) or []:
                name = str(getattr(client, "name", "") or "")
                if name:
                    present.add(name)
        if not present:
            return self._degraded
        return [
            item for item in self._degraded
            if str(item.get("capability_id") or "") not in present
        ]

    async def on_reply(
        self,
        agent: Any,
        input_kwargs: dict[str, Any],
        next_handler: Callable[..., Any],
    ) -> AsyncGenerator[Any, None]:
        degraded = self._degraded
        emitted = False
        async for event in next_handler(**input_kwargs):
            if event_type(event) == "REPLY_START":
                reply_id = str(getattr(event, "reply_id", "") or "")
                degraded = self._verified_degraded(agent)
                self._degraded = degraded
                yield event
                if degraded and reply_id and not emitted:
                    await record_monitor(
                        self._pending, self._bus, reply_id,
                        partial(_mark_degraded, connectors=degraded),
                    )
                    emitted = True
                continue
            if (
                degraded and reply_id_of(event)
                and event_type(event) in ("REPLY_END", "error", "ERROR")
            ):
                # 能力装配可能在本中间件之后重写 capabilities：终态前再归并一次。
                await record_monitor(
                    self._pending, self._bus, reply_id_of(event),
                    partial(_mark_degraded, connectors=degraded),
                )
            yield event


def reply_id_of(event: Any) -> str:
    return str(getattr(event, "reply_id", "") or "")


def build_connector_round_factory(
    preheat: ConnectorPreheat,
    pending: PendingReplyStore,
    bus: Any,
) -> Callable[..., Awaitable[list[ConnectorRoundMiddleware]]]:
    """AgentMiddlewareFactory 公开签名（create_app extra_agent_middlewares）。"""

    async def factory(
        user_id: str, agent_id: str, session_id: str, workspace: LocalWorkspace
    ) -> list[ConnectorRoundMiddleware]:
        return [
            ConnectorRoundMiddleware(
                preheat, workspace, agent_id, session_id, pending, bus
            )
        ]

    return factory