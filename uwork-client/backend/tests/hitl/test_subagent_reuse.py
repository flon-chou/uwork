"""子 Agent 人机回环复用既有 resume/answer 的定向判据（US-CLI-100；设计 §8.14/§8.18）。

官方 2.0.12 钉版事实：
- 官方 ``/chat/`` 对 ``UserConfirmResultEvent``/``ExternalExecutionResultEvent``
  先按 ``SubagentHitlProjector.resolve(request.session_id, reply_id)`` 在请求会话的
  投影里找 worker，找不到就投给请求里的 session 本身（``_router/_chat.py:476-501``）；
  以 worker 的 session_id/agent_id 直投即落到 worker 会话。
- ``ChatHitlService._resume/_answer`` 读请求会话的官方 status/history 校验快照、
  查本地 ``PendingReplyStore``（worker 轮在 REPLY_START 登记）并走云端准入。

故不新增子 Agent 回投端点：渲染层以镜像载荷里的 worker 身份调用既有
``POST /v1/chat/{session_id}/resume`` 与 ``/answer``。
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from fastapi import FastAPI
from fastapi.testclient import TestClient

from tests.support.schema import create_platform_schema
from uwork_kernel.api.chat import build_chat_router
from uwork_kernel.hitl.answer_rules import (
    AnswerCommand,
    AskUserAnswerInput,
    AskUserCallAnswers,
)
from uwork_kernel.hitl.confirm import (
    ChatHitlService,
    HitlSessionLocks,
    PermissionDecisionInput,
    request_digest_of,
)
from uwork_kernel.turn.contract import RunState
from uwork_kernel.turn.store import PendingReplyStore

ACCOUNT = "account-subagent"
LEADER_SESSION = "s-leader"
LEADER_AGENT = "a-leader"
WORKER_SESSION = "s-worker"
WORKER_AGENT = "a-worker"
REPLY = "r-worker"
RAW_INPUT = '{"file_path": "/workspace/a.txt"}'
ASK_INPUT = (
    '{"questions":[{"question":"范围？","header":"范围",'
    '"options":[{"label":"全部","description":""}],"multi_select":false}]}'
)
EXPIRES = (datetime.now(UTC) + timedelta(hours=1)).isoformat()


class WorkerOfficialStub:
    """按 (agent_id, session_id) 归属回放：Leader 会话无待决项，worker 会话有。"""

    def __init__(self, *, mode: str = "permission") -> None:
        self.mode = mode
        self.status_calls: list[tuple[str, str]] = []
        self.history_calls: list[tuple[str, str]] = []
        self.sent: list[tuple[str, str, dict[str, Any]]] = []

    async def status(self, agent_id: str, session_id: str) -> dict[str, Any]:
        self.status_calls.append((agent_id, session_id))
        if (agent_id, session_id) == (WORKER_AGENT, WORKER_SESSION):
            status = (
                "awaiting_permission"
                if self.mode == "permission"
                else "awaiting_external_result"
            )
            return {"session_id": session_id, "status": status}
        return {"session_id": session_id, "status": "idle"}

    async def history(
        self, agent_id: str, session_id: str, *, before: str | None = None,
        limit: int = 200,
    ) -> dict[str, Any]:
        self.history_calls.append((agent_id, session_id))
        if (agent_id, session_id) != (WORKER_AGENT, WORKER_SESSION):
            return {"messages": [], "has_more": False, "event_cursor": None}
        if self.mode == "permission":
            blocks = [{
                "type": "tool_call", "id": "c1", "name": "Write",
                "input": RAW_INPUT, "state": "asking",
            }]
        else:
            blocks = [{
                "type": "tool_call", "id": "c2", "name": "AskUser",
                "input": ASK_INPUT, "state": "submitted",
            }]
        return {
            "messages": [{"id": REPLY, "role": "assistant", "content": blocks}],
            "has_more": False,
            "event_cursor": None,
        }

    async def send_chat(
        self, agent_id: str, session_id: str, message: dict[str, Any]
    ) -> dict[str, Any]:
        self.sent.append((agent_id, session_id, message))
        return {"status": "started", "session_id": session_id}


class CloudStub:
    """云端轮读/准入替身：记录按 reply_id 的读与 CAS 状态转移。"""

    def __init__(self) -> None:
        self.reads: list[str] = []
        self.calls: list[dict[str, Any]] = []

    async def get_round(self, reply_id: str) -> dict[str, Any]:
        self.reads.append(reply_id)
        return {
            "status": "open",
            "execution_state": "awaiting_permission",
            "state_version": 3,
        }

    async def transition_execution(
        self, reply_id: str, state: str, expected_state_version: int
    ) -> dict[str, Any]:
        self.calls.append({
            "reply_id": reply_id,
            "state": state,
            "expected_state_version": expected_state_version,
        })
        return {"execution_state": state, "state_version": expected_state_version + 1}


class CloseStub:
    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []

    async def mark_terminal(self, **kwargs: object) -> dict[str, Any]:
        self.calls.append(dict(kwargs))
        return dict(kwargs)


def _worker_store(db_path: Path, *, billable: bool) -> PendingReplyStore:
    store = PendingReplyStore(db_path)
    store.upsert_started(
        reply_id=REPLY, session_id=WORKER_SESSION, space_id="sp-1", model_id="m-1",
        billable=billable,
        batch_state="yes" if billable else "no",
        admission_status="accepted" if billable else "in_progress",
        expires_at=EXPIRES,
    )
    store.transition(REPLY, run_state=RunState.AWAITING_PERMISSION)
    return store


def _service(
    official: WorkerOfficialStub,
    cloud: CloudStub | None,
    store: PendingReplyStore,
    close: CloseStub | None = None,
) -> ChatHitlService:
    return ChatHitlService(
        official=official, cloud=cloud, close=close or CloseStub(),
        store=store, locks=HitlSessionLocks(),
    )


def _allow_c1() -> PermissionDecisionInput:
    return PermissionDecisionInput(
        tool_call_id="c1", request_digest=request_digest_of(RAW_INPUT), confirmed=True,
    )


def _answer_c2() -> AnswerCommand:
    return AnswerCommand(
        agent_id=WORKER_AGENT,
        reply_id=REPLY,
        results=[AskUserCallAnswers(
            tool_call_id="c2",
            answers=[AskUserAnswerInput(question="范围？", selected=["全部"], other=None)],
        )],
    )


async def test_worker_resume_validates_worker_snapshot_admits_and_posts_to_worker(
    tmp_path: Path,
) -> None:
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _worker_store(db_path, billable=True)
    official = WorkerOfficialStub(mode="permission")
    cloud = CloudStub()
    service = _service(official, cloud, store)

    result = await service.resume(WORKER_SESSION, WORKER_AGENT, REPLY, [_allow_c1()])

    assert result.status == "dispatched"
    assert result.cloud_state_version == 4
    # 快照校验读的是 worker 会话而不是 Leader 会话
    assert official.status_calls == [(WORKER_AGENT, WORKER_SESSION)]
    assert official.history_calls == [(WORKER_AGENT, WORKER_SESSION)]
    # 云端准入按 worker 轮的 reply_id 成立
    assert cloud.reads == [REPLY]
    assert cloud.calls == [
        {"reply_id": REPLY, "state": "running", "expected_state_version": 3},
    ]
    # /chat/ 以 worker 身份下发：官方路由找不到 Leader 投影即落请求会话本身
    assert len(official.sent) == 1
    agent_id, session_id, event = official.sent[0]
    assert (agent_id, session_id) == (WORKER_AGENT, WORKER_SESSION)
    assert event["type"] == "USER_CONFIRM_RESULT"
    assert event["reply_id"] == REPLY
    assert {item["tool_call"]["id"] for item in event["confirm_results"]} == {"c1"}
    record = store.get(REPLY)
    assert record is not None and record.run_state == RunState.RESUMED


async def test_worker_resume_rejects_unknown_worker_call(tmp_path: Path) -> None:
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _worker_store(db_path, billable=True)
    official = WorkerOfficialStub(mode="permission")
    cloud = CloudStub()
    service = _service(official, cloud, store)

    result = await service.resume(
        WORKER_SESSION, WORKER_AGENT, REPLY,
        [PermissionDecisionInput(
            tool_call_id="c-other", request_digest=request_digest_of("{}"), confirmed=True,
        )],
    )

    assert result.status == "permission_conflict"
    assert official.sent == []
    assert cloud.calls == []


async def test_leader_identity_cannot_resolve_worker_pending_call(tmp_path: Path) -> None:
    """同一回复以 Leader 会话身份回投时按 Leader 快照校验，不存在待决项即拒绝。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _worker_store(db_path, billable=True)
    official = WorkerOfficialStub(mode="permission")
    cloud = CloudStub()
    service = _service(official, cloud, store)

    result = await service.resume(LEADER_SESSION, LEADER_AGENT, REPLY, [_allow_c1()])

    assert result.status == "permission_conflict"
    assert official.status_calls == [(LEADER_AGENT, LEADER_SESSION)]
    assert official.history_calls == [(LEADER_AGENT, LEADER_SESSION)]
    assert official.sent == []
    assert cloud.reads == []


async def test_worker_answer_validates_worker_snapshot_and_posts_to_worker(
    tmp_path: Path,
) -> None:
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    store = _worker_store(db_path, billable=True)
    official = WorkerOfficialStub(mode="ask")
    cloud = CloudStub()
    service = _service(official, cloud, store)

    result = await service.answer(WORKER_SESSION, _answer_c2())

    assert result.status == "dispatched"
    assert official.status_calls == [(WORKER_AGENT, WORKER_SESSION)]
    assert official.history_calls == [(WORKER_AGENT, WORKER_SESSION)]
    assert cloud.calls == [
        {"reply_id": REPLY, "state": "running", "expected_state_version": 3},
    ]
    assert len(official.sent) == 1
    agent_id, session_id, event = official.sent[0]
    assert (agent_id, session_id) == (WORKER_AGENT, WORKER_SESSION)
    assert event["type"] == "EXTERNAL_EXECUTION_RESULT"
    assert event["reply_id"] == REPLY
    assert [item["id"] for item in event["execution_results"]] == ["c2"]


async def test_existing_resume_endpoint_accepts_worker_identity(tmp_path: Path) -> None:
    """POST /v1/chat/{worker_session}/resume 直接以 worker 身份下发，无需新端点。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    _worker_store(db_path, billable=False)
    official = WorkerOfficialStub(mode="permission")
    app = FastAPI()
    app.include_router(build_chat_router(
        account_id=ACCOUNT, db_path=db_path, official=official, spaces=None, models=None,
    ))
    client = TestClient(app)

    response = client.post(
        f"/v1/chat/{WORKER_SESSION}/resume",
        json={
            "agent_id": WORKER_AGENT,
            "reply_id": REPLY,
            "decisions": [{
                "tool_call_id": "c1",
                "request_digest": request_digest_of(RAW_INPUT),
                "confirmed": True,
            }],
        },
    )

    assert response.status_code == 200, response.text
    assert response.json()["status"] == "dispatched"
    assert [(agent_id, session_id) for agent_id, session_id, _ in official.sent] == [
        (WORKER_AGENT, WORKER_SESSION),
    ]
