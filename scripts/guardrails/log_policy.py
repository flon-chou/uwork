#!/usr/bin/env python3
"""GUARDRAIL-LOG-01：日志零正文、安全边界与生成点静态门（设计 §12.9/§12.11）。

只做机械静态门，不替代跨端红验（LOG-a，待授权）：
- 云端 logger 调用参数不得出现异常 message、邮件收件人/主题/正文、堆栈打印；
- 内核不得 print 充当日志、exc_info=True 或 logger.error("%s", exc) 原始异常；
- 主进程 console/mainLog 不得直接传原始 error/err、响应体、DOM 文本、对象 JSON 或 stderr 原文；
- 三栈 trace_id 与账号键正则形态一致；
- MdcPropagationConfig 不得使用无参 Slf4jThreadLocalAccessor（只允许复制 trace_id/job）；
- 内核与客户端不得引用 X-UWork-Reply-Id 作为日志/trace 上下文，TraceIdFilter 只读 TraceContext.HEADER；
- trace_id 生成调用只在入口边界（LOG-c），业务表迁移链不含 trace_id 列；
- formatScalar 不对 unknown 使用 String()，writeKernelExitEvidence 不把 stderr 原文写入文件；
- uwork-console 无日志上报标识与上报端点（LOG-k）。
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SERVER_SRC = ROOT / "uwork-server" / "src" / "main" / "java"
MIGRATION_SRC = ROOT / "uwork-server" / "src" / "main" / "resources" / "db" / "migration"
KERNEL_SRC = ROOT / "uwork-client" / "backend" / "uwork_kernel"
CLIENT_SRC = ROOT / "uwork-client" / "frontend" / "src"
MAIN_SRC = CLIENT_SRC / "main"
SHARED_SRC = CLIENT_SRC / "shared"
CONSOLE_SRC = ROOT / "uwork-console" / "src"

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

MAIN_LOG_CALL = re.compile(r"\bmainLog\s*\(")
MAIN_FORBIDDEN_IN_LOG = (
    (
        re.compile(r"\b(?:error|err|reason)\s*\.\s*(?:message|stack)\b"),
        "主进程 mainLog 禁止传原始异常 message/stack",
    ),
    (re.compile(r"\bJSON\.stringify\s*\("), "主进程 mainLog 禁止传对象 JSON"),
    (re.compile(r"\b(?:stderrTail|stderr_tail)\b|\btail\b"), "主进程 mainLog 禁止传 stderr 原文"),
    (re.compile(r"\.\s*(?:text|json)\s*\("), "主进程 mainLog 禁止传响应体"),
)

NO_ARG_MDC_ACCESSOR = re.compile(r"Slf4jThreadLocalAccessor\s*\(\s*\)")
SELECTIVE_MDC_ACCESSOR = re.compile(
    r"Slf4jThreadLocalAccessor\(\s*\"trace_id\"\s*,\s*\"job\"\s*\)"
)

REPLY_HEADER_TOKEN = re.compile(r"x-uwork-reply-id", re.IGNORECASE)

CONSOLE_FORBIDDEN = (
    (re.compile(r"\breportRendererError\b"), "控制台不得调用 reportRendererError"),
    (re.compile(r"diagnostics:renderer-error"), "控制台不得引用 diagnostics:renderer-error 通道"),
    (
        re.compile(r"\buwork\s*(?:\?\.|\.)\s*diagnostics\b"),
        "控制台不得访问 window.uwork.diagnostics",
    ),
    (re.compile(r"\bsendBeacon\s*\("), "控制台不得通过 sendBeacon 上报日志"),
    (
        re.compile(
            r"[\"'`][^\"'`\n]*/(?:logs?|log[-_]?report|log/collect|diagnostics)(?:[/?\"'`]|$)"
        ),
        "控制台不得包含日志上报端点",
    ),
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


def function_body_lines(text: str, name: str) -> tuple[int, list[str]] | None:
    """按顶层缩进闭合的花括号提取函数体，返回（起始行号，函数体行列表）。"""
    lines = text.splitlines()
    signature = re.compile(
        rf"\b(?:function\s+{re.escape(name)}\b|{re.escape(name)}\s*=\s*(?:async\s*)?\()"
    )
    start = next((i for i, line in enumerate(lines) if signature.search(line)), None)
    if start is None:
        return None
    depth = 0
    started = False
    for end in range(start, len(lines)):
        line = lines[end]
        depth += line.count("{") - line.count("}")
        if "{" in line:
            started = True
        if started and depth <= 0:
            return start + 1, lines[start : end + 1]
    return None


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
        for lineno, body in call_bodies(text, MAIN_LOG_CALL):
            for pattern, reason in MAIN_FORBIDDEN_IN_LOG:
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


def scan_reply_context_isolation(problems: list[str]) -> None:
    # 网关归属头 X-UWork-Reply-Id 属业务协议（§5.6/§6.9），只在日志/trace 上下文模块禁用
    kernel_paths = (
        KERNEL_SRC / "platform" / "observability.py",
        KERNEL_SRC / "platform" / "lifecycle.py",
    )
    for path in kernel_paths:
        if not path.is_file():
            problems.append(f"{rel(path)}: 缺少内核日志/trace 模块")
            continue
        text = path.read_text(encoding="utf-8")
        match = REPLY_HEADER_TOKEN.search(text)
        if match is not None:
            problems.append(
                f"{rel(path)}:{line_of(text, match.start())}: "
                "不得引用 X-UWork-Reply-Id 作为日志/trace 上下文"
            )
    for path in sorted(CLIENT_SRC.rglob("*")):
        if path.suffix not in (".ts", ".tsx") or "__tests__" in path.parts:
            continue
        text = path.read_text(encoding="utf-8")
        match = REPLY_HEADER_TOKEN.search(text)
        if match is not None:
            problems.append(
                f"{rel(path)}:{line_of(text, match.start())}: "
                "不得引用 X-UWork-Reply-Id 作为日志/trace 上下文"
            )

    path = SERVER_SRC / "com" / "uwork" / "server" / "common" / "TraceIdFilter.java"
    if not path.is_file():
        problems.append(f"{rel(path)}: 缺少 TraceIdFilter")
        return
    text = path.read_text(encoding="utf-8")
    reads = list(re.finditer(r"\.getHeader\s*\(([^)]*)\)", text))
    if not reads:
        problems.append(f"{rel(path)}: TraceIdFilter 须读取 TraceContext.HEADER")
    for match in reads:
        if "TraceContext.HEADER" not in match.group(1):
            problems.append(
                f"{rel(path)}:{line_of(text, match.start())}: "
                "TraceIdFilter 只允许读取 TraceContext.HEADER"
            )
    if re.search(r"\.getHeaderNames\s*\(|\.getHeaders\s*\(", text):
        problems.append(f"{rel(path)}: TraceIdFilter 不得枚举或读取其他入站头")


def scan_client_boundaries(problems: list[str]) -> None:
    logging_path = MAIN_SRC / "logging.ts"
    if not logging_path.is_file():
        problems.append(f"{rel(logging_path)}: 缺少主进程 logger 模块")
    else:
        found = function_body_lines(logging_path.read_text(encoding="utf-8"), "formatScalar")
        if found is None:
            problems.append(f"{rel(logging_path)}: 未找到 formatScalar")
        else:
            start_line, body = found
            has_fallback = False
            for offset, line in enumerate(body):
                lineno = start_line + offset
                if re.search(r"\breturn\s+null\b", line):
                    has_fallback = True
                if (
                    re.search(r"\bString\s*\(", line)
                    and 'typeof value === "number"' not in line
                ):
                    problems.append(
                        f"{rel(logging_path)}:{lineno}: formatScalar 不得对 unknown 使用 String()"
                    )
            if not has_fallback:
                problems.append(f"{rel(logging_path)}: formatScalar 须对非标量回落 null")

    cleanup_path = MAIN_SRC / "log-cleanup.ts"
    if not cleanup_path.is_file():
        problems.append(f"{rel(cleanup_path)}: 缺少日志清理模块")
    else:
        found = function_body_lines(
            cleanup_path.read_text(encoding="utf-8"), "writeKernelExitEvidence"
        )
        if found is None:
            problems.append(f"{rel(cleanup_path)}: 未找到 writeKernelExitEvidence")
        else:
            start_line, body = found
            body_text = "\n".join(body)
            for token in ("stderr_tail_bytes", "stderr_tail_sha256", 'createHash("sha256")'):
                if token not in body_text:
                    problems.append(
                        f"{rel(cleanup_path)}: writeKernelExitEvidence 缺少安全元数据 {token}"
                    )
            safe_uses = (
                'typeof evidence.stderrTail === "string"',
                "Buffer.byteLength(tail,",
                'createHash("sha256").update(tail,',
            )
            for offset, line in enumerate(body):
                lineno = start_line + offset
                if line.strip().startswith(("*", "//")):
                    continue
                if "stderrTail" in line or re.search(r"\btail\b", line):
                    if not any(marker in line for marker in safe_uses):
                        problems.append(
                            f"{rel(cleanup_path)}:{lineno}: "
                            "writeKernelExitEvidence 不得把 stderr 原文写入文件"
                        )


def scan_trace_generation_points(problems: list[str]) -> None:
    allowed_kernel = {
        (KERNEL_SRC / "platform" / "observability.py").resolve(),
        (KERNEL_SRC / "platform" / "safe_ids.py").resolve(),
    }
    for path in sorted(KERNEL_SRC.rglob("*.py")):
        text = path.read_text(encoding="utf-8")
        for match in re.finditer(r"\bnew_trace_id\s*\(", text):
            line_start = text.rfind("\n", 0, match.start()) + 1
            if re.search(r"\bdef\s+$", text[line_start : match.start()]):
                continue
            if path.resolve() in allowed_kernel:
                continue
            problems.append(
                f"{rel(path)}:{line_of(text, match.start())}: "
                "trace_id 生成调用只允许在入口边界"
            )

    trace_ts = (MAIN_SRC / "trace.ts").resolve()
    for path in sorted(CLIENT_SRC.rglob("*.ts")) + sorted(CLIENT_SRC.rglob("*.tsx")):
        if "__tests__" in path.parts:
            continue
        text = path.read_text(encoding="utf-8")
        for match in re.finditer(r"\bnewTraceId\s*\(", text):
            line_start = text.rfind("\n", 0, match.start()) + 1
            if re.search(r"\bfunction\s+$", text[line_start : match.start()]):
                continue
            if path.resolve() == trace_ts:
                continue
            problems.append(
                f"{rel(path)}:{line_of(text, match.start())}: "
                "trace_id 生成调用只允许在 main/trace.ts 出站包装"
            )
        if MAIN_SRC not in path.parents and "withTraceHeader" in text:
            problems.append(f"{rel(path)}: 只有主进程出站包装可写 X-UWork-Trace-Id")

    for path in sorted(SERVER_SRC.rglob("*.java")):
        text = path.read_text(encoding="utf-8")
        for match in re.finditer(r"\bTraceIds\.generate\s*\(", text):
            if path.name == "TraceContext.java":
                continue
            problems.append(
                f"{rel(path)}:{line_of(text, match.start())}: "
                "TraceIds.generate 只允许在 TraceContext 入口边界调用"
            )
        for match in re.finditer(r"\bTraceContext\.generate\s*\(", text):
            if path.name == "TraceIdFilter.java":
                continue
            problems.append(
                f"{rel(path)}:{line_of(text, match.start())}: "
                "TraceContext.generate 只允许在 TraceIdFilter 入口调用"
            )

    if MIGRATION_SRC.is_dir():
        for path in sorted(MIGRATION_SRC.rglob("*.sql")):
            text = path.read_text(encoding="utf-8")
            match = re.search(r"\btrace_id\b", text, re.IGNORECASE)
            if match is not None:
                problems.append(
                    f"{rel(path)}:{line_of(text, match.start())}: 业务表迁移不得包含 trace_id 列"
                )
    else:
        problems.append(f"{rel(MIGRATION_SRC)}: 缺少云端迁移目录")


def scan_console(problems: list[str]) -> None:
    if not CONSOLE_SRC.is_dir():
        problems.append(f"{rel(CONSOLE_SRC)}: 缺少控制台源码目录")
        return
    for path in sorted(CONSOLE_SRC.rglob("*")):
        if path.suffix not in (".ts", ".tsx", ".js", ".jsx"):
            continue
        if any(part in {"node_modules", "dist"} for part in path.parts):
            continue
        text = path.read_text(encoding="utf-8")
        for pattern, reason in CONSOLE_FORBIDDEN:
            for match in pattern.finditer(text):
                problems.append(f"{rel(path)}:{line_of(text, match.start())}: {reason}")


def main() -> int:
    problems: list[str] = []
    scan_server(problems)
    scan_kernel(problems)
    scan_main(problems)
    scan_shared_patterns(problems)
    scan_mdc_config(problems)
    scan_reply_context_isolation(problems)
    scan_client_boundaries(problems)
    scan_trace_generation_points(problems)
    scan_console(problems)
    if problems:
        print("GUARDRAIL-LOG-01 日志安全静态门失败：")
        for problem in problems:
            print(f"  {problem}")
        return 1
    print("GUARDRAIL-LOG-01 通过：日志零正文、生成点边界、安全边界与控制台无产均无违规")
    return 0


if __name__ == "__main__":
    sys.exit(main())
