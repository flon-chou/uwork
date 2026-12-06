"""迁移向导内核端点（§3.18：GET scan／POST import；范围红线在扫描面强制）。"""

from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter
from pydantic import BaseModel

from uwork_kernel.capability.legacy_import import (
    MIGRATION_ORIGIN_REF,
    MigrationImport,
    scan_legacy,
)


class ImportPayload(BaseModel):
    """§3.18 POST /v1/capabilities/migration/import 请求体。"""

    ids: list[str]


def build_migration_router(data_root: Path) -> APIRouter:
    migrator = MigrationImport(data_root)
    router = APIRouter()

    @router.get("/v1/capabilities/migration/scan")
    def scan() -> dict[str, object]:
        report = scan_legacy()
        return {
            "items": [
                {
                    "id": item.id,
                    "kind": item.kind,
                    "legacy_path": item.legacy_path,
                    "display_name": item.display_name,
                    "compatible": item.compatible,
                    "reason": item.reason,
                    "market_hint": item.market_hint,
                }
                for item in report.items
            ],
            "reinstall": [
                {
                    "legacy_path": item.legacy_path,
                    "reason": item.reason,
                    "market_hint": item.market_hint,
                }
                for item in report.reinstall
            ],
            "skipped_residue": list(report.skipped_residue),
        }

    @router.post("/v1/capabilities/migration/import")
    def import_items(payload: ImportPayload) -> dict[str, object]:
        report = migrator.import_items(payload.ids)
        return {
            "imported": [
                {
                    "capability_id": entry.capability_id,
                    "kind": entry.kind,
                    "legacy_path": entry.legacy_path,
                    "display_name": entry.display_name,
                    "origin": "migration",
                    "badge": MIGRATION_ORIGIN_REF,
                }
                for entry in report.imported
            ],
            "reinstall": [
                {"legacy_path": item.legacy_path, "market_hint": item.market_hint}
                for item in report.reinstall
            ],
            "skipped": report.skipped,
            "failed": report.failed,
            "skipped_symlinks": report.skipped_symlinks,
        }

    return router
