"""旧能力导入（T-b09；US-CLI-48；§1.8；L6）。

一次性向导（检测→预览→执行→报告）；源目录只读；失败保留源并可重试。

- ``scan_legacy(root=~/.workdeck) -> ScanReport``：只读扫描旧能力登记与文件
  ——SKILL.md/connector.json 形态兼容判定；不兼容项生成重装清单（市场对应
  指引）；``skills-cache`` 等残留不迁（§1.8 裁定）；
- **范围红线（内核层强制）**：旧根内账号凭证/会话历史/空间绑定/记忆/票据
  零读取零写入——扫描/导入对红线目录显式拒入（不降、不列、不动）；
- ``MigrationImport.import_items(ids)``：兼容项转换重打包→核心阶段机装入
  固定目录（origin=migration＋「自旧版本导入」标）；导入以 origin_ref 溯源
  幂等（重试跳过已导入项）；失败不损坏旧目录。

内核端点（§3.18）：GET /v1/capabilities/migration/scan、POST import。
"""

from __future__ import annotations

import contextlib
import hashlib
import io
import json
import logging
import os
import re
import secrets
import zipfile
from dataclasses import dataclass, field
from pathlib import Path

from fastapi import APIRouter
from pydantic import BaseModel

from uwork_kernel.installer_core import CapabilityInstaller

MIGRATION_ORIGIN_REF = "自旧版本导入"
DEFAULT_LEGACY_ROOT = ".workdeck"

# §1.8/§1.9：范围红线＝不迁账号凭证/会话历史/空间绑定/记忆/票据（零读写）
REDLINE_DIRNAMES = frozenset(
    {"accounts", "sessions", "conversations", "spaces", "memory",
     "credentials", "tokens", "auth"})
# §1.8：旧残留不迁
RESIDUE_DIRNAMES = frozenset({"skills-cache", "evidence", "legacy"})

_FRONTMATTER_RE = re.compile(
    r"^---\s*\n(.*?)\n---", re.DOTALL)


@dataclass(frozen=True)
class LegacyItem:
    id: str  # 稳定项 ID（路径摘要）
    kind: str  # skill | connector
    legacy_path: str  # 旧根内相对路径
    display_name: str
    version_hint: str
    compatible: bool
    reason: str = ""
    market_hint: str = ""


@dataclass(frozen=True)
class ScanReport:
    items: tuple[LegacyItem, ...] = ()
    reinstall: tuple[LegacyItem, ...] = ()
    skipped_residue: tuple[str, ...] = ()
    redline_guarded: tuple[str, ...] = ()


@dataclass(frozen=True)
class ImportEntry:
    capability_id: str
    kind: str
    legacy_path: str
    display_name: str


@dataclass(frozen=True)
class ImportReport:
    imported: tuple[ImportEntry, ...] = ()
    reinstall: tuple[LegacyItem, ...] = ()
    skipped: list[str] = field(default_factory=list)
    failed: list[str] = field(default_factory=list)
    # M-7：拒收的符号链接明细（相对路径；不入制品、不中断整体导入）
    skipped_symlinks: list[str] = field(default_factory=list)


def _item_id(legacy_path: str) -> str:
    return hashlib.sha1(legacy_path.encode()).hexdigest()[:12]


def _parse_skill_frontmatter(text: str) -> tuple[str, str] | None:
    match = _FRONTMATTER_RE.match(text)
    if match is None:
        return None
    fields = dict(
        line.split(":", 1) for line in match.group(1).splitlines()
        if ":" in line)
    name = fields.get("name", "").strip()
    description = fields.get("description", "").strip()
    if not name or not description:
        return None
    return name, description


def scan_legacy(root: Path | None = None) -> ScanReport:
    """只读扫描旧根（缺省 ~/.workdeck，§1.8）。"""
    legacy_root = root if root is not None else Path.home() / DEFAULT_LEGACY_ROOT
    items: list[LegacyItem] = []
    reinstall: list[LegacyItem] = []
    residue: list[str] = []
    redline: list[str] = []
    if not legacy_root.is_dir():
        return ScanReport()
    for entry in sorted(legacy_root.iterdir()):
        if not entry.is_dir():
            continue
        if entry.name in REDLINE_DIRNAMES:
            redline.append(entry.name)  # 范围红线：显式拒入（零读取零写入）
            continue
        if entry.name in RESIDUE_DIRNAMES:
            residue.append(entry.name)  # §1.8 残留不迁
            continue
        if entry.name == "skills":
            _scan_kind_dir(entry, "skills", "SKILL.md", "skill", items, reinstall)
        elif entry.name == "connectors":
            _scan_kind_dir(entry, "connectors", "connector.json", "connector",
                           items, reinstall)
    return ScanReport(tuple(items), tuple(reinstall), tuple(residue), tuple(redline))


def _scan_kind_dir(kind_root: Path, dirname: str, entry_file: str, kind: str,
                   items: list[LegacyItem], reinstall: list[LegacyItem]) -> None:
    """扫描 <legacy>/<kind>s/<name>/ 形态（§1.8 取证布局）。"""
    for directory in sorted(kind_root.iterdir()):
        if not directory.is_dir():
            continue
        rel = f"{dirname}/{directory.name}"
        marker = directory / entry_file
        if not marker.is_file():
            reinstall.append(LegacyItem(
                _item_id(rel), kind, rel, directory.name, "1.0.0", False,
                f"缺 {entry_file}", market_hint="market:redo"))
            continue
        text = marker.read_text(encoding="utf-8", errors="ignore")
        if kind == "skill":
            parsed = _parse_skill_frontmatter(text)
            if parsed is None:
                reinstall.append(LegacyItem(
                    _item_id(rel), kind, rel, directory.name, "1.0.0", False,
                    "SKILL.md frontmatter 缺 name/description",
                    market_hint="market:redo"))
                continue
            name, _ = parsed
        else:
            try:
                manifest = json.loads(text)
                name = str(manifest.get("command")
                           or manifest.get("url") or directory.name)
            except json.JSONDecodeError:
                reinstall.append(LegacyItem(
                    _item_id(rel), kind, rel, directory.name, "1.0.0", False,
                    "connector.json 不可解析", market_hint="market:redo"))
                continue
        items.append(LegacyItem(
            _item_id(rel), kind, rel, name, "1.0.0", True))


class MigrationImport:
    """导入执行器（复用核心阶段机；旧根只读）。"""

    def __init__(self, data_root: Path, *,
                 legacy_root: Path | None = None) -> None:
        self.data_root = data_root
        self.legacy_root = legacy_root  # 缺省 ~/.workdeck（§1.8）
        self.installer = CapabilityInstaller(data_root)

    def import_items(self, ids: list[str]) -> ImportReport:
        scan = scan_legacy(self.legacy_root)
        by_id = {item.id: item for item in scan.items}
        imported: list[ImportEntry] = []
        skipped: list[str] = []
        failed: list[str] = []
        skipped_symlinks: list[str] = []
        for item_id in ids:
            item = by_id.get(item_id)
            if item is None or not item.compatible:
                failed.append(item_id)
                continue
            if self._already_imported(item.legacy_path):
                skipped.append(item_id)  # 重试幂等（origin_ref 溯源）
                continue
            try:
                cid, rejected = self._install_item(item)
            except Exception as exc:  # 逐项失败不阻断向导（可重试）
                failed.append(item_id)  # 失败不损坏旧目录，可重试
                _AUDIT.warning("迁移导入失败（%s）：%s", item.legacy_path, exc)
                continue
            # M-7：符号链接拒收明细（记 skipped，不中断整体导入）
            skipped_symlinks.extend(
                f"{item.legacy_path}/{rel}" for rel in rejected)
            imported.append(ImportEntry(cid, item.kind, item.legacy_path,
                                        item.display_name))
        return ImportReport(tuple(imported), scan.reinstall, skipped, failed,
                            skipped_symlinks)

    # —— 内部设施 ——

    def _already_imported(self, legacy_path: str) -> bool:
        marker = f"{MIGRATION_ORIGIN_REF}:{legacy_path}"
        with contextlib.closing(self.installer.db_connect()) as conn:
            row = conn.execute(
                "SELECT 1 FROM business_capability_install WHERE scope='device'"
                " AND origin='migration' AND origin_ref=? AND status!='uninstalled'",
                (marker,)).fetchone()
        return row is not None

    def _install_item(self, item: LegacyItem) -> tuple[str, list[str]]:
        legacy_root = (self.legacy_root if self.legacy_root is not None
                       else Path.home() / DEFAULT_LEGACY_ROOT)
        source = legacy_root / item.legacy_path
        cid = _new_capability_id()
        rejected: list[str] = []
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w") as zf:
            # M-7：不跟随符号链接（os.walk followlinks=False）；链接目录/文件
            # 一律拒收记明细——链接目标内容（如 ~/.ssh 文件）不得打进制品。
            for root, dirnames, filenames in os.walk(source):
                base = Path(root)
                for name in sorted(dirnames):
                    if (base / name).is_symlink():
                        rejected.append(
                            (base / name).relative_to(source).as_posix())
                for name in sorted(filenames):
                    child = base / name
                    if child.is_symlink():
                        rejected.append(child.relative_to(source).as_posix())
                        continue
                    zf.writestr(child.relative_to(source).as_posix(),
                                child.read_bytes())
            zf.writestr("capability.json", json.dumps({
                "capability_id": cid, "kind": item.kind,
                "version": item.version_hint, "display_name": item.display_name},
                ensure_ascii=False))
        staging = self.data_root / "cache" / "custom-staging"
        staging.mkdir(parents=True, exist_ok=True)
        archive = staging / f"migration-{cid}.zip"
        archive.write_bytes(buffer.getvalue())
        self.installer.install(
            archive, cid, "migration",
            origin_ref=f"{MIGRATION_ORIGIN_REF}:{item.legacy_path}")
        return cid, rejected


def _new_capability_id() -> str:
    import string

    return "".join(secrets.choice(string.ascii_lowercase + "234567")
                   for _ in range(12))


class ImportPayload(BaseModel):
    """§3.18 POST /v1/capabilities/migration/import 请求体。"""

    ids: list[str]


def build_migration_router(data_root: Path) -> APIRouter:
    """迁移向导内核端点（§3.18：GET scan／POST import；范围红线在扫描面强制）。"""
    migrator = MigrationImport(data_root)
    router = APIRouter()

    @router.get("/v1/capabilities/migration/scan")
    def scan() -> dict[str, object]:
        report = scan_legacy()
        return {
            "items": [{
                "id": item.id, "kind": item.kind, "legacy_path": item.legacy_path,
                "display_name": item.display_name, "compatible": item.compatible,
                "reason": item.reason, "market_hint": item.market_hint,
            } for item in report.items],
            "reinstall": [{
                "legacy_path": item.legacy_path, "reason": item.reason,
                "market_hint": item.market_hint,
            } for item in report.reinstall],
            "skipped_residue": list(report.skipped_residue),
        }

    @router.post("/v1/capabilities/migration/import")
    def import_items(payload: ImportPayload) -> dict[str, object]:
        report = migrator.import_items(payload.ids)
        return {
            "imported": [{
                "capability_id": entry.capability_id, "kind": entry.kind,
                "legacy_path": entry.legacy_path,
                "display_name": entry.display_name,
                "origin": "migration", "badge": MIGRATION_ORIGIN_REF,
            } for entry in report.imported],
            "reinstall": [{
                "legacy_path": item.legacy_path,
                "market_hint": item.market_hint,
            } for item in report.reinstall],
            "skipped": report.skipped, "failed": report.failed,
            "skipped_symlinks": report.skipped_symlinks,
        }

    return router


_AUDIT = logging.getLogger("uwork_kernel.migration_audit")
