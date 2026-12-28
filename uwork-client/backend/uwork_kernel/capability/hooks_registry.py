"""启用插件 hooks 绑定发现（§3.20.8；插件启停＋绑定启停键＋失败隔离）。"""

from __future__ import annotations

import logging
import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING

from uwork_kernel.capability.hooks_manifest import (
    HOOKS_COMPONENT_PATH,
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
        state = assembly.state
        events: dict[str, list[HookBinding]] = {}
        skipped: list[str] = []
        for plugin_id, directory in sorted(assembly.installed_dirs("plugin").items()):
            if allowed_plugins is not None and plugin_id not in allowed_plugins:
                continue
            if not state.is_enabled(plugin_id):
                continue
            if not state.is_enabled(
                component_binding_id(plugin_id, HOOKS_COMPONENT_PATH)
            ):
                continue
            if not (directory / HOOKS_COMPONENT_PATH).exists():
                continue
            try:
                config = parse_hooks(directory)
            except HooksManifestError as exc:
                skipped.append(f"{plugin_id}:{exc.code}")
                logger.warning(
                    "hook_component_disabled plugin=%s code=%s", plugin_id, exc.code
                )
                continue
            skipped.extend(f"{plugin_id}:{item}" for item in config.skipped)
            if not config.events:
                continue
            plugin_data = plugin_data_dir(assembly, plugin_id)
            for event, handlers in config.events.items():
                for handler in handlers:
                    events.setdefault(event, []).append(
                        HookBinding(plugin_id, directory, plugin_data, handler)
                    )
        return cls(
            {event: tuple(items) for event, items in events.items()},
            tuple(skipped),
        )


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
