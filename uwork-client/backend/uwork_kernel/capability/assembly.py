"""启停与连接器同步（US-CLI-37/39/41；§3.2.1/§3.2.2/§3.11.1/§3.18）。

技能面无装配与撤销动作：启停只写本机启停真源（``business_capability_state``，无行＝启用），
技能下一轮按自持技能目录的有效集生效（§3.2.1）。连接器面保留公开同步（§3.2.2）。
变更经账号级锁串行（M2）。
"""

from __future__ import annotations

from pathlib import Path

from agentscope.app.workspace_manager import LocalWorkspaceManager

from uwork_kernel.capability.org import OrgFetch
from uwork_kernel.capability.state import CapabilityStateStore
from uwork_kernel.connector.directory import ConnectorError, load_specs
from uwork_kernel.connector.runtime import ConnectorRuntime
from uwork_kernel.platform.errors import CodeMessageError

CAPABILITY_NOT_INSTALLED = "CAPABILITY_NOT_INSTALLED"      # §4.10 复用
CAPABILITY_POLICY_DENIED = "CAPABILITY_POLICY_DENIED"      # §3.11.1 复用


class AssemblyError(CodeMessageError):
    """装配域产品错误（code 为登记错误码）。"""


class AssemblyInput:
    """安装面与有效集输入（本机启停真源 ∩ 物理安装 ∩ 组织策略）。"""

    def __init__(self, data_root: Path, account_dir: Path, *,
                 state: CapabilityStateStore | None = None) -> None:
        self.data_root = data_root
        self.account_dir = account_dir
        self.state = state or CapabilityStateStore(account_dir / "platform.db")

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
        """能力安装实体（启用面校验共用）；未安装返回 None。"""
        for kind in ("skill", "plugin", "connector"):
            directory = self.installed_dirs(kind).get(capability_id)
            if directory is not None:
                return kind, directory
        return None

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
    *,
    kind: str | None,
) -> dict[str, object]:
    """写定后按需同步连接器；技能下一轮按自持目录有效集生效（§3.2.1）。"""
    if runtime is not None and kind != "skill":
        await runtime.apply_connectors()
    return {
        "capability_id": capability_id,
        "enabled": enable,
        "effective": "next_round",
    }
