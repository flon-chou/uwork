"""stdio spawn-env 间接层判据（§3.18；US-CLI-36/37；需求 §8.5）。

- 令牌登记：单次消费、过期拒、撤能力、重放拒；
- spawn-env 端点：有效令牌换取 {command,args,env} 内存副本；已消费/未知令牌 403；
  无票据（壳层中间件）401；凭证缺失按 AUTHORIZATION_MISSING 拒绝；
- 装配面：声明凭证的 stdio 连接器写启动器＋capability_id＋令牌，env 恒空；
- 全链路：真实启动器子进程→spawn-env 换取→exec 真实 MCP 服务→工具调用拿到 env 凭证；
  ``.mcp``/数据根零凭证明文；凭证轮换经 remove_mcp/add_mcp 重建进程取新 env；
  撤销授权后进程移除并报 AUTHORIZATION_MISSING。
"""

from __future__ import annotations

import json
import re
import socket
import sys
import threading
import time
from pathlib import Path

import httpx
import pytest
import uvicorn
from agentscope.app.workspace_manager import LocalWorkspaceManager
from fastapi import FastAPI
from fastapi.testclient import TestClient

from uwork_kernel.api.spawn_env import (
    build_cli_spawn_env_router,
    build_spawn_env_router,
)
from uwork_kernel.connector.directory import ConnectorDirectory, load_specs
from uwork_kernel.connector.launcher import (
    LauncherFactory,
    SpawnEnvDenied,
    SpawnExchangeError,
    SpawnTokenRegistry,
    fetch_spawn_env,
    launcher_command,
)
from uwork_kernel.connector.launcher import (
    main as launcher_main,
)
from uwork_kernel.connector.runtime import ConnectorRuntime
from uwork_kernel.connector.secrets import CONNECTOR_AUTHORIZATION_MISSING, ConnectorSecretStore
from uwork_kernel.platform.identity import sign_ticket, ticket_middleware_entry

CID = "conncccc4444"
KEY = f"uwork:connector:{CID}:PARSER_TOKEN"
SECRET = b"kernel-secret-for-test"
ACCOUNT = "acct-stdio"


def _option_value(args: list[str], name: str) -> str:
    """按 ``--opt=value`` 形式取启动器选项值。"""
    prefix = f"{name}="
    return next(arg[len(prefix):] for arg in args if arg.startswith(prefix))

PROBE_SERVER = '''\
import os

from mcp.server.mcpserver import MCPServer

server = MCPServer("probe")


@server.tool()
def env_value(name: str) -> str:
    """Return an environment variable value."""
    return os.environ.get(name, "")


server.run()
'''


def test_registry_single_use_expiry_and_revoke() -> None:
    now = {"t": 0.0}
    registry = SpawnTokenRegistry(ttl_seconds=30.0, clock=lambda: now["t"])
    token = registry.issue(CID)
    assert registry.consume(token) == CID      # pending→consumed
    assert registry.consume(token) is None     # 重放拒绝
    expired = registry.issue(CID)
    now["t"] = 31.0
    assert registry.consume(expired) is None   # 过期拒绝
    fresh = registry.issue(CID)
    other = registry.issue("connother000")
    assert registry.revoke_capability(CID) >= 1  # 轮换：该能力全部登记失效
    assert registry.consume(fresh) is None
    assert registry.consume(token) is None
    assert registry.consume(other) == "connother000"  # 其他能力不受影响
    assert registry.consume("unknown-token") is None
    # CLI 作用域令牌：按作用域复用，sync 撤销失效作用域
    cli_token = registry.issue_cli("cli:p1:com.uwork/cli/cli.json")
    assert registry.issue_cli("cli:p1:com.uwork/cli/cli.json") == cli_token
    assert registry.resolve_cli(cli_token) == "cli:p1:com.uwork/cli/cli.json"
    assert registry.resolve_cli(cli_token) == "cli:p1:com.uwork/cli/cli.json"
    registry.sync_cli_scopes(set())
    assert registry.resolve_cli(cli_token) is None


def test_spawn_tokens_are_hex_and_never_start_with_dash() -> None:
    """令牌生成不变量：token_hex 字母表（[0-9a-f]），首字符不可能触发 argparse 选项歧义。"""
    registry = SpawnTokenRegistry()
    tokens = [registry.issue(f"conn-{index}") for index in range(512)]
    tokens += [
        registry.issue_cli(f"cli:plugin{index:04d}:com.uwork/cli/cli.json")
        for index in range(256)
    ]
    assert len(set(tokens)) == len(tokens)
    for token in tokens:
        assert token[0] != "-"
        assert re.fullmatch(r"[0-9a-f]{64}", token) is not None


def test_spawn_env_endpoint_consumes_and_rejects_replay() -> None:
    registry = SpawnTokenRegistry()
    payloads = {CID: {"command": "npx", "args": ["-y", "pkg"],
                      "env": {"PARSER_TOKEN": "plain-secret"}}}

    def spawn_payload(capability_id: str) -> dict[str, object]:
        if capability_id not in payloads:
            raise SpawnEnvDenied("连接器不可用")
        return payloads[capability_id]

    app = FastAPI()
    app.include_router(build_spawn_env_router(registry, spawn_payload=spawn_payload))
    client = TestClient(app)
    token = registry.issue(CID)

    response = client.post("/v1/connector-secrets/spawn-env",
                           json={"spawn_token": token})
    assert response.status_code == 200
    assert response.json() == payloads[CID]  # 取数为内存副本（含凭证 env）
    assert client.post("/v1/connector-secrets/spawn-env",
                       json={"spawn_token": token}).status_code == 403  # 重放拒
    assert client.post("/v1/connector-secrets/spawn-env",
                       json={"spawn_token": "unknown"}).status_code == 403


def test_spawn_env_payload_denied_maps_status() -> None:
    registry = SpawnTokenRegistry()

    def denied(_: str) -> dict[str, object]:
        raise SpawnEnvDenied("连接器凭证未授权", code=CONNECTOR_AUTHORIZATION_MISSING)

    app = FastAPI()
    app.include_router(build_spawn_env_router(registry, spawn_payload=denied))
    client = TestClient(app)
    token = registry.issue(CID)
    response = client.post("/v1/connector-secrets/spawn-env", json={"spawn_token": token})
    assert response.status_code == 403
    assert response.json()["detail"]["code"] == CONNECTOR_AUTHORIZATION_MISSING


def test_launcher_factory_override_has_no_credential_values(tmp_path: Path) -> None:
    registry = SpawnTokenRegistry()
    factory = LauncherFactory(kernel_url="http://127.0.0.1:18999",
                              ticket_factory=lambda: "ticket-value",
                              registry=registry,
                              command=("/opt/uwork-connector-launch", []))
    connector = tmp_path / "capabilities" / "connectors" / CID
    connector.mkdir(parents=True)
    (connector / "connector.json").write_text(json.dumps({
        "mcp_type": "stdio", "command": "npx", "args": ["-y", "pkg"],
        "env_key_refs": {"PARSER_TOKEN": KEY},
    }), encoding="utf-8")
    (spec,) = ConnectorDirectory.scan(tmp_path / "capabilities" / "connectors")
    command, args = factory.override(spec)
    assert command == "/opt/uwork-connector-launch"
    token = _option_value(args, "--spawn-token")
    # 全部选项以 --opt=value 传递：值以 - 开头时启动器不会误当新选项
    assert args == [
        "--kernel-url=http://127.0.0.1:18999",
        "--ticket=ticket-value",
        f"--capability-id={CID}",
        f"--spawn-token={token}",
    ]
    assert registry.consume(token) == CID  # 令牌绑定能力且登记为 pending
    assert "plain-secret" not in json.dumps(args)
    plain = tmp_path / "capabilities" / "connectors" / "connplain0000"
    plain.mkdir(parents=True)
    (plain / "connector.json").write_text(json.dumps({
        "mcp_type": "stdio", "command": "npx", "args": []}), encoding="utf-8")
    assert factory.override(ConnectorDirectory.load(plain)) is None  # 无凭证沿用真实 command


def test_launcher_accepts_option_values_starting_with_dash() -> None:
    """选项值以 - 开头时启动器仍能解析：等号形式传参，argparse 不再误当新选项。"""
    code = launcher_main([
        "--kernel-url=http://127.0.0.1:1",
        "--ticket=-ticket",
        "--capability-id=-capability",
        "--spawn-token=-spawn-token",
    ])
    assert code == 2  # 解析通过；内核不可达按交换失败返回 2（argparse 拒收会抛 SystemExit）


class _LiveServer:
    """uvicorn 线程（spawn-env 端点 + 票据门；仅测试用）。"""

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


def _connector_dir(root: Path, script: Path) -> Path:
    directory = root / "capabilities" / "connectors" / CID
    directory.mkdir(parents=True)
    (directory / "connector.json").write_text(json.dumps({
        "mcp_type": "stdio",
        "command": sys.executable,
        "args": [str(script)],
        "auth_type": "none",
        "env_key_refs": {"PARSER_TOKEN": KEY},
        "credential_keys": [{"key": "PARSER_TOKEN", "name": "PARSER_TOKEN"}],
    }), encoding="utf-8")
    return directory


async def _call_env_tool(client: object) -> str:
    tool = await client.get_tool("env_value")  # type: ignore[attr-defined]
    result = await tool(name="PARSER_TOKEN")
    return str(result.content[0].text)


async def test_stdio_spawn_env_full_chain_rotation_and_revoke(tmp_path: Path) -> None:
    """真实启动器子进程：换取 env→exec 真实 MCP 服务；零明文；轮换重建；撤销收敛。"""
    data_root = tmp_path / "data-root"
    account_dir = data_root / "accounts" / ACCOUNT
    (account_dir / "agents" / "agentA" / "skills").mkdir(parents=True)
    script = tmp_path / "probe_server.py"
    script.write_text(PROBE_SERVER, encoding="utf-8")
    specs = load_specs([_connector_dir(data_root, script)])

    store = ConnectorSecretStore()
    registry = SpawnTokenRegistry()
    holder: dict[str, ConnectorRuntime] = {}
    app = FastAPI(middleware=[ticket_middleware_entry(SECRET, expected_account=ACCOUNT)])
    app.include_router(build_spawn_env_router(
        registry, spawn_payload=lambda cid: holder["runtime"].spawn_payload(cid)))

    with _LiveServer(app) as server:
        launcher = LauncherFactory(
            kernel_url=server.base_url,
            ticket_factory=lambda: sign_ticket(SECRET, ACCOUNT, ttl_seconds=60),
            registry=registry)
        connectors = ConnectorRuntime(basedir=account_dir, user_id=ACCOUNT,
                                      secret_fetch=store.fetch, launcher=launcher)
        manager = LocalWorkspaceManager(basedir=str(account_dir),
                                        default_mcps=connectors.default_mcps)
        connectors.bind_manager(manager)
        holder["runtime"] = connectors
        store.replace({KEY: "stdio-secret-value"})
        first = await connectors.apply(specs)
        assert first["errors"] == [] and connectors.default_mcps == []  # 模板零凭证客户端

        workspace = await manager.get_workspace(ACCOUNT, "agentA", "")
        await connectors.ensure_session(workspace, "agentA", "s1")
        live = await workspace.list_mcps(agent_id="agentA", session_id="s1")
        (client,) = [item for item in live if item.name == CID]
        assert await _call_env_tool(client) == "stdio-secret-value"  # 首轮调用成功

        # 零明文：.mcp 与账号数据根扫描均无凭证值；仅启动器＋能力＋一次性令牌
        persisted = (account_dir / "agentA" / ".mcp").read_text(encoding="utf-8")
        assert "stdio-secret-value" not in persisted
        assert "--spawn-token=" in persisted and "--ticket=" in persisted
        for path in account_dir.rglob("*"):
            if path.is_file():
                assert "stdio-secret-value" not in path.read_text(
                    encoding="utf-8", errors="ignore")
        args = json.loads(persisted)["mcps"]["agentA"]["s1"][0]["mcp_config"]["args"]
        consumed_token = _option_value(args, "--spawn-token")

        # 重放拒：已消费令牌 403；无票据 401（壳层中间件）；未知令牌 403
        ticket = sign_ticket(SECRET, ACCOUNT, ttl_seconds=60)
        replay = httpx.post(f"{server.base_url}/v1/connector-secrets/spawn-env",
                            json={"spawn_token": consumed_token}, trust_env=False,
                            headers={"x-uwork-kernel-ticket": ticket})
        assert replay.status_code == 403
        assert httpx.post(f"{server.base_url}/v1/connector-secrets/spawn-env",
                          json={"spawn_token": "unknown"}, trust_env=False,
                          headers={"x-uwork-kernel-ticket": ticket}).status_code == 403
        assert httpx.post(f"{server.base_url}/v1/connector-secrets/spawn-env",
                          json={"spawn_token": consumed_token},
                          trust_env=False).status_code == 401

        # 凭证轮换：旧令牌作废，remove_mcp/add_mcp 重建进程后取新 env（§8.5）
        store.replace({KEY: "rotated-secret-value"})
        rotated = await connectors.apply(specs, refresh_existing=True)
        assert rotated["errors"] == []
        live = await workspace.list_mcps(agent_id="agentA", session_id="s1")
        (client,) = [item for item in live if item.name == CID]
        assert await _call_env_tool(client) == "rotated-secret-value"
        assert registry.consume(consumed_token) is None  # 旧令牌仍拒

        # 撤销授权：拒绝装配并移除进程，不静默
        store.replace({})
        revoked = await connectors.apply(specs)
        assert any(error.get("code") == CONNECTOR_AUTHORIZATION_MISSING
                   for error in revoked["errors"])
        assert await workspace.list_mcps(agent_id="agentA", session_id="s1") == []


def test_fetch_spawn_env_rejects_non_200_and_bad_shape() -> None:
    def denied(request: httpx.Request) -> httpx.Response:
        assert request.headers["x-uwork-kernel-ticket"] == "ticket"
        return httpx.Response(403, json={"message": "拒绝"})

    with pytest.raises(SpawnExchangeError):
        fetch_spawn_env(kernel_url="http://127.0.0.1:1", ticket="ticket",
                        spawn_token="token", transport=httpx.MockTransport(denied))

    def malformed(_: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"command": "npx", "args": "not-a-list"})

    with pytest.raises(SpawnExchangeError):
        fetch_spawn_env(kernel_url="http://127.0.0.1:1", ticket="ticket",
                        spawn_token="token", transport=httpx.MockTransport(malformed))


def test_fetch_spawn_env_cli_mode_uses_scoped_endpoint_without_ticket() -> None:
    def ok(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/v1/cli-spawn-env"
        assert "x-uwork-kernel-ticket" not in request.headers
        return httpx.Response(200, json={
            "command": "/bin/echo", "args": ["--default"],
            "env": {"CLI_TOKEN": "secret"},
        })

    plan = fetch_spawn_env(kernel_url="http://127.0.0.1:1",
                           spawn_token="scoped-token",
                           transport=httpx.MockTransport(ok))
    assert plan.command == "/bin/echo"
    assert plan.args == ["--default"]
    assert plan.env == {"CLI_TOKEN": "secret"}

    def connector(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/v1/connector-secrets/spawn-env"
        assert request.headers["x-uwork-kernel-ticket"] == "ticket"
        return httpx.Response(200, json={"command": "npx", "args": [], "env": {}})

    fetch_spawn_env(kernel_url="http://127.0.0.1:1", ticket="ticket",
                    spawn_token="token", transport=httpx.MockTransport(connector))


def test_cli_launcher_exchanges_scoped_token_forwards_args_and_revokes(
    tmp_path: Path,
) -> None:
    """真实启动器 CLI 模式：作用域令牌换取 env→exec 真 bin，用户参数在前默认参数在后。"""
    import os
    import subprocess

    probe = tmp_path / "probe-cli"
    probe.write_text(
        "#!/bin/sh\nprintf '%s|%s\\n' \"$CLI_TOKEN\" \"$*\"\n",
        encoding="utf-8",
    )
    probe.chmod(0o755)
    registry = SpawnTokenRegistry()
    app = FastAPI(middleware=[ticket_middleware_entry(SECRET, expected_account=ACCOUNT)])
    app.include_router(build_cli_spawn_env_router(
        registry, spawn_payload=lambda _scope: {
            "command": str(probe), "args": ["--default"],
            "env": {"CLI_TOKEN": "cli-secret-value"},
        }))
    scope = "cli:pluginbbbb22:com.uwork/cli/cli.json"
    token = registry.issue_cli(scope)
    command, base = launcher_command()
    with _LiveServer(app) as server:
        argv = [
            command, *base,
            f"--kernel-url={server.base_url}",
            "--cli", f"--spawn-token={token}", "--", "hello",
        ]
        path_env = os.path.dirname(command) + os.pathsep + os.environ.get("PATH", "")
        env = {**os.environ, "PATH": path_env}
        first = subprocess.run(argv, capture_output=True, text=True, env=env, timeout=15)
        assert first.returncode == 0, first.stderr
        assert first.stdout.strip() == "cli-secret-value|hello --default"
        # 作用域令牌按作用域复用：同一 shim 可重复调用
        second = subprocess.run(argv, capture_output=True, text=True, env=env, timeout=15)
        assert second.returncode == 0, second.stderr
        assert second.stdout.strip() == "cli-secret-value|hello --default"
        # 停用/撤销后令牌失效（启动器返回 2，且不吐出凭证）
        registry.sync_cli_scopes(set())
        revoked = subprocess.run(argv, capture_output=True, text=True, env=env, timeout=15)
        assert revoked.returncode == 2
        assert "cli-secret-value" not in revoked.stdout + revoked.stderr
