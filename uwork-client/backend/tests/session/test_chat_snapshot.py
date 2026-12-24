"""会话快照、历史读、侧栏聚合与模型切换（聊天窗口重设计 Task 5 Phase B）。

判据（设计 chat-window-redesign-2026-11 §4/§7/§8；软件设计 §8.14）：
- snapshot/history 共用 SessionEditLocks；dispatching/unknown edit_resend →
  editing=true＋active_edit，不返回部分历史；
- snapshot 并行官方 history/status＋本地 pending＋附件/引用＋model_id；空
  source_message_id 引用按 metadata.client_message_id＋显式 block_id 补填；
- history 参数 before/limit，不把 offset 当游标；官方失败显式错误不回落空数组；
- 侧栏返回 composeSidebar 原始聚合（lists_by_agent/spaces/bindings/
  archived_session_ids），会话附 delete_block_reason、空间附 session_count；
- model switch 请求体只收 {model_id}，五态 applied/conflict/invalid/failed/
  not_found 保留。
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from uwork_kernel.attachment.store import AttachmentStore
from uwork_kernel.model.custom_store import CustomModelSecretStore, CustomModelStore
from uwork_kernel.model.resolver import ModelConfigResolver
from uwork_kernel.model.switch import ModelSwitchService
from uwork_kernel.platform.db import init_databases, tx_db
from uwork_kernel.platform.device import register_locally
from uwork_kernel.session.locks import SessionEditLocks
from uwork_kernel.session.snapshot import ChatSnapshotService
from uwork_kernel.session.store import ChatStore
from uwork_kernel.space.manager import SpaceWorkspaceManager
from uwork_kernel.transport.client import OfficialClientError
from uwork_kernel.turn.contract import insert_outbox_row
from uwork_kernel.turn.store import PendingReplyStore

ACCOUNT = "account-snap"
ACCOUNT_KEY = "qz4m2xk7ab3c"
SESSION = "session-1"
CMID = "11111111-1111-4111-8111-111111111111"
CMID2 = "22222222-2222-4222-8222-222222222222"


class StubOfficial:
    """最小官方替身：真实形状响应＋可注入失败，断言真实行为而非替身存在。"""

    def __init__(self) -> None:
        self.agents = ["agent-1"]
        self.views: list[dict[str, Any]] = [
            {
                "session": {
                    "id": SESSION,
                    "agent_id": "agent-1",
                    "config": {
                        "name": "任务一",
                        "chat_model_config": {"model": "qwen-flash"},
                    },
                    "updated_at": "2026-11-30T10:00:00Z",
                },
                "is_running": False,
                "status": "idle",
            }
        ]
        self.messages: dict[str, list[dict[str, Any]]] = {SESSION: []}
        self.status_value = "idle"
        self.status_sequence: list[str] | None = None
        self.interrupted: list[tuple[str, str]] = []
        self.fail_history: Exception | None = None
        self.patched: list[dict[str, Any]] = []
        self.cloud_calls = 0

    def add_session(self, session_id: str, model: str = "m2") -> None:
        self.views.append(
            {
                "session": {
                    "id": session_id,
                    "agent_id": "agent-1",
                    "config": {"name": session_id, "chat_model_config": {"model": model}},
                    "updated_at": "2026-11-30T11:00:00Z",
                },
                "is_running": False,
                "status": "idle",
            }
        )
        self.messages[session_id] = []

    def add_user(self, cmid: str, message_id: str, *, block_id: str | None = None) -> None:
        content = [
            {"type": "text", "text": "带附件", **({"id": block_id} if block_id else {})}
        ]
        self.messages[SESSION].append(
            {
                "id": message_id,
                "role": "user",
                "content": content,
                "metadata": {"client_message_id": cmid},
            }
        )

    def add_assistant(self, message_id: str, text: str = "回复") -> None:
        self.messages[SESSION].append(
            {"id": message_id, "role": "assistant", "content": [{"type": "text", "text": text}]}
        )

    async def list_agents(self) -> list[str]:
        return list(self.agents)

    async def list_sessions(self, agent_id: str) -> list[dict[str, Any]]:
        return self.views

    async def locate_session(self, session_id: str) -> dict[str, Any] | None:
        for view in self.views:
            if str(view["session"]["id"]) == session_id:
                return {**view, "agent_id": str(view["session"]["agent_id"])}
        return None

    async def status(self, agent_id: str, session_id: str) -> dict[str, Any]:
        if self.status_sequence:
            value = (
                self.status_sequence.pop(0)
                if len(self.status_sequence) > 1
                else self.status_sequence[0]
            )
            return {"session_id": session_id, "status": value}
        return {"session_id": session_id, "status": self.status_value}

    async def interrupt(self, agent_id: str, session_id: str) -> None:
        self.interrupted.append((agent_id, session_id))
        self.status_value = "idle"

    async def history(
        self, agent_id: str, session_id: str, *, before: str | None = None, limit: int = 200
    ) -> dict[str, Any]:
        if self.fail_history is not None:
            raise self.fail_history
        items = self.messages.get(session_id, [])
        if before is None:
            page, has_more = items[-limit:], len(items) > limit
        else:
            index = next(i for i, m in enumerate(items) if m["id"] == before)
            older = items[:index]
            page, has_more = older[-limit:], len(older) > limit
        return {"messages": page, "event_cursor": f"cursor-{len(items)}", "has_more": has_more}

    async def ensure_credential(self, config: dict[str, Any]) -> str:
        return str(config["credential_id"])

    async def patch_session(
        self, agent_id: str, session_id: str, config: dict[str, Any]
    ) -> dict[str, Any]:
        self.patched.append({"agent_id": agent_id, "session_id": session_id, "config": config})
        view = next(v for v in self.views if v["session"]["id"] == session_id)
        view["session"]["config"]["chat_model_config"] = dict(config)
        return view["session"]


def _account_dir(tmp_path: Path) -> Path:
    account_dir = tmp_path / ACCOUNT_KEY
    init_databases(account_dir)
    return account_dir


def _snapshot_service(tmp_path: Path, official: StubOfficial) -> ChatSnapshotService:
    return ChatSnapshotService(
        account_id=ACCOUNT,
        db_path=_account_dir(tmp_path) / "platform.db",
        official=official,
        locks=SessionEditLocks(),
    )


def _dispatching_edit(
    tmp_path: Path, cmid: str = CMID, owner_id: str = SESSION, target: str = "msg-target"
) -> None:
    store = ChatStore(_account_dir(tmp_path) / "platform.db")
    record, _ = store.put_prepared(
        account_id=ACCOUNT,
        client_message_id=cmid,
        owner_type="session",
        owner_id=owner_id,
        payload_json='{"text":"改后"}',
        operation="edit_resend",
        target_message_id=target,
    )
    store.mark_dispatching(record.client_message_id)


def _attachment_with_ref(tmp_path: Path, block_id: str, cmid: str) -> str:
    store = AttachmentStore(_account_dir(tmp_path) / "platform.db")
    source = tmp_path / "doc.txt"
    source.write_bytes(b"doc")
    stat = source.stat()
    record, _ = store.register(
        ACCOUNT,
        "session",
        SESSION,
        real_path=str(source.resolve()),
        device_id="device-1",
        file_identity=f"{source.resolve()}:device-1:{stat.st_ino}:{stat.st_size}:{stat.st_mtime_ns}",
        name="doc.txt",
        size=stat.st_size,
        mime="text/plain",
        status="ready",
    )
    store.add_ref(
        ACCOUNT,
        record.attachment_id,
        source_message_id="",
        source_block_id=block_id,
        client_message_id=cmid,
    )
    return record.attachment_id


def _pending(
    tmp_path: Path,
    reply_id: str,
    *,
    session_id: str = SESSION,
    billable: bool = True,
    batch_state: str = "yes",
) -> None:
    PendingReplyStore(_account_dir(tmp_path) / "platform.db").upsert_started(
        reply_id,
        session_id,
        billable=billable,
        batch_state=batch_state,
    )


# —— chat_locks ——


def test_session_edit_locks_share_per_session_and_differ_across() -> None:
    locks = SessionEditLocks()
    assert locks.for_session("s1") is locks.for_session("s1")
    assert locks.for_session("s1") is not locks.for_session("s2")


# —— snapshot ——


async def test_snapshot_aggregates_history_status_round_attachments_model(
    tmp_path: Path,
) -> None:
    official = StubOfficial()
    official.add_user(CMID, "msg-1")
    official.add_assistant("reply-9")
    official.status_value = "running"
    official.views[0]["session"]["state"] = {"permission_context": {"mode": "accept_edits"}}
    _pending(tmp_path, "reply-9", billable=False, batch_state="no")
    snapshot = await _snapshot_service(tmp_path, official).snapshot(SESSION)
    assert snapshot["session_id"] == SESSION and snapshot["agent_id"] == "agent-1"
    assert [m["id"] for m in snapshot["messages"]] == ["msg-1", "reply-9"]
    assert snapshot["event_cursor"] == "cursor-2"
    # 进行中轮起点游标由同快照最新事件游标派生（checkpoint 轮内未推进）。
    assert snapshot["round_start_cursor"] == "cursor-2"
    assert snapshot["status"] == "running"
    assert snapshot["model_id"] == "qwen-flash"
    assert snapshot["permission_mode"] == "accept_edits"
    assert snapshot["reply_id"] == "reply-9"
    assert snapshot["editing"] is False and snapshot["active_edit"] is None
    round_view = snapshot["current_round"]
    assert round_view is not None
    assert round_view["reply_id"] == "reply-9"
    assert round_view["state"] == "running"
    assert round_view["billable"] is False and round_view["batch_state"] == "no"
    # 计时字段集：current_round / latest_round / rounds 一致可得（§8.17.1）。
    for view in (round_view, snapshot["latest_round"], snapshot["rounds"][0]):
        assert view["worked_ms"] == 0
        assert view["segment_started_at"] is None
        assert "stop_reason" in view
    assert snapshot["latest_round"]["reply_id"] == "reply-9"
    assert snapshot["latest_round"]["state"] == "running"


async def test_snapshot_round_start_cursor_null_without_current_round(
    tmp_path: Path,
) -> None:
    official = StubOfficial()
    official.add_user(CMID, "msg-1")
    official.add_assistant("reply-9")
    snapshot = await _snapshot_service(tmp_path, official).snapshot(SESSION)
    assert snapshot["current_round"] is None
    assert snapshot["latest_round"] is None
    assert snapshot["event_cursor"] == "cursor-2"
    assert snapshot["round_start_cursor"] is None


async def test_snapshot_latest_round_includes_terminal_timing(tmp_path: Path) -> None:
    """终态轮进入 latest_round/rounds，计时与停止原因与库值一致。"""
    official = StubOfficial()
    official.add_user(CMID, "msg-1")
    official.add_assistant("reply-9")
    pending = PendingReplyStore(_account_dir(tmp_path) / "platform.db")
    pending.upsert_started("reply-9", SESSION, billable=False, batch_state="no")
    pending.begin_segment("reply-9")
    pending.accumulate("reply-9", 4321)
    pending.transition(
        "reply-9",
        run_state="terminal",
        stop_reason="error",
        close_finished_reason="error",
    )
    snapshot = await _snapshot_service(tmp_path, official).snapshot(SESSION)
    assert snapshot["current_round"] is None
    latest = snapshot["latest_round"]
    assert latest is not None
    assert latest["reply_id"] == "reply-9"
    assert latest["state"] == "terminal"
    assert latest["finished_reason"] == "error"
    assert latest["stop_reason"] == "error"
    assert latest["worked_ms"] == 4321
    assert latest["segment_started_at"] is None
    assert latest["terminal_at"] is not None  # 终态结束时刻来自同 reply 本地事实（§8.17.1）
    assert snapshot["rounds"][0]["worked_ms"] == 4321
    assert snapshot["rounds"][0]["stop_reason"] == "error"
    assert snapshot["rounds"][0]["terminal_at"] == latest["terminal_at"]
    # 重启等场景＝新服务实例读同一本地库：计时仍一致。
    restarted = await _snapshot_service(tmp_path, official).snapshot(SESSION)
    assert restarted["latest_round"]["worked_ms"] == 4321
    assert restarted["latest_round"]["stop_reason"] == "error"


async def test_snapshot_timing_isolated_per_account(tmp_path: Path) -> None:
    """跨账号：计时来自各自账号本地库，不串账。"""
    official = StubOfficial()
    official.add_user(CMID, "msg-1")
    official.add_assistant("reply-9")
    timings = {"account-a": 1_000, "account-b": 2_000}
    for index, (account, worked) in enumerate(timings.items()):
        account_dir = tmp_path / f"acct-{index}"
        init_databases(account_dir)
        pending = PendingReplyStore(account_dir / "platform.db")
        pending.upsert_started("reply-9", SESSION, billable=False, batch_state="no")
        pending.accumulate("reply-9", worked)
        pending.transition(
            "reply-9", run_state="terminal", stop_reason=None,
            close_finished_reason="completed",
        )
        snapshot = await ChatSnapshotService(
            account_id=account,
            db_path=account_dir / "platform.db",
            official=official,
            locks=SessionEditLocks(),
        ).snapshot(SESSION)
        assert snapshot["latest_round"]["worked_ms"] == worked


async def test_snapshot_repairs_stale_parked_without_unresolved_round(
    tmp_path: Path,
) -> None:
    """失败轮残留官方停驻态：无本地未收尾轮时经 interrupt 收敛并按 idle 返回。"""
    official = StubOfficial()
    official.status_value = "awaiting_permission"
    snapshot = await _snapshot_service(tmp_path, official).snapshot(SESSION)
    assert snapshot["status"] == "idle"
    assert official.interrupted == [("agent-1", SESSION)]


async def test_snapshot_waits_out_cleanup_running_until_idle(tmp_path: Path) -> None:
    """清理运行持锁期间状态为 running，不得当作收敛结果回传。"""
    official = StubOfficial()
    official.status_sequence = [
        "awaiting_permission",  # gather
        "awaiting_permission",  # interrupt 前重读
        "running",  # 官方清理运行持锁
        "idle",
    ]
    snapshot = await _snapshot_service(tmp_path, official).snapshot(SESSION)
    assert snapshot["status"] == "idle"
    assert official.interrupted == [("agent-1", SESSION)]


async def test_snapshot_keeps_parked_when_round_unresolved(tmp_path: Path) -> None:
    """真实 HITL 挂起（非终态 pending）不触发 interrupt，状态保持停驻。"""
    official = StubOfficial()
    official.status_value = "awaiting_permission"
    _pending(tmp_path, "reply-live", billable=False, batch_state="no")
    snapshot = await _snapshot_service(tmp_path, official).snapshot(SESSION)
    assert snapshot["status"] == "awaiting_permission"
    assert official.interrupted == []


async def test_snapshot_restores_byok_identity_after_model_switch_and_remount(
    tmp_path: Path,
) -> None:
    """切走再切回不能把上游模型名当成本地模型 ID，否则图标与发送校验都会失效。"""
    official = StubOfficial()
    db_path = _account_dir(tmp_path) / "platform.db"
    models = CustomModelStore(db_path)
    row = models.create(
        label="MiniMax-M1.1-Flash",
        provider="minimax",
        protocol="openai",
        base_url="https://api.minimax.chat/v1",
        upstream_model="MiniMax-M1.1-Flash",
        context_size=128000,
        supports_thinking=False,
        credential_id="cred-minimax",
    )
    secrets = CustomModelSecretStore()
    secrets.put(row.id, "test-key")
    switch = ModelSwitchService(
        official=official,
        models=ModelConfigResolver(models, secrets),
    )
    result = await switch.switch(SESSION, f"byok:{row.id}")
    assert result.status == "applied"

    # 两次独立读取模拟页面卸载后重新挂载，均应恢复本地模型身份。
    first = await _snapshot_service(tmp_path, official).snapshot(SESSION)
    second = await _snapshot_service(tmp_path, official).snapshot(SESSION)
    assert first["model_id"] == second["model_id"] == f"byok:{row.id}"


async def test_snapshot_billable_round_reports_syncing_without_cloud_call(
    tmp_path: Path,
) -> None:
    official = StubOfficial()
    _pending(tmp_path, "reply-cloud", billable=True, batch_state="yes")
    snapshot = await _snapshot_service(tmp_path, official).snapshot(SESSION)
    assert snapshot["current_round"]["reply_id"] == "reply-cloud"
    assert snapshot["current_round"]["state"] == "syncing"
    assert snapshot["current_round"]["monitor"] is None
    assert official.cloud_calls == 0


async def test_snapshot_without_round_has_null_current_round(tmp_path: Path) -> None:
    snapshot = await _snapshot_service(tmp_path, StubOfficial()).snapshot(SESSION)
    assert snapshot["current_round"] is None and snapshot["reply_id"] is None


async def test_snapshot_backfills_ref_message_id_from_history_metadata(
    tmp_path: Path,
) -> None:
    official = StubOfficial()
    official.add_user(CMID, "msg-1", block_id="block-att-1")
    official.add_assistant("reply-2")
    attachment_id = _attachment_with_ref(tmp_path, "block-att-1", CMID)
    snapshot = await _snapshot_service(tmp_path, official).snapshot(SESSION)
    refs = snapshot["attachment_refs"]
    assert len(refs) == 1
    assert refs[0]["attachment_id"] == attachment_id
    assert refs[0]["source_message_id"] == "msg-1"
    assert refs[0]["source_block_id"] == "block-att-1"
    assert refs[0]["client_message_id"] == CMID
    stored = AttachmentStore(_account_dir(tmp_path) / "platform.db").list_refs(attachment_id)
    assert stored[0][0] == "msg-1"
    assert [a["attachment_id"] for a in snapshot["attachments"]] == [attachment_id]


async def test_snapshot_editing_barrier_returns_active_edit_without_history(
    tmp_path: Path,
) -> None:
    official = StubOfficial()
    official.add_user(CMID, "msg-1")
    _dispatching_edit(tmp_path)
    snapshot = await _snapshot_service(tmp_path, official).snapshot(SESSION)
    assert snapshot["editing"] is True
    assert snapshot["active_edit"] == {
        "client_message_id": CMID,
        "target_message_id": "msg-target",
        "status": "dispatching",
    }
    assert "messages" not in snapshot


async def test_snapshot_unknown_session_is_not_found(tmp_path: Path) -> None:
    with pytest.raises(LookupError):
        await _snapshot_service(tmp_path, StubOfficial()).snapshot("ghost-session")


async def test_snapshot_checklist_projects_official_tasks_safe_subset(tmp_path: Path) -> None:
    official = StubOfficial()
    official.views[0]["session"]["state"] = {
        "tasks_context": {
            "tasks": [
                {
                    "id": "t1", "subject": "整理附件", "state": "in_progress",
                    "blocks": ["t2"], "blocked_by": ["t0"],
                    "description": "正文", "metadata": {"path": "/secret"},
                    "owner": "agent-1", "created_at": "2026-12-12T00:00:00Z",
                },
                {"id": "", "subject": "非法", "state": "pending"},
                {"id": {"bad": True}, "subject": 123, "state": "pending"},
                {"id": "t2", "subject": "生成目录", "state": "completed", "blocks": "bad",
                 "blocked_by": ["t1", 2]},
            ]
        },
        "permission_context": {"mode": "accept_edits"},
    }
    snapshot = await _snapshot_service(tmp_path, official).snapshot(SESSION)
    assert snapshot["checklist"] == [
        {"id": "t1", "subject": "整理附件", "state": "in_progress",
         "blocks": ["t2"], "blocked_by": ["t0"]},
        {"id": "t2", "subject": "生成目录", "state": "completed",
         "blocks": [], "blocked_by": ["t1"]},
    ]
    serialized = json.dumps(snapshot["checklist"], ensure_ascii=False)
    assert "description" not in serialized
    assert "/secret" not in serialized
    assert "accept_edits" not in serialized


async def test_snapshot_checklist_empty_without_tasks_context(tmp_path: Path) -> None:
    official = StubOfficial()
    official.views[0]["session"]["state"] = {"permission_context": {"mode": "accept_edits"}}
    snapshot = await _snapshot_service(tmp_path, official).snapshot(SESSION)
    assert snapshot["checklist"] == []
    official.views[0]["session"]["state"] = {"tasks_context": {"tasks": "bad"}}
    snapshot = await _snapshot_service(tmp_path, official).snapshot(SESSION)
    assert snapshot["checklist"] == []


async def test_snapshot_editing_view_keeps_no_checklist(tmp_path: Path) -> None:
    official = StubOfficial()
    official.views[0]["session"]["state"] = {
        "tasks_context": {"tasks": [{"id": "t1", "subject": "整理附件", "state": "pending"}]}
    }
    _dispatching_edit(tmp_path)
    snapshot = await _snapshot_service(tmp_path, official).snapshot(SESSION)
    assert snapshot["editing"] is True
    assert "checklist" not in snapshot


class CheckpointRaceOfficial(StubOfficial):
    """history 等待期间官方 checkpoint 落库 state 与游标；旧事件已被裁剪不可 replay。"""

    def __init__(self) -> None:
        super().__init__()
        self.history_started = asyncio.Event()
        self.release_history = asyncio.Event()
        self.list_agent_ids: list[str] = []
        self.views[0]["session"]["state"] = {
            "tasks_context": {
                "tasks": [
                    {
                        "id": "t1", "subject": "整理附件", "state": "pending",
                        "blocks": [], "blocked_by": [],
                    }
                ]
            }
        }

    async def history(
        self, agent_id: str, session_id: str, *, before: str | None = None, limit: int = 200
    ) -> dict[str, Any]:
        self.history_started.set()
        await self.release_history.wait()
        return {"messages": [], "event_cursor": "cursor-13", "has_more": False}

    async def list_sessions(self, agent_id: str) -> list[dict[str, Any]]:
        self.list_agent_ids.append(agent_id)
        return await super().list_sessions(agent_id)


class ListSessionsFailureOfficial(StubOfficial):
    async def list_sessions(self, agent_id: str) -> list[dict[str, Any]]:
        raise OfficialClientError("官方会话列表不可用", status_code=502)


class VanishingSessionOfficial(StubOfficial):
    async def list_sessions(self, agent_id: str) -> list[dict[str, Any]]:
        return []


async def test_snapshot_checklist_follows_history_checkpoint(tmp_path: Path) -> None:
    """history 返回 cursor-13 且旧事件已裁时，清单必须是 checkpoint 后的 completed。"""
    official = CheckpointRaceOfficial()
    task = asyncio.create_task(_snapshot_service(tmp_path, official).snapshot(SESSION))
    await asyncio.wait_for(official.history_started.wait(), timeout=1)
    # 官方在 history checkpoint 锁内落库：state 更新 completed，游标推进 13，旧 8 事件已裁。
    official.views[0]["session"]["state"] = {
        "tasks_context": {
            "tasks": [
                {
                    "id": "t1", "subject": "整理附件", "state": "completed",
                    "blocks": [], "blocked_by": [],
                }
            ]
        }
    }
    official.release_history.set()
    snapshot = await asyncio.wait_for(task, timeout=1)
    assert snapshot["event_cursor"] == "cursor-13"
    assert snapshot["checklist"] == [
        {"id": "t1", "subject": "整理附件", "state": "completed", "blocks": [], "blocked_by": []},
    ]
    assert official.list_agent_ids == ["agent-1"]


async def test_snapshot_checklist_valid_empty_array(tmp_path: Path) -> None:
    official = StubOfficial()
    official.views[0]["session"]["state"] = {"tasks_context": {"tasks": []}}
    snapshot = await _snapshot_service(tmp_path, official).snapshot(SESSION)
    assert snapshot["checklist"] == []


async def test_snapshot_checklist_refresh_failure_is_explicit(tmp_path: Path) -> None:
    official = ListSessionsFailureOfficial()
    official.views[0]["session"]["state"] = {
        "tasks_context": {"tasks": [{"id": "t1", "subject": "整理附件", "state": "pending"}]}
    }
    with pytest.raises(OfficialClientError):
        await _snapshot_service(tmp_path, official).snapshot(SESSION)


async def test_snapshot_checklist_missing_session_on_refresh_is_lookup_error(
    tmp_path: Path,
) -> None:
    official = VanishingSessionOfficial()
    official.views[0]["session"]["state"] = {
        "tasks_context": {"tasks": [{"id": "t1", "subject": "整理附件", "state": "pending"}]}
    }
    with pytest.raises(LookupError):
        await _snapshot_service(tmp_path, official).snapshot(SESSION)


# —— history ——


async def test_history_pages_with_before_cursor_and_has_more(tmp_path: Path) -> None:
    official = StubOfficial()
    for index in range(5):
        if index % 2 == 0:
            official.add_user(f"{index}", f"u-{index}")
        else:
            official.add_assistant(f"a-{index}")
    service = _snapshot_service(tmp_path, official)
    latest = await service.history(SESSION, limit=2)
    assert [m["id"] for m in latest["messages"]] == ["a-3", "u-4"]
    assert latest["has_more"] is True
    older = await service.history(SESSION, before="a-3", limit=2)
    assert [m["id"] for m in older["messages"]] == ["a-1", "u-2"]
    assert older["has_more"] is True
    oldest = await service.history(SESSION, before="a-1", limit=2)
    assert [m["id"] for m in oldest["messages"]] == ["u-0"]
    assert oldest["has_more"] is False
    assert "offset" not in json.dumps({"latest": latest, "older": older})


async def test_history_official_failure_is_explicit_not_empty(tmp_path: Path) -> None:
    from uwork_kernel.session.snapshot import HistoryUnavailable

    official = StubOfficial()
    official.fail_history = OfficialClientError("官方历史不可用", status_code=502)
    with pytest.raises(HistoryUnavailable):
        await _snapshot_service(tmp_path, official).history(SESSION, limit=10)


async def test_history_editing_in_progress_is_conflict(tmp_path: Path) -> None:
    from uwork_kernel.session.snapshot import SnapshotEditInProgress

    _dispatching_edit(tmp_path)
    with pytest.raises(SnapshotEditInProgress):
        await _snapshot_service(tmp_path, StubOfficial()).history(SESSION, limit=10)


# —— sidebar ——


async def test_sidebar_aggregates_lists_spaces_bindings_and_block_reasons(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from uwork_kernel.session.sidebar import ChatSidebarService

    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path))
    register_locally(ACCOUNT_KEY, "device-snap-1", "ab" * 32)
    official = StubOfficial()
    official.add_session("session-2")
    account_dir = _account_dir(tmp_path)
    spaces = SpaceWorkspaceManager(account_dir)
    space = spaces.create_space("自定义空间")
    for session_id in (SESSION, "session-2"):
        prepared = spaces.prepare_session_binding(
            space.id if session_id == SESSION else None,
            owner_key=f"uwdraft_{session_id}",
            workspace_id=f"uwdraft_{session_id}",
        )
        spaces.bind_prepared(session_id, prepared)
    spaces.archive_session("session-2")
    _pending(tmp_path, "reply-1", billable=False, batch_state="no")
    _dispatching_edit(tmp_path, cmid=CMID2, owner_id="session-2")
    # settling：terminal pending＋未 ack outbox 行（编辑优先级更高，不覆盖）
    store = PendingReplyStore(account_dir / "platform.db")
    store.upsert_started("reply-dead", "session-2", billable=True, batch_state="yes")
    store.transition("reply-dead", run_state="terminal")
    with tx_db(account_dir / "platform.db") as conn:
        insert_outbox_row(conn, "reply-dead", "session-2", "interrupted", None)

    view = await ChatSidebarService(
        account_id=ACCOUNT,
        db_path=account_dir / "platform.db",
        official=official,
        spaces=spaces,
    ).aggregate()

    assert [entry["agent_id"] for entry in view["lists_by_agent"]] == ["agent-1"]
    items = view["lists_by_agent"][0]["items"]
    reasons = {item["session"]["id"]: item["delete_block_reason"] for item in items}
    assert reasons[SESSION] == "in_flight"
    assert reasons["session-2"] == "editing"
    assert view["bindings"] == [{"session_id": SESSION, "space_id": space.id}]
    assert view["archived_session_ids"] == ["session-2"]
    spaces_view = {row["id"]: row for row in view["spaces"]}
    assert spaces_view[space.id]["session_count"] == 1
    assert set(view.keys()) == {
        "lists_by_agent",
        "spaces",
        "bindings",
        "archived_session_ids",
    }


async def test_sidebar_unblocked_sessions_carry_null_reason(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from uwork_kernel.session.sidebar import ChatSidebarService

    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path))
    register_locally(ACCOUNT_KEY, "device-snap-1", "ab" * 32)
    account_dir = _account_dir(tmp_path)
    view = await ChatSidebarService(
        account_id=ACCOUNT,
        db_path=account_dir / "platform.db",
        official=StubOfficial(),
        spaces=SpaceWorkspaceManager(account_dir),
    ).aggregate()
    items = view["lists_by_agent"][0]["items"]
    assert [item["delete_block_reason"] for item in items] == [None]


async def test_sidebar_projects_stale_parked_as_idle(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """无本地未收尾轮的官方停驻态在侧栏按 idle 投影，不显示等待确认。"""
    from uwork_kernel.session.sidebar import ChatSidebarService

    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path))
    register_locally(ACCOUNT_KEY, "device-snap-1", "ab" * 32)
    official = StubOfficial()
    official.views[0]["status"] = "awaiting_permission"
    account_dir = _account_dir(tmp_path)
    view = await ChatSidebarService(
        account_id=ACCOUNT,
        db_path=account_dir / "platform.db",
        official=official,
        spaces=SpaceWorkspaceManager(account_dir),
    ).aggregate()
    items = view["lists_by_agent"][0]["items"]
    assert [(item["phase"], item["waiting"], item["status"]) for item in items] == [
        ("idle", False, "idle")
    ]


async def test_sidebar_keeps_parked_with_unresolved_round(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """真实 HITL 挂起（非终态 pending）在侧栏投影为运行中＋等待确认。"""
    from uwork_kernel.session.sidebar import ChatSidebarService

    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path))
    register_locally(ACCOUNT_KEY, "device-snap-1", "ab" * 32)
    official = StubOfficial()
    official.views[0]["status"] = "awaiting_permission"
    account_dir = _account_dir(tmp_path)
    _pending(tmp_path, "reply-live", billable=False, batch_state="no")
    view = await ChatSidebarService(
        account_id=ACCOUNT,
        db_path=account_dir / "platform.db",
        official=official,
        spaces=SpaceWorkspaceManager(account_dir),
    ).aggregate()
    items = view["lists_by_agent"][0]["items"]
    assert [(item["phase"], item["waiting"], item["status"]) for item in items] == [
        ("running", True, "awaiting_confirmation")
    ]


# —— model switch（服务层五态）——


class SwitchOfficial(StubOfficial):
    def __init__(self, fail: OfficialClientError | None = None) -> None:
        super().__init__()
        self.fail = fail

    async def patch_session(
        self, agent_id: str, session_id: str, config: dict[str, Any]
    ) -> dict[str, Any]:
        if self.fail is not None:
            raise self.fail
        return await super().patch_session(agent_id, session_id, config)


def _switch_service(tmp_path: Path, official: StubOfficial) -> ModelSwitchService:
    from uwork_kernel.model.custom_store import CustomModelSecretStore, CustomModelStore

    resolver = ModelConfigResolver(
        CustomModelStore(_account_dir(tmp_path) / "platform.db"), CustomModelSecretStore()
    )
    return ModelSwitchService(official=official, models=resolver)


async def test_model_switch_applies_resolved_config_without_config_input(
    tmp_path: Path,
) -> None:
    official = SwitchOfficial()
    result = await _switch_service(tmp_path, official).switch(SESSION, "qwen-flash")
    assert result.status == "applied" and result.http_status == 200
    assert result.effective is not None
    assert result.effective["model"] == "qwen-flash"
    patch = official.patched[0]
    assert patch["session_id"] == SESSION
    assert patch["config"]["type"] == "uwork_gateway_credential"
    assert patch["config"]["credential_id"] == "uwork-platform-gateway"
    assert "api_key" not in json.dumps(patch["config"])


async def test_model_switch_unknown_session_is_not_found(tmp_path: Path) -> None:
    result = await _switch_service(tmp_path, SwitchOfficial()).switch("ghost", "qwen-flash")
    assert result.status == "not_found" and result.http_status == 404


async def test_model_switch_official_branch_mapping(tmp_path: Path) -> None:
    expectations = {"conflict": 409, "invalid": 422, "failed": 502}
    for status_code, expected in ((409, "conflict"), (422, "invalid"), (500, "failed")):
        official = SwitchOfficial(
            fail=OfficialClientError(f"官方返回 {status_code}", status_code=status_code)
        )
        result = await _switch_service(tmp_path, official).switch(SESSION, "qwen-flash")
        assert result.status == expected
        assert result.http_status == expectations[expected]


async def test_model_switch_unregistered_byok_model_is_not_found(tmp_path: Path) -> None:
    result = await _switch_service(tmp_path, SwitchOfficial()).switch(
        SESSION, "byok:missing-model"
    )
    assert result.status == "not_found" and result.http_status == 404


# —— 路由薄层 ——


def _router_app(tmp_path: Path, official: StubOfficial, *, with_spaces: bool = False) -> FastAPI:
    from uwork_kernel.api.chat import build_chat_router
    from uwork_kernel.model.custom_store import CustomModelSecretStore, CustomModelStore

    account_dir = _account_dir(tmp_path)
    app = FastAPI()
    app.include_router(
        build_chat_router(
            account_id=ACCOUNT,
            db_path=account_dir / "platform.db",
            official=official,
            spaces=SpaceWorkspaceManager(account_dir) if with_spaces else None,
            models=ModelConfigResolver(
                CustomModelStore(account_dir / "platform.db"), CustomModelSecretStore()
            ),
        )
    )
    return app


@pytest.mark.parametrize(
    ("method", "path", "body"),
    [
        ("POST", "/v1/chat/send", {"client_message_id": "not-a-uuid"}),
        ("GET", "/v1/chat/dispatches/00000000-0000-4000-8000-000000000000", None),
        (
            "GET",
            "/v1/chat/owners/session/00000000-0000-4000-8000-000000000000/dispatches/pending",
            None,
        ),
    ],
)
def test_router_error_style_and_pending_shape(
    tmp_path: Path, method: str, path: str, body: dict[str, Any] | None
) -> None:
    init_databases(tmp_path)
    client = TestClient(_router_app(tmp_path, StubOfficial()))
    response = client.request(method, path, json=body)
    if path.endswith("/pending"):
        assert response.status_code == 200
        assert response.json() == {"dispatches": []}
        return
    assert response.status_code in (404, 422)
    assert isinstance(response.json()["detail"], dict)


def test_router_registers_task5_and_task6_endpoints(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Task 6 起恢复/轮读端点注册进本路由（interrupt 仍在 interrupt.py 独立路由）

    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path))
    register_locally(ACCOUNT_KEY, "device-snap-1", "ab" * 32)
    official = StubOfficial()
    app = _router_app(tmp_path, official, with_spaces=True)
    client = TestClient(app)
    paths = client.get("/openapi.json").json()["paths"]
    for method, path in (
        ("post", "/v1/chat/send"),
        ("get", "/v1/chat/dispatches/{client_message_id}"),
        ("post", "/v1/chat/dispatches/{client_message_id}/reconcile"),
        ("get", "/v1/chat/owners/{owner_type}/{owner_id}/dispatches/pending"),
        ("get", "/v1/chat/{session_id}/snapshot"),
        ("get", "/v1/chat/sessions"),
        ("get", "/v1/chat/{session_id}/history"),
        ("patch", "/v1/sessions/{session_id}/model"),
        ("patch", "/v1/sessions/{session_id}/title"),
    ):
        assert method in paths.get(path, {}), f"{method.upper()} {path}"
    sidebar = client.get("/v1/chat/sessions")
    assert sidebar.status_code == 200
    assert set(sidebar.json().keys()) == {
        "lists_by_agent",
        "spaces",
        "bindings",
        "archived_session_ids",
    }
    snapshot = client.get(f"/v1/chat/{SESSION}/snapshot")
    assert snapshot.status_code == 200
    assert snapshot.json()["session_id"] == SESSION
    history = client.get(f"/v1/chat/{SESSION}/history", params={"limit": 5})
    assert history.status_code == 200
    assert set(history.json().keys()) == {"messages", "event_cursor", "has_more", "rounds"}
    switch = client.patch(f"/v1/sessions/{SESSION}/model", json={"model_id": "qwen-flash"})
    assert switch.status_code == 200 and switch.json()["status"] == "applied"
    assert client.post(f"/v1/chat/{SESSION}/round", json={"model_id": "m"}).status_code == 404
    # Task 6：resume/rounds 已注册（载荷校验/归属 404）；interrupt 路由不在 chat_router
    assert client.post(f"/v1/chat/{SESSION}/resume").status_code == 422
    assert client.post(f"/v1/chat/{SESSION}/interrupt").status_code == 404
    assert client.get(f"/v1/chat/{SESSION}/rounds/{SESSION}").status_code == 404


def test_router_history_official_failure_maps_to_502(tmp_path: Path) -> None:
    init_databases(tmp_path)
    official = StubOfficial()
    official.fail_history = OfficialClientError("官方历史不可用", status_code=502)
    client = TestClient(_router_app(tmp_path, official))
    response = client.get(f"/v1/chat/{SESSION}/history")
    assert response.status_code == 502
    assert "message" in response.json()["detail"]


# ---------------------------------------------------------------------------
# 五轮反馈：快照 current_round 含净执行时长
# ---------------------------------------------------------------------------


async def test_snapshot_current_round_includes_worked_ms(tmp_path: Path) -> None:
    """快照 _current_round 增 worked_ms/segment_started_at（本地形状）。"""
    official = StubOfficial()
    official.add_assistant("reply-t")
    official.status_value = "running"
    _pending(tmp_path, "reply-t", billable=False, batch_state="no")
    store = PendingReplyStore(_account_dir(tmp_path) / "platform.db")
    store.begin_segment("reply-t")
    snapshot = await _snapshot_service(tmp_path, official).snapshot(SESSION)
    round_view = snapshot["current_round"]
    assert round_view is not None
    assert round_view["worked_ms"] == 0
    assert round_view["segment_started_at"] is not None
    store.accumulate("reply-t", 125_000)
    snapshot = await _snapshot_service(tmp_path, official).snapshot(SESSION)
    assert snapshot["current_round"]["worked_ms"] == 125_000


async def test_sidebar_projects_failed_state(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from uwork_kernel.session.sidebar import ChatSidebarService

    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path))
    register_locally(ACCOUNT_KEY, "device-snap-1", "ab" * 32)
    account_dir = _account_dir(tmp_path)
    pending = PendingReplyStore(account_dir / "platform.db")
    pending.upsert_started("reply-fail", SESSION, billable=False, batch_state="no")
    pending.transition(
        "reply-fail", run_state="terminal", close_finished_reason="error",
        stop_reason="error",
    )
    view = await ChatSidebarService(
        account_id=ACCOUNT,
        db_path=account_dir / "platform.db",
        official=StubOfficial(),
        spaces=SpaceWorkspaceManager(account_dir),
    ).aggregate()
    item = view["lists_by_agent"][0]["items"][0]
    assert item["status"] == "failed"
