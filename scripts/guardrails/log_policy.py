#!/usr/bin/env python3
"""GUARDRAIL-LOG（前置版）：日志零正文与安全边界静态扫描（设计 §12.9/§12.3.2）。

只做机械静态门，不替代跨端红验（LOG-a）：
- 云端 logger 调用参数不得出现异常 message、邮件收件人/主题/正文、堆栈打印；
- 内核不得 print 充当日志、exc_info=True 或 logger.error("%s", exc) 原始异常；
- 主进程 console 不得直接传原始 error/err、响应体、DOM 文本或对象 JSON；
- 三栈 trace_id 与账号键正则形态一致；
- MdcPropagationConfig 不得使用无参 Slf4jThreadLocalAccessor（只允许复制 trace_id/job）。
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SERVER_SRC = ROOT / "uwork-server" / "src" / "main" / "java"
KERNEL_SRC = ROOT / "uwork-client" / "backend" / "uwork_kernel"
MAIN_SRC = ROOT / "uwork-client" / "frontend" / "src" / "main"
SHARED_SRC = ROOT / "uwork-client" / "frontend" / "src" / "shared"

TRACE_ID_PATTERN = r"^tr[a-z2-7]{10}$"
ACCOUNT_KEY_PATTERN = r"^[a-z2-7]{12}$"

SERVER_LOGGER_CALL = re.compile(
    r"\b(?:log|LOG|logger)\.(?:trace|debug|info|warn|error)\s*\("
)
SERVER_FORBIDDEN_IN_LOG = (
    "getMessage()",
    "message.to()",
    "message.subject()",
    "message.body()",
    "printStackTrace",
)

KERNEL_FORBIDDEN = (
    (re.compile(r"(?<![A-Za-z0-9_.])print\s*\("), "内核禁止 print 充当日志"),
    (re.compile(r"exc_info\s*=\s*True"), "内核禁止 exc_info=True（只记安全栈）"),
    (
        re.compile(r"logger\.error\(\s*[\"']%s[\"']\s*,\s*[A-Za-z_][\w.]*\s*\)"),
        "内核禁止 logger.error(\"%s\", exc) 原始异常",
    ),
)

MAIN_CONSOLE_CALL = re.compile(r"\bconsole\.(?:log|warn|error|info|debug)\s*\(")
MAIN_FORBIDDEN_IN_CONSOLE = (
    (re.compile(r",\s*(?:error|err)\s*[,)]"), "主进程 console 禁止直接传原始 error/err"),
    (re.compile(r"\.(?:text|json)\s*\("), "主进程 console 禁止传响应体"),
    (
        re.compile(r"\b(?:innerText|textContent|innerHTML)\b"),
        "主进程 console 禁止传 DOM 文本",
    ),
    (re.compile(r"JSON\.stringify\s*\("), "主进程 console 禁止传对象 JSON"),
)

NO_ARG_MDC_ACCESSOR = re.compile(r"Slf4jThreadLocalAccessor\s*\(\s*\)")
SELECTIVE_MDC_ACCESSOR = re.compile(
    r"Slf4jThreadLocalAccessor\(\s*\"trace_id\"\s*,\s*\"job\"\s*\)"
)


def line_of(text: str, index: int) -> int:
    return text.count("\n", 0, index) + 1


def call_bodies(text: str, call_pattern: re.Pattern[str]) -> list[tuple[int, str]]:
    """提取调用圆括号内文本（跳过字符串字面量内的括号），返回（行号，调用参数字串）。"""
    calls: list[tuple[int, str]] = []
    for match in call_pattern.finditer(text):
        open_idx = text.find("(", match.start())
        depth = 0
        quote: str | None = None
        escaped = False
        for i in range(open_idx, len(text)):
            ch = text[i]
            if quote is not None:
                if escaped:
                    escaped = False
                elif ch == "\\":
                    escaped = True
                elif ch == quote:
                    quote = None
            elif ch in "\"'`":
                quote = ch
            elif ch == "(":
                depth += 1
            elif ch == ")":
                depth -= 1
                if depth == 0:
                    calls.append((line_of(text, match.start()), text[open_idx : i + 1]))
                    break
    return calls


def rel(path: Path) -> str:
    return path.relative_to(ROOT).as_posix()


def scan_server(problems: list[str]) -> None:
    for path in sorted(SERVER_SRC.rglob("*.java")):
        text = path.read_text(encoding="utf-8")
        calls = call_bodies(text, SERVER_LOGGER_CALL)
        reported_print_stack: set[int] = set()
        for lineno, body in calls:
            for token in SERVER_FORBIDDEN_IN_LOG:
                if token in body:
                    problems.append(
                        f"{rel(path)}:{lineno}: 日志调用含禁用内容 {token}"
                    )
                    if token == "printStackTrace":
                        reported_print_stack.add(lineno)
        for lineno, line in enumerate(text.splitlines(), 1):
            if "printStackTrace" in line and lineno not in reported_print_stack:
                problems.append(f"{rel(path)}:{lineno}: 禁止 printStackTrace")


def scan_kernel(problems: list[str]) -> None:
    for path in sorted(KERNEL_SRC.rglob("*.py")):
        text = path.read_text(encoding="utf-8")
        for pattern, reason in KERNEL_FORBIDDEN:
            for match in pattern.finditer(text):
                problems.append(f"{rel(path)}:{line_of(text, match.start())}: {reason}")


def scan_main(problems: list[str]) -> None:
    for path in sorted(MAIN_SRC.rglob("*.ts")):
        if "__tests__" in path.parts:
            continue
        text = path.read_text(encoding="utf-8")
        for lineno, body in call_bodies(text, MAIN_CONSOLE_CALL):
            for pattern, reason in MAIN_FORBIDDEN_IN_CONSOLE:
                if pattern.search(body):
                    problems.append(f"{rel(path)}:{lineno}: {reason}")


def extract_pattern(text: str, kind: str, name: str | None) -> tuple[str, int] | None:
    if kind == "python":
        match = re.search(
            rf"{name}\s*=\s*re\.compile\(\s*r?[\"']([^\"']+)[\"']\s*\)", text
        )
    elif kind == "ts":
        match = re.search(rf"{name}\s*=\s*/([^/\n]+)/", text)
    else:
        match = re.search(r"Pattern\.compile\(\s*\"([^\"]+)\"\s*\)", text)
    if match is None:
        return None
    return match.group(1), line_of(text, match.start())


def scan_shared_patterns(problems: list[str]) -> None:
    checks = (
        (KERNEL_SRC / "platform" / "safe_ids.py", "python", "TRACE_ID_PATTERN",
         TRACE_ID_PATTERN, "trace_id"),
        (KERNEL_SRC / "platform" / "safe_ids.py", "python", "ACCOUNT_KEY_PATTERN",
         ACCOUNT_KEY_PATTERN, "账号键"),
        (SHARED_SRC / "safe-ids.ts", "ts", "TRACE_ID_PATTERN",
         TRACE_ID_PATTERN, "trace_id"),
        (SHARED_SRC / "safe-ids.ts", "ts", "ACCOUNT_KEY_PATTERN",
         ACCOUNT_KEY_PATTERN, "账号键"),
        (SERVER_SRC / "com" / "uwork" / "server" / "common" / "TraceIds.java",
         "java", None, TRACE_ID_PATTERN, "trace_id"),
        (SERVER_SRC / "com" / "uwork" / "server" / "common" / "ShortId.java",
         "java", None, ACCOUNT_KEY_PATTERN, "账号键"),
    )
    for path, kind, name, expected, label in checks:
        if not path.is_file():
            problems.append(f"{rel(path)}: 缺少{label}正则真源文件")
            continue
        found = extract_pattern(path.read_text(encoding="utf-8"), kind, name)
        if found is None:
            problems.append(f"{rel(path)}: 未找到{label}正则定义")
            continue
        actual, lineno = found
        if actual != expected:
            problems.append(
                f"{rel(path)}:{lineno}: {label}正则 {actual!r} 与共享契约 {expected!r} 不一致"
            )


def scan_mdc_config(problems: list[str]) -> None:
    path = SERVER_SRC / "com" / "uwork" / "server" / "config" / "MdcPropagationConfig.java"
    if not path.is_file():
        problems.append(f"{rel(path)}: 缺少选择性 MDC 传播配置")
        return
    text = path.read_text(encoding="utf-8")
    match = NO_ARG_MDC_ACCESSOR.search(text)
    if match is not None:
        problems.append(
            f"{rel(path)}:{line_of(text, match.start())}: 禁止无参 Slf4jThreadLocalAccessor()"
        )
    if SELECTIVE_MDC_ACCESSOR.search(text) is None:
        problems.append(
            f"{rel(path)}: 须显式登记 Slf4jThreadLocalAccessor(\"trace_id\", \"job\")"
        )


def main() -> int:
    problems: list[str] = []
    scan_server(problems)
    scan_kernel(problems)
    scan_main(problems)
    scan_shared_patterns(problems)
    scan_mdc_config(problems)
    if problems:
        print("GUARDRAIL-LOG 日志安全静态门失败：")
        for problem in problems:
            print(f"  {problem}")
        return 1
    print("GUARDRAIL-LOG 通过：日志零正文与共享安全边界无违规")
    return 0


if __name__ == "__main__":
    sys.exit(main())
