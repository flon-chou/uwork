"""辅助轮判据（§8.19.6/§5.13.1；ADR-032）。"""

from __future__ import annotations

import asyncio
import sqlite3
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest

from tests.support.memory_models import stub_memory_models
from tests.support.schema import create_platform_schema
from uwork_kernel.platform.runtime_auth import RuntimeAuthState
from uwork_kernel.turn.auxiliary import (
    AuxiliaryRoundError,
    AuxiliaryRoundService,
    auxiliary_mode_of,
    is_auxiliary_reply_id,
    new_auxiliary_reply_id,
    seed_auxiliary_reply_hint,
)
from uwork_kernel.turn.contract import BatchState, RunState
from uwork_kernel.turn.inflight import is_inflight
from uwork_kernel.turn.ledger import (
    BILLING_INSUFFICIENT_CREDIT,
    BILLING_PRECHECK_REQUIRED,
    RoundBilling,
)
from uwork_kernel.turn.recovery import RoundRecoveryService
from uwork_kernel.turn.round import RoundCloseCoordinator
from uwork_kernel.turn.settle import SettleOutboxWorker
from uwork_kernel.turn.store import PendingReplyStore

SPACE = "sp-aux-0001"
MODEL = "qwen3.8-flash"
EMBED_MODEL = "openai/text-embedding-3-small"
AUX_ID = "aux_aaaaaaaaaaaa"
FUTURE = (datetime.now(UTC) + timedelta(hours=2)).isoformat()
PAST = (datetime.now(UTC) - timedelta(hours=1)).isoformat()


class FakeCloud:
    """云端计费替身：记录预检/轮读/close。"""

    def __init__(
        self,
        *,
        precheck_response: httpx.Response | None = None,
        precheck_error: Exception | None = None,
        round_read: dict[str, Any] | None = None,
        close_status: int = 200,
    ) -> None:
        self.precheck_calls: list[dict[str, Any]] = []
        self.close_calls: list[tuple[str, str, str | None]] = []
        self.reads: list[str] = []
        self._precheck_response = precheck_response
        self._precheck_error = precheck_error
        self._round_read = round_read
        self._close_status = close_status

    async def precheck(
        self,
        reply_id: str,
        session_id: str | None,
        space_id: str,
        model_id: str,
        *,
        round_kind: str = "chat",
    ) -> httpx.Response:
        self.precheck_calls.append({
            "reply_id": reply_id,
            "session_id": session_id,
            "space_id": space_id,
            "model_id": model_id,
            "round_kind": round_kind,
        })
        if self._precheck_error is not None:
            raise self._precheck_error
        assert self._precheck_response is not None
        return self._precheck_response

    async def get_round(self, reply_id: str) -> dict[str, Any] | None:
        self.reads.append(reply_id)
        return self._round_read

    async def close(
        self, reply_id: str, finished_reason: str, stop_reason: str | None = None
    ) -> httpx.Response:
        self.close_calls.append((reply_id, finished_reason, stop_reason))
        return httpx.Response(self._close_status, json={"status": "closed"})


class NoOfficialProbe:
    """官方探测替身：辅助轮不得调用官方探测或中断。"""

    async def snapshot(self, *_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("辅助轮恢复不得做官方探测")

    async def interrupt(self, *_args: Any, **_kwargs: Any) -> None:
        raise AssertionError("辅助轮恢复不得做官方中断")


def _accepted() -> httpx.Response:
    return httpx.Response(
        200, json={"state_version": 1, "expires_at": FUTURE}
    )


@pytest.fixture()
def db(tmp_path: Path) -> Path:
    path = tmp_path / "platform.db"
    create_platform_schema(path)
    return path


def _store(db: Path) -> PendingReplyStore:
    return PendingReplyStore(db)


def test_auxiliary_reply_id_shape() -> None:
    reply_id = new_auxiliary_reply_id()
    assert is_auxiliary_reply_id(reply_id)
    assert len(reply_id) == 16 and reply_id.startswith("aux_")
    assert not is_auxiliary_reply_id("reply-123")
    assert not is_auxiliary_reply_id("aux_ABCDEFGHIJKL")  # 大写/非 base32 小额
    assert not is_auxiliary_reply_id("aux_aaaaaaaaaaaa1")  # 超长


async def test_accepted_auxiliary_round_opens_attributes_and_closes(db: Path) -> None:
    """预检 accepted：登记辅助轮、逐调用归属、显式收口并出 outbox。"""
    cloud = FakeCloud(precheck_response=_accepted(), round_read={"status": "open"})
    store = _store(db)
    coordinator = RoundCloseCoordinator(store, db_path=db, cloud=cloud)
    service = AuxiliaryRoundService(
        billing=cloud, pending=store, coordinator=coordinator, db_path=db
    )
    async with service.open(space_id=SPACE, model_id=MODEL) as reply_id:
        call = cloud.precheck_calls[0]
        assert call == {
            "reply_id": reply_id,
            "session_id": None,
            "space_id": SPACE,
            "model_id": MODEL,
            "round_kind": "auxiliary",
        }
        assert is_auxiliary_reply_id(reply_id)
        record = store.get(reply_id)
        assert record is not None
        assert record.round_kind == "auxiliary"
        assert record.session_id == ""
        assert record.batch_state == BatchState.YES
        assert record.admission_status == "accepted"
        assert record.run_state == RunState.RUNNING
        assert record.expires_at == FUTURE
        assert is_inflight(reply_id)  # 在途保护：恢复扫描跳过
    done = store.get(reply_id)
    assert done is not None
    assert done.run_state == RunState.TERMINAL
    assert done.close_finished_reason == "completed"
    assert not is_inflight(reply_id)
    with sqlite3.connect(db) as conn:
        row = conn.execute(
            "SELECT round_kind, payload_json FROM business_settle_outbox"
            " WHERE reply_id=?", (reply_id,),
        ).fetchone()
    assert row is not None and row[0] == "auxiliary"
    assert '"round_kind": "auxiliary"' in row[1]
    # 统一 outbox 投递 close（辅助轮无会话锁阻塞）
    worker = SettleOutboxWorker(db, store, cloud, close=coordinator)
    await worker.run_once()
    assert cloud.close_calls == [(reply_id, "completed", None)]
    with sqlite3.connect(db) as conn:
        (status,) = conn.execute(
            "SELECT status FROM business_settle_outbox WHERE reply_id=?", (reply_id,)
        ).fetchone()
    assert status == "acked"


async def test_job_error_closes_auxiliary_round_as_error(db: Path) -> None:
    cloud = FakeCloud(precheck_response=_accepted(), round_read={"status": "open"})
    store = _store(db)
    coordinator = RoundCloseCoordinator(store, db_path=db, cloud=cloud)
    service = AuxiliaryRoundService(
        billing=cloud, pending=store, coordinator=coordinator, db_path=db
    )
    with pytest.raises(RuntimeError, match="job failed"):
        async with service.open(space_id=SPACE, model_id=MODEL) as reply_id:
            raise RuntimeError("job failed")
    record = store.get(reply_id)
    assert record is not None
    assert record.run_state == RunState.TERMINAL
    assert record.close_finished_reason == "error"
    assert record.stop_reason == "error"


async def test_rejected_precheck_starts_no_job_and_records_rejection(db: Path) -> None:
    """预检被拒：不启动任何模型调用、不写 outbox、显式失败。"""
    cloud = FakeCloud(
        precheck_response=httpx.Response(
            402, json={"code": BILLING_INSUFFICIENT_CREDIT}
        )
    )
    store = _store(db)
    coordinator = RoundCloseCoordinator(store, db_path=db, cloud=cloud)
    service = AuxiliaryRoundService(
        billing=cloud, pending=store, coordinator=coordinator, db_path=db
    )
    entered = False
    with pytest.raises(AuxiliaryRoundError) as exc:
        async with service.open(space_id=SPACE, model_id=MODEL) as reply_id:
            entered = True
    assert entered is False
    assert exc.value.code == BILLING_INSUFFICIENT_CREDIT
    assert exc.value.status_code == 409
    reply_id = cloud.precheck_calls[0]["reply_id"]
    record = store.get(reply_id)
    assert record is not None
    assert record.run_state == RunState.ADMISSION_REJECTED
    assert record.rejection_code == BILLING_INSUFFICIENT_CREDIT
    assert record.batch_state == BatchState.NO
    with sqlite3.connect(db) as conn:
        assert conn.execute(
            "SELECT COUNT(*) FROM business_settle_outbox"
        ).fetchone()[0] == 0
    assert cloud.close_calls == []


async def test_unknown_precheck_starts_no_job_and_keeps_unknown(db: Path) -> None:
    cloud = FakeCloud(precheck_error=httpx.ConnectError("unreachable"))
    store = _store(db)
    coordinator = RoundCloseCoordinator(store, db_path=db, cloud=cloud)
    service = AuxiliaryRoundService(
        billing=cloud, pending=store, coordinator=coordinator, db_path=db
    )
    entered = False
    with pytest.raises(AuxiliaryRoundError) as exc:
        async with service.open(space_id=SPACE, model_id=MODEL):
            entered = True
    assert entered is False
    assert exc.value.code == BILLING_PRECHECK_REQUIRED
    assert exc.value.status_code == 503
    reply_id = cloud.precheck_calls[0]["reply_id"]
    record = store.get(reply_id)
    assert record is not None
    assert record.batch_state == BatchState.UNKNOWN
    assert record.admission_status == "unknown"


async def test_concurrent_auxiliary_rounds_serialize(db: Path) -> None:
    """同账号在途辅助轮串行：后一间等前一收口后才预检。"""
    cloud = FakeCloud(precheck_response=_accepted(), round_read={"status": "open"})
    store = _store(db)
    coordinator = RoundCloseCoordinator(store, db_path=db, cloud=cloud)
    service = AuxiliaryRoundService(
        billing=cloud, pending=store, coordinator=coordinator, db_path=db
    )
    entered = asyncio.Event()
    release = asyncio.Event()
    first_id = ""

    async def first() -> None:
        nonlocal first_id
        async with service.open(space_id=SPACE, model_id=MODEL) as reply_id:
            first_id = reply_id
            entered.set()
            await release.wait()

    async def second() -> str:
        async with service.open(space_id=SPACE, model_id=MODEL) as reply_id:
            return reply_id

    task1 = asyncio.create_task(first())
    await entered.wait()
    task2 = asyncio.create_task(second())
    await asyncio.sleep(0.05)
    assert len(cloud.precheck_calls) == 1, "前一轮未收口时不得并发预检"
    release.set()
    await task1
    second_id = await task2
    assert second_id != first_id
    assert len(cloud.precheck_calls) == 2


async def test_terminal_close_kicks_outbox_delivery(db: Path) -> None:
    """辅助轮收口立即唤醒 outbox 投递 close，不等 30 秒周期扫描。"""
    cloud = FakeCloud(precheck_response=_accepted(), round_read={"status": "open"})
    store = _store(db)
    holder: dict[str, SettleOutboxWorker] = {}

    def _on_terminal() -> None:
        worker = holder.get("worker")
        if worker is not None:
            worker.kick()

    coordinator = RoundCloseCoordinator(
        store, db_path=db, cloud=cloud, on_terminal=_on_terminal
    )
    service = AuxiliaryRoundService(
        billing=cloud, pending=store, coordinator=coordinator, db_path=db
    )
    worker = SettleOutboxWorker(
        db, store, cloud, close=coordinator, interval_seconds=3600.0
    )
    holder["worker"] = worker
    await worker.start()
    try:
        async with service.open(space_id=SPACE, model_id=MODEL) as reply_id:
            pass
        deadline = asyncio.get_running_loop().time() + 2.0
        while not cloud.close_calls and asyncio.get_running_loop().time() < deadline:
            await asyncio.sleep(0.01)
        assert cloud.close_calls == [(reply_id, "completed", None)]
        with sqlite3.connect(db) as conn:
            (status,) = conn.execute(
                "SELECT status FROM business_settle_outbox WHERE reply_id=?",
                (reply_id,),
            ).fetchone()
        assert status == "acked"
    finally:
        await worker.stop()


async def test_seed_reply_hint_covers_chat_and_embedding_models() -> None:
    models = stub_memory_models()
    seed_auxiliary_reply_hint(models, AUX_ID)
    assert models.chat_model.reply_hint == AUX_ID  # type: ignore[attr-defined]
    assert models.embedding_model.reply_hint == AUX_ID  # type: ignore[attr-defined]


def test_auxiliary_mode_of_fails_closed_on_mismatch(db: Path) -> None:
    store = _store(db)
    aux = store.upsert_started(
        AUX_ID, "", space_id=SPACE, model_id=MODEL, round_kind="auxiliary"
    )
    chat = store.upsert_started(
        "reply-chat-1", "s-1", space_id=SPACE, model_id=MODEL
    )
    inconsistent_kind = store.upsert_started(
        "aux_bbbbbbbbbbbb", "", space_id=SPACE, model_id=MODEL
    )
    inconsistent_shape = store.upsert_started(
        "reply-chat-2", "s-2", space_id=SPACE, model_id=MODEL, round_kind="auxiliary"
    )
    assert auxiliary_mode_of(aux) == "auxiliary"
    assert auxiliary_mode_of(chat) == "chat"
    assert auxiliary_mode_of(inconsistent_kind) is None
    assert auxiliary_mode_of(inconsistent_shape) is None


def _prepare_aux(
    db: Path,
    reply_id: str = AUX_ID,
    *,
    batch_state: str = BatchState.YES,
    admission_status: str = "accepted",
    expires_at: str | None = FUTURE,
) -> PendingReplyStore:
    store = _store(db)
    store.upsert_started(
        reply_id,
        "",
        space_id=SPACE,
        model_id=MODEL,
        billable=True,
        batch_state=batch_state,
        admission_status=admission_status,
        expires_at=expires_at,
        round_kind="auxiliary",
    )
    return store


async def test_recovery_auxiliary_skips_official_probe_and_closes_on_cloud_terminal(
    db: Path,
) -> None:
    store = _prepare_aux(db)
    cloud = FakeCloud(
        round_read={
            "reply_id": AUX_ID,
            "status": "closed",
            "finished_reason": "completed",
            "stop_reason": None,
            "round_kind": "auxiliary",
        }
    )
    coordinator = RoundCloseCoordinator(store, db_path=db, cloud=cloud)
    recovery = RoundRecoveryService(
        store=store, db_path=db, official=NoOfficialProbe(),
        cloud=cloud, close=coordinator,
    )
    await recovery.recover_once()
    record = store.get(AUX_ID)
    assert record is not None
    assert record.run_state == RunState.TERMINAL
    assert record.close_finished_reason == "completed"
    assert cloud.reads and set(cloud.reads) == {AUX_ID}


async def test_recovery_auxiliary_expires_on_lease(db: Path) -> None:
    store = _prepare_aux(db, expires_at=PAST)
    cloud = FakeCloud(round_read=None)  # 云端不可读也不按官方事实推断
    coordinator = RoundCloseCoordinator(store, db_path=db, cloud=cloud)
    recovery = RoundRecoveryService(
        store=store, db_path=db, official=NoOfficialProbe(),
        cloud=cloud, close=coordinator,
    )
    await recovery.recover_once()
    record = store.get(AUX_ID)
    assert record is not None
    assert record.run_state == RunState.TERMINAL
    assert record.close_finished_reason == "interrupted"
    assert record.stop_reason == "expired"


async def test_recovery_auxiliary_unreachable_and_not_expired_stays_pending(
    db: Path,
) -> None:
    store = _prepare_aux(db)
    cloud = FakeCloud(round_read=None)
    coordinator = RoundCloseCoordinator(store, db_path=db, cloud=cloud)
    recovery = RoundRecoveryService(
        store=store, db_path=db, official=NoOfficialProbe(),
        cloud=cloud, close=coordinator,
    )
    await recovery.recover_once()
    record = store.get(AUX_ID)
    assert record is not None
    assert record.run_state == RunState.RUNNING


async def test_recovery_auxiliary_skips_cloud_round_kind_mismatch(db: Path) -> None:
    store = _prepare_aux(db)
    cloud = FakeCloud(
        round_read={
            "reply_id": AUX_ID,
            "status": "closed",
            "finished_reason": "completed",
            "round_kind": "chat",
        }
    )
    coordinator = RoundCloseCoordinator(store, db_path=db, cloud=cloud)
    recovery = RoundRecoveryService(
        store=store, db_path=db, official=NoOfficialProbe(),
        cloud=cloud, close=coordinator,
    )
    await recovery.recover_once()
    record = store.get(AUX_ID)
    assert record is not None
    assert record.run_state == RunState.RUNNING  # fail-closed 不收口


async def test_recovery_inconsistent_predicates_skip_both_paths(db: Path) -> None:
    store = _store(db)
    store.upsert_started(
        "aux_cccccccccccc", "s-1", space_id=SPACE, model_id=MODEL
    )  # kind=chat 但形状像辅助轮
    store.upsert_started(
        "reply-mixed-1", "", space_id=SPACE, model_id=MODEL, round_kind="auxiliary"
    )
    cloud = FakeCloud(round_read={"status": "closed", "finished_reason": "completed"})
    coordinator = RoundCloseCoordinator(store, db_path=db, cloud=cloud)
    recovery = RoundRecoveryService(
        store=store, db_path=db, official=NoOfficialProbe(),
        cloud=cloud, close=coordinator,
    )
    await recovery.recover_once()
    assert store.get("aux_cccccccccccc").run_state == RunState.RUNNING  # type: ignore[union-attr]
    assert store.get("reply-mixed-1").run_state == RunState.RUNNING  # type: ignore[union-attr]
    assert cloud.reads == []


async def test_recovery_auxiliary_reprecheck_uses_auxiliary_kind(db: Path) -> None:
    """崩溃于预检未决：补预检携辅助轮形状；接受后无调用批次显式中断收口。"""
    store = _prepare_aux(
        db,
        batch_state=BatchState.UNKNOWN,
        admission_status="in_progress",
        expires_at=None,
    )
    cloud = FakeCloud(precheck_response=_accepted(), round_read={"status": "open"})
    coordinator = RoundCloseCoordinator(store, db_path=db, cloud=cloud)
    recovery = RoundRecoveryService(
        store=store, db_path=db, official=NoOfficialProbe(),
        cloud=cloud, close=coordinator,
    )
    await recovery.recover_once()
    assert cloud.precheck_calls == [{
        "reply_id": AUX_ID,
        "session_id": None,
        "space_id": SPACE,
        "model_id": MODEL,
        "round_kind": "auxiliary",
    }]
    record = store.get(AUX_ID)
    assert record is not None
    assert record.run_state == RunState.TERMINAL
    assert record.close_finished_reason == "interrupted"
    assert record.committed_at is None  # 等 outbox ack 封账


async def test_round_billing_precheck_wire_shape_auxiliary_vs_chat() -> None:
    captured: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        return httpx.Response(200, json={"state_version": 1})

    billing = RoundBilling(
        "http://cloud.test",
        transport=httpx.MockTransport(handler),
        auth_state=RuntimeAuthState("login-token", "gw-token"),
    )
    await billing.precheck(AUX_ID, None, SPACE, MODEL, round_kind="auxiliary")
    await billing.precheck("reply-chat", "session-1", SPACE, MODEL)
    aux_body = captured[0].read().decode()
    chat_body = captured[1].read().decode()
    assert '"round_kind":"auxiliary"' in aux_body
    assert '"session_id":null' in aux_body
    assert '"round_kind"' not in chat_body
    assert '"session_id":"session-1"' in chat_body


async def test_dream_endpoint_maps_auxiliary_rejection_to_http() -> None:
    """dream 端点：辅助轮预检拒绝显式映射 HTTP（409＋拒绝码）。"""
    from types import SimpleNamespace

    from fastapi import FastAPI
    from httpx import ASGITransport, AsyncClient

    from uwork_kernel.api.memories import build_dream_router
    from uwork_kernel.turn.ledger import BILLING_INSUFFICIENT_CREDIT

    class _Service:
        async def trigger(self, *_args: Any, **_kwargs: Any) -> Any:
            raise AuxiliaryRoundError(BILLING_INSUFFICIENT_CREDIT, "积分不足")

    class _Manager:
        def get_space(self, _space_id: str) -> Any:
            return SimpleNamespace(status="active", kind="normal")

    app = FastAPI()
    app.include_router(build_dream_router(_Service(), _Manager()))
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.post("/v1/spaces/sp-aux-0001/dream", json={})
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "BILLING_INSUFFICIENT_CREDIT"
