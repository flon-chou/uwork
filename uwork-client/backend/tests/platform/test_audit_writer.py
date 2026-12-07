"""端侧审计哈希链写入器（聊天窗口重设计 Task 2；软件设计 §2.7.2 business_audit_outbox）。

chain_index 是全局唯一轴：进程内模块级全局锁串行追加，多账号并发共用
一条链；entry_hash 字节协议与 tests/platform/test_audit_payload.py 的 golden 向量
同源（SHA-256(hex_decode(prev_hash) || uint64_be(chain_index) || UTF8(payload_json))）。
"""

from __future__ import annotations

import sqlite3
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

from tests.support.schema import create_platform_schema
from uwork_kernel.platform.audit import AuditWriter


def test_audit_writer_keeps_chain_unique_under_concurrent_accounts(
    tmp_path: Path,
) -> None:
    db = tmp_path / "platform.db"
    create_platform_schema(db)

    def append_one(index: int) -> None:
        with sqlite3.connect(db) as conn:
            conn.execute("BEGIN IMMEDIATE")
            AuditWriter().append(conn, "session.deleted", {
                "account_id": f"account-{index % 2}",
                "session_id": f"session-{index}",
                "result": "deleted",
            })
            conn.commit()

    with ThreadPoolExecutor(max_workers=8) as pool:
        list(pool.map(append_one, range(40)))

    with sqlite3.connect(db) as conn:
        rows = conn.execute(
            "SELECT chain_index, prev_hash, entry_hash FROM business_audit_outbox "
            "ORDER BY chain_index",
        ).fetchall()
    assert [row[0] for row in rows] == list(range(1, 41))
    assert rows[0][1] == "0" * 64
    assert all(rows[i][1] == rows[i - 1][2] for i in range(1, len(rows)))


def test_audit_writer_entry_hash_matches_registered_protocol(tmp_path: Path) -> None:
    """entry_hash 复算与 golden 向量同公式；payload 仅调用方传入的元数据。"""
    import hashlib
    import json

    db = tmp_path / "platform.db"
    create_platform_schema(db)
    payload = {"session_id": "s-1", "target_message_id": "u-1", "result": "ok"}
    with sqlite3.connect(db) as conn:
        conn.execute("BEGIN IMMEDIATE")
        AuditWriter().append(conn, "message.edit_resend", payload)
        conn.commit()
        row = conn.execute(
            "SELECT chain_index, event_type, payload_json, prev_hash, entry_hash"
            " FROM business_audit_outbox",
        ).fetchone()

    chain_index, event_type, payload_json, prev_hash, entry_hash = row
    assert (chain_index, event_type, prev_hash) == (1, "message.edit_resend", "0" * 64)
    assert json.loads(payload_json) == payload
    head = bytes.fromhex(prev_hash) + chain_index.to_bytes(8, "big")
    expected = hashlib.sha256(head + payload_json.encode("utf-8")).hexdigest()
    assert entry_hash == expected


def test_audit_writer_without_write_transaction_fails_loudly(tmp_path: Path) -> None:
    """调用方未开写事务即竞写：UNIQUE(chain_index) 冲突显式抛出，链不被静默破坏。

    WAL 下编排：持锁连接 BEGIN IMMEDIATE 持有未提交的 chain 2；违规连接
    （未开写事务）autocommit 读链尾只见 chain 1、算出 chain 2，随后 INSERT 等
    WAL 写者锁；持锁方在其等待期间提交并释放写者锁，违规连接以新快照插入
    已存在的 chain 2 → 撞 uq_audit_outbox_chain，错误显式抛给调用方而不是
    写进断链。
    """
    db = tmp_path / "platform.db"
    create_platform_schema(db)
    with sqlite3.connect(db) as setup:
        setup.execute("PRAGMA journal_mode=WAL")  # WAL：提交不被等待写者阻塞

    with sqlite3.connect(db) as seed:
        seed.execute("BEGIN IMMEDIATE")
        AuditWriter().append(seed, "session.deleted", {"seq": 1})
        seed.commit()

    holder = sqlite3.connect(db, timeout=10.0, check_same_thread=False)
    holder.execute("BEGIN IMMEDIATE")
    AuditWriter().append(holder, "session.deleted", {"seq": 2})  # 未提交，他人不可见

    def commit_holder_later() -> None:
        time.sleep(1.0)
        holder.commit()

    committer = threading.Thread(target=commit_holder_later)
    committer.start()

    violator = sqlite3.connect(db, timeout=10.0)  # 违反「append 前须开写事务」契约
    try:
        with pytest.raises(sqlite3.IntegrityError):
            AuditWriter().append(violator, "session.deleted", {"seq": 3})
    finally:
        committer.join()
        holder.close()
        violator.close()

    with sqlite3.connect(db) as conn:
        rows = conn.execute(
            "SELECT chain_index, prev_hash, entry_hash FROM business_audit_outbox"
            " ORDER BY chain_index",
        ).fetchall()
    assert [row[0] for row in rows] == [1, 2]  # 只有持锁方那条落库，链完整
    assert rows[0][1] == "0" * 64
    assert rows[1][1] == rows[0][2]
