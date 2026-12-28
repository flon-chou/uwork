"""LocalSandbox 抽象与共享子进程收集（超时按进程组强杀）。"""

from __future__ import annotations

import asyncio
import contextlib
import os
import signal
from abc import ABC, abstractmethod
from dataclasses import dataclass

from uwork_kernel.sandbox.config import SandboxConfig


@dataclass(frozen=True)
class SandboxResult:
    exit_code: int
    stdout: bytes
    stderr: bytes
    timed_out: bool = False


class LocalSandbox(ABC):
    """进程沙箱基类；enforced_fields 用于校验配置约束是否真被强制。"""

    def __init__(self, config: SandboxConfig) -> None:
        self._config = config

    def enforced_fields(self) -> frozenset[str]:
        return frozenset()

    @abstractmethod
    async def execute(
        self,
        argv: list[str],
        *,
        cwd: str,
        timeout: float | None = None,
    ) -> SandboxResult:
        raise NotImplementedError


async def run_process(
    argv: list[str],
    *,
    cwd: str,
    env: dict[str, str],
    stdin_data: bytes | None,
    timeout: float | None,
) -> SandboxResult:
    """启动独立进程组，写 stdin 并关闭，并发消费 stdout/stderr；超时 killpg。"""
    process = await asyncio.create_subprocess_exec(
        *argv,
        cwd=cwd,
        env=env,
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
        start_new_session=True,
    )
    try:
        stdout, stderr = await asyncio.wait_for(
            process.communicate(stdin_data), timeout=timeout
        )
    except TimeoutError:
        _kill_group(process)
        with contextlib.suppress(TimeoutError, ProcessLookupError):
            await asyncio.wait_for(process.wait(), timeout=2.0)
        return SandboxResult(exit_code=-1, stdout=b"", stderr=b"timed out", timed_out=True)
    except asyncio.CancelledError:
        _kill_group(process)
        with contextlib.suppress(TimeoutError, ProcessLookupError):
            await asyncio.wait_for(process.wait(), timeout=2.0)
        raise
    return SandboxResult(
        exit_code=process.returncode if process.returncode is not None else -1,
        stdout=stdout,
        stderr=stderr,
        timed_out=False,
    )


def _kill_group(process: asyncio.subprocess.Process) -> None:
    if process.returncode is not None:
        return
    try:
        os.killpg(process.pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError, OSError):
        with contextlib.suppress(ProcessLookupError):
            process.kill()
