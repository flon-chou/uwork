"""会话状态推送（设计 §8.17.4）：全量快照＋增量，主进程唯一订阅。

- 内核按会话维护 ``status_revision``（重启从 1 重计）；状态/标题/未读任一变化 +1。
- 连接建立先发 ``sessions_snapshot``（未归档会话全量），之后只发
  ``session_status``/``session_title_changed``/``session_removed``。
- 事实与侧栏种子共用 ``session/live_status`` 同一映射函数。
- 推送驱动：后台按间隔重算并 diff，渲染层/任务列表不轮询；订阅者为零时停扫。
"""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from uwork_kernel.dispatch.reconcile import DispatchReconciler
from uwork_kernel.platform.safe_log import safe_error_name, safe_stack_frames
from uwork_kernel.session.live_status import SessionFacts, load_facts, status_fields
from uwork_kernel.session.team import is_non_leader_session
from uwork_kernel.session.title import (
    SessionTitleStore,
    naming_auto_of,
    official_name_of,
)
from uwork_kernel.transport.time import normalize_time

logger = logging.getLogger(__name__)


class TerminalStatusNotifier:
    """终态落库后即时触发一次状态刷新（失败由状态通道 1s 周期扫描兜底）。"""

    def __init__(self) -> None:
        self._refreshers: list[Callable[[], Awaitable[Any]]] = []
        self._tasks: set[asyncio.Task[None]] = set()
        self._closed = False

    def attach(self, refresh: Callable[[], Awaitable[Any]]) -> None:
        self._refreshers.append(refresh)

    def notify(self) -> None:
        if self._closed:
            return
        for refresh in list(self._refreshers):
            task = asyncio.create_task(self._run(refresh))
            self._tasks.add(task)
            task.add_done_callback(self._tasks.discard)

    def bind_lifespan(self, app: Any) -> None:
        """关闭时先取消在途即时刷新任务，再交还外层 lifespan 收尾。"""
        official_lifespan = app.router.lifespan_context

        @asynccontextmanager
        async def chained(fa_app: Any) -> Any:
            async with official_lifespan(fa_app):
                try:
                    yield
                finally:
                    await self.stop()

        app.router.lifespan_context = chained

    async def stop(self) -> None:
        self._closed = True
        tasks = list(self._tasks)
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        self._tasks.clear()

    @staticmethod
    async def _run(refresh: Callable[[], Awaitable[Any]]) -> None:
        try:
            await refresh()
        except Exception as exc:
            logger.warning("会话状态即时刷新失败 error=%s", safe_error_name(exc))

SESSION_STATUS = "session_status"
SESSION_TITLE_CHANGED = "session_title_changed"
SESSION_REMOVED = "session_removed"
SESSIONS_SNAPSHOT = "sessions_snapshot"

# updated_at 不单独构成状态变化（修订号只在状态/标题/未读变化时 +1，§8.17.4）。
_COMPARE_KEYS = (
    "agent_id", "phase", "waiting", "unread_position", "last_terminal_state",
)


class SessionStatusHub:
    """单账号状态缓存、修订号轴与广播队列。"""

    def __init__(
        self,
        *,
        account_id: str,
        db_path: Path,
        official: Any,
        spaces: Any,
        interval: float = 1.0,
    ) -> None:
        self._account = account_id
        self._db_path = db_path
        self._official = official
        self._spaces = spaces
        self._interval = interval
        self._titles = SessionTitleStore(db_path)
        # 失活受理对账（§8.17.7）：投影前收敛悬空受理，避免长期占用「发送中」
        self._reconciler = DispatchReconciler(
            account_id=account_id, db_path=db_path, official=official)
        self._revisions: dict[str, int] = {}
        self._seen: dict[str, dict[str, Any]] = {}
        self._subscribers: set[asyncio.Queue[dict[str, Any]]] = set()
        self._task: asyncio.Task[None] | None = None
        self._lock = asyncio.Lock()

    def revision_of(self, session_id: str) -> int:
        """侧栏种子与推送共用修订号轴（首见分配 1）。"""
        return self._revisions.setdefault(session_id, 1)

    async def subscribe(self) -> tuple[list[dict[str, Any]], asyncio.Queue[dict[str, Any]]]:
        """原子返回首帧快照与增量队列（快照先于任何新事件）。"""
        queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        self._subscribers.add(queue)
        # 失活受理对账在状态通道锁外执行（官方读有独立上限）：首帧快照不因对账变慢
        await self._reconcile_stale_dispatches()
        snapshot = await self.snapshot()
        if self._task is None or self._task.done():
            self._task = asyncio.create_task(self._loop())
        return snapshot, queue

    def unsubscribe(self, queue: asyncio.Queue[dict[str, Any]]) -> None:
        self._subscribers.discard(queue)

    async def snapshot(self) -> list[dict[str, Any]]:
        """全量快照并重置基线（连接/重连首帧）。"""
        async with self._lock:
            items = await self._collect()
            self._seen = {str(item["session_id"]): dict(item) for item in items}
            return items

    async def refresh(self) -> list[dict[str, Any]]:
        """重算并广播增量；测试可直接调用，生产由订阅期后台循环驱动。"""
        async with self._lock:
            events = self._diff(await self._collect())
        for event in events:
            for queue in list(self._subscribers):
                queue.put_nowait(event)
        return events

    async def notify_title(self, session_id: str, title: str) -> dict[str, Any] | None:
        """手动改名成功即时发标题事件（自动命名由下一轮状态扫描捕获）。"""
        async with self._lock:
            current = self._seen.get(session_id)
            if current is None or current.get("title") == title:
                return None
            revision = self._bump(session_id)
            current["title"] = title
            current["status_revision"] = revision
            event = {
                "type": SESSION_TITLE_CHANGED,
                "session_id": session_id,
                "title": title,
                "status_revision": revision,
                "updated_at": current.get("updated_at") or "",
            }
        for queue in list(self._subscribers):
            queue.put_nowait(event)
        return event

    async def _loop(self) -> None:
        while self._subscribers:
            await asyncio.sleep(self._interval)
            if not self._subscribers:
                return
            try:
                # 对账在锁外：状态投影只取本地事实，官方读不进状态通道锁
                await self._reconcile_stale_dispatches()
                await self.refresh()
            except Exception as exc:  # 单轮失败不终止长驻通道
                logger.warning(
                    "会话状态扫描失败 error=%s stack=%s",
                    safe_error_name(exc), safe_stack_frames(exc),
                )

    async def _reconcile_stale_dispatches(self) -> None:
        """失活受理对账（§8.17.7）：受理悬空且官方已给终态证据时收敛派发。"""
        await self._reconciler.reconcile_candidates()

    async def _collect(self) -> list[dict[str, Any]]:
        archived = {
            str(row["session_id"]) for row in self._spaces.list_archived_sessions()
        }
        facts = load_facts(self._db_path, self._account)
        items: list[dict[str, Any]] = []
        for agent_id in await self._official.list_agents():
            for raw in await self._official.list_sessions(agent_id):
                if is_non_leader_session(raw):
                    continue
                session_id = _session_id_of(raw)
                if session_id == "" or session_id in archived:
                    continue
                title, _source = self._titles.projected_title(
                    self._account,
                    session_id,
                    official_name=official_name_of(raw),
                    naming_auto=naming_auto_of(raw),
                )
                session = raw.get("session", raw)
                updated = session.get("updated_at")
                fields = status_fields(
                    facts.get(session_id) or SessionFacts(),
                    str(raw.get("status") or ""),
                )
                items.append({
                    "session_id": session_id,
                    "agent_id": _agent_id_of(raw) or str(agent_id),
                    "phase": fields["phase"],
                    "waiting": fields["waiting"],
                    "title": title,
                    "updated_at": normalize_time(updated)
                    if isinstance(updated, str) else "",
                    "unread_position": fields["unread_position"],
                    "status_revision": self.revision_of(session_id),
                    "last_terminal_state": fields["last_terminal_state"],
                })
        return items

    def _diff(self, items: list[dict[str, Any]]) -> list[dict[str, Any]]:
        events: list[dict[str, Any]] = []
        current_ids: set[str] = set()
        for item in items:
            session_id = str(item["session_id"])
            current_ids.add(session_id)
            previous = self._seen.get(session_id)
            if previous is None:
                self._seen[session_id] = dict(item)
                events.append({"type": SESSION_STATUS, "session": item})
                continue
            title_changed = previous.get("title") != item.get("title")
            other_changed = any(
                previous.get(key) != item.get(key) for key in _COMPARE_KEYS
            )
            if not title_changed and not other_changed:
                continue
            revision = self._bump(session_id)
            item["status_revision"] = revision
            self._seen[session_id] = dict(item)
            if title_changed and not other_changed:
                events.append({
                    "type": SESSION_TITLE_CHANGED,
                    "session_id": session_id,
                    "title": item["title"],
                    "status_revision": revision,
                    "updated_at": item["updated_at"],
                })
            else:
                events.append({"type": SESSION_STATUS, "session": item})
        for session_id in list(self._seen):
            if session_id in current_ids:
                continue
            revision = self._bump(session_id)
            del self._seen[session_id]
            events.append({
                "type": SESSION_REMOVED,
                "session_id": session_id,
                "status_revision": revision,
            })
        return events

    def _bump(self, session_id: str) -> int:
        revision = self._revisions.get(session_id, 1) + 1
        self._revisions[session_id] = revision
        return revision


def sse_event(event: dict[str, Any]) -> str:
    """SSE 帧：事件名与载荷同型（载荷含 type 供主进程统一投影）。"""
    payload = json.dumps(event, ensure_ascii=False, separators=(",", ":"))
    return f"event: {event['type']}\ndata: {payload}\n\n"


async def session_event_stream(
    hub: SessionStatusHub, *, heartbeat_seconds: float = 15.0
) -> AsyncIterator[str]:
    """SSE 生成器：首帧全量，随后增量；无事件时注释心跳。"""
    snapshot, queue = await hub.subscribe()
    try:
        yield sse_event({"type": SESSIONS_SNAPSHOT, "sessions": snapshot})
        while True:
            try:
                event = await asyncio.wait_for(queue.get(), timeout=heartbeat_seconds)
            except TimeoutError:
                yield ": ping\n\n"
                continue
            yield sse_event(event)
    finally:
        hub.unsubscribe(queue)


def _session_id_of(item: dict[str, Any]) -> str:
    session = item.get("session", item)
    return str(session.get("id", ""))


def _agent_id_of(item: dict[str, Any]) -> str:
    session = item.get("session", item)
    return str(item.get("agent_id") or session.get("agent_id") or "")