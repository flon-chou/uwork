"""组织空间批准门覆盖插件绑定组件（A1；§3.20.2 唯一解析点 / DEC-4 闭合）。

绑定组件可用性派生自 references 单源解析（组织空间策略外插件其 hooks/命令/CLI/子代理
均不加载/不展开/不注册）。
"""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from agentscope.permission import PermissionBehavior, PermissionDecision

from tests.dispatch.test_chat_edit import (
    RecordingMessageBus,
    RecordingOfficialClient,
    RecordingStorage,
    msg,
)
from uwork_kernel.capability.assembly import AssemblyInput
from uwork_kernel.capability.cli_runtime import CliRuntime
from uwork_kernel.capability.commands import list_command_catalog, prepare_user_message
from uwork_kernel.capability.hooks_manifest import HOOKS_SCHEMA_1_1_0
from uwork_kernel.capability.hooks_registry import load_hook_registry
from uwork_kernel.capability.plugin_manifest import PLUGIN_SCHEMA_1_1_0
from uwork_kernel.capability.references import ReferenceDirectory, plugin_gate
from uwork_kernel.capability.round import CapabilityRoundMiddleware
from uwork_kernel.capability.skill_store import SkillStore
from uwork_kernel.dispatch.edit import ChatEditService, EditResendCommand
from uwork_kernel.dispatch.send import ChatSendService, SendCommand
from uwork_kernel.expert.sub_agent_templates import sub_agent_templates
from uwork_kernel.platform.db import init_databases, init_install_db
from uwork_kernel.session.contract import ChatSendPayload

ACCOUNT = "acct-org-bindings"
ORG_SPACE = "orgspace0001"
ORG_ID = "org-1"
PLUGIN_ID = "aaaaaaaaaaaa"
PLUGIN_NAME = "demo-plugin"
CMID = "88888888-8888-4888-8888-888888888888"
CMID_EDIT = "99999999-9999-4999-8999-999999999999"


def _seed_org_space(db: Path) -> None:
    with sqlite3.connect(db) as conn:
        conn.execute(
            "INSERT INTO business_space (id, owner_type, owner_id, name, kind,"
            " default_session_id, status, folder_limit, cloud_version, synced_at,"
            " created_at, updated_at) VALUES (?, 'organization', ?, ?, 'normal',"
            " NULL, 'active', 16, 1, '2026-12-28T00:00:00+00:00',"
            " '2026-12-28T00:00:00+00:00', '2026-12-28T00:00:00+00:00')",
            (ORG_SPACE, ORG_ID, "组织空间"))


def _install_row(data_root: Path, origin: str = "custom") -> None:
    with sqlite3.connect(data_root / "install.db") as conn:
        conn.execute(
            "INSERT INTO business_capability_install (id, capability_id, kind, version,"
            " origin, status, directory, archive_sha256, conflict, references_json,"
            " installed_at, scope) VALUES (?, ?, 'plugin', '1.0.0', ?, 'installed', ?,"
            " ?, '[]', '[]', '2026-12-28T00:00:00+00:00', 'device')",
            (f"ins-{PLUGIN_ID}", PLUGIN_ID, origin,
             f"capabilities/plugins/{PLUGIN_ID}", "0" * 64))


def _env(
    tmp_path: Path, monkeypatch: Any
) -> tuple[Path, Path, AssemblyInput]:
    data_root = tmp_path / "data"
    data_root.mkdir()
    account_dir = tmp_path / "account"
    monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
    init_databases(account_dir)
    init_install_db(data_root)
    _seed_org_space(account_dir / "platform.db")
    return data_root, account_dir, AssemblyInput(data_root, account_dir)


def _plugin(
    data_root: Path,
    *,
    hooks: bool = False,
    command: bool = False,
    agent: bool = False,
    cli: bool = False,
) -> Path:
    directory = data_root / "capabilities" / "plugins" / PLUGIN_ID
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "capability.json").write_text(json.dumps({
        "capability_id": PLUGIN_ID, "kind": "plugin", "version": "1.0.0",
        "display_name": "组织门插件",
    }), encoding="utf-8")
    (directory / "plugin.json").write_text(json.dumps({
        "$schema": PLUGIN_SCHEMA_1_1_0, "name": PLUGIN_NAME, "version": "1.0.0",
    }), encoding="utf-8")
    if hooks:
        (directory / "hooks").mkdir()
        script = directory / "hooks" / "check"
        script.write_text("#!/bin/sh\ncat > /dev/null\n", encoding="utf-8")
        script.chmod(0o755)
        (directory / "hooks.json").write_text(json.dumps({
            "$schema": HOOKS_SCHEMA_1_1_0,
            "hooks": {"SessionStart": [{"command": "./hooks/check"}]},
        }), encoding="utf-8")
    if command:
        target = directory / "com.uwork" / "commands" / "status.md"
        target.parent.mkdir(parents=True)
        target.write_text("---\ndescription: 状态\n---\n# 命令正文", encoding="utf-8")
    if agent:
        target = directory / "com.uwork" / "agents" / "reviewer.md"
        target.parent.mkdir(parents=True)
        target.write_text(
            "---\ndescription: 审阅\n---\n你是审阅者。", encoding="utf-8")
    if cli:
        cli_dir = directory / "com.uwork" / "cli"
        (cli_dir / "bin").mkdir(parents=True)
        (cli_dir / "cli.json").write_text(json.dumps({
            "name": "demo-cli", "command": "bin/demo-cli",
        }), encoding="utf-8")
        binary = cli_dir / "bin" / "demo-cli"
        binary.write_text("#!/bin/sh\necho ok\n", encoding="utf-8")
        binary.chmod(0o755)
    _install_row(data_root)
    return directory


def _policy() -> dict[str, Any]:
    return {
        "organization": {"id": ORG_ID, "status": "active"},
        "allowed_capability_ids": [PLUGIN_ID],
        "custom_capability_disabled": 1,
    }


def _directory(assembly: AssemblyInput, *, fail: bool = False) -> ReferenceDirectory:
    def fetch(_token: str) -> dict[str, object] | None:
        if fail:
            raise OSError("组织策略不可达")
        return _policy()

    return ReferenceDirectory(
        assembly,
        org_fetch=fetch,
        token=lambda: "",
        secrets=lambda _ref: "configured",
        stdio_injectable=True,
    )


async def test_org_space_excluded_plugin_hooks_not_loaded(
    tmp_path: Path, monkeypatch: Any
) -> None:
    data_root, _, assembly = _env(tmp_path, monkeypatch)
    _plugin(data_root, hooks=True)
    directory = _directory(assembly)
    assert PLUGIN_ID in await directory.usable_plugins()
    assert await directory.usable_plugins(space_id=ORG_SPACE) == set()
    personal = await load_hook_registry(assembly, directory)
    assert [b.plugin_id for b in personal.bindings("SessionStart")] == [PLUGIN_ID]
    org = await load_hook_registry(assembly, directory, space_id=ORG_SPACE)
    assert org.bindings("SessionStart") == ()


async def test_org_space_policy_failure_fails_closed_for_bindings(
    tmp_path: Path, monkeypatch: Any
) -> None:
    data_root, _, assembly = _env(tmp_path, monkeypatch)
    _plugin(data_root, hooks=True, command=True)
    directory = _directory(assembly, fail=True)
    assert await plugin_gate(directory, space_id=ORG_SPACE) == set()
    personal = await plugin_gate(directory, space_id=None)
    assert personal is not None and PLUGIN_ID in personal


async def test_org_space_excluded_plugin_command_not_expanded(
    tmp_path: Path, monkeypatch: Any
) -> None:
    data_root, _, assembly = _env(tmp_path, monkeypatch)
    _plugin(data_root, command=True)
    directory = _directory(assembly)
    personal = await plugin_gate(directory, space_id=None)
    assert personal is not None and PLUGIN_ID in personal
    prepared = prepare_user_message(
        assembly, "/demo-plugin:status", [{"type": "text", "text": "/demo-plugin:status"}],
        allowed_plugins=personal)
    assert prepared.text == "# 命令正文" and prepared.extra_metadata is not None
    assert [row["key"] for row in list_command_catalog(
        assembly, allowed_plugins=personal)] == ["demo-plugin:status"]

    org = await plugin_gate(directory, space_id=ORG_SPACE)
    assert org == set()
    blocked = prepare_user_message(
        assembly, "/demo-plugin:status 参数",
        [{"type": "text", "text": "/demo-plugin:status 参数"}],
        allowed_plugins=org)
    assert blocked.text == "/demo-plugin:status 参数"
    assert blocked.extra_metadata is None
    assert list_command_catalog(assembly, allowed_plugins=org) == []


class _SendOfficial:
    """发送最小官方替身：记录 /chat/ 入参，不触达真实模型。"""

    def __init__(self) -> None:
        self.sent: list[dict[str, Any]] = []

    async def list_agents(self) -> list[str]:
        return ["agent-1"]

    async def list_sessions(self, agent_id: str) -> list[dict[str, Any]]:
        return [{"id": "session-1", "agent_id": agent_id,
                 "config": {"workspace_id": "ws-1"}}]

    async def send_chat(self, agent_id: str, session_id: str,
                        message: dict[str, Any]) -> dict[str, Any]:
        self.sent.append(message)
        return {"status": "queued", "session_id": session_id, "queue_item_id": "q1"}

    async def history(self, agent_id: str, session_id: str, *,
                      before: str | None = None, limit: int = 200) -> dict[str, Any]:
        return {"messages": [], "has_more": False, "event_cursor": None}

    async def status(self, agent_id: str, session_id: str) -> dict[str, Any]:
        return {"status": "idle"}

    async def queue(self, agent_id: str, session_id: str) -> list[dict[str, Any]]:
        return []


class _Models:
    def resolve(self, model_id: str) -> dict[str, Any]:
        raise AssertionError("命令未展开时不应解析模型")


async def test_send_org_space_excluded_plugin_command_not_expanded(
    tmp_path: Path, monkeypatch: Any
) -> None:
    data_root, account_dir, assembly = _env(tmp_path, monkeypatch)
    _plugin(data_root, command=True)
    directory = _directory(assembly)
    official = _SendOfficial()
    service = ChatSendService(
        account_id=ACCOUNT, db_path=account_dir / "platform.db",
        official=official, spaces=object(), model_config=_Models(),
        references=directory)
    record = await service.send(SendCommand(
        client_message_id=CMID, owner_type="session", owner_id="session-1",
        payload={  # type: ignore[arg-type]
            "text": "/demo-plugin:status 参数",
            "content_parts": [{"type": "text", "text": "/demo-plugin:status 参数"}],
            "model_id": "model-1", "space_id": ORG_SPACE, "attachment_ids": [],
        }))
    assert record.status == "accepted"
    sent = official.sent[0]
    assert sent["content"][0]["text"] == "/demo-plugin:status 参数"
    assert "command" not in (sent.get("metadata") or {})


async def test_edit_org_space_excluded_plugin_command_not_expanded(
    tmp_path: Path, monkeypatch: Any
) -> None:
    data_root, account_dir, assembly = _env(tmp_path, monkeypatch)
    _plugin(data_root, command=True)
    directory = _directory(assembly)
    with sqlite3.connect(account_dir / "platform.db") as conn:
        conn.execute(
            "INSERT INTO business_space_session (session_id, workspace_id, space_id,"
            " execution_root, device_id, created_at) VALUES ('s-1', 'ws-1', ?,"
            " '/tmp', 'device-1', '2026-12-28T00:00:00+00:00')", (ORG_SPACE,))
    storage = RecordingStorage(messages=[
        msg("u1", "user", "问题一"),
        msg("a1", "assistant", "回答一"),
        msg("u2", "user", "问题二"),
    ])
    official = RecordingOfficialClient(
        session_id="s-1", queue_item_id="q-new", workspace_id="uwdraft_x")
    service = ChatEditService(
        account_id=ACCOUNT, db_path=account_dir / "platform.db",
        storage=storage, official=official, bus=RecordingMessageBus(),
        references=directory)
    result = await service.edit_and_resend(EditResendCommand(
        client_message_id=CMID_EDIT, session_id="s-1", target_message_id="u2",
        payload=ChatSendPayload(text="/demo-plugin:status 参数", model_id="m-1")))
    assert result.status == "accepted"
    sent = next(r for r in official.requests if r["path"] == "/chat/")["input"]
    assert sent["content"][0]["text"] == "/demo-plugin:status 参数"
    assert "command" not in (sent.get("metadata") or {})


async def test_org_space_excluded_plugin_cli_not_registered(
    tmp_path: Path, monkeypatch: Any
) -> None:
    data_root, _, assembly = _env(tmp_path, monkeypatch)
    _plugin(data_root, cli=True)
    directory = _directory(assembly)
    personal = await plugin_gate(directory, space_id=None)
    personal_runtime = CliRuntime(assembly, env={})
    assert [e.name for e in personal_runtime.refresh(
        allowed_plugins=personal).entries] == ["demo-cli"]
    org = await plugin_gate(directory, space_id=ORG_SPACE)
    assert org == set()
    org_runtime = CliRuntime(assembly, env={})
    assert org_runtime.refresh(allowed_plugins=org).entries == ()
    assert org_runtime.registry()["entries"] == []


async def test_org_space_excluded_plugin_subagent_not_loaded(
    tmp_path: Path, monkeypatch: Any
) -> None:
    data_root, account_dir, assembly = _env(tmp_path, monkeypatch)
    plugin_dir = _plugin(data_root, agent=True)
    directory = _directory(assembly)
    personal = await plugin_gate(directory, space_id=None)
    personal_types = {
        t.type for t in sub_agent_templates(
            plugin_dirs=[plugin_dir], allowed_plugins=personal)
    }
    assert f"{PLUGIN_NAME}:reviewer" in personal_types
    org = await plugin_gate(directory, space_id=ORG_SPACE)
    org_types = {
        t.type for t in sub_agent_templates(
            plugin_dirs=[plugin_dir], allowed_plugins=org)
    }
    assert f"{PLUGIN_NAME}:reviewer" not in org_types


class _OrgSpaces:
    def workspace_space_status(self, workspace_id: str) -> tuple[str, str]:
        return (ORG_SPACE, "active")


async def test_org_space_excluded_plugin_subagent_denied_at_agent_create(
    tmp_path: Path, monkeypatch: Any
) -> None:
    data_root, account_dir, assembly = _env(tmp_path, monkeypatch)
    _plugin(data_root, agent=True)
    directory = _directory(assembly)
    middleware = CapabilityRoundMiddleware(
        directory=directory,
        skill_store=SkillStore(account_dir / "skills", directory),
        account_id=ACCOUNT,
        db_path=account_dir / "platform.db",
        session_id="s-1",
        agent_id="agent-1",
        workspace=SimpleNamespace(workspace_id="ws-1"),
        bus=object(),
        spaces=_OrgSpaces(),
    )

    async def next_handler(**_: Any) -> PermissionDecision:
        return PermissionDecision(behavior=PermissionBehavior.ALLOW, message="")

    call = SimpleNamespace(id="call-1", name="AgentCreate")
    decision = await middleware.on_check_permission(
        SimpleNamespace(),
        {"tool_call": call, "tool_input": {"subagent_type": f"{PLUGIN_NAME}:reviewer"}},
        next_handler,
    )
    assert decision.behavior == PermissionBehavior.DENY
