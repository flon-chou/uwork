"""macOS Seatbelt 沙箱后端（sandbox-exec -p deny-default profile；§3.20.8）。

执行根读写挂载＋系统运行只读；敏感路径按 path_policy 清单显式 deny（正则匹配）；
网络放行（对齐 QwenPaw）；路径经 realpath 解析并拒绝换行、转义引号/反斜杠；
env 走白名单；超时由共享收集器 killpg 强杀进程组。
"""

from __future__ import annotations

import os
import re
import shutil
import sys

from uwork_kernel.sandbox.base import SandboxResult, run_process
from uwork_kernel.sandbox.config import (
    DEVICE_WRITE_LITERALS,
    SYSTEM_READ_LITERALS,
    SYSTEM_READ_PREFIXES,
    SandboxConfig,
    SandboxUnavailableError,
    build_child_env,
)


def _sanitize_path(path: str) -> str:
    resolved = os.path.realpath(os.path.expanduser(path))
    if "\n" in resolved or "\r" in resolved:
        raise ValueError("seatbelt 路径不得含换行")
    return resolved.replace("\\", "\\\\").replace('"', '\\"')


def _glob_to_regex(pattern: str) -> str:
    parts: list[str] = []
    for char in pattern:
        if char == "*":
            parts.append(".*")
        elif char == "?":
            parts.append(".")
        else:
            parts.append(re.escape(char))
    return "^" + "".join(parts) + "$"


def _sanitize_regex(regex: str) -> str:
    if "\n" in regex or "\r" in regex:
        raise ValueError("seatbelt 正则不得含换行")
    return regex.replace("\\", "\\\\").replace('"', '\\"')


def compile_seatbelt_profile(config: SandboxConfig) -> str:
    """编译 deny-default profile：系统运行只读＋执行根读写＋敏感路径 deny＋网络策略。"""
    lines = [
        "(version 1)",
        "(deny default)",
        "(allow process-exec*)",
        "(allow process-fork)",
        "(allow signal (target self))",
        "(allow sysctl-read)",
    ]
    for literal in SYSTEM_READ_LITERALS:
        lines.append(f'(allow file-read* (literal "{literal}"))')
    for prefix in SYSTEM_READ_PREFIXES:
        lines.append(f'(allow file-read* (subpath "{_sanitize_path(prefix)}"))')
    lines.extend([
        "(allow mach-lookup)",
        "(allow ipc-posix-shm)",
        '(allow sysctl-read (sysctl-name-prefix "hw.") '
        '(sysctl-name-prefix "kern.") (sysctl-name-prefix "machdep.cpu."))',
    ])
    lines.append("(allow network*)" if config.network_allow else "(deny network*)")
    for mount in config.mounts:
        lines.append(f'(allow file-read* (subpath "{_sanitize_path(mount.path)}"))')
    for mount in config.mounts:
        if mount.writable:
            lines.append(f'(allow file-write* (subpath "{_sanitize_path(mount.path)}"))')
    for literal in DEVICE_WRITE_LITERALS:
        lines.append(f'(allow file-write* (literal "{literal}"))')
    for pattern in config.denied_patterns:
        regex = _sanitize_regex(_glob_to_regex(pattern))
        lines.append(f'(deny file-read* (regex "{regex}"))')
        lines.append(f'(deny file-write* (regex "{regex}"))')
    return "\n".join(lines)


class SeatbeltSandbox:
    """macOS seatbelt 后端（文件系统读写隔离；网络按配置放行）。"""

    def __init__(self, config: SandboxConfig) -> None:
        self._config = config

    def enforced_fields(self) -> frozenset[str]:
        fields = {"read", "write"}
        if not self._config.network_allow:
            fields.add("network")
        return frozenset(fields)

    async def execute(
        self,
        argv: list[str],
        *,
        cwd: str,
        timeout: float | None = None,
    ) -> SandboxResult:
        if sys.platform != "darwin":
            raise SandboxUnavailableError("seatbelt 仅支持 macOS")
        binary = shutil.which("sandbox-exec")
        if binary is None:
            raise SandboxUnavailableError("sandbox-exec 不可用")
        profile = compile_seatbelt_profile(self._config)
        env = build_child_env(self._config)
        command = [binary, "-p", profile, *argv]
        try:
            return await run_process(
                command,
                cwd=cwd or self._config.execution_root,
                env=env,
                stdin_data=self._config.stdin_data,
                timeout=timeout,
            )
        except OSError as exc:
            raise SandboxUnavailableError("sandbox-exec 启动失败") from exc
