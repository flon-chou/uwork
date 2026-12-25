"""连接器生命周期预热与轮内降级状态（设计 §8.17.8）。

预热在会话读路径（快照/发送）与轮内 ``ConnectorRoundMiddleware.list_tools()`` 触发；
各 stdio 连接器单飞异步连接（不在轮内取消），轮内 join 共享一个有界截止时间：
到期未就绪则本轮显式降级（``预热超时``，后台继续连接），后续轮自动恢复；失败按指数
退避（1s 起 ×2、上限 60s）计算下次可重试时间，不设后台轮询。状态只经 ``round_state``
投影，是否写入 ``monitor.capabilities`` 由轮内中间件按 ``capability_references`` 过滤。
"""

from __future__ import annotations

import asyncio
import logging
import time
import weakref
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field

from agentscope.workspace import LocalWorkspace

from uwork_kernel.connector.runtime import ConnectorRuntime
from uwork_kernel.platform.safe_log import safe_error_name

LOGGER = logging.getLogger("uwork_kernel.connector.preheat")
WorkspaceOf = Callable[[str, str], Awaitable[LocalWorkspace]]
CONNECTOR_ROUND_JOIN_TIMEOUT = 10.0
CONNECTOR_RETRY_BASE_DELAY = 1.0
CONNECTOR_RETRY_MAX_DELAY = 60.0


def retry_delay(failures: int) -> float:
    """失败后的指数退避（1s 起、×2、上限 60s；成功/刷新/规格变更重置）。"""
    if failures <= 0:
        return 0.0
    return float(min(
        CONNECTOR_RETRY_BASE_DELAY * (2 ** min(failures - 1, 6)),
        CONNECTOR_RETRY_MAX_DELAY,
    ))


@dataclass
class _ConnectorState:
    status: str = "pending"  # pending | ready | failed
    error: str = ""
    task: asyncio.Task[None] | None = None
    failures: int = 0
    next_retry_at: float = 0.0
    join_timed_out: bool = False


@dataclass
class _SessionState:
    revision: int = -1
    connectors: dict[str, _ConnectorState] = field(default_factory=dict)
    preparing: asyncio.Task[None] | None = None
    prepare_errors: dict[str, str] = field(default_factory=dict)
    join_timed_out: bool = False


@dataclass
class _WorkspaceStates:
    by_session: dict[tuple[str, str], _SessionState] = field(default_factory=dict)


def _reason_of(error: dict[str, object]) -> str:
    message = str(error.get("message") or "")
    if "预热超时" in message:
        return "预热超时"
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
        self._closing = False

    # ── 触发面 ────────────────────────────────────────────────────

    def schedule(self, session_id: str, agent_id: str) -> None:
        """读路径（发送/快照）调度的异步预热；不得等待结果。"""
        if self._workspace_of is None or self._closing:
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
            LOGGER.debug("连接器预热跳过（%s/%s）：%s",
                         agent_id, session_id, safe_error_name(exc))
            return
        self.preheat(workspace, agent_id, session_id)

    def preheat(self, workspace: LocalWorkspace, agent_id: str, session_id: str) -> None:
        """触发会话预热（异步准备＋逐连接器单飞任务）；重复触发幂等。"""
        if self._closing:
            return
        states = self._states.setdefault(workspace, _WorkspaceStates())
        key = (agent_id, session_id)
        session = states.by_session.get(key)
        if session is None:
            session = states.by_session[key] = _SessionState()
        self._ensure_prepared(workspace, agent_id, session_id, session)

    def _ensure_prepared(
        self, workspace: LocalWorkspace, agent_id: str, session_id: str,
        session: _SessionState,
    ) -> None:
        if self._closing:
            return
        if session.revision != self._runtime.spec_revision:
            session.revision = self._runtime.spec_revision
            for state in session.connectors.values():
                if state.task is not None and not state.task.done():
                    state.task.cancel()
            session.connectors.clear()
            session.prepare_errors.clear()
            session.join_timed_out = False
        if session.preparing is not None and not session.preparing.done():
            return
        task = asyncio.create_task(
            self._run_prepare(workspace, agent_id, session_id, session, session.revision),
            name=f"connector-preheat-prepare:{agent_id}:{session_id}",
        )
        session.preparing = task
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    async def _run_prepare(
        self, workspace: LocalWorkspace, agent_id: str, session_id: str,
        session: _SessionState, revision: int,
    ) -> None:
        try:
            errors = await self._runtime.prepare_session(workspace, agent_id, session_id)
            if session.revision != revision:
                return
            session.prepare_errors = {
                str(item.get("capability_id") or ""): str(item.get("message") or "")
                for item in errors if item.get("capability_id")
            }
            targets = list(self._runtime.enabled_stdio())
            active = {item["capability_id"] for item in targets}
            for cid in list(session.connectors):
                if cid not in active:
                    dropped = session.connectors.pop(cid)
                    if dropped.task is not None and not dropped.task.done():
                        dropped.task.cancel()
            now = time.monotonic()
            for item in targets:
                cid = str(item["capability_id"])
                state = session.connectors.get(cid)
                if state is None:
                    state = session.connectors[cid] = _ConnectorState()
                if state.status == "ready":
                    continue
                if state.task is not None and not state.task.done():
                    continue
                if state.status == "failed" and now < state.next_retry_at:
                    continue
                state.status = "pending"
                state.error = ""
                state.join_timed_out = False
                task = asyncio.create_task(
                    self._warm_one(workspace, agent_id, session_id, cid, state),
                    name=f"connector-preheat:{agent_id}:{session_id}:{cid}",
                )
                state.task = task
                self._tasks.add(task)
                task.add_done_callback(self._tasks.discard)
        except Exception as exc:  # 预热准备失败只影响连接器注入
            LOGGER.warning("连接器预热准备异常（%s/%s）：%s",
                           agent_id, session_id, safe_error_name(exc))
            session.prepare_errors[""] = str(exc)
        finally:
            if session.preparing is asyncio.current_task():
                session.preparing = None
            if session.revision != revision and workspace in self._states:
                self._ensure_prepared(workspace, agent_id, session_id, session)

    async def _warm_one(
        self, workspace: LocalWorkspace, agent_id: str, session_id: str,
        capability_id: str, state: _ConnectorState,
    ) -> None:
        try:
            await self._runtime.warm_connector(
                workspace, agent_id, session_id, capability_id)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            state.status = "failed"
            state.failures += 1
            state.error = str(exc) or type(exc).__name__
            state.next_retry_at = time.monotonic() + retry_delay(state.failures)
            state.join_timed_out = False
            LOGGER.warning("连接器预热失败（%s/%s:%s）：%s",
                           agent_id, session_id, capability_id, safe_error_name(exc))
        else:
            state.status = "ready"
            state.error = ""
            state.failures = 0
            state.next_retry_at = 0.0
            state.join_timed_out = False
        finally:
            if state.task is asyncio.current_task():
                state.task = None

    async def join(
        self, workspace: LocalWorkspace, agent_id: str, session_id: str, *,
        timeout: float | None = None,
    ) -> None:
        """轮内有界 join：共享截止时间内等待在途预热；到期不取消后台任务。"""
        if self._closing:
            return
        limit = CONNECTOR_ROUND_JOIN_TIMEOUT if timeout is None else timeout
        states = self._states.setdefault(workspace, _WorkspaceStates())
        key = (agent_id, session_id)
        session = states.by_session.get(key)
        if session is None:
            session = states.by_session[key] = _SessionState()
        session.join_timed_out = False
        self._ensure_prepared(workspace, agent_id, session_id, session)
        deadline = time.monotonic() + max(limit, 0.0)
        while True:
            preparing = session.preparing
            if preparing is None or preparing.done():
                break
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            await asyncio.wait({preparing}, timeout=remaining)
            if session.revision != self._runtime.spec_revision:
                self._ensure_prepared(workspace, agent_id, session_id, session)
        tasks: set[asyncio.Task[None]] = set()
        if session.revision == self._runtime.spec_revision:
            for state in session.connectors.values():
                if (
                    state.task is not None
                    and not state.task.done()
                    and not state.join_timed_out
                ):
                    tasks.add(state.task)
        if tasks:
            remaining = deadline - time.monotonic()
            if remaining > 0:
                await asyncio.wait(tasks, timeout=remaining)
        if session.revision == self._runtime.spec_revision:
            for cid, state in session.connectors.items():
                if (
                    state.task is not None
                    and not state.task.done()
                    and not state.join_timed_out
                ):
                    state.join_timed_out = True
                    session.join_timed_out = True
                    LOGGER.warning("连接器本轮预热超时，后台继续连接（%s/%s:%s）",
                                   agent_id, session_id, cid)
        pending_prepare = session.preparing
        if pending_prepare is not None and not pending_prepare.done():
            session.join_timed_out = True
            LOGGER.warning("连接器本轮预热准备超时，后台继续（%s/%s）",
                           agent_id, session_id)

    async def aclose(self) -> None:
        """应用关闭：取消并等待全部在途预热任务（连接副本由 _add_client 异常清理）。"""
        self._closing = True
        tasks = [task for task in list(self._tasks) if not task.done()]
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        self._tasks.clear()
        self._states.clear()

    # ── 状态投影 ──────────────────────────────────────────────────

    def round_state(
        self, workspace: LocalWorkspace, agent_id: str, session_id: str
    ) -> list[dict[str, str]]:
        """轮内只读投影：仅返回未就绪/降级连接器及原因（按引用过滤由调用方做）。"""
        states = self._states.get(workspace)
        current = None if states is None else states.by_session.get((agent_id, session_id))
        names = self._display_names()
        degraded: dict[str, dict[str, str]] = {}
        revision_ok = current is not None and current.revision == self._runtime.spec_revision
        if current is None or not revision_ok:
            for item in self._runtime.enabled_stdio():
                cid = str(item["capability_id"])
                name = str(item.get("name") or names.get(cid, "") or cid)
                degraded[cid] = {
                    "capability_id": cid, "name": name, "reason": "预热未完成",
                }
        else:
            for item in self._runtime.enabled_stdio():
                cid = str(item["capability_id"])
                name = str(item.get("name") or names.get(cid, "") or cid)
                state = current.connectors.get(cid)
                if state is None:
                    reason = "预热超时" if current.join_timed_out else "预热未完成"
                    degraded[cid] = {"capability_id": cid, "name": name, "reason": reason}
                    continue
                if state.status == "ready":
                    continue
                if state.status == "failed":
                    reason = _reason_of({"message": state.error})
                else:
                    reason = "预热超时" if state.join_timed_out else "预热未完成"
                degraded[cid] = {"capability_id": cid, "name": name, "reason": reason}
            for cid, message in current.prepare_errors.items():
                if cid in degraded or cid not in names:
                    continue
                degraded[cid] = {
                    "capability_id": cid,
                    "name": names.get(cid, cid),
                    "reason": _reason_of({"message": message}),
                }
            generic_error = current.prepare_errors.get("")
            if generic_error:
                for entry in degraded.values():
                    if entry.get("reason") in ("预热未完成", "预热超时"):
                        entry["reason"] = _reason_of({"message": generic_error})
        refresh_errors = [
            item for item in self._runtime.last_apply_errors
            if item.get("capability_id") and _applies_to_session(item, agent_id, session_id)
        ]
        for error in refresh_errors:
            cid = str(error.get("capability_id") or "")
            degraded[cid] = {
                "capability_id": cid,
                "name": names.get(cid, "") or cid,
                "reason": _reason_of(error),
            }
        return list(degraded.values())

    def _display_names(self) -> dict[str, str]:
        return {
            str(item.get("capability_id") or ""): str(item.get("name") or "")
            for item in self._runtime.enabled_connectors()
        }

    def is_warming(self, workspace: LocalWorkspace, agent_id: str, session_id: str) -> bool:
        states = self._states.get(workspace)
        current = None if states is None else states.by_session.get((agent_id, session_id))
        targets = [item["capability_id"] for item in self._runtime.enabled_stdio()]
        if not targets:
            return False
        if current is None or current.revision != self._runtime.spec_revision:
            return True
        return any(
            current.connectors.get(cid) is None
            or current.connectors[cid].status == "pending"
            for cid in targets
        )


__all__ = [
    "CONNECTOR_ROUND_JOIN_TIMEOUT",
    "CONNECTOR_RETRY_BASE_DELAY",
    "CONNECTOR_RETRY_MAX_DELAY",
    "ConnectorPreheat",
    "retry_delay",
]
