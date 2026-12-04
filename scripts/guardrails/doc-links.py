#!/usr/bin/env python3
"""GUARDRAIL-12：根 README 与 docs/ 的相对 Markdown 链接可解析（查文件存在，锚点不校验）。

链接判定只作用于正文：围栏代码块与行内代码先行剔除——代码内的链接语法是样例而非链接
（如验证报告 §5 的红验违规样本、计划内嵌的文档模板）。2026-11-18 执行期实测：验证报告
的红验样本曾致全量终验假红，按本规则根治，不再逐文件跳过。
"""

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
LINK_RE = re.compile(r"\[[^\]]*\]\(([^)\s]+)\)")
FENCED_CODE_RE = re.compile(r"```.*?(?:```|\Z)", re.DOTALL)
INLINE_CODE_RE = re.compile(r"`[^`\n]*`")


def body_text(path: Path) -> str:
    text = path.read_text(encoding="utf-8", errors="replace")
    text = FENCED_CODE_RE.sub("\n", text)
    return INLINE_CODE_RE.sub("", text)


def md_files():
    for name in ("README.md", "AGENTS.md"):
        f = ROOT / name
        if f.is_file():
            yield f
    for directory in ("docs/specs", "docs/design", "docs/plans", "docs/reports", "docs/conventions"):
        d = ROOT / directory
        if d.is_dir():
            yield from sorted(d.rglob("*.md"))


def main() -> int:
    violations = []
    for f in md_files():
        for match in LINK_RE.finditer(body_text(f)):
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
