#!/usr/bin/env python3
"""GUARDRAIL-16：内核单文件上限机械门。

口径真源＝架构 §9/ADR-004（2026-11-28 用户裁定取消产品层总量上限；单文件 ≤400 保留），
2026-12-25 用户裁定（ADR-042）补充：400 不是绝对——复杂文件经显式登记允许超限，
未登记的超限文件仍红；已登记项在输出中列明，不静默放行。
"""

from __future__ import annotations

import sys
from pathlib import Path

KERNEL_DIR = Path(__file__).resolve().parents[2] / "uwork-client" / "backend" / "uwork_kernel"
KERNEL_BUDGET_LIMIT: int | None = None  # None＝总量不设限
SINGLE_FILE_LIMIT = 400  # 单文件默认上限（ADR-004）
# 纯生成物（计划 §7 基线声明口径）与零行包标识不计产品层
EXCLUDED = {"runtime_paths.py", "__init__.py"}
# 允许超限的登记清单（ADR-042）：键＝相对内核根的路径，值＝登记理由。
OVER_LIMIT_REGISTERED: dict[str, str] = {
    "assembly/app.py": "装配入口：官方 create_app 接线与产品路由注册职责内聚，继续拆分会割裂装配语义（2026-12-25 用户裁定）",
    "model/config.py": "模型配置解析入口：平台/BYOK 对话、嵌入、重排与决策模型解析内聚（§9.11/§9.12/§6.5.8），继续拆分会割裂账号级默认模型解析与错误码映射（2026-12 决策模型接入登记）",
}


def evaluate(files: list[tuple[str, int]]) -> tuple[list[str], list[str]]:
    """返回（违规项, 已登记超限项）。files 为（相对内核根路径, 行数）。"""
    problems: list[str] = []
    registered: list[str] = []
    for rel_path, lines in files:
        if lines <= SINGLE_FILE_LIMIT:
            continue
        reason = OVER_LIMIT_REGISTERED.get(rel_path)
        if reason is None:
            problems.append(f"单文件超 {SINGLE_FILE_LIMIT}（未登记）：{rel_path}({lines})")
        else:
            registered.append(f"{rel_path}({lines}) —— {reason}")
    return problems, registered


def main() -> int:
    files = sorted(p for p in KERNEL_DIR.rglob("*.py") if p.name not in EXCLUDED)
    if not files:
        print("GUARDRAIL-16 失败：未找到内核产品文件（目录缺失？）")
        return 1
    counted = [(p.relative_to(KERNEL_DIR).as_posix(), count(p)) for p in files]
    total = sum(lines for _, lines in counted)
    problems: list[str] = []
    if KERNEL_BUDGET_LIMIT is not None and total > KERNEL_BUDGET_LIMIT:
        problems.append(f"产品层总量 {total} > 上限 {KERNEL_BUDGET_LIMIT}")
    over_problems, registered = evaluate(counted)
    problems.extend(over_problems)
    if problems:
        print("GUARDRAIL-16 失败：" + "；".join(problems))
        return 1
    largest = max(lines for _, lines in counted)
    print(f"GUARDRAIL-16 通过：产品层 {total}（总量不设限），单文件最大 "
          f"{largest}/{SINGLE_FILE_LIMIT}（生成物 {sorted(EXCLUDED)} 不计）")
    for item in registered:
        print(f"GUARDRAIL-16 已登记超限：{item}")
    return 0


def count(p: Path) -> int:
    return len(p.read_text(encoding="utf-8").splitlines())


if __name__ == "__main__":
    sys.exit(main())
