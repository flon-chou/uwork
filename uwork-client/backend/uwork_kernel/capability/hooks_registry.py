"""hooks 绑定发现与双源合并（§3.20.8）：插件源（启停＋plugin_gate）＋用户源（账号级全空间）。

运行时加载与读面共用 inspect_hook_plugins 解析与启停判定；用户源不受 plugin_gate，
账号级全空间生效。统一清单与插件正文投影见 hooks_overview。
"""

from __future__ import annotations

import logging
import os
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING

from uwork_kernel.capability.hooks_manifest import (
    HOOKS_COMPONENT_PATH,
    Handler,
    HooksConfig,
    HooksManifestError,
    parse_hooks,
)
from uwork_kernel.capability.hooks_runtime import HookBinding
from uwork_kernel.capability.plugin_manifest import component_binding_id
from uwork_kernel.capability.references import ReferenceDirectory, plugin_gate
from uwork_kernel.capability.user_hooks import UserHooksError, load_user_hooks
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
        account_id: str | None = None,
    ) -> HookRegistry:
        if assembly is None:
            return cls()
        events: dict[str, list[HookBinding]] = {}
        skipped: list[str] = []
        if account_id is not None:
            _merge_user_hooks(account_id, events, skipped)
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


def _merge_user_hooks(
    account_id: str,
    events: dict[str, list[HookBinding]],
    skipped: list[str],
) -> None:
    """用户源合并：账号级全空间，外层非法仅禁用户源（不影响插件源）。"""
    try:
        cfg = load_user_hooks(account_id)
    except UserHooksError as exc:
        skipped.append(f"user:{exc.code}")
        logger.warning("user_hooks_disabled code=%s", exc.code)
        return
    skipped.extend(f"user:{part}" for part in cfg.skipped)
    root = runtime_paths.account_user_hooks_file(account_id).parent
    data = runtime_paths.account_hook_data_dir(account_id)
    for event, groups in cfg.events.items():
        for group in groups:
            for uh in group.handlers:
                if not uh.enabled:
                    continue
                events.setdefault(event, []).append(
                    HookBinding(
                        plugin_id="user",
                        plugin_root=root,
                        plugin_data=data,
                        handler=Handler(command=uh.command, args=uh.args),
                        source="user",
                        matcher=group.matcher,
                        timeout=uh.timeout,
                        is_async=uh.is_async,
                        shell_command=uh.command if uh.shell else None,
                        var_names=("HOOK_ROOT", "HOOK_DATA"),
                    )
                )


def account_id_of(assembly: AssemblyInput | None) -> str | None:
    """账号键安全派生：account_dir 名须为合法账号键，否则无用户源（测试临时目录）。"""
    if assembly is None:
        return None
    name = assembly.account_dir.name
    return name if re.fullmatch(runtime_paths.ACCOUNT_KEY_PATTERN, name) else None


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


async def load_hook_registry(
    assembly: AssemblyInput | None,
    references: ReferenceDirectory | None,
    *,
    space_id: str | None = None,
    account_id: str | None = None,
) -> HookRegistry:
    """按当前空间上下文的插件可用集＋账号级用户源加载 hooks（单源解析派生）。

    references 缺省时保持既有全量加载语义（测试直接装配用）；account_id 缺省安全派生。
    """
    allowed = await plugin_gate(references, space_id=space_id)
    resolved = account_id if account_id is not None else account_id_of(assembly)
    return HookRegistry.load(assembly, allowed_plugins=allowed, account_id=resolved)


def plugin_data_dir(assembly: AssemblyInput, plugin_id: str) -> Path:
    """PLUGIN_DATA 数据位：生产数据根与 runtime_paths 一致时走生成物函数。"""
    try:
        if os.path.realpath(assembly.data_root) == os.path.realpath(runtime_paths.data_root()):
            return runtime_paths.plugin_data_dir(plugin_id)
    except ValueError:
        pass
    return assembly.data_root / "plugin-data" / plugin_id