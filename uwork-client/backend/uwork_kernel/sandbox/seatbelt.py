"""macOS Seatbelt 沙箱后端（sandbox-exec -p deny-default profile；§3.20.8）。

路径经 realpath 解析别名并拒绝换行、转义引号/反斜杠；env 走白名单；
超时由共享收集器 killpg 强杀进程组。
"""

from __future__ import annotations

import os
import shutil
import sys

from uwork_kernel.sandbox.base import LocalSandbox, SandboxResult, run_process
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


def compile_seatbelt_profile(config: SandboxConfig) -> str:
    """编译 deny-default profile：系统运行只读＋读写挂载＋默认禁网。"""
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
    return "\n".join(lines)


class SeatbeltSandbox(LocalSandbox):
    """macOS seatbelt 后端（三约束均强制：读/写/禁网）。"""

    def enforced_fields(self) -> frozenset[str]:
        return frozenset({"read", "write", "network"})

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
                cwd=cwd or self._config.plugin_root,
                env=env,
                stdin_data=self._config.stdin_data,
                timeout=timeout,
            )
        except OSError as exc:
            raise SandboxUnavailableError("sandbox-exec 启动失败") from exc
