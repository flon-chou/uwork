"""单次幂等发送、显式附件引用与 unknown 对账（设计 §8.1/§8.2）。"""

from __future__ import annotations

import asyncio
import hashlib
import json
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi import FastAPI, Request, Response
from pydantic import ValidationError

from uwork_kernel.attachment.store import AttachmentStore
from uwork_kernel.dispatch import send_support
from uwork_kernel.dispatch.send import (
    ChatSendService,
    SendCommand,
    SendPayloadConflict,
    SendPayloadInvalid,
    draft_workspace_id,
)
from uwork_kernel.hitl.mode import PermissionModeApplyError
from uwork_kernel.model.config import ModelConfigUnavailable
from uwork_kernel.model.custom_store import CustomModelSecretStore, CustomModelStore
from uwork_kernel.model.resolver import ModelConfigResolver
from uwork_kernel.platform.db import init_databases
from uwork_kernel.session.store import ChatDispatchConflict, ChatStore
from uwork_kernel.transport.client import OfficialClient, OfficialClientError
from uwork_kernel.turn.store import PendingReplyStore

ACCOUNT = "account-send"
SECRET = b"send-test-secret-01234567890123456789"
CMID = "11111111-1111-4111-8111-111111111111"
CMID2 = "22222222-2222-4222-8222-222222222222"


class RecordingOfficialClient:
    def __init__(
        self,
        *,
        workspace_id: str = "uwdraft_a",
        unknown_chat: bool = False,
        queue_after_timeout: bool = False,
        history_after_timeout: bool = False,
        status_after_timeout: str = "idle",
    ) -> None:
        self.workspace_id = workspace_id
        self.unknown_chat = unknown_chat
        self.queue_after_timeout = queue_after_timeout
        self.history_after_timeout = history_after_timeout
        self.status_after_timeout = status_after_timeout
        self.requests: list[dict[str, Any]] = []
        self.messages: list[dict[str, Any]] = []
        self.sessions: list[dict[str, Any]] = [
            {"id": "session-1", "agent_id": "agent-1", "config": {"workspace_id": "existing"}}
        ]
        self.chat_count = 0
        self.permission_patches: list[tuple[str, str, str]] = []
        self.interrupted: list[tuple[str, str]] = []

    async def update_session_permission(
        self, agent_id: str, session_id: str, mode: str
    ) -> dict[str, Any]:
        self.permission_patches.append((agent_id, session_id, mode))
        return {"permission_mode": mode}

    async def list_agents(self) -> list[str]:
        self.requests.append({"path": "/agent/", "method": "GET"})
        return ["agent-1"]

    async def ensure_agent(self, name: str) -> str:
        self.requests.append({"path": "/agent/", "method": "GET", "name": name})
        return "agent-1"

    async def ensure_credential(self, config: dict[str, Any]) -> str:
        self.requests.append({"path": "/credential/", "method": "POST", "config": config})
        return str(config["credential_id"])

    async def ensure_session(
        self,
        agent_id: str,
        config: dict[str, Any],
        workspace_id: str | None = None,
        *,
        name: str | None = None,
    ) -> str:
        request = {
            "path": "/sessions/",
            "method": "POST",
            "agent_id": agent_id,
            "workspace_id": workspace_id,
            "config": config,
        }
        if name is not None:
            request["name"] = name
        self.requests.append(request)
        self.sessions = [
            {"id": "session-1", "agent_id": agent_id,
             "config": {"workspace_id": workspace_id}}
        ]
        return "session-1"

    async def list_sessions(self, agent_id: str) -> list[dict[str, Any]]:
        self.requests.append({"path": "/sessions/", "method": "GET", "agent_id": agent_id})
        return self.sessions

    async def find_session(self, workspace_id: str) -> dict[str, Any] | None:
        self.requests.append({"path": "/sessions/", "method": "GET", "workspace_id": workspace_id})
        return next(
            (s for s in self.sessions if s.get("config", {}).get("workspace_id") == workspace_id),
            None,
        )

    async def send_chat(
        self, agent_id: str, session_id: str, message: dict[str, Any]
    ) -> dict[str, Any]:
        self.chat_count += 1
        self.requests.append(
            {
                "path": "/chat/",
                "method": "POST",
                "agent_id": agent_id,
                "session_id": session_id,
                "input": message,
            }
        )
        if self.unknown_chat:
            previous = [
                r["input"]["metadata"]["client_message_id"]
                for r in self.requests[:-1]
                if r["path"] == "/chat/"
            ]
            if previous and message["metadata"]["client_message_id"] in previous:
                raise AssertionError("unknown 禁止自动重发")
            raise httpx.ReadTimeout("响应丢失")
        self.messages.append(message)
        return {"status": "queued", "session_id": session_id, "queue_item_id": "queue-1"}

    async def queue(self, agent_id: str, session_id: str) -> list[dict[str, Any]]:
        self.requests.append({"path": "/chat/queue", "method": "GET"})
        if self.unknown_chat and self.queue_after_timeout:
            return [{"id": "queue-1", "input": self._sent_message()}]
        return []

    async def status(self, agent_id: str, session_id: str) -> dict[str, Any]:
        self.requests.append({"path": f"/sessions/{session_id}/status", "method": "GET"})
        return {"status": self.status_after_timeout}

    async def interrupt(self, agent_id: str, session_id: str) -> None:
        self.interrupted.append((agent_id, session_id))
        self.status_after_timeout = "idle"

    async def history(
        self, agent_id: str, session_id: str, *, before: str | None = None, limit: int = 200
    ) -> dict[str, Any]:
        self.requests.append({"path": f"/sessions/{session_id}/messages", "method": "GET"})
        messages = self.messages
        if self.unknown_chat and self.history_after_timeout and not messages:
            messages = [self._sent_message()]
        return {"messages": messages, "event_cursor": None, "has_more": False}

    def _sent_message(self) -> dict[str, Any]:
        return next(r["input"] for r in self.requests if r["path"] == "/chat/")


class RecordingSpaces:
    def __init__(self, outcomes: list[int]) -> None:
        self.outcomes = outcomes
        self.calls: list[tuple[str, str | None]] = []

    def prepare_session_binding(
        self, space_id: str | None, *, owner_key: str, workspace_id: str
    ) -> object:
        return {"space_id": space_id or "space-default", "owner_key": owner_key}

    def bind_prepared(self, session_id: str, prepared: object) -> object:
        space_id = prepared["space_id"] if isinstance(prepared, dict) else None
        self.calls.append((session_id, space_id))
        status = self.outcomes.pop(0)
        if status >= 400:
            raise RuntimeError(f"绑定失败 {status}")
        return object()

    def discard_prepared(self, prepared: object) -> None:
        return None


class RecordingModelConfig:
    def __init__(self) -> None:
        self.calls = 0

    def resolve(self, model_id: str) -> dict[str, Any]:
        self.calls += 1
        return {
            "type": "uwork_gateway_model",
            "credential_id": "cred-platform",
            "model": model_id,
            "model_class": "",
            "parameters": {},
        }


def _command(
    *,
    cmid: str = CMID,
    owner_type: str = "session",
    owner_id: str = "session-1",
    text: str = "第一条",
    attachments: list[str] | None = None,
    permission_mode: str | None = None,
) -> SendCommand:
    payload: dict[str, Any] = {
        "text": text,
        "model_id": "model-1",
        "space_id": "space-1",
        "attachment_ids": attachments or [],
    }
    if permission_mode is not None:
        payload["permission_mode"] = permission_mode
    return SendCommand(
        client_message_id=cmid,
        owner_type=owner_type,
        owner_id=owner_id,
        payload=payload,
    )


def _service(tmp_path: Path, official: Any, spaces: Any, models: Any = None) -> ChatSendService:
    init_databases(tmp_path)
    return ChatSendService(
        account_id=ACCOUNT,
        db_path=tmp_path / "platform.db",
        official=official,
        spaces=spaces,
        model_config=models or RecordingModelConfig(),
    )


def _attachment(
    store: AttachmentStore, tmp_path: Path, owner_id: str = "draft-1"
) -> str:
    source = tmp_path / "report.docx"
    if not source.exists():  # 已存在则不重写：重写会改 mtime → 文件身份变化
        source.write_bytes(b"report")
    stat = source.stat()
    record, _ = store.register(
        ACCOUNT,
        "draft",
        owner_id,
        real_path=str(source.resolve()),
        device_id="device-1",
        file_identity=f"{source.resolve()}:device-1:{stat.st_ino}:{stat.st_size}:{stat.st_mtime_ns}",
        name="report.docx",
        size=stat.st_size,
        mime="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        status="ready",
    )
    return record.attachment_id


async def test_dispatch_reads_are_isolated_by_account(tmp_path: Path) -> None:
    official = RecordingOfficialClient()
    service = _service(tmp_path, official, RecordingSpaces([200]))
    await service.send(_command())
    other = ChatSendService(
        account_id="other-account",
        db_path=tmp_path / "platform.db",
        official=official,
        spaces=RecordingSpaces([]),
        model_config=RecordingModelConfig(),
    )
    with pytest.raises(LookupError):
        other.get(CMID)
    with pytest.raises(LookupError):
        await other.send(_command())
    assert other.pending("session", "session-1") == []


async def test_send_idempotent_and_accepted_history_allows_new_message(tmp_path: Path) -> None:
    official = RecordingOfficialClient()
    service = _service(tmp_path, official, RecordingSpaces([200]))
    first = await service.send(_command())
    replay = await service.send(_command())
    second = await service.send(_command(cmid=CMID2, text="第二条"))
    assert (first.status, replay.status, second.status) == ("accepted", "accepted", "accepted")
    assert replay.queue_item_id == "queue-1"
    assert official.chat_count == 2
    assert len(service.get(CMID).session_id or "") > 0


async def test_send_repairs_stale_parked_before_dispatch(tmp_path: Path) -> None:
    """失败轮残留官方停驻态：发送前经官方 interrupt 收敛再投递。"""
    official = RecordingOfficialClient(status_after_timeout="awaiting_permission")
    service = _service(tmp_path, official, RecordingSpaces([200]))

    result = await service.send(_command())

    assert result.status == "accepted"
    assert official.interrupted == [("agent-1", "session-1")]
    assert official.chat_count == 1


async def test_send_keeps_parked_round_queued_without_interrupt(tmp_path: Path) -> None:
    """真实 HITL 挂起（非终态 pending）不打断，新消息按官方队列排队。"""
    official = RecordingOfficialClient(status_after_timeout="awaiting_permission")
    service = _service(tmp_path, official, RecordingSpaces([200]))
    PendingReplyStore(tmp_path / "platform.db").upsert_started(
        "reply-live", "session-1", billable=False, batch_state="no"
    )

    result = await service.send(_command())

    assert result.status == "accepted"
    assert official.interrupted == []
    assert official.chat_count == 1


async def test_send_skips_repair_when_other_dispatch_in_flight(tmp_path: Path) -> None:
    """同会话存在 dispatching dispatch（如对账/并发发送）时不打断、不误判陈旧。"""
    official = RecordingOfficialClient(status_after_timeout="awaiting_permission")
    service = _service(tmp_path, official, RecordingSpaces([200]))
    store = ChatStore(tmp_path / "platform.db")
    other, _ = store.put_prepared(
        account_id=ACCOUNT,
        client_message_id=CMID2,
        owner_type="session",
        owner_id="session-1",
        payload_json='{"text":"并发"}',
    )
    store.mark_dispatching(other.client_message_id)

    result = await service.send(_command())

    assert result.status == "accepted"
    assert official.interrupted == []
    assert official.chat_count == 1


async def test_same_id_different_digest_is_conflict(tmp_path: Path) -> None:
    service = _service(tmp_path, RecordingOfficialClient(), RecordingSpaces([200]))
    await service.send(_command())
    with pytest.raises(SendPayloadConflict) as caught:
        await service.send(_command(text="篡改"))
    assert caught.value.code == "CHAT_DISPATCH_CONFLICT"


async def test_invalid_uuid_and_owner_are_rejected_before_dispatch(tmp_path: Path) -> None:
    official = RecordingOfficialClient()
    service = _service(tmp_path, official, RecordingSpaces([200]))
    with pytest.raises(SendPayloadInvalid):
        await service.send(_command(cmid="not-a-uuid"))
    with pytest.raises(SendPayloadInvalid):
        await service.send(_command(owner_id="other-session"))
    assert not [r for r in official.requests if r["path"] == "/chat/"]


async def test_space_preflight_failure_happens_before_official_session(
    tmp_path: Path,
) -> None:
    """空间预检失败发生在官方会话创建前：结构上不产生孤儿会话（§8.6）。"""
    class FailingSpaces(RecordingSpaces):
        def prepare_session_binding(
            self, space_id: str | None, *, owner_key: str, workspace_id: str
        ) -> object:
            raise RuntimeError("执行根不可用")

    official = RecordingOfficialClient()
    service = _service(tmp_path, official, FailingSpaces([200]))
    with pytest.raises(RuntimeError):
        await service.send(_command(owner_type="draft", owner_id="draft-pre"))
    assert not [
        r for r in official.requests if r["path"] == "/sessions/" and r["method"] == "POST"
    ]


async def test_draft_bind_failure_reuses_persisted_session(tmp_path: Path) -> None:
    official = RecordingOfficialClient()
    spaces = RecordingSpaces([500, 200])
    models = RecordingModelConfig()
    service = _service(tmp_path, official, spaces, models)
    command = _command(owner_type="draft", owner_id="draft-1")
    failed = await service.send(command)
    assert models.calls == 1
    assert service.pending("draft", "draft-1")[0].client_message_id == CMID
    retried = await service.send(command)
    assert models.calls == 1
    assert failed.error_code == "CHAT_RESULT_UNKNOWN"
    assert failed.status == "prepared"
    assert failed.session_id == retried.session_id == "session-1"
    assert retried.status == "accepted"
    assert (
        len([r for r in official.requests if r["path"] == "/sessions/" and r["method"] == "POST"])
        == 1
    )
    assert spaces.calls == [("session-1", "space-1"), ("session-1", "space-1")]
    record = service.get(CMID)
    assert (record.owner_type, record.owner_id) == ("session", "session-1")


async def test_draft_workspace_is_deterministic(tmp_path: Path) -> None:
    expected = "uwdraft_" + hashlib.sha256(f"{ACCOUNT}:draft-1".encode()).hexdigest()[:32]
    assert draft_workspace_id(ACCOUNT, "draft-1") == expected
    assert draft_workspace_id(ACCOUNT, "draft-1") == expected
    assert draft_workspace_id(ACCOUNT, "draft-2") != expected


async def test_fresh_session_does_not_pass_name_to_official(tmp_path: Path) -> None:
    """建会话不传 name：保留官方自动命名（裁定 13；设计 §8.6/§8.17.5）。"""
    official = RecordingOfficialClient()
    service = _service(tmp_path, official, RecordingSpaces([200]))
    await service.send(_command(owner_type="draft", owner_id="draft-title"))
    created = next(
        r for r in official.requests if r["path"] == "/sessions/" and r["method"] == "POST"
    )
    assert "name" not in created


async def test_fresh_session_applies_default_permission_mode(tmp_path: Path) -> None:
    """新会话缺省落 accept_edits（§8.4 档位登记；2026-12-01 整改轮）。"""
    official = RecordingOfficialClient()
    service = _service(tmp_path, official, RecordingSpaces([200]))
    await service.send(_command(owner_type="draft", owner_id="draft-1"))
    assert official.permission_patches == [("agent-1", "session-1", "accept_edits")]


async def test_automation_send_passes_session_name_and_internal_mode(
    tmp_path: Path,
) -> None:
    official = RecordingOfficialClient()
    service = _service(tmp_path, official, RecordingSpaces([200]))
    record = await service.send(
        _command(owner_type="draft", owner_id="draft-auto"),
        session_name="每日天气与出行提醒",
        session_mode="dont_ask",
    )
    assert record.status == "accepted"
    created = next(
        r for r in official.requests if r["path"] == "/sessions/" and r["method"] == "POST"
    )
    assert created["name"] == "每日天气与出行提醒"
    assert official.permission_patches == [("agent-1", "session-1", "dont_ask")]


async def test_automation_existing_session_applies_internal_mode(tmp_path: Path) -> None:
    official = RecordingOfficialClient()
    service = _service(tmp_path, official, RecordingSpaces([]))
    record = await service.send(
        _command(owner_type="session", owner_id="session-1"),
        session_mode="dont_ask",
    )
    assert record.status == "accepted"
    assert official.permission_patches == [("agent-1", "session-1", "dont_ask")]
    assert not [
        r for r in official.requests if r["path"] == "/sessions/" and r["method"] == "POST"
    ]


async def test_automation_internal_mode_rejects_unknown_mode(tmp_path: Path) -> None:
    official = RecordingOfficialClient()
    service = _service(tmp_path, official, RecordingSpaces([200]))
    with pytest.raises(PermissionModeApplyError) as excinfo:
        await service.send(
            _command(owner_type="draft", owner_id="draft-mode"),
            session_mode="explore",
        )
    assert excinfo.value.code == "CHAT_PERMISSION_MODE_INVALID"
    assert official.chat_count == 0


async def test_automation_internal_mode_accepts_ui_default_mode(tmp_path: Path) -> None:
    official = RecordingOfficialClient()
    service = _service(tmp_path, official, RecordingSpaces([200]))
    record = await service.send(
        _command(owner_type="draft", owner_id="draft-mode-default"),
        session_mode="default",
    )
    assert record.status == "accepted"
    assert official.permission_patches == [("agent-1", "session-1", "default")]


def test_send_support_validate_attachments_empty_list(tmp_path: Path) -> None:
    init_databases(tmp_path)
    attachments = AttachmentStore(tmp_path / "platform.db")
    assert send_support.validate_attachments(attachments, ACCOUNT, "draft-1", []) == []


async def test_fresh_session_applies_payload_permission_mode(
    tmp_path: Path,
) -> None:
    official = RecordingOfficialClient()
    service = _service(tmp_path, official, RecordingSpaces([200]))
    await service.send(
        _command(owner_type="draft", owner_id="draft-1", permission_mode="bypass")
    )
    assert official.permission_patches == [("agent-1", "session-1", "bypass")]


async def test_fresh_session_permission_apply_failure_is_explicit(
    tmp_path: Path,
) -> None:
    """官方权限落档失败不得吞掉；不得继续派发假定的档位。"""
    class FailingModeOfficial(RecordingOfficialClient):
        async def update_session_permission(
            self, agent_id: str, session_id: str, mode: str
        ) -> dict[str, Any]:
            self.permission_patches.append((agent_id, session_id, mode))
            raise OfficialClientError("官方权限落档失败", status_code=502)

    official = FailingModeOfficial()
    service = _service(tmp_path, official, RecordingSpaces([200]))

    with pytest.raises(PermissionModeApplyError) as exc:
        await service.send(_command(owner_type="draft", owner_id="draft-1"))

    assert exc.value.code == "CHAT_PERMISSION_MODE_FAILED"
    assert exc.value.status_code == 502
    assert official.permission_patches == [("agent-1", "session-1", "accept_edits")]
    assert not [item for item in official.requests if item["path"] == "/chat/"]


async def test_fresh_session_invalid_permission_mode_is_rejected(tmp_path: Path) -> None:
    official = RecordingOfficialClient()
    service = _service(tmp_path, official, RecordingSpaces([200]))

    with pytest.raises(PermissionModeApplyError) as exc:
        await service.send(_command(
            owner_type="draft", owner_id="draft-1", permission_mode="dont_ask"
        ))

    assert exc.value.code == "CHAT_PERMISSION_MODE_INVALID"
    assert official.permission_patches == []
    assert not [item for item in official.requests if item["path"] == "/chat/"]


async def test_existing_session_skips_permission_apply(tmp_path: Path) -> None:
    """既有会话不经 send 落档：切档唯一入口是 permission-mode 路由。"""
    official = RecordingOfficialClient()
    service = _service(tmp_path, official, RecordingSpaces([200]))
    await service.send(_command(owner_type="session", owner_id="session-1"))
    assert official.permission_patches == []


async def test_explicit_attachment_ref_is_written_before_send_and_filled_after(
    tmp_path: Path,
) -> None:
    """五轮反馈契约：投影文本含裸 id、块 ID 保留 attref_ 前缀、ref 与块 ID 一致。"""
    db = tmp_path / "platform.db"
    init_databases(tmp_path)
    attachment_id = _attachment(AttachmentStore(db), tmp_path)
    record = AttachmentStore(db).get(ACCOUNT, attachment_id)
    assert record is not None

    class InspectOfficial(RecordingOfficialClient):
        async def send_chat(
            self, agent_id: str, session_id: str, message: dict[str, Any]
        ) -> dict[str, Any]:
            refs = ChatStore(db).get(CMID)
            assert refs is not None
            from uwork_kernel.platform.db import connect_db

            with connect_db(db) as conn:
                row = conn.execute(
                    "SELECT source_message_id, source_block_id FROM business_chat_attachment_ref"
                    " WHERE attachment_id=?",
                    (attachment_id,),
                ).fetchone()
            assert row is not None and row[0] == ""
            return await super().send_chat(agent_id, session_id, message)

    official = InspectOfficial()
    service = _service(tmp_path, official, RecordingSpaces([200]))
    result = await service.send(
        _command(owner_type="draft", owner_id="draft-1", attachments=[attachment_id])
    )
    sent = next(r["input"] for r in official.requests if r["path"] == "/chat/")
    blocks = sent["content"]
    attachment_block = blocks[-1]
    assert attachment_block["type"] == "text"
    # 投影文本＝裸 id 结构行（无 attref_ 前缀）
    expected_text = (
        f"[附件] {record.name}（attachment_id={attachment_id}，{record.mime}，{record.size} 字节）"
    )
    assert attachment_block["text"] == expected_text
    assert not any(f"attref_{attachment_id}" in str(block.get("text", "")) for block in blocks)
    # 块 ID 保留 attref_<id>（UI 真源＝ref 表按块 ID 关联）
    assert attachment_block["id"] == f"attref_{attachment_id}"
    # ref source_block_id 与消息附件块 ID 一致（显式映射写入，非文本键反查）
    ref = AttachmentStore(db).list_refs(attachment_id)[0]
    assert ref[1] == f"attref_{attachment_id}"
    assert sent["metadata"]["client_message_id"] == CMID
    assert result.status == "accepted"
    assert AttachmentStore(db).list_refs(attachment_id)[0][0] == official.messages[0]["id"]
    # send accepted 后随消息附件落库为 attached（§13.2 ready→attached）
    assert AttachmentStore(db).get(ACCOUNT, attachment_id).status == "attached"


async def test_attachment_projection_maps_multiple_attachments_explicitly(
    tmp_path: Path,
) -> None:
    """多附件：每附件独立结构行＋块 ID＝attref_<id>；ref 逐条对应不串位。"""
    db = tmp_path / "platform.db"
    init_databases(tmp_path)
    store = AttachmentStore(db)
    first = _attachment(store, tmp_path)
    second_source = tmp_path / "notes.txt"
    second_source.write_bytes(b"notes")
    stat = second_source.stat()
    second_record, _ = store.register(
        ACCOUNT,
        "draft",
        "draft-1",
        real_path=str(second_source.resolve()),
        device_id="device-1",
        file_identity=(
            f"{second_source.resolve()}:device-1:{stat.st_ino}:{stat.st_size}:{stat.st_mtime_ns}"
        ),
        name="notes.txt",
        size=stat.st_size,
        mime="text/plain",
        status="ready",
    )
    official = RecordingOfficialClient()
    service = _service(tmp_path, official, RecordingSpaces([200]))
    result = await service.send(
        _command(
            owner_type="draft", owner_id="draft-1", attachments=[first, second_record.attachment_id]
        )
    )
    assert result.status == "accepted"
    sent = next(r["input"] for r in official.requests if r["path"] == "/chat/")
    blocks = sent["content"]
    assert len(blocks) == 3  # 正文＋两附件行
    attachment_blocks = blocks[1:]
    first_record = store.get(ACCOUNT, first)
    second_view = store.get(ACCOUNT, second_record.attachment_id)
    assert attachment_blocks[0]["id"] == f"attref_{first}"
    assert attachment_blocks[1]["id"] == f"attref_{second_record.attachment_id}"
    assert first_record is not None and second_view is not None
    assert attachment_blocks[0]["text"] == (
        f"[附件] {first_record.name}（attachment_id={first}，{first_record.mime}，"
        f"{first_record.size} 字节）"
    )
    assert attachment_blocks[1]["text"] == (
        f"[附件] {second_view.name}（attachment_id={second_record.attachment_id}，"
        f"{second_view.mime}，{second_view.size} 字节）"
    )
    refs_first = store.list_refs(first)[0]
    refs_second = store.list_refs(second_record.attachment_id)[0]
    assert refs_first[1] == f"attref_{first}"
    assert refs_second[1] == f"attref_{second_record.attachment_id}"


async def test_draft_attachment_row_migrates_to_session_on_bind(tmp_path: Path) -> None:
    """草稿→会话绑定后：附件登记行归属迁到会话，注入模型的附件行 ID 与登记行一致。"""
    db = tmp_path / "platform.db"
    init_databases(tmp_path)
    store = AttachmentStore(db)
    attachment_id = _attachment(store, tmp_path)
    official = RecordingOfficialClient()
    service = _service(tmp_path, official, RecordingSpaces([200]))

    result = await service.send(
        _command(owner_type="draft", owner_id="draft-1", attachments=[attachment_id])
    )

    assert result.status == "accepted"
    record = store.get(ACCOUNT, attachment_id)
    assert record is not None
    assert (record.owner_type, record.owner_id) == ("session", result.session_id)
    sent = next(r["input"] for r in official.requests if r["path"] == "/chat/")
    attachment_block = sent["content"][-1]
    assert attachment_block["id"] == f"attref_{attachment_id}"
    assert f"attachment_id={attachment_id}" in attachment_block["text"]
    assert store.list_refs(attachment_id)[0][1] == f"attref_{attachment_id}"


async def test_same_file_keeps_attachment_id_across_draft_rotation(tmp_path: Path) -> None:
    """同文件重复登记 ID 稳定：草稿轮换后同一文件仍是同一 attachment_id 并随绑定迁会话。"""
    db = tmp_path / "platform.db"
    init_databases(tmp_path)
    store = AttachmentStore(db)
    first = _attachment(store, tmp_path, owner_id="draft-1")
    second = _attachment(store, tmp_path, owner_id="draft-2")

    assert second == first  # 跨草稿 owner 复用：ID 不变
    assert store.count_active(ACCOUNT, "draft", "draft-1") == 0
    assert store.count_active(ACCOUNT, "draft", "draft-2") == 1

    official = RecordingOfficialClient()
    service = _service(tmp_path, official, RecordingSpaces([200]))
    result = await service.send(
        _command(owner_type="draft", owner_id="draft-2", attachments=[second])
    )

    assert result.status == "accepted"
    record = store.get(ACCOUNT, second)
    assert record is not None
    assert (record.owner_type, record.owner_id) == ("session", result.session_id)
    sent = next(r["input"] for r in official.requests if r["path"] == "/chat/")
    assert f"attachment_id={second}" in sent["content"][-1]["text"]


async def test_attachment_is_revalidated_and_unregistered_attachment_dropped(
    tmp_path: Path,
) -> None:
    """文件身份失效仍拒绝；登记行缺失（无登记依据）不注入模型上下文且不抛全局错。"""
    db = tmp_path / "platform.db"
    init_databases(tmp_path)
    attachments = AttachmentStore(db)
    attachment_id = _attachment(attachments, tmp_path)
    Path(attachments.get(ACCOUNT, attachment_id).real_path).unlink()
    official = RecordingOfficialClient()
    service = _service(tmp_path, official, RecordingSpaces([200]))
    with pytest.raises(Exception) as caught:
        await service.send(
            _command(owner_type="draft", owner_id="draft-1", attachments=[attachment_id])
        )
    assert getattr(caught.value, "code", None) == "ATTACHMENT_STALE"
    assert not [r for r in official.requests if r["path"] == "/chat/"]

    # 登记行不存在：fail-closed 于执行边界——附件行不注入模型上下文，发送不失败。
    result = await service.send(_command(cmid=CMID2, attachments=["foreign"]))
    assert result.status == "accepted"
    sent = next(r["input"] for r in official.requests if r["path"] == "/chat/")
    assert len(sent["content"]) == 1  # 只有正文，无附件行
    assert attachments.list_refs("foreign") == []


async def test_confirmed_absent_retry_reuses_message_and_attachment_block_ids(
    tmp_path: Path,
) -> None:
    db = tmp_path / "platform.db"
    init_databases(tmp_path)
    attachment_id = _attachment(AttachmentStore(db), tmp_path)
    official = RecordingOfficialClient(unknown_chat=True, status_after_timeout="idle")
    service = _service(tmp_path, official, RecordingSpaces([200]))
    command = _command(owner_type="draft", owner_id="draft-1", attachments=[attachment_id])
    assert (await service.send(command)).status == "unknown"
    assert (await service.reconcile(CMID)).status == "prepared"
    first = official._sent_message()
    official.unknown_chat = False
    assert (await service.send(command)).status == "accepted"
    second = [r["input"] for r in official.requests if r["path"] == "/chat/"][-1]
    assert first["id"] == second["id"]
    assert first["content"][-1]["id"] == second["content"][-1]["id"]
    refs = AttachmentStore(db).list_refs(attachment_id)
    assert len(refs) == 1 and refs[0][0] == second["id"]


async def test_concurrent_same_command_dispatches_once(tmp_path: Path) -> None:
    official = RecordingOfficialClient()
    service = _service(tmp_path, official, RecordingSpaces([200]))
    results = await asyncio.gather(*(service.send(_command()) for _ in range(5)))
    assert {result.status for result in results} == {"accepted"}
    assert official.chat_count == 1


async def test_denied_attachment_cannot_be_revalidated_to_ready(tmp_path: Path) -> None:
    db = tmp_path / "platform.db"
    init_databases(tmp_path)
    attachments = AttachmentStore(db)
    attachment_id = _attachment(attachments, tmp_path)
    attachments.validate(ACCOUNT, attachment_id, status="denied", availability="denied")
    official = RecordingOfficialClient()
    service = _service(tmp_path, official, RecordingSpaces([200]))
    with pytest.raises(Exception) as caught:
        await service.send(
            _command(owner_type="draft", owner_id="draft-1", attachments=[attachment_id])
        )
    assert getattr(caught.value, "code", None) == "ATTACHMENT_DENIED"
    assert attachments.get(ACCOUNT, attachment_id).status == "denied"
    assert not [item for item in official.requests if item["path"] == "/chat/"]


async def test_timeout_is_unknown_and_reconcile_never_posts_chat(tmp_path: Path) -> None:
    official = RecordingOfficialClient(unknown_chat=True, status_after_timeout="unknown")
    service = _service(tmp_path, official, RecordingSpaces([200]))
    unknown = await service.send(_command())
    replay = await service.send(_command())
    assert unknown.status == replay.status == "unknown"
    assert unknown.error_code == "CHAT_RESULT_UNKNOWN"
    reconciled = await service.reconcile(CMID)
    assert reconciled.status == "unknown"
    assert official.chat_count == 1


async def test_reconcile_confirmed_absence_restores_prepared_without_posting(
    tmp_path: Path,
) -> None:
    official = RecordingOfficialClient(unknown_chat=True, status_after_timeout="idle")
    service = _service(tmp_path, official, RecordingSpaces([200]))
    assert (await service.send(_command())).status == "unknown"
    reconciled = await service.reconcile(CMID)
    assert reconciled.status == "prepared"
    assert reconciled.error_code is None
    assert official.chat_count == 1
    assert service.pending("session", "session-1")[0].client_message_id == CMID


async def test_reconcile_repairs_stale_parked_before_restore(tmp_path: Path) -> None:
    """unknown 行对账时若官方为陈旧停驻，先收尾再恢复 prepared（不死循环）。"""
    official = RecordingOfficialClient(unknown_chat=True, status_after_timeout="idle")
    service = _service(tmp_path, official, RecordingSpaces([200]))
    assert (await service.send(_command())).status == "unknown"
    official.status_after_timeout = "awaiting_permission"
    official.interrupted.clear()

    reconciled = await service.reconcile(CMID)

    assert reconciled.status == "prepared"
    assert official.interrupted == [("agent-1", "session-1")]
    assert official.chat_count == 1


async def test_reconcile_recovers_queue_item_and_attachment_message_id(tmp_path: Path) -> None:
    db = tmp_path / "platform.db"
    init_databases(tmp_path)
    attachment_id = _attachment(AttachmentStore(db), tmp_path)
    official = RecordingOfficialClient(unknown_chat=True, queue_after_timeout=True)
    service = _service(tmp_path, official, RecordingSpaces([200]))
    await service.send(
        _command(owner_type="draft", owner_id="draft-1", attachments=[attachment_id])
    )
    result = await service.reconcile(CMID)
    assert result.status == "accepted" and result.queue_item_id == "queue-1"
    assert AttachmentStore(db).list_refs(attachment_id)[0][0]
    # 对账回填 accepted 后随消息附件落库为 attached（§13.2 ready→attached）
    assert AttachmentStore(db).get(ACCOUNT, attachment_id).status == "attached"
    assert official.chat_count == 1


async def test_reconcile_finds_history_and_draft_session_without_resend(tmp_path: Path) -> None:
    official = RecordingOfficialClient(
        unknown_chat=True,
        history_after_timeout=True,
        workspace_id=draft_workspace_id(ACCOUNT, "draft-1"),
    )
    service = _service(tmp_path, official, RecordingSpaces([200, 200]))
    await service.send(_command(owner_type="draft", owner_id="draft-1"))
    # 模拟官方侧会话已被换名重建：对账须按工作区实例找回该会话
    official.sessions = [
        {
            "id": "recovered-session",
            "agent_id": "agent-1",
            "config": {"workspace_id": draft_workspace_id(ACCOUNT, "draft-1")},
        }
    ]
    from uwork_kernel.platform.db import tx_db

    with tx_db(tmp_path / "platform.db") as conn:
        conn.execute(
            "UPDATE business_chat_dispatch SET session_id=NULL, agent_id=NULL,"
            " owner_type='draft', owner_id='draft-1', bind_status=NULL"
            " WHERE client_message_id=?",
            (CMID,),
        )
    result = await service.reconcile(CMID)
    assert result.status == "accepted" and result.session_id == "recovered-session"
    assert not hasattr(result, "reply_id")  # 派发不承载轮次 ID（§8.17.1）
    # 轮次关联按会话：同会话 pending 轮可独立关联，不依赖派发列。
    PendingReplyStore(tmp_path / "platform.db").upsert_started(
        "reply-reconciled", "recovered-session", billable=False, batch_state="no",
    )
    associated = [
        item for item in PendingReplyStore(tmp_path / "platform.db").list_nonterminal()
        if item.session_id == result.session_id
    ]
    assert [item.reply_id for item in associated] == ["reply-reconciled"]
    assert official.chat_count == 1


async def test_pending_lists_only_unfinished_owner_dispatches(tmp_path: Path) -> None:
    official = RecordingOfficialClient(unknown_chat=True)
    service = _service(tmp_path, official, RecordingSpaces([200]))
    await service.send(_command())
    await service.send(_command(cmid=CMID2))
    pending = service.pending("session", "session-1")
    assert [item.client_message_id for item in pending] == [CMID, CMID2]
    assert service.pending("session", "other") == []


async def test_store_conflict_exception_retains_product_code(tmp_path: Path) -> None:
    init_databases(tmp_path)
    store = ChatStore(tmp_path / "platform.db")
    store.put_prepared(
        account_id=ACCOUNT,
        client_message_id=CMID,
        owner_type="session",
        owner_id="session-1",
        payload_json='{"text":"a"}',
    )
    with pytest.raises(ChatDispatchConflict) as caught:
        store.put_prepared(
            account_id=ACCOUNT,
            client_message_id=CMID,
            owner_type="session",
            owner_id="session-1",
            payload_json='{"text":"b"}',
        )
    assert caught.value.code == "CHAT_DISPATCH_CONFLICT"


def test_platform_and_byok_resolve_without_exposing_secret(tmp_path: Path) -> None:
    db = tmp_path / "platform.db"
    init_databases(tmp_path)
    models = CustomModelStore(db)
    secrets = CustomModelSecretStore()
    row = models.create(
        label="本地模型",
        provider="openai",
        protocol="openai",
        base_url="http://127.0.0.1:9/v1",
        upstream_model="local-model",
        context_size=32000,
        supports_thinking=False,
        credential_id="cred-local",
    )
    resolver = ModelConfigResolver(models, secrets)
    platform = resolver.resolve("qwen-flash")
    assert platform["credential_id"] == "uwork-platform-gateway"
    assert platform["billable"] is True
    assert platform["credential_data"]["base_url"].endswith("/api/v1/model-gateway/v1")
    with pytest.raises(ModelConfigUnavailable) as caught:
        resolver.resolve(f"byok:{row.id}")
    assert caught.value.code == "CUSTOM_MODEL_SECRET_MISSING"
    secrets.put(row.id, "")
    with pytest.raises(ModelConfigUnavailable) as caught:
        resolver.resolve(f"byok:{row.id}")
    assert caught.value.code == "CUSTOM_MODEL_SECRET_MISSING"
    secrets.put(row.id, "sk-secret")
    byok = resolver.resolve(f"byok:{row.id}")
    assert byok["model"] == "local-model" and byok["billable"] is False
    assert "sk-secret" not in json.dumps(byok)
    assert "api_key" not in byok["config"]
    models.update(row.id, enabled=False)
    with pytest.raises(ModelConfigUnavailable) as caught:
        resolver.resolve(f"byok:{row.id}")
    assert caught.value.code == "CUSTOM_MODEL_NOT_FOUND"


async def test_official_client_uses_only_asgi_and_authenticated_headers() -> None:
    app = FastAPI()
    seen: list[tuple[str, str, str | None]] = []
    interrupts: list[str | None] = []

    @app.api_route("/{path:path}", methods=["GET", "POST", "PATCH", "DELETE"])
    async def route(path: str, request: Request) -> dict[str, Any]:
        seen.append((request.method, path.strip("/"), request.headers.get("x-user-id")))
        assert request.headers["x-uwork-kernel-ticket"] == "ticket-valid"
        if path.strip("/") == "sessions/session-1/interrupt":
            interrupts.append(request.query_params.get("agent_id"))
        if request.method == "GET" and path.strip("/") == "agent":
            return {"agents": [{"id": "agent-1", "data": {"name": "专家工作台"}}]}
        if request.method == "POST" and path.strip("/") == "agent":
            return {"agent_id": "agent-1"}
        if request.method == "DELETE":
            return Response(status_code=204)
        return {"ok": True}

    official = OfficialClient(app, ACCOUNT, ticket="ticket-valid")
    await official.ensure_agent("专家工作台")
    await official.list_sessions("agent-1")
    with pytest.raises(OfficialClientError):
        await official._request("GET", "/sessions/s/stream")
    assert seen == [
        ("GET", "agent", ACCOUNT),
        ("GET", "sessions", ACCOUNT),
    ]
    await official.patch_session(
        "agent-1",
        "session-1",
        {
            "type": "uwork_gateway_credential",
            "credential_id": "cred-1",
            "model": "qwen-flash",
            "parameters": {},
        },
    )
    assert seen[-1] == ("PATCH", "sessions/session-1", ACCOUNT)
    await official.delete_session("agent-1", "session-1")
    assert seen[-1] == ("DELETE", "sessions/session-1", ACCOUNT)
    await official.interrupt("agent-1", "session-1")
    assert seen[-1] == ("POST", "sessions/session-1/interrupt", ACCOUNT)
    assert interrupts == ["agent-1"]


async def test_agent_create_unknown_recovers_by_name() -> None:
    app = FastAPI()
    attempted = False

    @app.post("/agent/")
    async def create_agent() -> Response:
        nonlocal attempted
        attempted = True
        return Response(status_code=500)

    @app.get("/agent/")
    async def list_agents() -> dict[str, Any]:
        agents = [{"id": "agent-created", "data": {"name": "专家工作台"}}] if attempted else []
        return {"agents": agents}

    official = OfficialClient(app, ACCOUNT, ticket="ticket-valid")
    assert await official.ensure_agent() == "agent-created"


def test_official_client_creates_real_public_agent_credential_and_session(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from fastapi.testclient import TestClient

    from uwork_kernel.assembly.app import build_app

    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path / "data-root"))
    account_id = "qz4m2xk7ab3c"
    app = build_app(tmp_path / "data-root", SECRET, account_id=account_id)
    config = ModelConfigResolver(
        CustomModelStore(tmp_path / "platform.db"), CustomModelSecretStore()
    ).resolve("qwen-flash")
    with TestClient(app):
        official = OfficialClient(app, account_id, secret=SECRET)

        async def exercise() -> tuple[str, str, str]:
            agent_id = await official.ensure_agent()
            credential_id = await official.ensure_credential(config["credential_data"])
            resolved = {**config["config"], "credential_id": credential_id}
            session_id = await official.ensure_session(agent_id, resolved, "workspace-official")
            return agent_id, credential_id, session_id

        agent_id, credential_id, session_id = asyncio.run(exercise())
        assert agent_id and credential_id and session_id
        credentials = asyncio.run(official._request("GET", "/credential/"))["credentials"]
        credential = next(item for item in credentials if item["id"] == credential_id)
        assert credential["data"]["base_url"].endswith("/api/v1/model-gateway/v1")
        asyncio.run(
            official._request(
                "PATCH",
                f"/credential/{credential_id}",
                json={
                    "data": {
                        **config["credential_data"],
                        "base_url": "http://127.0.0.1:9/v1",
                    }
                },
            )
        )
        assert asyncio.run(official.ensure_credential(config["credential_data"])) == credential_id
        credentials = asyncio.run(official._request("GET", "/credential/"))["credentials"]
        credential = next(item for item in credentials if item["id"] == credential_id)
        assert credential["data"]["base_url"].endswith("/api/v1/model-gateway/v1")
        sessions = asyncio.run(official.list_sessions(agent_id))
        session = next(item["session"] for item in sessions if item["session"]["id"] == session_id)
        assert session["config"]["chat_model_config"]["credential_id"] == credential_id


def test_attachments_use_existing_store_schema(tmp_path: Path) -> None:
    init_databases(tmp_path)
    store = AttachmentStore(tmp_path / "platform.db")
    assert store.list_by_owner(ACCOUNT, "draft", "draft-1") == []


def test_attachment_ids_over_fifty_are_rejected_at_payload_boundary() -> None:
    """50 项活跃引用上限在载荷边界锁定（pydantic 422 面）。"""
    with pytest.raises(ValidationError):
        SendCommand.model_validate(
            {
                "client_message_id": "11111111-1111-4111-8111-111111111111",
                "owner_type": "draft",
                "owner_id": "draft-limit",
                "payload": {
                    "text": "超限",
                    "model_id": "model-1",
                    "attachment_ids": [f"att-{index}" for index in range(51)],
                },
            }
        )
    command = SendCommand.model_validate(
        {
            "client_message_id": "22222222-2222-4222-8222-222222222222",
            "owner_type": "draft",
            "owner_id": "draft-limit",
            "payload": {
                "text": "恰好五十",
                "model_id": "model-1",
                "attachment_ids": [f"att-{index}" for index in range(50)],
            },
        }
    )
    assert len(command.payload.attachment_ids) == 50


async def test_orphaned_accepted_dispatch_is_marked_failed_on_read(
    tmp_path: Path,
) -> None:
    """§8.17.7 无痕失活支：无队列项、无未收尾轮、历史无后续助手 → failed。"""
    official = RecordingOfficialClient()
    service = _service(tmp_path, official, RecordingSpaces([200]))
    await service.send(_command(owner_type="session", owner_id="session-1"))
    orphaned = await service.read(CMID)
    assert orphaned.status == "failed"
    assert orphaned.error_code == "CHAT_DISPATCH_ORPHANED"
    chat_count = official.chat_count
    retried = await service.send(_command(owner_type="session", owner_id="session-1"))
    assert retried.status == "failed"  # 同幂等键不重发；重试必须新幂等键
    assert official.chat_count == chat_count


async def test_setup_failed_dispatch_records_terminal_fact_and_fails(
    tmp_path: Path,
) -> None:
    """§8.17.7 装配失败支：官方已写失败终态轮、本地未开轮 → 补记终态事实＋派发 failed。"""
    official = RecordingOfficialClient()
    service = _service(tmp_path, official, RecordingSpaces([200]))
    await service.send(_command(owner_type="session", owner_id="session-1"))
    official.messages.append(
        {"id": "reply-setup", "role": "assistant", "finished_reason": "error", "metadata": {}}
    )

    settled = await service.read(CMID)

    assert settled.status == "failed"
    assert settled.error_code == "CHAT_DISPATCH_SETUP_FAILED"
    fact = PendingReplyStore(tmp_path / "platform.db").get("reply-setup")
    assert fact is not None
    assert fact.run_state == "terminal"
    assert fact.close_finished_reason == "error"
    assert fact.stop_reason == "error"
    assert fact.billable is False
    assert fact.batch_state == "no"


async def test_failed_reply_not_adjacent_is_orphan_not_setup_failure(
    tmp_path: Path,
) -> None:
    """§8.17.7 归属证据：失败终态轮不紧邻本受理 → 受理失活（孤儿），不冒认他人轮。"""
    official = RecordingOfficialClient()
    service = _service(tmp_path, official, RecordingSpaces([200]))
    await service.send(_command(owner_type="session", owner_id="session-1"))
    await service.send(_command(cmid=CMID2, owner_type="session", owner_id="session-1"))
    # 官方历史：第一条受理无终态轮，其后是第二条受理的失败终态轮
    official.messages.append(
        {"id": "reply-late", "role": "assistant", "finished_reason": "error", "metadata": {}}
    )

    first = await service.read(CMID)
    second = await service.read(CMID2)

    assert first.status == "failed"
    assert first.error_code == "CHAT_DISPATCH_ORPHANED"
    assert second.status == "failed"
    assert second.error_code == "CHAT_DISPATCH_SETUP_FAILED"
    fact = PendingReplyStore(tmp_path / "platform.db").get("reply-late")
    assert fact is not None
    assert fact.close_finished_reason == "error"


async def test_running_session_or_history_evidence_keeps_dispatch_accepted(
    tmp_path: Path,
) -> None:
    official = RecordingOfficialClient()
    service = _service(tmp_path, official, RecordingSpaces([200]))
    await service.send(_command(owner_type="session", owner_id="session-1"))
    official.status_after_timeout = "running"
    assert (await service.read(CMID)).status == "accepted"

    official.status_after_timeout = "idle"
    sent = official._sent_message()
    official.messages = [sent, {
        "id": "reply-1", "role": "assistant",
        "content": [{"type": "text", "text": "done"}],
    }]
    assert (await service.read(CMID)).status == "accepted"
