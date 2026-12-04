"""本机能力引用目录与发送校验：只读安装事实，不改变启停或执行工具。"""

from __future__ import annotations

import asyncio
import hashlib
import json
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal, cast

from pydantic import BaseModel, ConfigDict, Field

from uwork_kernel.capability_assembly import AssemblyInput
from uwork_kernel.capability_prefs import OrgFetch, PrefGet, enabled_of
from uwork_kernel.connector_directory import ConnectorDirectory, ConnectorError, SecretFetch
from uwork_kernel.connector_secrets import missing_key_refs
from uwork_kernel.errors import CodeMessageError
from uwork_kernel.installer_api import list_installed_view
from uwork_kernel.installer_core import CapabilityInstaller
from uwork_kernel.installer_guard import satisfies_range
from uwork_kernel.installer_links import PluginInstaller, PluginInstallError

KINDS = {
    "skill": ("skills", "SKILL.md"),
    "plugin": ("plugins", "plugin.json"),
    "connector": ("connectors", "connector.json"),
}


class ReferenceError(CodeMessageError):
    """仅拒绝本次引用的产品错误，不阻断内核启动。"""


class TextPart(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: Literal["text"]
    text: str


class CapabilityPart(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: Literal["capability"]
    capability_id: str = Field(pattern=r"^[a-z2-7]{12}$")
    kind: Literal["skill", "plugin", "connector"]


ContentPart = TextPart | CapabilityPart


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
    """设备优先、账号补齐；同一解析结果供目录、send/edit 与实例装配使用。"""

    def __init__(
        self,
        assembly: AssemblyInput,
        *,
        pref_get: PrefGet,
        org_fetch: OrgFetch,
        token: Callable[[], str],
        secrets: SecretFetch,
        stdio_injectable: bool,
    ) -> None:
        self.assembly = assembly
        self.pref_get, self.org_fetch, self.token = pref_get, org_fetch, token
        self.secrets, self.stdio_injectable = secrets, stdio_injectable
        self.policy_excluded: set[str] = set()

    async def read(self) -> dict[str, InstalledReference]:
        """目录失败与空目录不同；不在读面启动 MCP 或获取业务结果。"""
        try:
            preference, organization = await asyncio.gather(
                asyncio.to_thread(self.pref_get, self.token()),
                asyncio.to_thread(self.org_fetch, self.token()),
            )
        except (OSError, ValueError) as exc:
            raise ReferenceError("PREFERENCE_SYNC_FAILED", "能力状态读取失败，请稍后重试") from exc
        return self.resolve(set(enabled_of(preference)), organization or {})

    def resolve(self, enabled: set[str], policy: dict[str, Any]) -> dict[str, InstalledReference]:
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
                if cid not in enabled:
                    code = "CAPABILITY_REFERENCE_UNAVAILABLE"
                reason = "能力已停用" if cid not in enabled else "安装实体或组件不可用"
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

    @staticmethod
    def require(
        entries: dict[str, InstalledReference], cid: str, kind: str | None = None
    ) -> InstalledReference:
        item = entries.get(cid)
        if item is None:
            raise ReferenceError("CAPABILITY_NOT_INSTALLED", f"能力不可用：{cid}")
        if kind is not None and kind != item.kind:
            raise ReferenceError("CAPABILITY_REFERENCE_INVALID", f"能力类型不一致：{cid}")
        if not item.view["selectable"]:
            raise ReferenceError(
                item.view["unavailable_code"],
                f"{item.view['display_name']}：{item.view['unavailable_reason']}",
            )
        return item


def build_reference_directory(
    assembly: AssemblyInput,
    *,
    server_url: str,
    token: Callable[[], str],
    secrets: SecretFetch,
    stdio_injectable: bool,
) -> ReferenceDirectory:
    """账号运行时引用目录装配（偏好/组织经既有云端通道，只读）。"""
    from uwork_kernel.capability_prefs import pref_defaults

    pref_get, _pref_put, org_fetch = pref_defaults(server_url)
    return ReferenceDirectory(
        assembly, pref_get=pref_get, org_fetch=org_fetch, token=token,
        secrets=secrets, stdio_injectable=stdio_injectable,
    )
