"""send 空间语义预校验（S1-B 风险③；§3.12.3/§3.18/§3.19.1）。

组织空间（payload `space_id` 或会话绑定的 `business_space_session.space_id`）下的显式
能力引用须过组织批准校验，策略外能力拒 `CAPABILITY_POLICY_DENIED`，且发生在官方
/chat/ 调用之前。
"""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Any

import pytest

from uwork_kernel.capability.assembly import AssemblyInput
from uwork_kernel.capability.references import ReferenceDirectory, ReferenceError
from uwork_kernel.dispatch.send import ChatSendService, SendCommand
from uwork_kernel.platform.db import init_databases, init_install_db

ACCOUNT = "acct-send-space"
CMID = "33333333-3333-4333-8333-333333333333"
CMID2 = "44444444-4444-4444-8444-444444444444"
SKILL_ID = "aaaaaaaaaaaa"
ORG_SPACE = "orgspace0001"


class BombOfficial:
    """send 预校验拒后不应触达官方会话/消息端点。"""

    def __init__(self) -> None:
        self.requests: list[str] = []

    async def list_agents(self) -> list[str]:
        self.requests.append("list_agents")
        return ["agent-1"]

    async def list_sessions(self, agent_id: str) -> list[dict[str, Any]]:
        self.requests.append("list_sessions")
        return [{"id": "session-1", "agent_id": agent_id,
                 "config": {"workspace_id": "ws-1"}}]

    async def find_session(self, workspace_id: str) -> dict[str, Any] | None:
        self.requests.append("find_session")
        return None

    async def ensure_agent(self, name: str) -> str:
        self.requests.append("ensure_agent")
        raise AssertionError("预校验应在官方会话创建前拒绝")

    async def ensure_credential(self, config: dict[str, Any]) -> str:
        raise AssertionError("预校验应在官方会话创建前拒绝")

    async def ensure_session(
        self, agent_id: str, config: dict[str, Any], workspace_id: str | None = None
    ) -> str:
        raise AssertionError("预校验应在官方会话创建前拒绝")

    async def send_chat(
        self, agent_id: str, session_id: str, message: dict[str, Any]
    ) -> dict[str, Any]:
        raise AssertionError("预校验应在官方发送前拒绝")


class StubModelConfig:
    def resolve(self, model_id: str) -> dict[str, Any]:
        raise AssertionError("预校验应在模型解析前拒绝")


def _install_skill(root: Path) -> None:
    directory = root / "capabilities" / "skills" / SKILL_ID
    directory.mkdir(parents=True)
    (directory / "capability.json").write_text(json.dumps({
        "capability_id": SKILL_ID, "kind": "skill", "version": "1.0.0",
        "display_name": "策略外技能"}), encoding="utf-8")
    (directory / "SKILL.md").write_text(
        "---\nname: outside\ndescription: d\n---\nbody", encoding="utf-8")
    with sqlite3.connect(root / "install.db") as conn:
        conn.execute(
            "INSERT INTO business_capability_install (id, capability_id, kind, version,"
            " origin, status, directory, archive_sha256, conflict, references_json,"
            " installed_at, scope) VALUES (?, ?, 'skill', '1.0.0', 'marketplace',"
            " 'installed', ?, ?, '[]', '[]', '2026-12-28T00:00:00+00:00', 'device')",
            (f"ins-{SKILL_ID}", SKILL_ID, f"capabilities/skills/{SKILL_ID}", "0" * 64))


def _seed_org_space(db: Path) -> None:
    with sqlite3.connect(db) as conn:
        conn.execute(
            "INSERT INTO business_space (id, owner_type, owner_id, name, kind,"
            " default_session_id, status, folder_limit, cloud_version, synced_at,"
            " created_at, updated_at) VALUES (?, 'organization', 'org-1', ?, 'normal',"
            " NULL, 'active', 16, 1, '2026-12-28T00:00:00+00:00',"
            " '2026-12-28T00:00:00+00:00', '2026-12-28T00:00:00+00:00')",
            (ORG_SPACE, "组织空间"))


def _directory(tmp_path: Path) -> tuple[Path, Path, ReferenceDirectory]:
    data_root = tmp_path / "data"
    account_dir = tmp_path / "account"
    account_dir.mkdir(parents=True)
    init_databases(account_dir)
    init_install_db(data_root)
    root = data_root
    _install_skill(root)
    _seed_org_space(account_dir / "platform.db")
    policy = {"organization": {"id": "org-1", "status": "active"},
              "allowed_capability_ids": ["bbbbbbbbbbbb"]}
    directory = ReferenceDirectory(
        AssemblyInput(data_root, account_dir),
        org_fetch=lambda _token: policy,
        token=lambda: "",
        secrets=lambda _ref: "configured",
        stdio_injectable=True,
    )
    return data_root, account_dir, directory


def _payload(space_id: str | None) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "text": "用技能",
        "content_parts": [
            {"type": "text", "text": "用技能"},
            {"type": "capability", "capability_id": SKILL_ID, "kind": "skill"},
        ],
        "model_id": "model-1",
        "attachment_ids": [],
    }
    if space_id is not None:
        payload["space_id"] = space_id
    return payload


async def test_send_org_space_reference_validated(tmp_path: Path) -> None:
    _, account_dir, directory = _directory(tmp_path)
    official = BombOfficial()
    service = ChatSendService(
        account_id=ACCOUNT,
        db_path=account_dir / "platform.db",
        official=official,
        spaces=object(),
        model_config=StubModelConfig(),
        references=directory,
    )
    command = SendCommand(
        client_message_id=CMID,
        owner_type="draft",
        owner_id="draft-1",
        payload=_payload(ORG_SPACE),  # type: ignore[arg-type]
    )
    with pytest.raises(ReferenceError) as exc:
        await service.send(command)
    assert exc.value.code == "CAPABILITY_POLICY_DENIED"
    assert "ensure_agent" not in official.requests
    assert official.requests == []


async def test_send_session_resolves_bound_org_space(tmp_path: Path) -> None:
    """会话消息按 business_space_session 绑定的空间判定（不信任缺省空 space_id）。"""
    _, account_dir, directory = _directory(tmp_path)
    with sqlite3.connect(account_dir / "platform.db") as conn:
        conn.execute(
            "INSERT INTO business_space_session (session_id, workspace_id, space_id,"
            " execution_root, device_id, created_at)"
            " VALUES ('session-1', 'ws-1', ?, '/tmp', 'device-1',"
            " '2026-12-28T00:00:00+00:00')",
            (ORG_SPACE,))
    official = BombOfficial()
    service = ChatSendService(
        account_id=ACCOUNT,
        db_path=account_dir / "platform.db",
        official=official,
        spaces=object(),
        model_config=StubModelConfig(),
        references=directory,
    )
    command = SendCommand(
        client_message_id=CMID2,
        owner_type="session",
        owner_id="session-1",
        payload=_payload(None),  # type: ignore[arg-type]
    )
    with pytest.raises(ReferenceError) as exc:
        await service.send(command)
    assert exc.value.code == "CAPABILITY_POLICY_DENIED"
    assert official.requests == ["list_agents", "list_sessions"]
