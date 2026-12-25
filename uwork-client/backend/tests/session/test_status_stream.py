"""会话状态推送（设计 §8.17.4）：真实路由 SSE 首帧＋修订号增量语义。"""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from uwork_kernel.api.session_status import build_session_status_router
from uwork_kernel.platform import db
from uwork_kernel.session.status_stream import SessionStatusHub, TerminalStatusNotifier
from uwork_kernel.session.store import ChatStore
from uwork_kernel.turn.store import PendingReplyStore


class FakeOfficial:
    def __init__(self, views: list[dict[str, Any]]) -> None:
        self.views = views
        self.messages: list[dict[str, Any]] = []
        self.status_value = "idle"

    async def list_agents(self) -> list[str]:
        return ["agent-a"]

    async def list_sessions(self, agent_id: str) -> list[dict[str, Any]]:
        assert agent_id == "agent-a"
        return self.views

    async def status(self, agent_id: str, session_id: str) -> dict[str, Any]:
        return {"status": self.status_value}

    async def queue(self, agent_id: str, session_id: str) -> list[dict[str, Any]]:
        return []

    async def history(
        self, agent_id: str, session_id: str, *, before: str | None = None, limit: int = 200
    ) -> dict[str, Any]:
        return {"messages": self.messages, "event_cursor": None, "has_more": False}


class FakeSpaces:
    def __init__(self, archived: list[str] | None = None) -> None:
        self.archived = archived or []

    def list_archived_sessions(self) -> list[dict[str, Any]]:
        return [{"session_id": session_id} for session_id in self.archived]


def _view(
    session_id: str = "session-a",
    *,
    status: str = "idle",
    name: str = "2026-12-07 10:00:00",
    naming_auto: bool = True,
) -> dict[str, Any]:
    return {
        "session_id": session_id,
        "agent_id": "agent-a",
        "status": status,
        "session": {
            "id": session_id,
            "agent_id": "agent-a",
            "updated_at": "2026-12-07 10:00:00",
            "config": {"name": name, "naming": {"auto": naming_auto}},
        },
    }


def _hub(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    official: FakeOfficial,
    spaces: FakeSpaces | None = None,
) -> tuple[SessionStatusHub, Path]:
    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path))
    account_dir = tmp_path / "accounts" / "account"
    db.init_databases(account_dir)
    hub = SessionStatusHub(
        account_id="account",
        db_path=account_dir / "platform.db",
        official=official,
        spaces=spaces or FakeSpaces(),
        interval=0.01,
    )
    return hub, account_dir / "platform.db"


def test_stream_route_sends_snapshot_first(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    hub, _ = _hub(tmp_path, monkeypatch, FakeOfficial([_view()]))
    app = FastAPI()
    app.include_router(build_session_status_router(hub))

    with TestClient(app) as client:
        with client.stream("GET", "/v1/chat/sessions/stream") as response:
            assert response.status_code == 200
            assert response.headers["content-type"].startswith("text/event-stream")
            lines = response.iter_lines()
            assert next(lines) == "event: sessions_snapshot"
            data = next(lines)
            assert data.startswith("data: ")
            assert '"session_id":"session-a"' in data
            assert '"status_revision":1' in data
            assert '"updated_at":"2026-12-07T10:00:00+00:00"' in data
            assert '"phase":"idle"' in data


def test_scan_settles_stale_dispatch_into_failed_phase(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """§8.17.7 装配失败支：受理悬空且官方已写失败终态轮 → 扫描收敛为失败态。"""
    cmid = "11111111-1111-4111-8111-111111111111"
    official = FakeOfficial([_view("session-a")])
    hub, db_path = _hub(tmp_path, monkeypatch, official)
    store = ChatStore(db_path)
    store.put_prepared(
        account_id="account",
        client_message_id=cmid,
        owner_type="session",
        owner_id="session-a",
        payload_json='{"text":"开轮"}',
    )
    store.mark_dispatching(cmid)
    store.persist_session(cmid, "session-a", agent_id="agent-a")
    store.mark_accepted(cmid, queue_item_id="queue-1")
    official.messages = [
        {"id": "m-1", "role": "user", "metadata": {"client_message_id": cmid}},
        {"id": "reply-setup", "role": "assistant", "finished_reason": "error", "metadata": {}},
    ]

    snapshot, _queue = asyncio.run(hub.subscribe())

    assert snapshot[0]["phase"] == "failed"
    assert snapshot[0]["last_terminal_state"] == "failed"
    assert snapshot[0]["unread_position"] == "reply-setup"
    settled = store.get(cmid)
    assert settled is not None
    assert settled.status == "failed"
    assert settled.error_code == "CHAT_DISPATCH_SETUP_FAILED"
    fact = PendingReplyStore(db_path).get("reply-setup")
    assert fact is not None
    assert fact.run_state == "terminal"
    assert fact.close_finished_reason == "error"
    assert fact.billable is False


def test_snapshot_excludes_archived_sessions(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    hub, _ = _hub(
        tmp_path, monkeypatch, FakeOfficial([_view()]), FakeSpaces(["session-a"])
    )

    assert asyncio.run(hub.snapshot()) == []


def test_refresh_emits_status_then_removal_with_monotonic_revisions(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    official = FakeOfficial([_view()])
    hub, db_path = _hub(tmp_path, monkeypatch, official)

    async def scenario() -> None:
        snapshot = await hub.snapshot()
        assert snapshot[0]["phase"] == "idle"
        assert snapshot[0]["status_revision"] == 1
        assert await hub.refresh() == []

        PendingReplyStore(db_path).upsert_started("reply-1", "session-a")
        events = await hub.refresh()
        assert [event["type"] for event in events] == ["session_status"]
        assert events[0]["session"]["phase"] == "running"
        assert events[0]["session"]["status_revision"] == 2

        PendingReplyStore(db_path).transition(
            "reply-1", run_state="terminal", close_finished_reason="completed"
        )
        events = await hub.refresh()
        item = events[0]["session"]
        assert (item["phase"], item["unread_position"], item["last_terminal_state"]) == (
            "idle", "reply-1", "completed",
        )
        assert item["status_revision"] == 3

        official.views.clear()
        events = await hub.refresh()
        assert events == [{
            "type": "session_removed",
            "session_id": "session-a",
            "status_revision": 4,
        }]

    asyncio.run(scenario())


def test_refresh_sends_title_event_without_status_duplicate(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    official = FakeOfficial([_view()])
    hub, db_path = _hub(tmp_path, monkeypatch, official)

    async def scenario() -> None:
        await hub.snapshot()
        official.views[0]["session"]["config"] = {
            "name": "官方自动标题", "naming": {"auto": False},
        }
        events = await hub.refresh()
        assert events == [{
            "type": "session_title_changed",
            "session_id": "session-a",
            "title": "官方自动标题",
            "status_revision": 2,
            "updated_at": "2026-12-07T10:00:00+00:00",
        }]

        PendingReplyStore(db_path).upsert_started("reply-1", "session-a")
        events = await hub.refresh()
        assert [event["type"] for event in events] == ["session_status"]
        assert events[0]["session"]["title"] == "官方自动标题"
        assert events[0]["session"]["status_revision"] == 3

    asyncio.run(scenario())


def test_subscribed_queue_receives_increments_after_snapshot(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    hub, db_path = _hub(tmp_path, monkeypatch, FakeOfficial([_view()]))

    async def scenario() -> None:
        snapshot, queue = await hub.subscribe()
        assert snapshot[0]["phase"] == "idle"
        PendingReplyStore(db_path).upsert_started("reply-1", "session-a")
        await hub.refresh()
        event = await asyncio.wait_for(queue.get(), timeout=1)
        assert event["type"] == "session_status"
        assert event["session"]["phase"] == "running"
        hub.unsubscribe(queue)
        await asyncio.sleep(0.05)

    asyncio.run(scenario())


def test_manual_title_notification_bumps_revision(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    hub, _ = _hub(tmp_path, monkeypatch, FakeOfficial([_view()]))

    async def scenario() -> None:
        await hub.snapshot()
        event = await hub.notify_title("session-a", "手动标题")
        assert event is not None
        assert event["type"] == "session_title_changed"
        assert event["title"] == "手动标题"
        assert event["status_revision"] == 2
        assert await hub.notify_title("session-a", "手动标题") is None

    asyncio.run(scenario())


def _team_view(
    session_id: str,
    leader_session_id: str,
    *,
    status: str = "idle",
) -> dict[str, Any]:
    view = _view(session_id, status=status)
    view["team"] = {
        "team": {"id": "team-1", "session_id": leader_session_id},
        "leader_agent": {"id": "agent-a", "data": {"name": "工作台"}},
        "members": [{
            "agent": {"id": "agent-w", "data": {"name": "成员"}},
            "session_id": "session-member",
        }],
    }
    return view


def test_snapshot_and_refresh_exclude_non_leader_team_sessions(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """非 Leader 成员会话不进状态推送（与侧栏同源过滤），不触发后台终态通知。"""
    official = FakeOfficial([
        _team_view("session-leader", "session-leader"),
        _view("session-plain"),
        _team_view("session-member", "session-leader", status="running"),
    ])
    hub, db_path = _hub(tmp_path, monkeypatch, official)

    async def scenario() -> None:
        snapshot = await hub.snapshot()
        assert [item["session_id"] for item in snapshot] == [
            "session-leader", "session-plain",
        ]

        # 成员轮运行：diff 只推 Leader，不推成员
        PendingReplyStore(db_path).upsert_started("reply-member", "session-member")
        PendingReplyStore(db_path).upsert_started("reply-leader", "session-leader")
        events = await hub.refresh()
        assert [event["session"]["session_id"] for event in events] == ["session-leader"]

        # 成员轮终态：不产生成员 session_status/removed 或终态告知事件
        PendingReplyStore(db_path).transition(
            "reply-member", run_state="terminal", close_finished_reason="completed"
        )
        assert await hub.refresh() == []

        # 订阅首帧与增量队列同样不含成员会话
        snapshot2, queue = await hub.subscribe()
        assert [item["session_id"] for item in snapshot2] == [
            "session-leader", "session-plain",
        ]
        PendingReplyStore(db_path).transition(
            "reply-leader", run_state="terminal", close_finished_reason="completed"
        )
        await hub.refresh()
        event = await asyncio.wait_for(queue.get(), timeout=1)
        assert event["session"]["session_id"] == "session-leader"
        hub.unsubscribe(queue)
        await asyncio.sleep(0.05)

    asyncio.run(scenario())


async def test_terminal_notifier_runs_attached_refresh() -> None:
    """终态落库后的即时刷新以短任务执行，不阻塞调用方。"""
    calls: list[str] = []

    async def refresh() -> None:
        calls.append("refreshed")

    notifier = TerminalStatusNotifier()
    notifier.attach(refresh)
    notifier.notify()
    for _ in range(100):
        if calls:
            break
        await asyncio.sleep(0.01)
    assert calls == ["refreshed"]


async def test_terminal_notifier_stop_cancels_pending_refreshes() -> None:
    """关闭时 stop 取消在途即时刷新任务并尽快返回。"""
    started = asyncio.Event()
    blocked = asyncio.Event()

    async def refresh() -> None:
        started.set()
        await blocked.wait()

    notifier = TerminalStatusNotifier()
    notifier.attach(refresh)
    notifier.notify()
    await started.wait()
    await asyncio.wait_for(notifier.stop(), timeout=1)
    assert notifier._tasks == set()  # type: ignore[attr-defined]
