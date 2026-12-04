#!/usr/bin/env python3
"""GUARDRAIL-21：文档入库边界——specs/ 与 design/ 只留无日期正典，reports/ 只留调研报告。

带日期的战役文档（需求/设计草案，文件名含 `-20YY-MM`）裁定与登记回写正典后删除，
不入库、不叠加平行修订稿；过程报告（verify/audit/acceptance 等）与测试证据不入库，
任务期间放 tmp/（已 gitignore），任务结束即清理。plans/ 的日期命名属计划体裁的正常命名，不在本门范围。
"""

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DATED_RE = re.compile(r"-20\d{2}-\d{2}")


def main() -> int:
    violations = []
    for sub in ("design", "specs"):
        d = ROOT / "docs" / sub
        violations += [
            f"docs/{sub}/{f.name}（战役文档回写正典后删除）"
            for f in sorted(d.rglob("*.md"))
            if DATED_RE.search(f.stem)
        ]
    reports = ROOT / "docs" / "reports"
    violations += [
        f"docs/reports/{f.name}（过程报告不入库；任务期间 tmp/，结束即清理）"
        for f in sorted(reports.glob("*.md"))
        if not f.name.startswith("research-")
    ]
    if violations:
        print("GUARDRAIL-21 文档入库边界违规：")
        for v in violations:
            print(f"  {v}")
        return 1
    print("GUARDRAIL-21 通过：specs/ 与 design/ 均为无日期正典，reports/ 均为调研报告")
    return 0


if __name__ == "__main__":
    sys.exit(main())