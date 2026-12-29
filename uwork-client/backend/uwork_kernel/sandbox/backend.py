"""SandboxedBackend：官方 BackendBase 接缝（模型 Bash/PowerShell 后端）。

继承官方 LocalBackend，覆写 exec_shell 为沙箱执行与文件原语策略门；
探针不支持或不能强制所需约束时抛 SandboxUnavailableError（调用方在
list_tools 已先探针回落裸机，不在此处遮挡）。
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from typing import Any

from agentscope.tool import DirEntry, ExecResult, LocalBackend

from uwork_kernel.sandbox.config import (
    SandboxCapability,
    SandboxConfig,
    SandboxMode,
    SandboxUnavailableError,
    detect_capability,
)
from uwork_kernel.sandbox.seatbelt import SeatbeltSandbox


class SandboxFilePolicyError(PermissionError):
    """沙箱文件原语策略拒绝（读/写越界；不在日志输出路径）。"""

    def __init__(self, action: str, path: str) -> None:
        super().__init__(f"沙箱文件策略拒绝：{action} 不在允许范围")
        self.action = action
        self.path = path


class SandboxedBackend(LocalBackend):
    """官方 BackendBase 的沙箱接缝（exec 与文件原语均受策略门）。"""

    def __init__(
        self,
        config: SandboxConfig,
        *,
        capability: SandboxCapability | None = None,
    ) -> None:
        super().__init__(workdir=config.execution_root)
        self._config = config
        self._capability = capability

    def _require_sandbox(self) -> Any:
        if self._config.mode == SandboxMode.UNAVAILABLE:
            raise SandboxUnavailableError("sandbox_unavailable")
        capability = self._capability or detect_capability()
        if not capability.supported or capability.mode == SandboxMode.UNAVAILABLE:
            raise SandboxUnavailableError(capability.reason or "sandbox_unavailable")
        if self._config.mode != capability.mode:
            raise SandboxUnavailableError("sandbox_mode_mismatch")
        sandbox: Any
        if capability.mode == SandboxMode.SEATBELT:
            sandbox = SeatbeltSandbox(self._config)
        elif capability.mode == SandboxMode.WINDOWS:
            from uwork_kernel.sandbox.windows import WindowsAppContainerSandbox
            sandbox = WindowsAppContainerSandbox(self._config)
        else:
            raise SandboxUnavailableError("unsupported_platform")
        required = {"read", "write"} | (
            set() if self._config.network_allow else {"network"})
        if not required <= sandbox.enforced_fields():
            raise SandboxUnavailableError("sandbox_insufficient_enforcement")
        return sandbox

    async def exec_shell(
        self,
        command: list[str],
        *,
        cwd: str | None = None,
        timeout: float | None = None,
    ) -> ExecResult:
        sandbox = self._require_sandbox()
        result = await sandbox.execute(
            list(command),
            cwd=cwd or self._config.execution_root,
            timeout=timeout,
        )
        if result.timed_out:
            return ExecResult(exit_code=-1, stdout=b"", stderr=b"timed out")
        return ExecResult(exit_code=result.exit_code, stdout=result.stdout, stderr=result.stderr)

    async def read_file(self, path: str) -> bytes:
        self._require_sandbox()
        if not self._config.is_readable(path):
            raise SandboxFilePolicyError("read", path)
        return await super().read_file(path)

    async def write_file(self, path: str, data: bytes) -> None:
        self._require_sandbox()
        if not self._config.is_writable(path):
            raise SandboxFilePolicyError("write", path)
        await super().write_file(path, data)

    async def delete_path(self, path: str) -> None:
        self._require_sandbox()
        if not self._config.is_writable(path):
            raise SandboxFilePolicyError("delete", path)
        await super().delete_path(path)

    def _require_readable(self, path: str) -> None:
        self._require_sandbox()
        if not self._config.is_readable(path):
            raise SandboxFilePolicyError("read", path)

    async def write_stream(self, path: str, stream: AsyncIterator[bytes]) -> None:
        self._require_sandbox()
        if not self._config.is_writable(path):
            raise SandboxFilePolicyError("write", path)
        await super().write_stream(path, stream)

    async def read_stream(
        self, path: str, chunk_size: int = 1048576
    ) -> AsyncIterator[bytes]:
        self._require_readable(path)
        async for chunk in super().read_stream(path, chunk_size):
            yield chunk

    async def file_exists(self, path: str) -> bool:
        self._require_readable(path)
        return await super().file_exists(path)

    async def is_dir(self, path: str) -> bool:
        self._require_readable(path)
        return await super().is_dir(path)

    async def list_dir(self, path: str, *, recursive: bool = False) -> list[str]:
        self._require_readable(path)
        return await super().list_dir(path, recursive=recursive)

    async def scandir(self, path: str) -> list[DirEntry]:
        self._require_readable(path)
        return await super().scandir(path)

    async def stat(self, path: str) -> DirEntry | None:
        self._require_readable(path)
        return await super().stat(path)

    async def stat_mtime(self, path: str) -> float | None:
        self._require_readable(path)
        return await super().stat_mtime(path)
