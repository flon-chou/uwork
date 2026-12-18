"""dispatch 幂等存储与 pending 执行轮存储判据（聊天窗口重设计 Task 2）。

覆盖设计 §7.1/§7.2 不变量：digest 绑定域、同 ID 同摘要幂等、异摘要冲突、
状态机迁移与 local_version 递增、terminal 不可逆、活动编辑口径。
"""

from __future__ import annotations

import json
import sqlite3
from dataclasses import asdict, fields
from pathlib import Path

import pytest

from tests.support.schema import create_platform_schema
from uwork_kernel.session.dispatch_payload import dispatch_digest
from uwork_kernel.session.store import (
    ChatDispatchConflict,
    ChatStore,
    DispatchRecord,
    DispatchStateError,
)
from uwork_kernel.turn.store import (
    PendingReplyRecord,
    PendingReplyStateError,
    PendingReplyStore,
)

ACCOUNT = "qz4m2xk7ab3c"
PAYLOAD_A = {"text": "第一条", "model_id": "model-1", "attachment_ids": []}
PAYLOAD_B = {"text": "改写后的正文", "model_id": "model-1", "attachment_ids": []}


@pytest.fixture()
def db(tmp_path: Path) -> Path:
    platform = tmp_path / "platform.db"
    create_platform_schema(platform)
    return platform


@pytest.fixture()
def store(db: Path) -> ChatStore:
    return ChatStore(db)


@pytest.fixture()
def pending(db: Path) -> PendingReplyStore:
    return PendingReplyStore(db)


def _payload(payload: dict[str, object]) -> str:
    return json.dumps(payload, ensure_ascii=False)


def _put_send(
    store: ChatStore,
    client_message_id: str,
    payload: dict[str, object] = PAYLOAD_A,
    owner_type: str = "session",
    owner_id: str = "session-1",
) -> tuple[DispatchRecord, bool]:
    return store.put_prepared(
        account_id=ACCOUNT,
        client_message_id=client_message_id,
        owner_type=owner_type,
        owner_id=owner_id,
        payload_json=_payload(payload),
    )


# ---------------------------------------------------------------------------
# ChatStore：幂等与冲突
# ---------------------------------------------------------------------------


def test_same_id_same_digest_returns_existing_row(store: ChatStore) -> None:
    first, created_first = _put_send(store, "11111111-1111-4111-8111-111111111111")
    second, created_second = _put_send(store, "11111111-1111-4111-8111-111111111111")
    assert created_first is True
    assert created_second is False
    assert first == second
    assert first.status == "prepared"


def test_dispatch_record_has_no_round_id(store: ChatStore) -> None:
    """§8.17.1：派发记录不承载轮次 ID（reply_id 列已删除）。"""
    record, _ = _put_send(store, "11111111-1111-4111-8111-111111111111")
    assert "reply_id" not in {field.name for field in fields(DispatchRecord)}
    assert "reply_id" not in asdict(record)


def test_local_schema_dispatch_has_no_round_id() -> None:
    schema = (
        Path(__file__).resolve().parents[2]
        / "uwork_kernel" / "platform" / "schema" / "local_schema.sql"
    ).read_text(encoding="utf-8")
    block = schema.split("CREATE TABLE business_chat_dispatch", 1)[1].split(");", 1)[0]
    assert "reply_id" not in block


def test_same_id_different_digest_conflicts(store: ChatStore) -> None:
    _put_send(store, "11111111-1111-4111-8111-111111111111")
    with pytest.raises(ChatDispatchConflict) as exc:
        _put_send(store, "11111111-1111-4111-8111-111111111111", payload=PAYLOAD_B)
    assert exc.value.code == "CHAT_DISPATCH_CONFLICT"


def test_accepted_history_does_not_block_replay_or_new_id(store: ChatStore) -> None:
    client_message_id = "11111111-1111-4111-8111-111111111111"
    record, _ = _put_send(store, client_message_id)
    store.mark_dispatching(record.client_message_id)
    store.mark_accepted(client_message_id, queue_item_id="queue-1")
    # 同 ID 同摘要重放：幂等返回既有 accepted 行，不冲突。
    replay, created = _put_send(store, client_message_id)
    assert created is False
    assert replay.status == "accepted"
    assert replay.queue_item_id == "queue-1"
    # 不同 client_message_id 的新 send 不受 accepted 历史行阻止。
    other, created_other = _put_send(store, "22222222-2222-4222-8222-222222222222")
    assert created_other is True
    assert other.status == "prepared"


def test_send_digest_binds_owner_and_operation(store: ChatStore) -> None:
    payload = _payload(PAYLOAD_A)
    assert dispatch_digest("send", "draft", "d-1", payload) != dispatch_digest(
        "send", "draft", "d-2", payload
    )
    assert dispatch_digest("send", "draft", "d-1", payload) != dispatch_digest(
        "edit_resend", "session", "d-1", payload
    )
    # 载荷规范化：同语义不同序列化不改变摘要。
    assert dispatch_digest(
        "send", "draft", "d-1", '{"model_id":"model-1","text":"第一条","attachment_ids":[]}'
    ) == dispatch_digest("send", "draft", "d-1", payload)


def test_edit_digest_binds_target_anchor_and_created_at(store: ChatStore) -> None:
    payload = _payload(PAYLOAD_A)
    base = dict(
        operation="edit_resend", owner_type="session", owner_id="s-1",
        payload_json=payload,
    )
    bound = dispatch_digest(**base, target_message_id="u-1", target_created_at="t-1")
    assert bound != dispatch_digest(**base, target_message_id="u-2", target_created_at="t-1")
    assert bound != dispatch_digest(**base, target_message_id="u-1", target_created_at="t-2")
    assert bound != dispatch_digest(
        **base, target_message_id="u-1", target_created_at="t-1", anchor_message_id="u-0"
    )
    assert bound != dispatch_digest(
        operation="edit_resend", owner_type="session", owner_id="s-2",
        payload_json=payload, target_message_id="u-1", target_created_at="t-1",
    )


def test_edit_resend_persists_edit_fields(store: ChatStore) -> None:
    record, created = store.put_prepared(
        account_id=ACCOUNT,
        client_message_id="33333333-3333-4333-8333-333333333333",
        owner_type="session",
        owner_id="s-1",
        payload_json=_payload(PAYLOAD_B),
        operation="edit_resend",
        target_message_id="u-1",
        target_created_at="2026-11-29T10:00:00+00:00",
        anchor_message_id="u-0",
    )
    assert created is True
    stored = store.get(record.client_message_id)
    assert stored is not None
    assert stored.operation == "edit_resend"
    assert stored.target_message_id == "u-1"
    assert stored.target_created_at == "2026-11-29T10:00:00+00:00"
    assert stored.anchor_message_id == "u-0"


# ---------------------------------------------------------------------------
# ChatStore：状态机
# ---------------------------------------------------------------------------


def test_dispatch_status_machine(store: ChatStore) -> None:
    record, _ = _put_send(store, "11111111-1111-4111-8111-111111111111")
    dispatching = store.mark_dispatching(record.client_message_id)
    assert dispatching.status == "dispatching"
    unknown = store.mark_unknown(record.client_message_id, error_code="CHAT_RESULT_UNKNOWN")
    assert unknown.status == "unknown"
    assert unknown.error_code == "CHAT_RESULT_UNKNOWN"
    accepted = store.mark_accepted(
        record.client_message_id, queue_item_id="queue-9"
    )
    assert accepted.status == "accepted"
    assert accepted.queue_item_id == "queue-9"


def test_dispatch_state_machine_rejects_invalid_transitions(store: ChatStore) -> None:
    record, _ = _put_send(store, "11111111-1111-4111-8111-111111111111")
    with pytest.raises(DispatchStateError):
        store.mark_accepted(record.client_message_id, queue_item_id="queue-1")
    dispatching = store.mark_dispatching(record.client_message_id)
    # 幂等：重复标记 dispatching 为无操作返回既有行。
    assert store.mark_dispatching(record.client_message_id) == dispatching
    store.mark_accepted(record.client_message_id, queue_item_id="queue-1")
    with pytest.raises(DispatchStateError):
        store.mark_dispatching(record.client_message_id)
    with pytest.raises(DispatchStateError):
        store.mark_unknown(record.client_message_id, error_code="late")


def test_persist_session_keeps_owner_and_status(store: ChatStore) -> None:
    record, _ = _put_send(
        store, "11111111-1111-4111-8111-111111111111", owner_type="draft", owner_id="draft-1"
    )
    persisted = store.persist_session(
        record.client_message_id, "session-77", agent_id="agent-7", bind_status=200
    )
    assert persisted.status == "prepared"
    assert persisted.owner_type == "draft"
    assert persisted.session_id == "session-77"
    assert persisted.agent_id == "agent-7"
    assert persisted.bind_status == 200


def test_migrate_owner_moves_dispatch_and_draft_attachments(
    store: ChatStore, db: Path
) -> None:
    record, _ = _put_send(
        store, "11111111-1111-4111-8111-111111111111", owner_type="draft", owner_id="draft-1"
    )
    store.persist_session(record.client_message_id, "session-77")
    with sqlite3.connect(db) as conn:
        conn.execute(
            "INSERT INTO business_chat_attachment (account_id, owner_type, owner_id,"
            " attachment_id, real_path, device_id, file_identity, name, size, mime,"
            " added_at, status) VALUES (?, 'draft', 'draft-1', 'att-1', '/tmp/a.txt',"
            " 'device-1', 'ident-1', 'a.txt', 3, 'text/plain', 't', 'ready')",
            (ACCOUNT,),
        )
        conn.commit()

    migrated = store.migrate_owner(record.client_message_id)

    assert (migrated.owner_type, migrated.owner_id) == ("session", "session-77")
    with sqlite3.connect(db) as conn:
        owner = conn.execute(
            "SELECT owner_type, owner_id FROM business_chat_attachment"
            " WHERE attachment_id='att-1'"
        ).fetchone()
    assert owner == ("session", "session-77")
    # 幂等：再次迁移返回既有行且不报错。
    assert store.migrate_owner(record.client_message_id) == migrated


def test_migrate_owner_without_session_raises(store: ChatStore) -> None:
    record, _ = _put_send(
        store, "11111111-1111-4111-8111-111111111111", owner_type="draft", owner_id="draft-1"
    )
    with pytest.raises(DispatchStateError):
        store.migrate_owner(record.client_message_id)


def test_active_edit_only_counts_dispatching_or_unknown_edit(store: ChatStore) -> None:
    assert store.active_edit(ACCOUNT, "s-1") is None
    record, _ = store.put_prepared(
        account_id=ACCOUNT,
        client_message_id="33333333-3333-4333-8333-333333333333",
        owner_type="session",
        owner_id="s-1",
        payload_json=_payload(PAYLOAD_B),
        operation="edit_resend",
        target_message_id="u-1",
    )
    store.mark_dispatching(record.client_message_id)
    active = store.active_edit(ACCOUNT, "s-1")
    assert active is not None and active.status == "dispatching"
    store.mark_accepted(record.client_message_id, queue_item_id="q-1")
    assert store.active_edit(ACCOUNT, "s-1") is None  # accepted 历史不算活动编辑


def test_list_by_owner_excludes_accepted(store: ChatStore) -> None:
    first, _ = _put_send(store, "11111111-1111-4111-8111-111111111111")
    _put_send(store, "22222222-2222-4222-8222-222222222222")
    store.mark_dispatching(first.client_message_id)
    store.mark_accepted(first.client_message_id, queue_item_id="q-1")
    pending_items = store.list_by_owner(ACCOUNT, "session", "session-1")
    assert [item.client_message_id for item in pending_items] == [
        "22222222-2222-4222-8222-222222222222"
    ]


# ---------------------------------------------------------------------------
# PendingReplyStore：版本轴与不可逆终态
# ---------------------------------------------------------------------------


def _assert_record(record: PendingReplyRecord, **fields: object) -> None:
    for key, value in fields.items():
        assert getattr(record, key) == value, key


def test_upsert_started_is_idempotent_per_reply(pending: PendingReplyStore) -> None:
    first = pending.upsert_started(
        "reply-1", "s-1", space_id="sp-1", model_id="m-1", billable=True,
        batch_state="yes", expires_at="2026-11-29T12:00:00Z",
    )
    _assert_record(
        first, run_state="running", admission_status="in_progress",
        batch_state="yes", local_version=1, billable=True,
    )
    again = pending.upsert_started("reply-1", "s-1", batch_state="no")
    assert again == first  # 同 reply 读既有：重复 REPLY_START 不改动、不递增版本


def test_transition_bumps_local_version_once(pending: PendingReplyStore) -> None:
    pending.upsert_started("reply-1", "s-1", batch_state="yes")
    awaiting = pending.transition("reply-1", run_state="awaiting_permission")
    assert awaiting.local_version == 2
    resumed = pending.transition(
        "reply-1", run_state="resumed", admission_status="accepted"
    )
    assert resumed.local_version == 3
    terminal = pending.transition(
        "reply-1",
        run_state="terminal",
        close_finished_reason="completed",
        stop_reason=None,
    )
    assert terminal.local_version == 4  # 一次迁移一次递增
    assert terminal.terminal_at is not None
    assert terminal.close_finished_reason == "completed"


def test_transition_without_change_keeps_version(pending: PendingReplyStore) -> None:
    pending.upsert_started("reply-1", "s-1")
    same = pending.transition("reply-1", run_state="running")
    assert same.local_version == 1


def test_terminal_is_irreversible(pending: PendingReplyStore) -> None:
    pending.upsert_started("reply-1", "s-1")
    pending.transition("reply-1", run_state="terminal", close_finished_reason="completed")
    with pytest.raises(PendingReplyStateError):
        pending.transition("reply-1", run_state="running")
    with pytest.raises(PendingReplyStateError):
        pending.transition("reply-1", stop_reason="late")
    assert pending.get("reply-1") is not None
    record = pending.get("reply-1")
    assert record is not None and record.run_state == "terminal"


def test_admission_rejected_cannot_be_overridden(pending: PendingReplyStore) -> None:
    pending.upsert_started("reply-1", "s-1", batch_state="unknown")
    pending.transition(
        "reply-1",
        run_state="admission_rejected",
        admission_status="rejected",
        rejection_code="QUOTA_EXHAUSTED",
    )
    with pytest.raises(PendingReplyStateError):
        pending.transition("reply-1", run_state="terminal", close_finished_reason="error")


def test_list_nonterminal_excludes_terminal_and_admission_rejected(
    pending: PendingReplyStore,
) -> None:
    pending.upsert_started("reply-a", "s-1")
    pending.upsert_started("reply-b", "s-2")
    pending.upsert_started("reply-c", "s-3")
    pending.transition(
        "reply-b", run_state="admission_rejected", admission_status="rejected"
    )
    pending.transition("reply-c", run_state="terminal", close_finished_reason="completed")
    live = [item.reply_id for item in pending.list_nonterminal()]
    assert live == ["reply-a"]


def test_mark_committed_bumps_version_once_and_is_idempotent(
    pending: PendingReplyStore,
) -> None:
    pending.upsert_started("reply-1", "s-1")
    pending.transition("reply-1", run_state="terminal", close_finished_reason="completed")
    assert pending.get("reply-1") is not None
    terminal = pending.get("reply-1")
    assert terminal is not None and terminal.local_version == 2
    committed = pending.mark_committed("reply-1")
    assert committed.committed_at is not None
    assert committed.local_version == 3  # 实际变更（空→有）：递增一次
    again = pending.mark_committed("reply-1")
    assert again.local_version == 3  # 幂等：重复 ack 不递增版本
    assert again.committed_at == committed.committed_at
