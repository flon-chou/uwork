"""已安装能力展示字段读取（C8；§3.18；2026-12-04）。

读路径不失败（fail-closed 只限执行边界）：清单缺失/损坏/与安装记录不一致时仅
展示字段缺省（display_name 回退 capability_id、summary 留空），不改行内既有
conflict/状态语义、不抛错。summary 取值口径（D1/D9/D11）：清单 ``summary``
（作者声明面）优先；技能回退安装目录 ``SKILL.md`` frontmatter description；
插件/连接器无回退来源即留空（市场行由客户端按 capability_id 合并云端值）。
"""

from __future__ import annotations

import json
import re
from pathlib import Path

from uwork_kernel.installer_guard import KIND_ENTRY_FILES, MANIFEST_FILENAME

_FRONTMATTER_RE = re.compile(r"^---\s*\n(.*?)\n---", re.DOTALL)
# 只读 SKILL.md 头部（frontmatter 必在文首；避免为取描述整读大文件）
_HEAD_BYTES = 8192
_DISPLAY_MAX = 100  # 与清单 display_name 校验面同口径（installer_guard）


def _read_manifest(directory: Path) -> dict[str, object] | None:
    """读 capability.json；缺失/不可解析/非对象返回 None（读路径不失败）。"""
    try:
        raw: object = json.loads(
            (directory / MANIFEST_FILENAME).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return raw if isinstance(raw, dict) else None


def _consistent(manifest: dict[str, object], capability_id: str, kind: str,
                version: str) -> bool:
    """清单与安装记录互校（capability_id/kind/version；不一致不信任清单值）。"""
    return (manifest.get("capability_id") == capability_id
            and manifest.get("kind") == kind
            and manifest.get("version") == version)


def skill_description(directory: Path) -> str:
    """读 SKILL.md frontmatter 的 description（旧制品摘要回退；解析失败返回空串）。"""
    try:
        with open(directory / KIND_ENTRY_FILES["skill"], encoding="utf-8",
                  errors="replace") as fh:
            head = fh.read(_HEAD_BYTES)
    except OSError:
        return ""
    match = _FRONTMATTER_RE.match(head)
    if match is None:
        return ""
    for line in match.group(1).splitlines():
        name, _, value = line.partition(":")
        if name.strip() == "description":
            return value.strip().strip("'\"")
    return ""


def installed_display_meta(directory: Path, *, capability_id: str, kind: str,
                           version: str) -> dict[str, str]:
    """列表行展示字段（C8）：``display_name`` 与 ``summary``（互校失败仅缺省）。"""
    manifest = _read_manifest(directory)
    if manifest is None or not _consistent(manifest, capability_id, kind, version):
        return {"display_name": capability_id, "summary": ""}
    raw_display = manifest.get("display_name")
    display = (raw_display.strip()[:_DISPLAY_MAX]
               if isinstance(raw_display, str) and raw_display.strip() else capability_id)
    raw_summary = manifest.get("summary")
    summary = raw_summary.strip() if isinstance(raw_summary, str) else ""
    if not summary and kind == "skill":
        summary = skill_description(directory)
    return {"display_name": display, "summary": summary}