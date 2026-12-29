"""HITL 原子 resume、轮读聚合与官方状态探针判据（聊天窗口重设计 Task 6；设计 §10/§12）。

红测先行（计划 Step 1/2；实现落地后全绿）：

- 子集合法（对齐官方部分确认）：部分 ASKING 集合即受理且只构造已决定 call；
  decisions ⊄ ASKING（多余 id）或 digest 不符＝权限域 permission_conflict。
- 准入域分流（§10 登记）：云端 401→credential_invalid、云端轮终态→
  round_terminal、网络不可达×2→admission_unknown、429→waiting_admission。
- 扩充：整包成功（/chat/ 恰一次＋cloud transition 恰一次＋本地 resumed）、
  官方 409 重读持久状态、官方 interrupted 证据。
- 轮读三态（设计 §12.1）：nonbillable/admission_rejected 本地形状、batch yes
  云端映射、unknown/404 syncing（R-15：404 不改判 nonbillable）。
- asking_of 官方状态探针守护（Task 4 P2-4 移交收口）：官方
  awaiting_permission / awaiting_external_result 两态经真实探针与恢复扫描
  均不得误判为 idle→error。

测试替身在本文件内定义具体行为；生产代码不依赖它们（计划 §2.4）。
"""

from __future__ import annotations

import asyncio
import hashlib
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from agentscope.message import Msg, TextBlock, ToolCallBlock

from tests.support.schema import create_platform_schema
from uwork_kernel.hitl.answer_rules import AskUserAnswerInput, AskUserCallAnswers
from uwork_kernel.hitl.confirm import (
    CHAT_ADMISSION_UNKNOWN,
    CHAT_CREDENTIAL_INVALID,
    CHAT_PERMISSION_CONFLICT,
    CHAT_ROUND_TERMINAL,
    AnswerCommand,
    ChatHitlService,
    HitlResumeResult,
    HitlSessionLocks,
    PermissionDecisionInput,
    request_digest_of,
)
from uwork_kernel.transport.client import OfficialClientError
from uwork_kernel.turn.contract import RunState
from uwork_kernel.turn.ledger import (
    CloudCredentialInvalid,
    CloudRoundUnavailable,
    RoundBilling,
)
from uwork_kernel.turn.read import RoundReadService
from uwork_kernel.turn.recovery import OfficialRuntimeProbe, RoundRecoveryService
from uwork_kernel.turn.round import RoundCloseCoordinator
from uwork_kernel.turn.store import PendingReplyStore

SESSION = "s-1"
AGENT = "a-1"
REPLY = "r-1"
ACCOUNT = "qz4m2xk7ab3c"
EXPIRES = (datetime.now(UTC) + timedelta(hours=1)).isoformat()
RAW_INPUTS = {"call-1": '{"path": "/tmp/a.txt"}', "call-2": '{"path": "/tmp/b.txt"}'}


def _digest(tool_call_id: str) -> str:
    return request_digest_of(RAW_INPUTS[tool_call_id])


def _decisions(
    ids: list[str], *, confirmed: bool = True, digest_override: str | None = None
) -> list[PermissionDecisionInput]:
    return [
        PermissionDecisionInput(
            tool_call_id=tool_call_id,
            request_digest=digest_override or _digest(tool_call_id),
            confirmed=confirmed,
        )
        for tool_call_id in ids
    ]


class OfficialHistoryStub:
    """官方 status/history/send_chat 替身：会话状态＋reply 级工具快照。

    ``asking``／``finished`` 均为 tool_call_id → 原始 input 字符串；finished
    值为证据结果（"denied"＝call finished＋result denied，其余＝call
    allowed＋result success）。``reply_finished`` 模拟官方持久 finished_reason。
    """

    def __init__(
        self,
        status: str,
        asking: dict[str, str],
        finished: dict[str, str] | None = None,
        *,
        reply_id: str = REPLY,
        reply_finished: str | None = None,
        send_status: int = 200,
    ) -> None:
        self.current_status = status  # 与 status() 方法名解耦
        self.asking = asking
        self.finished = finished or {}
        self.reply_id = reply_id
        self.reply_finished = reply_finished
        self.send_status = send_status
        self.chat_calls: list[dict] = []

    def _messages(self) -> list[dict]:
        blocks: list[dict] = []
        for call_id, raw in self.asking.items():
            blocks.append(
                {"type": "tool_call", "id": call_id, "name": "demo", "input": raw,
                 "state": "asking"}
            )
        for call_id, evidence in self.finished.items():
            call_state = "finished" if evidence == "denied" else "allowed"
            blocks.append(
                {"type": "tool_call", "id": call_id, "name": "demo",
                 "input": RAW_INPUTS.get(call_id, "{}"), "state": call_state}
            )
            blocks.append(
                {"type": "tool_result", "id": call_id, "name": "demo", "output": "x",
                 "state": evidence}
            )
        message: dict[str, Any] = {
            "id": self.reply_id, "role": "assistant", "content": blocks,
        }
        if self.reply_finished is not None:
            message["finished_reason"] = self.reply_finished
        return [message]

    async def status(self, agent_id: str, session_id: str) -> dict[str, str]:
        return {"session_id": session_id, "status": self.current_status}

    async def history(
        self, agent_id: str, session_id: str, *, before: str | None = None,
        limit: int = 200,
    ) -> dict[str, Any]:
        return {"messages": self._messages(), "has_more": False, "event_cursor": None}

    async def send_chat(
        self, agent_id: str, session_id: str, message: dict[str, Any]
    ) -> dict[str, Any]:
        self.chat_calls.append(message)
        if self.send_status != 200:
            raise OfficialClientError(
                f"官方调用返回 {self.send_status}", status_code=self.send_status
            )
        return {"status": "started", "session_id": session_id}


class RecordingCloud:
    """云端轮端点替身：transition 记录进 calls，轮读按 read_mode 应答。"""

    def __init__(
        self,
        round_body: dict[str, Any] | None = None,
        *,
        transition_error: Exception | None = None,
        read_mode: str = "reachable",
    ) -> None:
        self.round_body = round_body or {
            "status": "open", "execution_state": "awaiting_permission",
            "state_version": 3,
        }
        self.transition_error = transition_error
        self.read_mode = read_mode
        self.calls: list[dict] = []
        self.reads: list[str] = []

    async def get_round(self, reply_id: str) -> dict[str, Any] | None:
        self.reads.append(reply_id)
        if self.read_mode == "unreachable":
            return None
        if self.read_mode == "not_found":
            raise CloudRoundUnavailable(f"云端轮读取 HTTP 404：{reply_id}")
        if self.read_mode == "credential_invalid":
            raise CloudCredentialInvalid(f"云端轮读取 HTTP 401：{reply_id}")
        return dict(self.round_body)

    async def transition_execution(
        self, reply_id: str, state: str, expected_state_version: int
    ) -> dict[str, Any]:
        self.calls.append({
            "reply_id": reply_id,
            "state": state,
            "expected_state_version": expected_state_version,
        })
        if self.transition_error is not None:
            raise self.transition_error
        return {"execution_state": state, "state_version": expected_state_version + 1}


class RecordingClose:
    """coordinator 替身：记录 mark_terminal 关键字参数。"""

    def __init__(self) -> None:
        self.calls: list[dict] = []

    async def mark_terminal(self, **kwargs: object) -> dict:
        self.calls.append(kwargs)
        return kwargs


def _prepare(
    db_path: Path,
    reply_id: str = REPLY,
    *,
    billable: bool = True,
    batch_state: str = "yes",
    awaiting: bool = True,
) -> PendingReplyStore:
    store = PendingReplyStore(db_path)
    store.upsert_started(
        reply_id=reply_id, session_id=SESSION, space_id="sp-1", model_id="m-1",
        billable=billable,
        batch_state=batch_state,
        admission_status="accepted" if batch_state == "yes" else "in_progress",
        expires_at=EXPIRES,
    )
    if awaiting:
        store.transition(reply_id, run_state=RunState.AWAITING_PERMISSION)
    return store


def _service(
    official: OfficialHistoryStub,
    cloud: RecordingCloud,
    close: RecordingClose,
    store: PendingReplyStore | None = None,
) -> ChatHitlService:
    return ChatHitlService(
        official=official, cloud=cloud, close=close, store=store, locks=HitlSessionLocks()
    )


# ---------------------------------------------------------------------------
# 云端轮读边界（D1：401 与网络不可达分属不同语义）
# ---------------------------------------------------------------------------


async def test_get_round_401_raises_credential_invalid() -> None:
    """云端轮读 401：凭证失效抛 CloudCredentialInvalid，不折叠成不可达 None。"""
    from uwork_kernel.platform.runtime_auth import RuntimeAuthState

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"code": "UNAUTHORIZED"})

    billing = RoundBilling(
        "http://cloud.test",
        transport=httpx.MockTransport(handler),
        auth_state=RuntimeAuthState(login_token="t"),
    )
    with pytest.raises(CloudCredentialInvalid):
        await billing.get_round("r1")


# ---------------------------------------------------------------------------
# resume 子集校验与准入域分流（D1/D2/D3；§10 登记域集）
# ---------------------------------------------------------------------------


async def test_resume_subset_of_asking_is_accepted(tmp_path: Path) -> None:
    """部分 ASKING 子集：官方只拒多余 id；只构造已决定 call，其余留待再挂起。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path)
    official = OfficialHistoryStub(
        "awaiting_permission",
        {"call-1": RAW_INPUTS["call-1"], "call-2": RAW_INPUTS["call-2"]},
    )
    service = _service(official, RecordingCloud(), RecordingClose(), store)

    result = await service.resume(SESSION, AGENT, REPLY, _decisions(["call-1"]))

    assert result.status == "dispatched"
    assert len(official.chat_calls) == 1
    event = official.chat_calls[0]
    assert [item["tool_call"]["id"] for item in event["confirm_results"]] == ["call-1"]


async def test_resume_passes_selected_rules_to_confirm_result(tmp_path: Path) -> None:
    """决定携 rules：「总是允许」经官方 ConfirmResult.rules 通道透传，不二次校验。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path)
    official = OfficialHistoryStub("awaiting_permission", {"call-1": RAW_INPUTS["call-1"]})
    service = _service(official, RecordingCloud(), RecordingClose(), store)
    rule = {
        "tool_name": "demo", "rule_content": None,
        "behavior": "allow", "source": "userSettings",
    }
    decisions = [PermissionDecisionInput(
        tool_call_id="call-1", request_digest=_digest("call-1"),
        confirmed=True, rules=[rule],
    )]

    result = await service.resume(SESSION, AGENT, REPLY, decisions)

    assert result.status == "dispatched"
    event = official.chat_calls[0]
    assert event["confirm_results"][0]["rules"] == [rule]


async def test_resume_extra_id_is_permission_conflict(tmp_path: Path) -> None:
    """decisions 含不在 ASKING 的 id：权限域拒绝，零副作用（官方 extra_ids 同款语义）。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    _prepare(db_path)
    official = OfficialHistoryStub("awaiting_permission", {"call-1": RAW_INPUTS["call-1"]})
    cloud = RecordingCloud()
    service = _service(official, cloud, RecordingClose())

    decisions = _decisions(["call-1"]) + [
        PermissionDecisionInput(
            tool_call_id="call-9", request_digest="digest-9", confirmed=True,
        )
    ]
    result = await service.resume(SESSION, AGENT, REPLY, decisions)

    assert result.status == "permission_conflict"
    assert result.code == CHAT_PERMISSION_CONFLICT
    assert official.chat_calls == [] and cloud.calls == []


async def test_resume_credential_invalid_is_own_domain(tmp_path: Path) -> None:
    """云端轮读 401：认证域 credential_invalid，不折叠成不可达/权限冲突。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path)
    official = OfficialHistoryStub("awaiting_permission", {"call-1": RAW_INPUTS["call-1"]})
    cloud = RecordingCloud(read_mode="credential_invalid")
    service = _service(official, cloud, RecordingClose(), store)

    result = await service.resume(SESSION, AGENT, REPLY, _decisions(["call-1"]))

    assert result.status == "credential_invalid"
    assert result.code == CHAT_CREDENTIAL_INVALID
    assert service.official.chat_calls == []


async def test_resume_cloud_terminal_is_round_terminal(tmp_path: Path) -> None:
    """云端轮已终态：生命周期域 round_terminal，不重开、不下发决定。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path)
    official = OfficialHistoryStub("awaiting_permission", {"call-1": RAW_INPUTS["call-1"]})
    cloud = RecordingCloud(round_body={
        "status": "closed", "execution_state": "terminal", "state_version": 4,
    })
    service = _service(official, cloud, RecordingClose(), store)

    result = await service.resume(SESSION, AGENT, REPLY, _decisions(["call-1"]))

    assert result.status == "round_terminal"
    assert result.code == CHAT_ROUND_TERMINAL
    assert service.official.chat_calls == []
    assert cloud.calls == []


async def test_resume_terminal_discovered_on_reread_is_round_terminal(tmp_path: Path) -> None:
    """CAS 失败后重读见云端已终态：round_terminal，不再误报不可获取/权限冲突。"""
    from uwork_kernel.turn.ledger import CloudRoundUnreachable

    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path)
    official = OfficialHistoryStub("awaiting_permission", {"call-1": RAW_INPUTS["call-1"]})

    class _RaceTerminalCloud(RecordingCloud):
        async def get_round(self, reply_id: str) -> dict[str, Any] | None:
            self.reads.append(reply_id)
            if len(self.reads) == 1:
                return dict(self.round_body)
            return {"status": "open", "execution_state": "terminal", "state_version": 5}

    conflict = CloudRoundUnreachable("execution-state HTTP 409")
    conflict.status_code = 409
    cloud = _RaceTerminalCloud(transition_error=conflict)
    service = _service(official, cloud, RecordingClose(), store)

    result = await service.resume(SESSION, AGENT, REPLY, _decisions(["call-1"]))

    assert result.status == "round_terminal"
    assert service.official.chat_calls == []


# ---------------------------------------------------------------------------
# 非 awaiting 判重（计划 Step 1 原文形状）
# ---------------------------------------------------------------------------


async def test_resume_after_applied_returns_existing_state_without_repost(tmp_path: Path) -> None:
    """非 awaiting＋全证据：already_applied 不重发（计划 Step 1）。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    official = OfficialHistoryStub(
        "idle", {}, finished={"call-1": "denied"},
    )
    service = _service(official, RecordingCloud(), RecordingClose())
    decisions = [PermissionDecisionInput(
        tool_call_id="call-1", request_digest="digest-1", confirmed=False,
    )]

    result = await service.resume("s-1", "a-1", "r-1", decisions)

    assert isinstance(result, HitlResumeResult)
    assert result.status == "already_applied"
    assert service.official.chat_calls == []


# ---------------------------------------------------------------------------
# resume 原子顺序（设计 §10.3）
# ---------------------------------------------------------------------------


async def test_resume_full_tool_set_dispatches_once(tmp_path: Path) -> None:
    """整包成功：/chat/ 恰一次、cloud transition 恰一次、本地落 resumed。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path)
    official = OfficialHistoryStub(
        "awaiting_permission", dict(RAW_INPUTS)
    )
    cloud = RecordingCloud()
    close = RecordingClose()
    service = _service(official, cloud, close, store)

    result = await service.resume(SESSION, AGENT, REPLY, _decisions(list(RAW_INPUTS)))

    assert result.status == "dispatched"
    assert result.reply_id == REPLY
    assert result.cloud_state_version == 4  # transition 回传 version+1
    assert len(official.chat_calls) == 1  # /chat/ 恰一次
    event = official.chat_calls[0]
    assert event["type"] == "USER_CONFIRM_RESULT"  # 官方 EventType 序列化值
    assert event["reply_id"] == REPLY
    assert {item["tool_call"]["id"] for item in event["confirm_results"]} == set(RAW_INPUTS)
    assert all(item["rules"] == [] for item in event["confirm_results"])  # official rules 恒空
    assert all(item["confirmed"] for item in event["confirm_results"])
    assert cloud.calls == [  # transition running 恰一次（读到的版本做 CAS）
        {"reply_id": REPLY, "state": "running", "expected_state_version": 3},
    ]
    record = store.get(REPLY)
    assert record is not None
    assert record.run_state == RunState.RESUMED


async def test_resume_digest_mismatch_is_permission_conflict(tmp_path: Path) -> None:
    """digest 与官方快照不符：权限域拒绝（CHAT_PERMISSION_CONFLICT），零副作用。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    _prepare(db_path)
    official = OfficialHistoryStub("awaiting_permission", dict(RAW_INPUTS))
    cloud = RecordingCloud()
    service = _service(official, cloud, RecordingClose())

    result = await service.resume(
        SESSION, AGENT, REPLY, _decisions(list(RAW_INPUTS), digest_override="deadbeef")
    )

    assert result.status == "permission_conflict"
    assert result.code == "CHAT_PERMISSION_CONFLICT"
    assert official.chat_calls == []
    assert cloud.calls == []
    assert cloud.reads == []


async def test_resume_official_409_rereads_applied_evidence(tmp_path: Path) -> None:
    """/chat/ 409：重读官方持久状态，已 applied → already_applied，不重发。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path)

    class ConflictThenApplied(OfficialHistoryStub):
        async def send_chat(
            self, agent_id: str, session_id: str, message: dict[str, Any]
        ) -> dict[str, Any]:
            self.chat_calls.append(message)
            # 官方实际已应用（工具离开 ASKING＋denied 结果），但响应 409
            self.current_status = "idle"
            self.asking = {}
            self.finished = {"call-1": "denied"}
            raise OfficialClientError("官方调用返回 409", status_code=409)

    official = ConflictThenApplied("awaiting_permission", {"call-1": RAW_INPUTS["call-1"]})
    close = RecordingClose()
    service = _service(official, RecordingCloud(), close, store)

    result = await service.resume(SESSION, AGENT, REPLY, _decisions(["call-1"], confirmed=False))

    assert result.status == "already_applied"
    assert len(official.chat_calls) == 1  # 只发过一次，不重发
    assert close.calls == []  # 无 error 收尾


async def test_resume_official_409_still_asking_reports_pending_validation(tmp_path: Path) -> None:
    """/chat/ unknown（超时）且重读仍 ASKING：dispatched_pending_validation。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path)

    class TimeoutStillAsking(OfficialHistoryStub):
        async def send_chat(
            self, agent_id: str, session_id: str, message: dict[str, Any]
        ) -> dict[str, Any]:
            self.chat_calls.append(message)
            raise OfficialClientError("官方调用超时，结果未知", status_code=502)

    official = TimeoutStillAsking("awaiting_permission", {"call-1": RAW_INPUTS["call-1"]})
    service = _service(official, RecordingCloud(), RecordingClose(), store)

    result = await service.resume(SESSION, AGENT, REPLY, _decisions(["call-1"]))

    assert result.status == "dispatched_pending_validation"
    assert len(official.chat_calls) == 1


async def test_resume_capacity_429_lands_local_waiting_admission(tmp_path: Path) -> None:
    """云端 429 名额不足：本地 waiting_admission、不调 /chat/、返回 waiting_admission。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path)
    official = OfficialHistoryStub("awaiting_permission", {"call-1": RAW_INPUTS["call-1"]})
    from uwork_kernel.turn.ledger import CloudRoundUnreachable

    transition_error = CloudRoundUnreachable("execution-state HTTP 429")
    transition_error.status_code = 429  # 结构化状态码（billing_round 抛出点同款）
    cloud = RecordingCloud(transition_error=transition_error)
    service = _service(official, cloud, RecordingClose(), store)

    result = await service.resume(SESSION, AGENT, REPLY, _decisions(["call-1"]))

    assert result.status == "waiting_admission"
    assert official.chat_calls == []  # 未调官方 /chat/
    record = store.get(REPLY)
    assert record is not None
    assert record.run_state == RunState.WAITING_ADMISSION


async def test_resume_cloud_unknown_keeps_capacity_untouched(tmp_path: Path) -> None:
    """云端 unknown（重查一次仍不可达）：传输域 admission_unknown，不占容量、不重发。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path)
    official = OfficialHistoryStub("awaiting_permission", {"call-1": RAW_INPUTS["call-1"]})
    cloud = RecordingCloud(read_mode="unreachable")
    service = _service(official, cloud, RecordingClose(), store)

    result = await service.resume(SESSION, AGENT, REPLY, _decisions(["call-1"]))

    assert result.status == "admission_unknown"
    assert result.code == "CHAT_ADMISSION_UNKNOWN"
    assert cloud.reads == [REPLY, REPLY]  # 重查一次后放弃，不新建轮
    assert cloud.calls == []
    assert official.chat_calls == []


async def test_resume_official_interrupted_evidence_reports_interrupted(tmp_path: Path) -> None:
    """官方 interrupted 终态证据：返回 interrupted，不重发。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    _prepare(db_path)
    official = OfficialHistoryStub(
        "idle", {}, finished={"call-1": "denied"}, reply_finished="interrupted",
    )
    service = _service(official, RecordingCloud(), RecordingClose())

    result = await service.resume(SESSION, AGENT, REPLY, _decisions(["call-1"]))

    assert result.status == "interrupted"
    assert service.official.chat_calls == []


async def test_resume_serializes_on_session_lock(tmp_path: Path) -> None:
    """同一会话并发 resume 被 per-session 锁串行（独立于编辑锁注册表）。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    _prepare(db_path)
    official = OfficialHistoryStub("awaiting_permission", {"call-1": RAW_INPUTS["call-1"]})
    _service(official, RecordingCloud(), RecordingClose())
    locks = HitlSessionLocks()

    assert locks.for_session(SESSION) is locks.for_session(SESSION)
    assert locks.for_session(SESSION) is not locks.for_session("s-other")
    in_flight: list[str] = []

    async def _hold() -> None:
        async with locks.for_session(SESSION):
            in_flight.append("held")
            await asyncio.sleep(0.01)

    await asyncio.gather(_hold(), _hold())
    assert in_flight == ["held", "held"]
    assert official.chat_calls == []  # 只验证锁语义，未真正 resume


# ---------------------------------------------------------------------------
# 轮读三态（设计 §12.1）
# ---------------------------------------------------------------------------


async def test_round_read_nonbillable_returns_local_shape(tmp_path: Path) -> None:
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path, billable=False, batch_state="no", awaiting=False)
    service = RoundReadService(
        account_id=ACCOUNT, db_path=db_path, cloud=RecordingCloud(), pending=store
    )

    view = await service.round(SESSION, REPLY)

    assert view["status"] == "nonbillable"
    assert view["version_source"] == "local"
    assert view["state_version"] == store.get(REPLY).local_version  # type: ignore[union-attr]
    assert view["observed_credits"] == "0"
    assert view["precision_summary"] == "unknown"
    assert view["next_poll_after_ms"] is None


async def test_round_read_admission_rejected_returns_local_shape(tmp_path: Path) -> None:
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path, batch_state="no", awaiting=False)
    store.transition(
        REPLY, run_state=RunState.ADMISSION_REJECTED, admission_status="rejected",
        rejection_code="BILLING_INSUFFICIENT_CREDIT", batch_state="no",
    )
    cloud = RecordingCloud()
    service = RoundReadService(
        account_id=ACCOUNT, db_path=db_path, cloud=cloud, pending=store
    )

    view = await service.round(SESSION, REPLY)

    assert view["status"] == "admission_rejected"
    assert view["version_source"] == "local"
    assert cloud.reads == []  # 免计费轮不触云端


async def test_round_read_batch_yes_maps_cloud_round(tmp_path: Path) -> None:
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path, awaiting=False)
    store.transition(REPLY, run_state=RunState.WAITING_ADMISSION)
    cloud = RecordingCloud(round_body={
        "status": "open", "execution_state": "awaiting_permission", "state_version": 7,
        "observed_credits": "1.5", "accrued_credits": "1.5", "settled_credits": "0",
        "platform_covered_credits": "0", "effective_balance": "98.5",
        "effective_quota": None, "precision_summary": "estimated",
        "expires_at": EXPIRES, "next_poll_after_ms": 30000,
    })
    service = RoundReadService(
        account_id=ACCOUNT, db_path=db_path, cloud=cloud, pending=store
    )

    view = await service.round(SESSION, REPLY)

    assert view["status"] == "open"
    assert view["execution_state"] == "awaiting_permission"
    assert view["state_version"] == 7
    assert view["version_source"] == "cloud"
    assert view["observed_credits"] == "1.5"
    assert view["precision_summary"] == "estimated"
    assert view["next_poll_after_ms"] == 30000


async def test_round_read_unknown_and_404_return_syncing(tmp_path: Path) -> None:
    """batch yes 云端不可达与 404 均返回 syncing，不改判 nonbillable（R-15）。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path, awaiting=False)
    for mode in ("unreachable", "not_found"):
        service = RoundReadService(
            account_id=ACCOUNT, db_path=db_path,
            cloud=RecordingCloud(read_mode=mode), pending=store,
        )
        view = await service.round(SESSION, REPLY)
        assert view["status"] == "syncing"
        assert view["version_source"] == "local"


async def test_round_read_rejects_foreign_reply_with_same_form_404(tmp_path: Path) -> None:
    """reply 不存在或 session 不匹配：同形 404，不泄露存在性。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path)
    service = RoundReadService(
        account_id=ACCOUNT, db_path=db_path, cloud=RecordingCloud(), pending=store
    )
    with pytest.raises(LookupError):
        await service.round(SESSION, "reply-unknown")
    with pytest.raises(LookupError):
        await service.round("s-other", REPLY)


# ---------------------------------------------------------------------------
# asking_of 官方状态探针守护（Task 4 P2-4 移交收口；round_recovery）
# ---------------------------------------------------------------------------


class _OfficialServices:
    """官方 SessionService/Storage 形状替身（真实 probe 消费面）。"""

    def __init__(self, status: str | None, messages: list[Msg]) -> None:
        self.status = status
        self.messages = messages

    async def get_session(self, user_id: str, agent_id: str, session_id: str) -> Any:
        return SimpleNamespace(user_id="user-1", agent_id="agent-1")

    async def get_session_status(self, user_id: str, agent_id: str, session_id: str) -> Any:
        return self.status

    async def list_messages(self, user_id: str, session_id: str, limit: int = 50) -> Any:
        return self.messages, False


def _parked_message(reply_id: str, state: str) -> Msg:
    block = ToolCallBlock(id="tool-1", name="demo", input="{}", state=state)
    return Msg(
        name="agent", role="assistant", id=reply_id, content=[TextBlock(type="text", text=""),
                                                              block],
    )


def _probe(services: _OfficialServices) -> OfficialRuntimeProbe:
    app: Any = SimpleNamespace(state=SimpleNamespace(
        session_service=services, storage=services,
        chat_service=SimpleNamespace(interrupt=lambda *_args: None),
    ))
    return OfficialRuntimeProbe(app, "user-1")


@pytest.mark.parametrize(
    ("official_status", "block_state"),
    [("awaiting_permission", "asking"), ("awaiting_external_result", "submitted")],
)
async def test_probe_keeps_official_parked_states_off_idle_error(
    tmp_path: Path, official_status: str, block_state: str,
) -> None:
    """官方两类 awaiting 状态：探针透传、恢复扫描不判 idle→error（P2-4）。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = PendingReplyStore(db_path)
    store.upsert_started(
        reply_id=REPLY, session_id=SESSION, space_id="sp-1", model_id="m-1",
        billable=True, batch_state="yes", admission_status="accepted", expires_at=EXPIRES,
    )
    services = _OfficialServices(official_status, [_parked_message(REPLY, block_state)])
    probe = _probe(services)
    snapshot = await probe.snapshot(REPLY, SESSION)
    assert snapshot.status == official_status
    assert snapshot.finished_reason is None

    cloud = RecordingCloud()
    coordinator = RoundCloseCoordinator(store, db_path=db_path, cloud=cloud)
    recovery = RoundRecoveryService(
        store=store, db_path=db_path, official=probe, cloud=cloud, close=coordinator,
    )
    await recovery.recover_once()
    record = store.get(REPLY)
    assert record is not None
    assert record.run_state != RunState.TERMINAL  # 不误判为 idle→error
    if official_status == "awaiting_permission":
        assert record.run_state == RunState.AWAITING_PERMISSION


def _memory_tail_message() -> Msg:
    return Msg(
        name="memory", role="assistant", id="memory-1",
        content=[TextBlock(type="text", text="memory hint")],
    )


@pytest.mark.parametrize(
    ("block_state", "expect_local_awaiting"),
    [("asking", True), ("submitted", False)],
)
async def test_recovery_keeps_memory_tail_parked_reply_off_idle_error(
    tmp_path: Path, block_state: str, expect_local_awaiting: bool,
) -> None:
    """记忆尾消息致官方 status=idle：reply 实际 parked，恢复不得杀成 error。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = PendingReplyStore(db_path)
    store.upsert_started(
        reply_id=REPLY, session_id=SESSION, space_id="sp-1", model_id="m-1",
        billable=True, batch_state="yes", admission_status="accepted", expires_at=EXPIRES,
    )
    services = _OfficialServices(
        "idle",
        [_parked_message(REPLY, block_state), _memory_tail_message()],
    )
    probe = _probe(services)
    snapshot = await probe.snapshot(REPLY, SESSION)
    assert snapshot.status == "idle"  # 官方只看尾消息（记忆）误判 idle

    cloud = RecordingCloud()
    coordinator = RoundCloseCoordinator(store, db_path=db_path, cloud=cloud)
    recovery = RoundRecoveryService(
        store=store, db_path=db_path, official=probe, cloud=cloud, close=coordinator,
    )
    await recovery.recover_once()
    record = store.get(REPLY)
    assert record is not None
    assert record.run_state != RunState.TERMINAL
    if expect_local_awaiting:
        assert record.run_state == RunState.AWAITING_PERMISSION


def test_request_digest_rule_matches_design() -> None:
    """digest 规则：任何 input 一律 SHA-256(UTF-8 原文) 十六进制，不重新序列化、不回显原文。"""
    raw = '{"path": "/tmp/a.txt"}'
    assert request_digest_of(raw) == hashlib.sha256(raw.encode("utf-8")).hexdigest()
    broken = '{"path": '
    assert request_digest_of(broken) == hashlib.sha256(broken.encode("utf-8")).hexdigest()
    assert "raw:" not in request_digest_of(broken)
    compact = '{"path":"/tmp/a.txt"}'
    assert request_digest_of(raw) != request_digest_of(compact)  # 不重新序列化


# ---------------------------------------------------------------------------
# 五轮反馈：AskUser 问答原子回投（answer；编排同 resume 形制，§10.6）
# ---------------------------------------------------------------------------

_ASK_INPUT = (
    '{"questions": ['
    '{"question": "选哪个方案？", "header": "方案", "context": null,'
    ' "options": [{"label": "A", "description": "方案A"},'
    ' {"label": "B", "description": "方案B"}], "multi_select": false},'
    '{"question": "何时上线？", "header": "时间", "context": null,'
    ' "options": [{"label": "本周", "description": "本周内"},'
    ' {"label": "下周", "description": "下周内"}], "multi_select": false}]}'
)


class AskUserStub:
    """官方替身：awaiting_external_result＋submitted AskUser tool_calls。"""

    def __init__(
        self,
        *,
        status: str = "awaiting_external_result",
        submitted: dict[str, tuple[str, str]] | None = None,
        finished_evidence: dict[str, str] | None = None,
        reply_finished: str | None = None,
        send_status: int = 200,
    ) -> None:
        self.current_status = status
        self.submitted = submitted or {}
        self.finished_evidence = finished_evidence or {}
        self.reply_finished = reply_finished
        self.send_status = send_status
        self.chat_calls: list[dict] = []

    def _messages(self) -> list[dict]:
        blocks: list[dict] = []
        for call_id, (name, raw) in self.submitted.items():
            blocks.append(
                {"type": "tool_call", "id": call_id, "name": name, "input": raw,
                 "state": "submitted"}
            )
        for call_id, evidence in self.finished_evidence.items():
            blocks.append(
                {"type": "tool_call", "id": call_id, "name": "AskUser",
                 "input": _ASK_INPUT, "state": "finished"}
            )
            blocks.append(
                {"type": "tool_result", "id": call_id, "name": "AskUser",
                 "output": "x", "state": evidence}
            )
        message: dict[str, Any] = {
            "id": REPLY, "role": "assistant", "content": blocks,
        }
        if self.reply_finished is not None:
            message["finished_reason"] = self.reply_finished
        return [message]

    async def status(self, agent_id: str, session_id: str) -> dict[str, str]:
        return {"session_id": session_id, "status": self.current_status}

    async def history(
        self, agent_id: str, session_id: str, *, before: str | None = None,
        limit: int = 200,
    ) -> dict[str, Any]:
        return {"messages": self._messages(), "has_more": False, "event_cursor": None}

    async def send_chat(
        self, agent_id: str, session_id: str, message: dict[str, Any]
    ) -> dict[str, Any]:
        self.chat_calls.append(message)
        if self.send_status != 200:
            raise OfficialClientError(
                f"官方调用返回 {self.send_status}", status_code=self.send_status
            )
        return {"status": "started", "session_id": session_id}


def _answers(
    pairs: list[tuple[str, list[str], str | None]],
) -> list[AskUserAnswerInput]:
    return [
        AskUserAnswerInput(question=question, selected=selected, other=other)
        for question, selected, other in pairs
    ]


def _result(
    call_id: str,
    pairs: list[tuple[str, list[str], str | None]],
):
    return AskUserCallAnswers(tool_call_id=call_id, answers=_answers(pairs))


def _answer_command(
    results,
    *,
    reply_id: str = REPLY,
) -> AnswerCommand:
    return AnswerCommand(agent_id=AGENT, reply_id=reply_id, results=results)


def _ask_user_service(
    official: AskUserStub,
    cloud: RecordingCloud | None = None,
    close: RecordingClose | None = None,
    store: PendingReplyStore | None = None,
) -> ChatHitlService:
    return ChatHitlService(
        official=official,
        cloud=cloud or RecordingCloud(
            round_body={
                "status": "open", "execution_state": "awaiting_external_result",
                "state_version": 5,
            }
        ),
        close=close or RecordingClose(),
        store=store,
        locks=HitlSessionLocks(),
    )


async def test_answer_dispatches_external_execution_event(tmp_path: Path) -> None:
    """正常回投：ExternalExecutionResultEvent 携 AskUserMetadata 形状 metadata。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path, awaiting=False)
    official = AskUserStub(submitted={"call-9": ("AskUser", _ASK_INPUT)})
    service = _ask_user_service(official, store=store)

    result = await service.answer(
        SESSION,
        _answer_command([_result("call-9", [
            ("选哪个方案？", ["B"], None),
            ("何时上线？", [], "下个月初"),
        ])]),
    )

    assert result.status == "dispatched" and result.reply_id == REPLY
    assert len(official.chat_calls) == 1
    event = official.chat_calls[0]
    assert event["type"] == "EXTERNAL_EXECUTION_RESULT" and event["reply_id"] == REPLY
    results = event["execution_results"]
    assert len(results) == 1
    block = results[0]
    assert block["id"] == "call-9" and block["name"] == "AskUser"
    assert block["state"] == "success"
    metadata = block["metadata"]
    # metadata 满足官方 AskUserMetadata（answers: [{question, selected, other}]）
    assert metadata == {"answers": [
        {"question": "选哪个方案？", "selected": ["B"], "other": None},
        {"question": "何时上线？", "selected": [], "other": "下个月初"},
    ]}
    from agentscope.tool._builtin._ask_user import AskUserMetadata

    assert AskUserMetadata.model_validate(metadata)
    assert "选哪个方案？" in block["output"] and "下个月初" in block["output"]
    assert store.get(REPLY) is not None
    assert store.get(REPLY).run_state == RunState.RESUMED  # type: ignore[union-attr]


class _LeaseAskUserStub(AskUserStub):
    """官方状态租约替身：前 lease_reads 次 running，释出后 awaiting_external_result。"""

    def __init__(self, *, lease_reads: int) -> None:
        super().__init__(
            status="running", submitted={"call-9": ("AskUser", _ASK_INPUT)}
        )
        self._lease_reads = lease_reads
        self.status_calls = 0

    async def status(self, agent_id: str, session_id: str) -> dict[str, str]:
        self.status_calls += 1
        if self.status_calls <= self._lease_reads:
            return {"session_id": session_id, "status": "running"}
        return {"session_id": session_id, "status": "awaiting_external_result"}


async def test_answer_waits_lease_release_before_conflict(tmp_path: Path) -> None:
    """卡片先渲染、官方 run 租约仍持有时抢答：有界重读等释放后正常回投。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path, awaiting=False)
    official = _LeaseAskUserStub(lease_reads=2)
    service = _ask_user_service(official, store=store)

    result = await service.answer(
        SESSION,
        _answer_command([_result("call-9", [
            ("选哪个方案？", ["B"], None),
            ("何时上线？", ["本周"], None),
        ])]),
    )

    assert result.status == "dispatched", result
    assert official.status_calls == 3  # 初次 + 2 次重读
    assert len(official.chat_calls) == 1


async def test_answer_lease_reread_is_bounded(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """租约持续未释放：有界重读耗尽后按原分类返回权限冲突，不无限等待。"""
    from uwork_kernel.hitl import answer_rules

    monkeypatch.setattr(answer_rules, "LEASE_REREAD_ATTEMPTS", 3)
    monkeypatch.setattr(answer_rules, "LEASE_REREAD_DELAY_SECONDS", 0)
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path, awaiting=False)
    official = _LeaseAskUserStub(lease_reads=100)
    service = _ask_user_service(official, store=store)

    result = await service.answer(
        SESSION,
        _answer_command([_result("call-9", [
            ("选哪个方案？", ["A"], None),
            ("何时上线？", ["本周"], None),
        ])]),
    )

    assert result.status == "permission_conflict"
    assert result.code == CHAT_PERMISSION_CONFLICT
    assert official.status_calls == 4  # 初次 + 3 次有界重读
    assert official.chat_calls == []


async def test_answer_memory_tail_idle_with_parked_ask_still_dispatches(
    tmp_path: Path,
) -> None:
    """ReMe 记忆尾消息令官方 status 误返 idle：reply 自身 parked AskUser 仍判 awaiting。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path, awaiting=False)
    official = AskUserStub(
        status="idle", submitted={"call-9": ("AskUser", _ASK_INPUT)}
    )
    service = _ask_user_service(official, store=store)

    result = await service.answer(
        SESSION,
        _answer_command([_result("call-9", [
            ("选哪个方案？", ["B"], None),
            ("何时上线？", ["本周"], None),
        ])]),
    )

    assert result.status == "dispatched", result
    assert len(official.chat_calls) == 1


class _LaggingAskUserStub(AskUserStub):
    """卡片已渲染、历史尚未持久 parked 调用：前 lag 次读 parked 未见且租约仍持有。"""

    def __init__(self, *, lag: int) -> None:
        super().__init__(
            status="running", submitted={"call-9": ("AskUser", _ASK_INPUT)}
        )
        self._lag = lag
        self.status_calls = 0
        self.history_calls = 0

    async def status(self, agent_id: str, session_id: str) -> dict[str, str]:
        self.status_calls += 1
        current = "running" if self.status_calls <= self._lag else "awaiting_external_result"
        return {"session_id": session_id, "status": current}

    async def history(
        self, agent_id: str, session_id: str, *, before: str | None = None,
        limit: int = 200,
    ) -> dict[str, Any]:
        self.history_calls += 1
        if self.history_calls <= self._lag:
            return {
                "messages": [{"id": REPLY, "role": "assistant", "content": []}],
                "has_more": False, "event_cursor": None,
            }
        return await super().history(agent_id, session_id, before=before, limit=limit)


async def test_answer_lagging_history_waits_for_parked_persist(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """卡片先于历史持久：running 且未见 parked 时等待，不立即判冲突。"""
    from uwork_kernel.hitl import answer_rules

    monkeypatch.setattr(answer_rules, "LEASE_REREAD_DELAY_SECONDS", 0)
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path, awaiting=False)
    official = _LaggingAskUserStub(lag=2)
    service = _ask_user_service(official, store=store)

    result = await service.answer(
        SESSION,
        _answer_command([_result("call-9", [
            ("选哪个方案？", ["B"], None),
            ("何时上线？", ["本周"], None),
        ])]),
    )

    assert result.status == "dispatched", result
    assert official.status_calls == 3 and official.history_calls == 3
    assert len(official.chat_calls) == 1


async def test_answer_true_idle_without_parked_remains_conflict(tmp_path: Path) -> None:
    """reply 无 parked 调用的真 idle：仍按权限冲突拒绝，不误判 awaiting。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path, awaiting=False)
    official = AskUserStub(status="idle", submitted={})
    service = _ask_user_service(official, store=store)

    result = await service.answer(
        SESSION,
        _answer_command([_result("call-9", [
            ("选哪个方案？", ["A"], None),
            ("何时上线？", ["本周"], None),
        ])]),
    )

    assert result.status == "permission_conflict"
    assert result.code == CHAT_PERMISSION_CONFLICT
    assert official.chat_calls == []


async def test_answer_same_question_different_calls_do_not_cross(tmp_path: Path) -> None:
    """同题干跨 call：只回投提交的 call，不按题干反查或串答到另一调用。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path, awaiting=False)
    official = AskUserStub(submitted={
        "call-9": ("AskUser", _ASK_INPUT), "call-10": ("AskUser", _ASK_INPUT),
    })
    service = _ask_user_service(official, store=store)

    result = await service.answer(
        SESSION,
        _answer_command([_result("call-10", [
            ("选哪个方案？", ["A"], None), ("何时上线？", ["本周"], None),
        ])]),
    )

    assert result.status == "dispatched"
    results = official.chat_calls[0]["execution_results"]
    assert [item["id"] for item in results] == ["call-10"]


async def test_answer_delivery_unknown_never_closes_official_round(tmp_path: Path) -> None:
    """官方发送异常后仍待答/读取失败 → delivery_unknown，不封账、不冒充已送达。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path, awaiting=False)
    official = AskUserStub(
        submitted={"call-9": ("AskUser", _ASK_INPUT)}, send_status=409,
    )
    close = RecordingClose()
    service = _ask_user_service(official, close=close, store=store)

    result = await service.answer(
        SESSION, _answer_command([_result("call-9", [
            ("选哪个方案？", ["A"], None), ("何时上线？", ["本周"], None),
        ])])
    )

    assert result.status == "delivery_unknown"
    assert result.code == "CHAT_RESULT_UNKNOWN"
    assert close.calls == []
    assert store.get(REPLY).run_state != RunState.TERMINAL  # type: ignore[union-attr]


async def test_answer_id_set_mismatch_is_permission_conflict(tmp_path: Path) -> None:
    """ID 集合不符（多余/缺失）权限域拒绝，不触云端/官方（answer 整包校验不变）。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path, awaiting=False)
    official = AskUserStub(submitted={
        "call-9": ("AskUser", _ASK_INPUT), "call-10": ("AskUser", _ASK_INPUT),
    })
    cloud = RecordingCloud()
    service = _ask_user_service(official, cloud, store=store)

    result = await service.answer(
        SESSION, _answer_command([_result("call-9", [("选哪个方案？", ["A"], None)])])
    )

    assert result.status == "permission_conflict" and result.code == CHAT_PERMISSION_CONFLICT
    assert official.chat_calls == [] and cloud.calls == []


async def test_answer_question_text_mismatch_rejected(tmp_path: Path) -> None:
    """question 文本与官方 input 错位拒（整包校验 question 集合一致）。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path, awaiting=False)
    official = AskUserStub(submitted={"call-9": ("AskUser", _ASK_INPUT)})
    service = _ask_user_service(official, store=store)

    result = await service.answer(
        SESSION, _answer_command([_result("call-9", [("不存在的题？", ["A"], None)])])
    )
    assert result.status == "permission_conflict"
    result = await service.answer(
        SESSION,
        _answer_command([_result("call-9", [
            ("选哪个方案？", ["A"], None), ("何时上线？", ["本周"], None),
        ])]),
    )
    assert result.status == "dispatched"  # 集合一致（顺序无关）可回投


async def test_answer_rejects_non_ask_user_submitted(tmp_path: Path) -> None:
    """submitted 非 AskUser（外部工具非问答）不收 answer，权限域拒绝。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path, awaiting=False)
    official = AskUserStub(submitted={"call-9": ("client__browser", _ASK_INPUT)})
    service = _ask_user_service(official, store=store)

    result = await service.answer(
        SESSION, _answer_command([_result("call-9", [("选哪个方案？", ["A"], None)])])
    )
    assert result.status == "permission_conflict" and result.code == CHAT_PERMISSION_CONFLICT
    assert official.chat_calls == []


async def test_answer_admission_domains_split(tmp_path: Path) -> None:
    """answer 共享准入域拆分：429→waiting_admission、不可达→admission_unknown、
    401→credential_invalid、云端终态→round_terminal，均不下发官方 /chat/。"""
    from uwork_kernel.turn.ledger import CloudRoundUnreachable

    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path, awaiting=False)
    official = AskUserStub(submitted={"call-9": ("AskUser", _ASK_INPUT)})
    results = [_result("call-9", [
        ("选哪个方案？", ["A"], None), ("何时上线？", ["本周"], None),
    ])]

    capacity_error = CloudRoundUnreachable("execution-state HTTP 429")
    capacity_error.status_code = 429
    service = _ask_user_service(
        official, RecordingCloud(transition_error=capacity_error), store=store
    )
    result = await service.answer(SESSION, _answer_command(results))
    assert result.status == "waiting_admission"
    assert store.get(REPLY).run_state == RunState.WAITING_ADMISSION  # type: ignore[union-attr]
    assert official.chat_calls == []

    service = _ask_user_service(official, RecordingCloud(read_mode="unreachable"), store=store)
    result = await service.answer(SESSION, _answer_command(results))
    assert result.status == "admission_unknown" and result.code == CHAT_ADMISSION_UNKNOWN
    assert official.chat_calls == []

    service = _ask_user_service(
        official, RecordingCloud(read_mode="credential_invalid"), store=store
    )
    result = await service.answer(SESSION, _answer_command(results))
    assert result.status == "credential_invalid" and result.code == CHAT_CREDENTIAL_INVALID
    assert official.chat_calls == []

    terminal_cloud = RecordingCloud(round_body={
        "status": "expired", "execution_state": "terminal", "state_version": 6,
    })
    service = _ask_user_service(official, terminal_cloud, store=store)
    result = await service.answer(SESSION, _answer_command(results))
    assert result.status == "round_terminal" and result.code == CHAT_ROUND_TERMINAL
    assert official.chat_calls == []


async def test_answer_after_failure_rereads_applied_evidence(tmp_path: Path) -> None:
    """官方 409 后重读持久状态：call finished＋终态 result＝already_applied。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path, awaiting=False)
    official = AskUserStub(
        submitted={"call-9": ("AskUser", _ASK_INPUT)},
        finished_evidence={"call-9": "success"},
        send_status=409,
    )
    close = RecordingClose()
    service = _ask_user_service(official, close=close, store=store)

    result = await service.answer(
        SESSION, _answer_command([_result("call-9", [
            ("选哪个方案？", ["A"], None), ("何时上线？", ["本周"], None),
        ])])
    )
    assert result.status == "already_applied"
    assert close.calls == []


async def test_answer_router_registers_endpoint_with_422(tmp_path: Path) -> None:
    """POST /v1/chat/{session_id}/answer 注册；载荷缺字段 422（_parse 统一）。"""
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from uwork_kernel.api.chat import build_chat_router

    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    official = AskUserStub()
    app = FastAPI()
    app.include_router(
        build_chat_router(
            account_id=ACCOUNT,
            db_path=db_path,
            official=official,
            spaces=None,
            models=None,
        )
    )
    client = TestClient(app)
    missing = client.post(
        f"/v1/chat/{SESSION}/answer", json={"agent_id": AGENT}
    )
    assert missing.status_code == 422
    unknown_session = client.post(
        f"/v1/chat/{SESSION}/answer",
        json={"agent_id": AGENT, "reply_id": "r-x",
              "results": [{"tool_call_id": "call-x",
                           "answers": [{"question": "q?", "selected": [], "other": None}]}]},
    )
    assert unknown_session.status_code == 200  # 体态域集同 resume，HTTP 恒 200
    body = unknown_session.json()
    assert body["status"] in {
        "dispatched", "already_applied", "delivery_unknown",
        "waiting_admission", "admission_unknown", "credential_invalid",
        "permission_conflict", "round_terminal", "interrupted",
    }


# —— 裁定一：确认未送达 → 向官方回报工具失败，不锁卡、不自动重发答案 ——


class _FailFirstSendStub(AskUserStub):
    """首次官方 /chat/ 失败（答案未送达），后续调用成功。"""

    async def send_chat(
        self, agent_id: str, session_id: str, message: dict[str, Any]
    ) -> dict[str, Any]:
        self.chat_calls.append(message)
        if len(self.chat_calls) == 1:
            raise OfficialClientError("官方调用返回 409", status_code=409)
        return {"status": "started", "session_id": session_id}


class _UnreadableOfficialStub(AskUserStub):
    """发送前的首读正常；发送失败后的核对读不可达：无法核对，不得再下发任何结果。"""

    def __init__(self, **kwargs: Any) -> None:
        super().__init__(**kwargs)
        self.reads = 0

    async def status(self, agent_id: str, session_id: str) -> dict[str, str]:
        self.reads += 1
        if self.reads > 1:
            raise OfficialClientError("官方不可达", status_code=502)
        return {"session_id": session_id, "status": self.current_status}

    async def history(
        self, agent_id: str, session_id: str, *, before: str | None = None,
        limit: int = 200,
    ) -> dict[str, Any]:
        if self.reads > 1:
            raise OfficialClientError("官方不可达", status_code=502)
        return await super().history(agent_id, session_id, before=before, limit=limit)


async def test_answer_confirmed_not_delivered_reports_tool_failure(tmp_path: Path) -> None:
    """核对确认未送达且官方仍挂起 → 回报工具失败结果让轮继续；不重发答案、不封账。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path, awaiting=False)
    official = _FailFirstSendStub(submitted={"call-9": ("AskUser", _ASK_INPUT)})
    close = RecordingClose()
    service = _ask_user_service(official, close=close, store=store)

    result = await service.answer(
        SESSION, _answer_command([_result("call-9", [
            ("选哪个方案？", ["A"], None), ("何时上线？", ["本周"], None),
        ])])
    )

    assert result.status == "reported_failed"
    assert len(official.chat_calls) == 2
    failure = official.chat_calls[1]["execution_results"]
    assert [item["id"] for item in failure] == ["call-9"]
    assert failure[0]["name"] == "AskUser"
    assert str(failure[0]["state"]).lower().endswith("error")
    assert not (failure[0].get("metadata") or {}).get("answers")  # 不是重发答案
    assert close.calls == []
    assert store.get(REPLY).run_state != RunState.TERMINAL  # type: ignore[union-attr]


class _MemoryTailFailFirstStub(_FailFirstSendStub):
    """首读正常、发送失败后的核对读遇记忆尾部遮蔽（官方 status 返 idle）。"""

    def __init__(self, **kwargs: Any) -> None:
        super().__init__(**kwargs)
        self.status_calls = 0

    async def status(self, agent_id: str, session_id: str) -> dict[str, str]:
        self.status_calls += 1
        current = "awaiting_external_result" if self.status_calls == 1 else "idle"
        return {"session_id": session_id, "status": current}


async def test_answer_memory_tail_idle_failed_send_still_reports_tool_failure(
    tmp_path: Path,
) -> None:
    """核对读遇记忆尾部 idle：reply 仍 parked AskUser 时按未送达回报工具失败。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path, awaiting=False)
    official = _MemoryTailFailFirstStub(
        submitted={"call-9": ("AskUser", _ASK_INPUT)}
    )
    close = RecordingClose()
    service = _ask_user_service(official, close=close, store=store)

    result = await service.answer(
        SESSION, _answer_command([_result("call-9", [
            ("选哪个方案？", ["A"], None), ("何时上线？", ["本周"], None),
        ])])
    )

    assert result.status == "reported_failed", result
    assert len(official.chat_calls) == 2
    assert close.calls == []


async def test_answer_unverifiable_never_sends_second_result(tmp_path: Path) -> None:
    """核对不可达 → 无法排除已送达，不得再下发任何结果（防双答），保持 delivery_unknown。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path, awaiting=False)
    official = _UnreadableOfficialStub(
        submitted={"call-9": ("AskUser", _ASK_INPUT)}, send_status=409,
    )
    close = RecordingClose()
    service = _ask_user_service(official, close=close, store=store)

    result = await service.answer(
        SESSION, _answer_command([_result("call-9", [
            ("选哪个方案？", ["A"], None), ("何时上线？", ["本周"], None),
        ])])
    )

    assert result.status == "delivery_unknown"
    assert result.code == "CHAT_RESULT_UNKNOWN"
    assert len(official.chat_calls) == 1  # 只下发过一次（答案本身）
    assert close.calls == []


# ---------------------------------------------------------------------------
# 已获准续接保护（在途所有权 handoff → 官方 on_reply 接手）
# ---------------------------------------------------------------------------


class _StatefulCloud(RecordingCloud):
    """轮状态随 CAS 更新的云端替身（running ↔ awaiting_permission）。"""

    def __init__(self) -> None:
        super().__init__(round_body={
            "status": "open",
            "execution_state": "awaiting_permission",
            "state_version": 3,
        })

    async def get_round(self, reply_id: str) -> dict[str, Any] | None:
        self.reads.append(reply_id)
        return dict(self.round_body)

    async def transition_execution(
        self, reply_id: str, state: str, expected_state_version: int
    ) -> dict[str, Any]:
        self.calls.append({
            "reply_id": reply_id,
            "state": state,
            "expected_state_version": expected_state_version,
        })
        assert expected_state_version == self.round_body["state_version"]
        self.round_body = {
            **self.round_body,
            "execution_state": state,
            "state_version": expected_state_version + 1,
        }
        return {
            "execution_state": state,
            "state_version": self.round_body["state_version"],
        }


class _GatedParkedOfficial(OfficialHistoryStub):
    """官方停驻替身：send_chat 挂起模拟准入/排队交接窗口。"""

    def __init__(self) -> None:
        super().__init__("awaiting_permission", {"call-1": RAW_INPUTS["call-1"]})
        self.entered = asyncio.Event()
        self.release = asyncio.Event()
        self.snapshot_status = "awaiting_permission"
        self.finished_reason: str | None = None

    async def snapshot(self, reply_id: str, session_id: str) -> Any:
        return SimpleNamespace(
            status=self.snapshot_status, active_reply_id=None,
            finished_reason=self.finished_reason,
        )

    async def send_chat(
        self, agent_id: str, session_id: str, message: dict[str, Any]
    ) -> dict[str, Any]:
        self.entered.set()
        await self.release.wait()
        return await super().send_chat(agent_id, session_id, message)


class _ParkedSnapshotOfficial:
    """恢复探测替身：官方停驻快照（无运行）。"""

    def __init__(self, status: str, finished_reason: str | None = None) -> None:
        self.status = status
        self.finished_reason = finished_reason
        self.snapshots = 0

    async def snapshot(self, reply_id: str, session_id: str) -> Any:
        self.snapshots += 1
        return SimpleNamespace(
            status=self.status, active_reply_id=None, finished_reason=self.finished_reason,
        )

    async def interrupt(self, session_id: str) -> None:
        return None


async def test_resume_handoff_protects_running_facts_until_takeover(
    tmp_path: Path,
) -> None:
    """准入前到官方接手（含排队窗口）恢复不得反向改回 awaiting；崩溃后可恢复。"""
    from uwork_kernel.turn.inflight import (
        adopt_inflight,
        is_inflight,
        release_inflight,
    )

    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path)
    official = _GatedParkedOfficial()
    cloud = _StatefulCloud()
    close = RecordingClose()
    service = ChatHitlService(
        official=official, cloud=cloud, close=close, store=store,
        locks=HitlSessionLocks(),
    )
    recovery = RoundRecoveryService(
        store=store, db_path=db_path, official=official, cloud=cloud, close=close,
    )
    task = asyncio.create_task(
        service.resume(SESSION, AGENT, REPLY, _decisions(["call-1"]))
    )
    try:
        await asyncio.wait_for(official.entered.wait(), timeout=2)
        # 云端准入已转 running、本地尚未 RESUMED：恢复扫描跳过，不写回 awaiting
        assert cloud.calls == [
            {"reply_id": REPLY, "state": "running", "expected_state_version": 3},
        ]
        await recovery.recover_once()
        assert cloud.calls == [
            {"reply_id": REPLY, "state": "running", "expected_state_version": 3},
        ]
        record = store.get(REPLY)
        assert record is not None
        assert record.run_state == RunState.AWAITING_PERMISSION
        assert close.calls == []
        assert is_inflight(REPLY)  # 进行中的交接凭证不被恢复回收

        official.release.set()
        result = await task
        assert result.status == "dispatched"
        record = store.get(REPLY)
        assert record is not None and record.run_state == RunState.RESUMED

        # 排队窗口：官方仍停驻 awaiting_permission，交接所有权阻止恢复回写
        assert is_inflight(REPLY)
        await recovery.recover_once()
        record = store.get(REPLY)
        assert record is not None and record.run_state == RunState.RESUMED
        assert is_inflight(REPLY)  # 云端 running＋本地 RESUMED：待接手凭证保持
        assert cloud.calls == [
            {"reply_id": REPLY, "state": "running", "expected_state_version": 3},
        ]
        assert close.calls == []

        # 官方实际接手：执行者 adopt 撤销交接权并持有自身 run 所有权
        run_claim = adopt_inflight(REPLY)
        await recovery.recover_once()
        record = store.get(REPLY)
        assert record is not None and record.run_state == RunState.RESUMED
        assert cloud.calls == [
            {"reply_id": REPLY, "state": "running", "expected_state_version": 3},
        ]
        release_inflight(run_claim)
        assert not is_inflight(REPLY)

        # 进程崩溃后所有权丢失：不撤销已获准的云端 running，也不回退本地 RESUMED
        await recovery.recover_once()
        record = store.get(REPLY)
        assert record is not None
        assert record.run_state == RunState.RESUMED
        assert cloud.calls == [
            {"reply_id": REPLY, "state": "running", "expected_state_version": 3},
        ]
        assert close.calls == []

        # 官方随后真实终态：崩溃后的恢复仍可正常收口
        official.snapshot_status = "idle"
        official.finished_reason = "completed"
        await recovery.recover_once()
        assert close.calls[-1]["reply_id"] == REPLY
        assert close.calls[-1]["product_state"] == "completed"
    finally:
        official.release.set()
        if not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)


async def test_resume_handoff_released_on_permission_conflict(tmp_path: Path) -> None:
    from uwork_kernel.turn.inflight import is_inflight

    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path)
    official = OfficialHistoryStub(
        "awaiting_permission", {"call-1": RAW_INPUTS["call-1"]},
    )
    service = _service(
        official, _StatefulCloud(), RecordingClose(), store,
    )

    result = await service.resume(
        SESSION, AGENT, REPLY,
        _decisions(["call-1"]) + [
            PermissionDecisionInput(
                tool_call_id="call-9", request_digest="x", confirmed=True,
            )
        ],
    )

    assert result.status == "permission_conflict"
    assert not is_inflight(REPLY)


async def test_resume_handoff_released_on_waiting_admission(tmp_path: Path) -> None:
    from uwork_kernel.turn.inflight import is_inflight
    from uwork_kernel.turn.ledger import CloudRoundUnreachable

    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path)
    official = OfficialHistoryStub(
        "awaiting_permission", {"call-1": RAW_INPUTS["call-1"]},
    )
    error = CloudRoundUnreachable("execution-state HTTP 429")
    error.status_code = 429
    service = _service(
        official, RecordingCloud(transition_error=error), RecordingClose(), store,
    )

    result = await service.resume(SESSION, AGENT, REPLY, _decisions(["call-1"]))

    assert result.status == "waiting_admission"
    assert not is_inflight(REPLY)


async def test_resume_handoff_released_on_exception(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    from uwork_kernel.turn.inflight import is_inflight

    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path)
    official = OfficialHistoryStub(
        "awaiting_permission", {"call-1": RAW_INPUTS["call-1"]},
    )
    service = _service(
        official, _StatefulCloud(), RecordingClose(), store,
    )

    async def boom(reply_id: str) -> tuple[str, int | None]:
        raise RuntimeError("boom")

    monkeypatch.setattr(service, "_acquire_running", boom)
    with pytest.raises(RuntimeError, match="boom"):
        await service.resume(SESSION, AGENT, REPLY, _decisions(["call-1"]))
    assert not is_inflight(REPLY)


async def test_answer_delivery_unknown_handoff_reclaimed_on_next_recovery(
    tmp_path: Path,
) -> None:
    """delivery_unknown 且官方未运行：下一轮恢复回收待接手凭证，不永久跳过。"""
    from uwork_kernel.turn.inflight import is_inflight

    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path, awaiting=False)
    official = _UnreadableOfficialStub(
        submitted={"call-9": ("AskUser", _ASK_INPUT)}, send_status=409,
    )
    cloud = _StatefulCloud()
    service = _ask_user_service(official, cloud=cloud, store=store)
    result = await service.answer(
        SESSION, _answer_command([_result("call-9", [
            ("选哪个方案？", ["A"], None), ("何时上线？", ["本周"], None),
        ])])
    )
    assert result.status == "delivery_unknown"
    assert is_inflight(REPLY)
    official_snapshot = _ParkedSnapshotOfficial("awaiting_external_result")
    close = RecordingClose()
    recovery = RoundRecoveryService(
        store=store, db_path=db_path, official=official_snapshot, cloud=cloud, close=close,
    )

    await recovery.recover_once()

    assert not is_inflight(REPLY)
    record = store.get(REPLY)
    assert record is not None and record.run_state != RunState.TERMINAL
    # 云端已转 running：恢复不逆向回 awaiting_permission，停驻保持
    assert cloud.calls == [
        {"reply_id": REPLY, "state": "running", "expected_state_version": 3},
    ]
    assert official_snapshot.snapshots == 1
    assert close.calls == []


async def test_answer_delivery_unknown_handoff_reclaimed_for_cloud_terminal(
    tmp_path: Path,
) -> None:
    """待接手凭证不阻断云端终态对账：下一轮恢复回收并落本地终态。"""
    from uwork_kernel.turn.inflight import is_inflight

    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _prepare(db_path, awaiting=False)
    official = _UnreadableOfficialStub(
        submitted={"call-9": ("AskUser", _ASK_INPUT)}, send_status=409,
    )
    cloud = _StatefulCloud()
    service = _ask_user_service(official, cloud=cloud, store=store)
    result = await service.answer(
        SESSION, _answer_command([_result("call-9", [
            ("选哪个方案？", ["A"], None), ("何时上线？", ["本周"], None),
        ])])
    )
    assert result.status == "delivery_unknown"
    assert is_inflight(REPLY)
    cloud.round_body = {
        "status": "closed", "execution_state": "terminal", "state_version": 5,
        "finished_reason": "completed", "stop_reason": None,
    }
    official_snapshot = _ParkedSnapshotOfficial("awaiting_external_result")
    coordinator = RoundCloseCoordinator(store, db_path=db_path, cloud=cloud)
    recovery = RoundRecoveryService(
        store=store, db_path=db_path, official=official_snapshot,
        cloud=cloud, close=coordinator,
    )

    await recovery.recover_once()

    assert not is_inflight(REPLY)
    record = store.get(REPLY)
    assert record is not None
    assert record.run_state == RunState.TERMINAL
    assert record.close_finished_reason == "completed"
