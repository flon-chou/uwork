"""启动恢复与 settle outbox 判据（聊天窗口重设计 Task 4；设计 §11.5/§11.6）。

- 官方 reply 级快照持久终态优先；云端终态仅打断同 reply 的 active running。
- admission in_progress/unknown＋batch unknown 且目标 reply 不在途：补 precheck
  （先于官方终态分支——官方已终态的 unknown 行同样先补预检收敛，防 R-15 饿死）。
- 官方 unknown 跳过；idle 无终态证据标 error；两类 awaiting 保持挂起。
- outbox：2xx 或 409＋权威终态才 ack；404/不可达/open 全部退避保留（R-15）。
- R-6 装配：账号运行时注册 recovery/worker（lifespan 链，启动异常上抛、
  反序停止），引导运行时不注册。

测试替身在本文件内定义具体行为；生产代码不依赖它们（计划 §2.4）。
"""

from __future__ import annotations

import asyncio
import json
import sqlite3
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from agentscope.message import Msg, TextBlock
from agentscope.types import ReplyFinishedReason
from fastapi import FastAPI

from tests.support.schema import create_platform_schema
from uwork_kernel.assembly.app import build_app
from uwork_kernel.turn.contract import BatchState, RunState
from uwork_kernel.turn.inflight import (
    acquire_inflight,
    adopt_inflight,
    complete_handoff,
    is_inflight,
    reclaim_pending_handoff,
    release_inflight,
)
from uwork_kernel.turn.ledger import CloudCredentialInvalid, CloudRoundUnavailable
from uwork_kernel.turn.official_probe import OfficialRuntimeProbe
from uwork_kernel.turn.recovery import (
    RoundRecoveryService,
    chain_round_services_lifespan,
)
from uwork_kernel.turn.round import RoundCloseCoordinator
from uwork_kernel.turn.settle import SettleOutboxWorker
from uwork_kernel.turn.store import PendingReplyStore

SESSION = "s-1"
SPACE = "sp-1"
MODEL = "m-1"
ACCOUNT = "qz4m2xk7ab3c"
# 默认租期取未来时刻：expires 判据用显式过期时刻单独构造（不随运行日期漂移）
EXPIRES = (datetime.now(UTC) + timedelta(hours=1)).isoformat()


class RecordingCloud:
    """云端轮端点替身（§11.5 恢复核对 + §11.6 close 投递面）。"""

    def __init__(
        self, status: str = "open", finished_reason: str = "interrupted", *,
        stop_reason: str | None = None, close_status: int = 200,
        read_mode: str = "reachable", state_version: int = 1,
        execution_state: str | None = None,
    ) -> None:
        self.status = status
        self.finished_reason = finished_reason
        self.stop_reason = stop_reason
        self.close_status = close_status
        self.read_mode = read_mode  # "reachable"｜"not_found"（轮读 404 语义）
        self.state_version = state_version
        self.execution_state = execution_state
        self.calls: list[dict] = []
        self.closes: list[dict] = []
        self.close_calls = 0
        self.prechecks: list[dict] = []
        self.reads: list[str] = []
        self.precheck_response = httpx.Response(200, json={})

    async def get_round(self, reply_id: str) -> dict:
        self.reads.append(reply_id)
        if self.read_mode == "not_found":
            raise CloudRoundUnavailable(f"云端轮读取 HTTP 404：{reply_id}")
        return {
            "reply_id": reply_id,
            "status": self.status,
            "finished_reason": self.finished_reason,
            "stop_reason": self.stop_reason,
            "state_version": self.state_version,
            "execution_state": self.execution_state,
        }

    async def transition_execution(
        self, reply_id: str, state: str, expected_state_version: int
    ) -> dict:
        self.calls.append({
            "reply_id": reply_id,
            "state": state,
            "expected_state_version": expected_state_version,
        })
        return {"execution_state": state, "state_version": expected_state_version + 1}

    async def close(
        self, reply_id: str, finished_reason: str, stop_reason: str | None = None
    ) -> httpx.Response:
        self.close_calls += 1
        self.closes.append({
            "reply_id": reply_id,
            "finished_reason": finished_reason,
            "stop_reason": stop_reason,
        })
        return httpx.Response(self.close_status, json={})

    def armed(self) -> bool:
        return True

    async def precheck(
        self, reply_id: str, session_id: str, space_id: str, model_id: str
    ) -> httpx.Response:
        self.prechecks.append({
            "reply_id": reply_id, "session_id": session_id,
            "space_id": space_id, "model_id": model_id,
        })
        return self.precheck_response


class UnreachableCloud(RecordingCloud):
    """不可达替身：轮读/close 全部失败。"""

    def __init__(self) -> None:
        super().__init__()
        self.close_calls = 0

    async def get_round(self, reply_id: str) -> dict | None:
        return None

    async def close(
        self, reply_id: str, finished_reason: str, stop_reason: str | None = None
    ) -> httpx.Response:
        raise RuntimeError("network down")


class _RoundAfterPrecheckCloud(RecordingCloud):
    """生产时序替身：预检建轮前轮读 404（unknown 行的云端轮尚不存在），
    2xx 预检建轮后轮读恢复可见。"""

    def __init__(self) -> None:
        super().__init__()
        self.read_mode = "not_found"

    async def precheck(
        self, reply_id: str, session_id: str, space_id: str, model_id: str
    ) -> httpx.Response:
        response = await super().precheck(reply_id, session_id, space_id, model_id)
        if response.status_code // 100 == 2:
            self.read_mode = "reachable"  # 预检建轮：轮读恢复可见
        return response


class _PrecheckUnreachableCloud(UnreachableCloud):
    """预检不可达（网络故障窗口）＋轮读不可达（None 语义）。"""

    def __init__(self) -> None:
        super().__init__()
        self.precheck_attempts: list[str] = []  # 记录补预检尝试（不可达也须证明门控已触发）

    async def precheck(
        self, reply_id: str, session_id: str, space_id: str, model_id: str
    ) -> httpx.Response:
        self.precheck_attempts.append(reply_id)
        raise RuntimeError("network down")


class RecordingClose:
    """coordinator 替身：记录 mark_terminal 关键字参数。"""

    def __init__(self) -> None:
        self.calls: list[dict] = []

    async def mark_terminal(
        self, reply_id: str, *, product_state: str,
        finished_reason: str | None, stop_reason: str | None,
        expected_local_version: int | None = None,
    ) -> dict:
        self.calls.append({
            "reply_id": reply_id, "product_state": product_state,
            "finished_reason": finished_reason, "stop_reason": stop_reason,
        })
        return {"reply_id": reply_id}


class _SpyCloseCoordinator(RoundCloseCoordinator):
    """真实 coordinator＋调用记录：既断言收口走到，又落真实本地终态。"""

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self.calls: list[dict[str, Any]] = []

    async def mark_terminal(
        self, reply_id: str, *, product_state: str,
        finished_reason: str | None, stop_reason: str | None,
        expected_local_version: int | None = None,
    ) -> Any:
        self.calls.append({
            "reply_id": reply_id, "product_state": product_state,
            "finished_reason": finished_reason, "stop_reason": stop_reason,
        })
        return await super().mark_terminal(
            reply_id, product_state=product_state,
            finished_reason=finished_reason, stop_reason=stop_reason,
            expected_local_version=expected_local_version,
        )


class OfficialHistoryStub:
    """官方 reply 级快照替身：会话状态与各 reply 持久终态分开记录。"""

    def __init__(
        self,
        status: str,
        asking: dict[str, str],
        finished: dict[str, str] | None = None,
        *,
        active_reply_id: str | None = None,
    ) -> None:
        self.status = status
        self.asking = asking
        self.finished = finished or {}
        self.active_reply_id = active_reply_id
        self.chat_calls: list[dict] = []

    async def snapshot(self, reply_id: str, session_id: str) -> Any:
        self.chat_calls.append({"kind": "snapshot", "reply_id": reply_id})
        active = self.active_reply_id
        if active is None and self.status == "running":
            active = reply_id
        status = "awaiting_permission" if reply_id in self.asking else self.status
        return SimpleNamespace(
            status=status,
            active_reply_id=active,
            finished_reason=self.finished.get(reply_id),
        )

    async def interrupt(self, session_id: str) -> None:
        self.chat_calls.append({"kind": "interrupt", "session_id": session_id})


def _prepare(db_path: Path, reply_id: str, **kwargs: Any) -> PendingReplyStore:
    store = PendingReplyStore(db_path)
    store.upsert_started(
        reply_id=reply_id, session_id=kwargs.pop("session_id", SESSION),
        space_id=kwargs.pop("space_id", SPACE),
        model_id=kwargs.pop("model_id", MODEL),
        billable=kwargs.pop("billable", True),
        batch_state=kwargs.pop("batch_state", BatchState.YES),
        admission_status=kwargs.pop("admission_status", "accepted"),
        expires_at=kwargs.pop("expires_at", EXPIRES),
    )
    assert not kwargs
    return store


@pytest.fixture()
def db(tmp_path: Path) -> Path:
    platform = tmp_path / "platform.db"
    create_platform_schema(platform)
    return platform


# ---------------------------------------------------------------------------
# Step 2：启动恢复（计划原文判据）
# ---------------------------------------------------------------------------


async def test_recovery_closes_cloud_terminal_without_reopening(tmp_path: Path) -> None:
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path, "reply-recover")
    close = RecordingClose()
    recovery = RoundRecoveryService(
        store=store,
        db_path=db,
        official=OfficialHistoryStub(status="idle", asking={}),
        cloud=RecordingCloud(status="closed"),
        close=close,
    )

    await recovery.recover_once()

    record = store.get("reply-recover")
    assert record is not None
    assert record.run_state == "running"  # close 是替身：本地态由真实 coordinator 落
    assert close.calls[0]["finished_reason"] == "interrupted"


async def test_recovery_via_real_coordinator_marks_terminal(db: Path) -> None:
    store = _prepare(db, "reply-real")
    cloud = RecordingCloud(status="closed", finished_reason="interrupted")
    coordinator = RoundCloseCoordinator(store, db_path=db, cloud=cloud)
    recovery = RoundRecoveryService(
        store=store,
        db_path=db,
        official=OfficialHistoryStub(status="idle", asking={}),
        cloud=cloud,
        close=coordinator,
    )
    await recovery.recover_once()
    record = store.get("reply-real")
    assert record is not None
    assert record.run_state == "terminal"
    assert record.close_finished_reason == "interrupted"
    with sqlite3.connect(db) as conn:
        rows = conn.execute("SELECT reply_id FROM business_settle_outbox").fetchall()
    assert rows == [("reply-real",)]


async def test_recovery_interrupts_running_official_first(db: Path) -> None:
    store = _prepare(db, "reply-live")
    official = OfficialHistoryStub(status="running", asking={})
    cloud = RecordingCloud(status="stopped", finished_reason="partial_due_to_credit",
                           stop_reason="credit_exhausted")
    close = RecordingClose()
    recovery = RoundRecoveryService(
        store=store, db_path=db, official=official, cloud=cloud, close=close,
    )
    await recovery.recover_once()
    kinds = [call["kind"] for call in official.chat_calls]
    assert kinds == ["snapshot", "interrupt"]  # 先核对目标 reply，再 interrupt＋收尾
    assert close.calls[0]["product_state"] == "stopped"
    assert close.calls[0]["finished_reason"] == "partial_due_to_credit"
    assert close.calls[0]["stop_reason"] == "credit_exhausted"


async def test_recovery_reprechecks_unadmitted_unknown_round(db: Path) -> None:
    store = _prepare(
        db, "reply-rep", batch_state=BatchState.UNKNOWN,
        admission_status="in_progress",
    )
    official = OfficialHistoryStub(status="idle", asking={})
    cloud = RecordingCloud()
    cloud.precheck_response = httpx.Response(200, json={
        "reply_id": "reply-rep", "status": "open", "expires_at": EXPIRES,
    })
    close = RecordingClose()
    recovery = RoundRecoveryService(
        store=store, db_path=db, official=official, cloud=cloud, close=close,
    )
    await recovery.recover_once()
    assert cloud.prechecks[0]["reply_id"] == "reply-rep"  # 同 reply_id 幂等补 precheck
    record = store.get("reply-rep")
    assert record is not None
    assert record.batch_state == "yes"
    assert record.admission_status == "accepted"


async def test_recovery_reprechecks_middleware_unknown_rows(db: Path) -> None:
    # P1-1：中间件 unknown 路径真实态（§8.3 预检网络/5xx 后官方以
    # REPLY_END(ERROR) 收尾并持久 finished_reason=error）——补 precheck 必须
    # 先于官方终态分支收敛；否则 R-15 只写 close_intent 空转，会话永久 in_flight
    store = _prepare(
        db, "reply-unkmid", batch_state=BatchState.UNKNOWN,
        admission_status="unknown", expires_at=None,
    )
    official = OfficialHistoryStub(
        status="idle", asking={}, finished={"reply-unkmid": "error"},
    )
    cloud = _RoundAfterPrecheckCloud()  # 预检建轮前轮读 404（生产真实时序）
    cloud.precheck_response = httpx.Response(200, json={
        "reply_id": "reply-unkmid", "status": "open", "expires_at": EXPIRES,
    })
    close = _SpyCloseCoordinator(store, db_path=db, cloud=cloud)
    recovery = RoundRecoveryService(
        store=store, db_path=db, official=official, cloud=cloud, close=close,
    )
    await recovery.recover_once()
    assert [call["reply_id"] for call in cloud.prechecks] == ["reply-unkmid"]
    assert close.calls == [{  # 官方终态收口走既有 mark_terminal 单一路径
        "reply_id": "reply-unkmid", "product_state": "error",
        "finished_reason": "error", "stop_reason": "error",
    }]
    record = store.get("reply-unkmid")
    assert record is not None
    assert record.batch_state == "yes"  # 补 precheck 已收敛 admission
    assert record.admission_status == "accepted"
    assert record.run_state == "terminal"
    assert record.close_finished_reason == "error"
    with sqlite3.connect(db) as conn:
        rows = conn.execute(
            "SELECT reply_id FROM business_settle_outbox WHERE reply_id=?",
            ("reply-unkmid",),
        ).fetchall()
    assert rows == [("reply-unkmid",)]  # 终态入 settle outbox 关云端轮


async def test_recovery_unknown_official_terminal_precheck_rejected(db: Path) -> None:
    # 同真实态但补 precheck 明确拒绝：收敛为 admission_rejected 终态，
    # 官方 error 不再叠加第二次收口
    store = _prepare(
        db, "reply-unkrej", batch_state=BatchState.UNKNOWN,
        admission_status="unknown", expires_at=None,
    )
    official = OfficialHistoryStub(
        status="idle", asking={}, finished={"reply-unkrej": "error"},
    )
    cloud = _RoundAfterPrecheckCloud()
    cloud.precheck_response = httpx.Response(402, json={
        "code": "BILLING_INSUFFICIENT_CREDIT",
    }, headers={"content-type": "application/problem+json"})
    close = _SpyCloseCoordinator(store, db_path=db, cloud=cloud)
    recovery = RoundRecoveryService(
        store=store, db_path=db, official=official, cloud=cloud, close=close,
    )
    await recovery.recover_once()
    assert [call["reply_id"] for call in cloud.prechecks] == ["reply-unkrej"]
    record = store.get("reply-unkrej")
    assert record is not None
    assert record.run_state == "admission_rejected"
    assert record.rejection_code == "BILLING_INSUFFICIENT_CREDIT"
    assert close.calls == [{
        "reply_id": "reply-unkrej", "product_state": "admission_rejected",
        "finished_reason": None, "stop_reason": "BILLING_INSUFFICIENT_CREDIT",
    }]


async def test_recovery_unknown_official_terminal_precheck_unreachable(db: Path) -> None:
    # 同真实态但补 precheck 不可达：不伪造终态（诚实 unknown 等下一轮重试），
    # recover_once 不抛错；轮读不可达走 R-15 close_intent
    store = _prepare(
        db, "reply-unknet", batch_state=BatchState.UNKNOWN,
        admission_status="unknown", expires_at=None,
    )
    official = OfficialHistoryStub(
        status="idle", asking={}, finished={"reply-unknet": "error"},
    )
    cloud = _PrecheckUnreachableCloud()
    close = _SpyCloseCoordinator(store, db_path=db, cloud=cloud)
    recovery = RoundRecoveryService(
        store=store, db_path=db, official=official, cloud=cloud, close=close,
    )
    await recovery.recover_once()  # 不抛错
    assert cloud.precheck_attempts == ["reply-unknet"]  # 门控已触发补预检（不可达，非跳过）
    record = store.get("reply-unknet")
    assert record is not None
    assert record.run_state == "running"
    assert record.batch_state == "unknown"
    assert record.close_intent == "pending_close"  # R-15：终态未证实不伪造


async def test_recovery_reprecheck_rejection_marks_admission_rejected(db: Path) -> None:
    store = _prepare(
        db, "reply-rej", batch_state=BatchState.UNKNOWN,
        admission_status="in_progress",
    )
    official = OfficialHistoryStub(status="idle", asking={})
    cloud = RecordingCloud()
    cloud.precheck_response = httpx.Response(402, json={
        "code": "BILLING_INSUFFICIENT_CREDIT",
    }, headers={"content-type": "application/problem+json"})
    coordinator = RoundCloseCoordinator(store, db_path=db, cloud=cloud)
    recovery = RoundRecoveryService(
        store=store, db_path=db, official=official, cloud=cloud, close=coordinator,
    )
    await recovery.recover_once()
    record = store.get("reply-rej")
    assert record is not None
    assert record.run_state == "admission_rejected"
    assert record.rejection_code == "BILLING_INSUFFICIENT_CREDIT"


async def test_recovery_marks_error_for_idle_without_evidence(db: Path) -> None:
    store = _prepare(db, "reply-idle", expires_at=EXPIRES)  # 未过期
    cloud = RecordingCloud()  # 云端仍 open：无终态证据
    coordinator = RoundCloseCoordinator(store, db_path=db, cloud=cloud)
    recovery = RoundRecoveryService(
        store=store,
        db_path=db,
        official=OfficialHistoryStub(status="idle", asking={}),
        cloud=cloud, close=coordinator,
    )
    await recovery.recover_once()
    record = store.get("reply-idle")
    assert record is not None
    assert record.run_state == "terminal"
    assert record.close_finished_reason == "error"


async def test_recovery_keeps_running_round_untouched(db: Path) -> None:
    store = _prepare(db, "reply-run")
    cloud = RecordingCloud()
    close = RecordingClose()
    recovery = RoundRecoveryService(
        store=store,
        db_path=db,
        official=OfficialHistoryStub(status="running", asking={}),
        cloud=cloud, close=close,
    )
    await recovery.recover_once()
    assert close.calls == []
    record = store.get("reply-run")
    assert record is not None
    assert record.run_state == "running"


async def test_recovery_keeps_official_asking_as_awaiting(db: Path) -> None:
    store = _prepare(db, "reply-ask")
    cloud = RecordingCloud()
    coordinator = RoundCloseCoordinator(store, db_path=db, cloud=cloud)
    recovery = RoundRecoveryService(
        store=store,
        db_path=db,
        official=OfficialHistoryStub(status="idle", asking={"reply-ask": "tool-1"}),
        cloud=cloud, close=coordinator,
    )
    await recovery.recover_once()
    record = store.get("reply-ask")
    assert record is not None
    assert record.run_state == "awaiting_permission"
    assert cloud.calls == [  # 云端 best-effort awaiting（新轮 state_version=1 起步）
        {"reply_id": "reply-ask", "state": "awaiting_permission",
         "expected_state_version": 1},
    ]


async def test_recovery_cas_uses_read_state_version(db: Path) -> None:
    """云端对齐 awaiting 用读到的 state_version 做 CAS（不盲转常量 1；仅非 running 对齐）。"""
    store = _prepare(db, "reply-cas")
    cloud = RecordingCloud(execution_state="waiting_admission", state_version=2)
    recovery = RoundRecoveryService(
        store=store, db_path=db,
        official=OfficialHistoryStub("awaiting_permission", {"reply-cas": "tool-1"}),
        cloud=cloud, close=RecordingClose(),
    )
    await recovery.recover_once()
    assert cloud.calls == [{
        "reply_id": "reply-cas", "state": "awaiting_permission",
        "expected_state_version": 2,
    }]


async def test_recovery_does_not_reverse_cloud_running_on_parked(db: Path) -> None:
    """官方仍停驻但云端已 running：恢复不得逆向 CAS 回 awaiting，也不回退本地 RESUMED。"""
    store = _prepare(db, "reply-running-parked")
    store.transition("reply-running-parked", run_state=RunState.RESUMED)
    cloud = RecordingCloud(execution_state="running", state_version=2)
    recovery = RoundRecoveryService(
        store=store, db_path=db,
        official=OfficialHistoryStub("awaiting_permission", {"reply-running-parked": "tool-1"}),
        cloud=cloud, close=RecordingClose(),
    )
    await recovery.recover_once()
    assert cloud.calls == []
    record = store.get("reply-running-parked")
    assert record is not None
    assert record.run_state == RunState.RESUMED


async def test_recovery_skips_transition_when_already_awaiting(db: Path) -> None:
    """云端已处 awaiting_permission：幂等前置跳过转换（不做无效 CAS）。"""
    store = _prepare(db, "reply-skip")
    cloud = RecordingCloud(execution_state="awaiting_permission", state_version=2)
    recovery = RoundRecoveryService(
        store=store, db_path=db,
        official=OfficialHistoryStub("awaiting_permission", {"reply-skip": "tool-1"}),
        cloud=cloud, close=RecordingClose(),
    )
    await recovery.recover_once()
    assert cloud.calls == []
    record = store.get("reply-skip")
    assert record is not None
    assert record.run_state == "awaiting_permission"


async def test_recovery_credential_invalid_degrades_to_unreachable(db: Path) -> None:
    """云端轮读 401：按不可达降级，不作终态证据、不盲转执行态。"""
    class CredentialInvalidCloud(RecordingCloud):
        async def get_round(self, reply_id: str) -> dict:
            self.reads.append(reply_id)
            raise CloudCredentialInvalid(f"云端轮读取 HTTP 401：{reply_id}")

    store = _prepare(db, "reply-401")
    cloud = CredentialInvalidCloud()
    close = RecordingClose()
    recovery = RoundRecoveryService(
        store=store, db_path=db,
        official=OfficialHistoryStub("awaiting_permission", {"reply-401": "tool-1"}),
        cloud=cloud, close=close,
    )
    await recovery.recover_once()
    record = store.get("reply-401")
    assert record is not None
    assert record.run_state == "awaiting_permission"  # 不标终态
    assert close.calls == []
    assert cloud.calls == []  # 无版本可 CAS，不盲转


async def test_recovery_expires_elapsed_billable_round(db: Path) -> None:
    # accepted 快照租期已过（预检成功后轮过期）；admission 未决行走补 precheck 分支
    store = _prepare(db, "reply-exp", batch_state=BatchState.YES,
                     admission_status="accepted")
    # expires_at 已过（相对当前时刻）
    past = (datetime.now(UTC) - timedelta(minutes=5)).isoformat()
    with sqlite3.connect(db) as conn:
        conn.execute(
            "UPDATE business_pending_reply SET expires_at=? WHERE reply_id='reply-exp'",
            (past,),
        )
    cloud = UnreachableCloud()  # 云端不可达：本地租期证据驱动 expired
    close = RecordingClose()
    recovery = RoundRecoveryService(
        store=store,
        db_path=db,
        official=OfficialHistoryStub(status="idle", asking={}),
        cloud=cloud, close=close,
    )
    await recovery.recover_once()
    assert close.calls[0]["product_state"] == "expired"
    assert close.calls[0]["stop_reason"] == "expired"


async def test_recovery_never_fabricates_expired_for_byok_or_null_expiry(db: Path) -> None:
    # BYOK：billable=false
    store = _prepare(db, "reply-byok", billable=False, batch_state=BatchState.NO,
                     admission_status="accepted")
    past = (datetime.now(UTC) - timedelta(minutes=5)).isoformat()
    with sqlite3.connect(db) as conn:
        conn.execute(
            "UPDATE business_pending_reply SET expires_at=? WHERE reply_id='reply-byok'",
            (past,),
        )
    cloud = UnreachableCloud()
    close = RecordingClose()
    recovery = RoundRecoveryService(
        store=store,
        db_path=db,
        official=OfficialHistoryStub(status="idle", asking={}),
        cloud=cloud, close=close,
    )
    await recovery.recover_once()
    # BYOK 只按官方终态恢复：idle 无终态证据标 error（不虚构 expired）
    assert close.calls[0]["product_state"] == "error"

    # expires_at 为空：不虚构 expired，同口径标 error
    store = _prepare(db, "reply-null", batch_state=BatchState.UNKNOWN,
                     admission_status="accepted", expires_at=None)
    recovery = RoundRecoveryService(
        store=store,
        db_path=db,
        official=OfficialHistoryStub(status="idle", asking={}),
        cloud=cloud, close=close,
    )
    await recovery.recover_once()
    assert close.calls[-1]["product_state"] == "error"
    assert not any(call["product_state"] == "expired" for call in close.calls)


async def test_recovery_is_idempotent(db: Path) -> None:
    store = _prepare(db, "reply-twice")
    cloud = RecordingCloud(status="closed", finished_reason="interrupted")
    coordinator = RoundCloseCoordinator(store, db_path=db, cloud=cloud)
    recovery = RoundRecoveryService(
        store=store,
        db_path=db,
        official=OfficialHistoryStub(status="idle", asking={}),
        cloud=cloud, close=coordinator,
    )
    await recovery.recover_once()
    first_version = store.get("reply-twice").local_version  # type: ignore[union-attr]
    await recovery.recover_once()
    record = store.get("reply-twice")
    assert record is not None
    assert record.run_state == "terminal"
    assert record.local_version == first_version  # 终态后重扫不动
    with sqlite3.connect(db) as conn:
        (count,) = conn.execute("SELECT COUNT(*) FROM business_settle_outbox").fetchone()
    assert count == 1


async def test_recovery_survives_single_row_failure(db: Path) -> None:
    store = _prepare(db, "reply-bad", session_id="s-broken")
    store.upsert_started(
        reply_id="reply-ok", session_id=SESSION, space_id=SPACE,
        model_id=MODEL, billable=True, batch_state=BatchState.YES,
        admission_status="accepted", expires_at=EXPIRES,
    )

    class FailingOfficial(OfficialHistoryStub):
        async def snapshot(self, reply_id: str, session_id: str) -> Any:
            if session_id == "s-broken":
                raise RuntimeError("probe failed")
            return await super().snapshot(reply_id, session_id)

    cloud = RecordingCloud(status="closed")
    close = RecordingClose()
    recovery = RoundRecoveryService(
        store=store, db_path=db, official=FailingOfficial("idle", {}), cloud=cloud, close=close,
    )
    await recovery.recover_once()  # 单行失败不影响其余行
    assert any(call["reply_id"] == "reply-ok" for call in close.calls)


class _OfficialServices:
    """AgentScope 官方公开服务形状替身；消息使用真实 Msg。"""

    def __init__(self, status: str | None, messages: list[Msg], *, fail: bool = False) -> None:
        self.status = status
        self.messages = messages
        self.fail = fail
        self.status_calls: list[tuple[str, str, str]] = []
        self.message_calls: list[tuple[str, str, int]] = []
        self.session_calls: list[tuple[str, str, str]] = []

    async def get_session(self, user_id: str, agent_id: str, session_id: str) -> Any:
        self.session_calls.append((user_id, agent_id, session_id))
        if self.fail:
            raise RuntimeError("官方存储不可用")
        return SimpleNamespace(user_id="user-1", agent_id="agent-1")

    async def get_session_status(self, user_id: str, agent_id: str, session_id: str) -> Any:
        self.status_calls.append((user_id, agent_id, session_id))
        if self.fail:
            raise RuntimeError("官方状态服务不可用")
        return self.status

    async def list_messages(self, user_id: str, session_id: str, limit: int = 50) -> Any:
        self.message_calls.append((user_id, session_id, limit))
        if self.fail:
            raise RuntimeError("官方存储不可用")
        return self.messages, False


def _message(reply_id: str, reason: ReplyFinishedReason | None = None) -> Msg:
    return Msg(
        name="agent", role="assistant", content=[TextBlock(type="text", text="ok")],
        id=reply_id, finished_reason=reason,
    )


def _probe(services: _OfficialServices) -> OfficialRuntimeProbe:
    app = SimpleNamespace(state=SimpleNamespace(
        session_service=services, storage=services,
        chat_service=SimpleNamespace(interrupt=lambda *_args: None),
    ))
    return OfficialRuntimeProbe(app, "user-1")


async def test_official_probe_builds_reply_snapshot_from_public_services() -> None:
    services = _OfficialServices("running", [
        _message("reply-a"), _message("reply-b"),
    ])
    snapshot = await _probe(services).snapshot("reply-a", SESSION)
    assert snapshot.status == "running"
    assert snapshot.active_reply_id == "reply-b"
    assert snapshot.finished_reason is None
    assert services.session_calls == [("user-1", "", SESSION)]
    assert services.status_calls == [("user-1", "agent-1", SESSION)]
    assert services.message_calls == [("user-1", SESSION, 50)]


@pytest.mark.parametrize("status,fail", [(None, False), ("idle", True)])
async def test_official_probe_snapshot_failure_is_unknown(status: str | None, fail: bool) -> None:
    services = _OfficialServices(status, [], fail=fail)
    snapshot = await _probe(services).snapshot("reply-a", SESSION)
    assert snapshot.status == "unknown"
    assert snapshot.active_reply_id is None


async def test_official_probe_resolves_team_worker_session_from_official_storage(
    tmp_path: Path,
) -> None:
    """worker 由官方 inbox 唤醒（无业务派发行）：身份取官方存储会话记录。"""
    from agentscope.app import create_app
    from agentscope.app.message_bus import InMemoryMessageBus
    from agentscope.app.storage import AsyncSQLAlchemyStorage, SessionConfig, TeamOrigin
    from agentscope.app.workspace_manager import LocalWorkspaceManager
    from agentscope.state import AgentState

    platform_db = tmp_path / "platform.db"
    create_platform_schema(platform_db)
    storage = AsyncSQLAlchemyStorage(url=f"sqlite+aiosqlite:///{tmp_path / 'engine.db'}")
    app = create_app(
        storage=storage,
        message_bus=InMemoryMessageBus(),
        workspace_manager=LocalWorkspaceManager(basedir=str(tmp_path / "ws")),
        enable_index_worker=False,
        enable_scheduler=False,
    )
    async with app.router.lifespan_context(app):
        worker_session = await storage.upsert_session(
            user_id=ACCOUNT,
            agent_id="agent-worker",
            config=SessionConfig(workspace_id="ws-worker"),
            state=AgentState(),
            origin=TeamOrigin(),
        )
        await storage.upsert_message(
            ACCOUNT,
            worker_session.id,
            _message("reply-worker", ReplyFinishedReason.INTERRUPTED),
        )
        store = _prepare(platform_db, "reply-worker", session_id=worker_session.id)
        probe = OfficialRuntimeProbe(app, ACCOUNT)

        snapshot = await probe.snapshot("reply-worker", worker_session.id)

        assert snapshot.status == "idle"
        assert snapshot.finished_reason == "interrupted"
        cloud = RecordingCloud(status="open")
        coordinator = RoundCloseCoordinator(store, db_path=platform_db, cloud=cloud)
        recovery = RoundRecoveryService(
            store=store, db_path=platform_db, official=probe, cloud=cloud, close=coordinator,
        )
        await recovery.recover_once()
        record = store.get("reply-worker")
        assert record is not None
        assert record.run_state == "terminal"
        assert record.close_finished_reason == "interrupted"
        assert record.terminal_at is not None  # 恢复核对正常进入并落终态时间
    with sqlite3.connect(platform_db) as conn:
        (dispatch_rows,) = conn.execute(
            "SELECT COUNT(*) FROM business_chat_dispatch"
        ).fetchone()
    assert dispatch_rows == 0  # 无业务派发行


async def test_official_probe_does_not_cross_accounts(tmp_path: Path) -> None:
    """官方会话归属另一账号：探针保持 unknown，不跨账号取证。"""
    from agentscope.app import create_app
    from agentscope.app.message_bus import InMemoryMessageBus
    from agentscope.app.storage import AsyncSQLAlchemyStorage, SessionConfig
    from agentscope.app.workspace_manager import LocalWorkspaceManager

    storage = AsyncSQLAlchemyStorage(url=f"sqlite+aiosqlite:///{tmp_path / 'engine.db'}")
    app = create_app(
        storage=storage,
        message_bus=InMemoryMessageBus(),
        workspace_manager=LocalWorkspaceManager(basedir=str(tmp_path / "ws")),
        enable_index_worker=False,
        enable_scheduler=False,
    )
    async with app.router.lifespan_context(app):
        foreign = await storage.upsert_session(
            user_id="other-account",
            agent_id="agent-foreign",
            config=SessionConfig(workspace_id="ws-foreign"),
        )
        probe = OfficialRuntimeProbe(app, ACCOUNT)
        snapshot = await probe.snapshot("reply-foreign", foreign.id)
    assert snapshot.status == "unknown"
    assert snapshot.finished_reason is None


async def test_recovery_does_not_interrupt_new_reply_in_same_session(db: Path) -> None:
    store = _prepare(db, "reply-a")
    store.upsert_started(
        reply_id="reply-b", session_id=SESSION, space_id=SPACE, model_id=MODEL,
        billable=True, batch_state=BatchState.YES, admission_status="accepted",
        expires_at=EXPIRES,
    )
    official = OfficialHistoryStub(
        "running", {}, active_reply_id="reply-b",
    )
    class OldTerminalCloud(RecordingCloud):
        async def get_round(self, reply_id: str) -> dict:
            self.reads.append(reply_id)
            return {
                "reply_id": reply_id,
                "status": "closed" if reply_id == "reply-a" else "open",
                "finished_reason": "completed",
                "state_version": 1,
            }

    cloud = OldTerminalCloud()
    coordinator = RoundCloseCoordinator(store, db_path=db, cloud=cloud)
    recovery = RoundRecoveryService(
        store=store, db_path=db, official=official, cloud=cloud, close=coordinator,
    )
    await recovery.recover_once()
    assert not any(call["kind"] == "interrupt" for call in official.chat_calls)
    assert store.get("reply-a").run_state == "terminal"  # type: ignore[union-attr]
    assert store.get("reply-b").run_state == "running"  # type: ignore[union-attr]


async def test_recovery_reprechecks_old_unknown_while_new_reply_runs(db: Path) -> None:
    store = _prepare(
        db, "reply-a", batch_state=BatchState.UNKNOWN, admission_status="unknown",
    )
    official = OfficialHistoryStub(
        "running", {}, active_reply_id="reply-b",
    )
    cloud = RecordingCloud()
    cloud.precheck_response = httpx.Response(200, json={
        "reply_id": "reply-a", "status": "open", "expires_at": EXPIRES,
    })
    recovery = RoundRecoveryService(
        store=store, db_path=db, official=official, cloud=cloud, close=RecordingClose(),
    )
    await recovery.recover_once()
    assert [call["reply_id"] for call in cloud.prechecks] == ["reply-a"]
    assert store.get("reply-a").batch_state == "yes"  # type: ignore[union-attr]


@pytest.mark.parametrize(
    "reason,product,finished,stop",
    [
        (ReplyFinishedReason.COMPLETED, "completed", "completed", None),
        (ReplyFinishedReason.INTERRUPTED, "interrupted", "interrupted", None),
        (ReplyFinishedReason.EXCEED_MAX_ITERS, "completed", "completed", None),
        (ReplyFinishedReason.ERROR, "error", "error", "error"),
    ],
)
async def test_recovery_uses_official_persisted_terminal_reason(
    db: Path, reason: ReplyFinishedReason, product: str, finished: str, stop: str | None,
) -> None:
    store = _prepare(db, "reply-official")
    services = _OfficialServices("idle", [_message("reply-official", reason)])
    # 恢复注入公开服务适配器；真实 probe 负责读取 status 与持久 Msg
    official = _probe(services)
    cloud = RecordingCloud(status="open")
    close = RecordingClose()
    recovery = RoundRecoveryService(
        store=store, db_path=db, official=official, cloud=cloud, close=close,
    )
    await recovery.recover_once()
    assert close.calls == [{
        "reply_id": "reply-official", "product_state": product,
        "finished_reason": finished, "stop_reason": stop,
    }]


async def test_recovery_probe_unknown_skips_precheck_and_error(db: Path) -> None:
    store = _prepare(
        db, "reply-unknown", batch_state=BatchState.UNKNOWN,
        admission_status="unknown", expires_at=None,
    )
    official = OfficialHistoryStub("unknown", {})
    cloud = RecordingCloud()
    close = RecordingClose()
    recovery = RoundRecoveryService(
        store=store, db_path=db, official=official, cloud=cloud, close=close,
    )
    await recovery.recover_once()
    assert cloud.prechecks == []
    assert close.calls == []
    record = store.get("reply-unknown")
    assert record is not None
    assert record.run_state == "running"
    assert record.batch_state == "unknown"


@pytest.mark.parametrize("status", ["awaiting_permission", "awaiting_external_result"])
async def test_recovery_keeps_official_parked_round_without_error(db: Path, status: str) -> None:
    store = _prepare(db, "reply-parked")
    official = OfficialHistoryStub(status, {"reply-parked": "tool-1"})
    cloud = RecordingCloud()
    close = RecordingClose()
    recovery = RoundRecoveryService(
        store=store, db_path=db, official=official, cloud=cloud, close=close,
    )
    await recovery.recover_once()
    assert close.calls == []
    record = store.get("reply-parked")
    assert record is not None
    assert record.run_state != "terminal"


# ---------------------------------------------------------------------------
# Settle outbox（设计 §11.6）
# ---------------------------------------------------------------------------


def _outbox_row(db: Path, reply_id: str, finished: str, *, attempts: int = 0) -> None:
    now = datetime.now(UTC).isoformat()
    payload = json.dumps({"session_id": SESSION, "finished_reason": finished, "stop_reason": None})
    with sqlite3.connect(db) as conn:
        conn.execute(
            "INSERT INTO business_settle_outbox"
            " (id, reply_id, payload_json, status, attempt_count, next_attempt_at,"
            "  created_at) VALUES (?, ?, ?, 'pending', ?, ?, ?)",
            (f"stl-{reply_id}", reply_id, payload, attempts, now, now),
        )


async def test_worker_acks_close_on_2xx(db: Path) -> None:
    _outbox_row(db, "reply-a1", "interrupted")
    store = PendingReplyStore(db)
    store.upsert_started(
        reply_id="reply-a1", session_id=SESSION, space_id=SPACE, model_id=MODEL,
        billable=True, batch_state=BatchState.YES, admission_status="accepted",
        expires_at=EXPIRES,
    )
    cloud = RecordingCloud(status="closed")
    worker = SettleOutboxWorker(db, store, cloud, close=RecordingClose())
    await worker.run_once()
    with sqlite3.connect(db) as conn:
        (status,) = conn.execute(
            "SELECT status FROM business_settle_outbox WHERE reply_id='reply-a1'"
        ).fetchone()
    assert status == "acked"
    assert cloud.close_calls == 1
    assert cloud.closes[0]["finished_reason"] == "interrupted"
    record = store.get("reply-a1")
    assert record is not None
    assert record.committed_at is not None  # ack 后写财务封账完成时刻


async def test_worker_keeps_row_on_5xx_with_backoff(db: Path) -> None:
    _outbox_row(db, "reply-a2", "completed")
    cloud = RecordingCloud(close_status=503)
    worker = SettleOutboxWorker(db, PendingReplyStore(db), cloud, close=RecordingClose())
    await worker.run_once()
    with sqlite3.connect(db) as conn:
        row = conn.execute(
            "SELECT status, attempt_count, next_attempt_at FROM business_settle_outbox"
            " WHERE reply_id='reply-a2'"
        ).fetchone()
    assert row[0] == "pending"
    assert row[1] == 1  # 退避保留
    assert row[2] > datetime.now(UTC).isoformat()


async def test_worker_network_error_keeps_row(db: Path) -> None:
    _outbox_row(db, "reply-a3", "completed")
    cloud = UnreachableCloud()
    worker = SettleOutboxWorker(db, PendingReplyStore(db), cloud, close=RecordingClose())
    await worker.run_once()
    with sqlite3.connect(db) as conn:
        (status, attempts) = conn.execute(
            "SELECT status, attempt_count FROM business_settle_outbox"
            " WHERE reply_id='reply-a3'"
        ).fetchone()
    assert status == "pending"
    assert attempts == 1


async def test_worker_keeps_close_404_even_when_round_read_is_terminal(db: Path) -> None:
    # R-15：close 404 本身不可判；只有 2xx 或 409＋权威终态可 ack
    _outbox_row(db, "reply-a4", "completed")
    cloud = RecordingCloud(status="closed", close_status=404)
    worker = SettleOutboxWorker(db, PendingReplyStore(db), cloud, close=RecordingClose())
    await worker.run_once()
    with sqlite3.connect(db) as conn:
        row = conn.execute(
            "SELECT status, attempt_count FROM business_settle_outbox WHERE reply_id='reply-a4'"
        ).fetchone()
    assert row == ("pending", 1)


@pytest.mark.parametrize("unavailable_kind", ["not_found", "device_mismatch", "non_member"])
async def test_worker_keeps_404_pending_without_committed_at(
    db: Path, unavailable_kind: str,
) -> None:
    # R-15：不存在/跨账号/设备不符/非成员共用 404，均不能证明无轮
    class Unavailable404Cloud(RecordingCloud):
        async def get_round(self, reply_id: str) -> dict:
            self.reads.append(reply_id)
            raise CloudRoundUnavailable(f"轮读 404：{unavailable_kind}")

    reply_id = f"reply-a4b-{unavailable_kind}"
    _outbox_row(db, reply_id, "completed")
    store = PendingReplyStore(db)
    store.upsert_started(
        reply_id=reply_id, session_id=SESSION, space_id=SPACE, model_id=MODEL,
        billable=True, batch_state=BatchState.YES, admission_status="accepted",
        expires_at=EXPIRES,
    )
    cloud = Unavailable404Cloud(close_status=404)
    worker = SettleOutboxWorker(db, store, cloud, close=RecordingClose())
    await worker.run_once()
    with sqlite3.connect(db) as conn:
        row = conn.execute(
            "SELECT status, attempt_count FROM business_settle_outbox WHERE reply_id=?",
            (reply_id,),
        ).fetchone()
        committed = conn.execute(
            "SELECT committed_at FROM business_pending_reply WHERE reply_id=?",
            (reply_id,),
        ).fetchone()
    assert row == ("pending", 1)
    assert committed == (None,)


async def test_worker_keeps_retry_when_404_recheck_unreachable(db: Path) -> None:
    # P2-5：404 后重查不可达 → 退避保留（终态未证实不 ack）

    class Close404ReadUnreachable(RecordingCloud):
        async def get_round(self, reply_id: str) -> dict | None:
            self.reads.append(reply_id)
            return None  # 轮读不可达

    _outbox_row(db, "reply-a4c", "completed")
    cloud = Close404ReadUnreachable(close_status=404)
    worker = SettleOutboxWorker(db, PendingReplyStore(db), cloud, close=RecordingClose())
    await worker.run_once()
    with sqlite3.connect(db) as conn:
        row = conn.execute(
            "SELECT status, attempt_count FROM business_settle_outbox"
            " WHERE reply_id='reply-a4c'"
        ).fetchone()
    assert row == ("pending", 1)


async def test_worker_409_open_round_keeps_retry(db: Path) -> None:
    # P2-5：409 且轮读仍 open（终态未落）→ 不 ack，退避保留重试
    _outbox_row(db, "reply-a4d", "completed")
    cloud = RecordingCloud(close_status=409)  # 轮读 status=open
    worker = SettleOutboxWorker(db, PendingReplyStore(db), cloud, close=RecordingClose())
    await worker.run_once()
    with sqlite3.connect(db) as conn:
        row = conn.execute(
            "SELECT status, attempt_count FROM business_settle_outbox"
            " WHERE reply_id='reply-a4d'"
        ).fetchone()
    assert row == ("pending", 1)


async def test_worker_409_closed_round_acked(db: Path) -> None:
    _outbox_row(db, "reply-a4e", "completed")
    cloud = RecordingCloud(status="closed", close_status=409)
    worker = SettleOutboxWorker(db, PendingReplyStore(db), cloud, close=RecordingClose())
    await worker.run_once()
    with sqlite3.connect(db) as conn:
        (status,) = conn.execute(
            "SELECT status FROM business_settle_outbox WHERE reply_id='reply-a4e'"
        ).fetchone()
    assert status == "acked"  # 409 重查见终态 → acked（§11.6 口径）


async def test_worker_ack_and_committed_at_rollback_together(db: Path) -> None:
    reply_id = "reply-atomic-ack"
    _outbox_row(db, reply_id, "completed")
    store = PendingReplyStore(db)
    store.upsert_started(
        reply_id=reply_id, session_id=SESSION, space_id=SPACE, model_id=MODEL,
        billable=True, batch_state=BatchState.YES, admission_status="accepted",
        expires_at=EXPIRES,
    )
    with sqlite3.connect(db) as conn:
        conn.execute(
            "CREATE TRIGGER fail_committed_at BEFORE UPDATE OF committed_at"
            " ON business_pending_reply BEGIN"
            " SELECT RAISE(ABORT, 'injected committed_at failure'); END"
        )
    worker = SettleOutboxWorker(db, store, RecordingCloud(), close=RecordingClose())
    with pytest.raises(sqlite3.IntegrityError, match="injected committed_at failure"):
        await worker.run_once()
    with sqlite3.connect(db) as conn:
        outbox = conn.execute(
            "SELECT status FROM business_settle_outbox WHERE reply_id=?", (reply_id,),
        ).fetchone()
        pending = conn.execute(
            "SELECT committed_at, local_version FROM business_pending_reply"
            " WHERE reply_id=?", (reply_id,),
        ).fetchone()
    assert outbox == ("pending",)
    assert pending == (None, 1)


async def test_worker_backfills_missing_outbox_for_terminal_pending(db: Path) -> None:
    # 中间件崩溃窗口：pending 已 terminal 但 outbox 行缺失（单事务外的历史行）
    store = PendingReplyStore(db)
    store.upsert_started(
        reply_id="reply-a5", session_id=SESSION, space_id=SPACE, model_id=MODEL,
        billable=True, batch_state=BatchState.YES, admission_status="accepted",
        expires_at=EXPIRES,
    )
    store.transition(
        "reply-a5", run_state="terminal", close_finished_reason="completed",
    )
    cloud = RecordingCloud(status="closed")
    worker = SettleOutboxWorker(db, store, cloud, close=RecordingClose())
    await worker.run_once()
    with sqlite3.connect(db) as conn:
        rows = conn.execute(
            "SELECT status FROM business_settle_outbox WHERE reply_id='reply-a5'"
        ).fetchall()
    assert rows == [("acked",)]  # 补建并投递成功


async def test_worker_reconciles_unknown_pending_with_close_intent(db: Path) -> None:
    store = PendingReplyStore(db)
    store.upsert_started(
        reply_id="reply-a6", session_id=SESSION, space_id=SPACE, model_id=MODEL,
        billable=True, batch_state=BatchState.UNKNOWN, admission_status="unknown",
        expires_at=EXPIRES,
    )
    store.transition(
        "reply-a6", close_intent="pending_close",
        close_finished_reason="interrupted",
    )
    cloud = RecordingCloud(status="closed", finished_reason="interrupted")
    coordinator = RoundCloseCoordinator(store, db_path=db, cloud=cloud)
    worker = SettleOutboxWorker(db, store, cloud, close=coordinator)
    await worker.run_once()
    record = store.get("reply-a6")
    assert record is not None
    assert record.run_state == "terminal"
    with sqlite3.connect(db) as conn:
        rows = conn.execute(
            "SELECT status FROM business_settle_outbox WHERE reply_id='reply-a6'"
        ).fetchall()
    assert rows == [("acked",)]  # 补核对＋同轮投递收敛（2xx acked）


async def test_worker_start_stop_cancels_cleanly(db: Path) -> None:
    worker = SettleOutboxWorker(
        db, PendingReplyStore(db), RecordingCloud(), close=RecordingClose(),
        interval_seconds=0.01,
    )
    await worker.start()
    await asyncio.sleep(0.05)
    await worker.stop()  # 取消并等待当前扫描完成
    assert worker.stopped is True


# ---------------------------------------------------------------------------
# R-6 装配：lifespan 链与 app 注册面（P2-6）
# ---------------------------------------------------------------------------


class _RecordingService:
    """启停次序替身：记录 start/stop 事件序。"""

    def __init__(self, name: str, order: list[str]) -> None:
        self._name = name
        self._order = order

    async def start(self) -> None:
        self._order.append(f"{self._name}:start")

    async def stop(self) -> None:
        self._order.append(f"{self._name}:stop")


def _chained_app() -> FastAPI:
    fa = FastAPI()

    @asynccontextmanager
    async def official(app: FastAPI):
        yield

    fa.router.lifespan_context = official
    return fa


async def test_lifespan_chain_starts_and_stops_in_reverse_order() -> None:
    order: list[str] = []
    fa = _chained_app()
    chain_round_services_lifespan(fa, _RecordingService("recovery", order),
                                  _RecordingService("worker", order))
    async with fa.router.lifespan_context(fa):
        assert order == ["recovery:start", "worker:start"]
    assert order == ["recovery:start", "worker:start", "worker:stop", "recovery:stop"]


async def test_lifespan_chain_startup_error_propagates() -> None:
    class FailingRecovery:
        async def start(self) -> None:
            raise RuntimeError("恢复启动失败")

        async def stop(self) -> None:
            raise AssertionError("未启动成功不应触发 stop")

    class QuietWorker:
        async def start(self) -> None:
            pass

        async def stop(self) -> None:
            pass

    fa = _chained_app()
    chain_round_services_lifespan(fa, FailingRecovery(), QuietWorker())
    with pytest.raises(RuntimeError, match="恢复启动失败"):
        async with fa.router.lifespan_context(fa):
            pass  # 启动异常原样上抛，不吞错


async def test_lifespan_worker_start_failure_stops_recovery() -> None:
    order: list[str] = []

    class FailingWorker:
        async def start(self) -> None:
            order.append("worker:start")
            raise RuntimeError("worker 启动失败")

        async def stop(self) -> None:
            order.append("worker:stop")

    fa = _chained_app()
    chain_round_services_lifespan(fa, _RecordingService("recovery", order), FailingWorker())
    with pytest.raises(RuntimeError, match="worker 启动失败"):
        async with fa.router.lifespan_context(fa):
            pass
    assert order == ["recovery:start", "worker:start", "recovery:stop"]


async def test_lifespan_worker_stop_failure_still_stops_recovery() -> None:
    order: list[str] = []

    class FailingStopWorker:
        async def start(self) -> None:
            order.append("worker:start")

        async def stop(self) -> None:
            order.append("worker:stop")
            raise RuntimeError("worker 停止失败")

    fa = _chained_app()
    chain_round_services_lifespan(fa, _RecordingService("recovery", order), FailingStopWorker())
    with pytest.raises(RuntimeError, match="worker 停止失败"):
        async with fa.router.lifespan_context(fa):
            pass
    assert order == ["recovery:start", "worker:start", "worker:stop", "recovery:stop"]


async def test_account_runtime_registers_and_stops_round_services(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path / "data-root"))
    app = build_app(
        tmp_path / "data", secret=b"x" * 32,
        server_url="http://127.0.0.1:1", account_id=ACCOUNT,
    )
    async with app.router.lifespan_context(app):
        recovery = app.state.round_recovery
        worker = app.state.settle_worker
        assert recovery.stopped is False
        assert worker.stopped is False
    # shutdown 反序停止后均落 stopped
    assert app.state.round_recovery.stopped is True
    assert app.state.settle_worker.stopped is True


def test_bootstrap_runtime_skips_round_services(tmp_path: Path) -> None:
    app = build_app(
        tmp_path / "data", secret=b"x" * 32,
        server_url="http://127.0.0.1:1", account_id=None,
    )
    assert not hasattr(app.state, "round_recovery")
    assert not hasattr(app.state, "settle_worker")


async def test_worker_defers_cloud_close_until_official_run_released(db: Path) -> None:
    """§8.14/§8.17.5：官方会话锁未释放（含命名）时不得置云端终态。"""
    _outbox_row(db, "reply-gate", "completed")
    cloud = RecordingCloud(status="closed")
    active = [True]

    async def run_active(session_id: str) -> bool:
        return active[0]

    worker = SettleOutboxWorker(
        db, PendingReplyStore(db), cloud, close=RecordingClose(),
        run_active=run_active,
    )
    await worker.run_once()
    assert cloud.close_calls == 0
    active[0] = False
    await worker.run_once()
    assert cloud.close_calls == 1


async def test_recovery_skips_inflight_round_during_admission_wait(db: Path) -> None:
    """在途轮不归恢复扫描：恢复不得与中间件竞争收口（云端名额泄漏根因）。"""
    store = _prepare(
        db, "reply-inflight", batch_state=BatchState.UNKNOWN,
        admission_status="in_progress",
    )
    official = OfficialHistoryStub(status="idle", asking={})
    cloud = RecordingCloud()
    cloud.precheck_response = httpx.Response(
        429, json={"code": "BILLING_CONCURRENCY_LIMIT"},
        headers={"content-type": "application/problem+json"},
    )
    close = RecordingClose()
    recovery = RoundRecoveryService(
        store=store, db_path=db, official=official, cloud=cloud, close=close,
    )
    claim = acquire_inflight("reply-inflight", "run")
    try:
        await recovery.recover_once()
    finally:
        release_inflight(claim)
    assert cloud.prechecks == []
    assert close.calls == []
    record = store.get("reply-inflight")
    assert record is not None
    assert record.admission_status == "in_progress"
    assert record.run_state == "running"


async def test_worker_not_blocked_by_newer_reply_lock(db: Path) -> None:
    """同会话更晚的轮占用锁时前轮封账不阻塞（后轮开跑即前轮锁已释放）。"""
    _prepare(db, "reply-old", batch_state=BatchState.YES, admission_status="accepted")
    _outbox_row(db, "reply-old", "completed")
    store = _prepare(db, "reply-new", batch_state=BatchState.YES, admission_status="accepted")
    with sqlite3.connect(db) as conn:
        conn.execute(
            "UPDATE business_pending_reply SET started_at='2026-12-15T00:00:00+00:00'"
            " WHERE reply_id='reply-old'"
        )
        conn.execute(
            "UPDATE business_pending_reply SET started_at='2026-12-15T00:00:01+00:00'"
            " WHERE reply_id='reply-new'"
        )
    cloud = RecordingCloud(status="closed")

    async def run_active(session_id: str) -> bool:
        return True

    worker = SettleOutboxWorker(
        db, store, cloud, close=RecordingClose(), run_active=run_active,
    )
    await worker.run_once()
    assert cloud.close_calls == 1


class _Barrier:
    """挂起异步读的屏障：读返回前模拟用户恢复改变所有权与本地版本。"""

    def __init__(self) -> None:
        self.entered = asyncio.Event()
        self.release = asyncio.Event()
        self.claim: Any = None

    async def wait(self) -> None:
        self.entered.set()
        await self.release.wait()


async def _resume_during(barrier: _Barrier, store: PendingReplyStore, reply_id: str) -> None:
    await barrier.entered.wait()
    barrier.claim = acquire_inflight(reply_id, "handoff")
    store.transition(reply_id, run_state=RunState.RESUMED)
    barrier.release.set()


async def test_recovery_discards_stale_awaiting_snapshot_after_resume(db: Path) -> None:
    """snapshot 挂起期间被 resume：旧 awaiting 快照不得改本地或触发云 awaiting。"""
    store = _prepare(db, "reply-stale-snap")
    barrier = _Barrier()

    class _BarrierOfficial(OfficialHistoryStub):
        async def snapshot(self, reply_id: str, session_id: str) -> Any:
            await barrier.wait()
            return await super().snapshot(reply_id, session_id)

    cloud = RecordingCloud(execution_state="running", state_version=2)
    close = RecordingClose()
    recovery = RoundRecoveryService(
        store=store, db_path=db,
        official=_BarrierOfficial("awaiting_permission", {"reply-stale-snap": "tool-1"}),
        cloud=cloud, close=close,
    )
    task = asyncio.create_task(recovery.recover_once())
    try:
        await _resume_during(barrier, store, "reply-stale-snap")
        await task
    finally:
        release_inflight(barrier.claim)
    record = store.get("reply-stale-snap")
    assert record is not None and record.run_state == "resumed"
    assert cloud.calls == []
    assert close.calls == []


async def test_recovery_discards_stale_terminal_snapshot_after_resume(db: Path) -> None:
    """snapshot 挂起期间被 resume：旧官方终态快照不得 mark_terminal。"""
    store = _prepare(db, "reply-stale-fin")
    barrier = _Barrier()

    class _BarrierOfficial(OfficialHistoryStub):
        async def snapshot(self, reply_id: str, session_id: str) -> Any:
            await barrier.wait()
            return await super().snapshot(reply_id, session_id)

    cloud = RecordingCloud()
    close = RecordingClose()
    recovery = RoundRecoveryService(
        store=store, db_path=db,
        official=_BarrierOfficial("idle", {}, {"reply-stale-fin": "error"}),
        cloud=cloud, close=close,
    )
    task = asyncio.create_task(recovery.recover_once())
    try:
        await _resume_during(barrier, store, "reply-stale-fin")
        await task
    finally:
        release_inflight(barrier.claim)
    record = store.get("reply-stale-fin")
    assert record is not None and record.run_state == "resumed"
    assert close.calls == []
    assert cloud.reads == []


async def test_recovery_discards_stale_cloud_read_awaiting_after_resume(db: Path) -> None:
    """云轮读挂起期间被 resume：不得本地改回 awaiting 或发云 awaiting CAS。"""
    store = _prepare(db, "reply-stale-cloud")
    barrier = _Barrier()

    class _BarrierCloud(RecordingCloud):
        async def get_round(self, reply_id: str) -> dict:
            self.reads.append(reply_id)
            await barrier.wait()
            return {
                "reply_id": reply_id, "status": "open",
                "finished_reason": "interrupted", "state_version": 2,
                "execution_state": "running",
            }

    cloud = _BarrierCloud()
    close = RecordingClose()
    recovery = RoundRecoveryService(
        store=store, db_path=db,
        official=OfficialHistoryStub("awaiting_permission", {"reply-stale-cloud": "tool-1"}),
        cloud=cloud, close=close,
    )
    task = asyncio.create_task(recovery.recover_once())
    try:
        await _resume_during(barrier, store, "reply-stale-cloud")
        await task
    finally:
        release_inflight(barrier.claim)
    record = store.get("reply-stale-cloud")
    assert record is not None and record.run_state == "resumed"
    assert cloud.calls == []
    assert close.calls == []


async def test_recovery_discards_stale_cloud_terminal_after_resume(db: Path) -> None:
    """云轮读挂起期间被 resume：云终态旧观测不得 mark_terminal。"""
    store = _prepare(db, "reply-stale-closed")
    barrier = _Barrier()

    class _BarrierCloud(RecordingCloud):
        async def get_round(self, reply_id: str) -> dict:
            self.reads.append(reply_id)
            await barrier.wait()
            return {
                "reply_id": reply_id, "status": "closed",
                "finished_reason": "interrupted", "stop_reason": None,
                "state_version": 2, "execution_state": None,
            }

    cloud = _BarrierCloud()
    close = RecordingClose()
    recovery = RoundRecoveryService(
        store=store, db_path=db,
        official=OfficialHistoryStub("idle", {}),
        cloud=cloud, close=close,
    )
    task = asyncio.create_task(recovery.recover_once())
    try:
        await _resume_during(barrier, store, "reply-stale-closed")
        await task
    finally:
        release_inflight(barrier.claim)
    record = store.get("reply-stale-closed")
    assert record is not None and record.run_state == "resumed"
    assert close.calls == []


async def test_recovery_discards_stale_precheck_rejection_after_resume(db: Path) -> None:
    """补预检挂起期间在途启动：不得把该轮标 admission_rejected。"""
    store = _prepare(
        db, "reply-stale-pre", batch_state=BatchState.UNKNOWN,
        admission_status="in_progress", expires_at=None,
    )
    barrier = _Barrier()

    class _BarrierPrecheckCloud(RecordingCloud):
        async def precheck(
            self, reply_id: str, session_id: str, space_id: str, model_id: str
        ) -> httpx.Response:
            self.prechecks.append({"reply_id": reply_id})
            await barrier.wait()
            return httpx.Response(
                402, json={"code": "BILLING_INSUFFICIENT_CREDIT"},
                headers={"content-type": "application/problem+json"},
            )

    cloud = _BarrierPrecheckCloud()
    close = _SpyCloseCoordinator(store, db_path=db, cloud=cloud)
    recovery = RoundRecoveryService(
        store=store, db_path=db,
        official=OfficialHistoryStub("idle", {}),
        cloud=cloud, close=close,
    )
    task = asyncio.create_task(recovery.recover_once())
    try:
        await _resume_during(barrier, store, "reply-stale-pre")
        await task
    finally:
        release_inflight(barrier.claim)
    record = store.get("reply-stale-pre")
    assert record is not None
    assert record.run_state == "resumed"
    assert record.admission_status == "in_progress"
    assert record.rejection_code is None
    assert close.calls == []
    with sqlite3.connect(db) as conn:
        (count,) = conn.execute("SELECT COUNT(*) FROM business_settle_outbox").fetchone()
    assert count == 0


async def test_recovery_skips_terminal_write_when_resumed_during_coordinator_read(
    db: Path,
) -> None:
    """coordinator 云轮读（batch unknown）挂起期间被 resume：条件写按版本拒绝旧终态。"""
    store = _prepare(db, "reply-stale-inner", batch_state=BatchState.UNKNOWN)
    barrier = _Barrier()

    class _BarrierCloud(RecordingCloud):
        async def get_round(self, reply_id: str) -> dict:
            self.reads.append(reply_id)
            await barrier.wait()
            return await super().get_round(reply_id)

    cloud = _BarrierCloud()
    coordinator = RoundCloseCoordinator(store, db_path=db, cloud=cloud)
    recovery = RoundRecoveryService(
        store=store, db_path=db,
        official=OfficialHistoryStub("idle", {}, {"reply-stale-inner": "error"}),
        cloud=cloud, close=coordinator,
    )
    task = asyncio.create_task(recovery.recover_once())
    try:
        await _resume_during(barrier, store, "reply-stale-inner")
        await task
    finally:
        release_inflight(barrier.claim)
    record = store.get("reply-stale-inner")
    assert record is not None and record.run_state == "resumed"
    with sqlite3.connect(db) as conn:
        (count,) = conn.execute("SELECT COUNT(*) FROM business_settle_outbox").fetchone()
    assert count == 0


class _RecoveryAcceptedCloud(RecordingCloud):
    """补预检返回 accepted，同时在读返回前把本地轮收口（模拟并发终态/拒绝）。"""

    def __init__(self, on_precheck: Any, close_outcomes: list[Any] | None = None) -> None:
        super().__init__()
        self._on_precheck = on_precheck
        self._close_outcomes = list(close_outcomes or [])

    async def precheck(
        self, reply_id: str, session_id: str, space_id: str, model_id: str
    ) -> httpx.Response:
        self.prechecks.append({"reply_id": reply_id})
        self._on_precheck()
        await asyncio.sleep(0)
        return httpx.Response(200, json={})

    async def close(
        self, reply_id: str, finished_reason: str, stop_reason: str | None = None
    ) -> httpx.Response:
        self.close_calls += 1
        self.closes.append({
            "reply_id": reply_id, "finished_reason": finished_reason,
            "stop_reason": stop_reason,
        })
        outcome = self._close_outcomes.pop(0) if self._close_outcomes else 200
        if isinstance(outcome, Exception):
            raise outcome
        return httpx.Response(outcome, json={})


def _outbox_rows(db: Path, reply_id: str) -> list[tuple[str, int, str]]:
    with sqlite3.connect(db) as conn:
        return [
            (str(row[0]), int(row[1]), str(row[2]))
            for row in conn.execute(
                "SELECT status, attempt_count, payload_json FROM business_settle_outbox"
                " WHERE reply_id=?", (reply_id,),
            ).fetchall()
        ]


@pytest.mark.parametrize("local_state", [RunState.TERMINAL, RunState.ADMISSION_REJECTED])
@pytest.mark.parametrize("first_close_failure", [503, RuntimeError("close down")])
async def test_recovery_reprecheck_acceptance_after_local_closed_persists_close_intent(
    db: Path, local_state: RunState, first_close_failure: Any,
) -> None:
    """补预检等候期间本地收口仍收到 accepted：入唯一 outbox，重试后 2xx 才 ack。"""
    reply_id = "recovery-accepted"
    store = _prepare(
        db, reply_id, batch_state=BatchState.UNKNOWN,
        admission_status="in_progress", expires_at=None,
    )

    def close_local() -> None:
        if local_state == RunState.TERMINAL:
            store.transition(reply_id, run_state=RunState.TERMINAL, batch_state=BatchState.NO)
        else:
            store.transition(
                reply_id, run_state=RunState.ADMISSION_REJECTED,
                admission_status="rejected", rejection_code="BILLING_CONCURRENCY_LIMIT",
                stop_reason="BILLING_CONCURRENCY_LIMIT", batch_state=BatchState.NO,
            )

    cloud = _RecoveryAcceptedCloud(close_local, [first_close_failure, 200])
    coordinator = _SpyCloseCoordinator(store, db_path=db, cloud=cloud)
    recovery = RoundRecoveryService(
        store=store, db_path=db, official=OfficialHistoryStub("idle", {}),
        cloud=cloud, close=coordinator,
    )
    await recovery.recover_once()
    assert cloud.close_calls == 0  # 恢复不得直接 close
    record = store.get(reply_id)
    assert record is not None
    assert record.run_state == local_state
    assert record.batch_state == BatchState.YES  # 标明 accepted 云批次真实存在
    if local_state == RunState.ADMISSION_REJECTED:
        assert record.rejection_code == "BILLING_CONCURRENCY_LIMIT"
        assert record.stop_reason == "BILLING_CONCURRENCY_LIMIT"
    rows = _outbox_rows(db, reply_id)
    assert [(status, attempts) for status, attempts, _ in rows] == [("pending", 0)]
    payload = json.loads(rows[0][2])
    assert (payload["finished_reason"], payload["stop_reason"]) == ("interrupted", None)

    # 再次恢复扫描/重复释放不产生重复行
    version_after_release = record.local_version
    await recovery.recover_once()
    coordinator.release_orphan_batch(reply_id)
    assert store.get(reply_id).local_version == version_after_release  # type: ignore[union-attr]
    assert len(_outbox_rows(db, reply_id)) == 1

    worker = SettleOutboxWorker(db, store, cloud, close=coordinator)
    await worker.run_once()
    assert cloud.close_calls == 1
    rows = _outbox_rows(db, reply_id)
    assert [(status, attempts) for status, attempts, _ in rows] == [("pending", 1)]
    record = store.get(reply_id)
    assert record is not None and record.committed_at is None
    assert record.run_state == local_state

    with sqlite3.connect(db) as conn:
        conn.execute(
            "UPDATE business_settle_outbox SET next_attempt_at=? WHERE reply_id=?",
            ((datetime.now(UTC) - timedelta(seconds=1)).isoformat(), reply_id),
        )
    await worker.run_once()
    assert cloud.close_calls == 2
    rows = _outbox_rows(db, reply_id)
    assert [(status, attempts) for status, attempts, _ in rows] == [("acked", 1)]
    record = store.get(reply_id)
    assert record is not None
    assert record.committed_at is not None
    assert record.run_state == local_state


async def test_recovery_reprecheck_accepted_skips_nonterminal_inflight(db: Path) -> None:
    """非终态的 resume/inflight＋版本变化：accepted 回执不得当孤儿批次封账。"""
    reply_id = "reply-pre-accepted-inflight"
    store = _prepare(
        db, reply_id, batch_state=BatchState.UNKNOWN,
        admission_status="in_progress", expires_at=None,
    )
    barrier = _Barrier()

    class _BarrierAcceptedCloud(RecordingCloud):
        async def precheck(
            self, reply_id: str, session_id: str, space_id: str, model_id: str
        ) -> httpx.Response:
            self.prechecks.append({"reply_id": reply_id})
            await barrier.wait()
            return httpx.Response(200, json={})

    cloud = _BarrierAcceptedCloud()
    coordinator = _SpyCloseCoordinator(store, db_path=db, cloud=cloud)
    recovery = RoundRecoveryService(
        store=store, db_path=db, official=OfficialHistoryStub("idle", {}),
        cloud=cloud, close=coordinator,
    )
    task = asyncio.create_task(recovery.recover_once())
    try:
        await _resume_during(barrier, store, reply_id)
        await task
    finally:
        release_inflight(barrier.claim)
    record = store.get(reply_id)
    assert record is not None
    assert record.run_state == RunState.RESUMED
    assert record.admission_status == "in_progress"
    assert record.batch_state == BatchState.UNKNOWN
    assert coordinator.calls == []
    assert _outbox_rows(db, reply_id) == []


async def test_recovery_reprecheck_acceptance_handles_conditional_write_race(db: Path) -> None:
    """accepted 后条件写因本地新收口失败：仍按 release_orphan_batch 补齐唯一关闭意图。"""
    reply_id = "reply-accepted-race"

    class _RaceStore(PendingReplyStore):
        def __init__(self, db_path: Path) -> None:
            super().__init__(db_path)
            self._raced = False

        def transition(self, reply_id: str, **kwargs: Any) -> Any:
            expected = kwargs.get("expected_local_version")
            if expected is not None and not self._raced:
                self._raced = True
                super().transition(
                    reply_id, run_state=RunState.ADMISSION_REJECTED,
                    admission_status="rejected", rejection_code="BILLING_CONCURRENCY_LIMIT",
                    stop_reason="BILLING_CONCURRENCY_LIMIT", batch_state=BatchState.NO,
                )
            return super().transition(reply_id, **kwargs)

    store = _RaceStore(db)
    store.upsert_started(
        reply_id=reply_id, session_id=SESSION, space_id=SPACE, model_id=MODEL,
        billable=True, batch_state=BatchState.UNKNOWN,
        admission_status="in_progress", expires_at=None,
    )
    cloud = _RecoveryAcceptedCloud(lambda: None)
    coordinator = _SpyCloseCoordinator(store, db_path=db, cloud=cloud)
    recovery = RoundRecoveryService(
        store=store, db_path=db, official=OfficialHistoryStub("idle", {}),
        cloud=cloud, close=coordinator,
    )
    await recovery.recover_once()
    record = store.get(reply_id)
    assert record is not None
    assert record.run_state == RunState.ADMISSION_REJECTED
    assert record.rejection_code == "BILLING_CONCURRENCY_LIMIT"
    assert record.batch_state == BatchState.YES
    assert cloud.close_calls == 0
    rows = _outbox_rows(db, reply_id)
    assert [(status, attempts) for status, attempts, _ in rows] == [("pending", 0)]


# ---------------------------------------------------------------------------
# 在途所有权协议（handoff → 官方 on_reply 接手）
# ---------------------------------------------------------------------------


def test_inflight_claims_are_token_isolated_and_handoff_adopted() -> None:
    reply_id = "reply-claims"
    handoff = acquire_inflight(reply_id, "handoff")
    run = adopt_inflight(reply_id)
    other = acquire_inflight(reply_id, "run")
    try:
        assert is_inflight(reply_id)
        release_inflight(handoff)  # 已撤销交接权的迟到释放不得清掉接手者
        assert is_inflight(reply_id)
        release_inflight(run)
        assert is_inflight(reply_id)  # 同一 reply 另一执行者所有权仍在
        release_inflight(other)
        assert not is_inflight(reply_id)
    finally:
        release_inflight(handoff)
        release_inflight(run)
        release_inflight(other)


def test_pending_handoff_reclaim_only_removes_pending_claims() -> None:
    reply_id = "reply-pending-reclaim"
    pending = acquire_inflight(reply_id, "handoff")
    complete_handoff(pending, keep=True)
    active = acquire_inflight(reply_id, "handoff")
    try:
        assert reclaim_pending_handoff(reply_id) is True
        assert is_inflight(reply_id)  # 进行中的新交接不被回收
        assert reclaim_pending_handoff(reply_id) is False
    finally:
        release_inflight(active)
    assert not is_inflight(reply_id)


def test_adopt_removes_pending_handoff_claim() -> None:
    reply_id = "reply-pending-adopt"
    pending = acquire_inflight(reply_id, "handoff")
    complete_handoff(pending, keep=True)
    run = adopt_inflight(reply_id)
    try:
        assert is_inflight(reply_id)
        release_inflight(pending)  # 已撤销待接手凭证的迟到释放不清接手者
        assert is_inflight(reply_id)
    finally:
        release_inflight(run)
    assert not is_inflight(reply_id)


async def test_recovery_reclaims_pending_handoff_when_parked_and_cloud_non_running(
    db: Path,
) -> None:
    """待接手凭证可核实回收：官方停驻＋云端非 running＋本地非 RESUMED → 停驻保持。"""
    reply_id = "reply-pending-parked"
    store = _prepare(db, reply_id)
    claim = acquire_inflight(reply_id, "handoff")
    complete_handoff(claim, keep=True)
    cloud = RecordingCloud(execution_state="awaiting_permission", state_version=3)
    recovery = RoundRecoveryService(
        store=store, db_path=db,
        official=OfficialHistoryStub("awaiting_permission", {reply_id: "tool-1"}),
        cloud=cloud, close=RecordingClose(),
    )
    await recovery.recover_once()
    assert not is_inflight(reply_id)
    record = store.get(reply_id)
    assert record is not None
    assert record.run_state == RunState.AWAITING_PERMISSION
    assert cloud.calls == []  # 云端已 awaiting_permission：不重复 CAS


async def test_recovery_keeps_pending_handoff_in_queued_resumed_window(db: Path) -> None:
    """云端 running＋本地 RESUMED 的排队窗口：待接手凭证保持，恢复不改事实。"""
    reply_id = "reply-pending-queued"
    store = _prepare(db, reply_id)
    store.transition(reply_id, run_state=RunState.RESUMED)
    claim = acquire_inflight(reply_id, "handoff")
    complete_handoff(claim, keep=True)
    cloud = RecordingCloud(execution_state="running", state_version=4)
    close = RecordingClose()
    recovery = RoundRecoveryService(
        store=store, db_path=db,
        official=OfficialHistoryStub("awaiting_permission", {reply_id: "tool-1"}),
        cloud=cloud, close=close,
    )
    await recovery.recover_once()
    assert is_inflight(reply_id)
    record = store.get(reply_id)
    assert record is not None
    assert record.run_state == RunState.RESUMED
    assert cloud.calls == []
    assert close.calls == []


async def test_recovery_keeps_pending_handoff_when_official_idle_but_cloud_running(
    db: Path,
) -> None:
    """官方探测 idle 但云端仍 running＋本地 RESUMED：云端权威优先，不得回收并改判 error。"""
    reply_id = "reply-pending-idle"
    store = _prepare(db, reply_id)
    store.transition(reply_id, run_state=RunState.RESUMED)
    claim = acquire_inflight(reply_id, "handoff")
    complete_handoff(claim, keep=True)
    cloud = RecordingCloud(execution_state="running", state_version=5)
    close = RecordingClose()
    recovery = RoundRecoveryService(
        store=store, db_path=db,
        official=OfficialHistoryStub("idle", {}),
        cloud=cloud, close=close,
    )
    await recovery.recover_once()
    assert is_inflight(reply_id)
    record = store.get(reply_id)
    assert record is not None
    assert record.run_state == RunState.RESUMED
    assert cloud.calls == []
    assert close.calls == []


async def test_recovery_keeps_non_billable_pending_handoff_within_bound(db: Path) -> None:
    """免计费轮无云端权威：上界内待接手凭证保持，恢复不改已受理事实。"""
    reply_id = "reply-pending-nonbillable-fresh"
    store = _prepare(db, reply_id, billable=False, batch_state=BatchState.NO)
    store.transition(reply_id, run_state=RunState.RESUMED)
    claim = acquire_inflight(reply_id, "handoff")
    complete_handoff(claim, keep=True)
    close = RecordingClose()
    recovery = RoundRecoveryService(
        store=store, db_path=db,
        official=OfficialHistoryStub("awaiting_permission", {reply_id: "tool-1"}),
        cloud=RecordingCloud(), close=close,
    )
    await recovery.recover_once()
    assert is_inflight(reply_id)
    record = store.get(reply_id)
    assert record is not None
    assert record.run_state == RunState.RESUMED
    assert close.calls == []


async def test_recovery_reclaims_non_billable_pending_handoff_after_bound(
    db: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """免计费轮超过上界：回收待接手凭证，恢复按官方停驻收敛，不改判终态。"""
    reply_id = "reply-pending-nonbillable-expired"
    store = _prepare(db, reply_id, billable=False, batch_state=BatchState.NO)
    store.transition(reply_id, run_state=RunState.RESUMED)
    claim = acquire_inflight(reply_id, "handoff")
    complete_handoff(claim, keep=True)
    monkeypatch.setattr(
        "uwork_kernel.turn.recovery._NON_BILLABLE_HANDOFF_MAX_AGE_SECONDS", 0.0
    )
    close = RecordingClose()
    recovery = RoundRecoveryService(
        store=store, db_path=db,
        official=OfficialHistoryStub("awaiting_permission", {reply_id: "tool-1"}),
        cloud=RecordingCloud(), close=close,
    )
    await recovery.recover_once()
    assert not is_inflight(reply_id)
    record = store.get(reply_id)
    assert record is not None
    assert record.run_state == RunState.AWAITING_PERMISSION
    assert close.calls == []


async def test_recovery_reclaims_pending_handoff_and_expires_elapsed_round(
    db: Path,
) -> None:
    """待接手凭证不阻断过期收敛：官方无运行且本地租期已过 → 回收并按 expired 收口。"""
    reply_id = "reply-pending-expired"
    store = _prepare(db, reply_id)
    past = (datetime.now(UTC) - timedelta(minutes=5)).isoformat()
    with sqlite3.connect(db) as conn:
        conn.execute(
            "UPDATE business_pending_reply SET expires_at=? WHERE reply_id=?",
            (past, reply_id),
        )
    claim = acquire_inflight(reply_id, "handoff")
    complete_handoff(claim, keep=True)
    close = RecordingClose()
    recovery = RoundRecoveryService(
        store=store, db_path=db,
        official=OfficialHistoryStub("idle", {}),
        cloud=RecordingCloud(), close=close,
    )
    await recovery.recover_once()
    assert not is_inflight(reply_id)
    assert close.calls and close.calls[0]["product_state"] == "expired"


async def test_middleware_on_reply_adopts_handoff_claim_and_releases_own(db: Path) -> None:
    from agentscope.event import UserConfirmResultEvent

    from uwork_kernel.turn.admission import BillingRoundMiddleware
    from uwork_kernel.turn.contract import RoundContextResolver

    reply_id = "reply-adopt"
    store = _prepare(
        db, reply_id, billable=False, batch_state=BatchState.NO,
        admission_status="accepted",
    )
    handoff = acquire_inflight(reply_id, "handoff")
    observed: list[bool] = []

    async def next_handler(**kwargs: Any) -> Any:
        observed.append(is_inflight(reply_id))
        if False:  # 空事件流（保持异步生成器类型）
            yield None

    async def workspace_id_of(*_args: Any) -> str | None:
        return None

    middleware = BillingRoundMiddleware(
        billing=SimpleNamespace(armed=lambda: False),
        pending=store,
        coordinator=SimpleNamespace(mark_terminal=None),
        resolver=RoundContextResolver(lambda _wid: None),
        session_id=SESSION,
        db_path=db,
        bus=SimpleNamespace(),
        user_id="user-1",
        agent_id="agent-1",
        workspace_id_of=workspace_id_of,
    )
    event = UserConfirmResultEvent(reply_id=reply_id, confirm_results=[])
    try:
        async for _event in middleware.on_reply(
            agent=SimpleNamespace(model=None),
            input_kwargs={"inputs": event},
            next_handler=next_handler,
        ):
            pass
        assert observed == [True]
        assert not is_inflight(reply_id)
    finally:
        release_inflight(handoff)


async def test_official_probe_team_group_of_reads_session_team_id() -> None:
    class _Storage:
        def __init__(self, team_id: str | None) -> None:
            self.team_id = team_id

        async def get_session(self, user_id: str, agent_id: str, session_id: str) -> Any:
            return SimpleNamespace(team_id=self.team_id)

    for team_id, expected in (("team-9", "team-9"), (None, None)):
        app = SimpleNamespace(state=SimpleNamespace(storage=_Storage(team_id)))
        probe = OfficialRuntimeProbe(app, "user-1")
        assert await probe.team_group_of(SESSION) == expected
