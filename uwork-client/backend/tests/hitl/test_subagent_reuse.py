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

import asyncio
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Literal

import httpx
from agentscope.credential import CredentialBase
from agentscope.message import TextBlock, ToolCallBlock
from agentscope.model import ChatModelBase, ChatResponse, StructuredResponse
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import BaseModel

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


# ---------------------------------------------------------------------------
# 真实官方装配端到端：领导 TeamCreate/AgentCreate → worker inbox 唤醒 →
# 官方公开 extra_agent_tools 装配 AskUser 挂起 → worker 身份既有 /answer 续接
# ---------------------------------------------------------------------------

_E2E_SECRET = b"subagent-e2e-secret-0123456789abcdef"
_E2E_ACCOUNT = "subagente2eacct0"
_E2E_MODEL_CALLS: list[dict[str, Any]] = []
_E2E_ASK_INPUT = json.dumps({
    "questions": [{
        "question": "选哪个方案？",
        "header": "方案",
        "options": [
            {"label": "A", "description": "方案A"},
            {"label": "B", "description": "方案B"},
        ],
        "multi_select": False,
    }],
}, ensure_ascii=False)


class _ScriptedCredential(CredentialBase):
    type: Literal["scripted_e2e_credential"] = "scripted_e2e_credential"

    @classmethod
    def get_chat_model_class(cls) -> type[ChatModelBase]:
        return _ScriptedChatModel


class _ScriptedChatModel(ChatModelBase):
    """确定性模型替身：按工具面与工具结果脚本化领导/委派/问答续接。"""

    class Parameters(BaseModel):
        pass

    def __init__(self, **kwargs: Any) -> None:
        super().__init__(**kwargs)
        self.formatter = SimpleNamespace(
            supported_input_media_types=[], input_types=[],
        )

    async def generate_structured_output(
        self, messages: list[Any], structured_model: Any, **kwargs: Any,
    ) -> StructuredResponse:
        """自动命名等结构化调用：直接返回固定标题，不进入脚本工具面。"""
        return StructuredResponse(content={"title": "E2E 会话"})

    async def _call_api(
        self,
        model_name: str,
        messages: list[Any],
        tools: list[dict[str, Any]] | None = None,
        tool_choice: Any = None,
        **kwargs: Any,
    ) -> ChatResponse:
        tool_names = [
            str((schema.get("function") or {}).get("name") or schema.get("name") or "")
            for schema in (tools or [])
        ]
        results = [
            block
            for message in messages
            for block in message.get_content_blocks("tool_result")
        ]
        result_names = [block.name for block in results]
        result_ids = {block.id for block in results}
        is_leader = "TeamCreate" in tool_names
        _E2E_MODEL_CALLS.append({
            "role": "leader" if is_leader else "worker",
            "tools": tool_names,
            "result_ids": sorted(result_ids),
        })
        if is_leader:
            if "TeamCreate" not in result_names:
                return ChatResponse(
                    content=[ToolCallBlock(
                        id="call-team",
                        name="TeamCreate",
                        input=json.dumps(
                            {"name": "e2e-team", "description": "端到端验收团队"},
                            ensure_ascii=False,
                        ),
                    )],
                    is_last=True,
                )
            if "AgentCreate" not in result_names:
                return ChatResponse(
                    content=[ToolCallBlock(
                        id="call-agent",
                        name="AgentCreate",
                        input=json.dumps(
                            {
                                "name": "researcher",
                                "description": "负责向用户澄清方案",
                                "prompt": "请先向用户确认方案选择。",
                                "subagent_type": "GeneralPurpose",
                            },
                            ensure_ascii=False,
                        ),
                    )],
                    is_last=True,
                )
            return ChatResponse(
                content=[TextBlock(type="text", text="leader-done")], is_last=True,
            )
        if "AskUser" not in tool_names:
            return ChatResponse(
                content=[TextBlock(type="text", text="worker-missing-askuser")],
                is_last=True,
            )
        if "call-ask" not in result_ids:
            return ChatResponse(
                content=[ToolCallBlock(
                    id="call-ask", name="AskUser", input=_E2E_ASK_INPUT,
                )],
                is_last=True,
            )
        if "TeamSay" not in result_names:
            return ChatResponse(
                content=[ToolCallBlock(
                    id="call-say", name="TeamSay",
                    input=json.dumps(
                        {"content": "方案 A 已确认。", "to": "leader"},
                        ensure_ascii=False,
                    ),
                )],
                is_last=True,
            )
        return ChatResponse(
            content=[TextBlock(type="text", text="worker-done")], is_last=True,
        )


async def test_delegated_worker_askuser_through_official_assembly(
    tmp_path: Path,
) -> None:
    """真实官方装配：委派 worker 唤醒即可见 AskUser，真实挂起并经 worker 身份回投。"""
    from agentscope.app import create_app
    from agentscope.app.message_bus import InMemoryMessageBus
    from agentscope.app.storage import AsyncSQLAlchemyStorage
    from agentscope.app.workspace_manager import LocalWorkspaceManager

    from uwork_kernel.assembly.connectors import build_connector_wiring
    from uwork_kernel.expert.sub_agent_templates import sub_agent_templates
    from uwork_kernel.platform.identity import sign_ticket, ticket_middleware_entry
    from uwork_kernel.transport.client import OfficialClient

    _E2E_MODEL_CALLS.clear()
    platform_db = tmp_path / "platform.db"
    create_platform_schema(platform_db)
    store = PendingReplyStore(platform_db)
    storage = AsyncSQLAlchemyStorage(url=f"sqlite+aiosqlite:///{tmp_path / 'engine.db'}")
    bus = InMemoryMessageBus()

    async def _empty_attachment_tools(
        user_id: str, agent_id: str, session_id: str
    ) -> list[Any]:
        return []

    async def _no_workspace_id(
        _user_id: str, _agent_id: str, _session_id: str
    ) -> str | None:
        return None

    _preheat, _round_factory, extra_agent_tools = build_connector_wiring(
        connectors=SimpleNamespace(),
        pending=None,
        bus=bus,
        workspace_manager=SimpleNamespace(),
        account_id=_E2E_ACCOUNT,
        attachment_tools=_empty_attachment_tools,
        workspace_id_of=_no_workspace_id,
    )
    app = create_app(
        storage=storage,
        message_bus=bus,
        workspace_manager=LocalWorkspaceManager(basedir=str(tmp_path / "workspaces")),
        extra_middlewares=[ticket_middleware_entry(
            _E2E_SECRET, expected_account=_E2E_ACCOUNT,
        )],
        extra_credentials=[_ScriptedCredential],
        extra_agent_tools=extra_agent_tools,
        custom_subagent_templates=sub_agent_templates(),
        enable_index_worker=False,
        enable_scheduler=False,
    )
    ticket = {"x-uwork-kernel-ticket": sign_ticket(_E2E_SECRET, _E2E_ACCOUNT)}

    async def _wait_until(predicate: Any, timeout: float = 15.0) -> Any:
        loop = asyncio.get_running_loop()
        deadline = loop.time() + timeout
        while True:
            value = await predicate()
            if value:
                return value
            if loop.time() >= deadline:
                raise AssertionError(f"等待超时（模型调用：{_E2E_MODEL_CALLS}）")
            await asyncio.sleep(0.05)

    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://kernel",
            headers=ticket,
            trust_env=False,
            timeout=30,
        ) as http:
            cred = await http.post(
                "/credential/",
                json={"data": {"type": "scripted_e2e_credential"}},
            )
            assert cred.status_code == 201, cred.text
            credential_id = cred.json()["credential_id"]
            agent = await http.post(
                "/agent/",
                json={"name": "leader", "system_prompt": "你是 Leader。"},
            )
            assert agent.status_code == 201, agent.text
            leader_agent = agent.json()["agent_id"]
            session = await http.post(
                "/sessions/",
                json={
                    "agent_id": leader_agent,
                    "chat_model_config": {
                        "type": "scripted_e2e_credential",
                        "credential_id": credential_id,
                        "model": "scripted-e2e",
                        "parameters": {},
                    },
                },
            )
            assert session.status_code == 201, session.text
            leader_session = session.json()["session_id"]
            trigger = await http.post(
                "/chat/",
                json={
                    "agent_id": leader_agent,
                    "session_id": leader_session,
                    "input": {
                        "name": "user",
                        "role": "user",
                        "content": [{"type": "text", "text": "请委派研究员确认方案。"}],
                    },
                },
            )
            assert trigger.status_code == 200, trigger.text

        async def _worker_identity() -> tuple[str, str] | None:
            leader_record = await storage.get_session(_E2E_ACCOUNT, "", leader_session)
            if leader_record is None or leader_record.team_id is None:
                return None
            team = await storage.get_team(_E2E_ACCOUNT, leader_record.team_id)
            if team is None or not team.data.members:
                return None
            member = team.data.members[0]
            return member.agent_id, member.session_id

        worker_agent, worker_session = await _wait_until(_worker_identity)

        async def _worker_first_call() -> dict[str, Any] | None:
            return next(
                (call for call in _E2E_MODEL_CALLS if call["role"] == "worker"),
                None,
            )

        first_worker = await _wait_until(_worker_first_call)
        assert "AskUser" in first_worker["tools"], first_worker
        assert first_worker["tools"].count("AskUser") == 1  # 不重复注册

        async def _parked_reply() -> dict[str, Any] | None:
            status = await app.state.session_service.get_session_status(
                _E2E_ACCOUNT, worker_agent, worker_session,
            )
            if str(status) != "awaiting_external_result":
                return None
            official = OfficialClient(app, _E2E_ACCOUNT, secret=_E2E_SECRET)
            history = await official.history(worker_agent, worker_session)
            for message in history.get("messages", []):
                if message.get("role") != "assistant":
                    continue
                blocks = message.get("content") or []
                if any(
                    isinstance(block, dict)
                    and block.get("type") == "tool_call"
                    and block.get("name") == "AskUser"
                    and str(block.get("state")) == "submitted"
                    for block in blocks
                ):
                    return message
            return None

        parked = await _wait_until(_parked_reply)
        reply_id = str(parked["id"])
        assert reply_id
        ask_call_id = next(
            str(block["id"])
            for block in parked["content"]
            if block.get("type") == "tool_call" and block.get("name") == "AskUser"
        )
        store.upsert_started(
            reply_id=reply_id,
            session_id=worker_session,
            space_id="sp-e2e",
            model_id="m-e2e",
            billable=True,
            batch_state="yes",
            admission_status="accepted",
            expires_at=EXPIRES,
        )
        cloud = CloudStub()
        service = ChatHitlService(
            official=OfficialClient(app, _E2E_ACCOUNT, secret=_E2E_SECRET),
            cloud=cloud,
            close=CloseStub(),
            store=store,
            locks=HitlSessionLocks(),
        )

        result = await service.answer(
            worker_session,
            AnswerCommand(
                agent_id=worker_agent,
                reply_id=reply_id,
                results=[AskUserCallAnswers(
                    tool_call_id=ask_call_id,
                    answers=[AskUserAnswerInput(
                        question="选哪个方案？", selected=["A"], other=None,
                    )],
                )],
            ),
        )

        assert result.status == "dispatched"
        assert cloud.calls == [{
            "reply_id": reply_id, "state": "running", "expected_state_version": 3,
        }]
        record = store.get(reply_id)
        assert record is not None and record.run_state == RunState.RESUMED

        async def _worker_completed() -> dict[str, Any] | None:
            official = OfficialClient(app, _E2E_ACCOUNT, secret=_E2E_SECRET)
            history = await official.history(worker_agent, worker_session)
            for message in history.get("messages", []):
                if (
                    message.get("id") == reply_id
                    and str(message.get("finished_reason") or "") == "completed"
                ):
                    return message
            return None

        completed = await _wait_until(_worker_completed)
        blocks = completed["content"]
        result_blocks = [
            block for block in blocks
            if block.get("type") == "tool_result" and block.get("name") == "AskUser"
        ]
        assert result_blocks and str(result_blocks[0].get("state")).lower() == "success"
        answers = (result_blocks[0].get("metadata") or {}).get("answers")
        assert answers and answers[0]["question"] == "选哪个方案？"
        assert answers[0]["selected"] == ["A"]
        assert any(
            block.get("type") == "text" and "worker-done" in str(block.get("text"))
            for block in blocks
        )

        async def _leader_completed() -> bool:
            official = OfficialClient(app, _E2E_ACCOUNT, secret=_E2E_SECRET)
            history = await official.history(leader_agent, leader_session)
            return any(
                message.get("role") == "assistant"
                and str(message.get("finished_reason") or "") == "completed"
                and any(
                    "leader-done" in str(block.get("text") or "")
                    for block in message.get("content") or []
                )
                for message in history.get("messages", [])
            )

        await _wait_until(_leader_completed)
        worker_calls = [c for c in _E2E_MODEL_CALLS if c["role"] == "worker"]
        assert len(worker_calls) >= 2  # 挂起前 + worker 身份回投续接
        assert "AskUser" in worker_calls[-1]["tools"]
        assert worker_calls[-1]["tools"].count("AskUser") == 1
