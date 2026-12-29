"""CLI 插件运行时（§3.20.7；DEC-2 首版无沙箱）：声明解析、注册表、env 注入、
精确路径可执行豁免、凭证新管道（零明文）、缺凭证/冲突负例与 PermissionEngine 审批。"""

from __future__ import annotations

import json
import os
from pathlib import Path

import pytest
from agentscope.permission import (
    PermissionBehavior,
    PermissionContext,
    PermissionEngine,
    PermissionMode,
)
from agentscope.tool import Bash
from fastapi import FastAPI
from fastapi.testclient import TestClient

from uwork_kernel.api.capabilities import build_cli_runtime_router
from uwork_kernel.capability.assembly import AssemblyInput
from uwork_kernel.capability.cli_runtime import (
    CLI_BINARY_MISSING,
    CLI_COMPONENT_CONFLICT,
    CLI_CREDENTIAL_MISSING,
    CLI_ENV_CONFLICT,
    CliError,
    CliRuntime,
    cli_env,
    cli_spawn_scope,
    parse_cli,
)
from uwork_kernel.connector.secrets import ConnectorSecretStore
from uwork_kernel.platform.db import init_databases
from uwork_kernel.platform.path_policy import (
    executable_allowed,
    hard_denied,
    registered_cli_bins,
)
from uwork_kernel.space.policy import apply_space_policy

ACCOUNT = "qz4m2xk7ab3c"
PID = "pluginbbbb22"
PID2 = "pluginccc333"
SCHEMA = "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json"
SECRET_VALUE = "cli-raw-secret-should-not-land"


def _cli_plugin(
    root: Path,
    *,
    pid: str = PID,
    name: str = "demo",
    plugin_name: str = "demo-plugin",
    cli_name: str = "demo-cli",
    command: str = "bin/demo-cli",
    credentials: dict[str, str] | None = None,
    env: dict[str, str] | None = None,
    args: list[str] | None = None,
    create_bin: bool = True,
) -> Path:
    plugin_dir = root / "capabilities" / "plugins" / pid
    cli_dir = plugin_dir / "com.uwork" / "cli"
    cli_dir.mkdir(parents=True, exist_ok=True)
    (plugin_dir / "plugin.json").write_text(
        json.dumps({"$schema": SCHEMA, "name": plugin_name, "version": "1.0.0"}),
        encoding="utf-8",
    )
    manifest: dict[str, object] = {"name": cli_name, "command": command}
    if args is not None:
        manifest["args"] = args
    if env is not None:
        manifest["env"] = env
    if credentials is not None:
        manifest["credentials"] = credentials
    (cli_dir / "cli.json").write_text(json.dumps(manifest), encoding="utf-8")
    if create_bin:
        target = cli_dir / command
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text("#!/bin/sh\necho ok\n", encoding="utf-8")
        target.chmod(0o755)
    return plugin_dir


def _env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> tuple[Path, AssemblyInput]:
    data_root = tmp_path / "data"
    data_root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
    account_dir = tmp_path / "account"
    init_databases(account_dir)
    return data_root, AssemblyInput(data_root, account_dir)


def test_parse_cli_resolves_bin_and_rejects_escape(tmp_path: Path) -> None:
    plugin_dir = _cli_plugin(
        tmp_path,
        credentials={"API_TOKEN": "uwork:cli:demo-plugin:API_TOKEN"},
        env={"GREETING": "hi"},
        args=["--json"],
    )
    decl = parse_cli(plugin_dir, plugin_id=PID)
    assert decl is not None
    assert decl.name == "demo-cli"
    assert decl.plugin_name == "demo-plugin"
    assert decl.component_path == "com.uwork/cli/cli.json"
    assert decl.bin_path == (plugin_dir / "com.uwork/cli/bin/demo-cli").resolve()
    assert decl.args == ("--json",)
    assert decl.env == {"GREETING": "hi"}
    assert [(c.env, c.key_ref) for c in decl.credentials] == [
        ("API_TOKEN", "uwork:cli:demo-plugin:API_TOKEN")
    ]
    # 路径越界/符号链接逃逸拒
    cli_dir = plugin_dir / "com.uwork/cli"
    outside = tmp_path / "outside.sh"
    outside.write_text("#!/bin/sh\n", encoding="utf-8")
    (cli_dir / "link.sh").symlink_to(outside)
    data = json.loads((cli_dir / "cli.json").read_text(encoding="utf-8"))
    data["command"] = "link.sh"
    (cli_dir / "cli.json").write_text(json.dumps(data), encoding="utf-8")
    with pytest.raises(CliError) as exc:
        parse_cli(plugin_dir, plugin_id=PID)
    assert exc.value.code == CLI_BINARY_MISSING
    # 缺 bin 拒
    data["command"] = "bin/missing"
    (cli_dir / "cli.json").write_text(json.dumps(data), encoding="utf-8")
    with pytest.raises(CliError) as exc2:
        parse_cli(plugin_dir, plugin_id=PID)
    assert exc2.value.code == CLI_BINARY_MISSING


def test_cli_env_injects_secret_and_never_writes_plaintext(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data_root, assembly = _env(tmp_path, monkeypatch)
    _cli_plugin(
        data_root,
        credentials={"API_TOKEN": "uwork:cli:demo-plugin:API_TOKEN"},
        env={"GREETING": "hi"},
    )
    store = ConnectorSecretStore()
    store.replace({"uwork:cli:demo-plugin:API_TOKEN": SECRET_VALUE})
    assert "API_TOKEN" not in os.environ and "GREETING" not in os.environ
    runtime = CliRuntime(assembly, secret_fetch=store.fetch)
    snapshot = runtime.refresh()
    entry = next(e for e in snapshot.entries if e.name == "demo-cli")
    assert entry.available is True
    assert "API_TOKEN" not in os.environ and "GREETING" not in os.environ
    registry = runtime.registry()
    reg_entry = registry["entries"][0]
    assert reg_entry["name"] == "demo-cli"
    assert reg_entry["env"] == {"GREETING": "hi"}
    assert "credentials" not in reg_entry
    body = json.dumps(registry)
    assert SECRET_VALUE not in body
    # 凭证只经启动器按作用域在进程启动时换取（内存副本，不写内核环境）
    scope = cli_spawn_scope(PID, "com.uwork/cli/cli.json")
    payload = runtime.spawn_payload(scope)
    assert payload == {
        "command": str((data_root / "capabilities/plugins" / PID
                        / "com.uwork/cli/bin/demo-cli").resolve()),
        "args": [],
        "env": {"GREETING": "hi", "API_TOKEN": SECRET_VALUE},
    }
    # 零明文落盘：数据根任何文件都不含凭证值
    for path in data_root.rglob("*"):
        if path.is_file():
            assert SECRET_VALUE.encode() not in path.read_bytes(), path
    # 停用插件：撤 shim 声明且启动器载荷不可再取
    assembly.state.set_enabled(PID, False)
    snapshot2 = runtime.refresh()
    assert snapshot2.entries == ()
    assert runtime.spawn_payload(scope) is None
    assert runtime.registry()["entries"] == []


def test_cli_missing_credential_is_unavailable_and_env_rejects(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data_root, assembly = _env(tmp_path, monkeypatch)
    plugin_dir = _cli_plugin(
        data_root, credentials={"API_TOKEN": "uwork:cli:demo-plugin:API_TOKEN"})
    decl = parse_cli(plugin_dir, plugin_id=PID)
    assert decl is not None
    store = ConnectorSecretStore()
    with pytest.raises(CliError) as exc:
        cli_env(decl, store.fetch)
    assert exc.value.code == CLI_CREDENTIAL_MISSING
    runtime = CliRuntime(assembly, secret_fetch=store.fetch)
    snapshot = runtime.refresh()
    entry = snapshot.entries[0]
    assert entry.available is False
    assert entry.unavailable_code == CLI_CREDENTIAL_MISSING
    assert runtime.spawn_payload(
        cli_spawn_scope(PID, "com.uwork/cli/cli.json")) is None
    assert "API_TOKEN" not in os.environ
    assert runtime.registry()["entries"] == [] or all(
        not e["available"] for e in runtime.registry()["entries"])


def test_cli_component_state_gate(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    data_root, assembly = _env(tmp_path, monkeypatch)
    _cli_plugin(data_root)
    runtime = CliRuntime(assembly)
    assert len(runtime.refresh().entries) == 1
    assembly.state.set_enabled(f"plugin:{PID}:com.uwork/cli/cli.json", False)
    assert runtime.refresh().entries == ()


def test_cli_duplicate_name_conflict_both_excluded(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data_root, assembly = _env(tmp_path, monkeypatch)
    _cli_plugin(data_root, pid=PID, plugin_name="a-plugin", cli_name="same")
    _cli_plugin(data_root, pid=PID2, plugin_name="b-plugin", cli_name="same")
    runtime = CliRuntime(assembly)
    snapshot = runtime.refresh()
    assert all(e.unavailable_code == CLI_COMPONENT_CONFLICT for e in snapshot.entries)
    assert list(snapshot.conflicts) == [{"name": "same", "owners": [PID, PID2]}]
    assert runtime.registry()["entries"] == []


def test_cli_env_conflict_both_not_active(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data_root, asset = _env(tmp_path, monkeypatch)
    _cli_plugin(
        data_root, pid=PID, plugin_name="a-plugin", cli_name="a",
        credentials={"API_TOKEN": "uwork:cli:a-plugin:API_TOKEN"})
    _cli_plugin(
        data_root, pid=PID2, plugin_name="b-plugin", cli_name="b",
        credentials={"API_TOKEN": "uwork:cli:b-plugin:API_TOKEN"})
    store = ConnectorSecretStore()
    store.replace({
        "uwork:cli:a-plugin:API_TOKEN": "value-a",
        "uwork:cli:b-plugin:API_TOKEN": "value-b",
    })
    assert "API_TOKEN" not in os.environ
    runtime = CliRuntime(asset, secret_fetch=store.fetch)
    snapshot = runtime.refresh()
    assert all(e.unavailable_code == CLI_ENV_CONFLICT for e in snapshot.entries)
    assert runtime.spawn_payload(
        cli_spawn_scope(PID, "com.uwork/cli/cli.json")) is None
    assert "API_TOKEN" not in os.environ


def test_executable_exemption_exact_registered_bin_only(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data_root, _ = _env(tmp_path, monkeypatch)
    plugin_dir = _cli_plugin(data_root)
    cli_dir = plugin_dir / "com.uwork/cli"
    bin_path = (cli_dir / "bin/demo-cli").resolve()
    sibling = cli_dir / "bin/other-tool"
    sibling.write_text("#!/bin/sh\n", encoding="utf-8")
    prefix_like = cli_dir / "bin/demo-cli.bak"
    prefix_like.write_text("#!/bin/sh\n", encoding="utf-8")
    # 无注册表：一律照 hard_denied 拒（capabilities 树）
    assert hard_denied(str(bin_path)) is True
    assert executable_allowed(str(bin_path), data_root) is False
    # 登记快照：仅精确 bin 豁免（可执行面）
    managed = data_root / "managed-bin"
    managed.mkdir()
    (managed / "registry.json").write_text(json.dumps(
        {"version": 1, "entries": [{"name": "demo-cli", "bin_path": str(bin_path)}]}
    ), encoding="utf-8")
    assert registered_cli_bins(data_root) == (str(bin_path),)
    assert executable_allowed(str(bin_path), data_root) is True
    assert executable_allowed(str(sibling), data_root) is False
    assert executable_allowed(str(prefix_like), data_root) is False
    assert executable_allowed(str(cli_dir), data_root) is False
    assert executable_allowed(str(plugin_dir), data_root) is False
    # 读/写硬拒判定不变（可执行豁免不扩到文件读面）
    assert hard_denied(str(bin_path), data_root) is True
    # 显式注册参数同口径
    assert executable_allowed(
        str(bin_path), data_root, registered_bins=[str(bin_path)]) is True
    assert executable_allowed(
        str(sibling), data_root, registered_bins=[str(bin_path)]) is False


def test_cli_router_registry_and_secret_pipeline_zero_echo(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data_root, assembly = _env(tmp_path, monkeypatch)
    _cli_plugin(
        data_root,
        credentials={"API_TOKEN": "uwork:cli:demo-plugin:API_TOKEN"},
        env={"GREETING": "hi"},
    )
    store = ConnectorSecretStore()
    runtime = CliRuntime(assembly, secret_fetch=store.fetch)
    app = FastAPI()
    app.include_router(build_cli_runtime_router(runtime, store))
    client = TestClient(app)

    decls = client.get("/v1/cli-secrets")
    assert decls.status_code == 200
    rows = decls.json()["components"]
    assert rows[0]["keys"] == [{
        "env": "API_TOKEN", "key_ref": "uwork:cli:demo-plugin:API_TOKEN",
        "status": "missing",
    }]
    assert SECRET_VALUE not in decls.text

    registry = client.get("/v1/capabilities/cli")
    assert registry.status_code == 200
    assert registry.json()["entries"] == []  # 缺凭证不注册
    # 只接受声明 key_ref（未声明丢弃）；不回显值
    pushed = client.put("/v1/cli-secrets", json={"secrets": {
        "uwork:cli:demo-plugin:API_TOKEN": SECRET_VALUE,
        "uwork:cli:other:X": "drop-me",
    }})
    assert pushed.status_code == 200
    assert pushed.json()["stored"] == 1
    assert SECRET_VALUE not in pushed.text
    status_row = client.get("/v1/cli-secrets").json()["components"][0]["keys"][0]
    assert status_row["status"] == "configured"
    registry2 = client.get("/v1/capabilities/cli")
    entries = registry2.json()["entries"]
    assert len(entries) == 1 and entries[0]["name"] == "demo-cli"
    assert entries[0]["bin_path"] == str(
        (data_root / "capabilities/plugins" / PID / "com.uwork/cli/bin/demo-cli").resolve())
    assert entries[0]["env"] == {"GREETING": "hi"}
    assert SECRET_VALUE not in registry2.text
    # 撤销：清空后回到缺凭证不可用
    client.put("/v1/cli-secrets", json={"secrets": {}})
    assert client.get("/v1/capabilities/cli").json()["entries"] == []


async def test_cli_bash_invocation_requires_official_approval_and_hard_deny(
    tmp_path: Path,
) -> None:
    root = tmp_path / "space"
    root.mkdir()
    context = PermissionContext(mode=PermissionMode.DEFAULT)
    context.working_directories[str(root)] = __import__(
        "agentscope.permission", fromlist=["AdditionalWorkingDirectory"]
    ).AdditionalWorkingDirectory(path=str(root), source="session")
    apply_space_policy(context, execution_root=root, folder_paths=[])
    engine = PermissionEngine(context)
    # 裸命令名调用 CLI：官方 PermissionEngine 要求审批（无沙箱，DEC-2）
    decision = await engine.check_permission(Bash(), {"command": "demo-cli status"})
    assert decision.behavior == PermissionBehavior.ASK
    # BASH_SUBSTRING_DENY 硬拒不变
    denied = await engine.check_permission(
        Bash(), {"command": "demo-cli --config ~/.ssh/config"})
    assert denied.behavior == PermissionBehavior.DENY
    assert os.environ is not None


def test_cli_router_launch_tokens_and_scoped_spawn_endpoint(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from uwork_kernel.api.spawn_env import build_cli_spawn_env_router
    from uwork_kernel.connector.launcher import SpawnEnvDenied, SpawnTokenRegistry

    data_root, assembly = _env(tmp_path, monkeypatch)
    _cli_plugin(
        data_root,
        credentials={"API_TOKEN": "uwork:cli:demo-plugin:API_TOKEN"},
        args=["--json"],
    )
    store = ConnectorSecretStore()
    store.replace({"uwork:cli:demo-plugin:API_TOKEN": SECRET_VALUE})
    runtime = CliRuntime(assembly, secret_fetch=store.fetch)
    registry = SpawnTokenRegistry()
    app = FastAPI()
    app.include_router(build_cli_runtime_router(
        runtime, store, spawn_tokens=registry, kernel_url="http://127.0.0.1:18999"))

    def payload(scope: str) -> dict[str, object]:
        body = runtime.spawn_payload(scope)
        if body is None:
            raise SpawnEnvDenied("CLI 不可用或已停用")
        return body

    app.include_router(build_cli_spawn_env_router(registry, spawn_payload=payload))
    client = TestClient(app)
    body = client.get("/v1/capabilities/cli").json()
    entry = body["entries"][0]
    token = entry["spawn_token"]
    assert body["launch"]["kernel_url"] == "http://127.0.0.1:18999"
    assert body["launch"]["command"]
    assert SECRET_VALUE not in json.dumps(body)
    # 作用域令牌可重复使用（shim 持久存在），按当前快照取本 CLI 凭证 env
    exchange = client.post("/v1/cli-spawn-env", json={"spawn_token": token})
    assert exchange.status_code == 200
    assert exchange.json()["env"]["API_TOKEN"] == SECRET_VALUE
    assert exchange.json()["args"] == ["--json"]
    again = client.post("/v1/cli-spawn-env", json={"spawn_token": token})
    assert again.status_code == 200
    # 撤销凭证：推送刷新即同步撤销作用域令牌，且交换端点按当前快照拒
    revoked_push = client.put("/v1/cli-secrets", json={"secrets": {}})
    assert revoked_push.status_code == 200
    assert registry.resolve_cli(token) is None
    assert client.post(
        "/v1/cli-spawn-env", json={"spawn_token": token}).status_code == 403
    # 重新授权：重新发放新令牌（旧令牌不可复活）
    restored = client.put("/v1/cli-secrets", json={
        "secrets": {"uwork:cli:demo-plugin:API_TOKEN": SECRET_VALUE}})
    assert restored.status_code == 200
    new_token = client.get("/v1/capabilities/cli").json()["entries"][0]["spawn_token"]
    assert new_token != token
    assert client.post(
        "/v1/cli-spawn-env", json={"spawn_token": new_token}).status_code == 200
    assert client.post(
        "/v1/cli-spawn-env", json={"spawn_token": token}).status_code == 403
    # 停用后注册表不再发令牌，旧令牌同步撤销且交换拒
    assembly.state.set_enabled(PID, False)
    off = client.get("/v1/capabilities/cli").json()
    assert off["entries"] == []
    assert registry.resolve_cli(new_token) is None
    denied = client.post("/v1/cli-spawn-env", json={"spawn_token": new_token})
    assert denied.status_code == 403
