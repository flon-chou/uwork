"""本地数据内核面判据（US-CLI-52；§11.18.7）。

覆盖：运行/等待/封账轮次与在途安装读取；封账在空闲时通过、在途时拒绝并给出
具体阻塞（不停止现有任务）。
"""

from __future__ import annotations

import asyncio
import sqlite3
from pathlib import Path

import pytest

from uwork_kernel.api.local_data import (
    build_local_data_router,
    is_local_data_quiesced,
    reset_local_data_quiesce,
)
from uwork_kernel.knowledge.jobs import build_kb_jobs_provider

ACCOUNT = "qz4m2xk7ab3c"


@pytest.fixture(autouse=True)
def _reset_quiesce() -> None:
    reset_local_data_quiesce()


def _db(account_dir: Path) -> sqlite3.Connection:
    from uwork_kernel.platform.db import init_databases

    account_dir.mkdir(parents=True, exist_ok=True)
    init_databases(account_dir)
    return sqlite3.connect(account_dir / "platform.db")


def _insert_round(conn: sqlite3.Connection, reply_id: str, run_state: str) -> None:
    conn.execute(
        "INSERT INTO business_pending_reply (reply_id, session_id, billable, batch_state,"
        " admission_status, run_state, local_version, worked_ms, round_kind, started_at)"
        " VALUES (?, 'sess-1', 1, 'yes', 'accepted', ?, 1, 0, 'chat', '2026-12-01T00:00:00')",
        (reply_id, run_state),
    )
    conn.commit()


def test_state_reports_idle_when_no_round(tmp_path: Path) -> None:
    account_dir = tmp_path / "accounts" / ACCOUNT
    router = build_local_data_router(account_dir, asyncio.Lock())
    state = asyncio.run(router.routes[0].endpoint())  # type: ignore[operator]
    assert state["running"] == 0
    assert state["waiting"] == 0
    assert state["sealed"] == 0
    assert state["installs"] == []


def test_state_reports_running_and_waiting(tmp_path: Path) -> None:
    account_dir = tmp_path / "accounts" / ACCOUNT
    conn = _db(account_dir)
    _insert_round(conn, "r-run", "running")
    _insert_round(conn, "r-wait", "awaiting_permission")
    conn.close()
    router = build_local_data_router(account_dir, asyncio.Lock())
    state = asyncio.run(router.routes[0].endpoint())  # type: ignore[operator]
    assert state["running"] == 1
    assert state["waiting"] == 1


def test_quiesce_blocks_when_round_in_flight(tmp_path: Path) -> None:
    account_dir = tmp_path / "accounts" / ACCOUNT
    conn = _db(account_dir)
    _insert_round(conn, "r-run", "running")
    conn.close()
    router = build_local_data_router(account_dir, asyncio.Lock())
    result = asyncio.run(router.routes[1].endpoint())  # type: ignore[operator]
    assert result["ok"] is False
    kinds = {item["kind"] for item in result["blockers"]}
    assert "running" in kinds


def test_quiesce_passes_when_idle(tmp_path: Path) -> None:
    account_dir = tmp_path / "accounts" / ACCOUNT
    _db(account_dir).close()
    router = build_local_data_router(account_dir, asyncio.Lock())
    result = asyncio.run(router.routes[1].endpoint())  # type: ignore[operator]
    assert result["ok"] is True
    assert result["blockers"] == []
    assert is_local_data_quiesced() is True


def test_quiesce_blocks_when_kb_job_busy(tmp_path: Path) -> None:
    account_dir = tmp_path / "accounts" / ACCOUNT
    _db(account_dir).close()

    async def busy_provider() -> list[dict[str, object]]:
        return [{"kb_id": "kb1", "status": "indexing"}]

    router = build_local_data_router(
        account_dir, asyncio.Lock(), kb_jobs_provider=busy_provider
    )
    result = asyncio.run(router.routes[1].endpoint())  # type: ignore[operator]
    assert result["ok"] is False
    assert {item["kind"] for item in result["blockers"]} == {"kb_job"}
    assert is_local_data_quiesced() is False


def test_quiesce_blocks_when_kb_job_unknown(tmp_path: Path) -> None:
    account_dir = tmp_path / "accounts" / ACCOUNT
    _db(account_dir).close()

    async def unknown_provider() -> list[dict[str, object]]:
        return [{"kb_id": "unknown", "status": "unknown"}]

    router = build_local_data_router(
        account_dir, asyncio.Lock(), kb_jobs_provider=unknown_provider
    )
    result = asyncio.run(router.routes[1].endpoint())  # type: ignore[operator]
    assert result["ok"] is False
    assert {item["kind"] for item in result["blockers"]} == {"unknown"}


def test_state_awaits_async_kb_provider(tmp_path: Path) -> None:
    account_dir = tmp_path / "accounts" / ACCOUNT
    _db(account_dir).close()

    async def busy_provider() -> list[dict[str, object]]:
        return [{"kb_id": "kb1", "status": "indexing"}]

    router = build_local_data_router(
        account_dir, asyncio.Lock(), kb_jobs_provider=busy_provider
    )
    state = asyncio.run(router.routes[0].endpoint())  # type: ignore[operator]
    assert state["kb_jobs"] == [{"kb_id": "kb1", "status": "indexing"}]


def test_kb_jobs_provider_failure_reports_unknown(tmp_path: Path) -> None:
    account_dir = tmp_path / "accounts" / ACCOUNT

    def broken() -> list[dict[str, object]]:
        raise RuntimeError("kb read failed")

    router = build_local_data_router(account_dir, asyncio.Lock(), kb_jobs_provider=broken)
    state = asyncio.run(router.routes[0].endpoint())  # type: ignore[operator]
    assert state["kb_jobs"] == [{"kb_id": "unknown", "status": "unknown"}]


class _FakeKbRuntime:
    """最小 KB 运行时替身：只提供 list_kbs（§11.18.7 作业读面）。"""

    def __init__(self, items: list[dict[str, str]], fail: bool = False) -> None:
        self.service = self
        self._items = items
        self._fail = fail

    async def list_kbs(self) -> list[dict[str, str]]:
        if self._fail:
            raise RuntimeError("kb read failed")
        return self._items


def test_kb_jobs_provider_lists_only_busy_statuses() -> None:
    provider = build_kb_jobs_provider(_FakeKbRuntime([
        {"kb_id": "kb1", "state": "idle"},
        {"kb_id": "kb2", "state": "processing"},
        {"kb_id": "kb3", "state": "attention"},
    ]))
    jobs = asyncio.run(provider())
    assert jobs == [{"kb_id": "kb2", "status": "processing"}]


def test_kb_jobs_provider_reports_unknown_on_failure() -> None:
    provider = build_kb_jobs_provider(_FakeKbRuntime([], fail=True))
    assert asyncio.run(provider()) == [{"kb_id": "unknown", "status": "unknown"}]


@pytest.mark.parametrize(
    ("run_state", "blocker_kind"),
    [("running", "running"), ("awaiting_permission", "waiting")],
)
def test_blocker_kinds_are_specific(run_state: str, blocker_kind: str, tmp_path: Path) -> None:
    account_dir = tmp_path / "accounts" / ACCOUNT
    conn = _db(account_dir)
    _insert_round(conn, "r-1", run_state)
    conn.close()
    router = build_local_data_router(account_dir, asyncio.Lock())
    result = asyncio.run(router.routes[1].endpoint())  # type: ignore[operator]
    assert {item["kind"] for item in result["blockers"]} == {blocker_kind}
