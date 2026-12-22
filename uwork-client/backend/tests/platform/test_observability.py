"""内核运行日志核心（§12.3/§12.4/§12.7/§12.8）：trace 上下文、端侧行与异常钩子。"""

from __future__ import annotations

import asyncio
import contextlib
import faulthandler
import logging
import re
import sys
import threading
from collections.abc import AsyncIterator, Iterator
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI, Request

from uwork_kernel.model.gateway import gateway_headers
from uwork_kernel.platform import observability
from uwork_kernel.platform.lifecycle import configure_kernel_logging
from uwork_kernel.platform.observability import (
    TRACE_HEADER,
    EndpointFormatter,
    TraceContextFilter,
    TraceIdMiddleware,
    current_trace_headers,
    current_trace_id,
    fatal_dump_path,
    inject_trace_header,
    install_asyncio_exception_handler,
    install_kernel_exception_hooks,
    install_lifespan_exception_handler,
    outbound_trace_headers,
    trace_event_hooks,
    trace_id_var,
)
from uwork_kernel.platform.safe_ids import is_trace_id
from uwork_kernel.transport.client import OfficialClient

ACCOUNT = "qz4m2xk7ab3c"


@pytest.fixture(autouse=True)
def data_root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Path]:
    root = tmp_path / "data-root"
    root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(root))
    monkeypatch.delenv("UWORK_LOG_LEVEL", raising=False)
    root_logger = logging.getLogger()
    original_root_level = root_logger.level
    kernel_logger = logging.getLogger("uwork_kernel")
    original_kernel_level = kernel_logger.level
    original_sys_hook = sys.excepthook
    original_thread_hook = threading.excepthook
    yield root
    for handler in list(root_logger.handlers):
        if isinstance(handler.formatter, EndpointFormatter):
            root_logger.removeHandler(handler)
            handler.close()
    root_logger.setLevel(original_root_level)
    kernel_logger.setLevel(original_kernel_level)
    sys.excepthook = original_sys_hook
    threading.excepthook = original_thread_hook
    if observability._fatal_file is not None:
        handle = observability._fatal_file
        observability._fatal_file = None
        with contextlib.suppress(Exception):
            faulthandler.disable()
        handle.close()
        with contextlib.suppress(Exception):
            faulthandler.enable(file=sys.__stderr__)


def _flush_endpoint_handlers() -> None:
    for handler in logging.getLogger().handlers:
        if isinstance(handler.formatter, EndpointFormatter):
            handler.flush()


def _probe_app() -> FastAPI:
    app = FastAPI()

    @app.get("/probe")
    async def probe() -> dict[str, str | None]:
        logging.getLogger("uwork_kernel.platform.probe").info("probe.request")
        return {"trace_id": current_trace_id()}

    app.add_middleware(TraceIdMiddleware)
    return app


async def test_middleware_accepts_valid_trace_and_regenerates_invalid() -> None:
    transport = httpx.ASGITransport(app=_probe_app())
    async with httpx.AsyncClient(transport=transport, base_url="http://kernel") as client:
        valid = await client.get("/probe", headers={"X-UWork-Trace-Id": "tra2bcdefghj"})
        assert valid.headers[TRACE_HEADER] == "tra2bcdefghj"
        assert valid.json() == {"trace_id": "tra2bcdefghj"}

        invalid_raw = "BAD-Trace-Marker!"
        invalid = await client.get("/probe", headers={"X-UWork-Trace-Id": invalid_raw})
        generated = invalid.headers[TRACE_HEADER]
        assert is_trace_id(generated)
        assert generated != invalid_raw
        assert invalid.json() == {"trace_id": generated}
        assert invalid_raw not in invalid.text
        assert all(invalid_raw not in value for value in invalid.headers.values())

        missing = await client.get("/probe")
        assert is_trace_id(missing.headers[TRACE_HEADER])
    assert current_trace_id() is None


async def test_middleware_does_not_bind_reply_id(caplog: pytest.LogCaptureFixture) -> None:
    marker = "reply-marker-secret"
    transport = httpx.ASGITransport(app=_probe_app())
    with caplog.at_level(logging.INFO, logger="uwork_kernel.platform.probe"):
        async with httpx.AsyncClient(transport=transport, base_url="http://kernel") as client:
            response = await client.get(
                "/probe",
                headers={
                    "X-UWork-Trace-Id": "tra2bcdefghj",
                    "X-UWork-Reply-Id": marker,
                    "reply_id": marker,
                },
            )
    assert response.json() == {"trace_id": "tra2bcdefghj"}
    assert response.headers[TRACE_HEADER] == "tra2bcdefghj"
    assert all(
        marker not in f"{name}:{value}" for name, value in response.headers.items()
    )
    assert marker not in response.text
    assert caplog.records
    for record in caplog.records:
        assert not hasattr(record, "reply_id")
        assert marker not in record.getMessage()


def test_formatter_is_single_line_and_does_not_echo_message_newline() -> None:
    record = logging.LogRecord(
        name="uwork_kernel.platform.test",
        level=logging.WARNING,
        pathname=__file__,
        lineno=1,
        msg="event.start\nnext\rline",
        args=(),
        exc_info=None,
    )
    token = trace_id_var.set("tra2bcdefghj")
    try:
        TraceContextFilter().filter(record)
    finally:
        trace_id_var.reset(token)
    line = EndpointFormatter().format(record)
    assert "\n" not in line and "\r" not in line
    assert " WARN " in line
    assert "WARNING" not in line
    assert "event.start next line" in line
    assert "trace_id=tra2bcdefghj" in line
    assert re.match(
        r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2} WARN ",
        line,
    )

    bare = logging.LogRecord(
        name="uwork_kernel.platform.test",
        level=logging.INFO,
        pathname=__file__,
        lineno=1,
        msg="plain.event",
        args=(),
        exc_info=None,
    )
    bare_line = EndpointFormatter().format(bare)
    assert bare_line.endswith(" plain.event")
    assert "trace_id" not in bare_line
    assert "None" not in bare_line


def test_kernel_log_uses_single_file(data_root: Path) -> None:
    first = configure_kernel_logging(ACCOUNT)
    second = configure_kernel_logging(None)
    assert first == data_root / "logs" / "kernel.log"
    assert second == first


def test_invalid_log_level_does_not_echo_raw_value(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    raw = "VERBOSE-SECRET-MARKER"
    monkeypatch.setenv("UWORK_LOG_LEVEL", raw)
    path = configure_kernel_logging(ACCOUNT)
    _flush_endpoint_handlers()
    text = path.read_text(encoding="utf-8")
    assert f"log.level_invalid length={len(raw)}" in text
    assert raw not in text
    assert logging.getLogger().level == logging.INFO
    assert logging.getLogger("uwork_kernel").level == logging.INFO


def test_exception_hooks_write_safe_fatal_file(
    data_root: Path, caplog: pytest.LogCaptureFixture
) -> None:
    install_kernel_exception_hooks(ACCOUNT)
    fatal = fatal_dump_path(ACCOUNT)
    assert fatal == data_root / "crash" / f"kernel-fatal-{ACCOUNT}.txt"
    assert fatal.exists()

    def _boom() -> None:
        raise ValueError("user body marker-secret")

    try:
        _boom()
    except ValueError as exc:
        caught = exc
    with caplog.at_level(logging.ERROR, logger="uwork_kernel.platform.observability"):
        sys.excepthook(type(caught), caught, caught.__traceback__)
    messages = [record.getMessage() for record in caplog.records]
    assert any(
        "kernel.uncaught_exception" in message
        and "ValueError" in message
        and "_boom" in message
        for message in messages
    )
    assert all("marker-secret" not in message for message in messages)
    assert all("\n" not in message for message in messages)
    faulthandler.dump_traceback(file=observability._fatal_file)
    fatal_text = fatal.read_text(encoding="utf-8")
    assert "Current thread" in fatal_text
    assert "marker-secret" not in fatal_text


async def test_thread_and_asyncio_hooks_log_safe_frames(
    caplog: pytest.LogCaptureFixture,
) -> None:
    install_kernel_exception_hooks(ACCOUNT)

    def _thread_boom() -> None:
        raise RuntimeError("thread-marker-secret")

    try:
        _thread_boom()
    except RuntimeError as exc:
        caught = exc
    thread_args = SimpleNamespace(
        exc_type=type(caught),
        exc_value=caught,
        exc_traceback=caught.__traceback__,
        thread=None,
    )
    loop = asyncio.get_running_loop()
    with caplog.at_level(logging.ERROR, logger="uwork_kernel.platform.observability"):
        threading.excepthook(thread_args)  # type: ignore[arg-type]
        install_asyncio_exception_handler(loop)
        try:
            loop.call_exception_handler(
                {"message": "raw-context-marker", "exception": caught}
            )
        finally:
            loop.set_exception_handler(None)
    messages = [record.getMessage() for record in caplog.records]
    assert any(
        "kernel.thread_exception" in message
        and "RuntimeError" in message
        and "_thread_boom" in message
        for message in messages
    )
    assert any(
        "kernel.asyncio_exception" in message
        and "RuntimeError" in message
        and "_thread_boom" in message
        for message in messages
    )
    assert all("thread-marker-secret" not in message for message in messages)
    assert all("raw-context-marker" not in message for message in messages)


async def test_lifespan_exception_handler_logs_safe_error(
    caplog: pytest.LogCaptureFixture,
) -> None:
    @contextlib.asynccontextmanager
    async def failing_lifespan(_app: FastAPI) -> AsyncIterator[None]:
        raise RuntimeError("lifespan-marker-secret")
        yield

    app = FastAPI(lifespan=failing_lifespan)
    install_lifespan_exception_handler(app)
    with caplog.at_level(logging.ERROR, logger="uwork_kernel.platform.observability"):
        with pytest.raises(RuntimeError):
            async with app.router.lifespan_context(app):
                pass
    messages = [record.getMessage() for record in caplog.records]
    assert any(
        "kernel.lifespan_failed" in message and "RuntimeError" in message
        for message in messages
    )
    assert all("lifespan-marker-secret" not in message for message in messages)


def test_outbound_header_reuses_context_or_generates_without_raw_values(
    caplog: pytest.LogCaptureFixture,
) -> None:
    token = trace_id_var.set("tra2bcdefghj")
    try:
        assert outbound_trace_headers() == {"X-UWork-Trace-Id": "tra2bcdefghj"}
        assert current_trace_headers() == {"X-UWork-Trace-Id": "tra2bcdefghj"}
        assert gateway_headers("reply-x")["X-UWork-Trace-Id"] == "tra2bcdefghj"
    finally:
        trace_id_var.reset(token)

    assert current_trace_headers() == {}
    with caplog.at_level(logging.WARNING, logger="uwork_kernel.platform.observability"):
        generated = outbound_trace_headers()
    trace_id = generated["X-UWork-Trace-Id"]
    assert is_trace_id(trace_id)
    warnings = [record.getMessage() for record in caplog.records]
    assert any("trace.context_missing boundary=kernel_outbound" in m for m in warnings)
    assert all(trace_id not in message for message in warnings)
    assert current_trace_headers() == {}

    raw_marker = "BAD-RAW-TRACE-MARKER"
    caplog.clear()
    token = trace_id_var.set(raw_marker)
    try:
        assert current_trace_id() is None
        assert current_trace_headers() == {}
        with caplog.at_level(
            logging.WARNING, logger="uwork_kernel.platform.observability"
        ):
            regenerated = outbound_trace_headers()
    finally:
        trace_id_var.reset(token)
    assert is_trace_id(regenerated["X-UWork-Trace-Id"])
    assert regenerated["X-UWork-Trace-Id"] != raw_marker
    messages = [record.getMessage() for record in caplog.records]
    assert all(raw_marker not in message for message in messages)


async def test_official_client_only_forwards_current_trace(
    caplog: pytest.LogCaptureFixture,
) -> None:
    received: list[str | None] = []
    app = FastAPI()

    @app.get("/agent/")
    async def agents(request: Request) -> dict[str, list[object]]:
        received.append(request.headers.get("x-uwork-trace-id"))
        return {"agents": []}

    client = OfficialClient(app, ACCOUNT, ticket="ticket")
    with caplog.at_level(logging.WARNING):
        await client.list_agents()
    assert received[-1] is None
    assert not any(
        "trace.context_missing" in record.getMessage() for record in caplog.records
    )

    token = trace_id_var.set("tra2bcdefghj")
    try:
        await client.list_agents()
    finally:
        trace_id_var.reset(token)
    assert received[-1] == "tra2bcdefghj"


async def test_trace_event_hooks_inject_or_generate_header() -> None:
    seen: list[str | None] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.headers.get("x-uwork-trace-id"))
        return httpx.Response(200, json={"ok": True})

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(handler), event_hooks=trace_event_hooks()
    ) as client:
        token = trace_id_var.set("tra2bcdefghj")
        try:
            await client.get(
                "http://example.test/probe",
                headers={"X-UWork-Trace-Id": "raw-inbound-marker"},
            )
        finally:
            trace_id_var.reset(token)
        await client.get("http://example.test/probe")
    assert seen[0] == "tra2bcdefghj"
    assert seen[1] is not None and is_trace_id(seen[1])


def test_inject_trace_header_reuses_current_context() -> None:
    request = httpx.Request("GET", "http://example.test/probe")
    token = trace_id_var.set("tra2bcdefghj")
    try:
        inject_trace_header(request)
    finally:
        trace_id_var.reset(token)
    assert request.headers[TRACE_HEADER] == "tra2bcdefghj"


def test_kernel_logger_names_follow_module_path() -> None:
    kernel_root = Path(observability.__file__).resolve().parents[1]
    pattern = re.compile(r"""getLogger\(\s*["'](uwork_kernel\.[^"']+)["']\s*\)""")
    mismatches: list[str] = []
    for path in sorted(kernel_root.rglob("*.py")):
        module = ".".join(
            path.relative_to(kernel_root.parent).with_suffix("").parts
        )
        if module.endswith(".__init__"):
            module = module[: -len(".__init__")]
        for lineno, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            for match in pattern.finditer(line):
                if match.group(1) != module:
                    mismatches.append(
                        f"{path.relative_to(kernel_root)}:{lineno}: "
                        f"{match.group(1)} != {module}"
                    )
    assert mismatches == []


def test_default_log_level_writes_no_debug_lines() -> None:
    path = configure_kernel_logging(ACCOUNT)
    level_logger = logging.getLogger("uwork_kernel.platform.levelcheck")
    level_logger.debug("probe.debug.hidden")
    level_logger.info("probe.info.visible")
    _flush_endpoint_handlers()
    lines = path.read_text(encoding="utf-8").splitlines()
    assert any("probe.info.visible" in line for line in lines)
    assert not any("probe.debug.hidden" in line for line in lines)
    assert not any(" DEBUG " in line for line in lines)


async def test_debug_level_keeps_zero_body_boundary(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("UWORK_LOG_LEVEL", "DEBUG")
    path = configure_kernel_logging(ACCOUNT)
    app = FastAPI()

    @app.get("/probe")
    async def probe() -> dict[str, str | None]:
        logging.getLogger("uwork_kernel.platform.levelcheck").debug(
            "probe.debug.visible"
        )
        return {"trace_id": current_trace_id()}

    app.add_middleware(TraceIdMiddleware)
    marker = "body-marker-secret"
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://kernel") as client:
        response = await client.get(
            "/probe",
            headers={
                "X-UWork-Trace-Id": marker,
                "X-UWork-Reply-Id": marker,
                "Authorization": f"Bearer {marker}",
            },
        )
    _flush_endpoint_handlers()
    text = path.read_text(encoding="utf-8")
    debug_lines = [
        line for line in text.splitlines() if "probe.debug.visible" in line
    ]
    assert debug_lines
    assert any(" DEBUG " in line for line in debug_lines)
    assert all("trace_id=tr" in line for line in debug_lines)
    assert marker not in text
    assert marker not in response.text
    assert all(marker not in value for value in response.headers.values())
    trace_id = response.json()["trace_id"]
    assert is_trace_id(trace_id)
    assert all(f"trace_id={trace_id}" in line for line in debug_lines)


def test_third_party_loggers_stay_warning(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("UWORK_LOG_LEVEL", "DEBUG")
    path = configure_kernel_logging(ACCOUNT)
    for name in ("uvicorn", "uvicorn.access", "uvicorn.error", "httpx", "httpcore"):
        assert logging.getLogger(name).getEffectiveLevel() == logging.WARNING
    logging.getLogger("httpx").info("httpx.info.marker")
    logging.getLogger("httpcore").debug("httpcore.debug.marker")
    logging.getLogger("uwork_kernel.platform.levelcheck").debug(
        "kernel.debug.marker"
    )
    _flush_endpoint_handlers()
    text = path.read_text(encoding="utf-8")
    assert "kernel.debug.marker" in text
    assert "httpx.info.marker" not in text
    assert "httpcore.debug.marker" not in text


def test_invalid_account_key_creates_no_log_or_crash_file(
    data_root: Path,
) -> None:
    with pytest.raises(ValueError):
        configure_kernel_logging("bad-account-key")
    with pytest.raises(ValueError):
        install_kernel_exception_hooks("bad-account-key")
    assert not (data_root / "logs").exists()
    assert not (data_root / "crash").exists()
    assert [path for path in data_root.rglob("*") if path.is_file()] == []


def test_kernel_fatal_dump_is_stack_only(
    caplog: pytest.LogCaptureFixture,
) -> None:
    install_kernel_exception_hooks(ACCOUNT)
    fatal = fatal_dump_path(ACCOUNT)

    def _seed() -> None:
        raise ValueError("fatal-body-marker")

    try:
        _seed()
    except ValueError as exc:
        caught = exc
    with caplog.at_level(logging.ERROR, logger="uwork_kernel.platform.observability"):
        sys.excepthook(type(caught), caught, caught.__traceback__)
    messages = [record.getMessage() for record in caplog.records]
    assert any("kernel.uncaught_exception" in message for message in messages)
    assert all("fatal-body-marker" not in message for message in messages)
    assert all("/Users/" not in message for message in messages)

    faulthandler.dump_traceback(file=observability._fatal_file)
    fatal_text = fatal.read_text(encoding="utf-8")
    assert "thread" in fatal_text and "File " in fatal_text
    assert "fatal-body-marker" not in fatal_text
    assert "ValueError" not in fatal_text
