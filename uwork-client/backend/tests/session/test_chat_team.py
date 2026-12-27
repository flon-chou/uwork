"""团队详情端点与侧栏过滤判据（设计 §8.14/§8.18；US-CLI-100）。

- GET /v1/chat/{session_id}/team 复用 OfficialClient 公开面：locate_session 定位
  agent_id → list_sessions(agent_id) 单 agent 读本会话视图 → 成员状态经官方 status；
  无团队返回 {"team": null}。
- 侧栏过滤：会话视图 team 的 Leader 会话 id 不等于本会话 id（官方团队机制内
  非 Leader 会话）不进侧栏；Leader 会话与无团队会话照常显示。
"""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from tests.support.schema import create_platform_schema
from uwork_kernel.api.chat import build_chat_router
from uwork_kernel.session.sidebar import ChatSidebarService
from uwork_kernel.session.team import TeamDetailService
from uwork_kernel.transport.client import OfficialClientError

ACCOUNT = "account-team"


def _session_id_of(view: dict[str, Any]) -> str:
    return str(view.get("session", view).get("id") or "")


def _view(
    session_id: str,
    *,
    team: dict[str, Any] | None = None,
    agent_id: str = "a-leader",
) -> dict[str, Any]:
    view: dict[str, Any] = {
        "session": {
            "id": session_id,
            "agent_id": agent_id,
            "config": {
                "name": session_id,
                "chat_model_config": {"model": "qwen-flash"},
            },
            "updated_at": "2026-12-18T00:00:00Z",
        },
        "is_running": False,
        "status": "idle",
    }
    if team is not None:
        view["team"] = team
    return view


def _team(
    *,
    leader_session_id: str = "s-leader",
    members: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    return {
        "team": {
            "id": "team-1",
            "session_id": leader_session_id,
            "data": {
                "members": [
                    {
                        "owner_id": ACCOUNT,
                        "agent_id": "a-worker",
                        "session_id": "s-worker",
                        "role": "created",
                    },
                    {
                        "owner_id": ACCOUNT,
                        "agent_id": "a-invited",
                        "session_id": "s-invited",
                        "role": "invited",
                    },
                ],
            },
        },
        "leader_agent": {"id": "a-leader", "data": {"name": "工作台"}},
        "members": members if members is not None else [
            {
                "agent": {"id": "a-worker", "data": {"name": "检索员"}},
                "session_id": "s-worker",
            },
        ],
    }


class OfficialStub:
    """官方公开面替身：按 agent 分组回放会话视图，记录调用面。"""

    def __init__(
        self,
        agents: dict[str, list[dict[str, Any]]],
        statuses: dict[str, str] | None = None,
        failures: dict[str, int] | None = None,
        histories: dict[str, list[dict[str, Any]]] | None = None,
        history_failures: dict[str, int] | None = None,
    ) -> None:
        self.agents = agents
        self.statuses = statuses or {}
        self.failures = failures or {}
        self.histories = histories or {}
        self.history_failures = history_failures or {}
        self.calls: list[tuple[str, str]] = []

    async def list_agents(self) -> list[str]:
        self.calls.append(("list_agents", ""))
        return list(self.agents)

    async def list_sessions(self, agent_id: str) -> list[dict[str, Any]]:
        self.calls.append(("list_sessions", agent_id))
        return [dict(item) for item in self.agents.get(agent_id, [])]

    async def locate_session(self, session_id: str) -> dict[str, Any] | None:
        self.calls.append(("locate_session", session_id))
        for agent_id, views in self.agents.items():
            for view in views:
                if _session_id_of(view) == session_id:
                    return {**view, "agent_id": agent_id}
        return None

    async def status(self, agent_id: str, session_id: str) -> dict[str, Any]:
        self.calls.append(("status", f"{agent_id}/{session_id}"))
        if session_id in self.failures:
            raise OfficialClientError(
                f"官方调用返回 {self.failures[session_id]}",
                status_code=self.failures[session_id],
            )
        return {"session_id": session_id, "status": self.statuses.get(session_id, "idle")}

    async def history(
        self,
        agent_id: str,
        session_id: str,
        *,
        before: str | None = None,
        limit: int = 200,
    ) -> dict[str, Any]:
        self.calls.append(("history", f"{agent_id}/{session_id}"))
        if session_id in self.history_failures:
            raise OfficialClientError(
                f"官方调用返回 {self.history_failures[session_id]}",
                status_code=self.history_failures[session_id],
            )
        return {"messages": list(self.histories.get(session_id, []))}


def _client(official: OfficialStub, tmp_path: Path) -> TestClient:
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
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
    return TestClient(app)


def test_team_endpoint_returns_leader_and_members(tmp_path: Path) -> None:
    official = OfficialStub(
        {"a-leader": [_view("s-leader", team=_team())]},
        statuses={"s-worker": "running"},
    )
    response = _client(official, tmp_path).get("/v1/chat/s-leader/team")
    assert response.status_code == 200, response.text
    assert response.json() == {
        "team": {
            "id": "team-1",
            "leader": {"agent_id": "a-leader", "session_id": "s-leader", "name": "工作台"},
            "members": [{
                "agent_id": "a-worker",
                "session_id": "s-worker",
                "name": "检索员",
                "status": "running",
                "last_reply_finished_reason": None,
                "role": "created",
            }],
        },
    }
    # 定位后按单 agent 读，不遍历全部 agent；状态取官方 status 读面
    assert ("list_sessions", "a-leader") in official.calls
    assert [call for call in official.calls if call[0] == "list_sessions"] == [
        ("list_sessions", "a-leader"),
    ]
    assert ("status", "a-worker/s-worker") in official.calls
    # active 状态直接展示官方状态，不读成员历史
    assert [call for call in official.calls if call[0] == "history"] == []


def test_team_endpoint_idle_member_reports_last_reply_finished_reason(tmp_path: Path) -> None:
    """官方 status=idle 时补读成员最近助手回复的官方 finished_reason 终态事实。"""
    official = OfficialStub(
        {"a-leader": [_view("s-leader", team=_team())]},
        statuses={"s-worker": "idle"},
        histories={"s-worker": [
            {"role": "assistant", "finished_reason": "completed"},
            {"role": "assistant", "finished_reason": "error"},
        ]},
    )
    response = _client(official, tmp_path).get("/v1/chat/s-leader/team")
    assert response.status_code == 200, response.text
    member = response.json()["team"]["members"][0]
    assert member["status"] == "idle"
    assert member["last_reply_finished_reason"] == "error"
    assert ("history", "a-worker/s-worker") in official.calls


def test_team_endpoint_idle_member_unfinished_latest_reply_has_null_reason(
    tmp_path: Path,
) -> None:
    """最近助手回复未应用 REPLY_END（finished_reason=None）时不回退旧回复终态。"""
    official = OfficialStub(
        {"a-leader": [_view("s-leader", team=_team())]},
        statuses={"s-worker": "idle"},
        histories={"s-worker": [
            {"role": "assistant", "finished_reason": "error"},
            {"role": "assistant", "finished_reason": None},
        ]},
    )
    response = _client(official, tmp_path).get("/v1/chat/s-leader/team")
    assert response.status_code == 200, response.text
    assert response.json()["team"]["members"][0]["last_reply_finished_reason"] is None


def test_team_endpoint_fails_on_non_404_member_history_error(tmp_path: Path) -> None:
    """成员历史读取非 404 失败不是删除证据：整体读取失败。"""
    official = OfficialStub(
        {"a-leader": [_view("s-leader", team=_team())]},
        statuses={"s-worker": "idle"},
        history_failures={"s-worker": 502},
    )
    response = _client(official, tmp_path).get("/v1/chat/s-leader/team")
    assert response.status_code == 502, response.text


def test_team_endpoint_returns_null_without_team(tmp_path: Path) -> None:
    official = OfficialStub({"a-leader": [_view("s-leader")]})
    response = _client(official, tmp_path).get("/v1/chat/s-leader/team")
    assert response.status_code == 200, response.text
    assert response.json() == {"team": None}
    assert [call for call in official.calls if call[0] == "status"] == []


def test_team_endpoint_missing_session_maps_404(tmp_path: Path) -> None:
    official = OfficialStub({"a-leader": []})
    response = _client(official, tmp_path).get("/v1/chat/s-missing/team")
    assert response.status_code == 404, response.text


def test_team_endpoint_skips_incomplete_members_and_uses_record_leader_session(
    tmp_path: Path,
) -> None:
    team = _team(members=[
        {"agent": {"id": "a-worker", "data": {"name": "检索员"}}, "session_id": "s-worker"},
        {"agent": {"id": "a-ghost", "data": {"name": "无会话"}}, "session_id": None},
        {"agent": None, "session_id": "s-orphan"},
    ])
    # 成员会话（借用型成员跑在 source='user' 的 agent 上）也带 team 字段
    borrowed = _view("s-borrowed", team=team, agent_id="a-inviter")
    official = OfficialStub(
        {"a-leader": [_view("s-leader", team=team)], "a-inviter": [borrowed]},
        statuses={"s-worker": "idle"},
    )
    response = _client(official, tmp_path).get("/v1/chat/s-borrowed/team")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["team"]["leader"] == {
        "agent_id": "a-leader",
        "session_id": "s-leader",
        "name": "工作台",
    }
    assert [member["session_id"] for member in body["team"]["members"]] == ["s-worker"]


async def test_team_detail_service_raises_lookup_for_unknown_session() -> None:
    service = TeamDetailService(official=OfficialStub({"a-leader": []}))
    with pytest.raises(LookupError):
        await service.team_detail("s-missing")


async def test_sidebar_hides_non_leader_team_sessions(tmp_path: Path) -> None:
    team = _team()
    official = OfficialStub({
        "a-leader": [
            _view("s-leader", team=team),
            _view("s-plain"),
            _view("s-borrowed", team=team),
        ],
    })
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    spaces = SimpleNamespace(
        list_bindings=lambda: [],
        list_spaces=lambda: [],
        list_archived_sessions=lambda: [],
    )
    view = await ChatSidebarService(
        account_id=ACCOUNT,
        db_path=db_path,
        official=official,
        spaces=spaces,
    ).aggregate()
    ids = [
        item["session"]["id"]
        for group in view["lists_by_agent"]
        for item in group["items"]
    ]
    assert ids == ["s-leader", "s-plain"]


async def test_sidebar_keeps_leader_when_member_listed_in_team(
    tmp_path: Path,
) -> None:
    """Leader 会话视图自身带 team 且 team.session_id 等于本会话 → 保留。"""
    team = _team(members=[
        {"agent": {"id": "a-leader", "data": {"name": "工作台"}}, "session_id": "s-leader"},
    ])
    official = OfficialStub({"a-leader": [_view("s-leader", team=team)]})
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    spaces = SimpleNamespace(
        list_bindings=lambda: [],
        list_spaces=lambda: [],
        list_archived_sessions=lambda: [],
    )
    view = await ChatSidebarService(
        account_id=ACCOUNT,
        db_path=db_path,
        official=official,
        spaces=spaces,
    ).aggregate()
    ids = [
        item["session"]["id"]
        for group in view["lists_by_agent"]
        for item in group["items"]
    ]
    assert ids == ["s-leader"]


def test_team_endpoint_exposes_member_role_for_same_name_disambiguation(
    tmp_path: Path,
) -> None:
    """同名生成/邀请成员经官方 TeamRecord.data.members.role 区分（渲染层只解析 created）。"""
    team = _team(members=[
        {"agent": {"id": "a-worker", "data": {"name": "检索员"}}, "session_id": "s-worker"},
        {"agent": {"id": "a-invited", "data": {"name": "检索员"}}, "session_id": "s-invited"},
    ])
    official = OfficialStub({"a-leader": [_view("s-leader", team=team)]})
    response = _client(official, tmp_path).get("/v1/chat/s-leader/team")
    assert response.status_code == 200, response.text
    members = response.json()["team"]["members"]
    assert [(m["session_id"], m["name"], m["role"]) for m in members] == [
        ("s-worker", "检索员", "created"),
        ("s-invited", "检索员", "invited"),
    ]


def test_team_endpoint_drops_member_on_status_delete_race(tmp_path: Path) -> None:
    """成员已被删除（status 404 删除/解绑竞态）：只丢弃该成员，其余成员与 Leader 照常返回。"""
    team = _team(members=[
        {"agent": {"id": "a-worker", "data": {"name": "检索员"}}, "session_id": "s-worker"},
        {"agent": {"id": "a-invited", "data": {"name": "写手"}}, "session_id": "s-invited"},
    ])
    official = OfficialStub(
        {"a-leader": [_view("s-leader", team=team)]},
        statuses={"s-invited": "running"},
        failures={"s-worker": 404},
    )
    response = _client(official, tmp_path).get("/v1/chat/s-leader/team")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["team"]["leader"] == {
        "agent_id": "a-leader",
        "session_id": "s-leader",
        "name": "工作台",
    }
    assert body["team"]["members"] == [{
        "agent_id": "a-invited",
        "session_id": "s-invited",
        "name": "写手",
        "status": "running",
        "last_reply_finished_reason": None,
        "role": "invited",
    }]


def test_team_endpoint_fails_on_non_404_member_status_error(tmp_path: Path) -> None:
    """成员 status 非 404 失败（5xx/401 等）不是删除证据：整体读取失败，不静默丢成员。"""
    team = _team(members=[
        {"agent": {"id": "a-worker", "data": {"name": "检索员"}}, "session_id": "s-worker"},
        {"agent": {"id": "a-invited", "data": {"name": "写手"}}, "session_id": "s-invited"},
    ])
    official = OfficialStub(
        {"a-leader": [_view("s-leader", team=team)]},
        failures={"s-worker": 502},
    )
    response = _client(official, tmp_path).get("/v1/chat/s-leader/team")
    assert response.status_code == 502, response.text
