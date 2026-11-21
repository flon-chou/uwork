#!/usr/bin/env python3
"""GUARDRAIL-14 依赖方向与官方源码边界：
客户端后端（uwork-client/backend）产品层禁导入 agentscope 私有模块与 monkeypatch；
渲染层禁导入 electron；uwork-server 与 uwork-console 禁引用 uwork-client 资产；
console 域分层单向（domains → components/theme/api/layout，禁反向）。哨兵测试的私有导入不在本扫描面（tests/ 排除）。
"""

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

# 第三方与构建产物目录不属扫描面（与 terms.py 同口径，2026-11-20 T2 接线）
EXCLUDED_DIR_PARTS = {"node_modules", "dist", ".pnpm", "coverage"}


def violations() -> list[str]:
    found = []

    private_import = re.compile(r"(?:from|import)\s+agentscope(?:\.[A-Za-z0-9_]+)*\._")
    for f in (ROOT / "uwork-client/backend/uwork_kernel").rglob("*.py"):
        for lineno, line in enumerate(f.read_text(encoding="utf-8").splitlines(), 1):
            if private_import.search(line):
                found.append(f"{f.relative_to(ROOT)}:{lineno}: 私有模块导入 {line.strip()[:80]}")
            if "monkeypatch" in line:
                found.append(f"{f.relative_to(ROOT)}:{lineno}: monkeypatch {line.strip()[:80]}")

    electron_import = re.compile(r"(?:from\s+['\"]electron|require\(['\"]electron)")
    renderer = ROOT / "uwork-client/frontend/src/renderer"
    if renderer.is_dir():
        for f in renderer.rglob("*"):
            if f.is_file() and f.suffix in {".ts", ".tsx", ".js", ".jsx"}:
                for lineno, line in enumerate(f.read_text(encoding="utf-8").splitlines(), 1):
                    if electron_import.search(line):
                        found.append(f"{f.relative_to(ROOT)}:{lineno}: 渲染层导入 electron")

    cross_ref = re.compile(r"\.\./kernel|\.\./uwork-client|uwork_kernel")
    for directory in ("uwork-server", "uwork-console"):
        d = ROOT / directory
        if not d.is_dir():
            continue
        for f in d.rglob("*"):
            if EXCLUDED_DIR_PARTS.intersection(f.relative_to(ROOT).parts):
                continue
            if f.is_file() and f.suffix in {".java", ".xml", ".yml", ".yaml", ".ts", ".tsx", ".json"}:
                for lineno, line in enumerate(f.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
                    if cross_ref.search(line):
                        found.append(f"{f.relative_to(ROOT)}:{lineno}: 跨资产引用 {line.strip()[:80]}")

    # console 域分层单向（console-ui.md §2：domains → components/theme/api/layout；共享层禁反向 import domains）
    console = ROOT / "uwork-console/src"
    shared_layer = re.compile(r"(?:from|import)\s+['\"]@?/?\.{0,2}/?(?:\.\./)*(?:domains|.*?/domains)/")
    if console.is_dir():
        for layer in ("components", "theme", "api", "layout"):
            for f in (console / layer).rglob("*"):
                if not (f.is_file() and f.suffix in {".ts", ".tsx"}):
                    continue
                for lineno, line in enumerate(f.read_text(encoding="utf-8").splitlines(), 1):
                    if shared_layer.search(line):
                        found.append(
                            f"{f.relative_to(ROOT)}:{lineno}: 共享层 {layer} 反向导入 domains {line.strip()[:80]}"
                        )
    return found


def main() -> int:
    found = violations()
    if found:
        print("GUARDRAIL-14 依赖方向违规：")
        for v in found:
            print(f"  {v}")
        return 1
    print("GUARDRAIL-14 通过：依赖方向与官方边界无违规")
    return 0


if __name__ == "__main__":
    sys.exit(main())
