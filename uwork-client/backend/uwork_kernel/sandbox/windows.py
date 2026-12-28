"""Windows 受限令牌沙箱后端（CreateRestrictedToken + CreateProcessAsUserW）。

弃 AppContainer：WRITE_RESTRICTED 仅强制写限制（系统级位置写被拒），不强制
读/网隔离，故 backend 校验 enforced_fields 时不满足 hooks deny-default 约束，
平台探针按 fail-closed 披露；真实 Windows 执行体保留供后续核证与增强。
"""

from __future__ import annotations

import asyncio
import contextlib
import os
import subprocess
import sys
import tempfile
from pathlib import Path

from uwork_kernel.sandbox.base import LocalSandbox, SandboxResult
from uwork_kernel.sandbox.config import SandboxUnavailableError, build_child_env


def _command_line(argv: list[str]) -> str:
    return subprocess.list2cmdline(argv)


class WindowsRestrictedSandbox(LocalSandbox):
    """受限令牌后端（仅写限制面如实上报，不宣称读/网隔离）。"""

    def enforced_fields(self) -> frozenset[str]:
        return frozenset({"write"})

    async def execute(
        self,
        argv: list[str],
        *,
        cwd: str,
        timeout: float | None = None,
    ) -> SandboxResult:
        if sys.platform != "win32":
            raise SandboxUnavailableError("windows 受限令牌后端仅在 win32 可用")
        env = build_child_env(self._config)
        loop = asyncio.get_running_loop()
        return await loop.run_in_executor(
            None,
            lambda: _run_restricted(
                argv,
                cwd or self._config.plugin_root,
                env,
                self._config.stdin_data,
                timeout,
                self._config.plugin_data,
            ),
        )


def _run_restricted(
    argv: list[str],
    cwd: str,
    env: dict[str, str],
    stdin_data: bytes | None,
    timeout: float | None,
    plugin_data: str,
) -> SandboxResult:
    """win32 受限执行体：令牌派生→temp 重定向→CreateProcessAsUserW→同步等待。"""
    import ctypes
    from ctypes import wintypes

    if sys.platform != "win32":
        raise SandboxUnavailableError("windows 受限令牌后端仅在 win32 可用")
    advapi32 = ctypes.WinDLL("advapi32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

    class SID_AND_ATTRIBUTES(ctypes.Structure):
        _fields_ = [("Sid", wintypes.PSID), ("Attributes", wintypes.DWORD)]

    class STARTUPINFOW(ctypes.Structure):
        _fields_ = [
            ("cb", wintypes.DWORD),
            ("lpReserved", wintypes.LPWSTR),
            ("lpDesktop", wintypes.LPWSTR),
            ("lpTitle", wintypes.LPWSTR),
            ("dwX", wintypes.DWORD),
            ("dwY", wintypes.DWORD),
            ("dwXSize", wintypes.DWORD),
            ("dwYSize", wintypes.DWORD),
            ("dwXCountChars", wintypes.DWORD),
            ("dwYCountChars", wintypes.DWORD),
            ("dwFillAttribute", wintypes.DWORD),
            ("dwFlags", wintypes.DWORD),
            ("wShowWindow", wintypes.WORD),
            ("cbReserved2", wintypes.WORD),
            ("lpReserved2", ctypes.c_void_p),
            ("hStdInput", wintypes.HANDLE),
            ("hStdOutput", wintypes.HANDLE),
            ("hStdError", wintypes.HANDLE),
        ]

    class PROCESS_INFORMATION(ctypes.Structure):
        _fields_ = [
            ("hProcess", wintypes.HANDLE),
            ("hThread", wintypes.HANDLE),
            ("dwProcessId", wintypes.DWORD),
            ("dwThreadId", wintypes.DWORD),
        ]

    token_assign, token_duplicate, token_query = 0x0001, 0x0002, 0x0008
    disable_max_privilege, write_restricted = 0x0001, 0x0008
    create_unicode_env, create_no_window = 0x00000400, 0x08000000

    token = wintypes.HANDLE()
    if not advapi32.OpenProcessToken(
        kernel32.GetCurrentProcess(),
        token_assign | token_duplicate | token_query,
        ctypes.byref(token),
    ):
        raise SandboxUnavailableError("OpenProcessToken 失败")
    try:
        length = wintypes.DWORD()
        advapi32.GetTokenInformation(token, 1, None, 0, ctypes.byref(length))
        buffer = ctypes.create_string_buffer(length.value)
        if not advapi32.GetTokenInformation(
            token, 1, buffer, length.value, ctypes.byref(length)
        ):
            raise SandboxUnavailableError("GetTokenInformation 失败")
        user = ctypes.cast(buffer, ctypes.POINTER(SID_AND_ATTRIBUTES)).contents
        restricted = SID_AND_ATTRIBUTES(Sid=user.Sid, Attributes=0)
        new_token = wintypes.HANDLE()
        if not advapi32.CreateRestrictedToken(
            token,
            disable_max_privilege | write_restricted,
            0,
            None,
            0,
            None,
            1,
            ctypes.byref(restricted),
            ctypes.byref(new_token),
        ):
            raise SandboxUnavailableError("CreateRestrictedToken 失败")
    finally:
        kernel32.CloseHandle(token)

    data_dir = Path(plugin_data)
    data_dir.mkdir(parents=True, exist_ok=True)
    in_fd, in_path = tempfile.mkstemp(prefix=".hook-in-", dir=str(data_dir))
    out_fd, out_path = tempfile.mkstemp(prefix=".hook-out-", dir=str(data_dir))
    err_fd, err_path = tempfile.mkstemp(prefix=".hook-err-", dir=str(data_dir))
    for fd in (in_fd, out_fd, err_fd):
        os.close(fd)
    try:
        Path(in_path).write_bytes(stdin_data or b"")
        inner = (
            f'{_command_line(argv)} < "{in_path}" > "{out_path}" 2> "{err_path}"'
        )
        cmdline = ctypes.c_wchar_p(f'cmd.exe /d /s /c "{inner}"')
        env_block = ctypes.create_string_buffer(
            ("\0".join(f"{k}={v}" for k, v in env.items()) + "\0\0").encode("utf-16-le")
        )
        startup = STARTUPINFOW()
        startup.cb = ctypes.sizeof(STARTUPINFOW)
        info = PROCESS_INFORMATION()
        created = kernel32.CreateProcessAsUserW(
            new_token,
            None,
            cmdline,
            None,
            None,
            False,
            create_unicode_env | create_no_window,
            env_block,
            ctypes.c_wchar_p(cwd),
            ctypes.byref(startup),
            ctypes.byref(info),
        )
        if not created:
            kernel32.CloseHandle(new_token)
            raise SandboxUnavailableError("CreateProcessAsUserW 失败")
        try:
            wait_ms = 0xFFFFFFFF if timeout is None else max(int(timeout * 1000), 1)
            wait_result = kernel32.WaitForSingleObject(info.hProcess, wait_ms)
            if wait_result == 0x00000102:
                kernel32.TerminateProcess(info.hProcess, 1)
                return SandboxResult(-1, b"", b"timed out", timed_out=True)
            exit_code = wintypes.DWORD()
            kernel32.GetExitCodeProcess(info.hProcess, ctypes.byref(exit_code))
            return SandboxResult(
                int(exit_code.value),
                Path(out_path).read_bytes(),
                Path(err_path).read_bytes(),
            )
        finally:
            kernel32.CloseHandle(info.hThread)
            kernel32.CloseHandle(info.hProcess)
            kernel32.CloseHandle(new_token)
    finally:
        for path in (in_path, out_path, err_path):
            with contextlib.suppress(OSError):
                os.unlink(path)
