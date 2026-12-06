"""启停与装配判据（T-b04；US-CLI-37/39/41；§3.2.1/§3.11.1/§3.18；D11）。

- 交集装配：启用单源 ∩ 物理安装 ∩ 组织策略 → 逐能力目录 skill_paths（不传全根）；
- 装配前校验：启用未安装 → CAPABILITY_NOT_INSTALLED（启用端点 404；不回退云端）；
- 运行时增量装配（D11）：既有工作区经公开 add_skill/add_mcp 注入、remove 撤销；
  新工作区经活列表播种「下一轮生效」；连接器按交集重建 default_mcps＋已分叉会话；
- EVIDENCE-11 红验：只过滤下次输入时旧副本仍可调用（负例），运行时撤销后不可调用；
- BV-4：策略外启用内核层拒绝（绕过界面直调内核）；启停端点写云端单源＋本地缓存；
- 卸载（§3.18 D11）：references 影响面展示＋启用偏好失效 ID 收敛（云端不可达如实上报）。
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
    PREFERENCE_SYNC_FAILED,
    AssemblyInput,
    LiveSeedList,
    RuntimeAssembly,
    skill_name_of,
)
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


def _set_enabled(account_dir: Path, enabled: list[str]) -> None:
    with sqlite3.connect(account_dir / "platform.db") as conn:
        conn.execute(
            "INSERT OR REPLACE INTO system_preference_cache"
            " (account_id, payload_json, pref_version, fetched_at)"
            " VALUES (?, ?, 1, ?)",
            (ACCOUNT, json.dumps({"model": {}, "capability": {
                "pref_version": 1, "enabled_capability_ids": enabled}}),
             "2026-01-01T00:00:00+00:00"))


def _cached_enabled(account_dir: Path) -> list[str]:
    with sqlite3.connect(account_dir / "platform.db") as conn:
        payload = json.loads(conn.execute(
            "SELECT payload_json FROM system_preference_cache WHERE account_id=?",
            (ACCOUNT,)).fetchone()[0])
    return payload["capability"]["enabled_capability_ids"]


# —— 交集装配与装配前校验 ——


def test_build_intersects_enabled_installed_policy(env) -> None:
    root, account_dir, _, _ = env
    _set_enabled(account_dir, [SKILL_A])
    assembly = AssemblyInput(root, account_dir)
    dirs = assembly.build()
    assert [d.name for d in dirs] == [SKILL_A]  # 逐能力目录（不传全根）
    assert (dirs[0] / "SKILL.md").is_file()


def test_build_policy_intersection(env) -> None:
    root, account_dir, _, _ = env
    _set_enabled(account_dir, [SKILL_A, SKILL_B])
    assembly = AssemblyInput(root, account_dir,
                             allowed_capability_ids={SKILL_A})  # 组织白名单
    assert [d.name for d in assembly.build()] == [SKILL_A]


def test_verify_enabled_uninstalled_rejected_no_fallback(env) -> None:
    root, account_dir, _, _ = env
    _set_enabled(account_dir, [SKILL_A, "skillcccc444"])  # c 未安装
    assembly = AssemblyInput(root, account_dir)
    with pytest.raises(Exception) as ei:  # 装配前校验：CAPABILITY_NOT_INSTALLED
        assembly.build_or_raise()
    assert getattr(ei.value, "code", "") == CAPABILITY_NOT_INSTALLED
    # 不回退：build 视图仍可用（供管理面展示），但装配校验整轮拒绝
    assert isinstance(assembly.build(), list)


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

    _set_enabled(account_dir, [SKILL_A])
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
    _set_enabled(account_dir, [SKILL_A, SKILL_B])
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
    _set_enabled(account_dir, [SKILL_B])  # 停用 A＝只改启用单源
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
    _set_enabled(account_dir, [CONNECTOR])

    summary = await runtime.apply_enabled(CONNECTOR)  # 连接器：交集重建＋add_mcp
    assert summary["connectors"]["applied"]
    persisted = json.loads((workdir / ".mcp").read_text(encoding="utf-8"))
    assert any(entry["name"] == CONNECTOR
               for entry in persisted["mcps"]["agent1"]["s1"])

    _set_enabled(account_dir, [])  # 停用先落启用单源，再撤销装配
    blocked = await runtime.apply_disabled(CONNECTOR)  # 停用即移除（不静默装配）
    assert blocked["connectors"]["removed"]
    persisted = json.loads((workdir / ".mcp").read_text(encoding="utf-8"))
    assert not any(entry["name"] == CONNECTOR
                   for entry in persisted["mcps"]["agent1"]["s1"])


async def test_install_while_enabled_injects_immediately(env) -> None:
    """安装即装配（D11）：已启用能力安装成功后经 apply_enabled 注入既有工作区。"""
    import httpx

    root, account_dir, _, tmp = env
    skill_c = "skillcccc444"
    _set_enabled(account_dir, [skill_c])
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
        root, account_dir=account_dir, runtime=runtime,
        enabled_ids=AssemblyInput(root, account_dir).enabled_ids))
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.post("/v1/capabilities/install", json={
            "capability_id": skill_c, "archive_path": str(archive), "origin": "custom"})
    assert resp.status_code == 200, resp.text
    assert resp.json()["assembly"]["applied"]
    assert [s.name for s in await workspace.list_skills()] == ["skill-c"]


# —— 启停端点（§3.18；§3.11.1 契约；D11 运行时接线） ——


class FakeCloud:
    def __init__(self, allowed: set[str] | None) -> None:
        self.enabled: list[str] = []
        self.allowed = allowed
        self.puts: list[list[str]] = []
        self.fail_put = False

    def get_prefs(self, token: str) -> dict:
        return {"pref_version": 3, "enabled_capability_ids": list(self.enabled)}

    def put_prefs(self, token: str, payload: dict) -> dict:
        if self.fail_put:
            raise OSError("network down")
        self.puts.append(list(payload["enabled_capability_ids"]))
        self.enabled = list(payload["enabled_capability_ids"])
        return {"pref_version": 4, "enabled_capability_ids": self.enabled}

    def org(self, token: str) -> dict | None:
        if self.allowed is None:
            return None
        return {"organization": {"id": "o", "name": "O", "status": "active"},
                "custom_capability_disabled": 0,
                "allowed_capability_ids": sorted(self.allowed)}


def _client(env, cloud: FakeCloud, runtime: RuntimeAssembly | None = None) -> TestClient:
    root, account_dir, _, _ = env
    app = FastAPI()
    app.include_router(build_enable_disable_router(
        AssemblyInput(root, account_dir),
        pref_get=cloud.get_prefs, pref_put=cloud.put_prefs, org_fetch=cloud.org,
        runtime=runtime))
    return TestClient(app)


def test_enable_disable_roundtrip(env) -> None:
    root, account_dir, _, _ = env
    cloud = FakeCloud(allowed=None)
    client = _client(env, cloud)

    resp = client.post(f"/v1/capabilities/{SKILL_A}/enable",
                       headers={"x-uwork-cloud-token": "t"})
    assert resp.status_code == 200, resp.text
    assert cloud.puts == [[SKILL_A]]  # 全量数组后写胜出
    # 本地缓存同步（§3.11.1：云端保存成功后事务外刷新缓存）
    assert _cached_enabled(account_dir) == [SKILL_A]
    assert AssemblyInput(root, account_dir).build()  # 装配面即时反映

    resp = client.post(f"/v1/capabilities/{SKILL_A}/disable",
                       headers={"x-uwork-cloud-token": "t"})
    assert resp.status_code == 200
    assert cloud.puts[-1] == []


def test_enable_uninstalled_rejected_with_reason(env) -> None:
    cloud = FakeCloud(allowed=None)
    client = _client(env, cloud)
    resp = client.post("/v1/capabilities/skillcccc444/enable",
                       headers={"x-uwork-cloud-token": "t"})
    assert resp.status_code == 404
    assert resp.json()["detail"]["code"] == CAPABILITY_NOT_INSTALLED
    assert cloud.puts == []  # 未触达云端写


def test_enable_reports_converged_invalid_ids(env) -> None:
    """读取时按未安装/已失效收敛（US-CLI-39 第二支）：仅本地，不回写云端。"""
    root, account_dir, _, _ = env
    cloud = FakeCloud(allowed=None)
    cloud.enabled = [SKILL_A, "ghost0000000"]
    client = _client(env, cloud)
    resp = client.post(f"/v1/capabilities/{SKILL_B}/enable",
                       headers={"x-uwork-cloud-token": "t"})
    assert resp.status_code == 200, resp.text
    assert resp.json()["converged_invalid_ids"] == ["ghost0000000"]
    assert _cached_enabled(account_dir) == [SKILL_A, SKILL_B]
    assert cloud.enabled == [SKILL_A, "ghost0000000", SKILL_B]  # 云端单源不动


async def test_enable_with_runtime_injects_immediately(env) -> None:
    # 同一事件循环内驱动（ASGITransport）：运行时与工作区实例共享 loop-bound 锁
    import httpx

    runtime, manager, _ = await _runtime(env)
    workspace = await manager.get_workspace(ACCOUNT, "agent1", "")
    _mark_agent_partitions(env[1], "agent1")
    cloud = FakeCloud(allowed=None)
    app = FastAPI()
    app.include_router(build_enable_disable_router(
        AssemblyInput(env[0], env[1]), pref_get=cloud.get_prefs,
        pref_put=cloud.put_prefs, runtime=runtime))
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
    _set_enabled(account_dir, [SKILL_A, SKILL_B])
    cloud = FakeCloud(allowed=None)
    cloud.enabled = [SKILL_A, SKILL_B]
    assembly = AssemblyInput(root, account_dir)
    app = FastAPI()
    app.include_router(build_installer_router(root, enabled_ids=assembly.enabled_ids))
    app.include_router(build_enable_disable_router(
        assembly, pref_get=cloud.get_prefs, pref_put=cloud.put_prefs, org_fetch=cloud.org))
    client = TestClient(app)

    disabled = client.post(
        f"/v1/capabilities/{SKILL_A}/disable", headers={"x-uwork-cloud-token": "t"}
    )
    assert disabled.status_code == 200, disabled.text
    listed = client.get("/v1/capabilities")
    assert listed.status_code == 200, listed.text
    rows = {row["capability_id"]: row for row in listed.json()["capabilities"]}
    assert rows[SKILL_A]["enabled"] is False
    assert rows[SKILL_B]["enabled"] is True


def test_bv4_policy_outside_enable_rejected_at_kernel(env) -> None:
    """BV-4 内核层：策略外启用绕过界面直调内核被拒（三层拒绝第③层）。"""
    cloud = FakeCloud(allowed={SKILL_A})  # 白名单外＝SKILL_B
    client = _client(env, cloud)
    resp = client.post(f"/v1/capabilities/{SKILL_B}/enable",
                       headers={"x-uwork-cloud-token": "t"})
    assert resp.status_code == 403
    assert resp.json()["detail"]["code"] == CAPABILITY_POLICY_DENIED
    assert cloud.puts == []  # 未触达云端写


def test_sync_failure_reports_preference_sync_failed(env) -> None:
    def broken_get(token: str) -> dict:
        raise OSError("network down")

    root, account_dir, _, _ = env
    app = FastAPI()
    app.include_router(build_enable_disable_router(
        AssemblyInput(root, account_dir), pref_get=broken_get))
    client = TestClient(app)
    resp = client.post(f"/v1/capabilities/{SKILL_A}/enable",
                       headers={"x-uwork-cloud-token": "t"})
    assert resp.status_code == 503
    assert resp.json()["detail"]["code"] == PREFERENCE_SYNC_FAILED


# —— 卸载：影响面＋偏好收敛（§3.9/§3.18 D11） ——


def _installer_client(env, cloud: FakeCloud, runtime: RuntimeAssembly,
                      token: str = "Bearer t") -> TestClient:
    root, account_dir, _, _ = env
    app = FastAPI()
    app.include_router(build_installer_router(
        root, account_dir=account_dir, runtime=runtime,
        pref_get=cloud.get_prefs, pref_put=cloud.put_prefs,
        token_provider=lambda: token))
    return TestClient(app)


def test_uninstall_reports_impact_and_converges_preference(env) -> None:
    root, account_dir, _, _ = env
    cloud = FakeCloud(allowed=None)
    cloud.enabled = [SKILL_A]
    _set_enabled(account_dir, [SKILL_A])
    with sqlite3.connect(root / "install.db") as conn:  # 设备域安装行（§3.9 引用契约）
        conn.execute(  # 伪造插件引用 → 影响面可见
            "UPDATE business_capability_install SET references_json=?"
            " WHERE capability_id=? AND scope='device'",
            (json.dumps([{"kind": "plugin", "ref_id": "pluginaa2222",
                          "compat_range": ">=1.0"},
                         {"kind": "direct", "ref_id": ACCOUNT}]), SKILL_A))

    async def run() -> dict:
        runtime, _, _ = await _runtime(env)
        client = _installer_client(env, cloud, runtime)
        resp = client.post(f"/v1/capabilities/{SKILL_A}/uninstall")
        assert resp.status_code == 200, resp.text
        return resp.json()

    body = asyncio.run(run())
    assert [ref["ref_id"] for ref in body["impact"]] == ["pluginaa2222"]  # direct 不算
    assert body["preference"]["enabled_converged"] is True
    assert body["preference"]["preference_synced"] is True
    assert cloud.puts[-1] == []  # 云端启用偏好失效 ID 收敛
    assert _cached_enabled(account_dir) == []  # 本地缓存收敛（不静默装配）


def test_uninstall_without_cloud_token_converges_local_only(env) -> None:
    root, account_dir, _, _ = env
    cloud = FakeCloud(allowed=None)
    cloud.enabled = [SKILL_A]
    _set_enabled(account_dir, [SKILL_A])

    async def run() -> dict:
        runtime, _, _ = await _runtime(env)
        client = _installer_client(env, cloud, runtime, token="")
        resp = client.post(f"/v1/capabilities/{SKILL_A}/uninstall")
        assert resp.status_code == 200, resp.text
        return resp.json()

    body = asyncio.run(run())
    assert body["preference"]["enabled_converged"] is True
    assert body["preference"]["preference_synced"] is False
    assert cloud.puts == []  # 未触达云端
    assert _cached_enabled(account_dir) == []


def test_uninstall_cloud_unreachable_reports_unsynced(env) -> None:
    root, account_dir, _, _ = env
    cloud = FakeCloud(allowed=None)
    cloud.enabled = [SKILL_A]
    cloud.fail_put = True
    _set_enabled(account_dir, [SKILL_A])

    async def run() -> dict:
        runtime, _, _ = await _runtime(env)
        client = _installer_client(env, cloud, runtime)
        resp = client.post(f"/v1/capabilities/{SKILL_A}/uninstall")
        assert resp.status_code == 200, resp.text
        return resp.json()

    body = asyncio.run(run())
    assert body["preference"]["enabled_converged"] is True
    assert body["preference"]["preference_synced"] is False
    assert "云端偏好同步失败" in body["preference"]["error"]
    assert _cached_enabled(account_dir) == []

# —— M1/M2（R2）：卸载后按元数据强制撤销；账号级变更锁串行 ——


async def _partition_skills_async(workdir: Path, agent: str | None = None) -> list[str]:
    from agentscope.workspace import LocalWorkspace

    ws = LocalWorkspace(workdir=str(workdir))
    return sorted(s.name for s in await ws.list_skills(agent_id=agent))


async def test_uninstall_revokes_equipped_skill_after_entity_removed(env) -> None:
    """M1：实体删除后仍按事前元数据撤销已装配副本（不因目录不存在跳过）。"""
    root, account_dir, _, _ = env
    cloud = FakeCloud(allowed=None)
    _set_enabled(account_dir, [])
    runtime, manager, _ = await _runtime(env)
    (account_dir / "agents" / "agent1" / "skills").mkdir(parents=True, exist_ok=True)
    await manager.get_workspace(ACCOUNT, "agent1", "")
    await runtime.apply_enabled(SKILL_A)
    assert await _partition_skills_async(account_dir / "agent1") == ["skill-a"]

    client = _installer_client(env, cloud, runtime)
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
    cloud = FakeCloud(allowed=None)
    _set_enabled(account_dir, [])

    class FailingRuntime:
        def __init__(self) -> None:
            self.calls = 0

        async def apply_disabled(self, capability_id: str, **kwargs: object) -> dict:
            self.calls += 1
            raise RuntimeError("workspace busy")

    stub = FailingRuntime()
    client = _installer_client(env, cloud, stub)  # type: ignore[arg-type]
    resp = client.post(f"/v1/capabilities/{SKILL_A}/uninstall")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert stub.calls == 2  # 失败重试一次
    assert body["assembly"]["errors"][0]["message"].startswith("卸载后撤销失败（已重试）")


async def test_account_mutations_serialized_by_shared_lock(env) -> None:
    """M2：启停共享账号级锁——前一次装配未完成时，后一次变更不得进入装配段。"""
    import httpx

    root, account_dir, _, _ = env
    cloud = FakeCloud(allowed=None)
    _set_enabled(account_dir, [])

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
        AssemblyInput(root, account_dir), pref_get=cloud.get_prefs,
        pref_put=cloud.put_prefs, runtime=runtime,  # type: ignore[arg-type]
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
    assert cloud.enabled == []  # 最终态＝最后一次变更（停用）
