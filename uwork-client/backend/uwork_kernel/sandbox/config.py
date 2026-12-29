"""沙箱数据模型与策略门（deny-default；§3.20.8）。

最小权限：读仅插件根＋PLUGIN_DATA（及系统运行只读路径）；写仅 PLUGIN_DATA
（及设备节点）；默认禁网。探针不满足所需强制字段即 fail-closed。
"""

from __future__ import annotations

import os
import shutil
import sys
from collections.abc import Mapping
from dataclasses import dataclass, field
from enum import StrEnum
from pathlib import Path

# 系统运行只读前缀（与 seatbelt profile 同源；literal "/" 仅根目录自身元数据）
SYSTEM_READ_PREFIXES: tuple[str, ...] = (
    "/System",
    "/usr",
    "/bin",
    "/sbin",
    "/Library",
    "/private/var/db/timezone",
    "/private/var/select",
    "/private/etc",
)
SYSTEM_READ_LITERALS: tuple[str, ...] = (
    "/",
    # macOS 符号链接别名节点（readlink 解析 /var 等节点本身须可读；目标走前缀）
    "/var",
    "/etc",
    "/tmp",
    "/dev/null",
    "/dev/zero",
    "/dev/random",
    "/dev/urandom",
    "/dev/tty",
    "/dev/dtracehelper",
)
DEVICE_WRITE_LITERALS: tuple[str, ...] = ("/dev/null", "/dev/zero", "/dev/tty")
BASELINE_ENV_KEYS: tuple[str, ...] = ("PATH", "LANG", "LC_ALL", "TZ")


class SandboxMode(StrEnum):
    SEATBELT = "seatbelt"
    WINDOWS = "windows"
    UNAVAILABLE = "unavailable"


class SandboxUnavailableError(RuntimeError):
    """沙箱不可用或不能强制所需隔离约束（fail-closed 信号）。"""


@dataclass(frozen=True)
class MountSpec:
    path: str
    writable: bool = False


@dataclass(frozen=True)
class SandboxCapability:
    supported: bool
    mode: SandboxMode
    reason: str


@dataclass(frozen=True)
class SandboxConfig:
    mode: SandboxMode
    mounts: tuple[MountSpec, ...]
    plugin_root: str
    plugin_data: str
    network_allow: bool = False
    env: Mapping[str, str] = field(default_factory=dict)
    stdin_data: bytes | None = None
    var_names: tuple[str, str] = ("PLUGIN_ROOT", "PLUGIN_DATA")

    @classmethod
    def for_plugin(
        cls,
        plugin_root: str | Path,
        plugin_data: str | Path,
        *,
        mode: SandboxMode | None = None,
        stdin_data: bytes | None = None,
        env: Mapping[str, str] | None = None,
        var_names: tuple[str, str] = ("PLUGIN_ROOT", "PLUGIN_DATA"),
    ) -> SandboxConfig:
        root = os.path.realpath(plugin_root)
        data = os.path.realpath(plugin_data)
        if any(ch in root or ch in data for ch in ("\n", "\r")):
            raise ValueError("沙箱路径不得含换行")
        selected = mode if mode is not None else detect_capability().mode
        env_map = dict(env or {})
        env_map[var_names[0]] = root
        env_map[var_names[1]] = data
        return cls(
            mode=selected,
            mounts=(MountSpec(root, writable=False), MountSpec(data, writable=True)),
            plugin_root=root,
            plugin_data=data,
            network_allow=False,
            env=env_map,
            stdin_data=stdin_data,
            var_names=var_names,
        )

    def readable_roots(self) -> tuple[str, ...]:
        return tuple(mount.path for mount in self.mounts)

    def writable_roots(self) -> tuple[str, ...]:
        return tuple(mount.path for mount in self.mounts if mount.writable)

    def is_readable(self, path: str) -> bool:
        normalized = _norm(path)
        if normalized in SYSTEM_READ_LITERALS:
            return True
        if any(_under(normalized, prefix) for prefix in SYSTEM_READ_PREFIXES):
            return True
        return any(_under(normalized, root) for root in self.readable_roots())

    def is_writable(self, path: str) -> bool:
        normalized = _norm(path)
        if normalized in DEVICE_WRITE_LITERALS:
            return True
        return any(_under(normalized, root) for root in self.writable_roots())


def _norm(path: str) -> str:
    resolved = os.path.realpath(os.path.expanduser(path))
    return os.path.normcase(resolved) if os.name == "nt" else resolved


def _under(path: str, prefix: str) -> bool:
    norm_prefix = _norm(prefix)
    if norm_prefix == os.sep:
        return path == norm_prefix
    return path == norm_prefix or path.startswith(norm_prefix.rstrip(os.sep) + os.sep)


def detect_capability() -> SandboxCapability:
    """平台探针：macOS seatbelt 可用；Windows 受限令牌不满足 deny-default 读/网，fail-closed。"""
    if sys.platform == "darwin":
        if shutil.which("sandbox-exec") is not None:
            return SandboxCapability(True, SandboxMode.SEATBELT, "")
        return SandboxCapability(False, SandboxMode.SEATBELT, "sandbox_exec_missing")
    if sys.platform == "win32":
        return SandboxCapability(False, SandboxMode.WINDOWS, "windows_sandbox_not_deny_default")
    return SandboxCapability(False, SandboxMode.UNAVAILABLE, "unsupported_platform")


def build_child_env(config: SandboxConfig) -> dict[str, str]:
    """白名单环境：基础运行变量＋config.env；根/数据变量（var_names）恒置末位。"""
    env: dict[str, str] = {}
    for key in BASELINE_ENV_KEYS:
        value = config.env.get(key) or os.environ.get(key)
        if value:
            env[key] = value
    env.update({key: value for key, value in config.env.items()})
    env.setdefault("PATH", "/usr/bin:/bin")
    env["HOME"] = str(config.env.get("HOME") or config.plugin_data)
    env["TMPDIR"] = str(config.env.get("TMPDIR") or config.plugin_data)
    env[config.var_names[0]] = config.plugin_root
    env[config.var_names[1]] = config.plugin_data
    return env
