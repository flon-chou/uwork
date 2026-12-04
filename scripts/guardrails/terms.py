#!/usr/bin/env python3
"""GUARDRAIL-06 术语扫描：glossary A.5 禁用词在活文档与代码零命中。

允许区按 A.5：glossary.md 全文（A.4/A.5 自身）、specs/overview.md §6、software-design/data-model.md §2.5。
docs/reports/ 为冻结过程证据，不在扫描面。A.5 原文为固定字符串口径，扫描面扩至代码后
旧表前缀类按标识符边界匹配（避免 code_/node_ 类误报）；auto_renew/auto_memory/auto_dream
为已登记字段名豁免（README §6.1「官方字段名必要引用除外」）。

2026-11-18 执行期实测补充两处允许区（照抄计划版脚本会误报，均有登记）：
1. software-design/model-gateway.md §6.1「现状取证」：对旧 agentcore 标识符（acgo_metering_record）的
   必要历史引用，与 overview §6「旧标识符必要引用」同口径；设计文档不可改，A.5 不扩表，
   在防线实现侧收口。
2. docs/plans/phase-0-foundation-2026-11.md：计划文本内嵌词表原文与红验违规样本
   （词表自指＋违规样例），同 glossary A.5-5「词表自指」口径。
"""

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

WORD_PATTERNS = [
    "数字员工", "团长", "主代理", "主智能体", "租户", "点数", "费率", "IM 渠道", "登录通道",
    r"\bDE\b", r"\bKPB\b", r"\bkpb\b", r"\bSOP\b", r"\bDEK\b", r"LK-[0-9]",
]
PREFIX_PATTERNS = [
    r"(?<![A-Za-z0-9_])acgo_",
    r"(?<![A-Za-z0-9_])de_",
    r"(?<![A-Za-z0-9_])dk_",
    r"(?<![A-Za-z0-9_])act_",
    r"(?<![A-Za-z0-9_])acm_",
    r"(?<![A-Za-z0-9_])ack_",
    r"(?<![A-Za-z0-9_])acsm_",
    r"(?<![A-Za-z0-9_])auto_(?!renew\b|memory\b|dream\b)",
    r"(?<![A-Za-z0-9_])sop_",
    r"(?<![A-Za-z0-9_])aco_",
    r"(?<![A-Za-z0-9_])wd_",
]
COMBINED = re.compile("|".join(WORD_PATTERNS + PREFIX_PATTERNS))

SCAN_ROOTS = [
    "AGENTS.md", "docs/specs", "docs/design", "docs/plans", "docs/conventions", "README.md",
    "uwork-client/backend/uwork_kernel", "uwork-client/frontend/src", "uwork-server/src", "uwork-console",
]
SKIP_FILES = {
    Path("docs/specs/glossary.md"),
    Path("docs/plans/phase-0-foundation-2026-11.md"),
}
SECTION_ALLOWS = {
    Path("docs/specs/overview.md"): r"^## 6\. ",
    Path("docs/design/software-design/data-model.md"): r"^## 2\.5 ",
    Path("docs/design/software-design/model-gateway.md"): r"^## 6\.1 ",
}
SIBLING_HEADING = re.compile(r"^## ")
# 第三方与构建产物目录不属扫描面（console 落 pnpm install 后 node_modules/dist 均为第三方内容，2026-11-20 T2 红验后接线）
EXCLUDED_DIR_PARTS = {"node_modules", "dist", ".pnpm", "coverage"}
TEXT_SUFFIXES = {
    ".md", ".py", ".ts", ".tsx", ".js", ".mjs", ".json",
    ".java", ".xml", ".yml", ".yaml", ".html", ".toml", ".sql",
}


def allowed_lines(path: Path) -> set[int]:
    start = SECTION_ALLOWS.get(path.relative_to(ROOT))
    if start is None:
        return set()
    pattern = re.compile(start)
    allowed: set[int] = set()
    inside = False
    for lineno, line in enumerate(
        path.read_text(encoding="utf-8", errors="replace").splitlines(), start=1
    ):
        if not inside:
            if pattern.match(line):
                inside = True
                allowed.add(lineno)
            continue
        if SIBLING_HEADING.match(line):
            inside = False
            continue
        allowed.add(lineno)
    return allowed


def scan_files():
    for root in SCAN_ROOTS:
        base = ROOT / root
        if base.is_file():
            yield base
        elif base.is_dir():
            for f in sorted(base.rglob("*")):
                if EXCLUDED_DIR_PARTS.intersection(f.relative_to(ROOT).parts):
                    continue
                if f.is_file() and f.suffix in TEXT_SUFFIXES:
                    yield f


def main() -> int:
    violations = []
    for f in scan_files():
        if f.relative_to(ROOT) in SKIP_FILES:
            continue
        allowed = allowed_lines(f)
        for lineno, line in enumerate(
            f.read_text(encoding="utf-8", errors="replace").splitlines(), start=1
        ):
            if lineno in allowed:
                continue
            if COMBINED.search(line):
                violations.append(f"{f.relative_to(ROOT)}:{lineno}:{line.strip()[:80]}")
    if violations:
        print("GUARDRAIL-06 术语违规：")
        for v in violations:
            print(f"  {v}")
        return 1
    print("GUARDRAIL-06 通过：禁用词零命中")
    return 0


if __name__ == "__main__":
    sys.exit(main())
