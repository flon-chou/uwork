"""内核进程生命周期（§11.8）：账号单例锁与轮次归属跨进程防护。"""

from __future__ import annotations

import json
import os
import sqlite3
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from tests.support.schema import create_platform_schema
from uwork_kernel.platform import lifecycle
from uwork_kernel.turn.contract import BatchState
from uwork_kernel.turn.recovery import RoundRecoveryService
from uwork_kernel.turn.store import PendingReplyStore

ACCOUNT = "qz4m2xk7ab3c"


@pytest.fixture(autouse=True)
def data_root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    root = tmp_path / "data"
    root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(root))
    return root


def test_account_lock_rejects_live_holder_and_releases(data_root: Path) -> None:
    lock = lifecycle.acquire_account_lock(ACCOUNT, 18000)
    try:
        with pytest.raises(lifecycle.KernelAlreadyRunning):
            lifecycle.acquire_account_lock(ACCOUNT, 18001)
    finally:
        lock.release()
    again = lifecycle.acquire_account_lock(ACCOUNT, 18002)
    again.release()


def test_account_lock_takes_over_stale_holder(data_root: Path) -> None:
    path = data_root / "tmp" / f"kernel-{ACCOUNT}.lock"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps({"pid": 2**22, "instance": "dead", "epoch": "gone", "port": 18000}),
        encoding="utf-8",
    )
    lock = lifecycle.acquire_account_lock(ACCOUNT, 18010)
    try:
        assert json.loads(path.read_text(encoding="utf-8"))["port"] == 18010
    finally:
        lock.release()


def test_release_keeps_lock_taken_by_newer_instance(data_root: Path) -> None:
    lock = lifecycle.acquire_account_lock(ACCOUNT, 18020)
    path = lock.path
    path.write_text(
        json.dumps({"pid": os.getpid(), "instance": "newer", "epoch": "x", "port": 18021}),
        encoding="utf-8",
    )
    lock.release()
    assert path.exists()


class _IdleOfficial:
    async def snapshot(self, reply_id: str, session_id: str) -> Any:
        return SimpleNamespace(status="idle", active_reply_id=None, finished_reason=None)

    async def interrupt(self, session_id: str) -> None:
        return None


class _UnreachableCloud:
    async def get_round(self, reply_id: str) -> dict[str, Any] | None:
        return None


class _RecordingClose:
    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []

    async def mark_terminal(self, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(kwargs)
        return kwargs


def _store_with_owner(
    db: Path, reply_id: str, *, pid: int | None, epoch: str | None
) -> PendingReplyStore:
    store = PendingReplyStore(db)
    store.upsert_started(
        reply_id=reply_id,
        session_id="s-1",
        space_id="sp-1",
        model_id="m-1",
        billable=False,
        batch_state=BatchState.NO,
        admission_status="accepted",
    )
    with sqlite3.connect(db) as conn:
        conn.execute(
            "UPDATE business_pending_reply SET owner_pid=?, owner_epoch=? WHERE reply_id=?",
            (pid, epoch, reply_id),
        )
    return store


async def _recover(db: Path, store: PendingReplyStore, close: _RecordingClose) -> None:
    service = RoundRecoveryService(
        store=store,
        db_path=db,
        official=_IdleOfficial(),
        cloud=_UnreachableCloud(),
        close=close,
    )
    await service.recover_once()


async def test_recovery_skips_round_of_live_foreign_process(tmp_path: Path) -> None:
    db = tmp_path / "platform.db"
    create_platform_schema(db)
    parent = os.getppid()
    epoch = lifecycle.process_start_time(parent)
    store = _store_with_owner(db, "reply-live", pid=parent, epoch=epoch)
    close = _RecordingClose()
    await _recover(db, store, close)
    assert close.calls == []  # 非本进程存活持有者的轮次不标 terminal
    assert store.get("reply-live").run_state == "running"  # type: ignore[union-attr]


async def test_recovery_adopts_round_of_dead_process(tmp_path: Path) -> None:
    db = tmp_path / "platform.db"
    create_platform_schema(db)
    store = _store_with_owner(db, "reply-dead", pid=2**22, epoch="gone")
    close = _RecordingClose()
    await _recover(db, store, close)
    assert close.calls and close.calls[0]["reply_id"] == "reply-dead"


async def test_recovery_adopts_legacy_row_without_owner(tmp_path: Path) -> None:
    db = tmp_path / "platform.db"
    create_platform_schema(db)
    store = _store_with_owner(db, "reply-legacy", pid=None, epoch=None)
    close = _RecordingClose()
    await _recover(db, store, close)
    assert close.calls and close.calls[0]["reply_id"] == "reply-legacy"

def test_account_lock_takes_over_corrupt_lock_file(data_root: Path) -> None:
    path = data_root / "tmp" / f"kernel-{ACCOUNT}.lock"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("{not-json", encoding="utf-8")
    lock = lifecycle.acquire_account_lock(ACCOUNT, 18030)
    try:
        assert json.loads(path.read_text(encoding="utf-8"))["port"] == 18030
    finally:
        lock.release()


def test_configure_kernel_logging_rejects_invalid_account_key(
    data_root: Path,
) -> None:
    with pytest.raises(ValueError):
        lifecycle.configure_kernel_logging("bad-account-key")
    assert not (data_root / "logs").exists()


def test_acquire_retries_when_reclaim_sees_changed_lock(
    data_root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """接管判定返回 False（内容已变）须重试重读，不得落出 except 触发未绑定 fd。"""
    path = data_root / "tmp" / f"kernel-{ACCOUNT}.lock"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"pid": 2**22, "instance": "x", "epoch": "y"}), encoding="utf-8")
    monkeypatch.setattr(lifecycle, "process_running", lambda *a: False)
    monkeypatch.setattr(lifecycle, "_remove_if_unchanged", lambda *a: False)
    with pytest.raises(lifecycle.KernelAlreadyRunning):
        lifecycle.acquire_account_lock(ACCOUNT, 18040)


def test_remove_if_unchanged_never_deletes_valid_lock_without_holder(
    data_root: Path,
) -> None:
    path = data_root / "tmp" / f"kernel-{ACCOUNT}.lock"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"pid": 1, "instance": "live", "epoch": "e"}), encoding="utf-8")
    assert lifecycle._remove_if_unchanged(path, None) is False
    assert path.exists()


def test_concurrent_acquire_has_single_winner(data_root: Path) -> None:
    import threading

    results: list[str] = []
    barrier = threading.Barrier(4)

    def attempt() -> None:
        barrier.wait()
        try:
            lock = lifecycle.acquire_account_lock(ACCOUNT, 18050)
        except lifecycle.KernelAlreadyRunning:
            results.append("rejected")
        else:
            results.append("won")
            lock.release()

    threads = [threading.Thread(target=attempt) for _ in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert results.count("won") == 1
