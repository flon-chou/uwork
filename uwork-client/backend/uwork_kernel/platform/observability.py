"""内核可观测核心（§12.3/§12.4/§12.7/§12.8）：trace 上下文、端侧行与异常钩子。"""

from __future__ import annotations

import asyncio
import contextlib
import faulthandler
import logging
import re
import sys
import threading
from collections.abc import AsyncIterator, Callable
from contextvars import ContextVar
from datetime import datetime
from pathlib import Path
from types import TracebackType
from typing import Any, TextIO

import httpx
from starlette.responses import PlainTextResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from uwork_kernel.platform import runtime_paths
from uwork_kernel.platform.safe_ids import (
    is_trace_id,
    new_trace_id,
    require_account_key,
)
from uwork_kernel.platform.safe_log import safe_error_name, safe_stack_frames

TRACE_HEADER = "x-uwork-trace-id"
TRACE_HEADER_OUTBOUND = "X-UWork-Trace-Id"
_TRACE_HEADER_BYTES = TRACE_HEADER.encode("ascii")
_NEWLINE_RE = re.compile(r"[\r\n]+")
_LEVEL_LABELS = {"WARNING": "WARN"}

_LOGGER = logging.getLogger("uwork_kernel.platform.observability")
trace_id_var: ContextVar[str | None] = ContextVar("uwork_trace_id", default=None)
_fatal_file: TextIO | None = None


def current_trace_id() -> str | None:
    value = trace_id_var.get()
    return value if is_trace_id(value) else None


def current_trace_headers() -> dict[str, str]:
    trace_id = current_trace_id()
    if trace_id is None:
        return {}
    return {TRACE_HEADER_OUTBOUND: trace_id}


def outbound_trace_headers() -> dict[str, str]:
    trace_id = current_trace_id()
    if trace_id is None:
        trace_id = new_trace_id()
        _LOGGER.warning("trace.context_missing boundary=kernel_outbound")
    return {TRACE_HEADER_OUTBOUND: trace_id}


def inject_trace_header(request: httpx.Request) -> None:
    for name, value in outbound_trace_headers().items():
        request.headers[name] = value


async def inject_trace_header_async(request: httpx.Request) -> None:
    inject_trace_header(request)


def trace_event_hooks() -> dict[str, list[Callable[[httpx.Request], Any]]]:
    return {"request": [inject_trace_header_async]}


class TraceContextFilter(logging.Filter):
    """只把已验证的 trace_id 附加到日志记录（无值不写占位）。"""

    def filter(self, record: logging.LogRecord) -> bool:
        record.__dict__["trace_id"] = current_trace_id()
        return True


class EndpointFormatter(logging.Formatter):
    """端侧单行语法：ISO-8601 毫秒带偏移、WARN 归一、CR/LF 归一。"""

    def format(self, record: logging.LogRecord) -> str:
        timestamp = (
            datetime.fromtimestamp(record.created)
            .astimezone()
            .isoformat(timespec="milliseconds")
        )
        level = _LEVEL_LABELS.get(record.levelname, record.levelname)
        message = _NEWLINE_RE.sub(" ", record.getMessage())
        line = f"{timestamp} {level} {record.name} {message}"
        trace_id = getattr(record, "trace_id", None)
        if isinstance(trace_id, str) and is_trace_id(trace_id):
            line = f"{line} trace_id={trace_id}"
        return line


def _trace_from_scope(scope: Scope) -> str | None:
    for name, value in scope.get("headers", []):
        if name.lower() == _TRACE_HEADER_BYTES:
            candidate = value.decode("latin-1")
            return candidate if is_trace_id(candidate) else None
    return None


class TraceIdMiddleware:
    """入站只采信合法 X-UWork-Trace-Id，缺失/非法即重新生成；不读取其他头。"""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        trace_id = _trace_from_scope(scope) or new_trace_id()
        header_value = trace_id.encode("ascii")
        token = trace_id_var.set(trace_id)

        async def send_with_trace(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = [
                    (name, value)
                    for name, value in message.get("headers", [])
                    if name.lower() != _TRACE_HEADER_BYTES
                ]
                headers.append((_TRACE_HEADER_BYTES, header_value))
                message = {**message, "headers": headers}
            await send(message)

        try:
            await self.app(scope, receive, send_with_trace)
        finally:
            trace_id_var.reset(token)


def fatal_dump_path(account_key: str | None) -> Path:
    key = require_account_key(account_key)
    return runtime_paths.crash_dir() / f"kernel-fatal-{key}.txt"


def install_kernel_exception_hooks(account_key: str | None) -> None:
    key = require_account_key(account_key)
    path = runtime_paths.crash_dir() / f"kernel-fatal-{key}.txt"
    path.parent.mkdir(parents=True, exist_ok=True)
    _install_faulthandler(path)
    sys.excepthook = _excepthook
    threading.excepthook = _thread_excepthook


def _install_faulthandler(path: Path) -> None:
    global _fatal_file
    if _fatal_file is not None and not _fatal_file.closed:
        with contextlib.suppress(Exception):
            faulthandler.disable()
        _fatal_file.close()
    _fatal_file = path.open("w", encoding="utf-8")
    faulthandler.enable(file=_fatal_file, all_threads=True)


def _excepthook(
    exc_type: type[BaseException],
    exc_value: BaseException,
    exc_traceback: TracebackType | None,
) -> None:
    _LOGGER.error(
        "kernel.uncaught_exception error=%s stack=%s",
        safe_error_name(exc_value),
        safe_stack_frames(exc_value),
    )


def _thread_excepthook(args: threading.ExceptHookArgs) -> None:
    exc = args.exc_value
    error_name = (
        safe_error_name(exc)
        if exc is not None
        else (args.exc_type.__name__ if args.exc_type is not None else "UnknownError")
    )
    frames = safe_stack_frames(exc) if exc is not None else ""
    _LOGGER.error(
        "kernel.thread_exception error=%s stack=%s",
        error_name,
        frames,
    )


def install_asyncio_exception_handler(loop: asyncio.AbstractEventLoop) -> None:
    loop.set_exception_handler(_asyncio_exception_handler)


def _asyncio_exception_handler(
    loop: asyncio.AbstractEventLoop,
    context: dict[str, Any],
) -> None:
    exc = context.get("exception")
    if isinstance(exc, BaseException):
        _LOGGER.error(
            "kernel.asyncio_exception error=%s stack=%s",
            safe_error_name(exc),
            safe_stack_frames(exc),
        )
        return
    _LOGGER.error("kernel.asyncio_exception")


def install_http_exception_handler(app: Any) -> None:
    """未捕获 HTTP 异常仍按 500 返回，补安全诊断（异常类名＋安全栈帧，零正文）。"""

    async def _handler(_request: Any, exc: Exception) -> PlainTextResponse:
        _LOGGER.error(
            "kernel.http_unhandled error=%s stack=%s",
            safe_error_name(exc),
            safe_stack_frames(exc),
        )
        return PlainTextResponse("Internal Server Error", status_code=500)

    app.add_exception_handler(Exception, _handler)


def install_lifespan_exception_handler(app: Any) -> None:
    original = app.router.lifespan_context

    @contextlib.asynccontextmanager
    async def wrapped(app_: Any) -> AsyncIterator[Any]:
        install_asyncio_exception_handler(asyncio.get_running_loop())
        try:
            async with original(app_) as state:
                yield state
        except Exception as exc:
            _LOGGER.error(
                "kernel.lifespan_failed error=%s stack=%s",
                safe_error_name(exc),
                safe_stack_frames(exc),
            )
            raise

    app.router.lifespan_context = wrapped
