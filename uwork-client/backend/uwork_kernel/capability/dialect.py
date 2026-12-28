"""第三方插件方言识别入口（§3.20.5；C1 解析单源在内核 staging 层）。

方言闭集：standard / claude-code / qoder / workdeck；识别按入口位置与 $schema 判定。
归一化实现位于 dialect_normalize（模块 ≤400 行拆分），本模块保留公开错误类型、
NormalizeResult 与 normalize_to_standard 单一入口。
"""

from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from uwork_kernel.capability.plugin_manifest import PLUGIN_SCHEMA_1_1_0
from uwork_kernel.platform.errors import CodeMessageError

CAPABILITY_DIALECT_INVALID = "CAPABILITY_DIALECT_INVALID"
_PLUGIN_SCHEMA_1_0_0 = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json"


class DialectError(CodeMessageError):
    """方言识别/归一化产品错误（码 CAPABILITY_DIALECT_INVALID）。"""


@dataclass(frozen=True)
class NormalizeResult:
    dialect: str
    skipped: tuple[str, ...]
    components: tuple[str, ...]


def detect_dialect(payload: Path) -> str:
    """按入口位置与 $schema 判方言；无插件清单入口或非标准 schema 返回 unknown。"""
    if (payload / ".qoder-plugin" / "plugin.json").is_file():
        return "qoder"
    if (payload / ".claude-plugin" / "plugin.json").is_file():
        return "claude-code"
    root_manifest = payload / "plugin.json"
    if not root_manifest.is_file():
        return "unknown"
    try:
        loaded: Any = json.loads(root_manifest.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        # 根 plugin.json 损坏交由标准解析报 CAPABILITY_MANIFEST_INVALID（非方言问题）
        return "standard"
    return classify_manifest(loaded)


def classify_manifest(raw: object) -> str:
    """根 plugin.json 内容判方言（standard/workdeck/unknown；zip 免解包预判同源）。"""
    if not isinstance(raw, dict):
        return "standard"
    if raw.get("$schema") == PLUGIN_SCHEMA_1_1_0:
        return "standard"
    extensions = raw.get("extensions")
    workdeck = extensions.get("io.workdeck") if isinstance(extensions, dict) else None
    if raw.get("$schema") == _PLUGIN_SCHEMA_1_0_0 and isinstance(workdeck, dict):
        return "workdeck"
    return "unknown"


def detect_archive_dialect(
    entries: tuple[str, ...], read_bytes: Callable[[str], bytes]
) -> str:
    """zip 免解包/目录清单判方言：入口位置优先，根清单按内容判（与 detect_dialect 同源）。"""
    entry_set = set(entries)
    if ".qoder-plugin/plugin.json" in entry_set:
        return "qoder"
    if ".claude-plugin/plugin.json" in entry_set:
        return "claude-code"
    if "plugin.json" not in entry_set:
        return "unknown"
    try:
        loaded: Any = json.loads(read_bytes("plugin.json").decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return "standard"
    return classify_manifest(loaded)


def normalize_to_standard(payload: Path, target: Path) -> NormalizeResult:
    """方言→标准容器（写 target）；实现见 dialect_normalize。"""
    from uwork_kernel.capability.dialect_normalize import (
        normalize_to_standard as implementation,
    )

    return implementation(payload, target)
