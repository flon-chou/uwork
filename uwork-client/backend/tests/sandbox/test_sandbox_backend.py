"""SandboxedBackend 挂官方 BackendBase 接缝：Bash backend=、文件策略门与 fail-closed。"""

from __future__ import annotations

import shutil
import sys
from pathlib import Path
from typing import Any

import pytest
from agentscope.tool import BackendBase, Bash, ExecResult

from uwork_kernel.sandbox.backend import SandboxedBackend, SandboxFilePolicyError
from uwork_kernel.sandbox.config import (
    MountSpec,
    SandboxCapability,
    SandboxConfig,
    SandboxMode,
    SandboxUnavailableError,
)

SEATBELT_OK = sys.platform == "darwin" and shutil.which("sandbox-exec") is not None


def _config(tmp_path: Path) -> tuple[SandboxConfig, Path, Path]:
    plugin = tmp_path / "plugin"
    data = tmp_path / "data"
    plugin.mkdir()
    data.mkdir()
    (plugin / "in.txt").write_text("hello\n", encoding="utf-8")
    cfg = SandboxConfig.for_plugin(
        plugin,
        data,
        mode=SandboxMode.SEATBELT if sys.platform == "darwin" else SandboxMode.UNAVAILABLE,
        stdin_data=b"payload",
    )
    return cfg, plugin, data


def test_backend_is_official_backendbase(tmp_path: Path) -> None:
    cfg, _, _ = _config(tmp_path)
    backend = SandboxedBackend(cfg)
    assert isinstance(backend, BackendBase)


def test_unavailable_mode_fail_closed(tmp_path: Path) -> None:
    plugin = tmp_path / "plugin"
    data = tmp_path / "data"
    plugin.mkdir()
    data.mkdir()
    cfg = SandboxConfig(
        mode=SandboxMode.UNAVAILABLE,
        mounts=(MountSpec(str(plugin), False), MountSpec(str(data), True)),
        plugin_root=str(plugin),
        plugin_data=str(data),
    )
    backend = SandboxedBackend(cfg)
    import asyncio

    with pytest.raises(SandboxUnavailableError):
        asyncio.run(backend.exec_shell(["/bin/sh", "-c", "echo x"], cwd=str(plugin), timeout=1))


def test_insufficient_enforced_fields_fail_closed(tmp_path: Path) -> None:
    cfg, _, _ = _config(tmp_path)
    capability = SandboxCapability(True, SandboxMode.SEATBELT, "")
    backend = SandboxedBackend(cfg, capability=capability)
    # 伪造后端只强制写限制（类似 Windows 受限令牌）→ hooks deny-default 所需读/网未强制即拒绝
    import asyncio

    from uwork_kernel.sandbox import backend as backend_module

    original = backend_module.SeatbeltSandbox

    class _WriteOnlySandbox:
        def __init__(self, config: SandboxConfig) -> None:
            self.config = config

        def enforced_fields(self) -> frozenset[str]:
            return frozenset({"write"})

    try:
        backend_module.SeatbeltSandbox = _WriteOnlySandbox  # type: ignore[assignment,misc]
        with pytest.raises(SandboxUnavailableError):
            asyncio.run(backend.exec_shell(["/bin/sh", "-c", "echo x"], cwd=str(cfg.plugin_root)))
    finally:
        backend_module.SeatbeltSandbox = original


async def test_file_stream_and_metadata_primitives_gated(tmp_path: Path) -> None:
    plugin = tmp_path / "plugin"
    data = tmp_path / "data"
    plugin.mkdir()
    data.mkdir()
    (plugin / "in.txt").write_text("hello\n", encoding="utf-8")
    outside = tmp_path / "outside.txt"
    outside.write_text("secret\n", encoding="utf-8")
    cfg = SandboxConfig.for_plugin(plugin, data, mode=SandboxMode.SEATBELT)
    backend = SandboxedBackend(
        cfg, capability=SandboxCapability(True, SandboxMode.SEATBELT, ""))

    async def _source() -> Any:
        yield b"part-1"
        yield b"part-2"

    await backend.write_stream(str(data / "stream.txt"), _source())
    assert (data / "stream.txt").read_bytes() == b"part-1part-2"
    with pytest.raises(SandboxFilePolicyError):
        await backend.write_stream(str(plugin / "bad.txt"), _source())

    async def _drain(path: str) -> bytes:
        chunks = [chunk async for chunk in backend.read_stream(path)]
        return b"".join(chunks)

    assert await _drain(str(plugin / "in.txt")) == b"hello\n"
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
    assert await backend.file_exists(str(plugin / "in.txt")) is True
    assert await backend.is_dir(str(plugin)) is True
    assert await backend.list_dir(str(plugin)) == ["in.txt"]
    assert (await backend.stat(str(plugin / "in.txt"))) is not None
    assert await backend.stat_mtime(str(plugin / "in.txt")) is not None


def test_file_primitives_policy_gate(tmp_path: Path) -> None:
    cfg, plugin, data = _config(tmp_path)
    backend = SandboxedBackend(cfg)
    import asyncio

    # write_file 仅允许 PLUGIN_DATA
    asyncio.run(backend.write_file(str(data / "x.txt"), b"ok"))
    assert (data / "x.txt").read_bytes() == b"ok"
    with pytest.raises(SandboxFilePolicyError):
        asyncio.run(backend.write_file(str(plugin / "write.txt"), b"bad"))
    # read_file 允许插件根，拒绝宿主外部路径
    if cfg.mode != SandboxMode.UNAVAILABLE:
        assert asyncio.run(backend.read_file(str(plugin / "in.txt"))) == b"hello\n"
    with pytest.raises(SandboxFilePolicyError):
        asyncio.run(backend.read_file(str(tmp_path / "outside.txt")))
    # delete_path 属于写面变更：PLUGIN_DATA 可删，插件根不可删
    asyncio.run(backend.delete_path(str(data / "x.txt")))
    assert not (data / "x.txt").exists()
    with pytest.raises(SandboxFilePolicyError):
        asyncio.run(backend.delete_path(str(plugin / "in.txt")))


@pytest.mark.skipif(not SEATBELT_OK, reason="需要 macOS sandbox-exec")
async def test_exec_shell_via_official_bash_and_policy(tmp_path: Path) -> None:
    cfg, plugin, data = _config(tmp_path)
    backend = SandboxedBackend(cfg)
    result: ExecResult = await backend.exec_shell(
        ["/bin/sh", "-c", f"echo ok; echo bad > '{plugin / 'w.txt'}' || true; "
         f"echo yes > '{data / 'w.txt'}'"],
        cwd=cfg.plugin_root,
        timeout=10,
    )
    assert result.exit_code == 0
    assert b"ok" in result.stdout
    assert not (plugin / "w.txt").exists()
    assert (data / "w.txt").read_text(encoding="utf-8").strip() == "yes"

    bash = Bash(backend=backend, cwd=cfg.plugin_root)
    agen = await bash(command="echo via-bash; pwd")
    chunks = [chunk async for chunk in agen]
    text = "".join(
        block.text for chunk in chunks for block in chunk.content if block.type == "text"
    )
    assert "via-bash" in text
    assert cfg.plugin_root in text


@pytest.mark.skipif(not SEATBELT_OK, reason="需要 macOS sandbox-exec")
async def test_timeout_maps_to_official_sentinel(tmp_path: Path) -> None:
    cfg, _, _ = _config(tmp_path)
    backend = SandboxedBackend(cfg)
    result = await backend.exec_shell(
        ["/bin/sh", "-c", "sleep 1"], cwd=cfg.plugin_root, timeout=0.15
    )
    assert result.exit_code == -1 and result.stderr == b"timed out"
