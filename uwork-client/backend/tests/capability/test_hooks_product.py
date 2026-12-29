"""产品层自挂：SessionStart / UserPromptSubmit 与 send.py 整请求拒绝。"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from uwork_kernel.api.chat_errors import chat_http_error
from uwork_kernel.capability.assembly import AssemblyInput
from uwork_kernel.capability.hooks_manifest import (
    HOOKS_REQUEST_DENIED,
    HOOKS_SCHEMA_1_1_0,
)
from uwork_kernel.capability.hooks_product import ProductHooks, append_hook_context
from uwork_kernel.capability.hooks_runtime import HookAggregate, HooksDeniedError
from uwork_kernel.capability.plugin_manifest import PLUGIN_SCHEMA_1_1_0
from uwork_kernel.capability.user_hooks import save_user_hooks
from uwork_kernel.dispatch.send import ChatSendService, SendCommand
from uwork_kernel.platform.db import init_databases

PLUGIN_ID = "aaaaaaaaaaaa"
ACCOUNT = "qz4m2xk7ab3c"
CMID = "55555555-5555-4555-8555-555555555555"
CMID2 = "66666666-6666-4666-8666-666666666666"

SESSION_CTX = "cat > /dev/null\nprintf '%s' '{\"additional_context\":\"会话上下文\"}'\n"
PROMPT_CTX = "cat > /dev/null\nprintf '%s' '{\"additional_context\":\"提示上下文\"}'\n"
PROMPT_DENY = (
    "cat > /dev/null\nprintf '%s' '{\"decision\":\"deny\",\"reason\":\"内容不符合规范\"}'\n"
)


class _FakeOfficial:
    def __init__(self) -> None:
        self.messages: list[dict[str, Any]] = []
        self.sessions: list[dict[str, Any]] = [
            {"id": "session-1", "agent_id": "agent-1", "config": {"workspace_id": "existing"}}
        ]

    async def list_agents(self) -> list[str]:
        return ["agent-1"]

    async def ensure_agent(self, name: str) -> str:
        return "agent-1"

    async def ensure_credential(self, config: dict[str, Any]) -> str:
        return "cred-1"

    async def ensure_session(
        self, agent_id: str, config: dict[str, Any], workspace_id: str | None = None
    ) -> str:
        self.sessions = [
            {"id": "session-1", "agent_id": agent_id, "config": {"workspace_id": workspace_id}}
        ]
        return "session-1"

    async def list_sessions(self, agent_id: str) -> list[dict[str, Any]]:
        return self.sessions

    async def update_session_permission(
        self, agent_id: str, session_id: str, mode: str
    ) -> dict[str, Any]:
        return {"permission_mode": mode}

    async def send_chat(
        self, agent_id: str, session_id: str, message: dict[str, Any]
    ) -> dict[str, Any]:
        self.messages.append(message)
        return {"status": "queued", "session_id": session_id, "queue_item_id": "q1"}

    async def history(
        self, agent_id: str, session_id: str, *, before: str | None = None, limit: int = 200
    ) -> dict[str, Any]:
        return {"messages": self.messages, "has_more": False, "event_cursor": None}

    async def status(self, agent_id: str, session_id: str) -> dict[str, Any]:
        return {"status": "idle"}

    async def queue(self, agent_id: str, session_id: str) -> list[dict[str, Any]]:
        return []


class _FakeSpaces:
    def prepare_session_binding(
        self, space_id: str | None, *, owner_key: str, workspace_id: str
    ) -> object:
        return {"space_id": space_id or "space-default"}

    def bind_prepared(self, session_id: str, prepared: object) -> None:
        return None

    def discard_prepared(self, prepared: object) -> None:
        return None


class _FakeModels:
    def resolve(self, model_id: str) -> dict[str, Any]:
        return {
            "type": "uwork_gateway_model",
            "credential_id": "cred-platform",
            "model": model_id,
            "model_class": "",
            "parameters": {},
        }


def _setup(
    tmp_path: Path,
    scripts: dict[str, str],
    hooks: dict[str, list[dict[str, Any]]],
) -> tuple[AssemblyInput, Path]:
    data_root = tmp_path / "data"
    data_root.mkdir()
    account_dir = tmp_path / "account"
    init_databases(account_dir)
    plugin = account_dir / "capabilities" / "plugins" / PLUGIN_ID
    (plugin / "hooks").mkdir(parents=True)
    (plugin / "plugin.json").write_text(
        json.dumps({"$schema": PLUGIN_SCHEMA_1_1_0, "name": "hooks-test", "version": "1.0.0"}),
        encoding="utf-8",
    )
    for name, body in scripts.items():
        path = plugin / "hooks" / name
        path.write_text("#!/bin/sh\n" + body, encoding="utf-8")
        path.chmod(0o755)
    (plugin / "hooks.json").write_text(
        json.dumps({"$schema": HOOKS_SCHEMA_1_1_0, "hooks": hooks}, ensure_ascii=False),
        encoding="utf-8",
    )
    return AssemblyInput(data_root, account_dir), data_root


def _command(
    *, cmid: str = CMID, owner_type: str = "session", text: str = "你好"
) -> SendCommand:
    return SendCommand(
        client_message_id=cmid,
        owner_type=owner_type,
        owner_id="session-1" if owner_type == "session" else "draft-1",
        payload={
            "text": text,
            "model_id": "model-1",
            "space_id": "space-1",
            "attachment_ids": [],
        },
    )


async def test_session_start_returns_context(tmp_path: Path) -> None:
    assembly, _ = _setup(
        tmp_path,
        {"session": SESSION_CTX},
        {"SessionStart": [{"command": "./hooks/session"}]},
    )
    hooks = ProductHooks.from_assembly(assembly, db_path=assembly.account_dir / "platform.db")
    contexts = await hooks.session_start("session-1")
    assert contexts == ["会话上下文"]
    assert await hooks.user_prompt_submit("session-1", "hi") == []


async def test_user_prompt_submit_deny_blocks_request_in_send(tmp_path: Path) -> None:
    assembly, _ = _setup(
        tmp_path,
        {"prompt": PROMPT_DENY},
        {"UserPromptSubmit": [{"command": "./hooks/prompt"}]},
    )
    hooks = ProductHooks.from_assembly(assembly, db_path=assembly.account_dir / "platform.db")
    official = _FakeOfficial()
    service = ChatSendService(
        account_id=ACCOUNT,
        db_path=assembly.account_dir / "platform.db",
        official=official,
        spaces=_FakeSpaces(),
        model_config=_FakeModels(),
        hooks=hooks,
    )
    with pytest.raises(HooksDeniedError) as excinfo:
        await service.send(_command())
    assert excinfo.value.code == HOOKS_REQUEST_DENIED
    assert "内容不符合规范" in excinfo.value.message
    assert official.messages == []
    assert service.get(CMID).status == "prepared"
    http = chat_http_error(excinfo.value)
    assert http.status_code == 403
    assert http.detail["code"] == HOOKS_REQUEST_DENIED  # type: ignore[index]


async def test_user_prompt_submit_context_flows_to_message_metadata(tmp_path: Path) -> None:
    assembly, _ = _setup(
        tmp_path,
        {"prompt": PROMPT_CTX},
        {"UserPromptSubmit": [{"command": "./hooks/prompt"}]},
    )
    hooks = ProductHooks.from_assembly(assembly, db_path=assembly.account_dir / "platform.db")
    official = _FakeOfficial()
    service = ChatSendService(
        account_id=ACCOUNT,
        db_path=assembly.account_dir / "platform.db",
        official=official,
        spaces=_FakeSpaces(),
        model_config=_FakeModels(),
        hooks=hooks,
    )
    record = await service.send(_command())
    assert record.status == "accepted"
    assert official.messages[0]["metadata"]["hook_context"] == ["提示上下文"]
    # metadata 追加辅助：不覆盖已有上下文
    message: dict[str, Any] = {}
    append_hook_context(message, ["a"])
    append_hook_context(message, ["b"])
    assert message["metadata"]["hook_context"] == ["a", "b"]


async def test_session_start_runs_once_for_new_session(tmp_path: Path) -> None:
    assembly, data_root = _setup(
        tmp_path,
        {"session": SESSION_CTX + 'echo hit >> "$PLUGIN_DATA/start.log"\n'},
        {"SessionStart": [{"command": "./hooks/session"}]},
    )
    hooks = ProductHooks.from_assembly(assembly, db_path=assembly.account_dir / "platform.db")
    official = _FakeOfficial()
    service = ChatSendService(
        account_id=ACCOUNT,
        db_path=assembly.account_dir / "platform.db",
        official=official,
        spaces=_FakeSpaces(),
        model_config=_FakeModels(),
        hooks=hooks,
    )
    first = await service.send(_command(cmid=CMID, owner_type="draft"))
    assert first.status == "accepted"
    assert official.messages[0]["metadata"]["hook_context"] == ["会话上下文"]
    log = data_root / "plugin-data" / PLUGIN_ID / "start.log"
    assert len(log.read_text(encoding="utf-8").splitlines()) == 1
    second = await service.send(_command(cmid=CMID2, owner_type="session"))
    assert second.status == "accepted"
    assert "hook_context" not in official.messages[1]["metadata"]
    assert len(log.read_text(encoding="utf-8").splitlines()) == 1



async def test_user_prompt_submit_failure_does_not_block(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    assembly, _ = _setup(
        tmp_path,
        {"prompt": PROMPT_CTX},
        {"UserPromptSubmit": [{"command": "./hooks/prompt"}]},
    )

    async def failed_event(*_args: Any, **_kwargs: Any) -> HookAggregate:
        return HookAggregate(failed=True, decision=None, contexts=("提示上下文",))

    monkeypatch.setattr("uwork_kernel.capability.hooks_product.run_event", failed_event)
    hooks = ProductHooks.from_assembly(assembly, db_path=assembly.account_dir / "platform.db")
    assert await hooks.user_prompt_submit("session-1", "hi") == ["提示上下文"]


async def test_user_prompt_submit_explicit_deny_blocks(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    assembly, _ = _setup(
        tmp_path,
        {"prompt": PROMPT_DENY},
        {"UserPromptSubmit": [{"command": "./hooks/prompt"}]},
    )

    async def denied_event(*_args: Any, **_kwargs: Any) -> HookAggregate:
        return HookAggregate(decision="deny", reasons=("内容不符合规范",))

    monkeypatch.setattr("uwork_kernel.capability.hooks_product.run_event", denied_event)
    hooks = ProductHooks.from_assembly(assembly, db_path=assembly.account_dir / "platform.db")
    with pytest.raises(HooksDeniedError) as excinfo:
        await hooks.user_prompt_submit("session-1", "hi")
    assert excinfo.value.code == HOOKS_REQUEST_DENIED
    assert "内容不符合规范" in excinfo.value.message


async def test_user_prompt_submit_failing_hook_does_not_block_send(tmp_path: Path) -> None:
    assembly, _ = _setup(
        tmp_path,
        {"prompt": "cat > /dev/null\nexit 3\n"},
        {"UserPromptSubmit": [{"command": "./hooks/prompt"}]},
    )
    hooks = ProductHooks.from_assembly(assembly, db_path=assembly.account_dir / "platform.db")
    official = _FakeOfficial()
    service = ChatSendService(
        account_id=ACCOUNT,
        db_path=assembly.account_dir / "platform.db",
        official=official,
        spaces=_FakeSpaces(),
        model_config=_FakeModels(),
        hooks=hooks,
    )
    record = await service.send(_command())
    assert record.status == "accepted"
    assert "hook_context" not in official.messages[0]["metadata"]


_RECORD_USER = (
    'input=$(cat)\n'
    'printf \'%s\\n\' "$input" >> "$HOOK_DATA/events.log"\n'
)


def _user_hooks(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    hooks: dict[str, list[dict[str, Any]]],
) -> tuple[ProductHooks, Path]:
    data_root = tmp_path / "user-data"
    monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
    account_dir = data_root / "accounts" / ACCOUNT
    init_databases(account_dir)
    save_user_hooks(ACCOUNT, {"hooks": hooks})
    assembly = AssemblyInput(data_root, account_dir)
    product = ProductHooks.from_assembly(
        assembly, db_path=account_dir / "platform.db"
    )
    return product, account_dir / "hook-data"


def _logged_events(data_dir: Path) -> list[dict[str, Any]]:
    lines = (data_dir / "events.log").read_text(encoding="utf-8").splitlines()
    return [json.loads(line) for line in lines]


async def test_session_end_emits_reason_for_delete_and_archive(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    hooks, data_dir = _user_hooks(
        tmp_path, monkeypatch,
        {"SessionEnd": [{"hooks": [{"type": "command", "command": _RECORD_USER}]}]},
    )
    await hooks.session_end("session-9", "delete")
    await hooks.session_end("session-9", "archive")
    events = _logged_events(data_dir)
    assert [
        (item["hook_event_name"], item["session_id"], item["reason"])
        for item in events
    ] == [
        ("SessionEnd", "session-9", "delete"),
        ("SessionEnd", "session-9", "archive"),
    ]


async def test_notification_emits_type_without_decision(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    hooks, data_dir = _user_hooks(
        tmp_path, monkeypatch,
        {"Notification": [{"hooks": [{"type": "command", "command": _RECORD_USER}]}]},
    )
    await hooks.notification("session-9", "permission_prompt", message="等待权限确认")
    await hooks.notification("session-9", "needs_input", message="需要用户输入")
    events = _logged_events(data_dir)
    assert [
        (item["hook_event_name"], item["notification_type"], item["message"])
        for item in events
    ] == [
        ("Notification", "permission_prompt", "等待权限确认"),
        ("Notification", "needs_input", "需要用户输入"),
    ]


async def test_pre_model_switch_deny_returns_reason(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    body = _RECORD_USER + 'printf \'%s\' \'{"decision":"deny","reason":"禁止切换"}\'\n'
    hooks, data_dir = _user_hooks(
        tmp_path, monkeypatch,
        {"PreModelSwitch": [{"hooks": [{"type": "command", "command": body}]}]},
    )
    reason = await hooks.pre_model_switch("session-9", from_model="m-old", to_model="m-new")
    assert reason == "禁止切换"
    event = _logged_events(data_dir)[0]
    assert event["hook_event_name"] == "PreModelSwitch"
    assert event["from_model"] == "m-old" and event["to_model"] == "m-new"


async def test_pre_and_post_model_switch_observation_and_failure_open(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    hooks, data_dir = _user_hooks(
        tmp_path, monkeypatch,
        {
            "PreModelSwitch": [{"hooks": [
                {"type": "command", "command": _RECORD_USER + "exit 3\n"}]}],
            "PostModelSwitch": [{"hooks": [
                {"type": "command", "command": _RECORD_USER}]}],
        },
    )
    assert await hooks.pre_model_switch(
        "session-9", from_model="m-old", to_model="m-new") is None
    await hooks.post_model_switch("session-9", from_model="m-old", to_model="m-new")
    events = _logged_events(data_dir)
    assert [(item["hook_event_name"], item["to_model"]) for item in events] == [
        ("PreModelSwitch", "m-new"),
        ("PostModelSwitch", "m-new"),
    ]
    # 观测事件 handler 失败放行：不抛异常
    failing, _ = _user_hooks(
        tmp_path / "fail", monkeypatch,
        {"SessionEnd": [{"hooks": [{"type": "command", "command": "exit 3\n"}]}]},
    )
    await failing.session_end("session-9", "delete")
