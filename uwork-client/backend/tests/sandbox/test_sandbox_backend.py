"""SandboxedBackend 挂官方 BackendBase 接缝：Bash/PowerShell 执行与文件策略门。"""

from __future__ import annotations

import asyncio
import shutil
import sys
from pathlib import Path
from typing import Any

import pytest
from agentscope.tool import BackendBase, Bash, ExecResult, LocalBackend

from uwork_kernel.sandbox.backend import SandboxedBackend, SandboxFilePolicyError
from uwork_kernel.sandbox.config import (
    MountSpec,
    SandboxCapability,
    SandboxConfig,
    SandboxMode,
    SandboxUnavailableError,
)

SEATBELT_OK = sys.platform == "darwin" and shutil.which("sandbox-exec") is not None


def _config(tmp_path: Path) -> tuple[SandboxConfig, Path]:
    root = tmp_path / "workspace"
    root.mkdir(exist_ok=True)
    (root / "in.txt").write_text("hello\n", encoding="utf-8")
    cfg = SandboxConfig.for_execution_root(
        root,
        data_root=tmp_path / "data",
        mode=SandboxMode.SEATBELT if sys.platform == "darwin" else SandboxMode.UNAVAILABLE,
        stdin_data=b"payload",
    )
    return cfg, root


def test_backend_is_official_backendbase(tmp_path: Path) -> None:
    cfg, _ = _config(tmp_path)
    backend = SandboxedBackend(cfg)
    assert isinstance(backend, BackendBase)
    assert isinstance(backend, LocalBackend)


def test_unavailable_mode_fail_closed(tmp_path: Path) -> None:
    root = tmp_path / "workspace"
    root.mkdir()
    cfg = SandboxConfig(
        mode=SandboxMode.UNAVAILABLE,
        mounts=(MountSpec(str(root), True),),
        execution_root=str(root),
    )
    backend = SandboxedBackend(cfg)
    with pytest.raises(SandboxUnavailableError):
        asyncio.run(backend.exec_shell(["/bin/sh", "-c", "echo x"], cwd=str(root), timeout=1))


def test_insufficient_enforced_fields_rejected(tmp_path: Path) -> None:
    cfg, root = _config(tmp_path)
    capability = SandboxCapability(True, SandboxMode.SEATBELT, "")

    class _ReadOnlySandbox:
        def __init__(self, config: SandboxConfig) -> None:
            self.config = config

        def enforced_fields(self) -> frozenset[str]:
            return frozenset({"write"})

    backend = SandboxedBackend(cfg, capability=capability)
    import uwork_kernel.sandbox.backend as backend_module

    original = backend_module.SeatbeltSandbox
    try:
        backend_module.SeatbeltSandbox = _ReadOnlySandbox  # type: ignore[assignment,misc]
        with pytest.raises(SandboxUnavailableError):
            asyncio.run(backend.exec_shell(["/bin/sh", "-c", "echo x"], cwd=str(root)))
    finally:
        backend_module.SeatbeltSandbox = original


async def test_file_stream_and_metadata_primitives_gated(tmp_path: Path) -> None:
    root = tmp_path / "workspace"
    outside = tmp_path / "outside.txt"
    root.mkdir()
    root.mkdir(exist_ok=True)
    (root / "in.txt").write_text("hello\n", encoding="utf-8")
    outside.write_text("secret\n", encoding="utf-8")
    cfg = SandboxConfig.for_execution_root(
        root, data_root=tmp_path / "data", mode=SandboxMode.SEATBELT)
    backend = SandboxedBackend(
        cfg, capability=SandboxCapability(True, SandboxMode.SEATBELT, ""))

    async def _source() -> Any:
        yield b"part-1"
        yield b"part-2"

    await backend.write_stream(str(root / "stream.txt"), _source())
    assert (root / "stream.txt").read_bytes() == b"part-1part-2"
    with pytest.raises(SandboxFilePolicyError):
        await backend.write_stream(str(outside), _source())

    async def _drain(path: str) -> bytes:
        chunks = [chunk async for chunk in backend.read_stream(path)]
        return b"".join(chunks)

    assert await _drain(str(root / "in.txt")) == b"hello\n"
    with pytest.raises(SandboxFilePolicyError):
        await _drain(str(outside))
    for call in (
        backend.file_exists(str(outside)),
        backend.is_dir(str(tmp_path)),
        backend.list_dir(str(tmp_path)),
        backend.scandir(str(tmp_path)),
        backend.stat(str(outside)),
        backend.stat_mtime(str(outside)),
    ):
        with pytest.raises(SandboxFilePolicyError):
            await call
    assert await backend.file_exists(str(root / "in.txt")) is True
    assert await backend.is_dir(str(root)) is True
    assert set(await backend.list_dir(str(root))) == {"in.txt", "stream.txt"}
    assert (await backend.stat(str(root / "in.txt"))) is not None
    assert await backend.stat_mtime(str(root / "in.txt")) is not None


def test_file_primitives_policy_gate(tmp_path: Path) -> None:
    root = tmp_path / "workspace"
    root.mkdir()
    (root / "in.txt").write_text("hello\n", encoding="utf-8")
    outside = tmp_path / "outside.txt"
    outside.write_text("secret\n", encoding="utf-8")
    cfg = SandboxConfig.for_execution_root(
        root, data_root=tmp_path / "data", mode=SandboxMode.SEATBELT)
    backend = SandboxedBackend(cfg)

    asyncio.run(backend.write_file(str(root / "x.txt"), b"ok"))
    assert (root / "x.txt").read_bytes() == b"ok"
    with pytest.raises(SandboxFilePolicyError):
        asyncio.run(backend.write_file(str(outside), b"bad"))
    if cfg.mode != SandboxMode.UNAVAILABLE:
        assert asyncio.run(backend.read_file(str(root / "in.txt"))) == b"hello\n"
    with pytest.raises(SandboxFilePolicyError):
        asyncio.run(backend.read_file(str(outside)))
    asyncio.run(backend.delete_path(str(root / "x.txt")))
    assert not (root / "x.txt").exists()
    with pytest.raises(SandboxFilePolicyError):
        asyncio.run(backend.delete_path(str(outside)))


@pytest.mark.skipif(not SEATBELT_OK, reason="需要 macOS sandbox-exec")
async def test_exec_shell_via_official_bash_and_policy(tmp_path: Path) -> None:
    cfg, root = _config(tmp_path)
    outside = tmp_path / "outside-write.txt"
    backend = SandboxedBackend(cfg)
    result: ExecResult = await backend.exec_shell(
        ["/bin/sh", "-c",
         f"echo ok; echo bad > '{outside}' || true; echo yes > '{root / 'w.txt'}'"],
        cwd=cfg.execution_root,
        timeout=10,
    )
    assert result.exit_code == 0
    assert b"ok" in result.stdout
    assert not outside.exists()
    assert (root / "w.txt").read_text(encoding="utf-8").strip() == "yes"

    bash = Bash(backend=backend, cwd=cfg.execution_root)
    agen = await bash(command="echo via-bash; pwd")
    chunks = [chunk async for chunk in agen]
    text = "".join(
        block.text for chunk in chunks for block in chunk.content if block.type == "text"
    )
    assert "via-bash" in text
    assert cfg.execution_root in text


@pytest.mark.skipif(not SEATBELT_OK, reason="需要 macOS sandbox-exec")
async def test_timeout_maps_to_official_sentinel(tmp_path: Path) -> None:
    cfg, _ = _config(tmp_path)
    backend = SandboxedBackend(cfg)
    result = await backend.exec_shell(
        ["/bin/sh", "-c", "sleep 1"], cwd=cfg.execution_root, timeout=0.15
    )
    assert result.exit_code == -1 and result.stderr == b"timed out"
