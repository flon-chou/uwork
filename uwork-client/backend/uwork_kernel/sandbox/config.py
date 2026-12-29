"""执行沙箱数据模型与策略门（deny-default 文件系统；模型 Bash 用；§3.20.8）。

执行根读写挂载＋系统运行只读；敏感路径 deny 复用 platform/path_policy.py 清单；
网络放行（对齐 QwenPaw：pip/git/npm/curl 可用性）；env 白名单不含内核秘密。
探针仅 macOS seatbelt；其他平台或不可用由调用方回落裸机并披露，不 fail-closed。
"""

from __future__ import annotations

import fnmatch
import os
import shutil
import sys
from collections.abc import Mapping
from dataclasses import dataclass, field
from enum import StrEnum
from pathlib import Path

from uwork_kernel.platform import runtime_paths
from uwork_kernel.platform.path_policy import read_deny_patterns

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
    UNAVAILABLE = "unavailable"


class SandboxUnavailableError(RuntimeError):
    """沙箱不可用或不能强制所需隔离约束。"""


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
    execution_root: str
    data_root: str | None = None
    network_allow: bool = True
    env: Mapping[str, str] = field(default_factory=dict)
    denied_patterns: tuple[str, ...] = ()
    stdin_data: bytes | None = None

    @classmethod
    def for_execution_root(
        cls,
        execution_root: str | Path,
        *,
        data_root: str | Path | None = None,
        mode: SandboxMode | None = None,
        env: Mapping[str, str] | None = None,
        network_allow: bool = True,
        stdin_data: bytes | None = None,
    ) -> SandboxConfig:
        root = os.path.realpath(execution_root)
        if "\n" in root or "\r" in root:
            raise ValueError("沙箱路径不得含换行")
        selected = mode if mode is not None else detect_capability().mode
        root_data = os.path.realpath(data_root) if data_root is not None else None
        patterns = read_deny_patterns(
            Path(root_data) if root_data is not None else runtime_paths.data_root())
        return cls(
            mode=selected,
            mounts=(MountSpec(root, writable=True),),
            execution_root=root,
            data_root=root_data,
            network_allow=network_allow,
            env=dict(env or {}),
            denied_patterns=tuple(patterns),
            stdin_data=stdin_data,
        )

    def readable_roots(self) -> tuple[str, ...]:
        return tuple(mount.path for mount in self.mounts)

    def writable_roots(self) -> tuple[str, ...]:
        return tuple(mount.path for mount in self.mounts if mount.writable)

    def is_denied(self, path: str) -> bool:
        normalized = _norm(path)
        return any(
            fnmatch.fnmatch(normalized, pattern) for pattern in self.denied_patterns)

    def is_readable(self, path: str) -> bool:
        normalized = _norm(path)
        if self.is_denied(normalized):
            return False
        if normalized in SYSTEM_READ_LITERALS:
            return True
        if any(_under(normalized, prefix) for prefix in SYSTEM_READ_PREFIXES):
            return True
        return any(_under(normalized, root) for root in self.readable_roots())

    def is_writable(self, path: str) -> bool:
        normalized = _norm(path)
        if self.is_denied(normalized):
            return False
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
    """平台探针：仅 macOS seatbelt 具备 deny-default 文件系统隔离能力。"""
    if sys.platform == "darwin":
        if shutil.which("sandbox-exec") is not None:
            return SandboxCapability(True, SandboxMode.SEATBELT, "")
        return SandboxCapability(False, SandboxMode.SEATBELT, "sandbox_exec_missing")
    return SandboxCapability(False, SandboxMode.UNAVAILABLE, "unsupported_platform")


def build_child_env(config: SandboxConfig) -> dict[str, str]:
    """白名单环境：基础运行变量＋config.env；HOME/TMPDIR 指向执行根。"""
    env: dict[str, str] = {}
    for key in BASELINE_ENV_KEYS:
        value = config.env.get(key) or os.environ.get(key)
        if value:
            env[key] = value
    env.update({key: value for key, value in config.env.items()})
    env.setdefault("PATH", "/usr/bin:/bin")
    env["HOME"] = str(config.env.get("HOME") or config.execution_root)
    env["TMPDIR"] = str(config.env.get("TMPDIR") or config.execution_root)
    return env
