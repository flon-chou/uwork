"""LocalSandbox 抽象与共享子进程收集（流式输出上限＋超时按进程组强杀）。"""

from __future__ import annotations

import asyncio
import contextlib
import os
import signal
from abc import ABC, abstractmethod
from dataclasses import dataclass

from uwork_kernel.sandbox.config import SandboxConfig

MAX_PROCESS_OUTPUT_BYTES = 1024 * 1024
OUTPUT_LIMIT_SENTINEL = b"output limit exceeded"
_READ_CHUNK_BYTES = 64 * 1024


@dataclass(frozen=True)
class SandboxResult:
    exit_code: int
    stdout: bytes
    stderr: bytes
    timed_out: bool = False
    output_limit_exceeded: bool = False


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


async def _write_stdin(
    process: asyncio.subprocess.Process, data: bytes | None
) -> None:
    if process.stdin is None:
        return
    try:
        if data:
            process.stdin.write(data)
            await process.stdin.drain()
    except (BrokenPipeError, ConnectionResetError):
        pass
    finally:
        process.stdin.close()


async def _collect_stream(
    process: asyncio.subprocess.Process,
    stream: asyncio.StreamReader | None,
    limit: int,
) -> tuple[bytes, bool]:
    if stream is None:
        return b"", False
    chunks: list[bytes] = []
    total = 0
    while True:
        chunk = await stream.read(_READ_CHUNK_BYTES)
        if not chunk:
            return b"".join(chunks), False
        if total + len(chunk) > limit:
            chunks.append(chunk[: max(0, limit - total)])
            _kill_group(process)
            return b"".join(chunks), True
        chunks.append(chunk)
        total += len(chunk)


async def _drain(
    process: asyncio.subprocess.Process,
    writer: asyncio.Task[None],
    out_task: asyncio.Task[tuple[bytes, bool]],
    err_task: asyncio.Task[tuple[bytes, bool]],
) -> tuple[bytes, bytes, bool]:
    await writer
    stdout, out_limited = await out_task
    stderr, err_limited = await err_task
    await process.wait()
    return stdout, stderr, out_limited or err_limited


async def _cancel(*tasks: asyncio.Task[object]) -> None:
    for task in tasks:
        if not task.done():
            task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)


async def run_process(
    argv: list[str],
    *,
    cwd: str,
    env: dict[str, str],
    stdin_data: bytes | None,
    timeout: float | None,
) -> SandboxResult:
    """启动独立进程组，写 stdin 并关闭，增量消费输出；超时/超限即 killpg。"""
    process = await asyncio.create_subprocess_exec(
        *argv,
        cwd=cwd,
        env=env,
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
        start_new_session=True,
    )
    writer = asyncio.create_task(_write_stdin(process, stdin_data))
    out_task = asyncio.create_task(
        _collect_stream(process, process.stdout, MAX_PROCESS_OUTPUT_BYTES))
    err_task = asyncio.create_task(
        _collect_stream(process, process.stderr, MAX_PROCESS_OUTPUT_BYTES))
    try:
        stdout, stderr, limited = await asyncio.wait_for(
            _drain(process, writer, out_task, err_task), timeout=timeout
        )
    except TimeoutError:
        _kill_group(process)
        await _cancel(writer, out_task, err_task)
        with contextlib.suppress(TimeoutError, ProcessLookupError):
            await asyncio.wait_for(process.wait(), timeout=2.0)
        return SandboxResult(exit_code=-1, stdout=b"", stderr=b"timed out", timed_out=True)
    except asyncio.CancelledError:
        _kill_group(process)
        await _cancel(writer, out_task, err_task)
        with contextlib.suppress(TimeoutError, ProcessLookupError):
            await asyncio.wait_for(process.wait(), timeout=2.0)
        raise
    if limited:
        return SandboxResult(
            exit_code=-1, stdout=stdout, stderr=OUTPUT_LIMIT_SENTINEL,
            timed_out=False, output_limit_exceeded=True,
        )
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
