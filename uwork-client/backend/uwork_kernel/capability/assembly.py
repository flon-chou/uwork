"""启停与装配（US-CLI-37/39/41；§3.2.1/§3.11.1/§3.18）。

装配输入＝本机启停真源（``business_capability_state``，无行＝启用）∩ 物理安装 ∩ 组织策略；
变更经账号级锁串行（M2）。

边界（2026-12-09 ``.seed`` 探针判定「残留可达」）：本模块**不做装配侧撤销**、不碰
``skills/.seed``、不私删官方目录；新轮过滤只保证「不把停用项传入 skill_paths/default_mcps」。
**不得据此宣称「停用即不可装配/不可调用」**——新 agent 分区仍会从官方种子复活停用技能。
"""

from __future__ import annotations

import contextlib
from pathlib import Path

from agentscope.app.workspace_manager import LocalWorkspaceManager
from agentscope.skill import LocalSkillLoader
from agentscope.workspace import LocalWorkspace

from uwork_kernel.capability.org import OrgFetch
from uwork_kernel.capability.state import CapabilityStateStore
from uwork_kernel.connector.directory import (
    ConnectorError,
    existing_agent_ids,
    load_specs,
)
from uwork_kernel.connector.runtime import ConnectorRuntime
from uwork_kernel.platform.errors import CodeMessageError

CAPABILITY_NOT_INSTALLED = "CAPABILITY_NOT_INSTALLED"      # §4.10 复用
CAPABILITY_POLICY_DENIED = "CAPABILITY_POLICY_DENIED"      # §3.11.1 复用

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
    """装配输入构造（本机启停真源 ∩ 物理安装 ∩ 组织策略 → 逐能力目录）。"""

    def __init__(self, data_root: Path, account_dir: Path, *,
                 allowed_capability_ids: set[str] | None = None,
                 state: CapabilityStateStore | None = None) -> None:
        self.data_root = data_root
        self.account_dir = account_dir
        self._allowed = allowed_capability_ids  # 组织白名单（§3.11 三层交集）
        self.state = state or CapabilityStateStore(account_dir / "platform.db")

    def installed_ids(self) -> set[str]:
        """物理安装面全部能力 ID（三类目录）。"""
        return {cid for kind in ("skill", "plugin", "connector")
                for cid in self.installed_dirs(kind)}

    def enabled_ids(self) -> list[str]:
        """有效集＝已安装 ∩ 未显式停用（无行＝未初始化＝启用；§3.11.1）。"""
        disabled = self.state.disabled_ids()
        return sorted(cid for cid in self.installed_ids() if cid not in disabled)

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

    def _effective(self, kind: str) -> list[Path]:
        disabled = self.state.disabled_ids()
        return [directory for cid, directory in self.installed_dirs(kind).items()
                if cid not in disabled
                and (self._allowed is None or cid in self._allowed)]

    def build(self) -> list[Path]:
        """技能有效集逐能力目录（停用/未安装/策略外都不进 skill_paths）。"""
        return self._effective("skill")

    def connector_dirs(self) -> list[Path]:
        """连接器有效集逐能力目录（§3.2.2）。"""
        return self._effective("connector")

    def initialize_installed(self) -> int:
        """首次发现幂等初始化（无行才插 enabled=1；不覆盖既有停用）。"""
        return self.state.initialize_many(sorted(self.installed_ids()))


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


def set_enabled_local(
    assembly: AssemblyInput,
    capability_id: str,
    enable: bool,
    *,
    org_fetch: OrgFetch | None = None,
    token: str = "",
) -> dict[str, object]:
    """启停写本机真源（§3.11.1）；组织策略只读校验，策略外启用拒绝（BV-4）。

    单事务写 ``business_capability_state``，不做「读全集合→改→写全集合」。
    """
    if enable and org_fetch is not None:
        try:
            org = org_fetch(token)
        except (OSError, ValueError) as exc:
            raise AssemblyError(
                CAPABILITY_POLICY_DENIED, f"组织策略读取失败，启用被拒：{exc}") from exc
        organization = (org or {}).get("organization")
        if isinstance(organization, dict) and organization.get("status") == "active":
            allowed = (org or {}).get("allowed_capability_ids")
            if isinstance(allowed, list) and capability_id not in allowed:
                raise AssemblyError(
                    CAPABILITY_POLICY_DENIED, f"组织策略外能力启用被拒：{capability_id}"
                )
    assembly.state.set_enabled(capability_id, enable)
    return {"capability_id": capability_id, "enabled": enable}


async def apply_enable_disable(
    runtime: RuntimeAssembly | None,
    capability_id: str,
    enable: bool,
) -> dict[str, object]:
    """写定后按需增量装配；§3.2.1 下一轮生效（不做装配侧撤销，见模块头边界）。"""
    summary: dict[str, object] = {}
    if runtime is not None:
        apply = runtime.apply_enabled if enable else runtime.apply_disabled
        summary = await apply(capability_id)
    return {
        "capability_id": capability_id,
        "enabled": enable,
        "assembly": summary,
        "effective": "next_round",
    }
