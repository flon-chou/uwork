"""启停与装配（T-b04；US-CLI-37/39/41；§3.2.1/§3.11.1/§3.18；2026-12-02 D11/M1/M2）。

装配输入＝账号启用单源（云端真源经启停端点刷新）∩ 物理安装 ∩ 组织策略；安装/启用/
停用/卸载经官方公开 add_skill/remove_skill/add_mcp/移除 MCP 对既有工作区增量维护，
兑现「下一轮生效」。变更经账号级锁串行（M2）；卸载后按事前元数据强制撤销（M1）。
种子模板 ``skills/.seed`` 无公开移除面（不私改官方存储），边界如实披露。
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import sqlite3
from pathlib import Path

from agentscope.app.workspace_manager import LocalWorkspaceManager
from agentscope.skill import LocalSkillLoader
from agentscope.workspace import LocalWorkspace
from fastapi import APIRouter, HTTPException, Request

from uwork_kernel.capability_prefs import (
    OrgFetch,
    PrefGet,
    PrefPut,
    enabled_of,
    write_preference_cache,
)
from uwork_kernel.connector_directory import (
    ConnectorError,
    existing_agent_ids,
    load_specs,
)
from uwork_kernel.connector_runtime import ConnectorRuntime
from uwork_kernel.errors import CodeMessageError

CAPABILITY_NOT_INSTALLED = "CAPABILITY_NOT_INSTALLED"      # §4.10 复用
CAPABILITY_POLICY_DENIED = "CAPABILITY_POLICY_DENIED"      # §3.11.1 复用
PREFERENCE_SYNC_FAILED = "PREFERENCE_SYNC_FAILED"          # §3.11.1（T-b04 登记）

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


async def _revoke_named_in(workspace: LocalWorkspace, name: str) -> list[str]:
    """按技能名经公开 remove_skill 逐分区撤销（default＋各 agent）。"""
    revoked: list[str] = []
    for partition in _partitions(Path(workspace.workdir)):
        skills = await workspace.list_skills(agent_id=partition or None)
        if any(skill.name == name for skill in skills):
            await workspace.remove_skill(name, agent_id=partition or None)
            revoked.append(f"{Path(workspace.workdir).name}:{partition or 'default'}")
    return revoked


async def _revoke_in(workspace: LocalWorkspace, capability_dir: Path) -> list[str]:
    """经公开 remove_skill 逐分区撤销（default＋各 agent；启用/停用面实体仍在时使用）。"""
    name = await skill_name_of(capability_dir)
    if name is None:
        return []
    return await _revoke_named_in(workspace, name)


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
        subdir, marker = {
            "skill": ("skills", "SKILL.md"),
            "plugin": ("plugins", "plugin.json"),
            "connector": ("connectors", "connector.json"),
        }[kind]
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
        for kind in ("skill", "plugin", "connector"):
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
        installed = {cid for kind in ("skill", "plugin", "connector")
                     for cid in self.installed_dirs(kind)}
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
    """运行时增量装配（§3.2.1/§3.18 D11）：技能经 add_skill/remove_skill 维护各分区，
    连接器经 ConnectorRuntime 维护 default_mcps；变更下一轮生效，失败逐项上报。"""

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

    async def apply_disabled(
            self, capability_id: str, *, kind: str | None = None,
            directory: str | Path | None = None,
            skill_name: str | None = None) -> dict[str, object]:
        """停用/卸载撤销（M1）：卸载后按事前元数据强制撤销；技能名未知如实报错（可重试）。"""
        if kind is None or directory is None:
            found = self.assembly.installed_capability(capability_id)
            kind, directory = (found or (None, None))
        if kind != "skill" or directory is None:
            return {"revoked": [], "errors": [], "connectors": await self._sync_connectors()}
        path = str(directory)
        with contextlib.suppress(ValueError):
            self.skill_paths.remove(path)
        name = skill_name or (
            await skill_name_of(Path(path)) if Path(path).is_dir() else None)
        if name is None:
            return {"revoked": [], "errors": [{
                "capability_id": capability_id,
                "message": "技能名未知，无法撤销已装配副本（请重试卸载）"}]}
        revoked: list[str] = []
        for workspace in await self.workspaces():
            revoked.extend(await _revoke_named_in(workspace, name))
        return {"revoked": revoked, "errors": []}

    async def _sync_connectors(self) -> dict[str, object]:
        try:
            specs = load_specs(self.assembly.connector_dirs())
        except ConnectorError as exc:  # 坏清单不阻断技能装配，如实上报
            return {"applied": [], "removed": [], "errors": [
                {"capability_id": "", "message": f"{exc.code}: {exc.message}"}]}
        return await self.connectors.apply(specs)


def build_enable_disable_router(assembly: AssemblyInput, *,
                                pref_get: PrefGet | None = None,
                                pref_put: PrefPut | None = None,
                                org_fetch: OrgFetch | None = None,
                                runtime: RuntimeAssembly | None = None,
                                mutation_lock: asyncio.Lock | None = None) -> APIRouter:
    """启停端点（§3.18：写云端单源＋本地缓存）；M2：与安装/卸载共享变更锁，锁内复核再装配。"""
    router = APIRouter()
    lock = mutation_lock if mutation_lock is not None else asyncio.Lock()

    def _sync(token: str, capability_id: str, enable: bool) -> dict[str, object]:
        try:
            enabled = enabled_of(pref_get(token)) if pref_get else []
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
        installed = {cid for kind in ("skill", "plugin", "connector")
                     for cid in assembly.installed_dirs(kind)}
        kept = [cid for cid in enabled_of(result) if cid in installed]
        dropped = [cid for cid in enabled_of(result) if cid not in kept]
        converged = {**result, "enabled_capability_ids": kept,
                     "converged_invalid_ids": dropped}
        write_preference_cache(assembly.account_dir, converged)
        return converged

    async def _handle(capability_id: str, request: Request,
                      enable: bool) -> dict[str, object]:
        token = request.headers.get("x-uwork-cloud-token", "")
        # M2：账号级变更锁——安装/启停/卸载串行；锁内复核启用集合与安装实体后装配
        async with lock:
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