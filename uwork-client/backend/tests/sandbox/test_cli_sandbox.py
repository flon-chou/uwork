"""CLI 基础设施在 macOS 沙箱 Bash 内的受控只读/可执行例外（§3.20.7/§3.20.8）。"""

from __future__ import annotations

import json
import os
import shlex
import shutil
import socket
import sys
import threading
import time
from pathlib import Path
from typing import Any

import pytest
import uvicorn
from fastapi import FastAPI

from uwork_kernel.api.spawn_env import build_cli_spawn_env_router
from uwork_kernel.connector.launcher import SpawnTokenRegistry, launcher_command
from uwork_kernel.platform.identity import ticket_middleware_entry
from uwork_kernel.space.execution_root import SpaceExecutionWorkspace

SEATBELT_OK = sys.platform == "darwin" and shutil.which("sandbox-exec") is not None
ACCOUNT = "qz4m2xk7ab3c"
SECRET_VALUE = "cli-sandbox-secret-should-not-land"
SCOPE = "cli:pluginbbbb22:com.uwork/cli/cli.json"


class _LiveServer:
    def __init__(self, app: FastAPI) -> None:
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            self.port = sock.getsockname()[1]
        self.base_url = f"http://127.0.0.1:{self.port}"
        config = uvicorn.Config(app, host="127.0.0.1", port=self.port,
                                log_level="warning", access_log=False)
        self.server = uvicorn.Server(config)
        self.thread = threading.Thread(target=self.server.run, daemon=True)

    def __enter__(self) -> _LiveServer:
        self.thread.start()
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            try:
                with socket.create_connection(("127.0.0.1", self.port), timeout=0.2):
                    return self
            except OSError:
                time.sleep(0.05)
        raise RuntimeError("spawn-env 测试服务未就绪")

    def __exit__(self, *exc: object) -> None:
        self.server.should_exit = True
        self.thread.join(timeout=5)


async def _run_bash(bash: Any, command: str) -> str:
    agen = await bash(command=command)
    chunks = [chunk async for chunk in agen]
    return "\n".join(
        block.text
        for chunk in chunks
        for block in chunk.content
        if block.type == "text"
    )


@pytest.mark.skipif(not SEATBELT_OK, reason="需要 macOS sandbox-exec")
async def test_sandboxed_bash_runs_registered_cli_and_denies_others(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data_root = tmp_path / "data"
    managed = data_root / "managed-bin"
    managed.mkdir(parents=True)
    root = tmp_path / "workspace"
    root.mkdir()
    plugin_bin = (
        data_root / "capabilities" / "plugins" / "pluginbbbb22"
        / "com.uwork" / "cli" / "bin" / "demo-cli"
    )
    plugin_bin.parent.mkdir(parents=True)
    plugin_bin.write_text(
        "#!/bin/sh\necho \"token=$DEMO_TOKEN args=$*\"\n", encoding="utf-8")
    plugin_bin.chmod(0o755)
    sibling = plugin_bin.parent / "sibling.txt"
    sibling.write_text("sibling-secret", encoding="utf-8")
    unregistered_dir = data_root / "capabilities" / "plugins" / "plugincccc333"
    unregistered_dir.mkdir(parents=True)
    unregistered = unregistered_dir / "secret.txt"
    unregistered.write_text("unregistered-secret", encoding="utf-8")
    unregistered_exec = unregistered_dir / "tool.sh"
    unregistered_exec.write_text(
        "#!/bin/sh\necho unregistered-exec\n", encoding="utf-8")
    unregistered_exec.chmod(0o755)
    (managed / "registry.json").write_text(json.dumps({
        "version": 1,
        "entries": [{"name": "demo-cli", "bin_path": str(plugin_bin.resolve())}],
    }), encoding="utf-8")
    ssh_dir = root / ".ssh"
    ssh_dir.mkdir()
    (ssh_dir / "config").write_text("ssh-secret", encoding="utf-8")

    tokens = SpawnTokenRegistry()
    token = tokens.issue_cli(SCOPE)
    app = FastAPI(middleware=[
        ticket_middleware_entry(b"x" * 32, expected_account=ACCOUNT)])
    app.include_router(build_cli_spawn_env_router(
        tokens,
        spawn_payload=lambda _scope: {
            "command": str(plugin_bin.resolve()),
            "args": ["--mode", "e2e"],
            "env": {"DEMO_TOKEN": SECRET_VALUE},
        },
    ))
    with _LiveServer(app) as server:
        command, base_args = launcher_command()
        shim = managed / "demo-cli"
        argv = [
            command, *base_args,
            f"--kernel-url={server.base_url}",
            "--cli",
            f"--spawn-token={token}",
        ]
        shim.write_text(
            "#!/bin/sh\nexec " + " ".join(shlex.quote(part) for part in argv)
            + ' "$@"\n',
            encoding="utf-8",
        )
        shim.chmod(0o755)
        monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
        monkeypatch.setenv(
            "PATH", f"{managed}{os.pathsep}{os.environ.get('PATH', '')}")
        workspace = SpaceExecutionWorkspace(
            workdir=str(root),
            state_root=str(tmp_path / "state"),
            data_root=str(data_root),
        )
        await workspace.initialize()
        tools = await workspace.list_tools()
        bash = next(tool for tool in tools if tool.name == "Bash")

        created = await _run_bash(bash, "demo-cli hello")
        assert f"token={SECRET_VALUE} args=hello --mode e2e" in created
        assert "Operation not permitted" not in created

        sibling_out = await _run_bash(
            bash, f"cat {shlex.quote(str(sibling.resolve()))}")
        assert "sibling-secret" not in sibling_out
        unregistered_out = await _run_bash(
            bash, f"cat {shlex.quote(str(unregistered.resolve()))}")
        assert "unregistered-secret" not in unregistered_out
        exec_out = await _run_bash(
            bash, shlex.quote(str(unregistered_exec.resolve())))
        assert "unregistered-exec" not in exec_out
        ssh_out = await _run_bash(bash, 'cat "$HOME/.ssh/config"')
        assert "ssh-secret" not in ssh_out

        for path in data_root.rglob("*"):
            if path.is_file():
                assert SECRET_VALUE.encode() not in path.read_bytes(), path
