"""hooks.json 解析契约（§3.20.8）：五事件闭集、失败边界、命令约束与占位符。"""

from __future__ import annotations

import json
import os
from pathlib import Path

import pytest

from uwork_kernel.capability.hooks_manifest import (
    HOOK_EVENTS,
    HOOKS_CONFIG_INVALID,
    HOOKS_SCHEMA_1_1_0,
    Handler,
    HooksManifestError,
    expand_placeholders,
    handler_argv,
    parse_hooks,
    resolve_command,
)
from uwork_kernel.capability.plugin_manifest import (
    PLUGIN_SCHEMA_1_1_0,
    discover_components,
)


def _write_hooks(root: Path, hooks: object, *, schema: str | None = HOOKS_SCHEMA_1_1_0) -> Path:
    payload: dict[str, object] = {"hooks": hooks}
    if schema is not None:
        payload["$schema"] = schema
    path = root / "hooks.json"
    path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    return path


def test_parse_hooks_five_events(tmp_path: Path) -> None:
    _write_hooks(tmp_path, {
        event: [{"command": "./hooks/check", "args": ["--x"]}]
        for event in HOOK_EVENTS
    })
    cfg = parse_hooks(tmp_path)
    assert set(cfg.events) == set(HOOK_EVENTS)
    handler = cfg.events["PreToolUse"][0]
    assert handler == Handler(command="./hooks/check", args=("--x",))
    assert cfg.skipped == ()


def test_missing_hooks_json_is_empty_config(tmp_path: Path) -> None:
    cfg = parse_hooks(tmp_path)
    assert cfg.events == {}


def test_unknown_event_and_invalid_member_are_skipped(tmp_path: Path) -> None:
    _write_hooks(tmp_path, {
        "UnknownEvent": [{"command": "./hooks/x"}],
        "PreToolUse": [],
        "Stop": "not-an-array",
        "PostToolUse": [{"command": "./hooks/ok"}],
    })
    cfg = parse_hooks(tmp_path)
    assert list(cfg.events) == ["PostToolUse"]
    assert len(cfg.skipped) == 3


def test_invalid_handler_skipped_but_valid_kept(tmp_path: Path) -> None:
    outside = tmp_path / "outside.sh"
    outside.write_text("#!/bin/sh\necho outside\n", encoding="utf-8")
    plugin = tmp_path / "plugin"
    (plugin / "hooks").mkdir(parents=True)
    (plugin / "hooks" / "good").write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    (plugin / "hooks" / "escape").symlink_to(outside)
    _write_hooks(plugin, {
        "PreToolUse": [
            {},  # 缺 command
            {"command": "/bin/sh"},  # 绝对路径非插件内 ./ 形式
            {"command": "../outside.sh"},  # 越界
            {"command": "python3 rm -rf /"},  # 非单 token
            {"command": "./hooks/escape"},  # 符号链接逃逸插件根
            {"command": "./hooks/missing", "args": "oops"},  # args 非数组
            {"command": "./hooks/missing", "args": [1]},  # args 非字符串
            {"command": "./hooks/missing", "extensions": []},  # extensions 非对象
            {"command": "./hooks/missing", "extensions": {"com.example": "bad"}},
            {"command": "./hooks/missing", "unknown": True},  # 闭包外字段
            {"command": "./hooks/good", "extensions": {"com.example": {"ok": True}}},
        ],
    })
    cfg = parse_hooks(plugin)
    handlers = cfg.events["PreToolUse"]
    assert [h.command for h in handlers] == ["./hooks/good"]
    assert handlers[0].extensions == {"com.example": {"ok": True}}
    assert len(cfg.skipped) == 10


@pytest.mark.parametrize(
    "payload",
    [
        None,
        {"$schema": "https://agent-plugins.org/schemas/1.0.0/hooks.schema.json", "hooks": {}},
        {"hooks": {}},
        {"$schema": HOOKS_SCHEMA_1_1_0, "hooks": {}, "extra": 1},
        {"$schema": HOOKS_SCHEMA_1_1_0, "hooks": []},
    ],
)
def test_outer_invalid_raises_component_error(tmp_path: Path, payload: object) -> None:
    path = tmp_path / "hooks.json"
    if payload is None:
        path.write_text("not-json", encoding="utf-8")
    else:
        path.write_text(json.dumps(payload), encoding="utf-8")
    with pytest.raises(HooksManifestError) as excinfo:
        parse_hooks(tmp_path)
    assert excinfo.value.code == HOOKS_CONFIG_INVALID


def test_bare_command_dash_prefix_rejected(tmp_path: Path) -> None:
    _write_hooks(tmp_path, {
        "PreToolUse": [
            {"command": "-D"},
            {"command": "--help"},
            {"command": "./hooks/ok"},
        ],
    })
    cfg = parse_hooks(tmp_path)
    assert [h.command for h in cfg.events["PreToolUse"]] == ["./hooks/ok"]
    assert len(cfg.skipped) == 2


def test_hooks_json_must_be_regular_file(tmp_path: Path) -> None:
    (tmp_path / "hooks.json").mkdir()
    with pytest.raises(HooksManifestError) as excinfo:
        parse_hooks(tmp_path)
    assert excinfo.value.code == HOOKS_CONFIG_INVALID


def test_placeholder_expansion_single_pass_non_recursive(tmp_path: Path) -> None:
    root = tmp_path / "root-${PLUGIN_DATA}"
    data = tmp_path / "data"
    root.mkdir()
    data.mkdir()
    # 若二次扫描替换文本，结果里的字面 ${PLUGIN_DATA} 会被再次展开
    expanded = expand_placeholders(
        "${PLUGIN_ROOT}/cfg:${PLUGIN_DATA}:${OTHER}",
        str(root),
        str(data),
    )
    assert expanded == f"{root}/cfg:{data}:${{OTHER}}"
    assert "${PLUGIN_DATA}" in expanded  # 来自 root 路径文本，未被二次展开


def test_handler_argv_expands_args_only_not_command(tmp_path: Path) -> None:
    plugin = tmp_path / "plugin"
    (plugin / "hooks").mkdir(parents=True)
    cmd = plugin / "hooks" / "check"
    cmd.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    data = tmp_path / "data"
    handler = Handler(
        command="./hooks/check",
        args=("${PLUGIN_ROOT}/conf.json", "${PLUGIN_DATA}/state", "--plain"),
    )
    argv = handler_argv(handler, plugin, data)
    assert argv[0] == os.path.realpath(cmd)
    assert argv[1:] == [
        f"{os.path.realpath(plugin)}/conf.json",
        f"{os.path.realpath(data)}/state",
        "--plain",
    ]
    # command 不做占位符展开：字面保留在解析后的插件内路径中
    literal = Handler(command="./hooks/${PLUGIN_ROOT}")
    assert resolve_command(literal.command, plugin) == os.path.realpath(
        plugin / "hooks" / "${PLUGIN_ROOT}"
    )


def test_discover_components_lists_hooks_component(tmp_path: Path) -> None:
    (tmp_path / "plugin.json").write_text(
        json.dumps({"$schema": PLUGIN_SCHEMA_1_1_0, "name": "hooks-only", "version": "1.0.0"}),
        encoding="utf-8",
    )
    _write_hooks(tmp_path, {"Stop": [{"command": "./hooks/stop"}]})
    comps = discover_components(tmp_path)
    hooks = [c for c in comps if c.kind == "hooks"]
    assert len(hooks) == 1 and hooks[0].path == "hooks.json"
