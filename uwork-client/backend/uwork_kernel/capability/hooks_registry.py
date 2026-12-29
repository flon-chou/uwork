"""启用插件 hooks 绑定发现（§3.20.8；插件启停＋绑定启停键＋失败隔离）与只读读面投影。"""

from __future__ import annotations

import json
import logging
import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING

from uwork_kernel.capability.hooks_manifest import (
    HOOK_EVENTS,
    HOOKS_COMPONENT_PATH,
    HooksConfig,
    HooksManifestError,
    parse_hooks,
)
from uwork_kernel.capability.hooks_runtime import HookBinding
from uwork_kernel.capability.plugin_manifest import component_binding_id
from uwork_kernel.capability.references import ReferenceDirectory, plugin_gate
from uwork_kernel.platform import runtime_paths

if TYPE_CHECKING:
    from uwork_kernel.capability.assembly import AssemblyInput

logger = logging.getLogger("uwork_kernel.capability.hooks_registry")


@dataclass(frozen=True)
class HookRegistry:
    events: dict[str, tuple[HookBinding, ...]] = field(default_factory=dict)
    skipped: tuple[str, ...] = ()

    def bindings(self, event: str) -> tuple[HookBinding, ...]:
        return self.events.get(event, ())

    @classmethod
    def from_bindings(cls, bindings: dict[str, list[HookBinding]]) -> HookRegistry:
        return cls({
            event: tuple(items) for event, items in bindings.items() if items
        })

    @classmethod
    def load(
        cls,
        assembly: AssemblyInput | None,
        *,
        allowed_plugins: set[str] | None = None,
    ) -> HookRegistry:
        if assembly is None:
            return cls()
        events: dict[str, list[HookBinding]] = {}
        skipped: list[str] = []
        for item in inspect_hook_plugins(
            assembly, allowed_plugins=allowed_plugins, active_only=True
        ):
            if item.config is None:
                skipped.append(f"{item.plugin_id}:{item.error_code}")
                logger.warning(
                    "hook_component_disabled plugin=%s code=%s",
                    item.plugin_id, item.error_code,
                )
                continue
            skipped.extend(
                f"{item.plugin_id}:{part}" for part in item.config.skipped
            )
            if not item.config.events:
                continue
            plugin_data = plugin_data_dir(assembly, item.plugin_id)
            for event, handlers in item.config.events.items():
                for handler in handlers:
                    events.setdefault(event, []).append(
                        HookBinding(item.plugin_id, item.directory, plugin_data, handler)
                    )
        return cls(
            {event: tuple(items) for event, items in events.items()},
            tuple(skipped),
        )


@dataclass(frozen=True)
class HookPluginInspection:
    """一个已安装插件的 hooks 组件检查结果（运行时加载与读面共用单源）。"""

    plugin_id: str
    directory: Path
    plugin_enabled: bool
    binding_enabled: bool
    config: HooksConfig | None
    error_code: str | None


def inspect_hook_plugins(
    assembly: AssemblyInput | None,
    *,
    allowed_plugins: set[str] | None = None,
    active_only: bool = False,
) -> list[HookPluginInspection]:
    """枚举已安装且含 hooks.json 的插件并解析（hooks_manifest 单源）。"""
    if assembly is None:
        return []
    state = assembly.state
    inspected: list[HookPluginInspection] = []
    for plugin_id, directory in sorted(assembly.installed_dirs("plugin").items()):
        if allowed_plugins is not None and plugin_id not in allowed_plugins:
            continue
        plugin_enabled = state.is_enabled(plugin_id)
        binding_enabled = state.is_enabled(
            component_binding_id(plugin_id, HOOKS_COMPONENT_PATH)
        )
        if active_only and not (plugin_enabled and binding_enabled):
            continue
        if not (directory / HOOKS_COMPONENT_PATH).exists():
            continue
        try:
            config = parse_hooks(directory)
        except HooksManifestError as exc:
            inspected.append(HookPluginInspection(
                plugin_id, directory, plugin_enabled, binding_enabled, None, exc.code,
            ))
            continue
        inspected.append(HookPluginInspection(
            plugin_id, directory, plugin_enabled, binding_enabled, config, None,
        ))
    return inspected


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


def hooks_overview(assembly: AssemblyInput | None) -> dict[str, object]:
    """GET /v1/capabilities/hooks 只读投影（单源 inspect；零命令/参数/正文）。"""
    if assembly is None:
        return {"hooks": [], "skipped": []}
    rows: list[dict[str, object]] = []
    skipped: list[str] = []
    for item in inspect_hook_plugins(assembly):
        plugin_name, display_name = _plugin_labels(item.directory, item.plugin_id)
        events: list[dict[str, object]] = []
        item_skipped: list[str] = []
        if item.config is not None:
            events = [
                {"event": event, "count": len(item.config.events[event])}
                for event in HOOK_EVENTS if event in item.config.events
            ]
            item_skipped = list(item.config.skipped)
            skipped.extend(f"{item.plugin_id}:{part}" for part in item_skipped)
        elif item.error_code is not None:
            skipped.append(f"{item.plugin_id}:{item.error_code}")
        row: dict[str, object] = {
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


async def load_hook_registry(
    assembly: AssemblyInput | None,
    references: ReferenceDirectory | None,
    *,
    space_id: str | None = None,
) -> HookRegistry:
    """按当前空间上下文的插件可用集加载 hooks（单源解析派生）。

    references 缺省时保持既有全量加载语义（测试直接装配用）。
    """
    allowed = await plugin_gate(references, space_id=space_id)
    return HookRegistry.load(assembly, allowed_plugins=allowed)


def plugin_data_dir(assembly: AssemblyInput, plugin_id: str) -> Path:
    """PLUGIN_DATA 数据位：生产数据根与 runtime_paths 一致时走生成物函数。"""
    try:
        if os.path.realpath(assembly.data_root) == os.path.realpath(runtime_paths.data_root()):
            return runtime_paths.plugin_data_dir(plugin_id)
    except ValueError:
        pass
    return assembly.data_root / "plugin-data" / plugin_id
