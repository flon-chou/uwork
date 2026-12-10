"""本机能力引用目录与发送校验：只读安装事实，不改变启停或执行工具。"""

from __future__ import annotations

import asyncio
import hashlib
import json
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, cast

from agentscope.skill import Skill

from uwork_kernel.capability.assembly import AssemblyInput
from uwork_kernel.capability.installed import list_installed_view
from uwork_kernel.capability.org import OrgFetch
from uwork_kernel.connector.directory import ConnectorDirectory, ConnectorError, SecretFetch
from uwork_kernel.connector.secrets import missing_key_refs
from uwork_kernel.installer.core import CapabilityInstaller
from uwork_kernel.installer.guard import satisfies_range
from uwork_kernel.installer.links import PluginInstaller, PluginInstallError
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
    links: list[dict[str, Any]] = field(default_factory=list)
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

    async def read(self) -> dict[str, InstalledReference]:
        """目录失败与空目录不同；不在读面启动 MCP 或获取业务结果。"""
        try:
            organization = await asyncio.to_thread(self.org_fetch, self.token())
        except (OSError, ValueError) as exc:
            raise ReferenceError(
                "CAPABILITY_REFERENCE_UNAVAILABLE", "组织策略读取失败，请稍后重试"
            ) from exc
        return self.resolve(organization or {})

    def resolve(self, policy: dict[str, Any]) -> dict[str, InstalledReference]:
        self.disabled = self.assembly.state.disabled_ids()
        found: dict[str, InstalledReference] = {}
        for scope, base in (
            ("device", self.assembly.data_root),
            ("account", self.assembly.account_dir),
        ):
            installer = CapabilityInstaller(
                self.assembly.data_root, scope=scope, account_dir=self.assembly.account_dir
            )
            for row in list_installed_view(installer):
                cid, kind = str(row["capability_id"]), str(row["kind"])
                if cid in found or kind not in KINDS:
                    continue
                if cid in self.disabled:
                    continue  # 停用项在内核响应层隐藏（§3.11.1/§3.19.3），不做前端 filter
                allowed = policy.get("allowed_capability_ids")
                if isinstance(allowed, list) and cid not in allowed:
                    self.policy_excluded.add(cid)
                    continue
                if policy.get("custom_capability_disabled") and row["origin"] == "custom":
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
                    links=cast(list[dict[str, Any]], row.get("links") or []),
                )
        for item in found.values():
            if item.kind != "plugin":
                continue
            try:
                components = PluginInstaller.declared_components(item.directory)
                if not components:
                    raise ValueError("插件没有可装配组件")
                for comp in components:
                    child = found.get(comp["capability_id"])
                    link = next(
                        (
                            link
                            for link in item.links
                            if link.get("component_id") == comp["capability_id"]
                        ),
                        None,
                    )
                    if (
                        child is None
                        or child.kind != comp["kind"]
                        or not child.view["selectable"]
                        or not satisfies_range(child.view["version"], comp["compat_range"])
                        or link is None
                    ):
                        raise ValueError("插件组件缺失、停用、未授权或版本冲突")
                    target = (item.directory / "links" / str(link["target"])).resolve()
                    actual = item.directory / "links" / child.capability_id
                    if target != child.directory.resolve():
                        raise ValueError("插件链接与固定目录不一致")
                    if link["type"] != "copy" and actual.resolve() != target:
                        raise ValueError("插件链接已失效")
                    marker = KINDS[child.kind][1]
                    if hashlib.sha256((actual / marker).read_bytes()).hexdigest() != child.digest:
                        raise ValueError("插件组件副本与安装记录不一致")
                    item.components.append(child.capability_id)
            except (PluginInstallError, OSError, ValueError, KeyError):
                item.view.update(
                    selectable=False,
                    unavailable_code="CAPABILITY_REFERENCE_UNAVAILABLE",
                    unavailable_reason="插件组件缺失、停用、未授权或版本冲突",
                )
        return found

    async def validate(self, parts: list[ContentPart] | None) -> list[dict[str, Any]]:
        refs = [p for p in parts or [] if isinstance(p, CapabilityPart)]
        if not refs:
            return []
        entries = await self.read()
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

    # —— 新轮可发现面构造（§3.19.3：默认集与引用集走同一本机有效集） ——

    async def filter_default_face(self, base_basic: Any) -> tuple[list[Any], list[Any]] | None:
        """按本机启停滤掉默认组里的停用技能/连接器；无停用项返回 None（不重建 Toolkit）。"""
        digests = self.disabled_skill_digests()
        disabled_mcps = self.disabled_connector_ids()
        if not digests and not disabled_mcps:
            return None
        kept: list[Any] = []
        for entry in base_basic.skills_or_loaders:
            skills = [entry] if isinstance(entry, Skill) else await entry.list_skills()
            # 整条目解析出的技能全部停用才丢弃，避免连带删掉同一加载器里的启用技能
            if skills and all(_skill_md_digest(skill) in digests for skill in skills):
                continue
            kept.append(entry)
        return kept, [c for c in base_basic.mcps if c.name not in disabled_mcps]

    @staticmethod
    def exclude_referenced(
        skills: list[Any], mcps: list[Any],
        entries: dict[str, InstalledReference], chosen: list[str], required: set[str],
    ) -> tuple[list[Any], list[Any]]:
        """本轮硬装配项从默认面剔除，避免与引用项重复暴露。"""
        ref_dirs = {
            str(entries[cid].directory) for cid in chosen
            if cid in entries and entries[cid].kind == "skill"
        }
        return (
            [x for x in skills
             if str(getattr(x, "directory", getattr(x, "dir", ""))) not in ref_dirs],
            [c for c in mcps if c.name not in required],
        )

    def disabled_skill_digests(self) -> set[str]:
        """停用技能的 SKILL.md 摘要；官方按该摘要去重，故即默认面身份。"""
        digests: set[str] = set()
        for cid in self.assembly.state.disabled_ids():
            found = self.assembly.installed_capability(cid)
            if found is None or found[0] != "skill":
                continue
            try:
                raw = (found[1] / "SKILL.md").read_bytes()
            except OSError:
                continue
            digests.add(hashlib.sha256(raw.decode("utf-8-sig").encode("utf-8")).hexdigest())
        return digests

    def disabled_connector_ids(self) -> set[str]:
        """停用连接器 ID（官方 MCPClient.name 即 capability_id）。"""
        connectors = self.assembly.installed_dirs("connector")
        return {cid for cid in self.assembly.state.disabled_ids() if cid in connectors}


def _skill_md_digest(skill: Skill) -> str:
    """官方技能身份：SKILL.md 去 BOM 后 UTF-8 的 SHA-256（与官方去重口径一致）。"""
    try:
        raw = (Path(str(skill.dir)) / "SKILL.md").read_bytes()
    except OSError:
        return ""
    return hashlib.sha256(raw.decode("utf-8-sig").encode("utf-8")).hexdigest()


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
