"""插件组件引用边派生单源（§3.4/§3.7/§3.8）：安装登记与对账重派生共用。

不变量：冲突组件不写边（§3.3.2）；已装组件版本须满足声明区间（§3.8）；
同一插件账号既有边替换不重复。
"""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path

from uwork_kernel.installer.guard import satisfies_range


@dataclass(frozen=True)
class ComponentClaim:
    capability_id: str
    compat_range: str


@dataclass(frozen=True)
class InstalledComponentRow:
    version: str
    references: list[dict[str, object]]


@dataclass(frozen=True)
class PluginEdgeUpdate:
    capability_id: str
    references: list[dict[str, object]]
    added: bool


def derive_plugin_reference_edges(
    *,
    plugin_id: str,
    account_id: str,
    claims: Sequence[ComponentClaim],
    installed: Mapping[str, InstalledComponentRow],
    conflicts: Sequence[Mapping[str, object]] = (),
) -> list[PluginEdgeUpdate]:
    """返回插件组件应写入的引用边集合（冲突/版本不满足/实体缺失均不产边）。"""
    conflicted = {
        str(item["capability_id"]) for item in conflicts
        if isinstance(item.get("capability_id"), str)
    }
    updates: list[PluginEdgeUpdate] = []
    for claim in claims:
        if claim.capability_id in conflicted:
            continue
        row = installed.get(claim.capability_id)
        if row is None:
            continue
        try:
            if not satisfies_range(row.version, claim.compat_range):
                continue
        except ValueError:
            continue
        existing = any(
            isinstance(ref, dict) and ref.get("kind") == "plugin"
            and ref.get("ref_id") == plugin_id and ref.get("account_id") == account_id
            for ref in row.references
        )
        references = [
            ref for ref in row.references
            if not (
                isinstance(ref, dict) and ref.get("kind") == "plugin"
                and ref.get("ref_id") == plugin_id
                and ref.get("account_id") == account_id
            )
        ]
        references.append({
            "kind": "plugin", "ref_id": plugin_id, "account_id": account_id,
            "compat_range": claim.compat_range,
        })
        updates.append(PluginEdgeUpdate(
            claim.capability_id, references, added=not existing))
    return updates


def conflict_items(raw: object) -> list[dict[str, object]]:
    """解析安装行 conflict 列（缺省/损坏按空表保守处理）。"""
    if not raw:
        return []
    try:
        parsed = json.loads(str(raw))
    except ValueError:
        return []
    if not isinstance(parsed, list):
        return []
    return [item for item in parsed if isinstance(item, dict)]


def resolve_account_id(conn: sqlite3.Connection, data_root: Path, account_id: str) -> str:
    """裸调（无 account_dir）时回读真实 account_id：已装引用边/账号目录；仍无则非空兜底。"""
    if account_id:
        return account_id
    candidates: set[str] = set()
    for (raw,) in conn.execute("SELECT references_json FROM business_capability_install"):
        try:
            refs = json.loads(str(raw))
        except ValueError:
            continue
        for ref in refs if isinstance(refs, list) else []:
            if isinstance(ref, dict) and str(ref.get("account_id") or ""):
                candidates.add(str(ref["account_id"]))
    accounts = data_root / "accounts"
    if accounts.is_dir():
        for entry in accounts.iterdir():
            if entry.is_dir() and (entry / "platform.db").is_file():
                candidates.add(entry.name)
    if len(candidates) == 1:
        return next(iter(candidates))
    return "unknown"
