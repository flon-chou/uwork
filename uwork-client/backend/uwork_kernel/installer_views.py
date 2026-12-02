"""安装对账/卸载影响面/卸载偏好收敛视图（§3.7/§3.9/§3.18；2026-12-02 R2 拆分承载 GUARDRAIL-16）。

端点层在 installer_api，阶段机在 installer_core；本模块只读视图与卸载后的偏好收敛。
"""

from __future__ import annotations

import contextlib
import json
import sqlite3
from pathlib import Path

from uwork_kernel.capability_prefs import (
    PrefGet,
    PrefPut,
    drop_cached_enabled,
    write_preference_cache,
)
from uwork_kernel.installer_core import (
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


def converge_enabled(account_dir: Path, capability_id: str, *,
                     pref_get: PrefGet | None = None, pref_put: PrefPut | None = None,
                     token: str = "") -> dict[str, object]:
    """卸载后启用偏好失效 ID 收敛（§3.18 D11）：本地缓存必收敛；云端可达则回写。

    云端不可达不静默丢失：本地已收敛、preference_synced=false 并附原因。
    """
    local = drop_cached_enabled(account_dir, capability_id)
    if pref_get is None or pref_put is None or not token:
        return {"enabled_converged": local, "preference_synced": False}
    try:
        raw = pref_get(token).get("enabled_capability_ids", [])
        enabled = [str(x) for x in raw] if isinstance(raw, list) else []
        if capability_id not in enabled:
            return {"enabled_converged": local, "preference_synced": True}
        result = pref_put(token, {"enabled_capability_ids": [
            item for item in enabled if item != capability_id]})
        write_preference_cache(account_dir, result)
        return {"enabled_converged": True, "preference_synced": True}
    except (OSError, ValueError) as exc:
        return {"enabled_converged": local, "preference_synced": False,
                "error": f"云端偏好同步失败（本地已收敛，待下次同步）：{exc}"}


