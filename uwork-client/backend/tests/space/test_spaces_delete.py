"""任务与工作空间永久删除判据（聊天窗口重设计 Task 17；设计 §14、软件设计 §8.15）。

红测形状取自计划 Task 17 Step 1（helper 与八条判据），另补前置拒绝与端点
映射判据：

- 永久删除不删用户磁盘文件、不调 Workspace.reset()；settle outbox 全状态
  （pending/sent/acked/dead）保留；重复删除幂等；
- 官方不存在＝already_deleted；5xx 后复查不存在同口径；托管会话拒绝；
- 空间删除全量预检零改动；逐会话删除可续跑（失败保留剩余行）；
- 记忆清理失败写 warning 审计且保留空间行供重试。
"""

from __future__ import annotations

import secrets
import sqlite3
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI

from uwork_kernel.api.delete import build_spaces_delete_router
from uwork_kernel.platform.audit import AuditWriter
from uwork_kernel.platform.db import init_databases
from uwork_kernel.space.delete import (
    DeleteSessionCommand,
    LocalCleanupError,
    MemoryCleanupError,
    OfficialDeleteUnavailable,
    SessionDeleteBlocked,
    SessionDeleteService,
)
from uwork_kernel.space.delete_space import (
    DeleteSpaceCommand,
    SpaceDeleteBlocked,
    SpaceDeleteService,
)

ACCOUNT = "qz4m2xk7ab3c"


# ---------------------------------------------------------------------------
# 夹具与 helper（计划 Task 17 Step 1 形状）
# ---------------------------------------------------------------------------


@pytest.fixture()
def platform_db(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """全量本地 schema（business_space＋聊天执行域）隔离在临时数据根。"""
    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path / "data-root"))
    account_dir = tmp_path / "data-root" / "accounts" / ACCOUNT
    init_databases(account_dir)
    return account_dir / "platform.db"


def local_rows_remaining(db_path: Path, session_id: str) -> int:
    with sqlite3.connect(db_path) as conn:
        return int(
            conn.execute(
                "SELECT COUNT(*) FROM business_space_session WHERE session_id = ?",
                (session_id,),
            ).fetchone()[0]
        )


def space_exists(db_path: Path, space_id: str) -> bool:
    with sqlite3.connect(db_path) as conn:
        return (
            conn.execute(
                "SELECT 1 FROM business_space WHERE id = ?", (space_id,),
            ).fetchone()
            is not None
        )


def seed_space(
    db_path: Path,
    space_id: str,
    session_ids: list[str],
    *,
    kind: str = "normal",
    owner_type: str = "account",
) -> None:
    with sqlite3.connect(db_path) as conn:
        conn.execute(
            "INSERT INTO business_space "
            "(id, owner_type, owner_id, name, kind, default_session_id, status, "
            " cloud_version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, "
            " 'active', ?, '2026-11-29T00:00:00Z', '2026-11-29T00:00:00Z')",
            (
                space_id,
                owner_type,
                ACCOUNT,
                space_id,
                kind,
                session_ids[0] if kind == "default" and session_ids else None,
                1 if owner_type == "organization" else None,
            ),
        )
        for session_id in session_ids:
            conn.execute(
                "INSERT INTO business_space_session "
                "(session_id, workspace_id, space_id, execution_root, device_id, "
                " created_at) VALUES (?, ?, ?, ?, 'device-1', '2026-11-29T00:00:00Z')",
                (session_id, f"uwdraft_{session_id}", space_id, f"/official/{session_id}"),
            )


def remaining_session_ids(db_path: Path, space_id: str) -> list[str]:
    with sqlite3.connect(db_path) as conn:
        return [
            str(row[0])
            for row in conn.execute(
                "SELECT session_id FROM business_space_session WHERE space_id = ? "
                "ORDER BY session_id",
                (space_id,),
            )
        ]


def outbox_statuses(db_path: Path, reply_prefix: str) -> list[str]:
    with sqlite3.connect(db_path) as conn:
        return [
            str(row[0])
            for row in conn.execute(
                "SELECT status FROM business_settle_outbox WHERE reply_id LIKE ? "
                "ORDER BY rowid",
                (f"{reply_prefix}%",),
            )
        ]


def seed_settle_outbox(
    db_path: Path, reply_prefix: str, statuses: list[str]
) -> None:
    """按状态各插一行 business_settle_outbox（reply_id=前缀＋状态，其余最小合法值）。"""
    with sqlite3.connect(db_path) as conn:
        for status in statuses:
            conn.execute(
                "INSERT INTO business_settle_outbox "
                "(id, reply_id, payload_json, status, attempt_count, "
                " next_attempt_at, created_at) VALUES (?, ?, '{}', ?, 0, "
                "'2026-11-29T00:00:00Z', '2026-11-29T00:00:00Z')",
                (secrets.token_hex(6), f"{reply_prefix}{status}", status),
            )


def seed_pending(
    db_path: Path,
    reply_id: str,
    session_id: str,
    *,
    run_state: str = "running",
    billable: bool = False,
) -> None:
    with sqlite3.connect(db_path) as conn:
        conn.execute(
            "INSERT INTO business_pending_reply (reply_id, session_id, billable,"
            " batch_state, admission_status, run_state, local_version, started_at)"
            " VALUES (?, ?, ?, 'unknown', 'accepted', ?, 1, '2026-11-29T00:00:00Z')",
            (reply_id, session_id, int(billable), run_state),
        )


def seed_edit_dispatch(
    db_path: Path,
    session_id: str,
    status: str = "dispatching",
    *,
    operation: str = "edit_resend",
) -> None:
    with sqlite3.connect(db_path) as conn:
        conn.execute(
            "INSERT INTO business_chat_dispatch (client_message_id, account_id,"
            " owner_type, owner_id, payload_json, payload_digest, operation,"
            " status, session_id, agent_id, created_at, updated_at)"
            " VALUES (?, ?, 'session', ?, '{}', 'digest', ?, ?, ?,"
            " 'agent-1', '2026-11-29T00:00:00Z', '2026-11-29T00:00:00Z')",
            (secrets.token_hex(6), ACCOUNT, session_id, operation, status, session_id),
        )


def seed_attachment(db_path: Path, session_id: str, attachment_id: str) -> None:
    """按 session owner 播种一条附件行（§14.4 三数量判据用）。"""
    with sqlite3.connect(db_path) as conn:
        conn.execute(
            "INSERT INTO business_chat_attachment (account_id, owner_type, owner_id,"
            " attachment_id, real_path, device_id, file_identity, name, size, mime,"
            " added_at, status) VALUES (?, 'session', ?, ?, ?, 'device-1', 'id-1',"
            " 'a.bin', 1, 'application/octet-stream', '2026-11-29T00:00:00Z', 'ready')",
            (ACCOUNT, session_id, attachment_id, f"/bind/{attachment_id}"),
        )


def seed_folder_binding(db_path: Path, space_id: str, folder_id: str) -> None:
    """播种一条空间文件夹绑定行（§14.4 绑定数量判据用）。"""
    with sqlite3.connect(db_path) as conn:
        conn.execute(
            "INSERT INTO business_space_folder (id, space_id, path, real_path,"
            " mode, is_primary, device_id, added_at) VALUES (?, ?, ?, ?,"
            " 'readwrite', 0, 'device-1', '2026-11-29T00:00:00Z')",
            (folder_id, space_id, f"/bind/{folder_id}", f"/bind/{folder_id}"),
        )


class RecordingOfficialClient:
    """删除面官方替身（计划 Task 17 Step 1 形状；协议＝删除服务官方面）。"""

    def __init__(
        self,
        session_id: str = "s-1",
        queue_item_id: str = "q-1",
        workspace_id: str = "w-1",
        *,
        missing: bool = False,
        delete_status: int = 204,
        missing_after_delete: bool = False,
        management_kind: str = "session",
        fail_once_session: str | None = None,
        queue_items: list[dict] | None = None,
        session_status: str = "idle",
    ) -> None:
        self.session_id = session_id
        self.queue_item_id = queue_item_id
        self.workspace_id = workspace_id
        self.missing = missing
        self.delete_status = delete_status
        self.missing_after_delete = missing_after_delete
        self.management_kind = management_kind
        self.fail_once_session = fail_once_session
        self.queue_items = queue_items if queue_items is not None else []
        self.session_status = session_status
        self.requests: list[dict] = []
        self.deleted: list[tuple[str, str]] = []
        self.delete_attempts = 0
        self._deleted_ids: set[str] = set()

    def _missing_for(self, session_id: str) -> bool:
        """按会话判定不存在：全局 missing 或该会话已被本替身删除。"""
        return self.missing or session_id in self._deleted_ids

    async def locate_session(self, session_id: str) -> dict | None:
        self.requests.append({"method": "GET", "path": "/sessions/?agent_id=a"})
        if self._missing_for(session_id):
            return None
        return {"agent_id": "agent-1", "session": {"id": session_id}}

    async def session_view(self, agent_id: str, session_id: str) -> dict | None:
        self.requests.append({"method": "GET", "path": f"/sessions/{session_id}/status"})
        if self._missing_for(session_id):
            return None
        return {
            "id": session_id,
            "status": self.session_status,
            "management_kind": self.management_kind,
        }

    async def queue(self, agent_id: str, session_id: str) -> list[dict]:
        self.requests.append({"method": "GET", "path": "/chat/queue"})
        return list(self.queue_items)

    async def delete_session(self, agent_id: str, session_id: str) -> bool:
        self.delete_attempts += 1
        self.requests.append({"method": "DELETE", "path": f"/sessions/{session_id}"})
        self.deleted.append((agent_id, session_id))
        if session_id == self.fail_once_session:
            self.fail_once_session = None
            raise OfficialDeleteUnavailable(session_id)
        if self.delete_status >= 500:
            self.missing = self.missing_after_delete
            raise OfficialDeleteUnavailable(session_id)
        if self._missing_for(session_id) or self.delete_status == 404:
            return False
        self._deleted_ids.add(session_id)
        return True


class RecordingAttachmentCleanup:
    def __init__(self, fail_first: bool = False) -> None:
        self.cleaned: list[tuple[str, str]] = []
        self.fail_first = fail_first

    def cleanup_owner(self, account_id: str, owner_type: str, owner_id: str) -> None:
        if self.fail_first:
            self.fail_first = False
            raise LocalCleanupError(owner_id)
        self.cleaned.append((owner_type, owner_id))


class RecordingMemoryCleanup:
    def __init__(self, fail: bool = False) -> None:
        self.closed: list[str] = []
        self.cleaned_dirs: list[str] = []
        self.fail = fail

    async def close_space(self, space_id: str) -> None:
        if self.fail:
            raise MemoryCleanupError(space_id)
        self.closed.append(space_id)

    def cleanup_directory(self, space_id: str) -> None:
        if self.fail:
            raise MemoryCleanupError(space_id)
        self.cleaned_dirs.append(space_id)


class RecordingAudit:
    def __init__(self) -> None:
        self.events: list[tuple[str, dict]] = []

    def append(self, conn: sqlite3.Connection, event_type: str, payload: dict) -> None:
        self.events.append((event_type, dict(payload)))

    def has_warning(self, event_type: str, warning: str) -> bool:
        return any(
            kind == event_type and warning in payload.get("warnings", [])
            for kind, payload in self.events
        )


class RecordingDeleteGuard:
    """空间删除的逐会话守卫替身（preflight/delete 两步协议）。"""

    def __init__(self, blocked: set[str] | None = None) -> None:
        self.blocked = blocked or set()
        self.deleted: list[str] = []

    async def preflight(self, session_id: str) -> None:
        if session_id in self.blocked:
            raise SessionDeleteBlocked(
                "SPACE_DELETE_BLOCKED", "会话在途或未结清，禁止删除"
            )

    async def delete(self, session_id: str) -> None:
        await self.preflight(session_id)
        self.deleted.append(session_id)


class RecordingCloud:
    """云端轮读替身：rounds 未登记的 reply 视为 open（未结清）。"""

    def __init__(self, rounds: dict[str, dict] | None = None) -> None:
        self.rounds = rounds or {}
        self.reads: list[str] = []

    async def get_round(self, reply_id: str) -> dict | None:
        self.reads.append(reply_id)
        return self.rounds.get(reply_id, {"status": "open"})


# ---------------------------------------------------------------------------
# 计划 Task 17 Step 1 红测形状（八条判据）
# ---------------------------------------------------------------------------


async def test_default_space_delete_clears_legacy_only_and_keeps_default_domain(
    platform_db: Path,
) -> None:
    """删除默认空间会话：只清遗留 memory/<space_id>，保留 memory/default。"""
    from uwork_kernel.knowledge.memory import MemoryRegistry

    db = platform_db
    account_dir = db.parent
    space_id = "spdefaaaaaa2"
    seed_space(db, space_id, ["s-def"], kind="default")
    legacy = account_dir / "memory" / space_id / ".reme" / "digest" / "personal"
    legacy.mkdir(parents=True)
    (legacy / "old.md").write_text("- 遗留\n", encoding="utf-8")
    shared = account_dir / "memory" / "default" / ".reme" / "digest" / "personal"
    shared.mkdir(parents=True)
    (shared / "keep.md").write_text("- 共享\n", encoding="utf-8")
    service = SessionDeleteService(
        account_id=ACCOUNT, db_path=db,
        official=RecordingOfficialClient(session_id="s-def", workspace_id="w"),
        attachments=RecordingAttachmentCleanup(), audit=AuditWriter(),
        memory=MemoryRegistry(account_dir),
    )

    result = await service.delete_session(
        DeleteSessionCommand(session_id="s-def", agent_id="a-1")
    )

    assert result.space_deleted is True
    assert not (account_dir / "memory" / space_id).exists()
    assert (shared / "keep.md").is_file()


async def test_normal_space_delete_cleans_own_memory_domain(platform_db: Path) -> None:
    """删除普通空间：清理自身 memory/<space_id> 记忆目录。"""
    from uwork_kernel.knowledge.memory import MemoryRegistry

    db = platform_db
    account_dir = db.parent
    space_id = "spnormalaaa2"
    seed_space(db, space_id, ["s-normal"])
    own = account_dir / "memory" / space_id / ".reme"
    (own / "digest" / "personal").mkdir(parents=True)
    (own / "digest" / "personal" / "card.md").write_text("- 空间\n", encoding="utf-8")
    service = SpaceDeleteService(
        account_id=ACCOUNT, db_path=db,
        official=RecordingOfficialClient(session_id="s-normal", workspace_id="w"),
        attachments=RecordingAttachmentCleanup(), audit=AuditWriter(),
        memory=MemoryRegistry(account_dir),
    )

    result = await service.delete_space(
        DeleteSpaceCommand(space_id=space_id, confirm=True)
    )

    assert result.session_count == 1
    assert not (account_dir / "memory" / space_id).exists()


async def test_delete_session_cleans_local_rows_but_keeps_disk_files(platform_db: Path) -> None:
    db = platform_db
    user_file = db.parent / "brief.md"
    user_file.write_text("保留", encoding="utf-8")
    seed_space(db, "sp-1", ["s-1"], kind="default")
    seed_settle_outbox(
        db, reply_prefix="s-1:", statuses=["pending", "sent", "acked", "dead"],
    )
    service = SessionDeleteService(
        account_id=ACCOUNT, db_path=db,
        official=RecordingOfficialClient(session_id="s-1", queue_item_id="q", workspace_id="w"),
        attachments=RecordingAttachmentCleanup(), audit=AuditWriter(),
        memory=RecordingMemoryCleanup(),
    )

    await service.delete_session(DeleteSessionCommand(session_id="s-1", agent_id="a-1"))

    assert user_file.exists()
    assert service.official.deleted == [("a-1", "s-1")]
    assert service.attachments.cleaned == [("session", "s-1")]
    assert outbox_statuses(db, "s-1:") == ["pending", "sent", "acked", "dead"]
    await service.delete_session(DeleteSessionCommand(session_id="s-1", agent_id="a-1"))
    assert local_rows_remaining(db, "s-1") == 0


async def test_delete_space_preflights_all_sessions_before_any_delete(platform_db: Path) -> None:
    db = platform_db
    seed_space(db, "sp-1", ["s-1", "s-busy"])
    official = RecordingOfficialClient(session_id="s-1", queue_item_id="q", workspace_id="w")
    service = SpaceDeleteService(
        account_id=ACCOUNT, db_path=db,
        official=official, sessions=RecordingDeleteGuard(blocked={"s-busy"}),
    )

    with pytest.raises(SpaceDeleteBlocked):
        await service.delete_space(DeleteSpaceCommand(space_id="sp-1", confirm=True))

    assert official.deleted == []


async def test_missing_official_session_is_already_deleted(platform_db: Path) -> None:
    db = platform_db
    seed_space(db, "sp-1", ["gone"])
    official = RecordingOfficialClient(missing=True)
    service = SessionDeleteService(
        account_id=ACCOUNT, db_path=db,
        official=official, attachments=RecordingAttachmentCleanup(), audit=AuditWriter(),
    )

    await service.delete_session(DeleteSessionCommand(session_id="gone", agent_id="a-1"))

    assert local_rows_remaining(db, "gone") == 0
    assert official.delete_attempts == 1


async def test_delete_5xx_then_missing_is_already_deleted(platform_db: Path) -> None:
    db = platform_db
    seed_space(db, "sp-1", ["s-1"])
    official = RecordingOfficialClient(delete_status=503, missing_after_delete=True)
    service = SessionDeleteService(
        account_id=ACCOUNT, db_path=db,
        official=official, attachments=RecordingAttachmentCleanup(), audit=AuditWriter(),
    )

    await service.delete_session(DeleteSessionCommand(session_id="s-1", agent_id="a-1"))

    assert local_rows_remaining(db, "s-1") == 0
    assert any(r["path"].startswith("/sessions/") for r in official.requests)


async def test_external_managed_session_delete_is_rejected(platform_db: Path) -> None:
    db = platform_db
    seed_space(db, "sp-1", ["s-team"])
    official = RecordingOfficialClient(management_kind="team")
    service = SessionDeleteService(
        account_id=ACCOUNT, db_path=db,
        official=official, attachments=RecordingAttachmentCleanup(), audit=AuditWriter(),
    )

    with pytest.raises(SessionDeleteBlocked):
        await service.delete_session(DeleteSessionCommand(session_id="s-team", agent_id="a-1"))

    assert official.deleted == []


async def test_space_delete_failure_keeps_rows_for_retry(platform_db: Path) -> None:
    db = platform_db
    seed_space(db, "sp-1", ["s-1", "s-2"])
    official = RecordingOfficialClient(fail_once_session="s-2")
    service = SpaceDeleteService(
        account_id=ACCOUNT, db_path=db, official=official,
    )

    with pytest.raises(OfficialDeleteUnavailable):
        await service.delete_space(DeleteSpaceCommand(space_id="sp-1", confirm=True))
    assert space_exists(db, "sp-1")
    assert remaining_session_ids(db, "sp-1") == ["s-2"]
    await service.delete_space(DeleteSpaceCommand(space_id="sp-1", confirm=True))
    assert not space_exists(db, "sp-1")


async def test_local_cleanup_failure_keeps_rows_for_retry(platform_db: Path) -> None:
    db = platform_db
    seed_space(db, "sp-1", ["s-1"])
    service = SessionDeleteService(
        account_id=ACCOUNT, db_path=db,
        official=RecordingOfficialClient(session_id="s-1", workspace_id="w"),
        attachments=RecordingAttachmentCleanup(fail_first=True), audit=AuditWriter(),
    )

    with pytest.raises(LocalCleanupError):
        await service.delete_session(DeleteSessionCommand(session_id="s-1", agent_id="a-1"))
    assert local_rows_remaining(db, "s-1") > 0

    retry = SessionDeleteService(
        account_id=ACCOUNT, db_path=db,
        official=RecordingOfficialClient(missing=True),
        attachments=RecordingAttachmentCleanup(), audit=AuditWriter(),
    )
    await retry.delete_session(DeleteSessionCommand(session_id="s-1", agent_id="a-1"))
    assert local_rows_remaining(db, "s-1") == 0


async def test_memory_cleanup_failure_is_audited_without_deleting_user_file(
    platform_db: Path,
) -> None:
    db = platform_db
    user_file = db.parent / "keep.md"
    user_file.write_text("保留", encoding="utf-8")
    seed_space(db, "sp-1", ["s-1"])
    audit = RecordingAudit()
    service = SpaceDeleteService(
        account_id=ACCOUNT, db_path=db,
        official=RecordingOfficialClient(session_id="s-1", workspace_id="w"),
        memory=RecordingMemoryCleanup(fail=True), audit=audit,
    )

    with pytest.raises(MemoryCleanupError):
        await service.delete_space(DeleteSpaceCommand(space_id="sp-1", confirm=True))

    assert user_file.exists()
    assert space_exists(db, "sp-1")
    assert audit.has_warning("space.deleted", "memory_cleanup")


# ---------------------------------------------------------------------------
# 补充判据：前置拒绝映射与端点（§14.2/§8.15）
# ---------------------------------------------------------------------------


async def test_in_flight_session_delete_is_blocked_with_zero_changes(platform_db: Path) -> None:
    db = platform_db
    seed_space(db, "sp-1", ["s-1"])
    seed_pending(db, "reply-1", "s-1", run_state="running")
    official = RecordingOfficialClient(session_id="s-1", workspace_id="w")
    service = SessionDeleteService(
        account_id=ACCOUNT, db_path=db,
        official=official, attachments=RecordingAttachmentCleanup(), audit=AuditWriter(),
    )

    with pytest.raises(SessionDeleteBlocked) as blocked:
        await service.delete_session(DeleteSessionCommand(session_id="s-1", agent_id="a-1"))
    assert blocked.value.extra is not None
    assert blocked.value.extra.get("reason") == "in_flight"
    assert official.deleted == []
    assert local_rows_remaining(db, "s-1") == 1


async def test_stale_parked_session_delete_is_allowed(platform_db: Path) -> None:
    """失败轮残留 ASKING 的官方停驻态（本地无未收尾轮）不阻塞删除。"""
    db = platform_db
    seed_space(db, "sp-1", ["s-1"])
    official = RecordingOfficialClient(
        session_id="s-1", workspace_id="w", session_status="awaiting_permission"
    )
    service = SessionDeleteService(
        account_id=ACCOUNT, db_path=db,
        official=official, attachments=RecordingAttachmentCleanup(), audit=AuditWriter(),
    )

    result = await service.delete_session(
        DeleteSessionCommand(session_id="s-1", agent_id="a-1")
    )
    assert result.already_deleted is False
    assert official.deleted == [("a-1", "s-1")]
    assert local_rows_remaining(db, "s-1") == 0


async def test_parked_with_unresolved_round_still_blocks_delete(
    platform_db: Path,
) -> None:
    """真实 HITL 挂起（本地非终态 pending）仍拒绝删除。"""
    db = platform_db
    seed_space(db, "sp-1", ["s-1"])
    seed_pending(db, "reply-1", "s-1", run_state="awaiting_permission")
    official = RecordingOfficialClient(
        session_id="s-1", workspace_id="w", session_status="awaiting_permission"
    )
    service = SessionDeleteService(
        account_id=ACCOUNT, db_path=db,
        official=official, attachments=RecordingAttachmentCleanup(), audit=AuditWriter(),
    )

    with pytest.raises(SessionDeleteBlocked) as blocked:
        await service.delete_session(DeleteSessionCommand(session_id="s-1", agent_id="a-1"))
    assert blocked.value.extra is not None
    assert blocked.value.extra.get("reason") == "in_flight"
    assert official.deleted == []
    assert local_rows_remaining(db, "s-1") == 1


async def test_editing_session_delete_is_blocked(platform_db: Path) -> None:
    db = platform_db
    seed_space(db, "sp-1", ["s-1"])
    seed_edit_dispatch(db, "s-1", status="dispatching")
    official = RecordingOfficialClient(session_id="s-1", workspace_id="w")
    service = SessionDeleteService(
        account_id=ACCOUNT, db_path=db,
        official=official, attachments=RecordingAttachmentCleanup(), audit=AuditWriter(),
    )

    with pytest.raises(SessionDeleteBlocked) as blocked:
        await service.delete_session(DeleteSessionCommand(session_id="s-1", agent_id="a-1"))
    assert blocked.value.extra is not None
    assert blocked.value.extra.get("reason") == "editing"
    assert official.deleted == []


async def test_settling_billable_round_blocks_delete(platform_db: Path) -> None:
    db = platform_db
    seed_space(db, "sp-1", ["s-1"])
    seed_pending(db, "reply-9", "s-1", run_state="terminal", billable=True)
    official = RecordingOfficialClient(session_id="s-1", workspace_id="w")
    service = SessionDeleteService(
        account_id=ACCOUNT, db_path=db, official=official,
        attachments=RecordingAttachmentCleanup(), audit=AuditWriter(),
        cloud=RecordingCloud({"reply-9": {"status": "open"}}),
    )

    with pytest.raises(SessionDeleteBlocked) as blocked:
        await service.delete_session(DeleteSessionCommand(session_id="s-1", agent_id="a-1"))
    assert blocked.value.extra is not None
    assert blocked.value.extra.get("reason") == "settling"

    closed = SessionDeleteService(
        account_id=ACCOUNT, db_path=db, official=official,
        attachments=RecordingAttachmentCleanup(), audit=AuditWriter(),
        cloud=RecordingCloud({"reply-9": {"status": "closed"}}),
    )
    await closed.delete_session(DeleteSessionCommand(session_id="s-1", agent_id="a-1"))
    assert local_rows_remaining(db, "s-1") == 0


async def test_cloud_round_unreadable_refuses_delete(platform_db: Path) -> None:
    db = platform_db
    seed_space(db, "sp-1", ["s-1"])
    seed_pending(db, "reply-7", "s-1", run_state="terminal", billable=True)
    official = RecordingOfficialClient(session_id="s-1", workspace_id="w")
    service = SessionDeleteService(
        account_id=ACCOUNT, db_path=db, official=official,
        attachments=RecordingAttachmentCleanup(), audit=AuditWriter(),
        cloud=RecordingCloud({"reply-7": None}),  # 轮读不可达（None）→ 不删除
    )

    with pytest.raises(OfficialDeleteUnavailable):
        await service.delete_session(DeleteSessionCommand(session_id="s-1", agent_id="a-1"))
    assert official.deleted == []


async def test_space_delete_requires_confirm(platform_db: Path) -> None:
    db = platform_db
    seed_space(db, "sp-1", ["s-1"])
    service = SpaceDeleteService(
        account_id=ACCOUNT, db_path=db, official=RecordingOfficialClient(),
    )

    with pytest.raises(SpaceDeleteBlocked) as blocked:
        await service.delete_space(DeleteSpaceCommand(space_id="sp-1", confirm=False))
    assert blocked.value.code == "SPACE_DELETE_CONFIRM_REQUIRED"
    assert space_exists(db, "sp-1")


async def test_organization_space_permanent_delete_is_rejected(platform_db: Path) -> None:
    db = platform_db
    seed_space(db, "sp-org", ["s-1"], owner_type="organization")
    official = RecordingOfficialClient(session_id="s-1", workspace_id="w")
    service = SpaceDeleteService(
        account_id=ACCOUNT, db_path=db, official=official,
    )

    with pytest.raises(SpaceDeleteBlocked) as blocked:
        await service.delete_space(DeleteSpaceCommand(space_id="sp-org", confirm=True))
    assert blocked.value.code == "SPACE_DELETE_FORBIDDEN"
    assert official.deleted == []


class _RecordingHooks:
    def __init__(self) -> None:
        self.ended: list[tuple[str, str]] = []

    async def session_end(self, session_id: str, reason: str) -> None:
        self.ended.append((session_id, reason))


async def test_delete_session_emits_session_end_hook(
    platform_db: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """会话永久删除触发 SessionEnd(reason=delete)（§3.20.8 产品挂点）。"""
    db = platform_db
    seed_space(db, "sp-1", ["s-1"], kind="default")
    official = RecordingOfficialClient(session_id="s-1", workspace_id="w")
    monkeypatch.setenv("UWORK_DATA_ROOT", str(db.parent.parent.parent))
    hooks = _RecordingHooks()
    app = FastAPI()
    app.include_router(
        build_spaces_delete_router(
            account_id=ACCOUNT,
            account_dir=db.parent,
            official=official,
            cloud=RecordingCloud(),
            memory=RecordingMemoryCleanup(),
            hooks=hooks,
        )
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://kernel"
    ) as client:
        response = await client.delete("/v1/sessions/s-1")
        assert response.status_code == 204, response.text
        missing = await client.delete("/v1/sessions/s-missing")
        assert missing.status_code == 204, missing.text
    assert hooks.ended == [("s-1", "delete")]


async def test_delete_endpoints_map_errors_and_idempotent_204(
    platform_db: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """DELETE /v1/sessions、DELETE /v1/spaces：204/422/重复 204（§8.14 端点登记）。"""
    db = platform_db
    seed_space(db, "sp-1", ["s-9"], kind="default")
    official = RecordingOfficialClient(session_id="s-9", workspace_id="w")
    monkeypatch.setenv("UWORK_DATA_ROOT", str(db.parent.parent.parent))
    app = FastAPI()
    app.include_router(
        build_spaces_delete_router(
            account_id=ACCOUNT,
            account_dir=db.parent,
            official=official,
            cloud=RecordingCloud(),
            memory=RecordingMemoryCleanup(),
        )
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://kernel"
    ) as client:
        first = await client.delete("/v1/sessions/s-9")
        assert first.status_code == 204, first.text
        again = await client.delete("/v1/sessions/s-9")
        assert again.status_code == 204, again.text

        seeded = await client.request("DELETE", "/v1/spaces/sp-1", json={"confirm": True})
        assert seeded.status_code == 204, seeded.text
        twice = await client.request("DELETE", "/v1/spaces/sp-1", json={"confirm": True})
        assert twice.status_code == 204, twice.text

        seed_space(db, "sp-2", ["s-2"])
        no_confirm = await client.request("DELETE", "/v1/spaces/sp-2", json={})
        assert no_confirm.status_code == 422, no_confirm.text
        assert no_confirm.json()["detail"]["code"] == "SPACE_DELETE_CONFIRM_REQUIRED"


async def test_space_deleted_audit_carries_counts(platform_db: Path) -> None:
    """T17 复审 P2-3：space.deleted 成功审计含 §14.4 第 5 条三数量。"""
    db = platform_db
    seed_space(db, "sp-1", ["s-1", "s-2"])
    seed_attachment(db, "s-1", "att-1")
    seed_attachment(db, "s-1", "att-2")
    seed_attachment(db, "s-2", "att-3")
    seed_folder_binding(db, "sp-1", "f-1")
    seed_folder_binding(db, "sp-1", "f-2")
    audit = RecordingAudit()
    service = SpaceDeleteService(
        account_id=ACCOUNT, db_path=db,
        official=RecordingOfficialClient(session_id="s-1", workspace_id="w"),
        audit=audit, memory=RecordingMemoryCleanup(),
    )

    result = await service.delete_space(DeleteSpaceCommand(space_id="sp-1", confirm=True))

    assert result.warnings == ()
    deleted = [
        payload
        for kind, payload in audit.events
        if kind == "space.deleted" and payload.get("result") == "deleted"
    ]
    assert len(deleted) == 1
    assert deleted[0]["trigger"] == "space_delete"
    assert deleted[0]["session_count"] == 2
    assert deleted[0]["attachment_count"] == 3
    assert deleted[0]["binding_count"] == 2


async def test_prepared_send_dispatch_does_not_block_delete(platform_db: Path) -> None:
    """T17 复审 P2-4：prepared send dispatch 不拦删除（§8.15 只列 dispatching/unknown）。"""
    db = platform_db
    seed_space(db, "sp-1", ["s-1"])
    seed_edit_dispatch(db, "s-1", status="prepared", operation="send")
    official = RecordingOfficialClient(session_id="s-1", workspace_id="w")
    service = SessionDeleteService(
        account_id=ACCOUNT, db_path=db,
        official=official, attachments=RecordingAttachmentCleanup(), audit=AuditWriter(),
    )

    await service.delete_session(DeleteSessionCommand(session_id="s-1", agent_id="a-1"))

    assert official.deleted == [("a-1", "s-1")]
    assert local_rows_remaining(db, "s-1") == 0


async def test_delete_endpoints_map_retryable_failure_to_503(
    platform_db: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """T17 复审 P2-4：端点层可重试失败映射 503（§8.14），本地行保留供重试。"""
    db = platform_db
    monkeypatch.setenv("UWORK_DATA_ROOT", str(db.parent.parent.parent))

    def _app(memory: RecordingMemoryCleanup, official: RecordingOfficialClient) -> FastAPI:
        app = FastAPI()
        app.include_router(
            build_spaces_delete_router(
                account_id=ACCOUNT, account_dir=db.parent, official=official,
                cloud=RecordingCloud(), memory=memory,
            )
        )
        return app

    # 会话端点：官方 5xx 且复查仍存在（不可达≠不存在）→ 503，本地行保留作锚点
    seed_space(db, "sp-s", ["s-1"])
    official = RecordingOfficialClient(session_id="s-1", delete_status=503)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=_app(RecordingMemoryCleanup(), official)),
        base_url="http://kernel",
    ) as client:
        response = await client.delete("/v1/sessions/s-1")
    assert response.status_code == 503, response.text
    assert local_rows_remaining(db, "s-1") == 1

    # 空间端点：记忆清理失败 → 503，空间行与剩余会话行保留供重试
    seed_space(db, "sp-1", ["s-2"])
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(
            app=_app(
                RecordingMemoryCleanup(fail=True),
                RecordingOfficialClient(session_id="s-2", workspace_id="w"),
            )
        ),
        base_url="http://kernel",
    ) as client:
        response = await client.request(
            "DELETE", "/v1/spaces/sp-1", json={"confirm": True}
        )
    assert response.status_code == 503, response.text
    assert space_exists(db, "sp-1")
    # 记忆清理失败发生在全会话删除成功之后：仅空间行保留作重试锚点（§14.4）
    assert remaining_session_ids(db, "sp-1") == []
