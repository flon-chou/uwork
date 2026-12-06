"""安装操作对账与卸载影响面只读视图（§3.7/§3.9/§3.18）。

端点层在 api/installer，阶段机在 installer/core；本模块只做只读视图。
"""

from __future__ import annotations

import contextlib
import json
import sqlite3

from uwork_kernel.installer.core import (
    CAPABILITY_NOT_INSTALLED,
    CapabilityInstaller,
    InstallError,
)


def list_operations_view(installer: CapabilityInstaller) -> list[dict[str, object]]:
    """安装操作对账视图（§3.18 GET /v1/capabilities/operations；§3.7 恢复状态面）。"""
    with contextlib.closing(installer.db_connect()) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT id, capability_id, operation_type, stage, target_version,"
            " previous_version, target_path, staging_path, backup_path, error,"
            " created_at, updated_at, finished_at"
            " FROM business_capability_install_operation"
            " WHERE scope=? ORDER BY created_at",
            (installer.scope,),
        ).fetchall()
    return [
        {
            **{k: str(r[k]) for k in (
                "id", "capability_id", "operation_type", "stage", "target_version",
                "target_path", "staging_path", "created_at", "updated_at")},
            "previous_version": r["previous_version"],
            "backup_path": r["backup_path"],
            "error": r["error"],
            "finished_at": r["finished_at"],
        }
        for r in rows
    ]


def uninstall_impact_view(installer: CapabilityInstaller,
                          capability_id: str) -> list[dict[str, object]]:
    """卸载影响面（§3.9/§3.18）：references_json 中 plugin/expert 引用（direct 不算）。"""
    with contextlib.closing(installer.db_connect()) as conn:
        conn.row_factory = sqlite3.Row
        row = conn.execute(
            "SELECT references_json FROM business_capability_install"
            " WHERE scope=? AND capability_id=? AND status!='uninstalled'"
            " AND deleted_at IS NULL", (installer.scope, capability_id)).fetchone()
    if row is None:
        raise InstallError(CAPABILITY_NOT_INSTALLED, f"能力未安装：{capability_id}")
    refs = json.loads(str(row["references_json"]))
    return [ref for ref in refs
            if isinstance(ref, dict) and ref.get("kind") in ("plugin", "expert")]
