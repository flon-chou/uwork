#!/usr/bin/env python3
"""GUARDRAIL-21：文档入库边界——入库面只有 specs/ 与 design/（无日期正典）与 conventions/ 规约细则。

带日期的战役文档（需求/设计草案，文件名含 `-20YY-MM`）裁定与登记回写正典后删除，
不入库、不叠加平行修订稿。实施计划与调研报告（docs/plans/ 与 docs/reports/）属本地过程资产，
不进版本库；过程报告与测试证据同样只落 tmp/（已 gitignore），任务结束即清理。

本门查三件事：
1. specs/ 与 design/ 无带日期战役稿；
2. docs/plans/ 与 docs/reports/ 未被 git 跟踪；
3. 入库文档不引用这两个目录（引用会让未克隆者看到不存在的目标）。
   引用判定只看正文：围栏代码块与行内代码先行剔除，同 GUARDRAIL-12 口径——
   旧仓对照表里以行内代码引用的他仓路径是文本证据而非链接。
"""

import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DATED_RE = re.compile(r"-20\d{2}-\d{2}")
LOCAL_ONLY_DIRS = ("docs/plans", "docs/reports")
# 指向本地专属目录的引用：相对链接（../plans/x.md）、字面路径（docs/plans/x.md）与裸文件名提及（plans/x.md）
REF_RE = re.compile(
    r"(?:\.\./)+(?:plans|reports)/|docs/(?:plans|reports)/|(?:^|[\s（(；;])(?:plans|reports)/[A-Za-z0-9_.\-]+\.md"
)
INBOUND_ROOTS = ("AGENTS.md", "README.md", "docs/specs", "docs/design", "docs/conventions", "docs/runbooks")
FENCED_CODE_RE = re.compile(r"```.*?(?:```|\Z)", re.DOTALL)
INLINE_CODE_RE = re.compile(r"`[^`\n]*`")


def tracked_files(prefix: str) -> list[str]:
    out = subprocess.run(
        ["git", "ls-files", prefix], cwd=ROOT, capture_output=True, text=True, check=True
    )
    return [line for line in out.stdout.splitlines() if line]


def body_text(text: str) -> str:
    """剔除围栏代码块与行内代码，保留行号对齐（块按其原行数替换为空行）。"""

    def blank_block(match: re.Match[str]) -> str:
        return "\n" * match.group(0).count("\n")

    return INLINE_CODE_RE.sub("", FENCED_CODE_RE.sub(blank_block, text))


def inbound_references() -> list[str]:
    hits: list[str] = []
    for root in INBOUND_ROOTS:
        base = ROOT / root
        files = [base] if base.is_file() else sorted(base.rglob("*.md")) if base.is_dir() else []
        for f in files:
            text = body_text(f.read_text(encoding="utf-8", errors="replace"))
            for lineno, line in enumerate(text.splitlines(), start=1):
                if REF_RE.search(line):
                    hits.append(f"{f.relative_to(ROOT)}:{lineno}")
    return hits


def main() -> int:
    violations = []
    for sub in ("design", "specs"):
        d = ROOT / "docs" / sub
        violations += [
            f"docs/{sub}/{f.name}（战役文档回写正典后删除）"
            for f in sorted(d.rglob("*.md"))
            if DATED_RE.search(f.stem)
        ]
    for prefix in LOCAL_ONLY_DIRS:
        violations += [f"{p}（本地过程资产，不入库；先 git rm -r --cached {prefix}）"
                       for p in tracked_files(prefix)]
    violations += [f"{h}（入库文档引用本地专属目录）" for h in inbound_references()]
    if violations:
        print("GUARDRAIL-21 文档入库边界违规：")
        for v in violations:
            print(f"  {v}")
        return 1
    print("GUARDRAIL-21 通过：specs/ 与 design/ 均为无日期正典，计划与调研未入库且无引用")
    return 0


if __name__ == "__main__":
    sys.exit(main())
