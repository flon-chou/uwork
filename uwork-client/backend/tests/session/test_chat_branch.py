"""消息级分支任务（US-CLI-215；§8.14.1）。

判据：
- 仅完成且含模型正文的助手回复、仅用户普通会话、来源无 pending 派发可分支；
- 拷贝截至目标的官方消息与空运行态 AgentState；来源零修改；配置/权限档/知识库照搬；
- 空间沿用（自定义共享 / 默认新建同根默认空间）；不复制磁盘文件；
- 历史附件复制登记/引用并改写块 ID，源附件不复制；继承轮终态时间/耗时只读；
- 幂等重放返回既有新会话；失败清理新会话与本地关联；错误码与路由映射。
"""

from __future__ import annotations

import uuid
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from agentscope.message import Msg
from fastapi import FastAPI
from fastapi.testclient import TestClient

from uwork_kernel.attachment.store import AttachmentStore
from uwork_kernel.dispatch.branch import (
    CHAT_BRANCH_CONFLICT,
    CHAT_BRANCH_TARGET_INVALID,
    BranchCommand,
    ChatBranchRejected,
    ChatBranchService,
)
from uwork_kernel.hitl.mode import PermissionModeApplyError
from uwork_kernel.platform.db import init_databases, tx_db
from uwork_kernel.session.branch_store import BranchStore
from uwork_kernel.session.locks import SessionEditLocks
from uwork_kernel.session.snapshot import ChatSnapshotService
from uwork_kernel.session.store import ChatStore
from uwork_kernel.space.manager import SpaceWorkspaceManager
from uwork_kernel.turn.store import PendingReplyStore

ACCOUNT = "account-branch"
ACCOUNT_KEY = "qz4m2xk7ab3c"
AGENT = "agent-1"
SRC = "s-src"
NEW = "s-new-1"
BRANCH_ID = "33333333-3333-4333-8333-333333333333"
CMID1 = "11111111-1111-4111-8111-111111111111"
CMID2 = "22222222-2222-4222-8222-222222222222"
CMID3 = "44444444-4444-4444-8444-444444444444"


def _account_dir(tmp_path: Path) -> Path:
    account_dir = tmp_path / ACCOUNT_KEY
    init_databases(account_dir)
    return account_dir


def _db(tmp_path: Path) -> Path:
    return _account_dir(tmp_path) / "platform.db"


def _source_view(*, mode: str | None = "bypass") -> dict[str, Any]:
    state: dict[str, Any] = {}
    if mode is not None:
        state["permission_context"] = {"mode": mode}
    return {
        "session": {
            "id": SRC,
            "agent_id": AGENT,
            "config": {
                "name": "项目调研",
                "naming": {"auto": False},
                "workspace_id": "uwdraft_src",
                "chat_model_config": {
                    "type": "uwork_gateway",
                    "credential_id": "cred-1",
                    "model": "qwen-max",
                    "parameters": {"temperature": 0.2},
                },
                "fallback_chat_model_config": {
                    "type": "uwork_gateway",
                    "credential_id": "cred-1",
                    "model": "qwen-flash",
                    "parameters": {},
                },
                "knowledge_config": {"knowledge_base_ids": ["kb-1"]},
            },
            "state": state,
        },
        "agent_id": AGENT,
        "is_running": False,
        "status": "idle",
    }


def _seed_binding(
    tmp_path: Path, *, default_space: bool = False
) -> tuple[str, str]:
    db = _db(tmp_path)
    space_id = "sp-default" if default_space else "sp-normal"
    now = "2026-12-28T00:00:00+00:00"
    with tx_db(db) as conn:
        conn.execute(
            "INSERT INTO business_space"
            " (id, owner_type, owner_id, name, kind, default_session_id, status,"
            "  folder_limit, created_at, updated_at)"
            " VALUES (?, 'account', ?, ?, ?, ?, 'active', 16, ?, ?)",
            (
                space_id,
                ACCOUNT,
                "202612280000-0" if default_space else "工作空间",
                "default" if default_space else "normal",
                SRC if default_space else None,
                now,
                now,
            ),
        )
        if default_space:
            conn.execute(
                "INSERT INTO business_space_folder"
                " (id, space_id, path, real_path, alias, mode, is_primary, device_id,"
                "  added_at) VALUES ('fld-src', ?, '/tmp/src', '/tmp/src', NULL,"
                " 'readwrite', 1, 'dev-1', ?)",
                (space_id, now),
            )
        conn.execute(
            "INSERT INTO business_space_session"
            " (session_id, workspace_id, space_id, execution_root, device_id, created_at)"
            " VALUES (?, 'uwdraft_src', ?, '/tmp/src-root', 'dev-1', ?)",
            (SRC, space_id, now),
        )
    return space_id, "/tmp/src-root"


def _message(
    message_id: str,
    role: str,
    blocks: list[dict[str, Any]],
    *,
    created_at: str,
    metadata: dict[str, Any] | None = None,
    finished_reason: str | None = None,
) -> Msg:
    payload: dict[str, Any] = {
        "name": role,
        "id": message_id,
        "role": role,
        "content": blocks,
        "metadata": metadata or {},
        "created_at": created_at,
    }
    if finished_reason is not None:
        payload["finished_reason"] = finished_reason
    return Msg.model_validate(payload)


def _text(text: str, block_id: str | None = None) -> dict[str, Any]:
    block: dict[str, Any] = {"type": "text", "text": text}
    if block_id is not None:
        block["id"] = block_id
    return block


def _source_messages(att1: str | None = None, att2: str | None = None) -> list[Msg]:
    user2_blocks = [_text("第二问", "block_2")]
    if att1 is not None:
        user2_blocks.append(
            _text(f"[附件] doc.txt（attachment_id={att1}，text/plain，3 字节）", f"attref_{att1}")
        )
    user3_blocks = [_text("第三问", "block_3")]
    if att2 is not None:
        user3_blocks.append(
            _text(f"[附件] later.txt（attachment_id={att2}，text/plain，6 字节）", f"attref_{att2}")
        )
    return [
        _message("u1", "user", [_text("第一问", "block_1")],
                 created_at="0001", metadata={"client_message_id": CMID1}),
        _message("a1", "assistant", [_text("答一")],
                 created_at="0002", finished_reason="completed"),
        _message("u2", "user", user2_blocks,
                 created_at="0003", metadata={"client_message_id": CMID2}),
        _message("a2", "assistant", [_text("答二")],
                 created_at="0004", finished_reason="completed"),
        _message("u3", "user", user3_blocks,
                 created_at="0005", metadata={"client_message_id": CMID3}),
        _message("a3", "assistant", [_text("答三")],
                 created_at="0006", finished_reason="completed"),
    ]


class MemoryStorage:
    """官方存储替身：分页读全序、按 (session, msg_id) upsert 与状态写回。"""

    def __init__(self, messages: list[Msg], *, origin_type: str = "user") -> None:
        self.messages: dict[str, list[Msg]] = {SRC: list(messages)}
        self.states: dict[str, Any] = {}
        self._origin_type = origin_type

    async def get_session(self, user_id: str, agent_id: str, session_id: str) -> Any:
        return SimpleNamespace(origin=SimpleNamespace(type=self._origin_type))

    async def list_messages(
        self,
        user_id: str,
        session_id: str,
        limit: int = 50,
        before: str | None = None,
        **kwargs: Any,
    ) -> tuple[list[Msg], bool]:
        items = self.messages.get(session_id, [])
        if before is None:
            page, has_more = items[-limit:], len(items) > limit
        else:
            index = next(i for i, m in enumerate(items) if m.id == before)
            older = items[:index]
            page, has_more = older[-limit:], len(older) > limit
        return page, has_more

    async def upsert_message(self, user_id: str, session_id: str, msg: Msg) -> None:
        items = self.messages.setdefault(session_id, [])
        index = next((i for i, m in enumerate(items) if m.id == msg.id), None)
        if index is None:
            items.append(msg)
        else:
            items[index] = msg

    async def update_session_state(
        self, user_id: str, agent_id: str, session_id: str, state: Any
    ) -> None:
        self.states[session_id] = state


class StubOfficial:
    """官方会话面替身：创建/权限/删除/快照读面（支持新会话）。"""

    def __init__(self, *, view: dict[str, Any] | None = None) -> None:
        self.view = view or _source_view()
        self.new_view: dict[str, Any] | None = None
        self.created: list[dict[str, Any]] = []
        self.permissions: list[tuple[str, str, str]] = []
        self.deleted: list[tuple[str, str]] = []
        self.fail_permission = False
        self.history_messages: dict[str, list[dict[str, Any]]] = {}

    async def locate_session(self, session_id: str) -> dict[str, Any] | None:
        if session_id == SRC:
            return self.view
        if self.new_view is not None and str(self.new_view["session"]["id"]) == session_id:
            return self.new_view
        return None

    async def list_sessions(self, agent_id: str) -> list[dict[str, Any]]:
        views = [self.view]
        if self.new_view is not None:
            views.append(self.new_view)
        return views

    async def create_session(self, agent_id: str, **kwargs: Any) -> str:
        self.created.append({"agent_id": agent_id, **kwargs})
        self.new_view = {
            "session": {
                "id": NEW,
                "agent_id": agent_id,
                "config": {
                    "name": kwargs.get("name", ""),
                    "naming": {"auto": False},
                    "workspace_id": kwargs.get("workspace_id", ""),
                    "chat_model_config": kwargs.get("chat_model_config"),
                    "knowledge_config": kwargs.get("knowledge_config"),
                },
                "state": {"permission_context": {"mode": "accept_edits"}},
            },
            "agent_id": agent_id,
            "is_running": False,
            "status": "idle",
        }
        return NEW

    async def update_session_permission(
        self, agent_id: str, session_id: str, mode: str
    ) -> None:
        if self.fail_permission:
            raise RuntimeError("permission patch failed")
        self.permissions.append((agent_id, session_id, mode))

    async def delete_session(self, agent_id: str, session_id: str) -> None:
        self.deleted.append((agent_id, session_id))

    async def history(
        self, agent_id: str, session_id: str, *, before: str | None = None, limit: int = 200
    ) -> dict[str, Any]:
        items = self.history_messages.get(session_id, [])
        return {"messages": items[-limit:], "event_cursor": f"cursor-{len(items)}",
                "has_more": len(items) > limit}

    async def status(self, agent_id: str, session_id: str) -> dict[str, Any]:
        return {"session_id": session_id, "status": "idle"}

    async def interrupt(self, agent_id: str, session_id: str) -> None:
        return None


def _seed_pending(
    tmp_path: Path, reply_id: str, *, terminal_at: str, worked_ms: int
) -> None:
    store = PendingReplyStore(_db(tmp_path))
    store.upsert_started(
        reply_id, SRC, billable=False, batch_state="no", admission_status="accepted"
    )
    store.transition(
        reply_id,
        run_state="terminal",
        close_finished_reason="completed",
        stop_reason="completed",
    )
    with tx_db(_db(tmp_path)) as conn:
        conn.execute(
            "UPDATE business_pending_reply SET terminal_at=?, worked_ms=?"
            " WHERE reply_id=?",
            (terminal_at, worked_ms, reply_id),
        )


def _register_source_attachments(
    tmp_path: Path, messages: list[Msg]
) -> tuple[str, str]:
    store = AttachmentStore(_db(tmp_path))
    file1 = tmp_path / "doc.txt"
    file1.write_bytes(b"doc")
    file2 = tmp_path / "later.txt"
    file2.write_bytes(b"later!")
    att1, _ = store.register(
        ACCOUNT, "session", SRC,
        real_path=str(file1.resolve()), device_id="dev-1",
        file_identity="doc-1", name="doc.txt", size=3, mime="text/plain",
        status="attached",
    )
    att2, _ = store.register(
        ACCOUNT, "session", SRC,
        real_path=str(file2.resolve()), device_id="dev-1",
        file_identity="doc-2", name="later.txt", size=6, mime="text/plain",
        status="attached",
    )
    user2 = next(m for m in messages if m.id == "u2")
    for block in user2.content:
        if str(block.id).startswith("attref_"):
            store.add_ref(
                ACCOUNT, att1.attachment_id,
                source_message_id="u2", source_block_id=str(block.id),
                client_message_id=CMID2,
            )
    user3 = next(m for m in messages if m.id == "u3")
    for block in user3.content:
        if str(block.id).startswith("attref_"):
            store.add_ref(
                ACCOUNT, att2.attachment_id,
                source_message_id="u3", source_block_id=str(block.id),
                client_message_id=CMID3,
            )
    return att1.attachment_id, att2.attachment_id


def _service(
    tmp_path: Path, storage: MemoryStorage, official: StubOfficial
) -> ChatBranchService:
    return ChatBranchService(
        account_id=ACCOUNT,
        db_path=_db(tmp_path),
        storage=storage,
        official=official,
        spaces=SpaceWorkspaceManager(_account_dir(tmp_path)),
        locks=SessionEditLocks(),
    )


async def test_branch_copies_history_config_attachments_and_inherited_rounds(
    tmp_path: Path,
) -> None:
    _seed_binding(tmp_path)
    messages = _source_messages()
    att1, att2 = _register_source_attachments(tmp_path, messages)
    messages = _source_messages(att1, att2)
    _seed_pending(tmp_path, "a1", terminal_at="2026-12-28T01:00:00+00:00", worked_ms=1200)
    _seed_pending(tmp_path, "a2", terminal_at="2026-12-28T02:00:00+00:00", worked_ms=2400)
    _seed_pending(tmp_path, "a3", terminal_at="2026-12-28T03:00:00+00:00", worked_ms=3600)
    storage = MemoryStorage(messages)
    official = StubOfficial()
    result = await _service(tmp_path, storage, official).branch(
        BranchCommand(branch_request_id=BRANCH_ID, session_id=SRC, message_id="a2")
    )
    assert result == {"session_id": NEW, "agent_id": AGENT, "title": "项目调研（分支）"}

    created = official.created[0]
    assert created["workspace_id"].startswith("uwdraft_")
    assert created["name"] == "项目调研（分支）"
    assert created["chat_model_config"]["model"] == "qwen-max"
    assert created["fallback_chat_model_config"]["model"] == "qwen-flash"
    assert created["knowledge_config"] == {"knowledge_base_ids": ["kb-1"]}
    assert official.permissions == [(AGENT, NEW, "bypass")]

    copied = storage.messages[NEW]
    assert [m.id for m in copied] == ["u1", "a1", "u2", "a2"]
    state = storage.states[NEW]
    assert state.session_id == NEW
    assert [m.id for m in state.context] == ["u1", "a1", "u2", "a2"]
    assert state.summary == ""

    new_attachments = AttachmentStore(_db(tmp_path)).list_by_owner(
        ACCOUNT, "session", NEW
    )
    assert len(new_attachments) == 1
    cloned = new_attachments[0]
    assert cloned.attachment_id != att1
    assert cloned.name == "doc.txt" and cloned.real_path.endswith("doc.txt")
    user2 = next(m for m in copied if m.id == "u2")
    new_att_block = next(b for b in user2.content if str(b.id).startswith("attref_"))
    assert str(new_att_block.id) == f"attref_{cloned.attachment_id}"
    assert f"attachment_id={cloned.attachment_id}" in str(new_att_block.text)
    assert att1 not in str(new_att_block.text)
    refs = AttachmentStore(_db(tmp_path)).list_refs(cloned.attachment_id)
    assert refs == [("u2", f"attref_{cloned.attachment_id}", CMID2)]
    assert att2 not in [a.attachment_id for a in new_attachments]
    source_attachments = AttachmentStore(_db(tmp_path)).list_by_owner(
        ACCOUNT, "session", SRC
    )
    assert {a.attachment_id for a in source_attachments} == {att1, att2}
    source_user2 = next(m for m in storage.messages[SRC] if m.id == "u2")
    assert any(str(b.id) == f"attref_{att1}" for b in source_user2.content)

    with tx_db(_db(tmp_path)) as conn:
        row = conn.execute(
            "SELECT space_id, execution_root FROM business_space_session"
            " WHERE session_id=?",
            (NEW,),
        ).fetchone()
    assert row == ("sp-normal", "/tmp/src-root")
    assert BranchStore(_db(tmp_path)).origin_of(NEW) == {
        "source_session_id": SRC,
        "source_agent_id": AGENT,
        "source_message_id": "a2",
        "source_title": "项目调研",
    }

    official.history_messages = {
        NEW: [m.model_dump(mode="json") for m in copied]
    }
    snapshot_service = ChatSnapshotService(
        account_id=ACCOUNT,
        db_path=_db(tmp_path),
        official=official,
        locks=SessionEditLocks(),
    )
    snapshot = await snapshot_service.snapshot(NEW)
    assert snapshot["branch_origin"] == BranchStore(_db(tmp_path)).origin_of(NEW)
    rounds = {r["reply_id"]: r for r in snapshot["rounds"]}
    assert rounds["a1"]["terminal_at"] == "2026-12-28T01:00:00+00:00"
    assert rounds["a1"]["worked_ms"] == 1200
    assert rounds["a1"]["run_state"] == "terminal" and rounds["a1"]["monitor"] is None
    assert rounds["a2"]["worked_ms"] == 2400
    assert "a3" not in rounds
    page = await snapshot_service.history(NEW, limit=10)
    assert {r["reply_id"] for r in page["rounds"]} == {"a1", "a2"}

    second = await _service(tmp_path, storage, official).branch(
        BranchCommand(branch_request_id=BRANCH_ID, session_id=SRC, message_id="a2")
    )
    assert second == result
    assert len(official.created) == 1


async def test_branch_from_default_space_creates_same_root_default_space(
    tmp_path: Path,
) -> None:
    source_space, root = _seed_binding(tmp_path, default_space=True)
    storage = MemoryStorage(_source_messages())
    official = StubOfficial()
    await _service(tmp_path, storage, official).branch(
        BranchCommand(branch_request_id=BRANCH_ID, session_id=SRC, message_id="a2")
    )
    with tx_db(_db(tmp_path)) as conn:
        row = conn.execute(
            "SELECT space_id, execution_root FROM business_space_session"
            " WHERE session_id=?",
            (NEW,),
        ).fetchone()
        space = conn.execute(
            "SELECT kind, default_session_id FROM business_space WHERE id=?",
            (row[0],),
        ).fetchone()
        folders = conn.execute(
            "SELECT real_path FROM business_space_folder WHERE space_id=?",
            (row[0],),
        ).fetchall()
    assert row[0] != source_space and row[1] == root
    assert space == ("default", NEW)
    assert [f[0] for f in folders] == ["/tmp/src"]


@pytest.mark.parametrize(
    ("target", "expected"),
    [
        ("missing", CHAT_BRANCH_TARGET_INVALID),
        ("u2", CHAT_BRANCH_TARGET_INVALID),
    ],
)
async def test_branch_rejects_invalid_target(
    tmp_path: Path, target: str, expected: str
) -> None:
    _seed_binding(tmp_path)
    storage = MemoryStorage(_source_messages())
    official = StubOfficial()
    with pytest.raises(ChatBranchRejected) as exc_info:
        await _service(tmp_path, storage, official).branch(
            BranchCommand(branch_request_id=BRANCH_ID, session_id=SRC, message_id=target)
        )
    assert exc_info.value.code == expected
    assert official.created == []


async def test_branch_rejects_unfinished_and_no_body_and_managed_and_pending(
    tmp_path: Path,
) -> None:
    _seed_binding(tmp_path)
    unfinished = _source_messages()
    unfinished[3] = unfinished[3].model_copy(update={"finished_reason": "error"})
    with pytest.raises(ChatBranchRejected) as exc_info:
        await _service(tmp_path, MemoryStorage(unfinished), StubOfficial()).branch(
            BranchCommand(branch_request_id=BRANCH_ID, session_id=SRC, message_id="a2")
        )
    assert exc_info.value.code == CHAT_BRANCH_TARGET_INVALID
    no_body = _source_messages()
    no_body[3] = _message(
        "a2", "assistant", [{"type": "thinking", "thinking": "只在想"}],
        created_at="0004", finished_reason="completed",
    )
    with pytest.raises(ChatBranchRejected) as exc_info:
        await _service(tmp_path, MemoryStorage(no_body), StubOfficial()).branch(
            BranchCommand(branch_request_id=BRANCH_ID, session_id=SRC, message_id="a2")
        )
    assert exc_info.value.code == CHAT_BRANCH_TARGET_INVALID
    with pytest.raises(ChatBranchRejected) as exc_info:
        await _service(
            tmp_path, MemoryStorage(_source_messages(), origin_type="team"), StubOfficial()
        ).branch(
            BranchCommand(branch_request_id=BRANCH_ID, session_id=SRC, message_id="a2")
        )
    assert exc_info.value.code == CHAT_BRANCH_CONFLICT
    ChatStore(_db(tmp_path)).put_prepared(
        account_id=ACCOUNT,
        client_message_id=CMID1,
        owner_type="session",
        owner_id=SRC,
        payload_json='{"text":"pending"}',
    )
    with pytest.raises(ChatBranchRejected) as exc_info:
        await _service(tmp_path, MemoryStorage(_source_messages()), StubOfficial()).branch(
            BranchCommand(branch_request_id=BRANCH_ID, session_id=SRC, message_id="a2")
        )
    assert exc_info.value.code == CHAT_BRANCH_CONFLICT


async def test_branch_failure_cleans_up_new_session_and_local_rows(tmp_path: Path) -> None:
    _seed_binding(tmp_path, default_space=True)
    att_path = tmp_path / "doc.txt"
    att_path.write_bytes(b"doc")
    messages = _source_messages()
    store = AttachmentStore(_db(tmp_path))
    att, _ = store.register(
        ACCOUNT, "session", SRC,
        real_path=str(att_path.resolve()), device_id="dev-1",
        file_identity="doc-1", name="doc.txt", size=3, mime="text/plain",
        status="attached",
    )
    messages = _source_messages(att.attachment_id, None)
    store.add_ref(
        ACCOUNT, att.attachment_id,
        source_message_id="u2", source_block_id=f"attref_{att.attachment_id}",
        client_message_id=CMID2,
    )
    storage = MemoryStorage(messages)
    official = StubOfficial()
    official.fail_permission = True
    with pytest.raises(PermissionModeApplyError):
        await _service(tmp_path, storage, official).branch(
            BranchCommand(branch_request_id=BRANCH_ID, session_id=SRC, message_id="a2")
        )
    assert official.deleted == [(AGENT, NEW)]
    assert BranchStore(_db(tmp_path)).get_request(BRANCH_ID) is None
    assert BranchStore(_db(tmp_path)).origin_of(NEW) is None
    assert AttachmentStore(_db(tmp_path)).list_by_owner(ACCOUNT, "session", NEW) == []
    with tx_db(_db(tmp_path)) as conn:
        assert conn.execute(
            "SELECT 1 FROM business_space_session WHERE session_id=?", (NEW,)
        ).fetchone() is None
        assert conn.execute(
            "SELECT 1 FROM business_space WHERE kind='default' AND default_session_id=?",
            (BRANCH_ID,),
        ).fetchone() is None
        assert conn.execute(
            "SELECT 1 FROM business_space WHERE id='sp-default'"
        ).fetchone() is not None


def test_branch_router_maps_status_and_error_codes(tmp_path: Path) -> None:
    from uwork_kernel.api.chat import build_chat_router

    db = _db(tmp_path)
    _seed_binding(tmp_path)
    storage = MemoryStorage(_source_messages())
    official = StubOfficial()
    spaces = SpaceWorkspaceManager(_account_dir(tmp_path))
    router = build_chat_router(
        account_id=ACCOUNT,
        db_path=db,
        official=official,
        spaces=spaces,
        models=object(),  # type: ignore[arg-type]
        storage=storage,
    )
    app = FastAPI()
    app.include_router(router)
    client = TestClient(app)
    response = client.post(
        f"/v1/chat/{SRC}/messages/a2/branch",
        json={"branch_request_id": BRANCH_ID},
    )
    assert response.status_code == 200
    assert response.json()["session_id"] == NEW
    bad = client.post(
        f"/v1/chat/{SRC}/messages/a2/branch",
        json={"branch_request_id": "not-a-uuid"},
    )
    assert bad.status_code == 422
    assert bad.json()["detail"]["code"] == "CHAT_DISPATCH_INVALID"
    missing = client.post(
        f"/v1/chat/{SRC}/messages/missing/branch",
        json={"branch_request_id": str(uuid.uuid4())},
    )
    assert missing.status_code == 422
    assert missing.json()["detail"]["code"] == CHAT_BRANCH_TARGET_INVALID
