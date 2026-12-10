"""启停与装配判据（T-b04；US-CLI-37/39/41；§3.2.1/§3.11.1/§3.18；D11）。

- 有效集装配：本机启停真源（无行＝启用）∩ 物理安装 ∩ 组织策略 → 逐能力目录 skill_paths；
- 启用未安装由启停端点 404 拒（启用集由安装面派生，装配面无「启用未安装」态）；
- 运行时增量装配（D11）：既有工作区经公开 add_skill/add_mcp 注入、remove 撤销；
  新工作区经活列表播种「下一轮生效」；连接器按有效集重建 default_mcps＋已分叉会话；
- EVIDENCE-11 红验：只过滤下次输入时旧副本仍可调用（负例），运行时撤销后不可调用；
- BV-4：策略外启用内核层拒绝（绕过界面直调内核）；启停写本机状态表，不触云端偏好；
- 卸载（§3.18 D11）：references 影响面展示＋状态行保留（不删、不收敛）。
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
    AssemblyInput,
    LiveSeedList,
    RuntimeAssembly,
    skill_name_of,
)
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


# —— 有效集装配 ——


def test_build_defaults_to_enabled_when_no_state_row(env) -> None:
    """无行＝未初始化＝已安装即启用；逐能力目录（不传全根）。"""
    root, account_dir, _, _ = env
    assembly = AssemblyInput(root, account_dir)
    dirs = assembly.build()
    assert [d.name for d in dirs] == [SKILL_A, SKILL_B]
    assert (dirs[0] / "SKILL.md").is_file()
    assert assembly.enabled_ids() == sorted([SKILL_A, SKILL_B, CONNECTOR])


def test_build_excludes_explicitly_disabled(env) -> None:
    root, account_dir, _, _ = env
    _disable(account_dir, SKILL_B, CONNECTOR)
    assembly = AssemblyInput(root, account_dir)
    assert [d.name for d in assembly.build()] == [SKILL_A]
    assert assembly.connector_dirs() == []
    assert assembly.enabled_ids() == [SKILL_A]


def test_build_policy_intersection(env) -> None:
    root, account_dir, _, _ = env
    assembly = AssemblyInput(root, account_dir,
                             allowed_capability_ids={SKILL_A})  # 组织白名单
    assert [d.name for d in assembly.build()] == [SKILL_A]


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


def test_skill_name_of_reads_frontmatter(env) -> None:
    root, _, _, _ = env
    # 官方 LocalSkillLoader 为协程面（瘦身轮替换自研正则），断言面不变
    assert asyncio.run(skill_name_of(root / "capabilities" / "skills" / SKILL_A)) == "skill-a"


# —— 运行时增量装配（§3.18 D11） ——


def _mark_agent_partitions(account_dir: Path, *agents: str) -> None:
    """登记既有 Agent 分区（§1.3 agents/<agent_id>/skills；装配发现面）。"""
    for agent in agents:
        (account_dir / "agents" / agent / "skills").mkdir(parents=True, exist_ok=True)


async def _runtime(env) -> tuple[RuntimeAssembly, object, LiveSeedList[str]]:
    root, account_dir, _, _ = env
    live_skills: LiveSeedList[str] = LiveSeedList()
    from agentscope.app.workspace_manager import LocalWorkspaceManager

    manager = LocalWorkspaceManager(basedir=str(account_dir), skill_paths=live_skills)
    connectors = ConnectorRuntime(basedir=account_dir, user_id=ACCOUNT,
                                  secret_fetch=lambda ref: "tok")
    runtime = RuntimeAssembly(AssemblyInput(root, account_dir), user_id=ACCOUNT,
                              basedir=account_dir, skill_paths=live_skills,
                              connectors=connectors, manager=manager)
    connectors.bind_manager(manager)
    return runtime, manager, live_skills


async def test_runtime_enable_injects_existing_and_seeds_new_workspace(env) -> None:
    root, account_dir, _, _ = env
    runtime, manager, live_skills = await _runtime(env)
    # 既有工作区（启用前已建）：注入后 default 分区立即持该技能
    workspace = await manager.get_workspace(ACCOUNT, "agent1", "")
    _mark_agent_partitions(account_dir, "agent1")
    await workspace.list_skills(agent_id=None)  # 装备 default 分区（空）
    assert [s.name for s in await workspace.list_skills()] == []

    summary = await runtime.apply_enabled(SKILL_A)
    assert summary["applied"] and not summary["errors"]
    names = [s.name for s in await workspace.list_skills()]
    assert names == ["skill-a"]  # 既有工作区「下一轮」即可见
    assert str(root / "capabilities" / "skills" / SKILL_A) in live_skills

    # 新工作区（启用后新建）：经活列表播种，无需显式 add_skill
    fresh = await manager.get_workspace(ACCOUNT, "agent2", "")
    assert [s.name for s in await fresh.list_skills(agent_id="agent2")] == ["skill-a"]


async def test_runtime_disable_revokes_default_and_agent_partitions(env) -> None:
    root, account_dir, _, _ = env
    runtime, manager, live_skills = await _runtime(env)
    workspace = await manager.get_workspace(ACCOUNT, "agent1", "")
    _mark_agent_partitions(account_dir, "agent1")
    skill_dir = str(root / "capabilities" / "skills" / SKILL_A)
    await workspace.add_skill(skill_dir)
    await workspace.add_skill(skill_dir, agent_id="agent1")
    await workspace.add_skill(str(root / "capabilities" / "skills" / SKILL_B))
    live_skills.append(skill_dir)

    summary = await runtime.apply_disabled(SKILL_A)
    assert summary["revoked"]
    assert [s.name for s in await workspace.list_skills()] == ["skill-b"]
    assert [s.name for s in await workspace.list_skills(agent_id="agent1")] == []
    assert skill_dir not in live_skills


def test_evidence11_negative_control_filter_only_leaves_copies(env) -> None:
    """负例对照（红验基线）：只过滤下次输入，旧副本仍可调用。"""
    root, account_dir, _, _ = env
    workdir = account_dir / "agent1"
    workdir.mkdir(parents=True)
    _equip_workspace(env, workdir, ["agent2"])
    _disable(account_dir, SKILL_A)  # 停用 A＝只改本机状态表
    assembly = AssemblyInput(root, account_dir)
    assert [d.name for d in assembly.build()] == [SKILL_B]  # 下次输入已过滤
    # 但旧副本（default＋agent 分区）仍可调用——这正是需要撤销的阶段
    assert "skill-a" in _partition_skills(workdir)
    assert "skill-a" in _partition_skills(workdir, "agent2")


def _equip_workspace(env, workdir: Path, agents: list[str]) -> None:
    from agentscope.workspace import LocalWorkspace

    root, _, _, _ = env
    async def equip() -> None:
        ws = LocalWorkspace(workdir=str(workdir))  # 单实例：分区索引内存一致
        for cid in (SKILL_A, SKILL_B):
            await ws.add_skill(str(root / "capabilities" / "skills" / cid))
            for agent in agents:
                await ws.add_skill(
                    str(root / "capabilities" / "skills" / cid), agent_id=agent)
    asyncio.run(equip())


def _partition_skills(workdir: Path, agent: str | None = None) -> list[str]:
    from agentscope.workspace import LocalWorkspace

    ws = LocalWorkspace(workdir=str(workdir))
    return sorted(
        s.name for s in asyncio.run(ws.list_skills(agent_id=agent)))


async def test_runtime_connector_sync_injects_into_diverged_session(env) -> None:
    root, account_dir, _, _ = env
    workdir = account_dir / "agent1"
    (workdir / "skills").mkdir(parents=True)
    (workdir / ".mcp").write_text(json.dumps(
        {"version": 2, "mcps": {"agent1": {"s1": []}}}), encoding="utf-8")
    runtime, manager, _ = await _runtime(env)
    await manager.get_workspace(ACCOUNT, "agent1", "")
    _mark_agent_partitions(account_dir, "agent1")

    summary = await runtime.apply_enabled(CONNECTOR)  # 连接器：有效集重建＋add_mcp
    assert summary["connectors"]["applied"]
    persisted = json.loads((workdir / ".mcp").read_text(encoding="utf-8"))
    assert any(entry["name"] == CONNECTOR
               for entry in persisted["mcps"]["agent1"]["s1"])

    _disable(account_dir, CONNECTOR)  # 停用先落本机状态表，再撤销装配
    blocked = await runtime.apply_disabled(CONNECTOR)  # 停用即移除（不静默装配）
    assert blocked["connectors"]["removed"]
    persisted = json.loads((workdir / ".mcp").read_text(encoding="utf-8"))
    assert not any(entry["name"] == CONNECTOR
                   for entry in persisted["mcps"]["agent1"]["s1"])


async def test_install_initializes_state_and_injects_immediately(env) -> None:
    """安装即默认启用（D11）：无行幂等初始化后注入既有工作区。"""
    import httpx

    root, account_dir, _, _ = env
    skill_c = "skillcccc444"
    runtime, manager, _ = await _runtime(env)
    workspace = await manager.get_workspace(ACCOUNT, "agent1", "")
    _mark_agent_partitions(account_dir, "agent1")
    cache = root / "cache"
    cache.mkdir(exist_ok=True)
    archive = cache / f"{skill_c}.zip"
    with zipfile.ZipFile(archive, "w") as zf:
        zf.writestr("capability.json", json.dumps(
            {"capability_id": skill_c, "kind": "skill", "version": "1.0.0",
             "display_name": "skill-c"}).encode())
        zf.writestr("SKILL.md", _skill_md("skill-c"))
    app = FastAPI()
    app.include_router(build_installer_router(
        root, account_dir=account_dir, runtime=runtime, state=_state(account_dir)))
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.post("/v1/capabilities/install", json={
            "capability_id": skill_c, "archive_path": str(archive), "origin": "custom"})
    assert resp.status_code == 200, resp.text
    assert resp.json()["assembly"]["applied"]
    assert [s.name for s in await workspace.list_skills()] == ["skill-c"]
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
    assert [d.name for d in AssemblyInput(root, account_dir).build()] == [SKILL_B]


# —— 启停端点（§3.18；§3.11.1 契约；D11 运行时接线） ——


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


def _client(env, org: FakeOrg, runtime: RuntimeAssembly | None = None) -> TestClient:
    root, account_dir, _, _ = env
    app = FastAPI()
    app.include_router(build_enable_disable_router(
        AssemblyInput(root, account_dir), org_fetch=org.org, runtime=runtime))
    return TestClient(app)


def test_enable_disable_roundtrip_writes_local_state(env) -> None:
    root, account_dir, _, _ = env
    org = FakeOrg(allowed=None)
    client = _client(env, org)

    resp = client.post(f"/v1/capabilities/{SKILL_A}/enable",
                       headers={"x-uwork-cloud-token": "t"})
    assert resp.status_code == 200, resp.text
    assert resp.json()["enabled"] is True
    assert _state(account_dir).is_enabled(SKILL_A) is True

    resp = client.post(f"/v1/capabilities/{SKILL_A}/disable",
                       headers={"x-uwork-cloud-token": "t"})
    assert resp.status_code == 200
    assert resp.json()["enabled"] is False
    assert _state(account_dir).is_enabled(SKILL_A) is False
    # 停用即从候选装配面消失（内核层隐藏）
    assert [d.name for d in AssemblyInput(root, account_dir).build()] == [SKILL_B]


def test_disable_only_touches_target_capability(env) -> None:
    root, account_dir, _, _ = env
    client = _client(env, FakeOrg(allowed=None))
    assert client.post(f"/v1/capabilities/{SKILL_A}/disable").status_code == 200
    assert [d.name for d in AssemblyInput(root, account_dir).build()] == [SKILL_B]


def test_enable_uninstalled_rejected_with_reason(env) -> None:
    root, account_dir, _, _ = env
    client = _client(env, FakeOrg(allowed=None))
    resp = client.post("/v1/capabilities/skillcccc444/enable",
                       headers={"x-uwork-cloud-token": "t"})
    assert resp.status_code == 404
    assert resp.json()["detail"]["code"] == CAPABILITY_NOT_INSTALLED
    assert _state(account_dir).rows() == {}  # 未落任何状态行


async def test_enable_with_runtime_injects_immediately(env) -> None:
    # 同一事件循环内驱动（ASGITransport）：运行时与工作区实例共享 loop-bound 锁
    import httpx

    runtime, manager, _ = await _runtime(env)
    workspace = await manager.get_workspace(ACCOUNT, "agent1", "")
    _mark_agent_partitions(env[1], "agent1")
    org = FakeOrg(allowed=None)
    app = FastAPI()
    app.include_router(build_enable_disable_router(
        AssemblyInput(env[0], env[1]), org_fetch=org.org, runtime=runtime))
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.post(f"/v1/capabilities/{SKILL_A}/enable",
                                 headers={"x-uwork-cloud-token": "t"})
    assert resp.status_code == 200, resp.text
    assert resp.json()["effective"] == "next_round"
    assert [s.name for s in await workspace.list_skills()] == ["skill-a"]
    assert resp.json()["assembly"]["applied"]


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
    """BV-4 内核层：策略外启用绕过界面直调内核被拒（三层拒绝第③层）。"""
    root, account_dir, _, _ = env
    org = FakeOrg(allowed={SKILL_A})  # 白名单外＝SKILL_B
    client = _client(env, org)
    resp = client.post(f"/v1/capabilities/{SKILL_B}/enable",
                       headers={"x-uwork-cloud-token": "t"})
    assert resp.status_code == 403
    assert resp.json()["detail"]["code"] == CAPABILITY_POLICY_DENIED
    assert _state(account_dir).rows() == {}  # 未落任何状态行


def test_org_read_failure_denies_enable_without_writing_state(env) -> None:
    """组织策略不可达时启用 fail-closed（策略外不得被静默启用）。"""
    root, account_dir, _, _ = env
    org = FakeOrg(allowed=None)
    org.fail = True
    client = _client(env, org)
    resp = client.post(f"/v1/capabilities/{SKILL_A}/enable",
                       headers={"x-uwork-cloud-token": "t"})
    assert resp.status_code == 403
    assert resp.json()["detail"]["code"] == CAPABILITY_POLICY_DENIED
    assert _state(account_dir).rows() == {}


# —— 卸载：影响面＋状态行保留（§3.9/§3.18 D11） ——


def _installer_client(env, runtime: RuntimeAssembly) -> TestClient:
    root, account_dir, _, _ = env
    app = FastAPI()
    app.include_router(build_installer_router(
        root, account_dir=account_dir, runtime=runtime, state=_state(account_dir)))
    return TestClient(app)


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
        runtime, _, _ = await _runtime(env)
        client = _installer_client(env, runtime)
        resp = client.post(f"/v1/capabilities/{SKILL_A}/uninstall")
        assert resp.status_code == 200, resp.text
        return resp.json()

    body = asyncio.run(run())
    assert [ref["ref_id"] for ref in body["impact"]] == ["pluginaa2222"]  # direct 不算
    assert "preference" not in body  # 云端偏好收敛已退役
    # 卸载不删状态行：重装沿用用户上次显式选择
    assert _state(account_dir).is_enabled(SKILL_A) is False


# —— M1/M2（R2）：卸载后按元数据强制撤销；账号级变更锁串行 ——


async def _partition_skills_async(workdir: Path, agent: str | None = None) -> list[str]:
    from agentscope.workspace import LocalWorkspace

    ws = LocalWorkspace(workdir=str(workdir))
    return sorted(s.name for s in await ws.list_skills(agent_id=agent))


async def test_uninstall_revokes_equipped_skill_after_entity_removed(env) -> None:
    """M1：实体删除后仍按事前元数据撤销已装配副本（不因目录不存在跳过）。"""
    root, account_dir, _, _ = env
    runtime, manager, _ = await _runtime(env)
    (account_dir / "agents" / "agent1" / "skills").mkdir(parents=True, exist_ok=True)
    await manager.get_workspace(ACCOUNT, "agent1", "")
    await runtime.apply_enabled(SKILL_A)
    assert await _partition_skills_async(account_dir / "agent1") == ["skill-a"]

    client = _installer_client(env, runtime)
    resp = client.post(f"/v1/capabilities/{SKILL_A}/uninstall")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["assembly"]["revoked"], body
    # 实体已删除，但默认/agent 分区副本均已撤销（技能不可再调用）
    assert not (root / "capabilities" / "skills" / SKILL_A).exists()
    assert await _partition_skills_async(account_dir / "agent1") == []
    assert await _partition_skills_async(account_dir / "agent1", "agent1") == []


def test_uninstall_revoke_failure_retries_and_reports_not_silent(env) -> None:
    """M1 负例：撤销失败重试一次；仍失败如实上报 assembly.errors（不静默成功）。"""
    root, account_dir, _, _ = env

    class FailingRuntime:
        def __init__(self) -> None:
            self.calls = 0

        async def apply_disabled(self, capability_id: str, **kwargs: object) -> dict:
            self.calls += 1
            raise RuntimeError("workspace busy")

    stub = FailingRuntime()
    client = _installer_client(env, stub)  # type: ignore[arg-type]
    resp = client.post(f"/v1/capabilities/{SKILL_A}/uninstall")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert stub.calls == 2  # 失败重试一次
    assert body["assembly"]["errors"][0]["message"].startswith("卸载后撤销失败（已重试）")


async def test_account_mutations_serialized_by_shared_lock(env) -> None:
    """M2：启停共享账号级锁——前一次装配未完成时，后一次变更不得进入装配段。"""
    import httpx

    root, account_dir, _, _ = env

    class GatedRuntime:
        def __init__(self) -> None:
            self.entered = asyncio.Event()
            self.release = asyncio.Event()
            self.calls: list[str] = []

        async def apply_enabled(self, capability_id: str) -> dict:
            self.calls.append("enable:" + capability_id)
            self.entered.set()
            await self.release.wait()
            return {"applied": [], "errors": []}

        async def apply_disabled(self, capability_id: str, **kwargs: object) -> dict:
            self.calls.append("disable:" + capability_id)
            return {"revoked": [], "errors": []}

    runtime = GatedRuntime()
    app = FastAPI()
    app.include_router(build_enable_disable_router(
        AssemblyInput(root, account_dir), org_fetch=FakeOrg(allowed=None).org,
        runtime=runtime,  # type: ignore[arg-type]
        mutation_lock=asyncio.Lock()))
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://kernel") as client:
        enable_task = asyncio.create_task(
            client.post(f"/v1/capabilities/{SKILL_A}/enable"))
        await asyncio.wait_for(runtime.entered.wait(), timeout=2)
        disable_task = asyncio.create_task(
            client.post(f"/v1/capabilities/{SKILL_A}/disable"))
        # 锁内：启用装配挂起期间停用不得进入装配段
        with pytest.raises(asyncio.TimeoutError):
            # shield：超时只判定「未完成」，不取消被锁等待的请求
            await asyncio.wait_for(asyncio.shield(disable_task), timeout=0.2)
        assert runtime.calls == ["enable:" + SKILL_A]
        runtime.release.set()
        assert (await enable_task).status_code == 200
        assert (await disable_task).status_code == 200
    assert runtime.calls == ["enable:" + SKILL_A, "disable:" + SKILL_A]
    assert _state(account_dir).is_enabled(SKILL_A) is False  # 最终态＝最后一次变更


# —— 安装路径单源：市场插件经 PluginInstaller 七步（§3.3.2/§3.18） ——


def _plugin_archive(path: Path, pid: str, component_id: str) -> Path:
    """插件制品：本体＋一个技能组件（组件目录须含 SKILL.md）。"""
    files = {
        "capability.json": json.dumps(
            {"capability_id": pid, "kind": "plugin", "version": "1.0.0",
             "display_name": f"插件 {pid}"}).encode(),
        "plugin.json": json.dumps({"skills": [
            {"capability_id": component_id, "kind": "skill", "version": "1.0.0",
             "compat_range": ">=1.0", "path": f"skills/{component_id}"}],
            "connectors": []}).encode(),
        f"skills/{component_id}/capability.json": json.dumps(
            {"capability_id": component_id, "kind": "skill", "version": "1.0.0",
             "display_name": component_id}).encode(),
        f"skills/{component_id}/SKILL.md": _skill_md("plugin-skill"),
    }
    with zipfile.ZipFile(path, "w") as zf:
        for name, data in files.items():
            zf.writestr(name, data)
    return path


async def test_market_plugin_install_goes_through_plugin_installer(env) -> None:
    """市场与自定义不分叉：插件经端点安装也补装组件、建链接并登记引用。"""
    import httpx

    root, account_dir, _, _ = env
    pid, child = "pluginaa2222", "skilldddd555"
    cache = root / "cache"
    cache.mkdir(exist_ok=True)
    archive = _plugin_archive(cache / f"{pid}.zip", pid, child)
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
    # 组件补装＋链接＋引用登记（七步），非「只装本体」
    assert (root / "capabilities" / "skills" / child / "SKILL.md").is_file()
    assert (root / "capabilities" / "plugins" / pid / "links" / child).exists()
    with sqlite3.connect(root / "install.db") as conn:
        conn.row_factory = sqlite3.Row
        refs = json.loads(str(conn.execute(
            "SELECT references_json FROM business_capability_install WHERE capability_id=?",
            (child,)).fetchone()["references_json"]))
    assert refs == [{"kind": "plugin", "ref_id": pid, "compat_range": ">=1.0"}]
    # 父与子各自本机状态行（父开启不强开已停子项）
    store = _state(account_dir)
    assert store.is_enabled(pid) is True
    assert store.is_enabled(child) is True
    store.set_enabled(child, False)
    assert store.is_enabled(pid) is True  # 父停用不关子项；子停用不关父项
    assert store.is_enabled(child) is False
