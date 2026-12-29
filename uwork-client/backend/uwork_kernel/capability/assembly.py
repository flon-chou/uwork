"""启停与连接器同步（US-CLI-37/39/41；§3.2.1/§3.2.2/§3.11.1/§3.18）。

技能面无装配与撤销动作：启停只写本机启停真源（``business_capability_state``，无行＝启用），
技能下一轮按自持技能目录的有效集生效（§3.2.1）。连接器面保留公开同步（§3.2.2）。
变更经账号级锁串行（M2）。
"""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

from agentscope.app.workspace_manager import LocalWorkspaceManager

from uwork_kernel.capability.org import OrgFetch, org_space_denied_reason
from uwork_kernel.capability.plugin_manifest import (
    PluginManifestError,
    discover_components,
)
from uwork_kernel.capability.state import CapabilityStateStore
from uwork_kernel.connector.directory import ConnectorError, load_specs
from uwork_kernel.connector.runtime import ConnectorRuntime
from uwork_kernel.platform.errors import CodeMessageError
from uwork_kernel.space.crud import SpaceCrudManager

CAPABILITY_NOT_INSTALLED = "CAPABILITY_NOT_INSTALLED"      # §4.10 复用
CAPABILITY_POLICY_DENIED = "CAPABILITY_POLICY_DENIED"      # §3.11.1 复用


class AssemblyError(CodeMessageError):
    """装配域产品错误（code 为登记错误码）。"""


class AssemblyInput:
    """安装面与有效集输入（本机启停真源 ∩ 物理安装 ∩ 组织策略）。"""

    def __init__(self, data_root: Path, account_dir: Path, *,
                 state: CapabilityStateStore | None = None,
                 space_id: str | None = None) -> None:
        self.data_root = data_root
        self.account_dir = account_dir
        self.state = state or CapabilityStateStore(account_dir / "platform.db")
        self.space_id = space_id

    def space_owner(self, space_id: str | None = None) -> tuple[str, str] | None:
        """空间归属 (owner_type, owner_id)；空间域 business_space 唯一真源。"""
        sid = space_id if space_id is not None else self.space_id
        if not sid or not (self.account_dir / "platform.db").is_file():
            return None
        try:
            return SpaceCrudManager(self.account_dir).space_owner(sid)
        except sqlite3.Error:
            return None

    def org_space_owner(self, space_id: str | None = None) -> tuple[str, str] | None:
        """组织空间上下文：空间归属 organization 时返回 (owner_type, owner_id)。"""
        owner = self.space_owner(space_id)
        if owner is not None and owner[0] == "organization":
            return owner
        return None

    def installed_ids(self) -> set[str]:
        """物理安装面全部能力 ID（三类目录）。"""
        return {cid for kind in ("skill", "plugin", "connector")
                for cid in self.installed_dirs(kind)}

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
        """能力安装实体（启用面校验共用）；支持插件绑定组件身份键。"""
        for kind in ("skill", "plugin", "connector"):
            directory = self.installed_dirs(kind).get(capability_id)
            if directory is not None:
                return kind, directory
        return self._binding_capability(capability_id)

    def _binding_capability(self, capability_id: str) -> tuple[str, Path] | None:
        """插件绑定组件身份键 plugin:<plugin_id>:<component_path>（DEC-3）。"""
        if not capability_id.startswith("plugin:"):
            return None
        plugin_id, sep, component_path = capability_id[len("plugin:"):].partition(":")
        if not sep or not plugin_id or not component_path:
            return None
        directory = self.installed_dirs("plugin").get(plugin_id)
        if directory is None:
            return None
        try:
            declared = {decl.path for decl in discover_components(directory)}
        except (PluginManifestError, OSError):
            return None
        if component_path not in declared:
            return None
        return "binding", directory

    def connector_dirs(self) -> list[Path]:
        """连接器有效集逐能力目录（未停用；组织策略经引用目录单点解析，§3.2.2）。"""
        disabled = self.state.disabled_ids()
        return [directory for cid, directory in self.installed_dirs("connector").items()
                if cid not in disabled]

    def initialize_installed(self) -> int:
        """首次发现幂等初始化（无行才插 enabled=1；不覆盖既有停用）。"""
        return self.state.initialize_many(sorted(self.installed_ids()))


class RuntimeAssembly:
    """连接器运行时同步（§3.2.2）；技能面已无装配与撤销动作。"""

    def __init__(self, assembly: AssemblyInput, *, user_id: str, basedir: Path,
                 connectors: ConnectorRuntime,
                 manager: LocalWorkspaceManager | None = None) -> None:
        self.assembly = assembly
        self.user_id = user_id
        self.basedir = basedir
        self.connectors = connectors
        self.manager = manager

    def bind_manager(self, manager: LocalWorkspaceManager) -> None:
        self.manager = manager  # 活列表须先交给管理器构造，建成后回绑
        self.connectors.bind_manager(manager)

    async def apply_connectors(self) -> dict[str, object]:
        """按连接器有效集同步既有工作区与默认面；坏清单不阻断，如实上报。"""
        try:
            specs = load_specs(self.assembly.connector_dirs())
        except ConnectorError as exc:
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
    space_id: str | None = None,
) -> dict[str, object]:
    """启停写本机真源（§3.11.1）；组织空间启用门（§3.12.3 DEC-4）。

    仅当空间上下文归属组织空间时校验组织批准（fail-closed）；个人空间/无空间上下文
    不校验治理类组织策略（个人创建/启用自由）。单事务写状态表。
    """
    if enable:
        org_owner = assembly.org_space_owner(space_id)
        if org_owner is not None:
            if org_fetch is None:
                raise AssemblyError(CAPABILITY_POLICY_DENIED, "组织策略不可用，启用被拒")
            try:
                policy = org_fetch(token)
            except (OSError, ValueError) as exc:
                raise AssemblyError(
                    CAPABILITY_POLICY_DENIED, f"组织策略读取失败，启用被拒：{exc}"
                ) from exc
            denied = org_space_denied_reason(
                policy, capability_id=capability_id, org_id=org_owner[1],
                is_custom=_is_custom_capability(assembly, capability_id),
            )
            if denied is not None:
                raise AssemblyError(
                    CAPABILITY_POLICY_DENIED, f"组织空间启用被拒：{denied}"
                )
    assembly.state.set_enabled(capability_id, enable)
    return {"capability_id": capability_id, "enabled": enable}


def _install_row_info(
    assembly: AssemblyInput, capability_id: str,
) -> tuple[str, str, list[object]] | None:
    for base, scope in ((assembly.data_root, "device"), (assembly.account_dir, "account")):
        db = base / "install.db" if scope == "device" else base / "platform.db"
        if not db.is_file():
            continue
        try:
            with sqlite3.connect(db) as conn:
                row = conn.execute(
                    "SELECT origin, origin_ref, references_json FROM"
                    " business_capability_install WHERE scope=? AND capability_id=?"
                    " AND status!='uninstalled' AND deleted_at IS NULL",
                    (scope, capability_id)).fetchone()
        except sqlite3.Error:
            continue
        if row is None:
            continue
        try:
            raw_refs: object = json.loads(str(row[2]))
        except ValueError:
            raw_refs = []
        refs: list[object] = raw_refs if isinstance(raw_refs, list) else []
        return str(row[0]), str(row[1] or ""), refs
    return None


def _is_custom_capability(assembly: AssemblyInput, capability_id: str) -> bool:
    """自定义能力或由自定义插件提取的组件（组织空间 custom_capability_disabled 判据）。"""
    info = _install_row_info(assembly, capability_id)
    if info is None:
        return False
    origin, origin_ref, refs = info
    if origin == "custom":
        return True
    if origin != "plugin_component":
        return False
    parents: list[str] = []
    for ref in refs:
        if isinstance(ref, dict) and ref.get("kind") == "plugin":
            ref_id = ref.get("ref_id")
            if isinstance(ref_id, str):
                parents.append(ref_id)
    if not parents and origin_ref.startswith("plugin:"):
        parents = [origin_ref.split(":", 1)[1]]
    for parent_id in parents:
        parent = _install_row_info(assembly, parent_id)
        if parent is not None and parent[0] == "custom":
            return True
    return False


async def apply_enable_disable(
    runtime: RuntimeAssembly | None,
    capability_id: str,
    enable: bool,
    *,
    kind: str | None,
) -> dict[str, object]:
    """写定后按需同步连接器；技能与插件绑定组件下一轮生效（§3.2.1/§3.20.7）。"""
    if runtime is not None and kind not in ("skill", "binding"):
        await runtime.apply_connectors()
    return {
        "capability_id": capability_id,
        "enabled": enable,
        "effective": "next_round",
    }
