"""执行沙箱数据模型与策略门（deny-default 文件系统；模型 Bash 用；§3.20.8）。

执行根读写挂载＋系统运行只读；敏感路径 deny 复用 platform/path_policy.py 清单；
网络放行（对齐 QwenPaw：pip/git/npm/curl 可用性）；env 白名单不含内核秘密；
CLI 基础设施受控只读例外（managed-bin＋登记 bin realpath＋启动器运行时最小路径）；
探针：macOS seatbelt／Windows AppContainer；不可用由调用方回落裸机并披露，
不 fail-closed；Windows AppContainer 已实现、真机验证待 Windows 环境。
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
from uwork_kernel.platform.path_policy import (
    SENSITIVE_FILE_DENY_PATTERNS,
    data_root_deny_patterns,
    read_deny_patterns,
    registered_cli_bins,
)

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
WINDOWS_BASELINE_ENV_KEYS: tuple[str, ...] = (
    "PATHEXT", "SystemRoot", "SYSTEMROOT", "SystemDrive", "COMSPEC", "WINDIR",
)


class SandboxMode(StrEnum):
    SEATBELT = "seatbelt"
    WINDOWS = "windows"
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
class CliSandboxAllow:
    """CLI 基础设施受控只读例外（不放开 capabilities/ 其余文件与敏感路径）。"""

    read_subpaths: tuple[str, ...] = ()
    read_literals: tuple[str, ...] = ()
    override_literals: tuple[str, ...] = ()


@dataclass(frozen=True)
class SandboxConfig:
    mode: SandboxMode
    mounts: tuple[MountSpec, ...]
    execution_root: str
    data_root: str | None = None
    network_allow: bool = True
    env: Mapping[str, str] = field(default_factory=dict)
    denied_patterns: tuple[str, ...] = ()
    data_deny_patterns: tuple[str, ...] = ()
    sensitive_deny_patterns: tuple[str, ...] = ()
    cli_allow: CliSandboxAllow = field(default_factory=CliSandboxAllow)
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
        effective_data_root = (
            Path(root_data) if root_data is not None else runtime_paths.data_root())
        patterns = read_deny_patterns(effective_data_root)
        return cls(
            mode=selected,
            mounts=(MountSpec(root, writable=True),),
            execution_root=root,
            data_root=root_data,
            network_allow=network_allow,
            env=dict(env or {}),
            denied_patterns=tuple(patterns),
            data_deny_patterns=tuple(data_root_deny_patterns(effective_data_root)),
            sensitive_deny_patterns=tuple(SENSITIVE_FILE_DENY_PATTERNS),
            cli_allow=cli_sandbox_allow(effective_data_root),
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


def _add_variant(bucket: list[str], path: str | Path) -> None:
    for candidate in (
        os.path.abspath(os.path.expanduser(str(path))),
        os.path.realpath(os.path.expanduser(str(path))),
    ):
        if candidate and candidate not in bucket:
            bucket.append(candidate)


def _python_prefix_candidates() -> list[str]:
    """解释器被访问路径与真实安装前缀（uv 符号链接别名与真目录都要可读）。"""
    prefixes: list[str] = []
    current = os.path.abspath(sys.executable)
    seen: set[str] = set()
    while current not in seen:
        seen.add(current)
        parts = Path(current).parts
        if len(parts) >= 3 and parts[-2] == "bin":
            parent = str(Path(*parts[:-2]))
            for candidate in (parent, os.path.realpath(parent)):
                if candidate not in prefixes:
                    prefixes.append(candidate)
        if not os.path.islink(current):
            break
        target = os.readlink(current)
        current = target if os.path.isabs(target) else os.path.normpath(
            os.path.join(os.path.dirname(current), target))
    base = sys.base_prefix
    for candidate in (base, os.path.realpath(base)):
        if candidate and candidate not in prefixes:
            prefixes.append(candidate)
    return prefixes


def _certifi_ca_bundle() -> str | None:
    """httpx 创建 SSL context 读取的公共 CA 束（启动器运行时必需，非秘密）。"""
    try:
        import certifi
    except Exception:
        return None
    path = certifi.where()
    return path if os.path.isfile(path) else None


def launcher_runtime_allow_paths() -> CliSandboxAllow:
    """CLI 启动器最小运行时读取例外：venv＋解释器前缀＋可编辑包目录＋CA 束。"""
    package_dir = Path(__file__).resolve().parents[1]
    subpaths: list[str] = []
    literals: list[str] = []
    override_literals: list[str] = []
    _add_variant(subpaths, sys.prefix)
    for prefix in _python_prefix_candidates():
        _add_variant(subpaths, prefix)
    _add_variant(subpaths, package_dir)
    # 可编辑安装经 .pth 把后端根目录挂入 sys.path，导入包需能读取该目录项
    _add_variant(literals, package_dir.parent)
    ca_bundle = _certifi_ca_bundle()
    if ca_bundle is not None:
        _add_variant(override_literals, ca_bundle)
    return CliSandboxAllow(
        tuple(subpaths), tuple(literals), tuple(override_literals))


def cli_sandbox_allow(data_root: Path) -> CliSandboxAllow:
    """已登记 CLI 基础设施只读例外（镜像 executable_allowed 精确豁免语义）。"""
    subpaths: list[str] = []
    literals: list[str] = []
    bins = registered_cli_bins(data_root)
    if not bins:
        return CliSandboxAllow()
    managed = Path(data_root) / "managed-bin"
    _add_variant(subpaths, managed)
    for bin_path in bins:
        _add_variant(literals, bin_path)
    runtime = launcher_runtime_allow_paths()
    subpaths.extend(p for p in runtime.read_subpaths if p not in subpaths)
    literals.extend(p for p in runtime.read_literals if p not in literals)
    return CliSandboxAllow(
        tuple(subpaths), tuple(literals), runtime.override_literals)

def _norm(path: str) -> str:
    resolved = os.path.realpath(os.path.expanduser(path))
    return os.path.normcase(resolved) if os.name == "nt" else resolved


def _under(path: str, prefix: str) -> bool:
    norm_prefix = _norm(prefix)
    if norm_prefix == os.sep:
        return path == norm_prefix
    return path == norm_prefix or path.startswith(norm_prefix.rstrip(os.sep) + os.sep)


def detect_capability() -> SandboxCapability:
    """平台探针：macOS seatbelt／Windows AppContainer 提供 deny-default 文件隔离。"""
    if sys.platform == "darwin":
        if shutil.which("sandbox-exec") is not None:
            return SandboxCapability(True, SandboxMode.SEATBELT, "")
        return SandboxCapability(False, SandboxMode.SEATBELT, "sandbox_exec_missing")
    if sys.platform == "win32":
        from uwork_kernel.sandbox.windows import probe_windows_appcontainer
        return probe_windows_appcontainer()
    return SandboxCapability(False, SandboxMode.UNAVAILABLE, "unsupported_platform")


def build_child_env(config: SandboxConfig) -> dict[str, str]:
    """白名单环境：基础运行变量＋config.env；HOME/TMPDIR 指向执行根。"""
    env: dict[str, str] = {}
    for key in (*BASELINE_ENV_KEYS, *WINDOWS_BASELINE_ENV_KEYS):
        value = config.env.get(key) or os.environ.get(key)
        if value:
            env[key] = value
    env.update({key: value for key, value in config.env.items()})
    env.setdefault("PATH", "/usr/bin:/bin")
    env["HOME"] = str(config.env.get("HOME") or config.execution_root)
    env["TMPDIR"] = str(config.env.get("TMPDIR") or config.execution_root)
    if os.name == "nt":
        for key in ("USERPROFILE", "TEMP", "TMP"):
            env[key] = str(config.env.get(key) or config.execution_root)
    return env
