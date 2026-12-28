"""能力启停与连接器同步判据（US-CLI-37/39/41；§3.2.1/§3.2.2/§3.11.1/§3.18）。

- 技能面：无装配与撤销动作——安装、启用、停用、卸载只写本机状态表，技能下一轮按
  自持技能目录的有效集生效（§3.2.1）；端点响应不含装配回执。
- 连接器面：变更后经公开面同步 `default_mcps` 与已分叉会话（§3.2.2）。
- BV-4：策略外启用内核层拒绝（绕过界面直调内核）；启停写本机状态表，不触云端偏好；
- 卸载（§3.18）：references 影响面展示＋状态行保留（不删、不收敛）。
"""

from __future__ import annotations

import asyncio
import json
import sqlite3
import zipfile
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from uwork_kernel.api.capabilities import build_enable_disable_router
from uwork_kernel.api.installer import build_installer_router
from uwork_kernel.capability.assembly import (
    CAPABILITY_NOT_INSTALLED,
    CAPABILITY_POLICY_DENIED,
    AssemblyError,
    AssemblyInput,
    RuntimeAssembly,
    set_enabled_local,
)
from uwork_kernel.capability.plugin_manifest import component_capability_id
from uwork_kernel.capability.state import CapabilityStateStore
from uwork_kernel.connector.runtime import ConnectorRuntime
from uwork_kernel.installer.core import CapabilityInstaller

ACCOUNT = "qz4m2xk7ab3c"
SKILL_A = "skillaaaa222"
SKILL_B = "skillbbbb333"
CONNECTOR = "conncccc4444"


def _skill_md(name: str) -> bytes:
    return f"---\nname: {name}\ndescription: 演示\n---\n# {name}\n".encode()


def _install_skill(data_root: Path, cid: str, name: str, installer: CapabilityInstaller,
                   tmp: Path) -> None:
    archive = tmp / f"{cid}.zip"
    with zipfile.ZipFile(archive, "w") as zf:
        zf.writestr("capability.json", json.dumps(
            {"capability_id": cid, "kind": "skill", "version": "1.0.0",
             "display_name": name}).encode())
        zf.writestr("SKILL.md", _skill_md(name))
    installer.install(archive, cid, "organization")


def _install_connector(data_root: Path, cid: str, installer: CapabilityInstaller,
                       tmp: Path) -> None:
    archive = tmp / f"{cid}.zip"
    manifest = {"mcp_type": "http", "url": "https://mcp.example.com/mcp",
                "auth_type": "custom-header",
                "headers_key_refs": {"X-API-Key": f"uwork:connector:{cid}:API_KEY"},
                "credential_keys": [{"key": "API_KEY", "name": "X-API-Key"}]}
    with zipfile.ZipFile(archive, "w") as zf:
        zf.writestr("capability.json", json.dumps(
            {"capability_id": cid, "kind": "connector", "version": "1.0.0",
             "display_name": cid}).encode())
        zf.writestr("connector.json", json.dumps(manifest).encode())
    installer.install(archive, cid, "organization")


@pytest.fixture
def env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    root = tmp_path / "data-root"
    root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(root))
    account_dir = root / "accounts" / ACCOUNT
    from uwork_kernel.platform.db import init_databases

    init_databases(account_dir)
    installer = CapabilityInstaller(root)
    _install_skill(root, SKILL_A, "skill-a", installer, tmp_path)
    _install_skill(root, SKILL_B, "skill-b", installer, tmp_path)
    _install_connector(root, CONNECTOR, installer, tmp_path)
    return root, account_dir, installer, tmp_path


def _state(account_dir: Path) -> CapabilityStateStore:
    return CapabilityStateStore(account_dir / "platform.db")


def _disable(account_dir: Path, *cids: str) -> None:
    """显式停用（写本机状态表 enabled=0；无行＝启用）。"""
    store = _state(account_dir)
    for cid in cids:
        store.set_enabled(cid, False)


# —— 安装面与有效集输入 ——


def test_connector_dirs_exclude_disabled(env) -> None:
    root, account_dir, _, _ = env
    assembly = AssemblyInput(root, account_dir)
    assert [d.name for d in assembly.connector_dirs()] == [CONNECTOR]
    _disable(account_dir, CONNECTOR)
    assert AssemblyInput(root, account_dir).connector_dirs() == []


def test_initialize_installed_never_overwrites_existing_rows(env) -> None:
    """首次发现幂等初始化：只补无行项，不覆盖既有显式停用。"""
    root, account_dir, _, _ = env
    _disable(account_dir, SKILL_A)
    inserted = AssemblyInput(root, account_dir).initialize_installed()
    assert inserted == 2  # SKILL_B＋CONNECTOR 首次补行
    assert _state(account_dir).is_enabled(SKILL_A) is False
    assert AssemblyInput(root, account_dir).initialize_installed() == 0  # 重放不改


def test_installed_capability_resolves_kind(env) -> None:
    root, account_dir, _, _ = env
    assembly = AssemblyInput(root, account_dir)
    assert assembly.installed_capability(SKILL_A)[0] == "skill"
    assert assembly.installed_capability(CONNECTOR)[0] == "connector"
    assert assembly.installed_capability("nope99999999") is None


# —— 连接器运行时同步（§3.2.2） ——


async def _runtime(env) -> tuple[RuntimeAssembly, object]:
    """生产形态：账号级管理器，内部状态根＝accounts/<key>/agents/<agent_id>。"""
    from uwork_kernel.connector.runtime import LiveSeedList
    from uwork_kernel.space.execution_root import ExecutionWorkspaceManager

    root, account_dir, _, tmp = env
    connectors = ConnectorRuntime(basedir=account_dir, user_id=ACCOUNT,
                                  default_mcps=LiveSeedList(),
                                  secret_fetch=lambda ref: "tok")
    manager = ExecutionWorkspaceManager(
        str(account_dir), resolve_execution_root=lambda sid: str(tmp / f"exec-{sid}"),
        default_mcps=connectors.default_mcps)
    runtime = RuntimeAssembly(AssemblyInput(root, account_dir), user_id=ACCOUNT,
                              basedir=account_dir, connectors=connectors, manager=manager)
    connectors.bind_manager(manager)
    return runtime, manager


async def test_apply_connectors_injects_and_removes_on_disable(env) -> None:
    root, account_dir, _, _ = env
    runtime, manager = await _runtime(env)
    workspace = await manager.get_workspace(ACCOUNT, "agent1", "s1")

    await runtime.apply_connectors()
    await runtime.connectors.prepare_session(workspace, "agent1", "s1")  # type: ignore[attr-defined]
    assert [client.name for client in await workspace.list_mcps(
        agent_id="agent1", session_id="s1")] == [CONNECTOR]
    assert not (account_dir / "agents" / "agent1" / ".mcp").exists()  # 不落盘

    _disable(account_dir, CONNECTOR)  # 停用先落本机状态表，再同步
    await runtime.apply_connectors()
    assert await workspace.list_mcps(agent_id="agent1", session_id="s1") == []


# —— 启停端点（§3.18；§3.11.1 契约） ——


class FakeOrg:
    def __init__(self, allowed: set[str] | None) -> None:
        self.allowed = allowed
        self.calls = 0
        self.fail = False

    def org(self, token: str) -> dict | None:
        self.calls += 1
        if self.fail:
            raise OSError("network down")
        if self.allowed is None:
            return None
        return {"organization": {"id": "o", "name": "O", "status": "active"},
                "custom_capability_disabled": 0,
                "allowed_capability_ids": sorted(self.allowed)}


ORG_SPACE = "orgspace0001"
PERSONAL_SPACE = "perspace0001"


def _seed_space(account_dir: Path, space_id: str, *, owner_type: str = "account",
                owner_id: str = ACCOUNT) -> None:
    with sqlite3.connect(account_dir / "platform.db") as conn:
        conn.execute(
            "INSERT INTO business_space (id, owner_type, owner_id, name, kind,"
            " default_session_id, status, folder_limit, cloud_version, synced_at,"
            " created_at, updated_at) VALUES (?, ?, ?, ?, 'normal', NULL, 'active', 16,"
            " ?, ?, '2026-12-28T00:00:00+00:00', '2026-12-28T00:00:00+00:00')",
            (space_id, owner_type, owner_id, f"space-{space_id}",
             1 if owner_type == "organization" else None,
             "2026-12-28T00:00:00+00:00" if owner_type == "organization" else None))


def _client(env, org: FakeOrg, runtime: RuntimeAssembly | None = None,
            space_id: str | None = None) -> TestClient:
    root, account_dir, _, _ = env
    app = FastAPI()
    app.include_router(build_enable_disable_router(
        AssemblyInput(root, account_dir, space_id=space_id),
        org_fetch=org.org, runtime=runtime))
    return TestClient(app)


def test_enable_disable_roundtrip_writes_local_state(env) -> None:
    root, account_dir, _, _ = env
    client = _client(env, FakeOrg(allowed=None))

    resp = client.post(f"/v1/capabilities/{SKILL_A}/enable",
                       headers={"x-uwork-cloud-token": "t"})
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"capability_id": SKILL_A, "enabled": True,
                           "effective": "next_round"}
    assert _state(account_dir).is_enabled(SKILL_A) is True

    resp = client.post(f"/v1/capabilities/{SKILL_A}/disable",
                       headers={"x-uwork-cloud-token": "t"})
    assert resp.status_code == 200
    assert resp.json()["enabled"] is False
    assert "assembly" not in resp.json()  # 技能面无装配回执（§3.18）
    assert _state(account_dir).is_enabled(SKILL_A) is False


def test_disable_only_touches_target_capability(env) -> None:
    root, account_dir, _, _ = env
    client = _client(env, FakeOrg(allowed=None))
    assert client.post(f"/v1/capabilities/{SKILL_A}/disable").status_code == 200
    state = _state(account_dir)
    assert state.is_enabled(SKILL_A) is False
    assert state.is_enabled(SKILL_B) is True


def test_enable_uninstalled_rejected_with_reason(env) -> None:
    root, account_dir, _, _ = env
    client = _client(env, FakeOrg(allowed=None))
    resp = client.post("/v1/capabilities/skillcccc444/enable",
                       headers={"x-uwork-cloud-token": "t"})
    assert resp.status_code == 404
    assert resp.json()["detail"]["code"] == CAPABILITY_NOT_INSTALLED
    assert _state(account_dir).rows() == {}  # 未落任何状态行


def test_capabilities_list_carries_enabled_flag(env) -> None:
    root, account_dir, _, _ = env
    assembly = AssemblyInput(root, account_dir)
    app = FastAPI()
    app.include_router(build_installer_router(root, state=assembly.state))
    app.include_router(build_enable_disable_router(
        assembly, org_fetch=FakeOrg(allowed=None).org))
    client = TestClient(app)

    disabled = client.post(f"/v1/capabilities/{SKILL_A}/disable")
    assert disabled.status_code == 200, disabled.text
    listed = client.get("/v1/capabilities")
    assert listed.status_code == 200, listed.text
    rows = {row["capability_id"]: row for row in listed.json()["capabilities"]}
    assert rows[SKILL_A]["enabled"] is False
    assert rows[SKILL_B]["enabled"] is True


def test_bv4_policy_outside_enable_rejected_at_kernel(env) -> None:
    """组织空间启用门：策略外启用绕过界面直调内核被拒（三层拒绝第③层）。"""
    root, account_dir, _, _ = env
    _seed_space(account_dir, ORG_SPACE, owner_type="organization", owner_id="o")
    org = FakeOrg(allowed={SKILL_A})  # 白名单外＝SKILL_B
    client = _client(env, org, space_id=ORG_SPACE)
    resp = client.post(f"/v1/capabilities/{SKILL_B}/enable",
                       headers={"x-uwork-cloud-token": "t"})
    assert resp.status_code == 403
    assert resp.json()["detail"]["code"] == CAPABILITY_POLICY_DENIED
    assert _state(account_dir).rows() == {}  # 未落任何状态行


def test_org_space_enable_requires_approval(env) -> None:
    root, account_dir, _, _ = env
    _seed_space(account_dir, ORG_SPACE, owner_type="organization", owner_id="o")
    org = FakeOrg(allowed={SKILL_A})
    assembly = AssemblyInput(root, account_dir, space_id=ORG_SPACE)
    with pytest.raises(AssemblyError) as e:
        set_enabled_local(assembly, SKILL_B, True, org_fetch=org.org, token="t")
    assert e.value.code == CAPABILITY_POLICY_DENIED
    assert _state(account_dir).rows() == {}
    set_enabled_local(assembly, SKILL_A, True, org_fetch=org.org, token="t")
    assert _state(account_dir).is_enabled(SKILL_A) is True


def test_personal_enable_allowed_when_org_disabled(env) -> None:
    """OQ-09 反转：个人空间启用不受治理类组织策略约束（组织禁用自定义不拦）。"""
    root, account_dir, _, _ = env
    _seed_space(account_dir, PERSONAL_SPACE)

    def denying(token: str) -> dict:
        return {"organization": {"id": "o", "name": "O", "status": "active"},
                "custom_capability_disabled": 1, "allowed_capability_ids": []}

    assembly = AssemblyInput(root, account_dir, space_id=PERSONAL_SPACE)
    set_enabled_local(assembly, SKILL_A, True, org_fetch=denying, token="t")
    assert _state(account_dir).is_enabled(SKILL_A) is True


def test_personal_enable_does_not_read_org_policy(env) -> None:
    root, account_dir, _, _ = env
    _seed_space(account_dir, PERSONAL_SPACE)
    calls: list[str] = []

    def failing(token: str) -> dict:
        calls.append(token)
        raise OSError("network down")

    assembly = AssemblyInput(root, account_dir, space_id=PERSONAL_SPACE)
    set_enabled_local(assembly, SKILL_A, True, org_fetch=failing, token="t")
    assert calls == []
    assert _state(account_dir).is_enabled(SKILL_A) is True


def test_org_space_enable_blocks_custom_when_org_disabled(env) -> None:
    root, account_dir, _, _ = env
    _seed_space(account_dir, ORG_SPACE, owner_type="organization", owner_id="o")
    account_installer = CapabilityInstaller(root, scope="account", account_dir=account_dir)
    archive = tmp_path_zip = account_dir / "custom.zip"
    with zipfile.ZipFile(tmp_path_zip, "w") as zf:
        zf.writestr("capability.json", json.dumps(
            {"capability_id": "customskill2", "kind": "skill", "version": "1.0.0",
             "display_name": "自定义技能"}).encode())
        zf.writestr("SKILL.md", _skill_md("自定义技能"))
    account_installer.install(archive, "customskill2", "custom")

    def disabled_custom(token: str) -> dict:
        return {"organization": {"id": "o", "name": "O", "status": "active"},
                "custom_capability_disabled": 1}

    assembly = AssemblyInput(root, account_dir, space_id=ORG_SPACE)
    with pytest.raises(AssemblyError) as e:
        set_enabled_local(assembly, "customskill2", True,
                          org_fetch=disabled_custom, token="t")
    assert e.value.code == CAPABILITY_POLICY_DENIED


def test_org_read_failure_denies_enable_without_writing_state(env) -> None:
    """组织空间策略不可达时启用 fail-closed（策略外不得被静默启用）。"""
    root, account_dir, _, _ = env
    _seed_space(account_dir, ORG_SPACE, owner_type="organization", owner_id="o")
    org = FakeOrg(allowed=None)
    org.fail = True
    client = _client(env, org, space_id=ORG_SPACE)
    resp = client.post(f"/v1/capabilities/{SKILL_A}/enable",
                       headers={"x-uwork-cloud-token": "t"})
    assert resp.status_code == 403
    assert resp.json()["detail"]["code"] == CAPABILITY_POLICY_DENIED
    assert _state(account_dir).rows() == {}


def test_enable_endpoint_org_space_query_gate(env) -> None:
    root, account_dir, _, _ = env
    _seed_space(account_dir, ORG_SPACE, owner_type="organization", owner_id="o")
    org = FakeOrg(allowed={SKILL_A})
    client = _client(env, org)
    denied = client.post(
        f"/v1/capabilities/{SKILL_B}/enable?space_id={ORG_SPACE}",
        headers={"x-uwork-cloud-token": "t"})
    assert denied.status_code == 403
    assert denied.json()["detail"]["code"] == CAPABILITY_POLICY_DENIED
    allowed = client.post(
        f"/v1/capabilities/{SKILL_B}/enable",
        headers={"x-uwork-cloud-token": "t"})
    assert allowed.status_code == 200, allowed.text
    assert _state(account_dir).is_enabled(SKILL_B) is True


class _CountingRuntime:
    """只记连接器同步次数的运行时替身（连接器同步本身由本域真实运行时测试覆盖）。"""

    def __init__(self) -> None:
        self.syncs = 0

    async def apply_connectors(self) -> dict[str, object]:
        self.syncs += 1
        return {"applied": [], "removed": [], "errors": []}


async def test_skill_mutations_do_not_touch_connector_sync(env) -> None:
    """技能启停不做任何装配动作；只有连接器变更触发连接器同步。"""
    import httpx

    root, account_dir, _, _ = env
    runtime = _CountingRuntime()
    app = FastAPI()
    app.include_router(build_enable_disable_router(
        AssemblyInput(root, account_dir), org_fetch=FakeOrg(allowed=None).org,
        runtime=runtime,  # type: ignore[arg-type]
        mutation_lock=asyncio.Lock()))
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://kernel") as client:
        assert (await client.post(
            f"/v1/capabilities/{SKILL_A}/disable")).status_code == 200
        assert runtime.syncs == 0
        assert (await client.post(
            f"/v1/capabilities/{CONNECTOR}/disable")).status_code == 200
        assert runtime.syncs == 1


async def test_account_mutations_serialized_by_shared_lock(env) -> None:
    """M2：启停共享账号级锁——前一次连接器同步未完成时，后一次变更不得进入同步段。"""
    import httpx

    root, account_dir, _, _ = env

    class GatedRuntime:
        def __init__(self) -> None:
            self.entered = asyncio.Event()
            self.release = asyncio.Event()
            self.calls = 0

        async def apply_connectors(self) -> dict[str, object]:
            self.calls += 1
            self.entered.set()
            await self.release.wait()
            return {"applied": [], "removed": [], "errors": []}

    runtime = GatedRuntime()
    app = FastAPI()
    app.include_router(build_enable_disable_router(
        AssemblyInput(root, account_dir), org_fetch=FakeOrg(allowed=None).org,
        runtime=runtime,  # type: ignore[arg-type]
        mutation_lock=asyncio.Lock()))
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://kernel") as client:
        disable_task = asyncio.create_task(
            client.post(f"/v1/capabilities/{CONNECTOR}/disable"))
        await asyncio.wait_for(runtime.entered.wait(), timeout=2)
        enable_task = asyncio.create_task(
            client.post(f"/v1/capabilities/{CONNECTOR}/enable"))
        # 锁内：连接器同步挂起期间，后一次变更不得进入同步段
        with pytest.raises(asyncio.TimeoutError):
            # shield：超时只判定「未完成」，不取消被锁等待的请求
            await asyncio.wait_for(asyncio.shield(enable_task), timeout=0.2)
        assert runtime.calls == 1
        runtime.release.set()
        assert (await disable_task).status_code == 200
        assert (await enable_task).status_code == 200
    assert runtime.calls == 2
    assert _state(account_dir).is_enabled(CONNECTOR) is True  # 最终态＝最后一次变更


# —— 安装与卸载端点（§3.18） ——


async def test_install_initializes_state_without_assembly_receipt(env) -> None:
    """安装即默认启用（无行幂等初始化）；技能面不做装配动作。"""
    import httpx

    root, account_dir, _, _ = env
    skill_c = "skillcccc444"
    cache = root / "cache"
    cache.mkdir(exist_ok=True)
    archive = cache / f"{skill_c}.zip"
    with zipfile.ZipFile(archive, "w") as zf:
        zf.writestr("capability.json", json.dumps(
            {"capability_id": skill_c, "kind": "skill", "version": "1.0.0",
             "display_name": "skill-c"}).encode())
        zf.writestr("SKILL.md", _skill_md("skill-c"))
    runtime = _CountingRuntime()
    app = FastAPI()
    app.include_router(build_installer_router(
        root, account_dir=account_dir, runtime=runtime,  # type: ignore[arg-type]
        state=_state(account_dir)))
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.post("/v1/capabilities/install", json={
            "capability_id": skill_c, "archive_path": str(archive), "origin": "custom"})
    assert resp.status_code == 200, resp.text
    assert "assembly" not in resp.json()
    assert runtime.syncs == 0
    assert _state(account_dir).is_enabled(skill_c) is True


async def test_install_keeps_existing_disabled_row(env) -> None:
    """重复安装/升级不覆盖既有显式停用（§3.11.1 不覆盖）。"""
    import httpx

    root, account_dir, _, _ = env
    _disable(account_dir, SKILL_A)
    cache = root / "cache"
    cache.mkdir(exist_ok=True)
    archive = cache / f"{SKILL_A}.zip"
    with zipfile.ZipFile(archive, "w") as zf:
        zf.writestr("capability.json", json.dumps(
            {"capability_id": SKILL_A, "kind": "skill", "version": "2.0.0",
             "display_name": "skill-a"}).encode())
        zf.writestr("SKILL.md", _skill_md("skill-a"))
    app = FastAPI()
    app.include_router(build_installer_router(
        root, account_dir=account_dir, state=_state(account_dir)))
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.post("/v1/capabilities/install", json={
            "capability_id": SKILL_A, "archive_path": str(archive), "origin": "custom"})
    assert resp.status_code == 200, resp.text
    assert _state(account_dir).is_enabled(SKILL_A) is False


async def test_uninstall_connector_syncs_connectors(env) -> None:
    import httpx

    root, account_dir, _, _ = env
    runtime = _CountingRuntime()
    app = FastAPI()
    app.include_router(build_installer_router(
        root, account_dir=account_dir, runtime=runtime,  # type: ignore[arg-type]
        state=_state(account_dir)))
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.post(f"/v1/capabilities/{CONNECTOR}/uninstall")
    assert resp.status_code == 200, resp.text
    assert "assembly" not in resp.json()
    assert runtime.syncs == 1


def test_uninstall_reports_impact_and_keeps_state_row(env) -> None:
    root, account_dir, _, _ = env
    _disable(account_dir, SKILL_A)
    with sqlite3.connect(root / "install.db") as conn:  # 设备域安装行（§3.9 引用契约）
        conn.execute(  # 伪造插件引用 → 影响面可见
            "UPDATE business_capability_install SET references_json=?"
            " WHERE capability_id=? AND scope='device'",
            (json.dumps([{"kind": "plugin", "ref_id": "pluginaa2222",
                          "compat_range": ">=1.0"},
                         {"kind": "direct", "ref_id": ACCOUNT}]), SKILL_A))

    async def run() -> dict:
        runtime = _CountingRuntime()
        app = FastAPI()
        app.include_router(build_installer_router(
            root, account_dir=account_dir, runtime=runtime,  # type: ignore[arg-type]
            state=_state(account_dir)))
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            resp = await client.post(f"/v1/capabilities/{SKILL_A}/uninstall")
            assert resp.status_code == 200, resp.text
            assert runtime.syncs == 0  # 技能卸载不触碰连接器面
            return resp.json()

    import httpx

    body = asyncio.run(run())
    assert [ref["ref_id"] for ref in body["impact"]] == ["pluginaa2222"]  # direct 不算
    assert "preference" not in body  # 云端偏好收敛已退役
    # 卸载不删状态行：重装沿用用户上次显式选择
    assert _state(account_dir).is_enabled(SKILL_A) is False


# —— 安装路径单源：市场插件经 PluginInstaller 七步（§3.3.2/§3.18） ——


def _plugin_archive(path: Path, pid: str) -> Path:
    """标准容器插件制品：本体＋标准固定位技能组件（skills/greet/SKILL.md）。"""
    files = {
        "capability.json": json.dumps(
            {"capability_id": pid, "kind": "plugin", "version": "1.0.0",
             "display_name": f"插件 {pid}"}).encode(),
        "plugin.json": json.dumps({
            "$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
            "name": "demo-plugin", "version": "1.0.0"}).encode(),
        "skills/greet/SKILL.md": _skill_md("greet"),
    }
    with zipfile.ZipFile(path, "w") as zf:
        for name, data in files.items():
            zf.writestr(name, data)
    return path


async def test_market_plugin_install_goes_through_plugin_installer(env) -> None:
    """市场与自定义不分叉：插件经端点安装共享提取组件并登记引用（无链接）。"""
    import httpx

    root, account_dir, _, _ = env
    pid = "pluginaa2222"
    child = component_capability_id("skill", "greet")
    cache = root / "cache"
    cache.mkdir(exist_ok=True)
    archive = _plugin_archive(cache / f"{pid}.zip", pid)
    app = FastAPI()
    app.include_router(build_installer_router(
        root, account_dir=account_dir, state=_state(account_dir)))
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.post("/v1/capabilities/install", json={
            "capability_id": pid, "archive_path": str(archive), "origin": "organization"})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["kind"] == "plugin"
    # 标准固定位共享提取＋引用登记（七步），无 links/，非「只装本体」
    assert (root / "capabilities" / "skills" / child / "SKILL.md").is_file()
    assert not (root / "capabilities" / "plugins" / pid / "links").exists()
    with sqlite3.connect(root / "install.db") as conn:
        conn.row_factory = sqlite3.Row
        refs = json.loads(str(conn.execute(
            "SELECT references_json FROM business_capability_install WHERE capability_id=?",
            (child,)).fetchone()["references_json"]))
    assert refs == [{"kind": "plugin", "ref_id": pid, "account_id": ACCOUNT,
                     "compat_range": "1.0.0"}]
    # 父与子各自本机状态行（父开启不强开已停子项）
    store = _state(account_dir)
    assert store.is_enabled(pid) is True
    assert store.is_enabled(child) is True
    store.set_enabled(child, False)
    assert store.is_enabled(pid) is True  # 父停用不关子项；子停用不关父项
    assert store.is_enabled(child) is False


async def test_missing_referenced_connector_degrades_without_blocking_round() -> None:
    """显式引用连接器未就绪（预热超时/失败）：本轮记 degraded 快照继续，不阻断整轮。"""
    from types import SimpleNamespace

    from uwork_kernel.capability.round_assembly import assemble_referenced

    cid = "conncccc4444"
    entry = SimpleNamespace(
        view={
            "capability_id": cid, "kind": "connector", "display_name": "文档库",
            "version": "1.0.0", "selectable": True,
        },
        digest="d" * 64,
        components=[],
        kind="connector",
    )

    class Directory:
        async def read(self) -> dict[str, object]:
            return {cid: entry}

        def require(self, entries: dict[str, object], capability_id: str, kind: str) -> object:
            assert (capability_id, kind) == (cid, "connector")
            return entry

    class SkillStore:
        async def entries(self) -> list[object]:
            return []

    class Workspace:
        async def list_mcps(self, **_kwargs: object) -> list[object]:
            return []

    base_basic = SimpleNamespace(tools=[], skills_or_loaders=[], mcps=[])
    toolkit, skills, snapshots = await assemble_referenced(
        base_basic, directory=Directory(), skill_store=SkillStore(),  # type: ignore[arg-type]
        workspace=Workspace(), agent_id="a", session_id="s",
        selected=[{"capability_id": cid, "kind": "connector"}],
        fixed=[], resume=False, default_mcps=None, other_groups=[],
    )
    assert skills == []
    assert toolkit is not None
    assert snapshots == [{
        **entry.view,
        "digest": entry.digest,
        "components": [],
        "tools": [],
        "calls": [],
        "assembly": "degraded",
        "error_code": "CONNECTOR_DEGRADED",
        "error_detail": "连接器未就绪",
    }]


async def test_plugin_snapshot_propagates_degraded_component_connector() -> None:
    """插件内连接器组件本轮未就绪：父插件快照同步标 degraded，不显示已装配空工具。"""
    from types import SimpleNamespace

    from uwork_kernel.capability.round_assembly import assemble_referenced

    plugin_id = "pluginaa2222"
    cid = "conncccc4444"
    connector_entry = SimpleNamespace(
        view={
            "capability_id": cid, "kind": "connector", "display_name": "文档库",
            "version": "1.0.0", "selectable": True,
        },
        digest="d" * 64,
        components=[],
        kind="connector",
    )
    plugin_entry = SimpleNamespace(
        view={
            "capability_id": plugin_id, "kind": "plugin", "display_name": "组合包",
            "version": "1.0.0", "selectable": True,
        },
        digest="p" * 64,
        components=[cid],
        kind="plugin",
    )
    entries = {cid: connector_entry, plugin_id: plugin_entry}

    class Directory:
        async def read(self) -> dict[str, object]:
            return entries

        def require(self, entries: dict[str, object], capability_id: str, kind: str) -> object:
            assert kind == entries[capability_id].kind
            return entries[capability_id]

    class SkillStore:
        async def entries(self) -> list[object]:
            return []

    class Workspace:
        async def list_mcps(self, **_kwargs: object) -> list[object]:
            return []

    base_basic = SimpleNamespace(tools=[], skills_or_loaders=[], mcps=[])
    _toolkit, _skills, snapshots = await assemble_referenced(
        base_basic, directory=Directory(), skill_store=SkillStore(),  # type: ignore[arg-type]
        workspace=Workspace(), agent_id="a", session_id="s",
        selected=[{"capability_id": plugin_id, "kind": "plugin"}],
        fixed=[], resume=False, default_mcps=None, other_groups=[],
    )
    by_id = {item["capability_id"]: item for item in snapshots}
    assert by_id[cid]["assembly"] == "degraded"
    assert by_id[plugin_id]["assembly"] == "degraded"
    assert by_id[plugin_id]["error_code"] == "CONNECTOR_DEGRADED"
    assert by_id[plugin_id]["error_detail"] == "连接器未就绪"
    assert by_id[plugin_id]["tools"] == []
