"""自定义能力（T-b06；US-CLI-40；§3.12；账号级 scope=account）。

三类×两方式矩阵；短 ID 查重；本地导入自签（内核进程密钥 HMAC，§3.12.3 口径）
＋「未验证发布者」＋同级安全扫描（三防＋凭证明文拒）。红线：确认门禁升通用
（2026-12-06）——任何来源未经 confirmed 先校验后拒绝零落盘；BV-3：组织禁用
经控制面核验 /me/organization 后两方式全拒（不自报可信）。编辑＝同 ID 再创建
走更新语义（版本自增、``.uwork-versions/`` 留档可回滚）；插件经
PluginInstaller 七步；删除影响面经安装清单 references 视图。端点面在
custom_api（§3.18）。
"""

from __future__ import annotations

import hashlib
import hmac
import json
import re
import secrets
import sqlite3
import zipfile
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import cast

from uwork_kernel.capability.staging import (
    CAPABILITY_CONFIRM_REQUIRED,
    CAPABILITY_CUSTOM_INVALID,
    CAPABILITY_CUSTOM_SCAN_REJECTED,
    CAPABILITY_POLICY_DENIED,
    CustomCapabilityError,
    stage_custom_archive,
)
from uwork_kernel.capability.state import INSTALL_DEFAULT, CapabilityStateStore

__all__ = [  # 再导出（域错误面单一入口，消费方不直连 staging）
    "CAPABILITY_CONFIRM_REQUIRED", "CAPABILITY_CUSTOM_INVALID",
    "CAPABILITY_CUSTOM_SCAN_REJECTED", "CAPABILITY_POLICY_DENIED",
    "CustomCapabilityError", "CustomCapabilityManager", "CustomResult",
]
from uwork_kernel.installer.core import (
    CAPABILITY_NOT_INSTALLED,
    CapabilityInstaller,
    InstallError,
)
from uwork_kernel.installer.guard import (
    InstallerGuard,
    sha256_file,
)
from uwork_kernel.installer.links import PluginInstaller

_SHORT_ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567"
VERSIONS_DIRNAME = ".uwork-versions"
OrgPolicyFetch = Callable[[str], dict[str, object] | None]


@dataclass(frozen=True)
class CustomResult:
    capability_id: str
    kind: str
    version: str
    directory: str
    origin: str


class CustomCapabilityManager:
    """账号级自定义能力管理器（installer=scope=account 的核心安装器）。"""

    def __init__(self, installer: CapabilityInstaller, *,
                 org_policy_fetch: OrgPolicyFetch | None = None,
                 signing_secret: bytes = b"",
                 state: CapabilityStateStore | None = None) -> None:
        if installer.scope != "account":
            raise ValueError("自定义能力为账号级（§3.12）：installer 须 scope=account")
        self.installer = installer
        self._org_policy_fetch = org_policy_fetch
        self._signing_secret = signing_secret
        self._state = state
        self._guard = InstallerGuard()

    # —— 产品接口 ——

    def create_custom(self, payload: dict[str, object], origin: str, *, confirmed: bool,
                      method: str, cloud_token: str = "") -> CustomResult:
        if origin != "custom":
            raise CustomCapabilityError(
                CAPABILITY_CUSTOM_INVALID, f"非法自定义来源：{origin!r}")
        if method not in ("form", "import"):
            raise CustomCapabilityError(
                CAPABILITY_CUSTOM_INVALID, f"非法创建方式：{method!r}")
        # 通用确认门禁：任何来源未经用户确认不落盘（先校验后落盘，零残留）
        if not confirmed:
            raise CustomCapabilityError(
                CAPABILITY_CONFIRM_REQUIRED, "创建未经用户确认不落盘（§3.12.1）")
        self._enforce_org_policy(cloud_token)
        kind = payload.get("kind")
        if kind not in ("skill", "connector", "plugin"):
            raise CustomCapabilityError(
                CAPABILITY_CUSTOM_INVALID, f"非法能力种类：{kind!r}")
        cid = payload.get("capability_id")
        if cid is not None:
            if not isinstance(cid, str) or not re.match(r"^[a-z2-7]{12}$", cid):
                raise CustomCapabilityError(
                    CAPABILITY_CUSTOM_INVALID, f"capability_id 非法：{cid!r}")
        else:
            cid = self._new_capability_id()
        archive = stage_custom_archive(
            payload, kind, cid, data_root=self.installer.data_root,
            next_version=self._next_version)
        prior_versions = self._snapshot_versions(cid)  # 编辑前快照（目录切换不丢史）
        signature = self._self_sign(archive)
        initialized: list[str] = [cid]
        try:
            if kind == "plugin":
                result = PluginInstaller(self.installer).install_plugin(
                    archive, cid, origin)
                version, directory = result.version, ""
                row = self._row(cid)
                directory = str(self.installer.base_dir / str(row["directory"])) \
                    if row is not None else ""
                # 插件父与子各自本机状态行：新增子项首次初始化（§3.11.1）
                initialized.extend(action.capability_id for action in result.components)
            else:
                install_result = self.installer.install(
                    archive, cid, origin, origin_ref="未验证发布者"
                    if method == "import" else None)
                version, directory = install_result.version, install_result.directory
        except InstallError as exc:
            raise CustomCapabilityError(exc.code, exc.message) from exc
        if self._state is not None:  # 安装成功才初始化；幂等插入不覆盖既有显式停用
            self._state.initialize_many(initialized, source=INSTALL_DEFAULT)
        if method == "import":  # 自签值随目录清单留存（§3.12.3 自签口径）
            self._stamp_signature(directory, signature)
        self._restore_versions(directory, prior_versions)
        self._archive_version(directory, version)
        return CustomResult(cid, kind, version, directory, origin)

    def rollback(self, capability_id: str, to_version: str) -> CustomResult:
        """回滚＝以旧版内容产生新版本（版本号单调向前，不回退号）。"""
        row = self._row(capability_id)
        if row is None:
            raise CustomCapabilityError(
                CAPABILITY_NOT_INSTALLED, f"能力未安装：{capability_id}")
        directory = self.installer.base_dir / str(row["directory"])
        archived = directory / VERSIONS_DIRNAME / f"{to_version}.zip"
        if not archived.is_file():
            raise CustomCapabilityError(
                CAPABILITY_CUSTOM_INVALID, f"版本制品缺失，无法回滚：{to_version}")
        manifest = json.loads(
            (directory / "uwork-install.json").read_text(encoding="utf-8"))
        staging = self.installer.data_root / "cache" / "custom-staging"
        staging.mkdir(parents=True, exist_ok=True)
        staged = staging / f"rollback-{secrets.token_hex(6)}.zip"
        staged.write_bytes(archived.read_bytes())  # 经 cache 白名单面重入导入流
        payload = {"kind": str(row["kind"]), "archive_path": str(staged),
                   "capability_id": capability_id,
                   "display_name": manifest.get("display_name", capability_id)}
        return self.create_custom(payload, str(row["origin"]), confirmed=True,
                                  method="import")

    # —— 内部设施：策略/ID/扫描 ——

    def _enforce_org_policy(self, cloud_token: str) -> None:
        """BV-3 内核层：组织禁用两方式全拒（§3.12.3/§3.11.1）。"""
        if self._org_policy_fetch is None:
            return  # 未接线（无组织上下文判定能力）时由云端层把关
        org = self._org_policy_fetch(cloud_token)
        if org is None:
            return  # 无组织归属：跳过判定（个人账号全部可启用）
        organization = org.get("organization")
        if isinstance(organization, dict) and organization.get("status") == "active" \
                and org.get("custom_capability_disabled") in (1, True):
            raise CustomCapabilityError(
                CAPABILITY_POLICY_DENIED,
                "组织策略已禁用自定义能力，三种创建方式全部关闭（§3.12.3）")

    def _new_capability_id(self) -> str:
        """12 字符随机短 ID＋账号内查重（§3.12.2：随机 60 bit，查重兜底）。"""
        import contextlib

        with contextlib.closing(self.installer.db_connect()) as conn:
            while True:
                cid = "".join(
                    secrets.choice(_SHORT_ID_ALPHABET) for _ in range(12))
                (taken,) = conn.execute(
                    "SELECT 1 FROM business_capability_install"
                    " WHERE scope='account' AND capability_id=?"
                    " AND status!='uninstalled' AND deleted_at IS NULL",
                    (cid,)).fetchone() or (None,)
                if not taken:
                    return cid

    def _row(self, cid: str) -> sqlite3.Row | None:
        import contextlib

        with contextlib.closing(self.installer.db_connect()) as conn:
            conn.row_factory = sqlite3.Row
            row = conn.execute(
                "SELECT * FROM business_capability_install"
                " WHERE scope='account' AND capability_id=?"
                " AND status!='uninstalled' AND deleted_at IS NULL",
                (cid,)).fetchone()
        return None if row is None else cast(sqlite3.Row, row)

    def _self_sign(self, archive: Path) -> str:
        digest = sha256_file(archive)
        return hmac.new(self._signing_secret, digest.encode(), hashlib.sha256).hexdigest()

    def _stamp_signature(self, directory: str, signature: str) -> None:
        manifest_path = Path(directory) / "uwork-install.json"
        if not manifest_path.is_file():
            return
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest["self_signature"] = signature
        manifest_path.write_text(
            json.dumps(manifest, ensure_ascii=False, indent=1), encoding="utf-8")

    def _snapshot_versions(self, cid: str) -> dict[str, bytes]:
        """编辑前读取既有版本档（能力目录将被切换替换，先留档再回写）。"""
        row = self._row(cid)
        if row is None:
            return {}
        versions_dir = self.installer.base_dir / str(row["directory"]) / VERSIONS_DIRNAME
        if not versions_dir.is_dir():
            return {}
        return {p.stem: p.read_bytes()
                for p in versions_dir.glob("*.zip")}

    def _restore_versions(self, directory: str, prior: dict[str, bytes]) -> None:
        if not directory or not prior:
            return
        versions = Path(directory) / VERSIONS_DIRNAME
        versions.mkdir(exist_ok=True)
        for version, data in prior.items():
            target = versions / f"{version}.zip"
            if not target.exists():
                target.write_bytes(data)

    def _archive_version(self, directory: str, version: str) -> None:
        """版本制品留档（编辑产生新版本、旧版可回滚，§3.12.3）。"""
        if not directory:
            return
        cap_dir = Path(directory)
        versions = cap_dir / VERSIONS_DIRNAME
        versions.mkdir(exist_ok=True)
        target = versions / f"{version}.zip"
        if target.exists():
            return
        with zipfile.ZipFile(target, "w") as zf:
            for child in sorted(cap_dir.rglob("*")):
                if child.is_file() and VERSIONS_DIRNAME not in child.parts \
                        and child.name != "uwork-install.json":
                    zf.write(child, child.relative_to(cap_dir).as_posix())


    def _next_version(self, cid: object) -> str:
        """版本自增（编辑产生新版本，§3.12.3）；首版 1.0.0。"""
        if not isinstance(cid, str):
            return "1.0.0"
        row = self._row(cid)
        if row is None:
            return "1.0.0"
        current = str(row["version"])
        parts = current.split(".")
        try:
            patch = int(parts[-1]) + 1
            return ".".join(parts[:-1] + [str(patch)]) if len(parts) > 1 \
                else f"{current}.1"
        except ValueError:
            return f"{current}.1"
