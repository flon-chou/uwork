#!/usr/bin/env python3
"""GUARDRAIL-12：根 README 与 docs/ 的相对 Markdown 链接可解析（查文件存在，锚点不校验）。

docs/plans/phase-0-foundation-2026-11.md 跳过：计划文本内嵌按根 README 目录书写的
链接模板样例与红验断链样本（自指内容，非该文件自身的真实链接），与 terms.py
SKIP_FILES 同口径（2026-11-18 执行期实测登记）。
"""

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
LINK_RE = re.compile(r"\[[^\]]*\]\(([^)\s]+)\)")
SKIP_FILES = {Path("docs/plans/phase-0-foundation-2026-11.md")}


def md_files():
    readme = ROOT / "README.md"
    if readme.is_file():
        yield readme
    for directory in ("docs/requirements", "docs/design", "docs/plans", "docs/reports"):
        d = ROOT / directory
        if d.is_dir():
            yield from sorted(d.rglob("*.md"))


def main() -> int:
    violations = []
    for f in md_files():
        if f.relative_to(ROOT) in SKIP_FILES:
            continue
        text = f.read_text(encoding="utf-8", errors="replace")
        for match in LINK_RE.finditer(text):
            target = match.group(1).lstrip("<").rstrip(">")
            if target.startswith(("http://", "https://", "mailto:", "#")):
                continue
            path_part = target.split("#", 1)[0]
            if not path_part:
                continue
            if not (f.parent / path_part).resolve().exists():
                violations.append(f"{f.relative_to(ROOT)} -> {target}")
    if violations:
        print("GUARDRAIL-12 文档链接断链：")
        for v in violations:
            print(f"  {v}")
        return 1
    print("GUARDRAIL-12 通过：相对链接全部可解析")
    return 0


if __name__ == "__main__":
    sys.exit(main())
