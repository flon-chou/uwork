"""S2b 端到端（§3.20.8）：标准插件 hooks 五事件＋沙箱负例＋fail-closed 披露。"""

from __future__ import annotations

import json
import shlex
import shutil
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from agentscope.event import ReplyEndEvent
from agentscope.message import HintBlock, TextBlock, ToolCallBlock, ToolResultState
from agentscope.permission import PermissionBehavior, PermissionDecision
from agentscope.tool import Bash, ToolResponse
from agentscope.types import ReplyFinishedReason
from fastapi import FastAPI
from fastapi.testclient import TestClient

from uwork_kernel.api.chat_errors import chat_http_error
from uwork_kernel.api.custom import build_custom_router
from uwork_kernel.capability.assembly import AssemblyInput
from uwork_kernel.capability.hooks_manifest import (
    HOOKS_REQUEST_DENIED,
    HOOKS_SCHEMA_1_1_0,
    Handler,
)
from uwork_kernel.capability.hooks_middleware import HooksMiddleware
from uwork_kernel.capability.hooks_product import ProductHooks
from uwork_kernel.capability.hooks_registry import HookRegistry
from uwork_kernel.capability.hooks_runtime import HooksDeniedError, run_hook
from uwork_kernel.capability.plugin_manifest import (
    PLUGIN_SCHEMA_1_1_0,
    discover_components,
)
from uwork_kernel.installer.core import CapabilityInstaller
from uwork_kernel.platform.db import init_databases

ACCOUNT = "qz4m2xk7ab3c"
SEATBELT_OK = sys.platform == "darwin" and shutil.which("sandbox-exec") is not None

SESSION_SCRIPT = """cat > /dev/null
echo start >> "$PLUGIN_DATA/session.log"
printf '%s' '{"additional_context":"会话启动上下文"}'
"""
PROMPT_SCRIPT = """input=$(cat)
printf '%s\\n' "$input" >> "$PLUGIN_DATA/prompt.log"
case "$input" in
  *'"prompt":"block-me"'*) printf '%s' '{"decision":"deny","reason":"请求被拦截"}' ;;
  *) printf '%s' '{"additional_context":"提示上下文"}' ;;
esac
"""
PRE_SCRIPT = """input=$(cat)
printf '%s\\n' "$input" >> "$PLUGIN_DATA/pre.log"
case "$input" in
  *'"command":"deny-me"'*) printf '%s' '{"decision":"deny","reason":"工具被拦截"}' ;;
  *'"command":"allow-me"'*) printf '%s' '{"decision":"allow"}' ;;
esac
"""
POST_SCRIPT = """cat > /dev/null
printf '%s' '{"additional_context":"工具结果已审阅"}'
"""
STOP_SCRIPT = """input=$(cat)
printf '%s\\n' "$input" >> "$PLUGIN_DATA/stop.log"
case "$input" in
  *'"continuation_active":true'*) ;;
  *) printf '%s' '{"decision":"continue","reason":"再检查一步"}' ;;
esac
"""


def _hooks_payload() -> dict[str, Any]:
    return {
        "$schema": HOOKS_SCHEMA_1_1_0,
        "hooks": {
            "SessionStart": [{"command": "./hooks/session"}],
            "UserPromptSubmit": [{"command": "./hooks/prompt"}],
            "PreToolUse": [{"command": "./hooks/pre"}],
            "PostToolUse": [{"command": "./hooks/post"}],
            "Stop": [{"command": "./hooks/stop"}],
        },
    }


def _write_plugin(root: Path) -> Path:
    plugin = root / "cache" / "import-staging" / "tok" / "s2b-plugin"
    (plugin / "hooks").mkdir(parents=True)
    (plugin / "plugin.json").write_text(json.dumps({
        "$schema": PLUGIN_SCHEMA_1_1_0,
        "name": "s2b-plugin",
        "displayName": "S2B 插件",
        "version": "1.0.0",
    }, ensure_ascii=False), encoding="utf-8")
    scripts = {
        "session": SESSION_SCRIPT,
        "prompt": PROMPT_SCRIPT,
        "pre": PRE_SCRIPT,
        "post": POST_SCRIPT,
        "stop": STOP_SCRIPT,
    }
    for name, body in scripts.items():
        path = plugin / "hooks" / name
        path.write_text("#!/bin/sh\n" + body, encoding="utf-8")
        path.chmod(0o755)
    (plugin / "hooks.json").write_text(
        json.dumps(_hooks_payload(), ensure_ascii=False), encoding="utf-8"
    )
    return plugin


def _setup(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> tuple[Path, Path, TestClient]:
    root = tmp_path / "data-root"
    root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(root))
    account_dir = root / "accounts" / ACCOUNT
    init_databases(account_dir)
    installer = CapabilityInstaller(
        root, scope="account", account_dir=account_dir, before_install=lambda: None
    )
    app = FastAPI()
    app.include_router(build_custom_router(installer, signing_secret=b"s2b-secret"))
    return root, account_dir, TestClient(app)


def _install_plugin(client: TestClient, plugin: Path) -> str:
    resp = client.post("/v1/capabilities/custom", json={
        "kind": "plugin",
        "payload": {"archive_path": str(plugin)},
        "origin": "custom",
        "confirmed": True,
        "method": "import",
    })
    assert resp.status_code == 200, resp.text
    return str(resp.json()["capability_id"])


class _State:
    def __init__(self) -> None:
        self.session_id = "session-e2e"
        self.blocks: list[Any] = []
        self.cur_iter = 0

    def append_context(self, name: str, blocks: list[Any]) -> None:
        self.blocks.extend(blocks)


class _Agent:
    def __init__(self) -> None:
        self.name = "agent"
        self.state = _State()
        self.react_config = SimpleNamespace(max_iters=8)


@pytest.mark.skipif(not SEATBELT_OK, reason="需要 macOS sandbox-exec")
async def test_s2b_plugin_five_events_end_to_end(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root, account_dir, client = _setup(tmp_path, monkeypatch)
    plugin_id = _install_plugin(client, _write_plugin(root))
    plugin_dir = account_dir / "capabilities" / "plugins" / plugin_id
    assert "hooks" in {c.kind for c in discover_components(plugin_dir)}
    assembly = AssemblyInput(root, account_dir)
    registry = HookRegistry.load(assembly)
    assert set(registry.events) == {
        "SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop"
    }
    plugin_data = root / "plugin-data" / plugin_id
    db_path = account_dir / "platform.db"
    product = ProductHooks.from_assembly(assembly, db_path=db_path)

    # SessionStart：新会话上下文
    assert await product.session_start("session-e2e") == ["会话启动上下文"]
    assert (plugin_data / "session.log").read_text(encoding="utf-8").splitlines() == ["start"]

    # UserPromptSubmit：deny 拒整请求带原因；允许返回上下文
    with pytest.raises(HooksDeniedError) as excinfo:
        await product.user_prompt_submit("session-e2e", "block-me")
    assert excinfo.value.code == HOOKS_REQUEST_DENIED
    assert "请求被拦截" in excinfo.value.message
    assert chat_http_error(excinfo.value).status_code == 403
    assert await product.user_prompt_submit("session-e2e", "hi") == ["提示上下文"]
    assert len((plugin_data / "prompt.log").read_text(encoding="utf-8").splitlines()) == 2

    middleware = HooksMiddleware(lambda: registry, cwd=str(tmp_path))
    agent = _Agent()
    call = SimpleNamespace(id="call-1", name="Bash", state=None)

    async def allow_base(**_kwargs: Any) -> PermissionDecision:
        return PermissionDecision(PermissionBehavior.ALLOW, "engine allow")

    async def ask_base(**_kwargs: Any) -> PermissionDecision:
        return PermissionDecision(PermissionBehavior.ASK, "ask", decision_reason="Mode: default")

    deny = await middleware.on_check_permission(
        agent,
        {"tool_call": call, "tool": Bash(), "tool_input": {"command": "deny-me"}},
        allow_base,
    )
    assert deny.behavior == PermissionBehavior.DENY and "工具被拦截" in deny.message
    allow = await middleware.on_check_permission(
        agent,
        {"tool_call": call, "tool": Bash(), "tool_input": {"command": "allow-me"}},
        ask_base,
    )
    assert allow.behavior == PermissionBehavior.ALLOW
    pre_event = json.loads((plugin_data / "pre.log").read_text(encoding="utf-8").splitlines()[1])
    assert pre_event["tool_profile"] == {"name": "shell", "input": {"command": "allow-me"}}

    # PostToolUse：additional_context 注入官方 HintBlock
    post_call = ToolCallBlock(id="c2", name="Read", input='{"file_path":"/tmp/a.txt"}')
    response = ToolResponse(content=[TextBlock(text="body")], state=ToolResultState.SUCCESS)

    async def acting(**_kwargs: Any) -> Any:
        yield response

    items = [item async for item in middleware.on_acting(agent, {"tool_call": post_call}, acting)]
    assert items == [response]
    assert "工具结果已审阅" in [
        b.hint for b in agent.state.blocks if isinstance(b, HintBlock)
    ]

    # Stop：continue 吞 ReplyEndEvent 续轮（continuation_active 第二次为 true）
    ends = [
        ReplyEndEvent(session_id="session-e2e", reply_id="r1",
                      finished_reason=ReplyFinishedReason.COMPLETED)
        for _ in range(2)
    ]

    async def replying(**_kwargs: Any) -> Any:
        for event in ends:
            yield event

    yielded = [e async for e in middleware.on_reply(agent, {"inputs": None}, replying)]
    assert yielded == [ends[1]]
    assert "再检查一步" in [b.hint for b in agent.state.blocks if isinstance(b, HintBlock)]
    stop_lines = (plugin_data / "stop.log").read_text(encoding="utf-8").splitlines()
    assert '"continuation_active":false' in stop_lines[0]
    assert '"continuation_active":true' in stop_lines[1]

    # INTERRUPTED 不触发 Stop、不可吞
    interrupted = ReplyEndEvent(
        session_id="session-e2e", reply_id="r2",
        finished_reason=ReplyFinishedReason.INTERRUPTED,
    )

    async def interrupted_reply(**_kwargs: Any) -> Any:
        yield interrupted

    got = [e async for e in middleware.on_reply(agent, {"inputs": None}, interrupted_reply)]
    assert got == [interrupted]
    assert len((plugin_data / "stop.log").read_text(encoding="utf-8").splitlines()) == 2


async def _script_plugin(tmp_path: Path, name: str, body: str) -> tuple[Path, Path]:
    plugin = tmp_path / f"plugin-{name}"
    (plugin / "hooks").mkdir(parents=True)
    script = plugin / "hooks" / name
    script.write_text("#!/bin/sh\n" + body, encoding="utf-8")
    script.chmod(0o755)
    data = tmp_path / f"data-{name}"
    return plugin, data


@pytest.mark.skipif(not SEATBELT_OK, reason="需要 macOS sandbox-exec")
async def test_sandbox_negative_outside_write_and_network_denied(tmp_path: Path) -> None:
    outside = tmp_path / "escaped.txt"
    plugin, data = await _script_plugin(
        tmp_path,
        "write-outside",
        "cat > /dev/null\n"
        f"if echo bad > {shlex.quote(str(outside))} 2>/dev/null; then\n"
        "  printf '%s' '{\"additional_context\":\"WROTE_OUTSIDE\"}'\n"
        "else\n"
        "  printf '%s' '{\"additional_context\":\"DENIED_WRITE\"}'\n"
        "fi\n",
    )
    event = {"hook_event_name": "SessionStart", "session_id": "s", "cwd": str(tmp_path)}
    result = await run_hook(Handler("./hooks/write-outside"), event, plugin, data)
    assert result.ok and result.decision == {"additional_context": "DENIED_WRITE"}
    assert not outside.exists()

    net_plugin, net_data = await _script_plugin(
        tmp_path,
        "network",
        "cat > /dev/null\n"
        "if exec 3<>/dev/tcp/127.0.0.1/9 2>/dev/null; then\n"
        "  printf '%s' '{\"additional_context\":\"NETWORK_ALLOWED\"}'\n"
        "else\n"
        "  printf '%s' '{\"additional_context\":\"NETWORK_DENIED\"}'\n"
        "fi\n",
    )
    net_result = await run_hook(
        Handler("./hooks/network"), event, net_plugin, net_data
    )
    assert net_result.ok
    assert net_result.decision == {"additional_context": "NETWORK_DENIED"}


async def test_sandbox_unavailable_fail_closed_with_user_disclosure(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root, account_dir, client = _setup(tmp_path, monkeypatch)
    _install_plugin(client, _write_plugin(root))
    assembly = AssemblyInput(root, account_dir)
    db_path = account_dir / "platform.db"
    product = ProductHooks.from_assembly(assembly, db_path=db_path)
    middleware = HooksMiddleware(
        lambda: HookRegistry.load(assembly), cwd=str(tmp_path)
    )
    from uwork_kernel.sandbox import config as sandbox_config

    class _Unsupported:
        supported = False
        mode = sandbox_config.SandboxMode.UNAVAILABLE
        reason = "unsupported_platform"

    monkeypatch.setattr(sandbox_config, "detect_capability", lambda: _Unsupported())
    with pytest.raises(HooksDeniedError) as excinfo:
        await product.user_prompt_submit("session-e2e", "hi")
    assert "本平台 hooks 不可用" in excinfo.value.message

    async def base(**_kwargs: Any) -> PermissionDecision:
        return PermissionDecision(PermissionBehavior.ALLOW, "engine allow")

    decision = await middleware.on_check_permission(
        _Agent(),
        {
            "tool_call": SimpleNamespace(id="c1", name="Bash", state=None),
            "tool": Bash(),
            "tool_input": {"command": "allow-me"},
        },
        base,
    )
    assert decision.behavior == PermissionBehavior.DENY
    assert "本平台 hooks 不可用" in decision.message
