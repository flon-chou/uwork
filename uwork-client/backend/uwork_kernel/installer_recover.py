"""安装中断恢复与幂等修复（T-b05；§3.7；本文件在 T-b02 先落位 §3.6 不变量自检）。

§3.7 末分支「插件链接清单 vs 实际链接」的既定归宿：check_link_invariants
按 §3.6 三条不变量（①越界②未登记/target 变更③固定目录禁链接）只报告不改
状态；对账处置（reconcile 七分支）随 T-b05 落位。
"""

from __future__ import annotations

import contextlib
import json
import sqlite3
from dataclasses import dataclass
from pathlib import Path

CAPABILITY_LINK_UNREGISTERED = "CAPABILITY_LINK_UNREGISTERED"  # §3.6②
CAPABILITY_LINK_ESCAPE = "CAPABILITY_LINK_ESCAPE"        # §3.6①
CAPABILITY_LINK_IN_FIXED_DIR = "CAPABILITY_LINK_IN_FIXED_DIR"  # §3.6③


@dataclass(frozen=True)
class InvariantViolation:
    code: str
    message: str
    plugin_id: str | None = None

def check_link_invariants(data_root: Path) -> list[InvariantViolation]:
    """§3.6 三条不变量启动自检（①越界②未登记/target 变更③固定目录禁链接）。

    只报告不改状态；置 broken 由对账器（T-b05 reconcile）按本清单处置。
    """
    violations: list[InvariantViolation] = []
    for kind in ("skills", "connectors"):  # ③：固定目录内禁止任何链接
        fixed_root = data_root / "capabilities" / kind
        if not fixed_root.is_dir():
            continue
        for path in fixed_root.rglob("*"):
            if path.is_symlink():
                violations.append(InvariantViolation(
                    CAPABILITY_LINK_IN_FIXED_DIR,
                    f"固定目录内出现链接（Agent 读取路径纯净性违例）：{path}",
                    None))
    plugins_root = data_root / "capabilities" / "plugins"
    if not plugins_root.is_dir():
        return violations
    for plugin_dir in plugins_root.iterdir():
        if not plugin_dir.is_dir():
            continue
        registered = _registered_links(data_root, plugin_dir)
        links_dir = plugin_dir / "links"
        actual: set[str] = set()
        if links_dir.is_dir():
            for path in links_dir.iterdir():
                if path.name == "links.json":
                    continue
                actual.add(path.name)
                if path.is_symlink():
                    resolved = path.resolve()
                    if data_root.resolve() not in resolved.parents:
                        violations.append(InvariantViolation(
                            CAPABILITY_LINK_ESCAPE,
                            f"插件链接 target 越出数据根：{path} → {resolved}",
                            plugin_dir.name))
                    entry = registered.get(path.name)
                    if entry is not None:
                        expected = (links_dir / entry["target"]).resolve()
                        if resolved != expected:  # ②：登记 target 已变更
                            violations.append(InvariantViolation(
                                CAPABILITY_LINK_UNREGISTERED,
                                f"插件链接 target 已变更：{path} → {resolved}"
                                f"（登记：{expected}）", plugin_dir.name))
        for name in sorted(actual - set(registered)):  # ②：未登记链接
            violations.append(InvariantViolation(
                CAPABILITY_LINK_UNREGISTERED, f"插件目录存在未登记链接：{name}",
                plugin_dir.name))
        for name, entry in registered.items():  # ①：登记 target 越界
            target = (links_dir / entry["target"]).resolve()
            if data_root.resolve() not in target.parents:
                violations.append(InvariantViolation(
                    CAPABILITY_LINK_ESCAPE,
                    f"登记链接 target 越出数据根：{name} → {target}", plugin_dir.name))
    return violations


def _registered_links(data_root: Path, plugin_dir: Path) -> dict[str, dict[str, str]]:
    """登记面＝安装行 links_json（§3.6②：安装器自建链接全部登记在安装记录）。"""
    db_path = data_root / "install.db"
    if not db_path.is_file():
        return {}
    try:
        with contextlib.closing(sqlite3.connect(db_path)) as conn:
            row = conn.execute(
                "SELECT links_json FROM business_capability_install"
                " WHERE capability_id=? AND status!='uninstalled'"
                " AND deleted_at IS NULL", (plugin_dir.name,)).fetchone()
    except sqlite3.Error:
        return {}
    if row is None or not row[0]:
        return {}
    try:
        raw = json.loads(str(row[0]))
    except json.JSONDecodeError:
        return {}
    if not isinstance(raw, list):
        return {}
    return {
        str(item.get("component_id")): {
            "type": str(item.get("type", "symlink")),
            "target": str(item.get("target", "")),
        }
        for item in raw
        if isinstance(item, dict) and item.get("component_id")
    }
