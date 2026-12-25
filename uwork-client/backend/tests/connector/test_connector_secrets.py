"""连接器凭证内核半边判据（C2；§3.10/§3.18；US-CLI-36/37）。

- 内存存储全量替换/撤销；缺授权 secret_fetch 抛 CONNECTOR_AUTHORIZATION_MISSING；
- PUT /v1/connector-secrets：只接受已声明 key_ref、触发装配刷新、响应零回显；
- GET /v1/connector-secrets：声明键（键名/用途/状态）＋injectable 标记，零回显；
- 装配适用性：http 缺授权拒装配（CONNECTOR_AUTHORIZATION_MISSING）、stdio 凭证不注入
  （避免 .mcp 持久化明文，如实上报）；http 运行时头经官方 set_runtime_headers 注入活实例，
  持久化声明（.mcp）不含凭证值。
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from agentscope.app.workspace_manager import LocalWorkspaceManager
from agentscope.mcp import MCPClient
from fastapi import FastAPI
from fastapi.testclient import TestClient

from uwork_kernel.api.connector_secrets import build_connector_secrets_router
from uwork_kernel.connector.directory import ConnectorDirectory
from uwork_kernel.connector.launcher import LauncherFactory, SpawnTokenRegistry
from uwork_kernel.connector.runtime import ConnectorRuntime
from uwork_kernel.connector.secrets import (
    CONNECTOR_AUTHORIZATION_MISSING,
    ConnectorSecretError,
    ConnectorSecretStore,
)

CID_HTTP = "connbbbbb333"
CID_STDIO_AUTH = "connaaaaa222"
KEY_HTTP = f"uwork:connector:{CID_HTTP}:API_KEY"
KEY_STDIO = f"uwork:connector:{CID_STDIO_AUTH}:PARSER_TOKEN"


def _make_connector(root: Path, cid: str, manifest: dict) -> Path:
    directory = root / "capabilities" / "connectors" / cid
    directory.mkdir(parents=True)
    (directory / "connector.json").write_text(
        json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
    return directory


@pytest.fixture
def env(tmp_path: Path):
    root = tmp_path / "data-root"
    root.mkdir()
    _make_connector(root, CID_HTTP, {
        "mcp_type": "http", "url": "https://mcp.example.com/mcp",
        "auth_type": "custom-header",
        "headers_key_refs": {"X-API-Key": KEY_HTTP},
        "credential_keys": [{"key": "API_KEY", "name": "X-API-Key",
                             "description": "组织访问密钥"}],
    })
    _make_connector(root, CID_STDIO_AUTH, {
        "mcp_type": "stdio", "command": "npx", "args": ["-y", "pkg"],
        "auth_type": "none",
        "env_key_refs": {"PARSER_TOKEN": KEY_STDIO},
        "credential_keys": [{"key": "PARSER_TOKEN", "name": "PARSER_TOKEN"}],
    })
    connectors = root / "capabilities" / "connectors"
    return root, connectors, ConnectorDirectory.scan(connectors)


# —— 存储与取数 ——


def test_store_replace_and_fetch() -> None:
    store = ConnectorSecretStore()
    assert store.replace({KEY_HTTP: "secret-value", "unknown": "x"}) == 2
    assert store.fetch(KEY_HTTP) == "secret-value"
    # 空值＝撤销
    store.replace({KEY_HTTP: ""})
    assert not store.has(KEY_HTTP)
    with pytest.raises(ConnectorSecretError) as ei:
        store.fetch(KEY_HTTP)
    assert ei.value.code == CONNECTOR_AUTHORIZATION_MISSING


# —— 端点 ——


def test_push_only_accepts_declared_key_refs_and_refreshes(env) -> None:
    _, connectors, _ = env
    store = ConnectorSecretStore()
    refreshed: list[int] = []

    async def changed() -> dict[str, object]:
        refreshed.append(1)
        return {"applied": [], "removed": [], "errors": []}

    app = FastAPI()
    app.include_router(build_connector_secrets_router(
        store, connector_dirs=lambda: [connectors / CID_HTTP], on_changed=changed))
    client = TestClient(app)

    response = client.put("/v1/connector-secrets", json={"secrets": {
        KEY_HTTP: "plain-secret-value", "uwork:connector:unknown:X": "dropped"}})
    assert response.status_code == 200
    body = response.json()
    assert body["stored"] == 1
    assert refreshed == [1]
    # 零回显：响应不含凭证值
    assert "plain-secret-value" not in response.text
    assert store.fetch(KEY_HTTP) == "plain-secret-value"

    # 主进程票据通道以 body 判定 POST：推送端点 PUT/POST 同义
    post = client.post("/v1/connector-secrets", json={"secrets": {KEY_HTTP: "rotated"}})
    assert post.status_code == 200
    assert store.fetch(KEY_HTTP) == "rotated"


def test_declarations_show_keys_status_without_values(env) -> None:
    root, connectors, _ = env
    store = ConnectorSecretStore()
    store.replace({KEY_HTTP: "configured-value"})
    app = FastAPI()
    app.include_router(build_connector_secrets_router(
        store, connector_dirs=lambda: [connectors / CID_HTTP,
                                       connectors / CID_STDIO_AUTH]))
    client = TestClient(app)

    response = client.get("/v1/connector-secrets")
    assert response.status_code == 200
    rows = {row["capability_id"]: row for row in response.json()["connectors"]}
    http_row = rows[CID_HTTP]
    assert http_row["injectable"] is True
    (key,) = http_row["keys"]
    assert key["key"] == "API_KEY"
    assert key["name"] == "X-API-Key"
    assert key["description"] == "组织访问密钥"
    assert key["status"] == "configured"
    stdio_row = rows[CID_STDIO_AUTH]
    # 默认（无间接层）如实 False；接入 spawn-env 间接层后转 True（app 按实现面传参）
    assert stdio_row["injectable"] is False
    assert stdio_row["keys"][0]["status"] == "missing"
    assert "configured-value" not in response.text

    indirect = FastAPI()
    indirect.include_router(build_connector_secrets_router(
        store, connector_dirs=lambda: [connectors / CID_STDIO_AUTH],
        stdio_injectable=True))
    rows2 = {row["capability_id"]: row for row in TestClient(indirect).get(
        "/v1/connector-secrets").json()["connectors"]}
    assert rows2[CID_STDIO_AUTH]["injectable"] is True


# —— 装配适用性与运行时注入 ——


async def test_eligibility_and_runtime_header_injection(env, tmp_path: Path) -> None:
    root, connectors, specs = env
    account_dir = root / "accounts" / "acct"
    workdir = account_dir / "agentA"
    (workdir / "skills").mkdir(parents=True)
    (account_dir / "agents" / workdir.name / "skills").mkdir(parents=True, exist_ok=True)

    store = ConnectorSecretStore()
    live_clients = []
    manager = LocalWorkspaceManager(basedir=str(account_dir))
    runtime = ConnectorRuntime(basedir=account_dir, user_id="acct",
                               manager=manager, default_mcps=live_clients,
                               secret_fetch=store.fetch)
    workspace = await manager.get_workspace("acct", "agentA", "")

    # 未授权：http 拒装配（CONNECTOR_AUTHORIZATION_MISSING）；stdio 凭证不注入（如实上报）
    blocked = await runtime.apply(specs)
    codes = {error.get("code") for error in blocked["errors"]}
    assert "CONNECTOR_AUTHORIZATION_MISSING" in codes
    assert "CONNECTOR_SECRET_INJECTION_UNSUPPORTED" in codes
    assert live_clients == []  # 不静默装配

    # 授权后：http 模板装配；会话跟踪后刷新运行时头（§1.4 数据根零明文）
    store.replace({KEY_HTTP: "plain-secret-value"})
    applied = await runtime.apply(specs)
    assert [client.name for client in live_clients] == [CID_HTTP]
    assert applied["errors"]  # stdio 缺授权仍逐项上报
    await runtime.prepare_session(workspace, "agentA", "s1")
    await runtime.apply(specs, refresh_existing=True)
    (live,) = await workspace.list_mcps(agent_id="agentA", session_id="s1")
    # 官方运行时请求头（set_runtime_headers 活实例状态；不入 model_dump/持久化）
    assert live._runtime_headers == {"X-API-Key": "plain-secret-value"}
    assert live.model_dump()["mcp_config"]["headers"] in ({}, None)
    for path in account_dir.rglob("*"):
        if path.is_file():
            assert "plain-secret-value" not in path.read_text(
                encoding="utf-8", errors="ignore")

    # 凭证轮换：既有活实例刷新运行时头（下一轮生效）
    store.replace({KEY_HTTP: "rotated-value"})
    await runtime.apply(specs, refresh_existing=True)
    assert live._runtime_headers == {"X-API-Key": "rotated-value"}

    # 撤销：回到未授权（拒装配）
    store.replace({})
    revoked = await runtime.apply(specs)
    assert any(error.get("code") == CONNECTOR_AUTHORIZATION_MISSING
               for error in revoked["errors"])
    assert live_clients == []
    assert await workspace.list_mcps(agent_id="agentA", session_id="s1") == []

async def test_stdio_eligibility_and_spawn_payload_with_launcher(env) -> None:
    """间接层接入后：stdio 缺授权报 AUTHORIZATION_MISSING（非 UNSUPPORTED），
    凭证不进模板面，spawn-env 取数为内存副本（令牌单次消费；撤销即拒）。"""
    root, _, specs = env
    account_dir = root / "accounts" / "acct2"
    account_dir.mkdir(parents=True)
    store = ConnectorSecretStore()
    registry = SpawnTokenRegistry()
    launcher = LauncherFactory(kernel_url="http://127.0.0.1:1",
                               ticket_factory=lambda: "ticket", registry=registry)
    live: list[MCPClient] = []
    runtime = ConnectorRuntime(basedir=account_dir, user_id="acct2", default_mcps=live,
                               secret_fetch=store.fetch, launcher=launcher)
    denied = await runtime.apply(specs)
    codes = {error.get("code") for error in denied["errors"]}
    assert CONNECTOR_AUTHORIZATION_MISSING in codes
    assert "CONNECTOR_SECRET_INJECTION_UNSUPPORTED" not in codes
    assert live == []  # 不静默装配

    store.replace({KEY_STDIO: "plain-secret-value"})
    await runtime.apply(specs)
    assert live == []  # stdio 凭证不进 default_mcps 模板面（令牌按会话签发）
    payload = runtime.spawn_payload(CID_STDIO_AUTH)
    assert payload["env"] == {"PARSER_TOKEN": "plain-secret-value"}
    assert payload["command"] == "npx" and payload["args"] == ["-y", "pkg"]
    assert "plain-secret-value" not in json.dumps(payload["args"])

    token = registry.issue(CID_STDIO_AUTH)
    assert registry.consume(token) == CID_STDIO_AUTH  # 单次消费
    assert registry.consume(token) is None            # 重放拒绝

    store.replace({})  # 撤销授权：取数拒绝，不返回空 env 冒充成功
    with pytest.raises(Exception) as ei:
        runtime.spawn_payload(CID_STDIO_AUTH)
    assert getattr(ei.value, "code", None) == CONNECTOR_AUTHORIZATION_MISSING


# —— M5：可选凭证（is_required 过滤） ——


def _optional_specs(tmp_path: Path):
    from uwork_kernel.connector.directory import ConnectorSpec, CredentialKeyMeta

    http = ConnectorSpec(
        capability_id="connopt222222",
        mcp_type="http",
        url="https://mcp.example.com/mcp",
        auth_type="custom-header",
        headers_key_refs={
            "X-API-Key": "uwork:connector:connopt222222:API_KEY",
            "X-Trace": "uwork:connector:connopt222222:TRACE",
        },
        credential_keys=(
            CredentialKeyMeta(key="API_KEY", name="X-API-Key", is_required=True),
            CredentialKeyMeta(key="TRACE", name="X-Trace", is_required=False),
        ),
    )
    stdio = ConnectorSpec(
        capability_id="connopt333333",
        mcp_type="stdio",
        command="npx",
        args=("serve",),
        env_key_refs={
            "API_KEY": "uwork:connector:connopt333333:API_KEY",
            "DEBUG_FLAG": "uwork:connector:connopt333333:DEBUG",
        },
        credential_keys=(
            CredentialKeyMeta(key="API_KEY", name="API_KEY", is_required=True),
            CredentialKeyMeta(key="DEBUG", name="DEBUG_FLAG", is_required=False),
        ),
    )
    return http, stdio


async def test_optional_credentials_missing_do_not_block_or_inject(env, tmp_path: Path) -> None:
    """M5：可选键缺失不阻断装配、不注入；必填缺失仍拒并只报必填键。"""
    from uwork_kernel.connector.secrets import missing_key_refs, runtime_headers

    http_spec, stdio_spec = _optional_specs(tmp_path)
    store = ConnectorSecretStore()
    store.replace({"uwork:connector:connopt222222:API_KEY": "k",
                   "uwork:connector:connopt333333:API_KEY": "k"})

    # 可选缺失：装配前校验只关心必填
    assert missing_key_refs(http_spec, store.fetch) == []
    assert missing_key_refs(stdio_spec, store.fetch) == []
    # 可选缺失：header/env 即省略（不注入空值）
    assert runtime_headers(http_spec, store.fetch) == {"X-API-Key": "k"}

    root = tmp_path / "opt-root"
    account_dir = root / "accounts" / "acct"
    account_dir.mkdir(parents=True)
    runtime = ConnectorRuntime(basedir=account_dir, user_id="acct",
                               secret_fetch=store.fetch, launcher=None)
    # stdio 无 launcher：不参与本用例；仅验证 spawn_payload 的可选过滤需有 launcher
    from uwork_kernel.connector.launcher import LauncherFactory, SpawnTokenRegistry

    registry = SpawnTokenRegistry()
    launcher = LauncherFactory(kernel_url="http://127.0.0.1:1",
                               ticket_factory=lambda: "t", registry=registry)
    runtime = ConnectorRuntime(basedir=account_dir, user_id="acct",
                               secret_fetch=store.fetch, launcher=launcher)
    await runtime.apply([stdio_spec])
    payload = runtime.spawn_payload("connopt333333")
    assert payload["env"] == {"API_KEY": "k"}  # DEBUG_FLAG 未配置 → 省略

    # 可选键配置后即注入
    store.replace({"uwork:connector:connopt222222:API_KEY": "k",
                   "uwork:connector:connopt222222:TRACE": "t",
                   "uwork:connector:connopt333333:API_KEY": "k",
                   "uwork:connector:connopt333333:DEBUG": "1"})
    assert runtime_headers(http_spec, store.fetch) == {"X-API-Key": "k", "X-Trace": "t"}
    assert runtime.spawn_payload("connopt333333")["env"] == {
        "API_KEY": "k", "DEBUG_FLAG": "1"}

    # 必填缺失：只报必填键并阻断装配
    store.replace({"uwork:connector:connopt222222:TRACE": "t"})
    assert missing_key_refs(http_spec, store.fetch) == [
        "uwork:connector:connopt222222:API_KEY"]


# —— CRED2：前缀拼接（B2）与空 map 撤销（B3）与刷新串行（M2） ——


def test_runtime_headers_applies_declared_prefix_once_and_bearer_forces() -> None:
    from uwork_kernel.connector.directory import (
        ConnectorSpec,
        CredentialKeyMeta,
    )
    from uwork_kernel.connector.secrets import runtime_headers

    values = {
        "uwork:connector:pre1:PARSER_TOKEN": "raw-token",
        "uwork:connector:pre1:BASIC_KEY": "YWJj",
        "uwork:connector:pre1:BEARER_KEY": "abc123",
        "uwork:connector:pre1:ALREADY_KEY": "Bearer already",
    }
    fetch = values.__getitem__
    custom = ConnectorSpec(
        capability_id="pre1",
        mcp_type="http",
        url="https://mcp.example.com/mcp",
        auth_type="custom-header",
        headers_key_refs={
            "Authorization": "uwork:connector:pre1:PARSER_TOKEN",
            "X-Basic": "uwork:connector:pre1:BASIC_KEY",
            "X-Already": "uwork:connector:pre1:ALREADY_KEY",
        },
        credential_keys=(
            CredentialKeyMeta(key="PARSER_TOKEN", name="Authorization",
                              is_required=True, prefix="Bearer "),
            CredentialKeyMeta(key="BASIC_KEY", name="X-Basic",
                              is_required=True, prefix="Basic "),
            CredentialKeyMeta(key="ALREADY_KEY", name="X-Already",
                              is_required=True, prefix="Bearer "),
        ),
    )
    headers = runtime_headers(custom, fetch)
    assert headers["Authorization"] == "Bearer raw-token"
    assert headers["X-Basic"] == "Basic YWJj"
    # 已带同前缀不重复拼接（拼接一次、刷新幂等）
    assert headers["X-Already"] == "Bearer already"

    bearer = ConnectorSpec(
        capability_id="pre1",
        mcp_type="http",
        url="https://mcp.example.com/mcp",
        auth_type="bearer",
        headers_key_refs={"Authorization": "uwork:connector:pre1:BEARER_KEY"},
        credential_keys=(
            CredentialKeyMeta(key="BEARER_KEY", name="Authorization", is_required=True),
        ),
    )
    # bearer 即使声明元数据无前缀也强制 Bearer
    assert runtime_headers(bearer, fetch) == {"Authorization": "Bearer abc123"}


async def test_set_headers_clears_stale_headers_with_empty_map(env) -> None:
    """B3：声明 headers_key_refs 的 http 客户端在键全部撤销后仍以空 map 刷新（清旧头）。"""
    from uwork_kernel.connector.directory import ConnectorSpec, CredentialKeyMeta
    from uwork_kernel.connector.runtime import ConnectorRuntime

    spec = ConnectorSpec(
        capability_id="clear1111111",
        mcp_type="http",
        url="https://mcp.example.com/mcp",
        auth_type="custom-header",
        headers_key_refs={"X-API-Key": "uwork:connector:clear1111111:API_KEY"},
        credential_keys=(
            CredentialKeyMeta(key="API_KEY", name="X-API-Key", is_required=False),
        ),
    )
    store = ConnectorSecretStore()  # 未配置（可选缺失）→ 解析为空表
    runtime = ConnectorRuntime(basedir=env[0] / "accounts" / "acct",
                               user_id="acct", secret_fetch=store.fetch)

    class Client:
        def __init__(self) -> None:
            self.calls: list[dict[str, str]] = []

        async def set_runtime_headers(self, headers: dict[str, str]) -> None:
            self.calls.append(headers)

    client = Client()
    await runtime._set_headers(None, client, spec)  # type: ignore[arg-type]
    assert client.calls == [{}]

    store.replace({"uwork:connector:clear1111111:API_KEY": "secret"})
    await runtime._set_headers(None, client, spec)  # type: ignore[arg-type]
    assert client.calls[-1] == {"X-API-Key": "secret"}

    store.replace({})
    await runtime._set_headers(None, client, spec)  # type: ignore[arg-type]
    assert client.calls[-1] == {}  # 撤销后清空旧运行时头


async def test_connector_refresh_serializes_with_account_lock(env) -> None:
    """M2：凭证刷新与启停/卸载共享账号级锁（锁被占用时刷新等待）。"""
    import asyncio

    from uwork_kernel.connector.sync import connector_refresh

    entered = asyncio.Event()
    release = asyncio.Event()

    class Runtime:
        async def apply(self, specs, *, refresh_existing: bool = False):  # noqa: ANN001
            entered.set()
            await release.wait()
            return {"applied": [], "removed": [], "errors": []}

    lock = asyncio.Lock()
    refresh = connector_refresh(Runtime(), lambda: [], lock=lock)  # type: ignore[arg-type]
    task = asyncio.create_task(refresh())
    await asyncio.wait_for(entered.wait(), timeout=1)
    # 锁内：刷新挂起时，另一变更（模拟安装/停用）不得进入
    blocked = asyncio.create_task(_enter_lock(lock))
    await asyncio.sleep(0.05)
    assert not blocked.done()
    release.set()
    await task
    await blocked


async def _enter_lock(lock) -> None:  # noqa: ANN001
    async with lock:
        return


# —— CRED3：M2 前缀注入校验 / M3 刷新失败上抛 / m5 慢 MCP 不占锁 ——


def test_prefix_validation_matches_server_anchor() -> None:
    """M2：注入面与服务端生成面同锚——可见 ASCII、≤32、无 CR/LF；可选键也 fail-closed。"""
    from uwork_kernel.connector.directory import (
        CONNECTOR_MANIFEST_INVALID,
        ConnectorSpec,
        CredentialKeyMeta,
    )
    from uwork_kernel.connector.secrets import runtime_headers

    def spec_with(prefix: str) -> ConnectorSpec:
        return ConnectorSpec(
            capability_id="pre2",
            mcp_type="http",
            url="https://mcp.example.com/mcp",
            auth_type="custom-header",
            headers_key_refs={"X-Key": "uwork:connector:pre2:KEY"},
            # 可选键：仍须对非法前缀 fail-closed（不静默跳过头）
            credential_keys=(CredentialKeyMeta(
                key="KEY", name="X-Key", is_required=False, prefix=prefix),),
        )

    for bad in ("Bearer\r\nX-Evil: 1", "Bearer\n", "令牌 ", "A" * 33):
        with pytest.raises(ConnectorSecretError) as ei:
            runtime_headers(spec_with(bad), lambda ref: "value")
        assert ei.value.code == CONNECTOR_MANIFEST_INVALID

    # 合法前缀（含空格）仍正常注入
    assert runtime_headers(spec_with("Bearer "), lambda ref: "value") == {
        "X-Key": "Bearer value"}


def test_push_reports_refresh_failure_but_not_eligibility(env) -> None:
    """M3：运行时刷新失败回 502（主进程保留待补推）；撤销后的缺授权属期望状态仍 200。"""
    _, connectors, _ = env
    store = ConnectorSecretStore()
    assembly: dict[str, object] = {"applied": [], "removed": [], "errors": []}

    async def changed() -> dict[str, object]:
        return assembly

    app = FastAPI()
    app.include_router(build_connector_secrets_router(
        store, connector_dirs=lambda: [connectors / CID_HTTP], on_changed=changed))
    client = TestClient(app)

    assembly["errors"] = [{"capability_id": CID_HTTP, "message": "凭证注入失败",
                           "refresh": True}]
    response = client.put("/v1/connector-secrets",
                          json={"secrets": {KEY_HTTP: "secret-v"}})
    assert response.status_code == 502
    body = response.json()
    assert body["status"] == "refresh_failed"
    assert body["stored"] == 1
    assert "secret-v" not in response.text
    assert store.fetch(KEY_HTTP) == "secret-v"  # 内存副本仍接收（失败只回刷新面）

    # 撤销后的缺授权（无 refresh 标记）＝期望状态：推送本身成功
    assembly["errors"] = [{"capability_id": CID_HTTP,
                           "code": CONNECTOR_AUTHORIZATION_MISSING,
                           "message": "连接器凭证未授权，拒绝装配"}]
    steady = client.put("/v1/connector-secrets", json={"secrets": {}})
    assert steady.status_code == 200
    assert steady.json()["status"] == "ok"


async def test_refresh_failure_surfaces_in_assembly_errors(env, monkeypatch) -> None:
    """M3：_refresh_live 注入失败带 refresh 标记进 errors（不再只记日志）。"""
    root, _, specs = env
    account_dir = root / "accounts" / "acct-r"
    workdir = account_dir / "agentR"
    (workdir / "skills").mkdir(parents=True)
    (account_dir / "agents" / workdir.name / "skills").mkdir(parents=True, exist_ok=True)

    store = ConnectorSecretStore()
    store.replace({KEY_HTTP: "value"})
    live: list[MCPClient] = []
    manager = LocalWorkspaceManager(basedir=str(account_dir))
    runtime = ConnectorRuntime(basedir=account_dir, user_id="acct-r", manager=manager,
                               default_mcps=live, secret_fetch=store.fetch)
    await runtime.apply(specs)
    workspace = await manager.get_workspace("acct-r", "agentR", "")
    await runtime.prepare_session(workspace, "agentR", "s1")

    async def boom(workspace, client, spec) -> None:  # noqa: ANN001
        raise RuntimeError("运行时头注入失败")

    monkeypatch.setattr(runtime, "_set_headers", boom)
    failed = await runtime.apply(specs, refresh_existing=True)
    refresh_errors = [error for error in failed["errors"] if error.get("refresh")]
    assert any(error["capability_id"] == CID_HTTP for error in refresh_errors)


async def test_slow_mcp_times_out_without_holding_account_lock(env, monkeypatch) -> None:
    """m5：慢 MCP 受单能力超时约束；账号级锁有界释放，其它变更不被无限阻塞。"""
    import asyncio
    import time

    from agentscope.mcp import HttpMCPConfig
    from agentscope.workspace import LocalWorkspace

    from uwork_kernel.connector.launcher import LauncherFactory, SpawnTokenRegistry
    from uwork_kernel.connector.sync import connector_refresh

    root, connectors, specs = env
    account_dir = root / "accounts" / "slow-acct"
    workdir = account_dir / "agentS"
    (workdir / "skills").mkdir(parents=True)
    (account_dir / "agents" / workdir.name / "skills").mkdir(parents=True, exist_ok=True)

    store = ConnectorSecretStore()
    store.replace({KEY_HTTP: "value", KEY_STDIO: "value"})
    registry = SpawnTokenRegistry()
    launcher = LauncherFactory(kernel_url="http://127.0.0.1:1",
                               ticket_factory=lambda: "t", registry=registry)
    manager = LocalWorkspaceManager(basedir=str(account_dir))
    runtime = ConnectorRuntime(basedir=account_dir, user_id="slow-acct",
                               manager=manager, secret_fetch=store.fetch,
                               launcher=launcher, op_timeout=0.2)
    await runtime.apply(specs)
    workspace = await manager.get_workspace("slow-acct", "agentS", "")
    runtime._build = lambda items: [  # type: ignore[method-assign]
        MCPClient(name=spec.capability_id, is_stateful=False,
                  mcp_config=HttpMCPConfig(url="https://mcp.example.invalid/mcp"))
        for spec in items
    ]
    await runtime.ensure_session(workspace, "agentS", "s1")

    original = LocalWorkspace.add_mcp

    async def slow_add(self, client, *, agent_id=None, session_id=None):  # noqa: ANN001
        if client.name == CID_STDIO_AUTH:
            await asyncio.sleep(10)  # 模拟连接挂死的 MCP
        return await original(self, client, agent_id=agent_id, session_id=session_id)

    monkeypatch.setattr(LocalWorkspace, "add_mcp", slow_add)

    lock = asyncio.Lock()
    refresh = connector_refresh(
        runtime, lambda: [connectors / CID_HTTP, connectors / CID_STDIO_AUTH], lock=lock)
    task = asyncio.create_task(refresh())
    await asyncio.sleep(0.05)  # 刷新已持锁并在慢连接上等待

    waited = time.monotonic()

    async def acquire() -> float:
        started = time.monotonic()
        async with lock:
            return time.monotonic() - started

    # 另一变更（安装/启停/卸载同锁）须在超时附近进入，而不是等慢 MCP 的 10s
    blocked = await asyncio.wait_for(acquire(), timeout=2)
    assert blocked < 2
    result = await asyncio.wait_for(task, timeout=2)
    assert time.monotonic() - waited < 2
    assert any("超时" in str(error.get("message")) for error in result["errors"])


# —— FINAL M2：凭证刷新上下文的 stdio 重建失败带 refresh 标记 ——


async def _refresh_runtime(root: Path, specs, *, op_timeout: float):  # noqa: ANN001
    from agentscope.mcp import HttpMCPConfig

    from uwork_kernel.connector.launcher import LauncherFactory, SpawnTokenRegistry

    account_dir = root / "accounts" / "acct-refresh"
    workdir = account_dir / "agentR2"
    (workdir / "skills").mkdir(parents=True)
    (account_dir / "agents" / workdir.name / "skills").mkdir(parents=True, exist_ok=True)
    store = ConnectorSecretStore()
    store.replace({KEY_STDIO: "value"})
    registry = SpawnTokenRegistry()
    launcher = LauncherFactory(kernel_url="http://127.0.0.1:1",
                               ticket_factory=lambda: "t", registry=registry)
    manager = LocalWorkspaceManager(basedir=str(account_dir))
    runtime = ConnectorRuntime(basedir=account_dir, user_id="acct-refresh",
                               manager=manager, secret_fetch=store.fetch,
                               launcher=launcher, op_timeout=op_timeout)
    await runtime.apply(specs)
    workspace = await manager.get_workspace("acct-refresh", "agentR2", "")
    runtime._build = lambda items: [  # type: ignore[method-assign]
        MCPClient(name=spec.capability_id, is_stateful=False,
                  mcp_config=HttpMCPConfig(url="https://mcp.example.com/mcp"))
        for spec in items
    ]
    # 已声明客户端（无状态替身，避免真实连接）：模拟既有会话的 stdio 重建位
    await runtime.ensure_session(workspace, "agentR2", "s1")
    return runtime, store, manager


async def test_refresh_rebuild_failure_marked_refresh(env) -> None:
    """FINAL M2：轮换后 stdio 重建连接失败——错误带 refresh 标记（推送端点回 502）。"""
    root, _, specs = env
    runtime, store, _manager = await _refresh_runtime(root, specs, op_timeout=0.5)

    async def refused(workspace, agent_id, session_id, name) -> None:  # noqa: ANN001
        raise RuntimeError("stdio 重建连接失败")

    runtime._add_client = refused  # type: ignore[method-assign]
    failed = await runtime.apply(specs, refresh_existing=True)
    refresh_errors = [error for error in failed["errors"] if error.get("refresh")]
    assert any(error["capability_id"] == CID_STDIO_AUTH for error in refresh_errors)
    assert any("重建连接失败" in str(error["message"]) for error in refresh_errors)

    # 对照：期望的缺授权拒装配不带 refresh 标记（不触发 502 失败重试）
    store.replace({})
    denied = await runtime.apply(specs)
    auth_errors = [error for error in denied["errors"]
                   if error.get("code") == CONNECTOR_AUTHORIZATION_MISSING]
    assert auth_errors and all("refresh" not in error for error in auth_errors)


async def test_refresh_rebuild_timeout_marked_refresh(env) -> None:
    """FINAL M2：轮换后 stdio 重建超时——超时错误同样带 refresh 标记。"""
    import asyncio

    root, _, specs = env
    runtime, _store, _manager = await _refresh_runtime(root, specs, op_timeout=0.05)

    async def hung(workspace, agent_id, session_id, name) -> None:  # noqa: ANN001
        await asyncio.sleep(10)

    runtime._add_client = hung  # type: ignore[method-assign]
    timed_out = await runtime.apply(specs, refresh_existing=True)
    timeout_errors = [error for error in timed_out["errors"]
                      if error.get("refresh") and "超时" in str(error.get("message"))]
    assert any(error["capability_id"] == CID_STDIO_AUTH for error in timeout_errors)
