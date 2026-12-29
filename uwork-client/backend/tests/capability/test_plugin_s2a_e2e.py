"""S2a 端到端（§3.20.7）：标准插件 commands/agents/cli 安装→命令 slash 注入／
子代理官方派发／CLI 审批＋豁免＋凭证→停用撤 PATH；负例缺凭证/未登记 bin。"""

from __future__ import annotations

import asyncio
import json
import os
import stat
import subprocess
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Literal

import httpx
import pytest
from agentscope.credential import CredentialBase
from agentscope.message import TextBlock, ToolCallBlock
from agentscope.model import ChatModelBase, ChatResponse, StructuredResponse
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import BaseModel

from uwork_kernel.api.capabilities import build_cli_runtime_router
from uwork_kernel.api.chat import build_chat_router
from uwork_kernel.api.custom import build_custom_router
from uwork_kernel.capability.assembly import AssemblyInput
from uwork_kernel.capability.cli_runtime import (
    CLI_CREDENTIAL_MISSING,
    CliRuntime,
    cli_spawn_scope,
)
from uwork_kernel.capability.commands import list_command_catalog
from uwork_kernel.capability.plugin_manifest import (
    PLUGIN_SCHEMA_1_1_0,
    discover_components,
)
from uwork_kernel.capability.references import ReferenceDirectory
from uwork_kernel.connector.secrets import ConnectorSecretStore
from uwork_kernel.dispatch.send import ChatSendService, SendCommand
from uwork_kernel.expert.sub_agent_templates import sub_agent_templates
from uwork_kernel.installer.core import CapabilityInstaller
from uwork_kernel.platform.db import init_databases
from uwork_kernel.platform.identity import sign_ticket, ticket_middleware_entry
from uwork_kernel.platform.path_policy import executable_allowed
from uwork_kernel.space.policy import apply_space_policy
from uwork_kernel.transport.messages import user_message

ACCOUNT = "qz4m2xk7ab3c"
SECRET_VALUE = "s2a-cli-secret-should-not-land"
CMID = "77777777-7777-4777-8777-777777777777"
E2E_SECRET = b"s2a-e2e-secret-0123456789abcdef"


def _write_plugin(root: Path) -> Path:
    plugin = root / "cache" / "import-staging" / "tok" / "s2a-plugin"
    cli_dir = plugin / "com.uwork" / "cli"
    (plugin / "com.uwork" / "commands").mkdir(parents=True)
    (plugin / "com.uwork" / "agents").mkdir(parents=True)
    bin_dir = cli_dir / "bin"
    bin_dir.mkdir(parents=True)
    (plugin / "plugin.json").write_text(json.dumps({
        "$schema": PLUGIN_SCHEMA_1_1_0,
        "name": "s2a-plugin",
        "displayName": "S2A 插件",
        "version": "1.0.0",
    }, ensure_ascii=False), encoding="utf-8")
    (plugin / "com.uwork" / "commands" / "status.md").write_text(
        "---\ndescription: 查看状态\nargument-hint: <范围>\n"
        "allowed-tools: Read Write\n---\n# 状态检查\n范围：$ARGUMENTS\n",
        encoding="utf-8",
    )
    (plugin / "com.uwork" / "agents" / "reviewer.md").write_text(
        "---\ndescription: 代码审阅\n---\n"
        "你是审阅者，输出 JSON 形如 {\"ok\": true}。\n",
        encoding="utf-8",
    )
    (cli_dir / "cli.json").write_text(json.dumps({
        "name": "demo-cli",
        "command": "bin/demo-cli",
        "args": ["--mode", "e2e"],
        "env": {"DEMO_PROFILE": "default"},
        "credentials": {"DEMO_TOKEN": "uwork:cli:s2a-plugin:DEMO_TOKEN"},
    }), encoding="utf-8")
    bin_file = bin_dir / "demo-cli"
    bin_file.write_text(
        "#!/bin/sh\necho \"token=$DEMO_TOKEN profile=$DEMO_PROFILE args=$*\"\n",
        encoding="utf-8",
    )
    bin_file.chmod(0o755)
    return plugin


@pytest.fixture
def env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    root = tmp_path / "data-root"
    root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(root))
    account_dir = root / "accounts" / ACCOUNT
    init_databases(account_dir)
    installer = CapabilityInstaller(
        root, scope="account", account_dir=account_dir, before_install=lambda: None)
    app = FastAPI()
    app.include_router(build_custom_router(installer, signing_secret=b"s2a-secret"))
    return root, account_dir, TestClient(app)


def _import_plugin(client: TestClient, plugin: Path) -> str:
    resp = client.post("/v1/capabilities/custom", json={
        "kind": "plugin",
        "payload": {"archive_path": str(plugin)},
        "origin": "custom",
        "confirmed": True,
        "method": "import",
    })
    assert resp.status_code == 200, resp.text
    return str(resp.json()["capability_id"])


class _SendOfficial:
    """会话发送最小官方替身：记录 /chat/ 入参，不触达真实模型。"""

    def __init__(self) -> None:
        self.sent: list[dict[str, Any]] = []
        self.messages = [{"id": "m1", "role": "assistant", "content": []}]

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
        return {"messages": self.messages, "has_more": False, "event_cursor": None}

    async def status(self, agent_id: str, session_id: str) -> dict[str, Any]:
        return {"status": "idle"}

    async def queue(self, agent_id: str, session_id: str) -> list[dict[str, Any]]:
        return []


class _RaiseModels:
    def resolve(self, model_id: str) -> dict[str, Any]:
        raise AssertionError("session 发送不应解析模型")


def test_s2a_plugin_e2e_install_command_cli_and_disable(
    env, monkeypatch: pytest.MonkeyPatch
) -> None:
    root, account_dir, client = env
    plugin_src = _write_plugin(root)
    plugin_id = _import_plugin(client, plugin_src)
    plugin_dir = account_dir / "capabilities" / "plugins" / plugin_id
    assert plugin_dir.is_dir()
    # 导入保留捆绑可执行位（CLI bin 经安装器解包后仍可执行）
    bin_file = plugin_dir / "com.uwork" / "cli" / "bin" / "demo-cli"
    assert stat.S_IMODE(bin_file.stat().st_mode) & 0o111
    comps = discover_components(plugin_dir)
    assert {c.kind for c in comps} == {"command", "agent", "cli"}

    assembly = AssemblyInput(root, account_dir)
    # 1) 命令目录下发（零正文）＋引用目录可选（仅绑定组件插件不因无提取组件被误判不可用）
    catalog = list_command_catalog(assembly)
    assert [row["key"] for row in catalog] == ["s2a-plugin:status"]
    assert "body" not in catalog[0] and "范围：" not in json.dumps(catalog, ensure_ascii=False)
    references = ReferenceDirectory(
        assembly, org_fetch=lambda token: {}, token=lambda: "",
        secrets=lambda ref: "configured", stdio_injectable=True)
    chat_app = FastAPI()
    chat_app.include_router(build_chat_router(
        account_id=ACCOUNT, db_path=account_dir / "platform.db",
        official=object(), spaces=SimpleNamespace(), models=_RaiseModels(),
        references=references,
    ))
    refs_resp = TestClient(chat_app).get(
        "/v1/capabilities/references?owner_type=draft&owner_id=" + CMID)
    assert refs_resp.status_code == 200, refs_resp.text
    refs_body = refs_resp.json()
    plugin_view = next(c for c in refs_body["capabilities"] if c["kind"] == "plugin")
    assert plugin_view["capability_id"] == plugin_id and plugin_view["selectable"] is True
    assert [row["key"] for row in refs_body["commands"]] == ["s2a-plugin:status"]

    # 2) slash 命令发送：正文注入用户消息＋metadata.command
    official = _SendOfficial()
    service = ChatSendService(
        account_id=ACCOUNT, db_path=account_dir / "platform.db",
        official=official, spaces=SimpleNamespace(), model_config=_RaiseModels(),
        references=references,
    )
    command = SendCommand(
        client_message_id=CMID, owner_type="session", owner_id="session-1",
        payload={  # type: ignore[arg-type]
            "text": "/s2a-plugin:status 今日任务",
            "content_parts": [{"type": "text", "text": "/s2a-plugin:status 今日任务"}],
            "model_id": "model-1", "attachment_ids": [],
        },
    )
    record = asyncio.run(service.send(command))
    assert record.status == "accepted", record
    assert len(official.sent) == 1
    sent = official.sent[0]
    assert sent["content"][0]["text"] == "# 状态检查\n范围：今日任务"
    meta = sent["metadata"]
    assert meta["command"]["plugin"] == "s2a-plugin"
    assert meta["command"]["name"] == "status"
    assert meta["command"]["allowed_tools"] == [
        {"tool_name": "Read", "rule_content": None},
        {"tool_name": "Write", "rule_content": None},
    ]
    # user_message 复用确认：注入只经既有消息通路
    built, _ = user_message(CMID, "正文", [], extra_metadata={"command": meta["command"]})
    assert built["metadata"]["command"]["plugin"] == "s2a-plugin"

    # 3) 子代理静态模板（app 级 build_app 注入在单测覆盖；此处验证从已装插件目录聚合）
    state = assembly.state
    templates = sub_agent_templates(
        plugin_dirs=[plugin_dir],
        is_component_enabled=lambda pid, path: state.is_enabled(f"plugin:{pid}:{path}"),
    )
    template = next(t for t in templates if t.type == "s2a-plugin:reviewer")
    rendered = template.system_prompt_template.format(
        team_name="团队", team_description="目标", member_name="审阅者",
        member_description="职责", leader_name="工作台",
    )
    assert "你是审阅者" in rendered and '{"ok": true}' in rendered

    # 4) CLI：缺凭证不注册；推送凭证后 registry＋按需启动载荷；零明文落盘
    store = ConnectorSecretStore()
    runtime = CliRuntime(assembly, secret_fetch=store.fetch)
    missing = runtime.refresh()
    assert missing.entries[0].unavailable_code == CLI_CREDENTIAL_MISSING
    assert runtime.registry()["entries"] == []
    cli_app = FastAPI()
    cli_app.include_router(build_cli_runtime_router(runtime, store))
    cli_client = TestClient(cli_app)
    decls = cli_client.get("/v1/cli-secrets").json()["components"]
    assert decls[0]["keys"][0]["key_ref"] == "uwork:cli:s2a-plugin:DEMO_TOKEN"
    pushed = cli_client.put("/v1/cli-secrets", json={"secrets": {
        "uwork:cli:s2a-plugin:DEMO_TOKEN": SECRET_VALUE,
        "uwork:cli:unknown:X": "drop",
    }})
    assert pushed.status_code == 200 and pushed.json()["stored"] == 1
    registry = cli_client.get("/v1/capabilities/cli").json()
    assert [e["name"] for e in registry["entries"]] == ["demo-cli"]
    assert registry["entries"][0]["bin_path"] == str(bin_file.resolve())
    assert SECRET_VALUE not in json.dumps(registry)
    scope = cli_spawn_scope(plugin_id, "com.uwork/cli/cli.json")
    payload = runtime.spawn_payload(scope)
    assert payload is not None
    assert payload["env"] == {
        "DEMO_PROFILE": "default", "DEMO_TOKEN": SECRET_VALUE}
    assert "DEMO_TOKEN" not in os.environ and "DEMO_PROFILE" not in os.environ
    for path in root.rglob("*"):
        if path.is_file():
            assert SECRET_VALUE.encode() not in path.read_bytes(), path

    # 5) Bash 经官方 PermissionEngine 审批；启动器载荷按需注入凭证到 CLI 进程
    from agentscope.permission import (
        PermissionBehavior,
        PermissionContext,
        PermissionEngine,
        PermissionMode,
    )
    from agentscope.tool import Bash

    space_root = root / "space"
    space_root.mkdir()
    context = PermissionContext(mode=PermissionMode.DEFAULT)
    from agentscope.permission import AdditionalWorkingDirectory

    context.working_directories[str(space_root)] = AdditionalWorkingDirectory(
        path=str(space_root), source="session")
    apply_space_policy(context, execution_root=space_root, folder_paths=[])
    decision = asyncio.run(PermissionEngine(context).check_permission(
        Bash(), {"command": "demo-cli --hello"}))
    assert decision.behavior == PermissionBehavior.ASK
    denied = asyncio.run(PermissionEngine(context).check_permission(
        Bash(), {"command": "demo-cli --token ~/.ssh/id_rsa"}))
    assert denied.behavior == PermissionBehavior.DENY

    managed = root / "managed-bin"
    managed.mkdir()
    shim = managed / "demo-cli"
    shim.write_text(
        f"#!/bin/sh\nexec '{bin_file.resolve()}' \"$@\" '--mode' 'e2e'\n",
        encoding="utf-8")
    shim.chmod(0o755)
    (managed / "registry.json").write_text(json.dumps({"version": 1, "entries": [
        {"name": "demo-cli", "bin_path": str(bin_file.resolve())}]}), encoding="utf-8")
    # 豁免仅精确登记 bin：同目录其他文件/未登记路径仍拒
    assert executable_allowed(str(bin_file.resolve()), root) is True
    assert executable_allowed(str(plugin_dir / "plugin.json"), root) is False
    assert executable_allowed(str(plugin_dir / "com.uwork/cli/cli.json"), root) is False
    proc = subprocess.run(
        ["/bin/sh", "-c", "demo-cli --hello"],
        env={**os.environ, **payload["env"],
             "PATH": f"{managed}{os.pathsep}{os.environ.get('PATH', '')}"},
        capture_output=True, text=True, check=False, timeout=10,
    )
    assert proc.returncode == 0, proc.stderr
    assert f"token={SECRET_VALUE} profile=default args=--hello --mode e2e" in proc.stdout

    # 6) 停用插件：撤 shim 注册并停止发放启动载荷（PATH 入口失效）
    state.set_enabled(plugin_id, False)
    snapshot = runtime.refresh()
    assert snapshot.entries == () and runtime.registry()["entries"] == []
    assert runtime.spawn_payload(scope) is None
    assert "DEMO_TOKEN" not in os.environ and "DEMO_PROFILE" not in os.environ
    (managed / "registry.json").write_text(json.dumps({"version": 1, "entries": []}),
                                         encoding="utf-8")
    assert executable_allowed(str(bin_file.resolve()), root) is False
    # 缺凭证/停用后不再注册；命令目录也随插件停用下降
    assert list_command_catalog(assembly) == []


# —— 真实官方装配：插件子代理模板派发（AgentCreate 使用模板系统提示） ——

_MODEL_CALLS: list[dict[str, Any]] = []


class _ScriptedCredential(CredentialBase):
    type: Literal["s2a_scripted_credential"] = "s2a_scripted_credential"

    @classmethod
    def get_chat_model_class(cls) -> type[ChatModelBase]:
        return _ScriptedModel


class _ScriptedModel(ChatModelBase):
    class Parameters(BaseModel):
        pass

    def __init__(self, **kwargs: Any) -> None:
        super().__init__(**kwargs)
        self.formatter = SimpleNamespace(
            supported_input_media_types=[], input_types=[])

    async def generate_structured_output(
        self, messages: list[Any], structured_model: Any, **kwargs: Any,
    ) -> StructuredResponse:
        return StructuredResponse(content={"title": "S2A 会话"})

    async def _call_api(
        self, model_name: str, messages: list[Any],
        tools: list[dict[str, Any]] | None = None,
        tool_choice: Any = None, **kwargs: Any,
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
        is_leader = "TeamCreate" in tool_names
        if is_leader:
            if "TeamCreate" not in result_names:
                return ChatResponse(content=[ToolCallBlock(
                    id="call-team", name="TeamCreate",
                    input=json.dumps({"name": "s2a-team", "description": "S2A 团队"},
                                     ensure_ascii=False),
                )], is_last=True)
            if "AgentCreate" not in result_names:
                return ChatResponse(content=[ToolCallBlock(
                    id="call-agent", name="AgentCreate",
                    input=json.dumps({
                        "name": "reviewer", "description": "代码审阅",
                        "prompt": "请审阅。", "subagent_type": "s2a-plugin:reviewer",
                    }, ensure_ascii=False),
                )], is_last=True)
            return ChatResponse(content=[TextBlock(type="text", text="leader-done")],
                                is_last=True)
        system_text = " ".join(
            block.text
            for message in messages
            for block in message.get_content_blocks("text")
            if getattr(message, "role", "") == "system"
        )
        _MODEL_CALLS.append({"role": "worker", "system_prompt": system_text})
        return ChatResponse(content=[TextBlock(type="text", text="worker-done")],
                            is_last=True)


async def test_s2a_plugin_agent_dispatched_via_official_template(tmp_path: Path) -> None:
    from agentscope.app import create_app
    from agentscope.app.message_bus import InMemoryMessageBus
    from agentscope.app.storage import AsyncSQLAlchemyStorage
    from agentscope.app.workspace_manager import LocalWorkspaceManager

    _MODEL_CALLS.clear()
    plugin_dir = tmp_path / "plugin"
    (plugin_dir / "com.uwork" / "agents").mkdir(parents=True)
    (plugin_dir / "plugin.json").write_text(json.dumps({
        "$schema": PLUGIN_SCHEMA_1_1_0, "name": "s2a-plugin", "version": "1.0.0",
    }), encoding="utf-8")
    (plugin_dir / "com.uwork" / "agents" / "reviewer.md").write_text(
        "---\ndescription: 代码审阅\n---\n"
        "你是审阅者，输出 JSON 形如 {\"ok\": true}。\n",
        encoding="utf-8",
    )
    templates = sub_agent_templates(plugin_dirs=[plugin_dir])
    storage = AsyncSQLAlchemyStorage(url=f"sqlite+aiosqlite:///{tmp_path / 'engine.db'}")
    bus = InMemoryMessageBus()
    app = create_app(
        storage=storage,
        message_bus=bus,
        workspace_manager=LocalWorkspaceManager(basedir=str(tmp_path / "workspaces")),
        extra_middlewares=[ticket_middleware_entry(E2E_SECRET, expected_account=ACCOUNT)],
        extra_credentials=[_ScriptedCredential],
        custom_subagent_templates=templates,
        enable_index_worker=False,
        enable_scheduler=False,
    )
    ticket = {"x-uwork-kernel-ticket": sign_ticket(E2E_SECRET, ACCOUNT)}

    async def _wait_until(predicate: Any, timeout: float = 15.0) -> Any:
        loop = asyncio.get_running_loop()
        deadline = loop.time() + timeout
        while True:
            value = await predicate()
            if value:
                return value
            if loop.time() >= deadline:
                raise AssertionError(f"等待超时（模型调用：{_MODEL_CALLS}）")
            await asyncio.sleep(0.05)

    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://kernel", headers=ticket, trust_env=False, timeout=30,
        ) as http:
            cred = await http.post(
                "/credential/", json={"data": {"type": "s2a_scripted_credential"}})
            assert cred.status_code == 201, cred.text
            credential_id = cred.json()["credential_id"]
            agent = await http.post(
                "/agent/", json={"name": "leader", "system_prompt": "你是 Leader。"})
            assert agent.status_code == 201, agent.text
            leader_agent = agent.json()["agent_id"]
            session = await http.post("/sessions/", json={
                "agent_id": leader_agent,
                "chat_model_config": {
                    "type": "s2a_scripted_credential",
                    "credential_id": credential_id,
                    "model": "scripted-s2a",
                    "parameters": {},
                },
            })
            assert session.status_code == 201, session.text
            leader_session = session.json()["session_id"]
            trigger = await http.post("/chat/", json={
                "agent_id": leader_agent,
                "session_id": leader_session,
                "input": {
                    "name": "user", "role": "user",
                    "content": [{"type": "text", "text": "请委派审阅者。"}],
                },
            })
            assert trigger.status_code == 200, trigger.text

        async def _worker_created() -> bool:
            leader_record = await storage.get_session(ACCOUNT, "", leader_session)
            if leader_record is None or leader_record.team_id is None:
                return False
            team = await storage.get_team(ACCOUNT, leader_record.team_id)
            return team is not None and bool(team.data.members)

        await _wait_until(_worker_created)

        async def _worker_call() -> dict[str, Any] | None:
            return next((c for c in _MODEL_CALLS if c["role"] == "worker"), None)

        worker_call = await _wait_until(_worker_call)
        assert "你是审阅者" in worker_call["system_prompt"], worker_call
        assert '{"ok": true}' in worker_call["system_prompt"], worker_call
        assert "{{" not in worker_call["system_prompt"]
