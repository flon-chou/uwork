"""用户级 hooks 方言解析与账号侧车存储判据（§3.20.8）。"""

import json
from pathlib import Path

import pytest

from uwork_kernel.capability import user_hooks
from uwork_kernel.platform import runtime_paths

ACCOUNT = "qz4m2xk7ab3c"


@pytest.fixture(autouse=True)
def _dev_root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path))
    return tmp_path


def _payload() -> dict[str, object]:
    return {"hooks": {"PostToolUse": [{"matcher": "Write", "hooks": [
        {"type": "command", "command": "echo hi"},
        {"type": "command", "command": "node", "args": ["a.js"],
         "timeout": 5, "async": True},
    ]}]}}


def test_parse_dual_form() -> None:
    user_hooks.save_user_hooks(ACCOUNT, _payload())
    cfg = user_hooks.load_user_hooks(ACCOUNT)
    groups = cfg.events["PostToolUse"]
    h0, h1 = groups[0].handlers
    assert h0.shell and h0.timeout == 600.0 and not h0.is_async
    assert h0.command == "echo hi" and h0.enabled
    assert not h1.shell and h1.timeout == 5.0 and h1.is_async
    assert h1.command == "node" and h1.args == ("a.js",)


def test_matcher_normalized() -> None:
    user_hooks.save_user_hooks(ACCOUNT, _payload())
    cfg = user_hooks.load_user_hooks(ACCOUNT)
    assert cfg.events["PostToolUse"][0].matcher.kind == "exact"


def test_unsupported_skipped() -> None:
    p = _payload()
    hooks = p["hooks"]
    assert isinstance(hooks, dict)
    hooks["SubagentStart"] = [{"hooks": [{"type": "command", "command": "x"}]}]
    groups = hooks["PostToolUse"]
    assert isinstance(groups, list)
    groups[0]["hooks"].append({"type": "http", "url": "u"})
    user_hooks.save_user_hooks(ACCOUNT, p)
    cfg = user_hooks.load_user_hooks(ACCOUNT)
    assert any("SubagentStart" in s for s in cfg.skipped)
    assert any("http" in s or "handler:PostToolUse:0:2" in s for s in cfg.skipped)
    assert "SubagentStart" not in cfg.events


def test_user_prompt_submit_default_timeout() -> None:
    user_hooks.save_user_hooks(ACCOUNT, {"hooks": {"UserPromptSubmit": [
        {"hooks": [{"type": "command", "command": "echo hi"}]}]}})
    cfg = user_hooks.load_user_hooks(ACCOUNT)
    assert cfg.events["UserPromptSubmit"][0].handlers[0].timeout == 30.0


def test_save_invalid_rejected() -> None:
    with pytest.raises(user_hooks.UserHooksError):
        user_hooks.save_user_hooks(ACCOUNT, {"hooks": {"PreToolUse": [
            {"hooks": [{"type": "command", "command": ""}]}]}})


def test_exec_command_must_be_single_token() -> None:
    with pytest.raises(user_hooks.UserHooksError):
        user_hooks.save_user_hooks(ACCOUNT, {"hooks": {"PreToolUse": [
            {"hooks": [{"type": "command", "command": "echo hi", "args": ["x"]}]}]}})


def test_timeout_out_of_range_rejected() -> None:
    with pytest.raises(user_hooks.UserHooksError):
        user_hooks.save_user_hooks(ACCOUNT, {"hooks": {"PreToolUse": [
            {"hooks": [{"type": "command", "command": "x", "timeout": 601}]}]}})


def test_args_non_string_rejected() -> None:
    with pytest.raises(user_hooks.UserHooksError):
        user_hooks.save_user_hooks(ACCOUNT, {"hooks": {"PreToolUse": [
            {"hooks": [{"type": "command", "command": "node", "args": [1]}]}]}})


def test_unknown_event_rejected() -> None:
    with pytest.raises(user_hooks.UserHooksError):
        user_hooks.save_user_hooks(ACCOUNT, {"hooks": {"NotAnEvent": [
            {"hooks": [{"type": "command", "command": "x"}]}]}})


def test_invalid_matcher_regex_rejected() -> None:
    with pytest.raises(user_hooks.UserHooksError):
        user_hooks.save_user_hooks(ACCOUNT, {"hooks": {"PreToolUse": [
            {"matcher": "([", "hooks": [{"type": "command", "command": "x"}]}]}})


def test_state_toggle_and_recompute() -> None:
    user_hooks.save_user_hooks(ACCOUNT, _payload())
    view = user_hooks.save_user_hooks(
        ACCOUNT, {**_payload(), "state": {"PostToolUse:0:0": False}})
    assert view["state"] == {"PostToolUse:0:0": False}
    cfg = user_hooks.load_user_hooks(ACCOUNT)
    h0, h1 = cfg.events["PostToolUse"][0].handlers
    assert not h0.enabled and h1.enabled
    # 删除首个 handler 后重算：旧位置键漂移，仍存在的启停位按新位置保留
    reduced = {"hooks": {"PostToolUse": [{"matcher": "Write", "hooks": [
        {"type": "command", "command": "node", "args": ["a.js"]},
    ]}]}, "state": {"PostToolUse:0:0": False}}
    view2 = user_hooks.save_user_hooks(ACCOUNT, reduced)
    assert view2["state"] == {"PostToolUse:0:0": False}


def test_view_empty_when_missing() -> None:
    assert user_hooks.user_hooks_view(ACCOUNT) == {"hooks": {}, "state": {}}
    cfg = user_hooks.load_user_hooks(ACCOUNT)
    assert cfg.events == {} and cfg.skipped == ()


def test_save_returns_view_and_persists() -> None:
    view = user_hooks.save_user_hooks(ACCOUNT, _payload())
    assert "hooks" in view and "state" in view
    path = runtime_paths.account_user_hooks_file(ACCOUNT)
    assert path.is_file()
    stored = json.loads(path.read_text(encoding="utf-8"))
    assert set(stored) <= {"hooks", "state"}


def test_load_corrupt_outer_raises() -> None:
    path = runtime_paths.account_user_hooks_file(ACCOUNT)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("{not json", encoding="utf-8")
    with pytest.raises(user_hooks.UserHooksError):
        user_hooks.load_user_hooks(ACCOUNT)


def test_top_level_extra_key_rejected() -> None:
    with pytest.raises(user_hooks.UserHooksError):
        user_hooks.save_user_hooks(ACCOUNT, {"hooks": {}, "extra": 1})


def test_load_skips_invalid_handler_fields() -> None:
    """手改文件：非法 matcher 跳过整组，非法 timeout/非 bool async 逐项跳过 handler。"""
    path = runtime_paths.account_user_hooks_file(ACCOUNT)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"hooks": {"PreToolUse": [
        {"matcher": "([", "hooks": [{"type": "command", "command": "x"}]},
        {"hooks": [
            {"type": "command", "command": "a", "timeout": 999},
            {"type": "command", "command": "b", "async": "yes"},
            {"type": "command", "command": "ok"},
        ]},
    ]}}), encoding="utf-8")
    cfg = user_hooks.load_user_hooks(ACCOUNT)
    assert any("matcher:PreToolUse:0" in s for s in cfg.skipped)
    assert any("handler:PreToolUse:1:0" in s for s in cfg.skipped)
    assert any("handler:PreToolUse:1:1" in s for s in cfg.skipped)
    groups = cfg.events["PreToolUse"]
    assert len(groups) == 1
    assert groups[0].handlers[0].command == "ok"


def test_expanded_official_events_executable() -> None:
    user_hooks.save_user_hooks(ACCOUNT, {"hooks": {
        "PostToolUseFailure": [{"matcher": "Bash", "hooks": [
            {"type": "command", "command": "echo fail"}]}],
        "PermissionRequest": [{"matcher": "Write", "hooks": [
            {"type": "command", "command": "echo ask"}]}],
        "PreCompact": [{"hooks": [{"type": "command", "command": "echo pre"}]}],
    }})
    cfg = user_hooks.load_user_hooks(ACCOUNT)
    assert cfg.events["PostToolUseFailure"][0].handlers[0].command == "echo fail"
    assert cfg.events["PostToolUseFailure"][0].matcher.kind == "exact"
    assert cfg.events["PermissionRequest"][0].matcher.kind == "exact"
    assert cfg.events["PreCompact"][0].handlers[0].command == "echo pre"
    assert cfg.skipped == ()


def test_product_events_executable() -> None:
    user_hooks.save_user_hooks(ACCOUNT, {"hooks": {
        "SessionEnd": [{"hooks": [{"type": "command", "command": "echo end"}]}],
        "Notification": [{"hooks": [{"type": "command", "command": "echo notify"}]}],
        "PreModelSwitch": [{"hooks": [{"type": "command", "command": "echo pre"}]}],
        "PostModelSwitch": [{"hooks": [{"type": "command", "command": "echo post"}]}],
    }})
    cfg = user_hooks.load_user_hooks(ACCOUNT)
    assert cfg.events["SessionEnd"][0].handlers[0].command == "echo end"
    assert cfg.events["Notification"][0].handlers[0].command == "echo notify"
    assert cfg.events["PreModelSwitch"][0].handlers[0].command == "echo pre"
    assert cfg.events["PostModelSwitch"][0].handlers[0].command == "echo post"
    assert cfg.skipped == ()
    assert len(user_hooks.EXECUTABLE_HOOK_EVENTS) == 15


def test_subagent_events_recognized_but_skipped() -> None:
    user_hooks.save_user_hooks(ACCOUNT, {"hooks": {
        "SubagentStart": [{"hooks": [{"type": "command", "command": "echo start"}]}],
        "SubagentStop": [{"hooks": [{"type": "command", "command": "echo stop"}]}],
    }})
    cfg = user_hooks.load_user_hooks(ACCOUNT)
    assert cfg.events == {}
    assert set(cfg.skipped) == {"event:SubagentStart", "event:SubagentStop"}


def test_non_tool_event_matcher_ignored() -> None:
    """非工具事件 matcher 忽略：非法正则不拒保存、加载不跳过整组（§3.20.8）。"""
    user_hooks.save_user_hooks(ACCOUNT, {"hooks": {"SessionStart": [
        {"matcher": "([", "hooks": [{"type": "command", "command": "echo hi"}]}]}})
    cfg = user_hooks.load_user_hooks(ACCOUNT)
    assert cfg.events["SessionStart"][0].handlers[0].command == "echo hi"
    assert not any("matcher:SessionStart" in s for s in cfg.skipped)