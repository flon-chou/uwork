"""附件元数据存储与单次授权存储判据（聊天窗口重设计 Task 2）。

覆盖设计 §13.2/§13.4/§13.6 不变量：活跃计数口径（denied/removed 不计、
distinct file_identity）、同 device+real_path 去重、消息引用只删引用行、
cleanup 不删源文件、nonce 账号内唯一、条件更新原子消费与三类失败码。
"""

from __future__ import annotations

import sqlite3
from datetime import UTC, datetime
from pathlib import Path

import pytest

from tests.support.schema import create_platform_schema
from uwork_kernel.attachment.grant import GrantStore
from uwork_kernel.attachment.store import (
    ACTIVE_LIMIT,
    AttachmentStore,
    AttachmentStoreError,
)

ACCOUNT = "qz4m2xk7ab3c"
DEVICE = "device-1"


@pytest.fixture()
def db(tmp_path: Path) -> Path:
    platform = tmp_path / "platform.db"
    create_platform_schema(platform)
    return platform


@pytest.fixture()
def attachments(db: Path) -> AttachmentStore:
    return AttachmentStore(db)


@pytest.fixture()
def grants(db: Path) -> GrantStore:
    return GrantStore(db)


def _register(
    attachments: AttachmentStore,
    real_path: str,
    *,
    owner_type: str = "draft",
    owner_id: str = "draft-1",
    identity: str | None = None,
    status: str = "selected",
) -> tuple[object, bool]:
    return attachments.register(
        ACCOUNT,
        owner_type,
        owner_id,
        real_path=real_path,
        device_id=DEVICE,
        file_identity=identity or f"ident:{real_path}",
        name=real_path.rsplit("/", 1)[-1],
        size=10,
        mime="text/plain",
        status=status,
    )


# ---------------------------------------------------------------------------
# AttachmentStore：去重、计数与上限
# ---------------------------------------------------------------------------


def test_register_dedupes_same_device_and_real_path(attachments: AttachmentStore) -> None:
    first, created_first = _register(attachments, "/tmp/a.txt")
    second, created_second = _register(attachments, "/tmp/a.txt")
    assert created_first is True
    assert created_second is False
    assert second == first
    assert attachments.count_active(ACCOUNT, "draft", "draft-1") == 1


def test_same_identity_keeps_separate_registration_origins(attachments: AttachmentStore) -> None:
    upload, created_upload = _register(attachments, "/tmp/a.txt")
    tool, created_tool = attachments.register(
        ACCOUNT,
        "draft",
        "draft-1",
        real_path="/tmp/a.txt",
        device_id=DEVICE,
        file_identity="ident:/tmp/a.txt",
        name="a.txt",
        size=10,
        mime="text/plain",
        status="selected",
        registration_origin="tool",
    )
    assert created_upload is True
    assert created_tool is True
    assert tool.attachment_id != upload.attachment_id
    assert tool.registration_origin == "tool"
    # 真实上传附件不被本地引用登记覆盖或挤出清单/活跃计数
    assert attachments.count_active(ACCOUNT, "draft", "draft-1") == 1
    assert attachments.get(ACCOUNT, upload.attachment_id).registration_origin == "upload"


def test_same_identity_under_different_draft_owner_reuses_row(attachments: AttachmentStore) -> None:
    """草稿轮换：同账号同 file_identity 的草稿行改属复用，attachment_id 不变。"""
    first, created_first = _register(attachments, "/tmp/a.txt", owner_id="draft-1")
    second, created_second = _register(attachments, "/tmp/a.txt", owner_id="draft-2")
    assert created_first is True
    assert created_second is False
    assert second.attachment_id == first.attachment_id
    assert second.owner_id == "draft-2"
    assert attachments.count_active(ACCOUNT, "draft", "draft-1") == 0
    assert attachments.count_active(ACCOUNT, "draft", "draft-2") == 1


def test_same_identity_under_different_session_owner_stays_separate(
    attachments: AttachmentStore,
) -> None:
    """会话持有的行不改属：两个会话各自一行（不抢已投递会话的附件）。"""
    first, _ = _register(attachments, "/tmp/a.txt", owner_type="session", owner_id="s-1")
    second, created = _register(attachments, "/tmp/a.txt", owner_type="session", owner_id="s-2")
    assert created is True
    assert second.attachment_id != first.attachment_id


def test_changed_file_identity_gets_new_attachment_id(attachments: AttachmentStore) -> None:
    """文件身份变化（mtime/size 变）＝新身份：新行新 ID，旧行不被覆盖。"""
    first, _ = _register(attachments, "/tmp/a.txt", identity="ident-v1")
    second, created = _register(attachments, "/tmp/a.txt", identity="ident-v2")
    assert created is True
    assert second.attachment_id != first.attachment_id
    assert attachments.count_active(ACCOUNT, "draft", "draft-1") == 2


def test_active_count_excludes_denied_and_removed(attachments: AttachmentStore) -> None:
    records = [
        _register(attachments, f"/tmp/f{i}.txt", identity=f"ident-{i}")[0]
        for i in range(3)
    ]
    attachments.validate(
        ACCOUNT, records[0].attachment_id, status="denied", availability="hard_deny"
    )
    attachments.remove(ACCOUNT, records[1].attachment_id)
    assert attachments.count_active(ACCOUNT, "draft", "draft-1") == 1
    rows = attachments.list_by_owner(ACCOUNT, "draft", "draft-1")
    assert len(rows) == 3  # 行保留：denied/removed 只是不计数
    statuses = {row.attachment_id: row.status for row in rows}
    assert statuses[records[0].attachment_id] == "denied"
    assert statuses[records[1].attachment_id] == "removed"
    assert statuses[records[2].attachment_id] == "selected"


def test_active_limit_counts_distinct_file_identity(attachments: AttachmentStore) -> None:
    for i in range(ACTIVE_LIMIT):
        _register(attachments, f"/tmp/f{i}.txt", identity=f"ident-{i}")
    assert attachments.count_active(ACCOUNT, "draft", "draft-1") == ACTIVE_LIMIT
    with pytest.raises(AttachmentStoreError) as exc:
        _register(attachments, "/tmp/overflow.txt", identity="ident-overflow")
    assert exc.value.code == "ATTACHMENT_LIMIT"
    # 同一 file_identity（别名路径）复用既有行：不新增计数、不误伤同文件。
    alias, created = _register(attachments, "/tmp/alias.txt", identity="ident-0")
    assert created is False
    assert alias.status == "selected"
    assert attachments.count_active(ACCOUNT, "draft", "draft-1") == ACTIVE_LIMIT


def test_validate_updates_status_and_availability(attachments: AttachmentStore) -> None:
    record, _ = _register(attachments, "/tmp/a.txt")
    updated = attachments.validate(
        ACCOUNT, record.attachment_id, status="ready", availability="ok"
    )
    assert updated.status == "ready"
    assert updated.availability == "ok"


def test_add_and_delete_refs_keep_shared_attachment(attachments: AttachmentStore) -> None:
    source = Path("/tmp/shared.txt")
    source.write_text("共享内容", encoding="utf-8")
    record, _ = _register(attachments, str(source))
    attachments.add_ref(
        ACCOUNT,
        record.attachment_id,
        source_message_id="msg-1",
        source_block_id="blk-1",
        client_message_id="cm-1",
    )
    attachments.add_ref(
        ACCOUNT, record.attachment_id, source_message_id="msg-2", source_block_id="blk-2"
    )

    attachments.delete_refs_for_messages(["msg-1"])

    refs = attachments.list_refs(record.attachment_id)
    assert refs == [("msg-2", "blk-2", None)]
    # 只删引用行：附件元数据与源文件都不动。
    assert attachments.get(ACCOUNT, record.attachment_id) is not None
    assert source.read_text(encoding="utf-8") == "共享内容"
    attachments.delete_refs_for_messages([])  # 空集为 no-op
    assert len(attachments.list_refs(record.attachment_id)) == 1


def test_cleanup_owner_deletes_rows_but_not_source_file(
    attachments: AttachmentStore, grants: GrantStore, tmp_path: Path, db: Path
) -> None:
    source = tmp_path / "keeper.txt"
    source.write_text("保留我", encoding="utf-8")
    record, _ = attachments.register(
        ACCOUNT, "draft", "draft-1",
        real_path=str(source), device_id=DEVICE, file_identity="ident-keeper",
        name="keeper.txt", size=9, mime="text/plain", status="ready",
    )
    issued = grants.issue(
        account_id=ACCOUNT, attachment_id=record.attachment_id,
        operation="preview", nonce="nonce-keeper",
    )
    assert issued.error_code is None
    attachments.add_ref(
        ACCOUNT, record.attachment_id, source_message_id="msg-1", source_block_id="blk-1"
    )

    attachments.cleanup_owner(ACCOUNT, "draft", "draft-1")

    assert attachments.get(ACCOUNT, record.attachment_id) is None
    assert attachments.list_refs(record.attachment_id) == []
    assert source.read_text(encoding="utf-8") == "保留我"  # 只删行不删源文件
    with sqlite3.connect(db) as conn:  # 授权行经附件 FK 级联删除
        (grant_count,) = conn.execute(
            "SELECT COUNT(*) FROM business_attachment_grant WHERE grant_id=?",
            (issued.grant_id,),
        ).fetchone()
    assert grant_count == 0


def test_cleanup_owner_keeps_referenced_rows(attachments: AttachmentStore, tmp_path: Path) -> None:
    """选择性清理：带消息引用行的登记行保留（已随消息发送的附件不消失）。"""
    sent_source = tmp_path / "sent.txt"
    sent_source.write_text("已发送", encoding="utf-8")
    sent, _ = attachments.register(
        ACCOUNT, "session", "s-1",
        real_path=str(sent_source), device_id=DEVICE, file_identity="ident-sent",
        name="sent.txt", size=6, mime="text/plain", status="attached",
    )
    attachments.add_ref(
        ACCOUNT, sent.attachment_id, source_message_id="msg-1", source_block_id="blk-1"
    )
    pending, _ = attachments.register(
        ACCOUNT, "session", "s-1",
        real_path=str(sent_source), device_id=DEVICE, file_identity="ident-pending",
        name="pending.txt", size=6, mime="text/plain", status="ready",
    )

    deleted = attachments.cleanup_owner(
        ACCOUNT, "session", "s-1", keep_referenced=True
    )

    assert deleted == [pending.attachment_id]
    assert attachments.get(ACCOUNT, sent.attachment_id) is not None
    assert attachments.get(ACCOUNT, pending.attachment_id) is None
    assert attachments.list_refs(sent.attachment_id) == [("msg-1", "blk-1", None)]


# ---------------------------------------------------------------------------
# GrantStore：单次授权
# ---------------------------------------------------------------------------


def _ready_attachment(attachments: AttachmentStore) -> object:
    record, _ = attachments.register(
        ACCOUNT, "session", "s-1",
        real_path="/tmp/grant.txt", device_id=DEVICE, file_identity="ident-grant",
        name="grant.txt", size=5, mime="text/plain", status="ready",
    )
    return record


def test_issue_and_consume_single_use(grants: GrantStore, attachments: AttachmentStore) -> None:
    record = _ready_attachment(attachments)
    issued = grants.issue(
        account_id=ACCOUNT, attachment_id=record.attachment_id,
        operation="preview", nonce="nonce-1",
    )
    assert issued.error_code is None
    assert issued.operation == "preview"

    consumed = grants.consume(account_id=ACCOUNT, grant_id=issued.grant_id, nonce="nonce-1")
    assert consumed.ok is True
    assert consumed.real_path == "/tmp/grant.txt"
    assert consumed.mime == "text/plain"

    replay = grants.consume(account_id=ACCOUNT, grant_id=issued.grant_id, nonce="nonce-1")
    assert replay.ok is False
    assert replay.code == "ATTACHMENT_GRANT_REPLAY"


def test_duplicate_nonce_rejected_within_account(
    grants: GrantStore, attachments: AttachmentStore
) -> None:
    record = _ready_attachment(attachments)
    first = grants.issue(
        account_id=ACCOUNT, attachment_id=record.attachment_id,
        operation="preview", nonce="same-nonce",
    )
    second = grants.issue(
        account_id=ACCOUNT, attachment_id=record.attachment_id,
        operation="preview", nonce="same-nonce",
    )
    assert first.error_code is None
    assert second.grant_id == ""
    assert second.error_code == "ATTACHMENT_GRANT_REPLAY"


def test_wrong_nonce_is_replay(grants: GrantStore, attachments: AttachmentStore) -> None:
    record = _ready_attachment(attachments)
    issued = grants.issue(
        account_id=ACCOUNT, attachment_id=record.attachment_id,
        operation="preview", nonce="nonce-1",
    )
    wrong = grants.consume(account_id=ACCOUNT, grant_id=issued.grant_id, nonce="nonce-2")
    assert wrong.ok is False
    assert wrong.code == "ATTACHMENT_GRANT_REPLAY"
    # 授权未被消费：正确 nonce 仍可用（单次性保留）。
    ok = grants.consume(account_id=ACCOUNT, grant_id=issued.grant_id, nonce="nonce-1")
    assert ok.ok is True


def test_replaced_file_returns_stale(
    grants: GrantStore, attachments: AttachmentStore, db: Path
) -> None:
    record = _ready_attachment(attachments)
    issued = grants.issue(
        account_id=ACCOUNT, attachment_id=record.attachment_id,
        operation="system_open", nonce="nonce-1",
    )
    with sqlite3.connect(db) as conn:
        conn.execute(
            "UPDATE business_chat_attachment SET file_identity='ident-replaced'"
            " WHERE attachment_id=?",
            (record.attachment_id,),
        )
        conn.commit()
    stale = grants.consume(account_id=ACCOUNT, grant_id=issued.grant_id, nonce="nonce-1")
    assert stale.ok is False
    assert stale.code == "ATTACHMENT_STALE"


def test_preview_network_binds_url(grants: GrantStore, attachments: AttachmentStore) -> None:
    record = _ready_attachment(attachments)
    issued = grants.issue(
        account_id=ACCOUNT, attachment_id=record.attachment_id,
        operation="preview_network", nonce="nonce-1",
        preview_session_id="preview-1", target_url="https://example.com/r.js",
    )
    assert issued.error_code is None
    mismatch = grants.consume(
        account_id=ACCOUNT, grant_id=issued.grant_id, nonce="nonce-1",
        target_url="https://evil.example.com/r.js",
    )
    assert mismatch.ok is False
    assert mismatch.code == "ATTACHMENT_GRANT_TARGET_MISMATCH"
    ok = grants.consume(
        account_id=ACCOUNT, grant_id=issued.grant_id, nonce="nonce-1",
        target_url="https://example.com/r.js",
    )
    assert ok.ok is True
    assert ok.preview_session_id == "preview-1"
    with pytest.raises(ValueError, match="preview_network"):
        grants.issue(
            account_id=ACCOUNT, attachment_id=record.attachment_id,
            operation="preview_network", nonce="nonce-2", preview_session_id="p-2",
        )


def test_expired_grant_is_replayed_and_marked_expired(
    grants: GrantStore, attachments: AttachmentStore, db: Path
) -> None:
    record = _ready_attachment(attachments)
    issued = grants.issue(
        account_id=ACCOUNT, attachment_id=record.attachment_id,
        operation="preview", nonce="nonce-1",
    )
    with sqlite3.connect(db) as conn:
        conn.execute(
            "UPDATE business_attachment_grant SET expires_at='2000-01-01T00:00:00+00:00'"
            " WHERE grant_id=?",
            (issued.grant_id,),
        )
        conn.commit()
    expired = grants.consume(account_id=ACCOUNT, grant_id=issued.grant_id, nonce="nonce-1")
    assert expired.ok is False
    assert expired.code == "ATTACHMENT_GRANT_REPLAY"
    with sqlite3.connect(db) as conn:
        (status,) = conn.execute(
            "SELECT status FROM business_attachment_grant WHERE grant_id=?",
            (issued.grant_id,),
        ).fetchone()
    assert status == "expired"


def test_revoke_blocks_consumption(grants: GrantStore, attachments: AttachmentStore) -> None:
    record = _ready_attachment(attachments)
    issued = grants.issue(
        account_id=ACCOUNT, attachment_id=record.attachment_id,
        operation="preview", nonce="nonce-1",
    )
    grants.revoke(issued.grant_id)
    revoked = grants.consume(account_id=ACCOUNT, grant_id=issued.grant_id, nonce="nonce-1")
    assert revoked.ok is False
    assert revoked.code == "ATTACHMENT_GRANT_REPLAY"
    grants.revoke(issued.grant_id)  # 幂等：已非 issued 不再改动


def test_issue_unknown_attachment_returns_stale(grants: GrantStore) -> None:
    issued = grants.issue(
        account_id=ACCOUNT, attachment_id="missing", operation="preview", nonce="nonce-x"
    )
    assert issued.grant_id == ""
    assert issued.error_code == "ATTACHMENT_STALE"


def test_issue_ttl_matches_registered_constants(
    grants: GrantStore, attachments: AttachmentStore
) -> None:
    """初版 TTL：preview/system_open/preview_network/edit 5 分钟。"""
    record = _ready_attachment(attachments)
    expected_ttl = {
        "preview": 300,
        "system_open": 300,
        "preview_network": 300,
        "edit": 300,
    }
    for index, (operation, ttl) in enumerate(expected_ttl.items()):
        issued = grants.issue(
            account_id=ACCOUNT,
            attachment_id=record.attachment_id,
            operation=operation,
            nonce=f"nonce-ttl-{index}",
            target_url=(
                "https://example.com/resource.js" if operation == "preview_network" else None
            ),
        )
        assert issued.error_code is None
        delta = datetime.fromisoformat(issued.expires_at) - datetime.now(UTC)
        assert ttl - 5 < delta.total_seconds() <= ttl, operation


def test_target_hash_binds_attachment_id(
    grants: GrantStore, attachments: AttachmentStore, db: Path
) -> None:
    """target_hash 材料含 attachment_id：同身份同操作不同附件 hash 不同（设计 §13.4）。"""
    first, _ = attachments.register(
        ACCOUNT, "session", "s-1",
        real_path="/tmp/alias-a.txt", device_id=DEVICE, file_identity="ident-shared",
        name="alias-a.txt", size=5, mime="text/plain", status="ready",
    )
    second, _ = attachments.register(
        ACCOUNT, "session", "s-2",
        real_path="/tmp/alias-b.txt", device_id=DEVICE, file_identity="ident-shared",
        name="alias-b.txt", size=5, mime="text/plain", status="ready",
    )
    issued_first = grants.issue(
        account_id=ACCOUNT, attachment_id=first.attachment_id,
        operation="preview", nonce="nonce-hash-1",
    )
    issued_second = grants.issue(
        account_id=ACCOUNT, attachment_id=second.attachment_id,
        operation="preview", nonce="nonce-hash-2",
    )
    assert issued_first.error_code is None
    assert issued_second.error_code is None
    with sqlite3.connect(db) as conn:
        hashes = {
            row[0]
            for row in conn.execute(
                "SELECT target_hash FROM business_attachment_grant WHERE grant_id IN (?, ?)",
                (issued_first.grant_id, issued_second.grant_id),
            ).fetchall()
        }
    assert len(hashes) == 2
    # 一致性：consume 重算材料与 issue 相同，两笔均可正常消费。
    assert grants.consume(
        account_id=ACCOUNT, grant_id=issued_first.grant_id, nonce="nonce-hash-1"
    ).ok is True
    assert grants.consume(
        account_id=ACCOUNT, grant_id=issued_second.grant_id, nonce="nonce-hash-2"
    ).ok is True
