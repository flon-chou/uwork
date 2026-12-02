"""启停与装配（T-b04；US-CLI-37/39/41；§3.2.1/§3.11.1/§3.18；2026-12-02 D11）。

装配输入＝账号启用单源（云端真源经启停端点刷新）∩ 物理安装 ∩ 组织策略，逐能力目录
构造 ``skill_paths``；启动快照仅作新工作区播种面，安装/启用/停用/卸载经官方公开
``add_skill``/``remove_skill``/``add_mcp``/移除 MCP 对既有工作区增量维护
（RuntimeAssembly），兑现「下一轮生效」。
种子模板 ``skills/.seed`` 无公开移除面（不私改官方存储）：已停用技能不回到既有分区；
``build_or_raise`` 启用面接入生产，启动面记警告不全局抛错（失效 ID 由读取/卸载面收敛）。
"""

from __future__ import annotations

import contextlib
import json
import sqlite3
from collections.abc import Callable
from pathlib import Path

from agentscope.app.workspace_manager import LocalWorkspaceManager
from agentscope.skill import LocalSkillLoader
from agentscope.workspace import LocalWorkspace
from fastapi import APIRouter, HTTPException, Request

from uwork_kernel.connector_directory import (
    ConnectorError,
    existing_agent_ids,
    load_specs,
)
from uwork_kernel.connector_secrets import ConnectorRuntime
from uwork_kernel.errors import CodeMessageError

CAPABILITY_NOT_INSTALLED = "CAPABILITY_NOT_INSTALLED"      # §4.10 复用
CAPABILITY_POLICY_DENIED = "CAPABILITY_POLICY_DENIED"      # §3.11.1 复用
PREFERENCE_SYNC_FAILED = "PREFERENCE_SYNC_FAILED"          # §3.11.1（T-b04 登记）

PrefGet = Callable[[str], dict[str, object]]
PrefPut = Callable[[str, dict[str, object]], dict[str, object]]
OrgFetch = Callable[[str], dict[str, object] | None]


class AssemblyError(CodeMessageError):
    """装配域产品错误（code 为登记错误码）。"""


class LiveSeedList[T](list[T]):
    """活列表（§3.18 D11）：管理器对假值列表自建副本，空列表亦维持引用（新工作区取其当前内容）。"""

    def __bool__(self) -> bool:
        return True


async def skill_name_of(capability_dir: Path) -> str | None:
    """读 SKILL.md frontmatter 的 agent-facing 名称（remove_skill 键；官方加载器）。"""
    skills = await LocalSkillLoader(str(capability_dir)).list_skills()
    return skills[0].name if skills else None


def _partitions(workdir: Path) -> list[str]:
    """工作区全部分区（default＝agent_id None；磁盘面 skills/<agent>/）。"""
    skills_dir = workdir / "skills"
    if not skills_dir.is_dir():
        return []
    names = ["" if entry.name == "default" else entry.name
             for entry in sorted(skills_dir.iterdir())
             if entry.is_dir() and entry.name not in (".seed",)]
    return names or [""]


async def _revoke_in(workspace: LocalWorkspace, capability_dir: Path) -> list[str]:
    """经公开 remove_skill 逐分区撤销（default＋各 agent）。"""
    name = await skill_name_of(capability_dir)
    if name is None:
        return []
    revoked: list[str] = []
    for partition in _partitions(Path(workspace.workdir)):
        skills = await workspace.list_skills(agent_id=partition or None)
        if any(skill.name == name for skill in skills):
            await workspace.remove_skill(name, agent_id=partition or None)
            revoked.append(f"{Path(workspace.workdir).name}:{partition or 'default'}")
    return revoked


class AssemblyInput:
    """装配输入构造（账号启用单源∩物理安装∩组织策略→逐能力目录）。"""

    def __init__(self, data_root: Path, account_dir: Path, *,
                 allowed_capability_ids: set[str] | None = None) -> None:
        self.data_root = data_root
        self.account_dir = account_dir
        self._allowed = allowed_capability_ids  # 组织白名单（§3.11 三层交集）

    def enabled_ids(self) -> list[str]:
        """账号启用单源本地缓存（§3.11.1；云端真源经启停端点刷新）。"""
        with contextlib.closing(sqlite3.connect(
                self.account_dir / "platform.db")) as conn:
            row = conn.execute(
                "SELECT payload_json FROM system_preference_cache WHERE account_id=?",
                (self.account_dir.name,)).fetchone()
        if row is None:
            return []
        try:
            payload = json.loads(str(row[0]))
            capability = payload.get("capability")
        except json.JSONDecodeError:
            return []
        enabled = capability.get("enabled_capability_ids", []) \
            if isinstance(capability, dict) else []
        return enabled if isinstance(enabled, list) else []

    def installed_dirs(self, kind: str) -> dict[str, Path]:
        """物理安装面（设备级＋账号级同 ID 时设备级在前，§3.1.1/§3.9）。"""
        marker = "SKILL.md" if kind == "skill" else "connector.json"
        subdir = "skills" if kind == "skill" else "connectors"
        found: dict[str, Path] = {}
        for base in (self.data_root, self.account_dir):
            root = base / "capabilities" / subdir
            if root.is_dir():
                for entry in sorted(root.iterdir()):
                    if entry.is_dir() and (entry / marker).is_file():
                        found.setdefault(entry.name, entry)
        return found

    def installed_capability(self, capability_id: str) -> tuple[str, Path] | None:
        """能力安装实体（装配前校验/启用面共用）；未安装返回 None。"""
        for kind in ("skill", "connector"):
            directory = self.installed_dirs(kind).get(capability_id)
            if directory is not None:
                return kind, directory
        return None

    def build(self) -> list[Path]:
        """交集视图（未启用/未安装/策略外不进 skill_paths；不抛错）。"""
        installed = self.installed_dirs("skill")
        return [directory for cid, directory in installed.items()
                if cid in self.enabled_ids()
                and (self._allowed is None or cid in self._allowed)]

    def build_or_raise(self) -> list[Path]:
        """装配前校验（§3.2.1/US-CLI-39）：启用未安装 → CAPABILITY_NOT_INSTALLED。

        不回退云端代理执行——整轮装配拒绝（含其余已装项也不输出）。
        """
        installed = {**self.installed_dirs("skill"), **self.installed_dirs("connector")}
        missing = [cid for cid in self.enabled_ids()
                   if cid not in installed
                   and (self._allowed is None or cid in self._allowed)]
        if missing:
            raise AssemblyError(
                CAPABILITY_NOT_INSTALLED,
                f"启用清单含未安装能力（不回退云端代理执行）：{','.join(missing)}")
        return self.build()

    def connector_dirs(self) -> list[Path]:
        """连接器交集（启用∩安装∩策略）逐能力目录（§3.2.2）。"""
        installed = self.installed_dirs("connector")
        return [directory for cid, directory in installed.items()
                if cid in self.enabled_ids()
                and (self._allowed is None or cid in self._allowed)]


class RuntimeAssembly:
    """运行时增量装配（§3.2.1/§3.18 D11）：变更下一轮生效。

    技能经官方 add_skill 注入 default＋各既有分区并维护 skill_paths 活列表；
    连接器经 ConnectorRuntime 重建 default_mcps 活列表并对既有工作区增删。
    停用/卸载对称撤销；失败逐项上报，不静默。
    """

    def __init__(self, assembly: AssemblyInput, *, user_id: str, basedir: Path,
                 skill_paths: list[str], connectors: ConnectorRuntime,
                 manager: LocalWorkspaceManager | None = None) -> None:
        self.assembly = assembly
        self.user_id = user_id
        self.basedir = basedir
        self.skill_paths = skill_paths
        self.connectors = connectors
        self.manager = manager

    def bind_manager(self, manager: LocalWorkspaceManager) -> None:
        self.manager = manager  # 活列表须先交给管理器构造，建成后回绑
        self.connectors.bind_manager(manager)

    async def workspaces(self) -> list[LocalWorkspace]:
        if self.manager is None:
            return []
        return [await self.manager.get_workspace(self.user_id, agent_id, "")
                for agent_id in existing_agent_ids(self.basedir)]

    async def apply_enabled(self, capability_id: str) -> dict[str, object]:
        found = self.assembly.installed_capability(capability_id)
        if found is None:
            return {"applied": [], "errors": [{"capability_id": capability_id,
                                               "message": "缺安装实体，无法装配"}]}
        kind, directory = found
        if kind != "skill":
            return {"applied": [], "errors": [], "connectors": await self._sync_connectors()}
        path = str(directory)
        if path not in self.skill_paths:
            self.skill_paths.append(path)
        applied: list[str] = []
        for workspace in await self.workspaces():
            for partition in _partitions(Path(workspace.workdir)):
                await workspace.add_skill(path, agent_id=partition or None)
                applied.append(f"{Path(workspace.workdir).name}:{partition or 'default'}")
        return {"applied": applied, "errors": []}

    async def apply_disabled(self, capability_id: str) -> dict[str, object]:
        found = self.assembly.installed_capability(capability_id)
        if found is not None and found[0] == "skill":
            directory = found[1]
            with contextlib.suppress(ValueError):
                self.skill_paths.remove(str(directory))
            revoked: list[str] = []
            for workspace in await self.workspaces():
                revoked.extend(await _revoke_in(workspace, directory))
            return {"revoked": revoked, "errors": []}
        return {"revoked": [], "errors": [], "connectors": await self._sync_connectors()}

    async def _sync_connectors(self) -> dict[str, object]:
        try:
            specs = load_specs(self.assembly.connector_dirs())
        except ConnectorError as exc:  # 坏清单不阻断技能装配，如实上报
            return {"applied": [], "removed": [], "errors": [
                {"capability_id": "", "message": f"{exc.code}: {exc.message}"}]}
        return await self.connectors.apply(specs)


def _enabled_of(payload: dict[str, object]) -> list[str]:
    raw = payload.get("enabled_capability_ids", [])
    return [str(item) for item in raw] if isinstance(raw, list) else []


def drop_cached_enabled(account_dir: Path, capability_id: str) -> bool:
    """本地启用缓存收敛（删失效 ID）；返回是否变更。"""
    with contextlib.closing(sqlite3.connect(account_dir / "platform.db")) as conn:
        row = conn.execute(
            "SELECT payload_json FROM system_preference_cache WHERE account_id=?",
            (account_dir.name,)).fetchone()
        if row is None:
            return False
        try:
            payload = json.loads(str(row[0]))
        except json.JSONDecodeError:
            return False
        capability = payload.get("capability")
        enabled = capability.get("enabled_capability_ids") \
            if isinstance(capability, dict) else None
        if not isinstance(enabled, list) or capability_id not in enabled:
            return False
        capability["enabled_capability_ids"] = [x for x in enabled if x != capability_id]
        with conn:
            conn.execute(
                "UPDATE system_preference_cache SET payload_json=? WHERE account_id=?",
                (json.dumps(payload), account_dir.name))
    return True


def write_preference_cache(account_dir: Path, cloud_result: dict[str, object]) -> None:
    """云端保存成功后事务外刷新本地缓存（§3.11.1 契约）。"""
    with contextlib.closing(sqlite3.connect(
            account_dir / "platform.db")) as conn:
        row = conn.execute(
            "SELECT payload_json FROM system_preference_cache"
            " WHERE account_id=?", (account_dir.name,)).fetchone()
        payload = json.loads(str(row[0])) if row else {"model": {}}
        version = cloud_result.get("pref_version", 0)
        payload["capability"] = {
            "pref_version": version,
            "enabled_capability_ids": _enabled_of(cloud_result)}
        with conn:
            conn.execute(
                "INSERT OR REPLACE INTO system_preference_cache"
                " (account_id, payload_json, pref_version, fetched_at)"
                " VALUES (?, ?, ?, datetime('now'))",
                (account_dir.name, json.dumps(payload),
                 (version if isinstance(version, int) else 0) + 1000))


def _pref_http(server_url: str, method: str, path: str, token: str,
               payload: dict[str, object] | None = None) -> dict[str, object] | None:
    """云端偏好/组织请求（404→None，其余非 200 抛 OSError）；令牌归一 Bearer 前缀。"""
    import httpx

    auth = token if " " in token else f"Bearer {token}"
    response = httpx.request(method, f"{server_url}{path}",
                             headers={"Authorization": auth}, json=payload,
                             trust_env=False, timeout=10)
    if response.status_code == 404:
        return None
    if response.status_code != 200:
        raise OSError(f"云端请求失败：{path} {response.status_code}")
    return dict(response.json())


def pref_defaults(server_url: str) -> tuple[PrefGet, PrefPut, OrgFetch]:
    """云端偏好读写与组织核验默认通道（令牌归一 Bearer；未登录/404 按失败处理）。"""
    def get(token: str) -> dict[str, object]:
        data = _pref_http(server_url, "GET", "/api/v1/me/capability-preferences", token)
        if data is None:
            raise OSError("云端偏好读取失败：404")
        return data

    def put(token: str, payload: dict[str, object]) -> dict[str, object]:
        data = _pref_http(server_url, "PUT", "/api/v1/me/capability-preferences",
                          token, payload)
        if data is None:
            raise OSError("云端偏好写入失败：404")
        return data

    def org(token: str) -> dict[str, object] | None:
        return _pref_http(server_url, "GET", "/api/v1/me/organization", token)

    return get, put, org


def build_enable_disable_router(assembly: AssemblyInput, *,
                                pref_get: PrefGet | None = None,
                                pref_put: PrefPut | None = None,
                                org_fetch: OrgFetch | None = None,
                                runtime: RuntimeAssembly | None = None) -> APIRouter:
    """启停端点（§3.18：写云端单源＋本地缓存；装配变化下一轮生效）。"""
    router = APIRouter()

    def _sync(token: str, capability_id: str, enable: bool) -> dict[str, object]:
        try:
            enabled = _enabled_of(pref_get(token)) if pref_get else []
            if enable:
                if org_fetch is not None:  # BV-4 内核层：策略外启用拒绝
                    org = org_fetch(token)
                    organization = (org or {}).get("organization")
                    if isinstance(organization, dict) \
                            and organization.get("status") == "active":
                        allowed = (org or {}).get("allowed_capability_ids")
                        if isinstance(allowed, list) and capability_id not in allowed:
                            raise AssemblyError(
                                CAPABILITY_POLICY_DENIED,
                                f"组织策略外能力启用被拒：{capability_id}")
                if capability_id not in enabled:
                    enabled.append(capability_id)
            elif capability_id in enabled:
                enabled.remove(capability_id)
            result = pref_put(token, {
                "enabled_capability_ids": enabled}) if pref_put else {
                "pref_version": 1, "enabled_capability_ids": enabled}
        except AssemblyError:
            raise
        except (OSError, ValueError) as exc:
            raise AssemblyError(
                PREFERENCE_SYNC_FAILED, f"启停写云端单源失败：{exc}") from exc
        # 读取时按未安装/已失效收敛（§3.18 D11；仅本地缓存，不回写云端——其他设备不受影响）
        installed = assembly.installed_dirs("skill") | assembly.installed_dirs("connector")
        kept = [cid for cid in _enabled_of(result) if cid in installed]
        dropped = [cid for cid in _enabled_of(result) if cid not in kept]
        converged = {**result, "enabled_capability_ids": kept,
                     "converged_invalid_ids": dropped}
        write_preference_cache(assembly.account_dir, converged)
        return converged

    async def _handle(capability_id: str, request: Request,
                      enable: bool) -> dict[str, object]:
        token = request.headers.get("x-uwork-cloud-token", "")
        if enable and assembly.installed_capability(capability_id) is None:
            # US-CLI-37：启用失败给具体原因（缺安装实体；缺凭证不算未安装）
            raise HTTPException(
                status_code=404,
                detail={"code": CAPABILITY_NOT_INSTALLED,
                        "message": f"启用须先安装（缺安装实体）：{capability_id}"})
        try:
            result = _sync(token, capability_id, enable)
        except AssemblyError as exc:
            status = {CAPABILITY_POLICY_DENIED: 403,
                      PREFERENCE_SYNC_FAILED: 503}.get(exc.code, 422)
            raise HTTPException(
                status_code=status,
                detail={"code": exc.code, "message": exc.message}) from exc
        summary: dict[str, object] = {}
        if runtime is not None:
            summary = await (runtime.apply_enabled(capability_id) if enable
                             else runtime.apply_disabled(capability_id))
        return {"capability_id": capability_id, "enabled": enable,
                "enabled_capability_ids": result.get("enabled_capability_ids", []),
                "pref_version": result.get("pref_version", 0),
                "converged_invalid_ids": result.get("converged_invalid_ids", []),
                "assembly": summary,
                "effective": "next_round"}  # §3.2.1：下一轮生效

    @router.post("/v1/capabilities/{capability_id}/enable")
    async def enable_capability(
        capability_id: str, request: Request) -> dict[str, object]:
        return await _handle(capability_id, request, True)

    @router.post("/v1/capabilities/{capability_id}/disable")
    async def disable_capability(
        capability_id: str, request: Request) -> dict[str, object]:
        return await _handle(capability_id, request, False)

    return router