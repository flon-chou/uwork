"""本机能力引用目录与发送校验：只读安装事实，不改变启停或执行工具。"""

from __future__ import annotations

import asyncio
import hashlib
import json
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from uwork_kernel.capability.assembly import AssemblyInput
from uwork_kernel.capability.builtin_skills import (
    BuiltinSkillSource,
    builtin_content_digest,
    builtin_skill_sources,
)
from uwork_kernel.capability.installed import list_installed_view, skill_meta
from uwork_kernel.capability.org import (
    OrgFetch,
    builtin_skill_denied_reason,
    org_space_denied_reason,
)
from uwork_kernel.capability.plugin_manifest import (
    EXTRACTED_KINDS,
    PluginManifestError,
    component_capability_id,
    discover_components,
)
from uwork_kernel.connector.directory import ConnectorDirectory, ConnectorError, SecretFetch
from uwork_kernel.connector.secrets import missing_key_refs
from uwork_kernel.installer.core import CapabilityInstaller
from uwork_kernel.installer.guard import satisfies_range
from uwork_kernel.platform.errors import CodeMessageError
from uwork_kernel.session.contract import CapabilityPart, ContentPart, TextPart

KINDS = {
    "skill": ("skills", "SKILL.md"),
    "plugin": ("plugins", "plugin.json"),
    "connector": ("connectors", "connector.json"),
}


class ReferenceError(CodeMessageError):
    """仅拒绝本次引用的产品错误，不阻断内核启动。"""


def validate_parts(text: str, parts: list[ContentPart] | None) -> None:
    if parts is None:
        return
    ids = [p.capability_id for p in parts if isinstance(p, CapabilityPart)]
    if (
        not text.strip()
        or text != "".join(p.text for p in parts if isinstance(p, TextPart))
        or len(ids) != len(set(ids))
    ):
        raise ReferenceError("CAPABILITY_REFERENCE_INVALID", "正文与能力引用不一致或重复")


@dataclass
class InstalledReference:
    capability_id: str
    kind: str
    directory: Path
    view: dict[str, Any]
    digest: str
    archive_sha256: str = ""
    components: list[str] = field(default_factory=list)


class ReferenceDirectory:
    """设备优先、账号补齐；同一解析结果供目录、send/edit 与实例装配使用。

    启停来自本机状态表（§3.11.1）；停用项在响应层隐藏（不进 ``found``），
    显式引用停用项时由 ``require`` 以 ``CAPABILITY_REFERENCE_UNAVAILABLE`` 拒。
    """

    def __init__(
        self,
        assembly: AssemblyInput,
        *,
        org_fetch: OrgFetch,
        token: Callable[[], str],
        secrets: SecretFetch,
        stdio_injectable: bool,
    ) -> None:
        self.assembly = assembly
        self.org_fetch, self.token = org_fetch, token
        self.secrets, self.stdio_injectable = secrets, stdio_injectable
        self.policy_excluded: set[str] = set()
        self.disabled: set[str] = set()

    async def load_policy(self) -> dict[str, Any]:
        """组织策略读取（fail-closed：读取失败与空策略不同，按引用目录不可用拒）。"""
        try:
            organization = await asyncio.to_thread(self.org_fetch, self.token())
        except (OSError, ValueError) as exc:
            raise ReferenceError(
                "CAPABILITY_REFERENCE_UNAVAILABLE", "组织策略读取失败，请稍后重试"
            ) from exc
        return organization or {}

    async def read(self, *, space_id: str | None = None) -> dict[str, InstalledReference]:
        """目录失败与空目录不同；不在读面启动 MCP 或获取业务结果。"""
        return self.resolve(await self.load_policy(), space_id=space_id)

    async def usable_plugins(self, *, space_id: str | None = None) -> set[str]:
        """当前空间上下文可用插件集（唯一解析点派生；插件绑定组件加载共用门）。"""
        policy: dict[str, Any] = {}
        if self.assembly.org_space_owner(space_id) is not None:
            policy = await self.load_policy()
        return usable_plugin_ids(self.resolve(policy, space_id=space_id))

    def builtin_skills(
        self, policy: dict[str, Any], *, space_id: str | None = None,
        sources: list[BuiltinSkillSource] | None = None,
    ) -> list[BuiltinSkillSource]:
        """内置技能有效集（§3.12.4）：非组织空间全量；组织空间按组织批准过滤。"""
        candidates = builtin_skill_sources() if sources is None else sources
        org_space = self.assembly.org_space_owner(space_id)
        if org_space is None:
            return candidates
        return [
            source
            for source in candidates
            if builtin_skill_denied_reason(
                policy, capability_id=source.capability_id, org_id=org_space[1]
            ) is None
        ]

    def resolve(self, policy: dict[str, Any], *,
                space_id: str | None = None,
                builtin_sources: list[BuiltinSkillSource] | None = None,
                ) -> dict[str, InstalledReference]:
        self.disabled = self.assembly.state.disabled_ids()
        self.policy_excluded = set()
        org_space = self.assembly.org_space_owner(space_id)
        sources = builtin_skill_sources() if builtin_sources is None else builtin_sources
        if org_space is not None:
            for source in sources:
                if builtin_skill_denied_reason(
                    policy, capability_id=source.capability_id, org_id=org_space[1]
                ) is not None:
                    self.policy_excluded.add(source.capability_id)
        rows_by_scope: list[tuple[Path, dict[str, Any]]] = []
        origins: dict[str, str] = {}
        for scope, base in (
            ("device", self.assembly.data_root),
            ("account", self.assembly.account_dir),
        ):
            installer = CapabilityInstaller(
                self.assembly.data_root, scope=scope, account_dir=self.assembly.account_dir
            )
            for row in list_installed_view(installer):
                origins[str(row["capability_id"])] = str(row["origin"])
                rows_by_scope.append((base, row))
        found: dict[str, InstalledReference] = {}
        for base, row in rows_by_scope:
            cid, kind = str(row["capability_id"]), str(row["kind"])
            if cid in found or kind not in KINDS:
                continue
            if cid in self.disabled:
                continue  # 停用项在内核响应层隐藏（§3.11.1/§3.19.3），不做前端 filter
            if org_space is not None:
                if org_space_denied_reason(
                    policy, capability_id=cid, org_id=org_space[1],
                    is_custom=_is_custom_row(row, origins),
                ) is not None:
                    self.policy_excluded.add(cid)
                    continue
            subdir, marker = KINDS[kind]
            directory = base / "capabilities" / subdir / cid
            code = None
            metadata: dict[str, Any] = {}
            digest = ""
            try:
                if (
                    Path(str(row["directory"])) != directory
                    or directory.is_symlink()
                    or not directory.resolve().is_relative_to(base.resolve())
                ):
                    raise ValueError("安装实体不在固定目录")
                metadata = json.loads((directory / "capability.json").read_text())
                if (
                    metadata.get("capability_id") != cid
                    or metadata.get("kind") != kind
                    or metadata.get("version") != row["version"]
                ):
                    raise ValueError("安装记录与清单不一致")
                data = (directory / marker).read_bytes()
                digest = hashlib.sha256(data).hexdigest()
            except (OSError, ValueError, TypeError):
                code = "CAPABILITY_REFERENCE_UNAVAILABLE"
            conflicts = json.loads(str(row.get("conflict") or "[]"))
            if row["status"] != "installed" or conflicts:
                code = "CAPABILITY_REFERENCE_UNAVAILABLE"
            reason = "安装实体或组件不可用"
            if code is None and kind == "connector":
                try:
                    spec = ConnectorDirectory.load(directory)
                    if missing_key_refs(spec, self.secrets):
                        code, reason = "CONNECTOR_AUTHORIZATION_MISSING", "连接器尚未授权"
                    elif (
                        spec.mcp_type == "stdio"
                        and spec.env_key_refs
                        and not self.stdio_injectable
                    ):
                        code, reason = (
                            "CONNECTOR_SECRET_INJECTION_UNSUPPORTED",
                            "凭证注入尚未就绪",
                        )
                except ConnectorError:
                    code, reason = "CAPABILITY_REFERENCE_UNAVAILABLE", "连接器声明不可用"
            view = {
                "capability_id": cid,
                "kind": kind,
                "display_name": str(metadata.get("display_name") or cid),
                "summary": str(metadata.get("summary") or metadata.get("description") or ""),
                "icon_key": str(metadata.get("icon_key") or metadata.get("icon") or ""),
                "version": str(row["version"]),
                "origin": str(row["origin"]),
                "publisher": str(metadata.get("publisher") or ""),
                "selectable": code is None,
            }
            if code:
                view.update(unavailable_code=code, unavailable_reason=reason)
            found[cid] = InstalledReference(
                cid, kind, directory, view, digest,
                archive_sha256=str(row.get("archive_sha256") or ""),
            )
        # 内置技能并入有效集（§3.12.4 G1 单源）：无安装行，套本机启停与组织批准门
        for source in self.builtin_skills(policy, space_id=space_id, sources=sources):
            cid = source.capability_id
            if cid in found or cid in self.disabled:
                continue
            directory = source.directory
            try:
                data = (directory / "SKILL.md").read_bytes()
                content_digest = builtin_content_digest(directory)
                name, summary = skill_meta(directory)
            except OSError:
                continue  # 内置资产缺失/不可读：不作为候选（读路径不失败）
            view = {
                "capability_id": cid,
                "kind": "skill",
                "display_name": name or source.name,
                "summary": summary,
                "icon_key": "",
                "version": content_digest[:12],
                "origin": source.origin,
                "publisher": "",
                "selectable": True,
            }
            found[cid] = InstalledReference(
                cid, "skill", directory, view, hashlib.sha256(data).hexdigest(),
                archive_sha256=content_digest,
            )
        for item in found.values():
            if item.kind != "plugin":
                continue
            try:
                components = discover_components(item.directory)
                if not components:
                    raise ValueError("插件没有可装配组件")
                for comp in components:
                    if comp.kind not in EXTRACTED_KINDS:
                        continue
                    cid = component_capability_id(comp.kind, comp.name)
                    child = found.get(cid)
                    if (
                        child is None
                        or child.kind != comp.kind
                        or not child.view["selectable"]
                        or not satisfies_range(child.view["version"], comp.compat_range)
                    ):
                        raise ValueError("插件组件缺失、停用、未授权或版本冲突")
                    item.components.append(cid)
            except (PluginManifestError, OSError, ValueError, KeyError):
                item.view.update(
                    selectable=False,
                    unavailable_code="CAPABILITY_REFERENCE_UNAVAILABLE",
                    unavailable_reason="插件组件缺失、停用、未授权或版本冲突",
                )
        return found

    async def validate(self, parts: list[ContentPart] | None, *,
                       space_id: str | None = None) -> list[dict[str, Any]]:
        refs = [p for p in parts or [] if isinstance(p, CapabilityPart)]
        if not refs:
            return []
        entries = await self.read(space_id=space_id)
        for ref in refs:
            if ref.capability_id in self.policy_excluded:
                raise ReferenceError(
                    "CAPABILITY_POLICY_DENIED", f"组织策略外能力：{ref.capability_id}"
                )
        snapshots = []
        for ref in refs:
            item = self.require(entries, ref.capability_id, ref.kind)
            snapshots.append({**item.view, "components": list(item.components)})
        return snapshots

    def require(
        self, entries: dict[str, InstalledReference], cid: str, kind: str | None = None
    ) -> InstalledReference:
        """取可用引用；停用项已在响应层隐藏，此处按停用与未安装分别拒。"""
        item = entries.get(cid)
        if item is None:
            if cid in self.disabled:
                raise ReferenceError("CAPABILITY_REFERENCE_UNAVAILABLE", f"能力已停用：{cid}")
            raise ReferenceError("CAPABILITY_NOT_INSTALLED", f"能力不可用：{cid}")
        if kind is not None and kind != item.kind:
            raise ReferenceError("CAPABILITY_REFERENCE_INVALID", f"能力类型不一致：{cid}")
        if not item.view["selectable"]:
            raise ReferenceError(
                item.view["unavailable_code"],
                f"{item.view['display_name']}：{item.view['unavailable_reason']}",
            )
        return item

    # —— 新轮默认面过滤（§3.19.3：只保留连接器；技能可见性由自持目录有效集决定） ——

    def filter_default_mcps(self, base_basic: Any) -> list[Any] | None:
        """按本机启停滤掉默认组里的停用连接器；无停用连接器返回 None（不重建 Toolkit）。"""
        disabled_mcps = self.disabled_connector_ids()
        if not disabled_mcps:
            return None
        return [c for c in base_basic.mcps if c.name not in disabled_mcps]

    def disabled_connector_ids(self) -> set[str]:
        """停用连接器 ID（官方 MCPClient.name 即 capability_id）。"""
        connectors = self.assembly.installed_dirs("connector")
        return {cid for cid in self.assembly.state.disabled_ids() if cid in connectors}


def _is_custom_row(row: dict[str, Any], origins: dict[str, str]) -> bool:
    origin = str(row["origin"])
    if origin == "custom":
        return True
    if origin != "plugin_component":
        return False
    refs = row.get("references")
    if not isinstance(refs, list):
        return False
    for ref in refs:
        if not isinstance(ref, dict) or ref.get("kind") != "plugin":
            continue
        parent = ref.get("ref_id")
        if isinstance(parent, str) and origins.get(parent) == "custom":
            return True
    return False


def usable_plugin_ids(entries: dict[str, InstalledReference]) -> set[str]:
    """从唯一解析结果派生可用插件集（绑定组件加载共用门）。"""
    return {
        cid for cid, item in entries.items()
        if item.kind == "plugin" and bool(item.view.get("selectable"))
    }


async def plugin_gate(
    directory: ReferenceDirectory | None, *, space_id: str | None = None
) -> set[str] | None:
    """插件绑定组件可用集（单源解析派生）。

    directory 缺省返回 None（不适用过滤）；组织空间策略读取失败 fail-closed 空集。
    """
    if directory is None:
        return None
    try:
        return await directory.usable_plugins(space_id=space_id)
    except ReferenceError:
        if directory.assembly.org_space_owner(space_id) is None:
            raise
        return set()


def build_reference_directory(
    assembly: AssemblyInput,
    *,
    server_url: str,
    token: Callable[[], str],
    secrets: SecretFetch,
    stdio_injectable: bool,
) -> ReferenceDirectory:
    """账号运行时引用目录装配（组织策略经既有云端通道只读）。"""
    from uwork_kernel.capability.org import org_default

    return ReferenceDirectory(
        assembly, org_fetch=org_default(server_url), token=token,
        secrets=secrets, stdio_injectable=stdio_injectable,
    )
