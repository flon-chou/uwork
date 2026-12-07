"""轮内连接器降级投影（设计 §8.17.6/§8.17.8）。

轮次只读预热状态，不执行连接/刷新；未就绪项在 REPLY_START 后发
``CUSTOM:connector_degraded`` 并把同名条目写入 ``monitor.capabilities`` 的
``assembly=degraded``。轮次继续，不按失败轮处理。
"""

from __future__ import annotations

from collections.abc import AsyncGenerator, Awaitable, Callable
from typing import Any

from agentscope.event import CustomEvent
from agentscope.middleware import MiddlewareBase
from agentscope.workspace import LocalWorkspace

from uwork_kernel.connector.preheat import ConnectorPreheat
from uwork_kernel.turn.contract import event_type
from uwork_kernel.turn.monitor import record_monitor
from uwork_kernel.turn.store import PendingReplyStore

EVENT_NAME = "connector_degraded"


def _mark_degraded(monitor: dict[str, Any], connectors: list[dict[str, str]]) -> None:
    capabilities = monitor.setdefault("capabilities", [])
    by_id = {
        str(item.get("capability_id")): item
        for item in capabilities
        if isinstance(item, dict)
    }
    for connector in connectors:
        capability_id = connector["capability_id"]
        existing = by_id.get(capability_id)
        if existing is not None:
            existing["assembly"] = "degraded"
            existing["error_code"] = "CONNECTOR_DEGRADED"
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
            "tools": [],
            "calls": [],
        }
        capabilities.append(entry)
        by_id[capability_id] = entry


class ConnectorRoundMiddleware(MiddlewareBase):
    """只读预热状态；降级提示与 monitor 同源，不阻塞装配。"""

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
        # 装配第 2 步快照：此状态决定本轮 toolkit 是否已包含连接器；
        # 之后预热完成也不能改变本轮注入事实，按快照提示降级。
        self._degraded = preheat.round_state(workspace, agent_id, session_id)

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
                yield event
                if degraded and reply_id and not emitted:
                    await record_monitor(
                        self._pending, self._bus, reply_id,
                        lambda monitor: _mark_degraded(monitor, degraded),
                    )
                    emitted = True
                    yield CustomEvent(
                        name=EVENT_NAME,
                        value={
                            "session_id": self._session_id,
                            "reply_id": reply_id,
                            "connectors": degraded,
                        },
                    )
                continue
            if (
                degraded and reply_id_of(event)
                and event_type(event) in ("REPLY_END", "error", "ERROR")
            ):
                # 能力装配可能在本中间件之后重写 capabilities：终态前再归并一次。
                await record_monitor(
                    self._pending, self._bus, reply_id_of(event),
                    lambda monitor: _mark_degraded(monitor, degraded),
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