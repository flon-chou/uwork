"""统一封账、终态映射与轮生命周期中间件判据（聊天窗口重设计 Task 4）。

覆盖设计 §11.4（统一关闭与终态映射全表）、§8.3（REPLY_START 预检时序与
CUSTOM 事件）：所有终态路径共享一条 settle outbox（reply_id 唯一），
admission_rejected 不被官方 error 覆盖，BYOK 免计费轮不产生任何云端动作，
预检通过前不放行模型/工具事件。

测试替身（RecordingCloud/PrecheckCloud 等）在本文件内定义具体行为；
生产代码不依赖它们（计划 §2.4）。
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import sqlite3
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from agentscope.app.message_bus import MessageBusKeys
from agentscope.event import CustomEvent, ReplyEndEvent, ReplyStartEvent
from agentscope.types import ReplyFinishedReason

from tests.support.schema import create_platform_schema
from uwork_kernel.turn import capacity_wait
from uwork_kernel.turn.admission import (
    BillingRoundMiddleware,
    BillingStopError,
    _billing_stop_args,
)
from uwork_kernel.turn.contract import (
    BatchState,
    RoundContextResolver,
    RunState,
    official_terminal_args,
    terminal_mapping,
)
from uwork_kernel.turn.interrupt import close_interrupted_round
from uwork_kernel.turn.ledger import CloudRoundUnavailable, parse_precheck
from uwork_kernel.turn.read import RoundReadService
from uwork_kernel.turn.round import RoundCloseCoordinator
from uwork_kernel.turn.settle import SettleOutboxWorker
from uwork_kernel.turn.store import PendingReplyStore

SESSION = "session-1"
SPACE = "space-1"
WORKSPACE = "uwdraft_x"
USER = "user-1"
AGENT = "agent-1"
MODEL = "model-1"
EXPIRES = "2026-11-29T12:00:00Z"


def _inbox(session_id: str) -> str:
    return MessageBusKeys.inbox(session_id)


# ---------------------------------------------------------------------------
# 测试替身（计划 §2.4 形状的具体化）
# ---------------------------------------------------------------------------


class RecordingCloud:
    """云端轮端点替身：记录 transition_execution，get_round 按预设状态回放。"""

    def __init__(self, status: str = "open", finished_reason: str = "interrupted") -> None:
        self.status = status
        self.finished_reason = finished_reason
        self.calls: list[dict] = []
        self.reads: list[str] = []  # get_round 调用记录（P2-3 零云端调用断言）
        self.fail_transition = False

    async def get_round(self, reply_id: str) -> dict:
        self.reads.append(reply_id)
        return {
            "reply_id": reply_id,
            "status": self.status,
            "finished_reason": self.finished_reason,
            "state_version": 1,
        }

    async def transition_execution(
        self, reply_id: str, state: str, expected_state_version: int
    ) -> dict:
        if self.fail_transition:
            raise RuntimeError("cloud unreachable")
        self.calls.append({
            "reply_id": reply_id,
            "state": state,
            "expected_state_version": expected_state_version,
        })
        return {"execution_state": state, "state_version": expected_state_version + 1}


class UnreachableCloud:
    """不可达云端替身：所有读取/写入一律失败。"""

    async def get_round(self, reply_id: str) -> dict | None:
        return None

    async def transition_execution(
        self, reply_id: str, state: str, expected_state_version: int
    ) -> dict:
        raise RuntimeError("cloud unreachable")


class NotFoundCloud:
    """云端轮读 404 替身：存在性未知（CloudRoundUnavailable，R-15）。"""

    def __init__(self) -> None:
        self.reads: list[str] = []

    async def get_round(self, reply_id: str) -> dict | None:
        self.reads.append(reply_id)
        raise CloudRoundUnavailable(f"云端轮读取 HTTP 404：{reply_id}")

    async def transition_execution(
        self, reply_id: str, state: str, expected_state_version: int
    ) -> dict:
        raise CloudRoundUnavailable(f"云端轮读取 HTTP 404：{reply_id}")


@pytest.fixture()
def db(tmp_path: Path) -> Path:
    platform = tmp_path / "platform.db"
    create_platform_schema(platform)
    return platform


@pytest.fixture()
def store(db: Path) -> PendingReplyStore:
    return PendingReplyStore(db)


# ---------------------------------------------------------------------------
# Step 1：统一封账（计划原文判据）
# ---------------------------------------------------------------------------


async def test_terminal_paths_share_one_outbox_row(tmp_path: Path) -> None:
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = PendingReplyStore(db_path)
    record = store.upsert_started(
        reply_id="reply-1",
        session_id="session-1",
        space_id="space-1",
        model_id="model-1",
        billable=True,
        batch_state=BatchState.YES,
        expires_at="2026-11-29T12:00:00Z",
    )
    assert record.local_version == 1
    cloud = RecordingCloud()
    coordinator = RoundCloseCoordinator(store, db_path=db_path, cloud=cloud)

    await coordinator.mark_terminal(
        "reply-1", product_state="interrupted",
        finished_reason="interrupted", stop_reason=None,
    )
    await coordinator.mark_terminal(
        "reply-1", product_state="error",
        finished_reason="error", stop_reason="error",
    )

    with sqlite3.connect(db_path) as conn:
        rows = conn.execute(
            "SELECT reply_id, payload_json FROM business_settle_outbox",
        ).fetchall()
        pending = conn.execute(
            "SELECT run_state, close_finished_reason, stop_reason, local_version"
            " FROM business_pending_reply WHERE reply_id='reply-1'",
        ).fetchone()

    assert len(rows) == 1
    assert json.loads(rows[0][1])["finished_reason"] == "interrupted"
    assert pending == ("terminal", "interrupted", None, 2)
    # 云端终态延迟到官方运行真正结束，由 settle outbox 投递；REPLY_END 不直接 transition。
    assert cloud.calls == []
    # batch yes 不依赖云端轮读：终态落库不等网络（只 unknown 需先核对云端）
    assert cloud.reads == []


async def test_terminal_write_notifies_listener(
    store: PendingReplyStore, db: Path,
) -> None:
    """终态落库即通知（状态通道即时刷新），不等周期扫描。"""
    cloud = RecordingCloud()
    calls: list[str] = []
    coordinator = RoundCloseCoordinator(
        store, db_path=db, cloud=cloud, on_terminal=lambda: calls.append("terminal"),
    )
    store.upsert_started(
        reply_id="reply-notify", session_id=SESSION, space_id=SPACE,
        model_id=MODEL, billable=True, batch_state=BatchState.YES,
        expires_at=EXPIRES,
    )
    await coordinator.mark_terminal(
        "reply-notify", product_state="completed",
        finished_reason="completed", stop_reason=None,
    )
    assert calls == ["terminal"]
    assert cloud.reads == []


async def test_second_terminal_call_stays_idempotent(
    store: PendingReplyStore, db: Path
) -> None:
    cloud = RecordingCloud()
    coordinator = RoundCloseCoordinator(store, db_path=db, cloud=cloud)
    store.upsert_started(
        reply_id="reply-idem", session_id=SESSION, space_id=SPACE,
        model_id=MODEL, billable=True, batch_state=BatchState.YES,
        expires_at=EXPIRES,
    )
    first = await coordinator.mark_terminal(
        "reply-idem", product_state="completed",
        finished_reason="completed", stop_reason=None,
    )
    second = await coordinator.mark_terminal(
        "reply-idem", product_state="error",
        finished_reason="error", stop_reason="error",
    )
    assert first.run_state == "terminal"
    assert second.run_state == "terminal"
    assert second.local_version == first.local_version == 2
    assert cloud.calls == []  # 幂等重入且不提前触发云端转换
    with sqlite3.connect(db) as conn:
        (count,) = conn.execute("SELECT COUNT(*) FROM business_settle_outbox").fetchone()
    assert count == 1


async def test_admission_rejected_keeps_state_and_skips_financial_close(
    store: PendingReplyStore, db: Path
) -> None:
    cloud = RecordingCloud()
    coordinator = RoundCloseCoordinator(store, db_path=db, cloud=cloud)
    store.upsert_started(
        reply_id="reply-rej", session_id=SESSION, space_id=SPACE,
        model_id=MODEL, billable=True, batch_state=BatchState.UNKNOWN,
        expires_at=None,
    )
    view = await coordinator.mark_terminal(
        "reply-rej", product_state="admission_rejected",
        finished_reason=None, stop_reason="BILLING_INSUFFICIENT_CREDIT",
    )
    assert view.run_state == "admission_rejected"
    assert view.stop_reason == "BILLING_INSUFFICIENT_CREDIT"
    # 官方 error 终态不得覆盖 admission_rejected（幂等返回）
    again = await coordinator.mark_terminal(
        "reply-rej", product_state="error",
        finished_reason="error", stop_reason="error",
    )
    assert again.run_state == "admission_rejected"
    assert cloud.calls == []  # 预检拒绝不创建财务 close
    with sqlite3.connect(db) as conn:
        (count,) = conn.execute("SELECT COUNT(*) FROM business_settle_outbox").fetchone()
    assert count == 0


async def test_batch_unknown_unreachable_keeps_close_intent(
    store: PendingReplyStore, db: Path
) -> None:
    coordinator = RoundCloseCoordinator(store, db_path=db, cloud=UnreachableCloud())
    store.upsert_started(
        reply_id="reply-unk", session_id=SESSION, space_id=SPACE,
        model_id=MODEL, billable=True, batch_state=BatchState.UNKNOWN,
        expires_at=EXPIRES,
    )
    view = await coordinator.mark_terminal(
        "reply-unk", product_state="interrupted",
        finished_reason="interrupted", stop_reason=None,
    )
    # 不可达：保留 unknown/close_intent，由 outbox worker 再核对
    assert view.run_state == "running"
    assert view.batch_state == "unknown"
    record = store.get("reply-unk")
    assert record is not None
    assert record.close_intent is not None
    assert record.close_finished_reason == "interrupted"
    with sqlite3.connect(db) as conn:
        (count,) = conn.execute("SELECT COUNT(*) FROM business_settle_outbox").fetchone()
    assert count == 0


async def test_batch_unknown_cloud_404_keeps_unknown_close_intent(
    store: PendingReplyStore, db: Path
) -> None:
    # R-15：404 也可能是跨账号/设备不符/非成员，不能证明无轮或免计费
    cloud = NotFoundCloud()
    coordinator = RoundCloseCoordinator(store, db_path=db, cloud=cloud)
    store.upsert_started(
        reply_id="reply-404", session_id=SESSION, space_id=SPACE,
        model_id=MODEL, billable=True, batch_state=BatchState.UNKNOWN,
        admission_status="unknown", expires_at=None,
    )
    view = await coordinator.mark_terminal(
        "reply-404", product_state="interrupted",
        finished_reason="interrupted", stop_reason=None,
    )
    assert view.run_state == "running"
    assert view.batch_state == "unknown"
    record = store.get("reply-404")
    assert record is not None
    assert record.close_intent == "pending_close"
    assert record.close_finished_reason == "interrupted"
    with sqlite3.connect(db) as conn:
        rows = conn.execute(
            "SELECT 1 FROM business_settle_outbox WHERE reply_id='reply-404'"
        ).fetchall()
    assert rows == []
    assert cloud.reads == ["reply-404"]


async def test_byok_mark_terminal_makes_no_cloud_calls(
    store: PendingReplyStore, db: Path
) -> None:
    # P2-3：BYOK 免计费轮 mark_terminal 零云端调用（get_round/transition 全无）
    cloud = RecordingCloud()
    coordinator = RoundCloseCoordinator(store, db_path=db, cloud=cloud)
    store.upsert_started(
        reply_id="reply-byok2", session_id=SESSION, space_id=SPACE,
        model_id="byok:m-1", billable=False, batch_state=BatchState.NO,
        expires_at=None,
    )
    await coordinator.mark_terminal(
        "reply-byok2", product_state="completed",
        finished_reason="completed", stop_reason=None,
    )
    assert cloud.reads == []
    assert cloud.calls == []


async def test_batch_unknown_reachable_cloud_terminal_closes(
    store: PendingReplyStore, db: Path
) -> None:
    cloud = RecordingCloud(status="closed", finished_reason="interrupted")
    coordinator = RoundCloseCoordinator(store, db_path=db, cloud=cloud)
    store.upsert_started(
        reply_id="reply-unk2", session_id=SESSION, space_id=SPACE,
        model_id=MODEL, billable=True, batch_state=BatchState.UNKNOWN,
        expires_at=EXPIRES,
    )
    view = await coordinator.mark_terminal(
        "reply-unk2", product_state="interrupted",
        finished_reason="interrupted", stop_reason=None,
    )
    assert view.run_state == "terminal"
    with sqlite3.connect(db) as conn:
        rows = conn.execute("SELECT payload_json FROM business_settle_outbox").fetchall()
    assert len(rows) == 1


async def test_byok_round_no_cloud_no_outbox(
    store: PendingReplyStore, db: Path
) -> None:
    cloud = RecordingCloud()
    coordinator = RoundCloseCoordinator(store, db_path=db, cloud=cloud)
    store.upsert_started(
        reply_id="reply-byok", session_id=SESSION, space_id=SPACE,
        model_id="byok:m-1", billable=False, batch_state=BatchState.NO,
        expires_at=None,
    )
    view = await coordinator.mark_terminal(
        "reply-byok", product_state="completed",
        finished_reason="completed", stop_reason=None,
    )
    assert view.run_state == "terminal"
    assert cloud.calls == []  # BYOK 不创建云端轮/财务 close
    assert cloud.reads == []  # P2-3：BYOK 不触发轮读
    with sqlite3.connect(db) as conn:
        (count,) = conn.execute("SELECT COUNT(*) FROM business_settle_outbox").fetchone()
    assert count == 0


# ---------------------------------------------------------------------------
# 终态映射全表（设计 §11.4）
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "product,finished,stop,expect",
    [
        ("completed", "completed", None, ("completed", None)),
        ("interrupted", "interrupted", None, ("interrupted", None)),
        ("stopped", "partial_due_to_credit", "credit_exhausted",
         ("partial_due_to_credit", "credit_exhausted")),
        ("stopped", "error", "quota_exhausted", ("error", "quota_exhausted")),
        ("stopped", "error", "permission_revoked", ("error", "permission_revoked")),
        ("expired", "interrupted", "expired", ("interrupted", "expired")),
        ("error", "error", "error", ("error", "error")),
        # 无具体停止原因：finished 按产品态兜底，stop 取安全值
        ("stopped", None, None, ("partial_due_to_credit", "billing_stopped")),
        # 缺失 finished_reason 按产品态推导
        ("expired", None, None, ("interrupted", "expired")),
        ("error", None, None, ("error", "error")),
        # R-16：未知值不得伪装为成功终态
        ("completed", "future_reason", None, ("error", "error")),
    ],
)
def test_terminal_mapping_full_table(
    product: str, finished: str | None, stop: str | None,
    expect: tuple[str | None, str | None],
) -> None:
    assert terminal_mapping(product, finished, stop) == expect


# ---------------------------------------------------------------------------
# 预检判定解析（RFC 9457 ProblemDetail 语义）
# ---------------------------------------------------------------------------


def test_parse_precheck_accepts_snapshot() -> None:
    verdict = parse_precheck(httpx.Response(200, json={
        "reply_id": "r", "status": "open", "expires_at": EXPIRES,
    }))
    assert verdict.kind == "accepted"
    assert verdict.expires_at == EXPIRES


def test_parse_precheck_rejection_carries_problem_code() -> None:
    verdict = parse_precheck(httpx.Response(402, json={
        "code": "BILLING_INSUFFICIENT_CREDIT", "title": "insufficient",
    }, headers={"content-type": "application/problem+json"}))
    assert verdict.kind == "rejected"
    assert verdict.code == "BILLING_INSUFFICIENT_CREDIT"


def test_parse_precheck_429_is_waiting_admission() -> None:
    verdict = parse_precheck(httpx.Response(429, json={
        "code": "BILLING_CONCURRENCY_LIMIT", "current_state_version": 3,
    }, headers={"content-type": "application/problem+json"}))
    assert verdict.kind == "rejected"
    assert verdict.code == "BILLING_CONCURRENCY_LIMIT"
    assert verdict.state_version == 3


def test_parse_precheck_5xx_is_unknown() -> None:
    verdict = parse_precheck(httpx.Response(503, text="down"))
    assert verdict.kind == "unknown"


def test_parse_precheck_none_is_unknown() -> None:
    assert parse_precheck(None).kind == "unknown"


# ---------------------------------------------------------------------------
# 轮生命周期中间件（设计 §8.3 时序 + Step 7 行为）
# ---------------------------------------------------------------------------


class PrecheckCloud:
    """预检/守卫替身：按脚本回放 verdict 并记录 checkpoint/转换。"""

    def __init__(self, verdict: httpx.Response | None, *, armed: bool = True) -> None:
        self.verdict = verdict
        self.armed_value = armed
        self.checkpoints: list[str] = []
        self.transition_calls: list[tuple[str, str]] = []
        self.precheck_calls: list[dict] = []

    def armed(self) -> bool:
        return self.armed_value

    async def precheck(
        self, reply_id: str, session_id: str, space_id: str, model_id: str, **kwargs: Any
    ) -> httpx.Response | None:
        record = {
            "reply_id": reply_id, "session_id": session_id,
            "space_id": space_id, "model_id": model_id,
        }
        if kwargs.get("concurrency_group"):
            record["concurrency_group"] = kwargs["concurrency_group"]
        self.precheck_calls.append(record)
        return self.verdict

    async def checkpoint(self, reply_id: str) -> tuple[bool, str, str | None]:
        self.checkpoints.append(reply_id)
        return False, "", None

    async def get_round(self, reply_id: str) -> dict:
        return {"reply_id": reply_id, "status": "open", "state_version": 1}

    async def transition_execution(
        self, reply_id: str, state: str, expected_state_version: int
    ) -> dict:
        self.transition_calls.append((reply_id, state))
        return {"execution_state": state, "state_version": expected_state_version + 1}


class SimpleModel:
    """平台模型替身：无 preference_key（按 model 名解析实际 model_id）。"""

    def __init__(self) -> None:
        self.model = MODEL
        self.reply_hint = "unattributed"


class SimpleAgent:
    def __init__(self, model: Any) -> None:
        self.model = model


class Event:
    """官方事件替身（type/reply_id/session_id 最小面）。"""

    def __init__(self, type_: str, **attrs: Any) -> None:
        self.type = type_
        self.reply_id = "reply-mid"
        self.session_id = SESSION
        self.finished_reason = None
        self.error = None
        for key, value in attrs.items():
            setattr(self, key, value)


class MsgLike:
    """官方输入消息替身（metadata.client_message_id 携带面）。"""

    def __init__(self, client_message_id: str) -> None:
        self.metadata = {"client_message_id": client_message_id}


ACCEPTED = httpx.Response(200, json={
    "reply_id": "reply-mid", "status": "open", "expires_at": EXPIRES,
})
REJECTED = httpx.Response(402, json={
    "code": "BILLING_INSUFFICIENT_CREDIT",
}, headers={"content-type": "application/problem+json"})


class MiddlewareRig:
    """官方事件流替身：按脚本吐事件，记录放行序与已 yield 序。"""

    def __init__(
        self,
        billing: PrecheckCloud,
        store: PendingReplyStore,
        db: Path,
        events: list[Any],
        *,
        agent_model: Any | None = None,
        inputs: Any = None,
        session_space: tuple[str, str] | None = (SPACE, "active"),
        workspace_id: str | None = WORKSPACE,
        coordinator: RoundCloseCoordinator | None = None,
        team_group_of: Any | None = None,
        wake_gate: Any | None = None,
        bus: Any | None = None,
    ) -> None:
        self.billing = billing
        self.events = events
        self.inputs = inputs
        self.store = store
        self.db = db
        self.model = agent_model if agent_model is not None else SimpleModel()
        self.agent_instance = SimpleAgent(self.model)
        if coordinator is None:
            cloud = RecordingCloud() if billing.armed_value else billing
            coordinator = RoundCloseCoordinator(store, db_path=db, cloud=cloud)
        self.coordinator = coordinator
        self.workspace_id = workspace_id
        self.resolver = RoundContextResolver(lambda _wid: session_space)
        from agentscope.app.message_bus import InMemoryMessageBus

        self._bus = bus if bus is not None else InMemoryMessageBus()
        self._team_group_of = team_group_of
        self._wake_gate = wake_gate
        self.emitted: list[Any] = []
        self.released: list[str] = []

    @property
    def middleware(self) -> BillingRoundMiddleware:
        """中间件随 resolver 重建：测试可替换按官方实例解析的 resolver（§8.3）。"""
        async def _workspace_id_of(
            _user_id: str, _agent_id: str, _session_id: str
        ) -> str | None:
            return self.workspace_id

        return BillingRoundMiddleware(
            self.billing, self.store, self.coordinator, self.resolver, SESSION,
            self.db, self._bus, USER, AGENT, _workspace_id_of,
            team_group_of=self._team_group_of, wake_gate=self._wake_gate,
        )

    async def run(self) -> list[Any]:
        mw = self.middleware

        async def reasoning_handler(**_kwargs: Any):
            for event in self.events:
                self.released.append(getattr(event, "type", "?"))
                yield event

        async def next_handler(**_kwargs: Any):
            self.released.append(getattr(REPLY_START, "type", "?"))
            yield REPLY_START
            # 官方 InboxMiddleware.on_reasoning 在核心推理前消费收件箱
            await self._bus.queue_drain(_inbox(SESSION))
            async for event in mw.on_reasoning(
                self.agent_instance, {"tool_choice": None}, reasoning_handler
            ):
                yield event

        try:
            async for event in mw.on_reply(
                self.agent_instance, {"inputs": self.inputs}, next_handler
            ):
                self.emitted.append(event)
        finally:
            pass
        return self.emitted


REPLY_START = ReplyStartEvent(session_id=SESSION, reply_id="reply-mid", name="agent")
REPLY_END_OK = ReplyEndEvent(
    session_id=SESSION, reply_id="reply-mid",
    finished_reason=ReplyFinishedReason.COMPLETED,
)
REPLY_END_ERROR = ReplyEndEvent(
    session_id=SESSION, reply_id="reply-mid",
    finished_reason=ReplyFinishedReason.ERROR,
)
TEXT = Event("TEXT_BLOCK_DELTA")
TOOL_CALL = Event("TOOL_CALL_START", tool_call_id="t-1", tool_call_name="read")


async def test_reject_emits_event_and_stops_before_model_events(
    store: PendingReplyStore, db: Path
) -> None:
    billing = PrecheckCloud(REJECTED)
    rig = MiddlewareRig(billing, store, db, [TEXT, REPLY_END_OK])
    with pytest.raises(BillingStopError):
        await rig.run()
    kinds = [
        getattr(event, "name", "?") if isinstance(event, CustomEvent)
        else str(getattr(event, "type", "?"))
        for event in rig.emitted
    ]
    assert kinds == ["REPLY_START", "chat_dispatch_started", "chat_admission_rejected"]
    record = store.get("reply-mid")
    assert record is not None
    assert record.run_state == "admission_rejected"
    assert record.rejection_code == "BILLING_INSUFFICIENT_CREDIT"
    assert record.local_version == 2  # started=1 → admission_rejected 递增
    assert record.terminal_at is not None
    # 预检明确拒绝：TEXT/REPLY_END 未放行（预检通过前不继续模型/工具事件）
    assert rig.released == ["REPLY_START"]


async def test_dispatch_started_precedes_stream_and_carries_ids(
    store: PendingReplyStore, db: Path
) -> None:
    billing = PrecheckCloud(ACCEPTED)
    rig = MiddlewareRig(
        billing, store, db, [TEXT, REPLY_END_OK],
        inputs=[MsgLike("cmid-1")],
    )
    out = await rig.run()
    started = [e for e in out if getattr(e, "name", None) == "chat_dispatch_started"]
    assert len(started) == 1
    assert started[0].value == {"client_message_id": "cmid-1", "reply_id": "reply-mid"}
    # REPLY_START 先 yield，随后才是 CUSTOM
    assert out[0].type == "REPLY_START"
    assert getattr(out[1], "name", None) == "chat_dispatch_started"
    # TEXT 只在预检完成后放行
    assert rig.released == ["REPLY_START", "TEXT_BLOCK_DELTA", "REPLY_END"]
    assert billing.precheck_calls == [{
        "reply_id": "reply-mid", "session_id": SESSION,
        "space_id": SPACE, "model_id": MODEL,
    }]
    record = store.get("reply-mid")
    assert record is not None
    assert record.batch_state == "yes"
    assert record.admission_status == "accepted"
    assert record.expires_at == EXPIRES
    assert record.model_id == MODEL
    # 平台模型种入官方轮归属（网关协议头 X-UWork-Reply-Id 同源）
    assert rig.model.reply_hint == "reply-mid"


async def test_completion_marks_terminal_and_writes_outbox(
    store: PendingReplyStore, db: Path
) -> None:
    billing = PrecheckCloud(ACCEPTED)
    rig = MiddlewareRig(billing, store, db, [TEXT, REPLY_END_OK])
    out = await rig.run()
    assert out[-1].type == "REPLY_END"  # REPLY_END 先 yield 再收尾
    record = store.get("reply-mid")
    assert record is not None
    assert record.run_state == "terminal"
    assert record.close_finished_reason == "completed"
    assert record.stop_reason is None
    with sqlite3.connect(db) as conn:
        rows = conn.execute("SELECT payload_json FROM business_settle_outbox").fetchall()
    assert len(rows) == 1
    assert json.loads(rows[0][0])["finished_reason"] == "completed"


async def test_last_reply_end_wins_when_outer_middleware_forces_another_round(
    store: PendingReplyStore, db: Path
) -> None:
    """外层框架中间件（团队续轮/步骤提交等）可吞 REPLY_END 强制续轮：以最后一次 REPLY_END 为准。

    首轮 REPLY_END(completed) 后流继续（外层重放/续轮事件），最终 REPLY_END(error)：
    终态须在整条内层流耗尽后按最后一次映射落 error，内层处理期间不得提前落终态。
    """
    billing = PrecheckCloud(ACCEPTED)
    rig = MiddlewareRig(billing, store, db, [])
    observed: dict[str, Any] = {}

    async def next_handler(**_kwargs: Any):
        yield REPLY_START
        yield TEXT
        yield REPLY_END_OK
        yield TEXT  # 外层吞掉首轮 REPLY_END 后强制续轮的后续事件
        yield REPLY_END_ERROR
        # 续轮后的内层收尾阶段：终态尚不应落库
        record = store.get("reply-mid")
        observed["run_state"] = None if record is None else record.run_state

    out = [
        event
        async for event in rig.middleware.on_reply(
            rig.agent_instance, {"inputs": None}, next_handler
        )
    ]
    assert out[-1].type == "REPLY_END"
    assert observed["run_state"] != "terminal"
    record = store.get("reply-mid")
    assert record is not None
    assert record.run_state == "terminal"
    assert record.close_finished_reason == "error"
    assert record.stop_reason == "error"
    with sqlite3.connect(db) as conn:
        rows = conn.execute("SELECT payload_json FROM business_settle_outbox").fetchall()
    assert len(rows) == 1
    assert json.loads(rows[0][0])["finished_reason"] == "error"


async def test_user_interrupt_continuation_marks_terminal(
    store: PendingReplyStore, db: Path
) -> None:
    """挂起轮打断续接（USER_INTERRUPT）不重发 REPLY_START：仍按续接轮落终态。"""
    store.upsert_started("reply-mid", SESSION, billable=False, batch_state="no")
    rig = MiddlewareRig(PrecheckCloud(ACCEPTED), store, db, [])

    async def next_handler(**_kwargs: Any):
        yield ReplyEndEvent(
            session_id=SESSION, reply_id="reply-mid",
            finished_reason=ReplyFinishedReason.INTERRUPTED,
        )

    inputs = SimpleNamespace(type="USER_INTERRUPT", reply_id="reply-mid")
    out = [
        event
        async for event in rig.middleware.on_reply(
            rig.agent_instance, {"inputs": inputs}, next_handler
        )
    ]
    assert out[-1].type == "REPLY_END"
    record = store.get("reply-mid")
    assert record is not None
    assert record.run_state == "terminal"
    assert record.close_finished_reason == "interrupted"


async def test_reply_end_error_maps_to_error_terminal(
    store: PendingReplyStore, db: Path
) -> None:
    billing = PrecheckCloud(ACCEPTED)
    rig = MiddlewareRig(billing, store, db, [REPLY_END_ERROR])
    await rig.run()
    record = store.get("reply-mid")
    assert record is not None
    assert record.run_state == "terminal"
    assert record.close_finished_reason == "error"
    assert record.stop_reason == "error"


async def test_unknown_precheck_emits_unknown_and_stops(
    store: PendingReplyStore, db: Path
) -> None:
    billing = PrecheckCloud(None)  # 网络不可达
    rig = MiddlewareRig(billing, store, db, [TEXT, REPLY_END_OK])
    with pytest.raises(BillingStopError):
        await rig.run()
    record = store.get("reply-mid")
    assert record is not None
    assert record.batch_state == "unknown"
    assert record.admission_status == "unknown"
    assert record.run_state == "running"
    kinds = [
        getattr(event, "name", "?") if isinstance(event, CustomEvent)
        else str(getattr(event, "type", "?"))
        for event in rig.emitted
    ]
    assert kinds[-1] == "chat_admission_unknown"
    assert rig.released == ["REPLY_START"]  # 未知不放行模型/工具事件


async def test_user_confirm_marks_local_awaiting_and_cloud_best_effort(
    store: PendingReplyStore, db: Path
) -> None:
    billing = PrecheckCloud(ACCEPTED)
    confirm = Event("REQUIRE_USER_CONFIRM")
    rig = MiddlewareRig(billing, store, db, [TEXT, confirm])
    await rig.run()
    record = store.get("reply-mid")
    assert record is not None
    assert record.run_state == "awaiting_permission"
    assert billing.transition_calls == [("reply-mid", "awaiting_permission")]
    # 官方事件原样 yield，不在 middleware 投影
    assert any(getattr(e, "type", None) == "REQUIRE_USER_CONFIRM" for e in rig.emitted)


async def test_tool_call_start_checkpoint_runs_before_release(
    store: PendingReplyStore, db: Path
) -> None:
    billing = PrecheckCloud(ACCEPTED)
    rig = MiddlewareRig(billing, store, db, [TOOL_CALL])
    await rig.run()
    # TOOL_CALL_START 前再 checkpoint（工具前守卫）
    assert billing.checkpoints == ["reply-mid"]
    assert "TOOL_CALL_START" in rig.released


async def test_unarmed_runtime_writes_nonbillable_and_passes_through(
    store: PendingReplyStore, db: Path
) -> None:
    billing = PrecheckCloud(None, armed=False)
    rig = MiddlewareRig(
        billing, store, db, [TEXT, REPLY_END_OK],
        inputs=[MsgLike("cmid-unarmed")],
    )
    out = await rig.run()
    # 未武装：仅发映射事件（cmid↔reply_id 唯一载体，不受武装门控），无计费 CUSTOM
    customs = [e for e in out if isinstance(e, CustomEvent)]
    assert [getattr(e, "name", "?") for e in customs] == ["chat_dispatch_started"]
    assert customs[0].value == {"client_message_id": "cmid-unarmed", "reply_id": "reply-mid"}
    assert rig.released == ["REPLY_START", "TEXT_BLOCK_DELTA", "REPLY_END"]
    record = store.get("reply-mid")
    assert record is not None
    assert record.billable is False
    assert record.batch_state == "no"
    # 走完生命周期：本地终态，无云端动作
    assert record.run_state == "terminal"
    with sqlite3.connect(db) as conn:
        (count,) = conn.execute("SELECT COUNT(*) FROM business_settle_outbox").fetchone()
    assert count == 0


async def test_byok_round_runs_lifecycle_without_cloud(
    store: PendingReplyStore, db: Path
) -> None:
    billing = PrecheckCloud(None)  # armed 但 BYOK 不应触发 precheck
    model = SimpleModel()
    model.model = "byok-model"
    model.preference_key = "byok:m-1"  # type: ignore[attr-defined]
    rig = MiddlewareRig(
        billing, store, db, [TEXT, REPLY_END_OK], agent_model=model
    )
    out = await rig.run()
    assert billing.precheck_calls == []  # BYOK 不调云端预检
    record = store.get("reply-mid")
    assert record is not None
    assert record.billable is False
    assert record.batch_state == "no"
    assert record.model_id == "byok:m-1"
    assert record.run_state == "terminal"
    assert model.reply_hint == "reply-mid"  # BYOK 同官方 reply_id
    # armed 面仅发占位归并事件；无 admission 事件（BYOK 不走预检）
    customs = [e for e in out if isinstance(e, CustomEvent)]
    assert [e.name for e in customs] == ["chat_dispatch_started"]


async def test_cancelled_reply_marks_interrupted(
    store: PendingReplyStore, db: Path
) -> None:
    billing = PrecheckCloud(ACCEPTED)
    coordinator = RoundCloseCoordinator(store, db_path=db, cloud=RecordingCloud())
    rig = MiddlewareRig(
        billing, store, db, [], coordinator=coordinator,
    )

    async def run_cancelled() -> list[Any]:
        async def next_handler(**_kwargs: Any):
            yield REPLY_START
            raise asyncio.CancelledError()

        try:
            async for event in rig.middleware.on_reply(
                rig.agent_instance, {"inputs": None}, next_handler
            ):
                rig.emitted.append(event)
        except asyncio.CancelledError:
            pass  # 中间件收尾后原样上抛（打断语义）
        return rig.emitted

    await run_cancelled()
    record = store.get("reply-mid")
    assert record is not None
    assert record.run_state == "terminal"
    assert record.close_finished_reason == "interrupted"


async def test_checkpoint_stop_marks_partial_due_to_credit(
    store: PendingReplyStore, db: Path
) -> None:
    verdict = ACCEPTED

    class StoppingCloud(PrecheckCloud):
        async def checkpoint(self, reply_id: str) -> tuple[bool, str, str | None]:
            self.checkpoints.append(reply_id)
            return True, "BILLING_INSUFFICIENT_CREDIT", "credit_exhausted"

    stopping = StoppingCloud(verdict)
    cloud = RecordingCloud()
    coordinator = RoundCloseCoordinator(store, db_path=db, cloud=cloud)
    rig = MiddlewareRig(
        stopping, store, db, [TEXT, TOOL_CALL, REPLY_END_OK], coordinator=coordinator
    )
    with pytest.raises(BillingStopError):
        await rig.run()
    record = store.get("reply-mid")
    assert record is not None
    assert record.run_state == "terminal"
    assert record.close_finished_reason == "partial_due_to_credit"
    assert record.stop_reason == "credit_exhausted"
    # 守卫拒绝：工具事件不放行给消费方（拉取后、yield 前拦截）
    assert all(getattr(e, "type", None) != "TOOL_CALL_START" for e in rig.emitted)


async def test_unbound_session_platform_model_rejected(
    store: PendingReplyStore, db: Path
) -> None:
    billing = PrecheckCloud(ACCEPTED)
    rig = MiddlewareRig(billing, store, db, [TEXT], session_space=None)
    with pytest.raises(BillingStopError):
        await rig.run()
    record = store.get("reply-mid")
    assert record is not None
    assert record.run_state == "admission_rejected"
    assert record.rejection_code is not None
    assert billing.precheck_calls == []  # 无空间关联：不发起云端预检


def test_custom_event_names_are_stable() -> None:
    from uwork_kernel.turn.contract import (
        CUSTOM_ADMISSION_REJECTED,
        CUSTOM_ADMISSION_UNKNOWN,
        CUSTOM_DISPATCH_STARTED,
    )

    assert CUSTOM_DISPATCH_STARTED == "chat_dispatch_started"
    assert CUSTOM_ADMISSION_REJECTED == "chat_admission_rejected"
    assert CUSTOM_ADMISSION_UNKNOWN == "chat_admission_unknown"


# ---------------------------------------------------------------------------
# 修复轮 2：真实官方终态、REPLY_END 后异常与迟到 checkpoint
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "reason,expected",
    [
        (ReplyFinishedReason.COMPLETED, ("completed", "completed", None)),
        (ReplyFinishedReason.INTERRUPTED, ("interrupted", "interrupted", None)),
        (ReplyFinishedReason.EXCEED_MAX_ITERS, ("completed", "completed", None)),
        (ReplyFinishedReason.ERROR, ("error", "error", "error")),
    ],
)
def test_official_terminal_args_cover_pinned_enum(reason: ReplyFinishedReason, expected) -> None:
    event = ReplyEndEvent(session_id=SESSION, reply_id="reply-mid", finished_reason=reason)
    assert official_terminal_args(event) == expected


@pytest.mark.parametrize("reason", [None, "future_reason"])
def test_official_terminal_args_unknown_never_defaults_to_completed(reason) -> None:
    event = SimpleNamespace(type="REPLY_END", finished_reason=reason)
    assert official_terminal_args(event) == ("error", "error", "error")


@pytest.mark.parametrize(
    "reason,expected",
    [
        ("completed", ("completed", "completed", None)),
        ("interrupted", ("interrupted", "interrupted", None)),
        ("exceed_max_iters", ("completed", "completed", None)),
        ("partial_due_to_credit", ("stopped", "partial_due_to_credit", "billing_stopped")),
        ("billing_stopped", ("stopped", "partial_due_to_credit", "billing_stopped")),
        ("error", ("error", "error", "error")),
        ("credit_exhausted", ("stopped", "partial_due_to_credit", "credit_exhausted")),
        ("quota_exhausted", ("stopped", "error", "quota_exhausted")),
        ("permission_revoked", ("stopped", "error", "permission_revoked")),
        ("expired", ("expired", "interrupted", "expired")),
    ],
)
def test_late_checkpoint_terminal_mapping(reason: str, expected) -> None:
    exc = BillingStopError("BILLING_ROUND_INVALID", "迟到 checkpoint", stop_reason=reason)
    assert _billing_stop_args(exc) == expected


def test_checkpoint_error_reason_is_not_overridden_by_credit_code() -> None:
    exc = BillingStopError(
        "BILLING_INSUFFICIENT_CREDIT", "权威 error 终态", stop_reason="error"
    )
    assert _billing_stop_args(exc) == ("error", "error", "error")


def _official_stream_rig(store: PendingReplyStore, db: Path) -> MiddlewareRig:
    return MiddlewareRig(PrecheckCloud(ACCEPTED), store, db, [])


async def test_completed_reply_end_then_upstream_exception_keeps_completed(
    store: PendingReplyStore, db: Path,
) -> None:
    rig = _official_stream_rig(store, db)

    async def next_handler(**_kwargs: Any):
        yield REPLY_START
        yield REPLY_END_OK
        raise RuntimeError("终态事件后的清理异常")

    with pytest.raises(RuntimeError, match="清理异常"):
        async for _event in rig.middleware.on_reply(rig.agent_instance, {}, next_handler):
            pass
    record = store.get("reply-mid")
    assert record is not None
    assert record.run_state == "terminal"
    assert record.close_finished_reason == "completed"
    assert record.stop_reason is None


async def test_generator_close_after_reply_end_keeps_completed(
    store: PendingReplyStore, db: Path,
) -> None:
    rig = _official_stream_rig(store, db)

    async def next_handler(**_kwargs: Any):
        yield REPLY_START
        yield REPLY_END_OK

    stream = rig.middleware.on_reply(rig.agent_instance, {}, next_handler)
    emitted = [await anext(stream)]
    while str(emitted[-1].type) != "REPLY_END":
        emitted.append(await anext(stream))
    await stream.aclose()
    record = store.get("reply-mid")
    assert record is not None
    assert record.run_state == "terminal"
    assert record.close_finished_reason == "completed"


async def test_cancel_after_reply_end_keeps_completed(
    store: PendingReplyStore, db: Path,
) -> None:
    rig = _official_stream_rig(store, db)
    blocked = asyncio.Event()

    async def next_handler(**_kwargs: Any):
        yield REPLY_START
        yield REPLY_END_OK
        await blocked.wait()

    stream = rig.middleware.on_reply(rig.agent_instance, {}, next_handler)
    emitted = [await anext(stream)]
    while str(emitted[-1].type) != "REPLY_END":
        emitted.append(await anext(stream))
    pending = asyncio.create_task(anext(stream))
    await asyncio.sleep(0)
    pending.cancel()
    with pytest.raises(asyncio.CancelledError):
        await pending
    record = store.get("reply-mid")
    assert record is not None
    assert record.run_state == "terminal"
    assert record.close_finished_reason == "completed"


async def test_real_exceed_max_iters_reply_end_is_completed(
    store: PendingReplyStore, db: Path,
) -> None:
    event = ReplyEndEvent(
        session_id=SESSION, reply_id="reply-mid",
        finished_reason=ReplyFinishedReason.EXCEED_MAX_ITERS,
    )
    rig = MiddlewareRig(PrecheckCloud(ACCEPTED), store, db, [event])
    await rig.run()
    record = store.get("reply-mid")
    assert record is not None
    assert record.run_state == "terminal"
    assert record.close_finished_reason == "completed"
    assert record.stop_reason is None


async def test_round_context_uses_workspace_instance(
    store: PendingReplyStore, db: Path,
) -> None:
    """计费上下文按官方工作区实例解析（§8.3）：实例键不符即无空间归属。"""
    billing = PrecheckCloud(ACCEPTED)
    rig = MiddlewareRig(billing, store, db, [TEXT, REPLY_END_OK])
    rig.resolver = RoundContextResolver(
        lambda wid: (SPACE, "active") if wid == "uwdraft_x" else None
    )
    await rig.run()
    assert billing.precheck_calls[0]["space_id"] == SPACE

    # 实例键与绑定实例不符：无归属会话不运行（§8.3 fail-closed，不按会话行兜底）
    from uwork_kernel.platform.errors import SPACE_SESSION_UNBOUND

    other_db = db.with_name("other-platform.db")
    create_platform_schema(other_db)
    other = PrecheckCloud(ACCEPTED)
    shifted = MiddlewareRig(
        other, PendingReplyStore(other_db), other_db, [TEXT, REPLY_END_OK]
    )
    shifted.workspace_id = "uwdraft_other"
    shifted.resolver = RoundContextResolver(
        lambda wid: (SPACE, "active") if wid == "uwdraft_x" else None
    )
    with pytest.raises(BillingStopError) as rejected:
        await shifted.run()
    assert rejected.value.code == SPACE_SESSION_UNBOUND
    assert other.precheck_calls == []  # 无空间归属不发起云端预检

class ScriptedPrecheckCloud(PrecheckCloud):
    """按脚本回放预检响应（容量等待用例）。"""

    def __init__(self, responses: list[httpx.Response]) -> None:
        super().__init__(responses[0])
        self._responses = list(responses)

    async def precheck(
        self, reply_id: str, session_id: str, space_id: str, model_id: str, **kwargs: Any
    ) -> httpx.Response | None:
        record = {
            "reply_id": reply_id, "session_id": session_id,
            "space_id": space_id, "model_id": model_id,
        }
        if kwargs.get("concurrency_group"):
            record["concurrency_group"] = kwargs["concurrency_group"]
        self.precheck_calls.append(record)
        return self._responses.pop(0) if self._responses else self.verdict


class _CmidInput:
    """带 client_message_id 的官方输入替身（交互轮）。"""

    def __init__(self, client_message_id: str) -> None:
        self.metadata = {"client_message_id": client_message_id}


CAPACITY_429 = httpx.Response(
    429, json={"code": "BILLING_CONCURRENCY_LIMIT"},
    headers={"content-type": "application/problem+json"},
)


async def test_internal_round_waits_for_capacity_then_proceeds(
    store: PendingReplyStore, db: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """官方内部唤醒轮遇容量拒绝：同轮有界等待复检后继续（§5.5.2）。"""
    monkeypatch.setattr(capacity_wait, "CAPACITY_WAIT_LIMIT", 0.3)
    monkeypatch.setattr(capacity_wait, "CAPACITY_WAIT_INITIAL", 0.01)
    monkeypatch.setattr(capacity_wait, "CAPACITY_WAIT_MAX", 0.01)
    billing = ScriptedPrecheckCloud([CAPACITY_429, CAPACITY_429, ACCEPTED])
    rig = MiddlewareRig(billing, store, db, [TEXT, REPLY_END_OK])
    await rig.run()
    assert len(billing.precheck_calls) == 3
    assert rig.released == ["REPLY_START", "TEXT_BLOCK_DELTA", "REPLY_END"]


async def test_interactive_round_rejects_capacity_immediately(
    store: PendingReplyStore, db: Path
) -> None:
    """交互轮（带 client_message_id）容量拒绝即显式失败，不进入等待。"""
    billing = ScriptedPrecheckCloud([CAPACITY_429, ACCEPTED])
    rig = MiddlewareRig(
        billing, store, db, [TEXT, REPLY_END_OK], inputs=[_CmidInput("cmid-1")]
    )
    with pytest.raises(BillingStopError):
        await rig.run()
    assert len(billing.precheck_calls) == 1


async def test_capacity_wait_gives_up_after_limit(
    store: PendingReplyStore, db: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """等待上限到达仍被拒：显式失败，不无限等待。"""
    monkeypatch.setattr(capacity_wait, "CAPACITY_WAIT_LIMIT", 0.05)
    monkeypatch.setattr(capacity_wait, "CAPACITY_WAIT_INITIAL", 0.01)
    monkeypatch.setattr(capacity_wait, "CAPACITY_WAIT_MAX", 0.01)
    billing = ScriptedPrecheckCloud([CAPACITY_429] * 20)
    rig = MiddlewareRig(billing, store, db, [TEXT, REPLY_END_OK])
    with pytest.raises(BillingStopError):
        await rig.run()
    assert len(billing.precheck_calls) > 1


# ---------------------------------------------------------------------------
# 五轮反馈：轮读/快照形状含净执行时长
# ---------------------------------------------------------------------------


async def test_round_read_cloud_shape_merges_local_timing(tmp_path: Path) -> None:
    """云端形状不丢计时：worked_ms/segment_started_at/stop_reason 来自本地轮记录。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = PendingReplyStore(db_path)
    store.upsert_started("r-cloud", "s-cloud", billable=True, batch_state="yes")
    store.begin_segment("r-cloud")
    cloud = RecordingCloud(status="open")
    service = RoundReadService(
        account_id="account-round", db_path=db_path, cloud=cloud, pending=store
    )

    view = await service.round("s-cloud", "r-cloud")
    assert view["status"] == "open"
    assert view["worked_ms"] == 0
    assert view["segment_started_at"] is not None
    assert view["stop_reason"] is None

    store.accumulate("r-cloud", 4_200)
    store.transition(
        "r-cloud",
        run_state="terminal",
        stop_reason="error",
        close_finished_reason="error",
    )
    cloud.status = "closed"
    view = await service.round("s-cloud", "r-cloud")
    assert view["status"] == "closed"
    assert view["worked_ms"] == 4_200
    assert view["segment_started_at"] is None
    assert view["stop_reason"] == "error"
    assert view["finished_reason"] == "error"


async def test_round_read_local_shape_includes_worked_ms(tmp_path: Path) -> None:
    """本地形状轮读增 worked_ms；running 轮附 segment_started_at。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = PendingReplyStore(db_path)
    record = store.upsert_started("r-worked", "s-round", billable=False, batch_state="no")
    assert record is not None and record.worked_ms == 0
    service = RoundReadService(
        account_id="account-round", db_path=db_path, cloud=None, pending=store
    )

    view = await service.round("s-round", "r-worked")

    assert view["worked_ms"] == 0
    assert view["segment_started_at"] is None

    store.begin_segment("r-worked")
    view = await service.round("s-round", "r-worked")
    assert view["segment_started_at"] is not None  # running 段内附当前段起点

    store.accumulate("r-worked", 65_000)
    store.transition("r-worked", run_state="terminal")
    view = await service.round("s-round", "r-worked")
    assert view["worked_ms"] == 65_000  # 终态定格
    assert view["segment_started_at"] is None


async def test_round_read_carries_terminal_at_only_after_terminal(tmp_path: Path) -> None:
    """结束时间取同 reply 本地终态事实（§8.17.1）：非终态为 None，终态为带时区 ISO8601。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = PendingReplyStore(db_path)
    store.upsert_started("r-end", "s-round", billable=False, batch_state="no")
    service = RoundReadService(
        account_id="account-round", db_path=db_path, cloud=None, pending=store
    )

    running = await service.round("s-round", "r-end")
    assert running["terminal_at"] is None  # 进行中不得伪造结束时间

    store.transition("r-end", run_state="terminal", close_finished_reason="completed")
    terminal = await service.round("s-round", "r-end")
    assert terminal["terminal_at"] is not None
    moment = datetime.fromisoformat(str(terminal["terminal_at"]))
    assert moment.tzinfo is not None  # 带时区 ISO8601（§8.17.3）


async def test_round_read_rereads_terminal_after_cloud_wait(tmp_path: Path) -> None:
    """云端轮读期间终态落库：返回形状必须带最新终态事实（不得回退为旧快照）。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = PendingReplyStore(db_path)
    store.upsert_started("r-race", "s-race", billable=True, batch_state="yes")

    class RacingCloud(RecordingCloud):
        async def get_round(self, reply_id: str) -> dict:
            store.transition(
                reply_id, run_state="terminal", close_finished_reason="completed",
            )
            return await super().get_round(reply_id)

    service = RoundReadService(
        account_id="account-round", db_path=db_path,
        cloud=RacingCloud(status="closed"), pending=store,
    )
    view = await service.round("s-race", "r-race")
    assert view["run_state"] == "terminal"
    assert view["terminal_at"] is not None


class _RejectingWaitCloud(ScriptedPrecheckCloud):
    """第二次预检时把本地轮改成 admission_rejected（模拟他方并发收口）并记录封账。"""

    def __init__(
        self, responses: list[httpx.Response], on_second: Any,
        close_outcomes: list[Any] | None = None,
    ) -> None:
        super().__init__(responses)
        self._on_second = on_second
        self._calls = 0
        self.close_calls: list[tuple[str, str, str | None]] = []
        self._close_outcomes = list(close_outcomes or [])

    async def precheck(
        self, reply_id: str, session_id: str, space_id: str, model_id: str
    ) -> httpx.Response | None:
        self._calls += 1
        if self._calls == 2:
            self._on_second()
        return await super().precheck(reply_id, session_id, space_id, model_id)

    async def close(
        self, reply_id: str, finished_reason: str, stop_reason: str | None = None
    ) -> httpx.Response:
        self.close_calls.append((reply_id, finished_reason, stop_reason))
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


@pytest.mark.parametrize("first_close_failure", [503, RuntimeError("close down")])
async def test_capacity_acceptance_after_local_reject_persists_close_intent(
    store: PendingReplyStore, db: Path, monkeypatch: pytest.MonkeyPatch,
    first_close_failure: Any,
) -> None:
    """预检已接受而本地已拒绝：经 outbox 持久关闭意图，失败退避、2xx 才 ack。"""
    monkeypatch.setattr(capacity_wait, "CAPACITY_WAIT_LIMIT", 5)
    monkeypatch.setattr(capacity_wait, "CAPACITY_WAIT_INITIAL", 0.01)
    monkeypatch.setattr(capacity_wait, "CAPACITY_WAIT_MAX", 0.01)

    def reject_local() -> None:
        store.transition(
            "reply-mid", run_state=RunState.ADMISSION_REJECTED,
            admission_status="rejected", rejection_code="BILLING_CONCURRENCY_LIMIT",
            stop_reason="BILLING_CONCURRENCY_LIMIT", batch_state=BatchState.NO,
        )

    billing = _RejectingWaitCloud(
        [CAPACITY_429, ACCEPTED], reject_local, [first_close_failure, 200],
    )
    coordinator = RoundCloseCoordinator(store, db_path=db, cloud=billing)
    rig = MiddlewareRig(billing, store, db, [TEXT, REPLY_END_OK], coordinator=coordinator)
    with pytest.raises(BillingStopError) as stopped:
        await rig.run()
    assert stopped.value.code == "BILLING_CONCURRENCY_LIMIT"
    assert len(billing.precheck_calls) == 2
    assert billing.close_calls == []  # 容量等待不得直接 close
    assert rig.released == ["REPLY_START"]
    record = store.get("reply-mid")
    assert record is not None
    assert record.run_state == "admission_rejected"
    assert record.rejection_code == "BILLING_CONCURRENCY_LIMIT"
    assert record.stop_reason == "BILLING_CONCURRENCY_LIMIT"
    assert record.batch_state == "yes"  # 明确 accepted：标明真实云批次存在
    version_after_release = record.local_version
    rows = _outbox_rows(db, "reply-mid")
    assert [(status, attempts) for status, attempts, _ in rows] == [("pending", 0)]
    payload = json.loads(rows[0][2])
    assert (payload["finished_reason"], payload["stop_reason"]) == ("interrupted", None)

    # 重复释放幂等：不重复入列、不递增本地版本
    coordinator.release_orphan_batch("reply-mid")
    assert store.get("reply-mid").local_version == version_after_release  # type: ignore[union-attr]
    assert len(_outbox_rows(db, "reply-mid")) == 1

    # 首次投递失败（5xx/异常）：仍 pending 退避，本地终态不变
    worker = SettleOutboxWorker(db, store, billing, close=coordinator)
    await worker.run_once()
    assert billing.close_calls == [("reply-mid", "interrupted", None)]
    rows = _outbox_rows(db, "reply-mid")
    assert [(status, attempts) for status, attempts, _ in rows] == [("pending", 1)]
    record = store.get("reply-mid")
    assert record is not None and record.committed_at is None
    assert record.run_state == "admission_rejected"

    # 退避到期后重投 2xx：ack + committed_at，本地终态不逆转
    with sqlite3.connect(db) as conn:
        conn.execute(
            "UPDATE business_settle_outbox SET next_attempt_at=? WHERE reply_id=?",
            ((datetime.now(UTC) - timedelta(seconds=1)).isoformat(), "reply-mid"),
        )
    await worker.run_once()
    assert billing.close_calls == [
        ("reply-mid", "interrupted", None), ("reply-mid", "interrupted", None),
    ]
    rows = _outbox_rows(db, "reply-mid")
    assert [(status, attempts) for status, attempts, _ in rows] == [("acked", 1)]
    record = store.get("reply-mid")
    assert record is not None
    assert record.committed_at is not None
    assert record.run_state == "admission_rejected"
    assert record.rejection_code == "BILLING_CONCURRENCY_LIMIT"


async def test_capacity_wait_skips_next_precheck_after_local_terminal_during_sleep(
    store: PendingReplyStore, db: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """waiting_admission 睡眠期间本地已终态：不得再发起新的云端预检。"""
    monkeypatch.setattr(capacity_wait, "CAPACITY_WAIT_LIMIT", 0.2)
    monkeypatch.setattr(capacity_wait, "CAPACITY_WAIT_INITIAL", 0.05)
    monkeypatch.setattr(capacity_wait, "CAPACITY_WAIT_MAX", 0.05)

    class _ClosingWaitCloud(ScriptedPrecheckCloud):
        def __init__(self) -> None:
            super().__init__([CAPACITY_429] * 10)
            self._calls = 0

        async def precheck(
            self, reply_id: str, session_id: str, space_id: str, model_id: str
        ) -> httpx.Response | None:
            self._calls += 1
            if self._calls == 2:  # await_capacity 的首次预检：安排睡眠期间本地终态
                asyncio.get_running_loop().create_task(self._close_local())
            return await super().precheck(reply_id, session_id, space_id, model_id)

        async def _close_local(self) -> None:
            await asyncio.sleep(0.01)
            store.transition("reply-mid", run_state=RunState.TERMINAL)

        async def close(
            self, reply_id: str, finished_reason: str, stop_reason: str | None = None
        ) -> httpx.Response:
            raise AssertionError("不得直接 close")

    billing = _ClosingWaitCloud()
    rig = MiddlewareRig(billing, store, db, [TEXT, REPLY_END_OK])
    with pytest.raises(BillingStopError):
        await rig.run()
    assert len(billing.precheck_calls) == 2  # 初始预检＋容量等待首检；睡眠后不再预检
    record = store.get("reply-mid")
    assert record is not None and record.run_state == "terminal"


class _AcceptThenLocalRejectCloud(PrecheckCloud):
    """准入首次预检即 accepted，但回执到达前本地已被他方拒绝。"""

    def __init__(self, store: PendingReplyStore) -> None:
        super().__init__(ACCEPTED)
        self._store = store
        self.close_calls: list[str] = []

    async def precheck(
        self, reply_id: str, session_id: str, space_id: str, model_id: str
    ) -> httpx.Response | None:
        self._store.transition(
            reply_id, run_state=RunState.ADMISSION_REJECTED,
            admission_status="rejected", rejection_code="BILLING_CONCURRENCY_LIMIT",
            stop_reason="BILLING_CONCURRENCY_LIMIT", batch_state=BatchState.NO,
        )
        return await super().precheck(reply_id, session_id, space_id, model_id)

    async def close(
        self, reply_id: str, finished_reason: str, stop_reason: str | None = None
    ) -> httpx.Response:
        self.close_calls.append(reply_id)
        return httpx.Response(200, json={})


async def test_admission_acceptance_after_local_reject_persists_close_intent(
    store: PendingReplyStore, db: Path,
) -> None:
    """准入预检 accepted 而本地已拒绝：同样只持久关闭意图，不覆盖拒绝态。"""
    billing = _AcceptThenLocalRejectCloud(store)
    coordinator = RoundCloseCoordinator(store, db_path=db, cloud=billing)
    rig = MiddlewareRig(billing, store, db, [TEXT, REPLY_END_OK], coordinator=coordinator)
    with pytest.raises(BillingStopError) as stopped:
        await rig.run()
    assert stopped.value.code == "BILLING_CONCURRENCY_LIMIT"
    assert billing.close_calls == []
    assert rig.released == ["REPLY_START"]
    record = store.get("reply-mid")
    assert record is not None
    assert record.run_state == "admission_rejected"
    assert record.rejection_code == "BILLING_CONCURRENCY_LIMIT"
    assert record.batch_state == "yes"
    rows = _outbox_rows(db, "reply-mid")
    assert [(status, attempts) for status, attempts, _ in rows] == [("pending", 0)]


async def test_interrupted_waiting_admission_round_records_terminal_at(
    store: PendingReplyStore, db: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """等待名额中被打断（D6）：显式容量拒绝落 batch_state=no，打断收口写 terminal_at。

    云端明确 429 拒绝容量时未建批；旧实现 batch_state 停留在 unknown，
    打断时轮读 404 使 coordinator 只写 close_intent、永不 terminal——快照与轮读
    缺 terminal_at，界面只能显示「结束时间未记录」。
    """
    monkeypatch.setattr(capacity_wait, "CAPACITY_WAIT_LIMIT", 30.0)
    monkeypatch.setattr(capacity_wait, "CAPACITY_WAIT_INITIAL", 0.05)
    monkeypatch.setattr(capacity_wait, "CAPACITY_WAIT_MAX", 0.05)
    billing = ScriptedPrecheckCloud([CAPACITY_429] * 100)
    coordinator = RoundCloseCoordinator(store, db_path=db, cloud=NotFoundCloud())
    rig = MiddlewareRig(billing, store, db, [TEXT, REPLY_END_OK], coordinator=coordinator)
    task = asyncio.create_task(rig.run())
    try:
        record = None
        for _ in range(300):
            record = store.get("reply-mid")
            if (
                record is not None
                and record.run_state == RunState.WAITING_ADMISSION
                and record.batch_state == BatchState.NO
            ):
                break
            await asyncio.sleep(0.01)
        assert record is not None
        assert record.run_state == RunState.WAITING_ADMISSION
        assert record.batch_state == BatchState.NO  # 显式拒绝：云端未建批

        view = await close_interrupted_round(store, coordinator, SESSION)
        assert view is not None
        closed = store.get("reply-mid")
        assert closed is not None
        assert closed.run_state == "terminal"
        assert closed.close_finished_reason == "interrupted"
        assert closed.terminal_at is not None  # 结束时间唯一来源
        with sqlite3.connect(db) as conn:
            rows = conn.execute(
                "SELECT 1 FROM business_settle_outbox WHERE reply_id='reply-mid'"
            ).fetchall()
        assert rows == []  # 无云端批次：不产生财务 close 意图
        read = await RoundReadService(
            account_id="account-round", db_path=db, cloud=NotFoundCloud(), pending=store
        ).round(SESSION, "reply-mid")
        assert read["terminal_at"] == closed.terminal_at
        assert read["status"] == "nonbillable"
    finally:
        task.cancel()
        with contextlib.suppress(BaseException):
            await task


async def test_snapshot_batch_no_round_keeps_terminal_at(tmp_path: Path) -> None:
    """终结的显式拒绝无批轮：轮读与快照均带 terminal_at（不以页面时间代填）。"""
    from tests.support.schema import create_platform_schema
    from uwork_kernel.turn.monitor import monitor_view

    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    pending = PendingReplyStore(db_path)
    pending.upsert_started(
        "reply-nobatch", SESSION, space_id=SPACE, model_id=MODEL,
        billable=True, batch_state=BatchState.NO, admission_status="in_progress",
    )
    pending.transition("reply-nobatch", run_state=RunState.WAITING_ADMISSION)
    pending.transition(
        "reply-nobatch", run_state=RunState.TERMINAL,
        close_finished_reason="interrupted", stop_reason=None,
    )
    record = pending.get("reply-nobatch")
    assert record is not None and record.terminal_at is not None
    view = monitor_view(record)
    assert view["terminal_at"] == record.terminal_at
    assert view["run_state"] == "terminal"


# ---------------------------------------------------------------------------
# 复审阻断 2：预检事实边界（429 只证明当次未建批；在途/未决不当 no）
# ---------------------------------------------------------------------------


async def test_capacity_wait_inflight_recheck_restores_unknown_and_interrupt_keeps_pending(
    store: PendingReplyStore, db: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """开始新预检前恢复 unknown/在途：在途请求期间打断不得按 no-batch 本地收口。"""
    monkeypatch.setattr(capacity_wait, "CAPACITY_WAIT_LIMIT", 5.0)
    monkeypatch.setattr(capacity_wait, "CAPACITY_WAIT_INITIAL", 0.01)
    monkeypatch.setattr(capacity_wait, "CAPACITY_WAIT_MAX", 0.01)
    started = asyncio.Event()
    release = asyncio.Event()

    class _BlockingRecheckCloud(ScriptedPrecheckCloud):
        def __init__(self) -> None:
            super().__init__([CAPACITY_429, None])
            self._calls = 0

        async def precheck(
            self, reply_id: str, session_id: str, space_id: str, model_id: str
        ) -> httpx.Response | None:
            self.precheck_calls.append({
                "reply_id": reply_id, "session_id": session_id,
                "space_id": space_id, "model_id": model_id,
            })
            self._calls += 1
            if self._calls == 1:
                return CAPACITY_429
            started.set()
            await release.wait()
            return None

    billing = _BlockingRecheckCloud()
    coordinator = RoundCloseCoordinator(store, db_path=db, cloud=NotFoundCloud())
    rig = MiddlewareRig(billing, store, db, [TEXT, REPLY_END_OK], coordinator=coordinator)
    task = asyncio.create_task(rig.run())
    try:
        await asyncio.wait_for(started.wait(), timeout=5)
        record = store.get("reply-mid")
        assert record is not None
        assert record.run_state == RunState.WAITING_ADMISSION
        assert record.batch_state == BatchState.UNKNOWN  # 在途请求：不得沿用 no
        view = await close_interrupted_round(store, coordinator, SESSION)
        assert view is not None
        latest = store.get("reply-mid")
        assert latest is not None
        assert latest.run_state == RunState.WAITING_ADMISSION  # 未知+404：R-15 保留待核对
        assert latest.close_intent == "pending_close"
        assert latest.close_finished_reason == "interrupted"
        with sqlite3.connect(db) as conn:
            rows = conn.execute(
                "SELECT 1 FROM business_settle_outbox WHERE reply_id='reply-mid'"
            ).fetchall()
        assert rows == []
    finally:
        release.set()
        with contextlib.suppress(BaseException):
            await task


async def test_capacity_wait_unknown_recheck_keeps_unknown_not_no_batch(
    store: PendingReplyStore, db: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """再次预检未知（网络/5xx）：保持 unknown/admission unknown，不得回落 no-batch。"""
    monkeypatch.setattr(capacity_wait, "CAPACITY_WAIT_LIMIT", 5.0)
    monkeypatch.setattr(capacity_wait, "CAPACITY_WAIT_INITIAL", 0.01)
    monkeypatch.setattr(capacity_wait, "CAPACITY_WAIT_MAX", 0.01)
    billing = ScriptedPrecheckCloud([CAPACITY_429, None])
    coordinator = RoundCloseCoordinator(store, db_path=db, cloud=NotFoundCloud())
    rig = MiddlewareRig(billing, store, db, [TEXT, REPLY_END_OK], coordinator=coordinator)
    with pytest.raises(BillingStopError):
        await rig.run()
    record = store.get("reply-mid")
    assert record is not None
    assert record.batch_state == BatchState.UNKNOWN
    assert record.admission_status == "unknown"
    assert record.run_state == RunState.RUNNING
    # 未决不按 no-batch 本地收口：打断遇 404 保留 close_intent 待核对
    await close_interrupted_round(store, coordinator, SESSION)
    latest = store.get("reply-mid")
    assert latest is not None
    assert latest.run_state == RunState.RUNNING
    assert latest.close_intent == "pending_close"
    with sqlite3.connect(db) as conn:
        rows = conn.execute(
            "SELECT 1 FROM business_settle_outbox WHERE reply_id='reply-mid'"
        ).fetchall()
    assert rows == []


@pytest.mark.parametrize("responses", [[ACCEPTED], [CAPACITY_429, ACCEPTED]])
async def test_accepted_conditional_write_race_releases_orphan_batch(
    store: PendingReplyStore, db: Path, monkeypatch: pytest.MonkeyPatch,
    responses: list[httpx.Response],
) -> None:
    """accepted 决定条件写错失且本地已收口：已知批次交 release_orphan_batch，单 outbox。"""
    monkeypatch.setattr(capacity_wait, "CAPACITY_WAIT_LIMIT", 5.0)
    monkeypatch.setattr(capacity_wait, "CAPACITY_WAIT_INITIAL", 0.01)
    monkeypatch.setattr(capacity_wait, "CAPACITY_WAIT_MAX", 0.01)

    class _RaceStore(PendingReplyStore):
        def __init__(self, db_path: Path) -> None:
            super().__init__(db_path)
            self._raced = False

        def transition(self, reply_id: str, **kwargs: Any) -> Any:
            if kwargs.get("batch_state") == BatchState.YES and not self._raced:
                self._raced = True
                super().transition(
                    reply_id, run_state=RunState.TERMINAL,
                    close_finished_reason="interrupted", stop_reason=None,
                )
            return super().transition(reply_id, **kwargs)

    race_store = _RaceStore(db)
    billing = ScriptedPrecheckCloud(responses)
    coordinator = RoundCloseCoordinator(race_store, db_path=db, cloud=NotFoundCloud())
    rig = MiddlewareRig(
        billing, race_store, db, [TEXT, REPLY_END_OK], coordinator=coordinator,
    )
    with pytest.raises(BillingStopError):
        await rig.run()
    record = race_store.get("reply-mid")
    assert record is not None
    assert record.run_state == RunState.TERMINAL
    assert record.close_finished_reason == "interrupted"
    assert record.batch_state == BatchState.YES
    with sqlite3.connect(db) as conn:
        rows = conn.execute(
            "SELECT status, attempt_count FROM business_settle_outbox WHERE reply_id='reply-mid'"
        ).fetchall()
    assert rows == [("pending", 0)]


async def test_terminal_admission_reject_drains_inbox_before_gate_and_blocks_wake(
    store: PendingReplyStore, db: Path
) -> None:
    """准入拒绝发生在收件箱消费之后（无孤儿唤醒），终态额度拒绝熔断后台唤醒。"""
    from uwork_kernel.platform.wake_bus import WakePolicyMessageBus

    bus = WakePolicyMessageBus()
    await bus.queue_push(MessageBusKeys.inbox(SESSION), {"hint": "team-message"})
    billing = PrecheckCloud(REJECTED)
    rig = MiddlewareRig(
        billing, store, db, [TEXT, REPLY_END_OK], wake_gate=bus.wake_gate, bus=bus,
    )
    with pytest.raises(BillingStopError):
        await rig.run()
    assert await bus.queue_read(MessageBusKeys.inbox(SESSION)) == []
    assert bus.wake_gate.is_blocked(SESSION)


async def test_interactive_send_unblocks_session_wake_gate(
    store: PendingReplyStore, db: Path
) -> None:
    from uwork_kernel.platform.wake_bus import WakePolicyMessageBus

    bus = WakePolicyMessageBus()
    bus.wake_gate.block(SESSION)
    rig = MiddlewareRig(
        PrecheckCloud(ACCEPTED), store, db, [TEXT, REPLY_END_OK],
        inputs=[MsgLike("cmid-unblock")], wake_gate=bus.wake_gate, bus=bus,
    )
    await rig.run()
    assert not bus.wake_gate.is_blocked(SESSION)


async def test_team_session_precheck_carries_concurrency_group(
    store: PendingReplyStore, db: Path
) -> None:
    async def team_group_of(_session_id: str) -> str | None:
        return "team-123"

    billing = PrecheckCloud(ACCEPTED)
    rig = MiddlewareRig(
        billing, store, db, [TEXT, REPLY_END_OK], team_group_of=team_group_of,
    )
    await rig.run()
    assert billing.precheck_calls == [{
        "reply_id": "reply-mid", "session_id": SESSION,
        "space_id": SPACE, "model_id": MODEL, "concurrency_group": "team-123",
    }]


async def test_recovery_precheck_carries_team_concurrency_group() -> None:
    from uwork_kernel.turn.auxiliary import precheck_round

    class _Cloud:
        def __init__(self) -> None:
            self.kwargs: dict[str, Any] = {}

        async def precheck(
            self, reply_id: str, session_id: str, space_id: str, model_id: str, **kwargs: Any
        ) -> httpx.Response:
            self.kwargs = kwargs
            return httpx.Response(200, json={})

    class _Official:
        async def team_group_of(self, session_id: str) -> str:
            return f"team-{session_id}"

    record = SimpleNamespace(
        round_kind="chat", reply_id="r-team", session_id="s-team",
        space_id="sp-1", model_id="m-1",
    )
    cloud = _Cloud()
    await precheck_round(cloud, record, _Official())
    assert cloud.kwargs == {"concurrency_group": "team-s-team"}
