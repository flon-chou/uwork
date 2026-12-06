#!/usr/bin/env python3
"""GUARDRAIL-22：内核模块测试映射门（阶段 0 结构原则④「测试与源码同源」）。

三条口径：
1. 无死代码：每个源模块必须可从 uwork_kernel.assembly.app 的导入闭包到达；
2. 无静默缺口：每个源模块必须被至少一个 tests/**/test_*.py 直接导入；
3. 缺口须显式登记：未直接导入的模块必须在 tests/coverage_map.py 的 INDIRECT 表
   登记「覆盖测试＋机制」，且该覆盖测试的 uwork_kernel 导入闭包确实含此模块；
   已直接导入却仍登记＝条目过期，同样报错。

须在内核环境（Python 3.12）下运行：源文件含 3.12 语法，系统 python3 无法解析。
"""

from __future__ import annotations

import ast
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[2] / "uwork-client" / "backend"
KERNEL_DIR = BACKEND / "uwork_kernel"
TESTS_DIR = BACKEND / "tests"
REGISTRY = TESTS_DIR / "coverage_map.py"
APP_MODULE = "uwork_kernel.assembly.app"


def module_name(path: Path) -> str:
    return ".".join(path.relative_to(BACKEND).with_suffix("").parts)


def package_of(path: Path, module: str) -> str:
    return module if path.name == "__init__.py" else module.rsplit(".", 1)[0]


def imported_names(path: Path, module: str) -> set[str]:
    """模块内全部导入目标（含相对导入解析、from X import a/b 的子模块形态）。"""
    package = package_of(path, module)
    names: set[str] = set()
    for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
        if isinstance(node, ast.Import):
            names.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            if node.level:
                parts = package.split(".")
                base = ".".join(parts[: len(parts) - node.level + 1])
            else:
                base = node.module or ""
            names.add(base)
            names.update(f"{base}.{alias.name}" for alias in node.names)
    return names


def closure(graph: dict[str, set[str]], seeds: set[str]) -> set[str]:
    """从种子名出发在源模块图上的可达集（不含种子自身）。"""
    seen: set[str] = set()
    stack = list(seeds)
    while stack:
        for dep in graph.get(stack.pop(), ()):
            if dep in graph and dep not in seen:
                seen.add(dep)
                stack.append(dep)
    return seen


def load_registry() -> dict[str, tuple[str, str]]:
    tree = ast.parse(REGISTRY.read_text(encoding="utf-8"))
    for node in tree.body:
        target = None
        if isinstance(node, ast.Assign):
            target = node.targets[0]
        elif isinstance(node, ast.AnnAssign):
            target = node.target
        if isinstance(target, ast.Name) and target.id == "INDIRECT":
            return ast.literal_eval(node.value)
    raise SystemExit("GUARDRAIL-22 失败：tests/coverage_map.py 缺 INDIRECT 表")


def main() -> int:
    sources = {
        module_name(p): p
        for p in KERNEL_DIR.rglob("*.py")
        if p.name != "__init__.py"
    }
    if not sources:
        print("GUARDRAIL-22 失败：未找到内核源模块（目录缺失？）")
        return 1
    graph = {m: imported_names(p, m) for m, p in sources.items()}

    test_files = sorted(TESTS_DIR.rglob("test_*.py"))
    test_imports = {t: imported_names(t, module_name(t)) for t in test_files}
    direct: dict[str, set[str]] = {m: set() for m in sources}
    for test, names in test_imports.items():
        for name in names:
            if name in direct:
                direct[name].add(test.relative_to(BACKEND).as_posix())

    problems: list[str] = []

    unreachable = sorted(set(sources) - closure(graph, {APP_MODULE}))
    if unreachable:
        problems.append("不可从 build_app 到达（死代码）：" + "、".join(unreachable))

    registry = load_registry()
    for module, entry in registry.items():
        if module not in sources:
            problems.append(f"登记了不存在的模块：{module}")
            continue
        if direct[module]:
            problems.append(f"登记已过期（已有直接导入）：{module}")
        covering = entry[0]
        if not (BACKEND / covering).is_file():
            problems.append(f"{module} 的覆盖测试不存在：{covering}")
            continue
        reached = closure(graph, test_imports[BACKEND / covering])
        if module not in reached:
            problems.append(f"{module} 不在 {covering} 的导入闭包内（登记不实）")

    unregistered = sorted(m for m in sources if not direct[m] and m not in registry)
    if unregistered:
        problems.append("无直接导入且未登记：" + "、".join(unregistered))

    if problems:
        for problem in problems:
            print("GUARDRAIL-22 失败：" + problem)
        return 1
    registered = len(registry)
    print(
        f"GUARDRAIL-22 通过：源模块 {len(sources)}（全部 build_app 可达），"
        f"直接导入 {len(sources) - registered}，显式登记间接覆盖 {registered}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
