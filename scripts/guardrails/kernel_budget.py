#!/usr/bin/env python3
"""GUARDRAIL-16：内核预算与单文件上限机械门（2026-11-23 TC-1 裁定选项 B 落地）。

口径真源＝架构 §9/ADR-004（2026-11-23 用户裁定上限 3,500→9,600；2026-11-25 上调至 9,650）：
- 产品层总量 = uwork_kernel/*.py 的 wc -l 求和，剔除纯生成物与零行包标识；
- 单文件 ≤400；测试不在包内天然不计。
"""

from __future__ import annotations

import sys
from pathlib import Path

KERNEL_DIR = Path(__file__).resolve().parents[2] / "uwork-client" / "backend" / "uwork_kernel"
KERNEL_BUDGET_LIMIT = 9650  # 总上限（2026-11-23 TC-1 为 9,600，2026-11-25 用户裁定上调）
SINGLE_FILE_LIMIT = 400  # 单文件上限（ADR-004）
# 纯生成物（计划 §7 基线声明口径）与零行包标识不计产品层
EXCLUDED = {"runtime_paths.py", "__init__.py"}


def main() -> int:
    files = sorted(p for p in KERNEL_DIR.glob("*.py") if p.name not in EXCLUDED)
    if not files:
        print("GUARDRAIL-16 失败：未找到内核产品文件（目录缺失？）")
        return 1
    total = sum(count(p) for p in files)
    over = [(p.name, count(p)) for p in files if count(p) > SINGLE_FILE_LIMIT]
    problems: list[str] = []
    if total > KERNEL_BUDGET_LIMIT:
        problems.append(f"产品层总量 {total} > 上限 {KERNEL_BUDGET_LIMIT}")
    if over:
        problems.append("单文件超 400：" + "、".join(f"{n}({c})" for n, c in over))
    if problems:
        print("GUARDRAIL-16 失败：" + "；".join(problems))
        return 1
    print(f"GUARDRAIL-16 通过：产品层 {total}/{KERNEL_BUDGET_LIMIT}，单文件最大 "
          f"{max(count(p) for p in files)}/{SINGLE_FILE_LIMIT}（生成物 {sorted(EXCLUDED)} 不计）")
    return 0


def count(p: Path) -> int:
    return len(p.read_text(encoding="utf-8").splitlines())


if __name__ == "__main__":
    sys.exit(main())
