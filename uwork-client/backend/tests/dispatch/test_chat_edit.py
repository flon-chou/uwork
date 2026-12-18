"""编辑截断重发与崩溃恢复（聊天窗口重设计 Task 15；设计 §9、软件设计 §8.14）。

判据（计划 Task 15 Step 1 红测形状全文保留）：
- 会话编辑锁内串行：同 cmid 完整 edit digest 判重、官方 idle＋队列空、本地无
  活动编辑、拒绝外部托管会话；任一前置失败都在写 dispatch 前拒绝且零截断
  零发送；
- 截断按 ``(created_at, message_id)`` cutoff 降序删除（不用列表下标）；
  AgentState 经公开 ``update_session_state`` 重置（context 仅保留目标之前，
  其余全部默认空）；MessageBus 清 replay log＋active reply registry；
- reconcile 同锁内先 queue 后 history 判重，确认未接收才补齐后单次 ``/chat/``；
- 官方 run lock（TTL 600）未取得/到期：零删除、置 unknown 交显式 reconcile。
"""

from __future__ import annotations

from itertools import count
from pathlib import Path
from typing import Any

import pytest
from agentscope.app.message_bus import MessageBusKeys
from agentscope.app.storage import UserOrigin
from agentscope.message import Msg
from fastapi import FastAPI
from fastapi.testclient import TestClient

from tests.support.schema import create_platform_schema
from uwork_kernel.api.chat import build_chat_router
from uwork_kernel.dispatch.edit import ChatEditRejected, ChatEditService, EditResendCommand
from uwork_kernel.session.contract import ChatSendPayload
from uwork_kernel.session.dispatch_payload import canonical_payload_json
from uwork_kernel.session.locks import SessionEditLocks
from uwork_kernel.session.snapshot import ChatSnapshotService
from uwork_kernel.session.store import ChatStore
from uwork_kernel.turn.store import PendingReplyStore

ACCOUNT = "account-edit"
UUID_CMID = "11111111-1111-4111-8111-111111111111"

_MSG_CLOCK = count(1)


def msg(message_id: str, role: str, text: str) -> dict[str, Any]:
    """官方消息 dict 形状；created_at 用单调序号字符串（服务按字符串序比较）。"""
    return {
        "name": role,
        "id": message_id,
        "role": role,
        "content": [{"type": "text", "text": text}],
        "metadata": {},
        "created_at": f"{next(_MSG_CLOCK):08d}",
    }


class _SessionRow:
    """storage.get_session 投影：本测试只关心 origin（外部托管判定）。"""

    def __init__(self) -> None:
        self.origin: Any = UserOrigin()


class RecordingStorage:
    """官方 StorageBase 替身：list_messages 同官方分页语义（chronological＋has_more）。"""

    def __init__(self, messages: list[dict[str, Any]] | None = None) -> None:
        self.messages = list(messages or [])
        self.deleted: list[str] = []
        self.state: Any = None
        self.state_context_ids: list[str] = []
        self.session_row = _SessionRow()

    async def get_session(self, user_id: str, agent_id: str, session_id: str) -> Any:
        return self.session_row

    async def list_messages(
        self,
        user_id: str,
        session_id: str,
        limit: int = 50,
        before: str | None = None,
        **kwargs: Any,
    ) -> tuple[list[Msg], bool]:
        items = [Msg.model_validate(m) for m in self.messages]
        if before is None:
            page, has_more = items[-limit:], len(items) > limit
        else:
            index = next(i for i, m in enumerate(items) if m.id == before)
            older = items[:index]
            page, has_more = older[-limit:], len(older) > limit
        return page, has_more

    async def delete_message(self, user_id: str, session_id: str, message_id: str) -> bool:
        index = next(
            (i for i, m in enumerate(self.messages) if m["id"] == message_id), None
        )
        if index is None:
            return False
        self.messages.pop(index)
        self.deleted.append(message_id)
        return True

    async def update_session_state(
        self, user_id: str, agent_id: str, session_id: str, state: Any
    ) -> None:
        self.state = state
        self.state_context_ids = [str(m.id) for m in state.context]


class RecordingOfficialClient:
    """官方 session 面替身：status/queue/send_chat 形状与 ASGI 路由一致。"""

    def __init__(
        self,
        *,
        session_id: str = "s-1",
        queue_item_id: str = "q-new",
        workspace_id: str = "uwdraft_x",
        queue_items: list[dict[str, Any]] | None = None,
        status_value: str = "idle",
    ) -> None:
        self.session_id = session_id
        self.queue_item_id = queue_item_id
        self.workspace_id = workspace_id
        self.queue_items = list(queue_items or [])
        self.status_value = status_value
        self.requests: list[dict[str, Any]] = []

    async def locate_session(self, session_id: str) -> dict[str, Any] | None:
        self.requests.append({"path": "/sessions/", "method": "GET"})
        return {"session": {"id": session_id, "agent_id": "agent-1"}, "agent_id": "agent-1"}

    async def list_sessions(self, agent_id: str) -> list[dict[str, Any]]:
        self.requests.append({"path": "/sessions/", "method": "GET"})
        return [{"session": {"id": self.session_id, "agent_id": agent_id}}]

    async def status(self, agent_id: str, session_id: str) -> dict[str, Any]:
        self.requests.append({"path": f"/sessions/{session_id}/status", "method": "GET"})
        return {"status": self.status_value}

    async def queue(self, agent_id: str, session_id: str) -> list[dict[str, Any]]:
        self.requests.append({"path": "/chat/queue", "method": "GET"})
        # 官方 queue item 恒带 id；替身入参允许省略，此处按官方形状补齐。
        return [
            {"id": f"queue-{index}", **item} for index, item in enumerate(self.queue_items)
        ]

    async def history(
        self, agent_id: str, session_id: str, *, before: str | None = None, limit: int = 200
    ) -> dict[str, Any]:
        self.requests.append({"path": f"/sessions/{session_id}/messages", "method": "GET"})
        return {"messages": [], "event_cursor": None, "has_more": False}

    async def send_chat(
        self, agent_id: str, session_id: str, message: dict[str, Any]
    ) -> dict[str, Any]:
        self.requests.append(
            {
                "path": "/chat/",
                "method": "POST",
                "agent_id": agent_id,
                "session_id": session_id,
                "input": message,
            }
        )
        return {"status": "queued", "session_id": session_id, "queue_item_id": self.queue_item_id}


class RecordingMessageBus:
    """MessageBus 替身：键统一还原为 session_id 记录，锁定清理语义而非字面键名。"""

    def __init__(self) -> None:
        self.trimmed: list[tuple[str, str | None]] = []
        self.dropped: list[str] = []
        self.dropped_namespaces: list[str] = []

    async def log_trim(self, key: str, before_id: str | None = None) -> None:
        self.trimmed.append((_session_of_key(key), before_id))

    async def registry_del(self, namespace: str, field: str) -> None:
        if namespace == MessageBusKeys.chat_active_reply_registry():
            self.dropped.append(field)

    async def registry_drop(self, namespace: str) -> None:
        # checkpoint 等按 session 键控的 namespace 整体清理，不并入 dropped 断言。
        self.dropped_namespaces.append(namespace)


class _LeaseHandle:
    def __init__(self, acquired: bool, expire_after_checks: int | None = None) -> None:
        self.acquired = acquired
        self._expire_after_checks = expire_after_checks
        self._checks = 0

    def expired(self) -> bool:
        # expire_after_checks=N：第 N+1 次 expired() 起视为中途到期（复审 P2-3 租约中途到期路径）
        if self._expire_after_checks is None:
            return False
        self._checks += 1
        return self._checks > self._expire_after_checks

    async def release(self) -> None:
        return None


class RecordingOfficialLocks:
    """官方 run lock 替身：记录每次 acquire 的 TTL；acquired 控制租约成败。

    expire_after_checks 模拟租约取得后中途到期（复审 P2-3 路径覆盖）。
    """

    def __init__(self, acquired: bool = True, expire_after_checks: int | None = None) -> None:
        self._acquired = acquired
        self._expire_after_checks = expire_after_checks
        self.ttls: list[int] = []

    async def acquire(self, session_id: str, *, ttl_secs: int = 600) -> _LeaseHandle:
        self.ttls.append(ttl_secs)
        return _LeaseHandle(self._acquired, self._expire_after_checks)


def _session_of_key(key: str) -> str:
    return key.rsplit(":", 1)[-1]


def seed_partial_dispatch(
    db_path: Path,
    command: EditResendCommand,
    target_created_at: str | None = None,
    anchor_message_id: str | None = None,
    status: str = "dispatching",
) -> None:
    """以 ChatStore 直写 edit_resend dispatch（截断进度由入参模拟，不走生产编辑服务）。"""
    store = ChatStore(db_path)
    record, _ = store.put_prepared(
        account_id=ACCOUNT,
        client_message_id=command.client_message_id,
        owner_type="session",
        owner_id=command.session_id,
        payload_json=canonical_payload_json(command.payload.model_dump_json()),
        operation="edit_resend",
        target_message_id=command.target_message_id,
        target_created_at=target_created_at,
        anchor_message_id=anchor_message_id,
    )
    if status == "dispatching":
        store.mark_dispatching(record.client_message_id)
    elif status == "accepted":
        store.mark_dispatching(record.client_message_id)
        store.mark_accepted(record.client_message_id, queue_item_id="seed-queue")


async def test_edit_resend_truncates_after_target_and_sends_once(tmp_path: Path) -> None:
    create_platform_schema(tmp_path / "platform.db")
    storage = RecordingStorage(messages=[
        msg("u1", "user", "问题一"),
        msg("a1", "assistant", "回答一"),
        msg("u2", "user", "问题二"),
        msg("a2", "assistant", "回答二"),
    ])
    official = RecordingOfficialClient(
        session_id="s-1", queue_item_id="q-new", workspace_id="uwdraft_x",
    )
    bus = RecordingMessageBus()
    service = ChatEditService(
        account_id=ACCOUNT,
        db_path=tmp_path / "platform.db",
        storage=storage,
        official=official,
        bus=bus,
    )

    result = await service.edit_and_resend(EditResendCommand(
        client_message_id="11111111-1111-4111-8111-111111111111",
        session_id="s-1",
        target_message_id="u2",
        payload=ChatSendPayload(text="改写后的问题", model_id="m-1"),
    ))

    assert result.status == "accepted"
    assert storage.deleted == ["a2", "u2"]
    assert storage.state_context_ids == ["u1", "a1"]
    assert storage.state.summary == ""
    assert storage.state.reply_context.cur_iter == 0
    assert storage.state.tool_context.read_file_cache == []
    assert storage.state.tasks_context.tasks == []
    assert storage.state.middle_context == {}
    assert bus.trimmed == [("s-1", None)]
    assert bus.dropped == ["s-1"]
    sent_once = [r for r in official.requests if r["method"] == "POST" and r["path"] == "/chat/"]
    assert len(sent_once) == 1
    assert result.queue_item_id == "q-new"
    # 官方 /chat/ metadata 只带三键（红线：不带正文/路径/reply_id）
    sent = next(r for r in official.requests if r["path"] == "/chat/")
    assert sent["input"]["metadata"] == {
        "client_message_id": UUID_CMID,
        "operation": "edit_resend",
        "target_message_id": "u2",
    }


async def test_edit_allows_stale_parked_without_unresolved_round(tmp_path: Path) -> None:
    """失败轮残留官方停驻态（本地无未收尾轮）允许编辑，重建状态自愈。"""
    create_platform_schema(tmp_path / "platform.db")
    storage = RecordingStorage(messages=[
        msg("u1", "user", "问题一"),
        msg("a1", "assistant", "回答一"),
        msg("u2", "user", "问题二"),
        msg("a2", "assistant", "回答二"),
    ])
    official = RecordingOfficialClient(
        session_id="s-1", queue_item_id="q-new", workspace_id="uwdraft_x",
        status_value="awaiting_permission",
    )
    service = ChatEditService(
        account_id=ACCOUNT,
        db_path=tmp_path / "platform.db",
        storage=storage,
        official=official,
        bus=RecordingMessageBus(),
    )

    result = await service.edit_and_resend(EditResendCommand(
        client_message_id=UUID_CMID,
        session_id="s-1",
        target_message_id="u2",
        payload=ChatSendPayload(text="改写后的问题", model_id="m-1"),
    ))

    assert result.status == "accepted"
    sent = [r for r in official.requests if r["path"] == "/chat/"]
    assert len(sent) == 1


async def test_edit_parked_with_unresolved_round_is_blocked(tmp_path: Path) -> None:
    """真实 HITL 挂起（本地非终态 pending）仍拒绝编辑且零截断。"""
    create_platform_schema(tmp_path / "platform.db")
    pending = PendingReplyStore(tmp_path / "platform.db")
    pending.upsert_started("reply-live", "s-1", billable=False, batch_state="no")
    pending.transition("reply-live", run_state="awaiting_permission")
    storage = RecordingStorage(messages=[
        msg("u1", "user", "问题一"),
        msg("a1", "assistant", "回答一"),
    ])
    official = RecordingOfficialClient(
        session_id="s-1", queue_item_id="q-new", workspace_id="uwdraft_x",
        status_value="awaiting_permission",
    )
    service = ChatEditService(
        account_id=ACCOUNT,
        db_path=tmp_path / "platform.db",
        storage=storage,
        official=official,
        bus=RecordingMessageBus(),
    )

    with pytest.raises(ChatEditRejected):
        await service.edit_and_resend(EditResendCommand(
            client_message_id=UUID_CMID,
            session_id="s-1",
            target_message_id="u1",
            payload=ChatSendPayload(text="改写后的问题", model_id="m-1"),
        ))
    assert storage.deleted == []
    assert not any(r["path"] == "/chat/" for r in official.requests)


async def test_edit_reconcile_finishes_partial_truncate_without_resend(tmp_path: Path) -> None:
    create_platform_schema(tmp_path / "platform.db")
    storage = RecordingStorage(messages=[
        msg("u1", "user", "问题一"),
        msg("a1", "assistant", "回答一"),
        msg("u2", "user", "问题二"),
        msg("a2", "assistant", "回答二"),
    ])
    official = RecordingOfficialClient(
        session_id="s-1", queue_item_id="q-new", workspace_id="uwdraft_x",
    )
    service = ChatEditService(
        account_id=ACCOUNT,
        db_path=tmp_path / "platform.db",
        storage=storage,
        official=official,
    )
    command = EditResendCommand(
        client_message_id="11111111-1111-4111-8111-111111111111",
        session_id="s-1",
        target_message_id="u2",
        payload=ChatSendPayload(text="改写后的问题", model_id="m-1"),
    )
    seed_partial_dispatch(tmp_path / "platform.db", command)

    first = await service.reconcile(command.client_message_id)
    second = await service.reconcile(command.client_message_id)

    assert first.status == "accepted"
    assert second.status == "accepted"
    sent_once = [r for r in official.requests if r["method"] == "POST" and r["path"] == "/chat/"]
    assert len(sent_once) == 1


async def test_first_message_edit_recovers_after_target_deleted(tmp_path: Path) -> None:
    create_platform_schema(tmp_path / "platform.db")
    target = msg("u1", "user", "首条")
    storage = RecordingStorage(messages=[msg("a1", "assistant", "旧回答")])
    official = RecordingOfficialClient(
        session_id="s-1", queue_item_id="q-new", workspace_id="uwdraft_x",
    )
    service = ChatEditService(
        account_id=ACCOUNT, db_path=tmp_path / "platform.db",
        storage=storage, official=official,
    )
    command = EditResendCommand(
        client_message_id="11111111-1111-4111-8111-111111111111",
        session_id="s-1", target_message_id="u1",
        payload=ChatSendPayload(text="改写首条", model_id="m-1"),
    )
    seed_partial_dispatch(
        tmp_path / "platform.db", command,
        target_created_at=target["created_at"], anchor_message_id=None,
    )

    result = await service.reconcile(command.client_message_id)

    assert result.status == "accepted"
    assert storage.deleted == ["a1"]
    sent_once = [r for r in official.requests if r["method"] == "POST" and r["path"] == "/chat/"]
    assert len(sent_once) == 1


async def test_edit_reconcile_checks_queue_before_resend(tmp_path: Path) -> None:
    create_platform_schema(tmp_path / "platform.db")
    storage = RecordingStorage(messages=[])
    official = RecordingOfficialClient(
        session_id="s-1", queue_item_id="q-new", workspace_id="uwdraft_x",
        queue_items=[{"input": {"metadata": {"client_message_id": "cm-queued"}}}],
    )
    service = ChatEditService(
        account_id=ACCOUNT, db_path=tmp_path / "platform.db",
        storage=storage, official=official,
    )
    command = EditResendCommand(
        client_message_id="cm-queued", session_id="s-1", target_message_id="u1",
        payload=ChatSendPayload(text="改写", model_id="m-1"),
    )
    seed_partial_dispatch(tmp_path / "platform.db", command)

    result = await service.reconcile(command.client_message_id)

    assert result.status == "accepted"
    assert not [r for r in official.requests if r["method"] == "POST" and r["path"] == "/chat/"]


async def test_edit_rejects_non_user_target_before_truncate(tmp_path: Path) -> None:
    create_platform_schema(tmp_path / "platform.db")
    storage = RecordingStorage(messages=[msg("a1", "assistant", "不能编辑")])
    official = RecordingOfficialClient(session_id="s-1", workspace_id="uwdraft_x")
    service = ChatEditService(
        account_id=ACCOUNT, db_path=tmp_path / "platform.db",
        storage=storage, official=official,
    )

    with pytest.raises(ChatEditRejected):
        await service.edit_and_resend(EditResendCommand(
            client_message_id="cm-invalid", session_id="s-1", target_message_id="a1",
            payload=ChatSendPayload(text="改写", model_id="m-1"),
        ))

    assert storage.deleted == []
    assert not [r for r in official.requests if r["method"] == "POST" and r["path"] == "/chat/"]


async def test_edit_rejects_queued_message_before_truncate(tmp_path: Path) -> None:
    create_platform_schema(tmp_path / "platform.db")
    storage = RecordingStorage(messages=[msg("u1", "user", "旧问题")])
    official = RecordingOfficialClient(
        session_id="s-1", workspace_id="uwdraft_x",
        queue_items=[{"input": {"metadata": {"client_message_id": "cm-old"}}}],
    )
    service = ChatEditService(
        account_id=ACCOUNT, db_path=tmp_path / "platform.db",
        storage=storage, official=official,
    )

    with pytest.raises(ChatEditRejected):
        await service.edit_and_resend(EditResendCommand(
            client_message_id="cm-new", session_id="s-1", target_message_id="u1",
            payload=ChatSendPayload(text="改写", model_id="m-1"),
        ))

    assert storage.deleted == []
    assert not [r for r in official.requests if r["method"] == "POST" and r["path"] == "/chat/"]


async def test_edit_digest_binds_target_and_rejects_reuse(tmp_path: Path) -> None:
    create_platform_schema(tmp_path / "platform.db")
    storage = RecordingStorage(messages=[
        msg("u1", "user", "问题一"), msg("u2", "user", "问题二"),
    ])
    official = RecordingOfficialClient(session_id="s-1", workspace_id="uwdraft_x")
    service = ChatEditService(
        account_id=ACCOUNT, db_path=tmp_path / "platform.db",
        storage=storage, official=official,
    )
    original = EditResendCommand(
        client_message_id="cm-reused", session_id="s-1", target_message_id="u1",
        payload=ChatSendPayload(text="相同内容", model_id="m-1"),
    )
    seed_partial_dispatch(tmp_path / "platform.db", original, status="accepted")

    with pytest.raises(ChatEditRejected) as exc_info:
        await service.edit_and_resend(original.model_copy(update={"target_message_id": "u2"}))
    assert exc_info.value.code == "CHAT_DISPATCH_CONFLICT"  # 复审 P2-3：拒绝分支错误码锁定

    assert storage.deleted == []
    assert not [r for r in official.requests if r["method"] == "POST" and r["path"] == "/chat/"]


async def test_edit_run_lock_timeout_keeps_history_and_marks_unknown(
    tmp_path: Path,
) -> None:
    create_platform_schema(tmp_path / "platform.db")
    storage = RecordingStorage(messages=[msg("u1", "user", "旧问题")])
    official = RecordingOfficialClient(session_id="s-1", workspace_id="uwdraft_x")
    locks = RecordingOfficialLocks(acquired=False)
    service = ChatEditService(
        account_id=ACCOUNT, db_path=tmp_path / "platform.db",
        storage=storage, official=official, run_locks=locks,
    )

    result = await service.edit_and_resend(EditResendCommand(
        client_message_id="cm-lock-timeout", session_id="s-1", target_message_id="u1",
        payload=ChatSendPayload(text="改写", model_id="m-1"),
    ))

    assert result.status == "unknown"
    assert locks.ttls == [600]
    assert storage.deleted == []
    assert not [r for r in official.requests if r["method"] == "POST" and r["path"] == "/chat/"]


async def test_edit_lease_expiring_midway_keeps_history_and_marks_unknown(
    tmp_path: Path,
) -> None:
    """租约取得后中途到期：删除循环首删即中止、历史零删除、dispatch 置 unknown（复审 P2-3）。"""
    create_platform_schema(tmp_path / "platform.db")
    storage = RecordingStorage(messages=[
        msg("u1", "user", "旧问题"), msg("u2", "assistant", "旧回答"),
    ])
    official = RecordingOfficialClient(session_id="s-1", workspace_id="uwdraft_x")
    locks = RecordingOfficialLocks(acquired=True, expire_after_checks=0)  # 首次 expired() 即到期
    service = ChatEditService(
        account_id=ACCOUNT, db_path=tmp_path / "platform.db",
        storage=storage, official=official, run_locks=locks,
    )

    result = await service.edit_and_resend(EditResendCommand(
        client_message_id="cm-lease-expired", session_id="s-1", target_message_id="u1",
        payload=ChatSendPayload(text="改写", model_id="m-1"),
    ))

    assert result.status == "unknown"
    assert locks.ttls == [600]
    assert storage.deleted == []  # 中途到期零删除（历史保留）
    assert not [r for r in official.requests if r["method"] == "POST" and r["path"] == "/chat/"]


async def test_reconcile_requires_known_dispatch(tmp_path: Path) -> None:
    create_platform_schema(tmp_path / "platform.db")
    service = ChatEditService(
        account_id=ACCOUNT, db_path=tmp_path / "platform.db",
        storage=RecordingStorage(), official=RecordingOfficialClient(),
    )
    with pytest.raises(LookupError):
        await service.reconcile("ghost-cmid")


async def test_snapshot_barrier_reconciles_then_returns_stable_view(tmp_path: Path) -> None:
    create_platform_schema(tmp_path / "platform.db")
    db = tmp_path / "platform.db"
    official = RecordingOfficialClient(
        session_id="s-1", queue_item_id="q-new", workspace_id="uwdraft_x",
    )
    locks = SessionEditLocks()
    edits = ChatEditService(
        account_id=ACCOUNT, db_path=db, storage=RecordingStorage(), official=official, locks=locks,
    )
    snapshot = ChatSnapshotService(
        account_id=ACCOUNT, db_path=db, official=official, locks=locks, edits=edits,
    )
    command = EditResendCommand(
        client_message_id="cm-queued", session_id="s-1", target_message_id="u1",
        payload=ChatSendPayload(text="改写", model_id="m-1"),
    )
    seed_partial_dispatch(db, command, target_created_at="00000001")
    # queue 判重命中：reconcile 置 accepted，快照屏障放行稳定视图。
    official.queue_items = [{"input": {"metadata": {"client_message_id": "cm-queued"}}}]
    view = await snapshot.snapshot("s-1")
    assert view["editing"] is False and view["active_edit"] is None

    # 官方不可达/无法定位：快照保持 editing＋active_edit，不返回部分历史。
    seed_partial_dispatch(db, command.model_copy(update={"client_message_id": "cm-stuck"}))
    stuck = await snapshot.snapshot("s-1")
    assert stuck["editing"] is True
    assert stuck["active_edit"]["client_message_id"] == "cm-stuck"


def test_router_edit_and_resend_boundary(tmp_path: Path) -> None:
    create_platform_schema(tmp_path / "platform.db")
    official = RecordingOfficialClient(
        queue_items=[{"input": {"metadata": {"client_message_id": "cm-old"}}}],
    )
    app = FastAPI()
    app.include_router(
        build_chat_router(
            account_id=ACCOUNT,
            db_path=tmp_path / "platform.db",
            official=official,
            spaces=None,
            models=object(),
        )
    )
    client = TestClient(app)
    path = "/v1/chat/{session_id}/messages/{message_id}/edit-and-resend"
    assert "post" in client.get("/openapi.json").json()["paths"][path]
    base = "/v1/chat/s-1/messages/u1/edit-and-resend"
    body = {
        "client_message_id": UUID_CMID,
        "session_id": "s-1",
        "target_message_id": "u1",
        "payload": {"text": "改写", "model_id": "m-1"},
    }
    assert client.post(base, json={}).status_code == 422
    assert client.post(base, json={**body, "client_message_id": "not-a-uuid"}).status_code == 422
    assert client.post("/v1/chat/s-1/messages/other/edit-and-resend", json=body).status_code == 422
    response = client.post(base, json=body)
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "CHAT_EDIT_CONFLICT"
    # 前置拒绝零副作用：无 /chat/ 外呼
    assert not [r for r in official.requests if r["path"] == "/chat/"]
