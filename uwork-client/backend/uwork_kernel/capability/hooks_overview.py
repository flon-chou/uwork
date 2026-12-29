"""hooks 统一清单与插件正文只读投影（§3.18/§3.20.8）。

统一清单按来源（用户级＋插件）返回行＋事件→handler 明细（command/args/matcher/timeout/
async/enabled）＋启停态＋skipped；本地设置 UI 可展示命令，零正文红线仍约束日志/审计/诊断。
插件正文投影供详情页只读预览，不含启停写面。
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import TYPE_CHECKING, Any

from uwork_kernel.capability.hooks_manifest import (
    HOOK_EVENTS,
    HOOKS_COMPONENT_PATH,
    Handler,
)
from uwork_kernel.capability.hooks_registry import inspect_hook_plugins
from uwork_kernel.capability.hooks_runtime import HOOK_TIMEOUT_SECONDS
from uwork_kernel.capability.plugin_manifest import component_binding_id
from uwork_kernel.capability.user_hooks import (
    UserHooksError,
    load_user_hooks,
    resolve_timeout,
    user_hooks_view,
)

if TYPE_CHECKING:
    from uwork_kernel.capability.assembly import AssemblyInput


def hooks_overview(
    assembly: AssemblyInput | None, account_id: str | None = None
) -> dict[str, object]:
    """GET /v1/capabilities/hooks 统一清单（用户级行＋插件行，单源 inspect）。"""
    rows: list[dict[str, object]] = []
    skipped: list[str] = []
    if account_id is not None:
        user_row, user_skipped = _user_overview_row(account_id)
        rows.append(user_row)
        skipped.extend(user_skipped)
    if assembly is not None:
        for item in inspect_hook_plugins(assembly):
            plugin_name, display_name = _plugin_labels(item.directory, item.plugin_id)
            events: list[dict[str, object]] = []
            item_skipped: list[str] = []
            if item.config is not None:
                events = [
                    {
                        "event": event,
                        "count": len(item.config.events[event]),
                        "handlers": [
                            _plugin_handler_detail(h, item.binding_enabled)
                            for h in item.config.events[event]
                        ],
                    }
                    for event in HOOK_EVENTS if event in item.config.events
                ]
                item_skipped = list(item.config.skipped)
                skipped.extend(f"{item.plugin_id}:{part}" for part in item_skipped)
            elif item.error_code is not None:
                skipped.append(f"{item.plugin_id}:{item.error_code}")
            row: dict[str, object] = {
                "source": "plugin",
                "plugin_id": item.plugin_id,
                "plugin_name": plugin_name,
                "display_name": display_name,
                "plugin_enabled": item.plugin_enabled,
                "binding_enabled": item.binding_enabled,
                "binding_id": component_binding_id(item.plugin_id, HOOKS_COMPONENT_PATH),
                "events": events,
                "skipped": item_skipped,
            }
            if item.error_code is not None:
                row["error_code"] = item.error_code
            rows.append(row)
    return {"hooks": rows, "skipped": skipped}


def plugin_hooks_body(assembly: AssemblyInput | None, plugin_id: str) -> dict[str, object]:
    """GET /v1/capabilities/{plugin_id}/hooks 只读正文（事件→handler command/args/extensions）。"""
    for item in inspect_hook_plugins(assembly):
        if item.plugin_id != plugin_id:
            continue
        if item.config is None:
            return {
                "plugin_id": plugin_id,
                "events": [],
                "skipped": [item.error_code or ""],
                "error_code": item.error_code,
            }
        events = [
            {
                "event": event,
                "handlers": [
                    {"command": h.command, "args": list(h.args), "extensions": h.extensions}
                    for h in item.config.events[event]
                ],
            }
            for event in HOOK_EVENTS if event in item.config.events
        ]
        return {"plugin_id": plugin_id, "events": events, "skipped": list(item.config.skipped)}
    return {"plugin_id": plugin_id, "events": [], "skipped": []}


def _plugin_handler_detail(handler: Handler, enabled: bool) -> dict[str, object]:
    return {
        "command": handler.command,
        "args": list(handler.args),
        "matcher": None,
        "timeout": HOOK_TIMEOUT_SECONDS,
        "async": False,
        "enabled": enabled,
        "shell": False,
    }


def _user_overview_row(account_id: str) -> tuple[dict[str, object], list[str]]:
    row: dict[str, object] = {
        "source": "user",
        "plugin_id": "user",
        "plugin_name": "user",
        "display_name": "用户级",
        "plugin_enabled": True,
        "binding_enabled": True,
        "binding_id": "user",
        "events": [],
        "skipped": [],
    }
    try:
        cfg = load_user_hooks(account_id)
        view = user_hooks_view(account_id)
    except UserHooksError as exc:
        row["error_code"] = exc.code
        row["skipped"] = [exc.code]
        return row, [f"user:{exc.code}"]
    skipped = [f"user:{part}" for part in cfg.skipped]
    row["skipped"] = list(cfg.skipped)
    hooks = view["hooks"]
    state = view["state"]
    events: list[dict[str, object]] = []
    if isinstance(hooks, dict) and isinstance(state, dict):
        for event in HOOK_EVENTS:
            members = hooks.get(event)
            if not isinstance(members, list):
                continue
            handlers: list[dict[str, object]] = []
            for gi, group in enumerate(members):
                if not isinstance(group, dict) or not isinstance(group.get("hooks"), list):
                    continue
                matcher = group.get("matcher")
                for hi, raw in enumerate(group["hooks"]):
                    if not isinstance(raw, dict) or raw.get("type") != "command":
                        continue
                    handlers.append(
                        _user_handler_detail(raw, event, matcher, state, gi, hi)
                    )
            if handlers:
                events.append(
                    {"event": event, "count": len(handlers), "handlers": handlers}
                )
    row["events"] = events
    return row, skipped


def _user_handler_detail(
    raw: dict[str, Any],
    event: str,
    matcher: Any,
    state: dict[str, Any],
    gi: int,
    hi: int,
) -> dict[str, object]:
    args_raw = raw.get("args")
    args = (
        args_raw
        if isinstance(args_raw, list) and all(isinstance(a, str) for a in args_raw)
        else []
    )
    is_async = raw.get("async", False)
    enabled_raw = state.get(f"{event}:{gi}:{hi}", True)
    command = raw.get("command", "")
    return {
        "command": command if isinstance(command, str) else "",
        "args": args,
        "matcher": matcher if isinstance(matcher, str) else None,
        "timeout": resolve_timeout(event, raw.get("timeout")),
        "async": is_async if isinstance(is_async, bool) else False,
        "enabled": enabled_raw if isinstance(enabled_raw, bool) else True,
        "shell": not args,
        "group": gi,
        "handler": hi,
    }


def _plugin_labels(directory: Path, plugin_id: str) -> tuple[str, str]:
    """插件声明名与展示名（capability.json 展示名优先；读失败回退目录名）。"""
    plugin_name = plugin_id
    display_name = plugin_id
    try:
        plugin_raw: object = json.loads(
            (directory / "plugin.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        plugin_raw = {}
    if isinstance(plugin_raw, dict):
        raw_name = plugin_raw.get("name")
        if isinstance(raw_name, str) and raw_name.strip():
            plugin_name = raw_name.strip()
        raw_display = plugin_raw.get("displayName")
        if isinstance(raw_display, str) and raw_display.strip():
            display_name = raw_display.strip()
    try:
        capability_raw: object = json.loads(
            (directory / "capability.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        capability_raw = {}
    if isinstance(capability_raw, dict):
        raw_display = capability_raw.get("display_name")
        if isinstance(raw_display, str) and raw_display.strip():
            display_name = raw_display.strip()
    return plugin_name, display_name