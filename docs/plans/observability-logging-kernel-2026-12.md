# 系统运行日志体系内核落地子计划（2026-12）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
>
> 文档角色：内核子计划。依赖 [基础整改与共享契约](observability-logging-foundation-2026-12.md) 完成后实施；不修改客户端与云端实现。

**Goal:** 在 Python 内核落地 §12.4 的 trace 上下文、端侧行格式、级别开关、ASGI 入口、异常钩子与出站 `X-UWork-Trace-Id`，并复用基础子计划的安全 ID/路径/日志值边界。

**Architecture:** `uwork_kernel/platform/observability.py` 只负责 `trace_id` contextvar、ASGI 中间件、logging Filter 与端侧 formatter；`configure_kernel_logging()` 继续是唯一根日志装配点；出站云端调用通过 httpx 官方 `event_hooks` 注入头；不引入 AgentScope TracingMiddleware、不新增日志依赖。

**Tech Stack:** Python 3.12 · uv · FastAPI/Starlette · httpx · pytest · ruff · mypy strict。

**Spec:** [observability.md §12.3/§12.4/§12.7/§12.8/§12.9](../design/software-design/observability.md)、[coding-python.md](../conventions/coding-python.md)。

## Global Constraints

- 依赖基础子计划已提供的 `safe_ids.py`、`safe_log.py`、`runtime_paths.crash_dir()`；不得重复定义正则或安全栈。
- `TraceIdMiddleware` 只处理 `X-UWork-Trace-Id`；不读取、不绑定 `reply_id`；不把任何入站头原文写入日志。
- `trace_id` 只在 ASGI 入口或无上下文出站边界生成；业务与异常处理只读 contextvar。
- 端侧行必须单行；消息与字段不得含 CR/LF；对象/异常不得 `str()` 进入日志。
- `configure_kernel_logging()` 仍是唯一根 handler 装配点；库内禁 `addHandler/basicConfig/print`。
- 级别只接受 `DEBUG/INFO/WARN/ERROR`；非法值回落 INFO，并只记固定事件与长度，不记原始环境值。
- 提交需用户授权；本计划不预授权提交。

---

## Task K1: 内核可观测核心与入口装配

**Files:**
- Create: `uwork-client/backend/uwork_kernel/platform/observability.py`
- Modify: `uwork-client/backend/uwork_kernel/platform/lifecycle.py`
- Modify: `uwork-client/backend/uwork_kernel/assembly/cli.py`
- Modify: `uwork-client/backend/uwork_kernel/assembly/app.py`
- Modify: `uwork-client/backend/uwork_kernel/capability/legacy_import.py`、`expert/sync.py`
- Test: `uwork-client/backend/tests/platform/test_observability.py`

**Interfaces:**
- Consumes: `safe_ids.is_trace_id/new_trace_id`（基础子计划）、`safe_log.safe_error_name/safe_stack_frames`、`runtime_paths.crash_dir()`。
- Produces:
  - `trace_id_var: ContextVar[str | None]`、`current_trace_id()`、`outbound_trace_headers()`；
  - `TraceContextFilter`、`EndpointFormatter`、`TraceIdMiddleware`；
  - `fatal_dump_path(account_key)`、`install_kernel_exception_hooks(account_key)`、`install_asyncio_exception_handler(loop)`、`install_lifespan_exception_handler(app)`；
  - `configure_kernel_logging(account_id)` 继续返回日志路径。

- [ ] **Step 1: 写失败测试**

`tests/platform/test_observability.py` 至少覆盖：

```python
def test_middleware_accepts_valid_trace_and_regenerates_invalid() -> None:
    ...

def test_middleware_does_not_bind_reply_id() -> None:
    # 请求带任意 X-UWork-Reply-Id，日志上下文与响应均不得出现该值
    ...

def test_formatter_is_single_line_and_does_not_echo_message_newline() -> None:
    ...

def test_invalid_log_level_does_not_echo_raw_value() -> None:
    ...

def test_exception_hooks_write_safe_fatal_file() -> None:
    ...
```

断言要点：合法 `tra2bcdefghj` 被采信并回写响应头；非法头重新生成且不回显；`reply_id` 不进入 context；formatter 输出 ISO-8601 毫秒带偏移、`WARN` 归一、单行；非法 `UWORK_LOG_LEVEL` 只写固定事件与长度；`crash/kernel-fatal-<合法 key>.txt` 创建。

- [ ] **Step 2: 运行确认失败**

Run: `cd uwork-client/backend && uv run pytest tests/platform/test_observability.py -q`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现 `observability.py`**

核心约束：

```python
TRACE_HEADER = "x-uwork-trace-id"
_LOGGER = logging.getLogger("uwork_kernel.platform.observability")
trace_id_var: ContextVar[str | None] = ContextVar("uwork_trace_id", default=None)
```

- `new_trace_id()` 复用基础子计划 `safe_ids` 的生成/校验；不在本文件另写正则。
- `TraceIdMiddleware`：
  - 只读取 `x-uwork-trace-id`；
  - 合法则采信，缺失/非法则生成；
  - 响应 `http.response.start` 覆盖写入同名头；
  - `finally` 复位 contextvar；
  - 不读取 `reply_id`、不写任何入站头值。
- `TraceContextFilter` 只附加 `trace_id`；不附加未校验字段。
- `EndpointFormatter`：
  - 时间用 `datetime.fromtimestamp(record.created).astimezone().isoformat(timespec="milliseconds")`；
  - `WARNING` 输出 `WARN`；
  - 先把 `record.getMessage()` 的 CR/LF 归一为空格，再输出；
  - 只追加 `trace_id`（无值不写占位）。
- `outbound_trace_headers()`：有 context 沿用；无 context 生成并记固定 WARN `trace.context_missing boundary=kernel_outbound`，不记录原始值。
- `install_kernel_exception_hooks(account_key)`：先 `require_account_key`；`faulthandler` 写 `crash/kernel-fatal-<key>.txt`；sys/threading/asyncio 钩子只记 `safe_error_name`＋`safe_stack_frames`。
- `install_lifespan_exception_handler(app)` 包装 `app.router.lifespan_context`，在运行 loop 上设置官方 `set_exception_handler`。

- [ ] **Step 4: 接入 logging 与启动**

`configure_kernel_logging()`：

- 根与 `uwork_kernel` 级别取 `UWORK_LOG_LEVEL`；
- 合法值 `DEBUG/INFO/WARN/ERROR`；非法回落 INFO，只记 `log.level_invalid length=<n>`，不记 raw；
- handler 继续 `RotatingFileHandler(5MB×3)`＋stderr 双写；
- formatter/filter 使用本任务实现；
- `uvicorn`/`uvicorn.access`/`uvicorn.error`/`httpx`/`httpcore` 压到 WARNING；
- 文件名使用 `require_account_key(account_id)`，非法 key 抛错，不拼路径。

`cli.py` 在 `configure_kernel_logging` 后调用 `install_kernel_exception_hooks(account_id)`；`app.py` 在所有 middleware 注册后、`return app` 前：

```python
app.add_middleware(TraceIdMiddleware)
install_lifespan_exception_handler(app)
```

`legacy_import.py`、`expert/sync.py` 的 `_AUDIT` 改为 `logging.getLogger(__name__)`。

- [ ] **Step 5: 验证**

Run: `cd uwork-client/backend && uv run pytest tests/platform/test_observability.py tests/platform/test_lifecycle.py tests/platform/test_safe_ids.py tests/platform/test_safe_log.py -q`
Expected: PASS。
Run: `cd uwork-client/backend && uv run pytest tests/assembly tests/transport tests/session -q`
Expected: PASS。
Run: `cd uwork-client/backend && uv run ruff check . && uv run mypy`
Expected: EXIT=0。

- [ ] **Step 6: 提交检查点（获授权后）**

建议提交信息：`feat(kernel): 运行日志 trace 上下文、端侧行与异常钩子`。

---

## Task K2: 内核出站统一携带 `X-UWork-Trace-Id`

**Files:**
- Modify: `uwork-client/backend/uwork_kernel/platform/observability.py`
- Modify: `uwork-client/backend/uwork_kernel/turn/ledger.py`
- Modify: `uwork-client/backend/uwork_kernel/model/guard.py`
- Modify: `uwork-client/backend/uwork_kernel/api/proxy.py`、`api/models.py`、`api/expert.py`、`api/custom.py`
- Modify: `uwork-client/backend/uwork_kernel/capability/org.py`
- Modify: `uwork-client/backend/uwork_kernel/model/gateway.py`
- Modify: `uwork-client/backend/uwork_kernel/transport/client.py`
- Test: 追加 `tests/platform/test_observability.py`、`tests/model/test_custom_models.py`

**Interfaces:**
- Consumes: K1 `trace_id_var`、`outbound_trace_headers()`。
- Produces: `inject_trace_header(request)`、`inject_trace_header_async(request)`、`trace_event_hooks()`、`current_trace_headers()`。

- [ ] **Step 1: 写失败测试**

```python
def test_outbound_header_reuses_context_or_generates_without_raw_values(caplog) -> None:
    ...

def test_official_client_only_forwards_current_trace() -> None:
    ...
```

断言：有 context 时出站头与 context 相同；无 context 时生成合法 `trace_id` 并记固定 WARN；`OfficialClient` 只沿用当前 context，不在同进程 ASGI 调用中额外生成。

- [ ] **Step 2: 运行确认失败**

Run: `cd uwork-client/backend && uv run pytest tests/platform/test_observability.py -q`
Expected: FAIL（hook 不存在）。

- [ ] **Step 3: 接入官方 httpx hooks**

- 四个 `httpx.AsyncClient` 构造追加 `event_hooks=trace_event_hooks()`；
- 同步 `httpx.get/post/request` 的 headers 合并 `**outbound_trace_headers()`；
- `gateway_headers()` 追加同一 trace 头；
- `OfficialClient._request` 只合并 `current_trace_headers()`，无 context 不告警，由目标 ASGI 中间件处理。

- [ ] **Step 4: 验证**

Run: `cd uwork-client/backend && uv run pytest tests/platform/test_observability.py tests/model/test_custom_models.py tests/transport -q`
Expected: PASS。
Run: `cd uwork-client/backend && uv run ruff check . && uv run mypy`
Expected: EXIT=0。

- [ ] **Step 5: 提交检查点（获授权后）**

建议提交信息：`feat(kernel): 出站调用统一携带 X-UWork-Trace-Id`。

---

## Task K3: 内核日志命名、级别与异常路径回归

**Files:**
- Modify: `uwork-client/backend/uwork_kernel/platform/lifecycle.py`（仅在 K1 未完成时补）
- Modify: `uwork-client/backend/uwork_kernel/assembly/cli.py`
- Test: `tests/platform/test_observability.py`、`tests/platform/test_lifecycle.py`

**Interfaces:**
- Consumes: K1/K2。
- Produces: 内核 `logs/kernel-<key>.log` 行、级别、异常钩子与出站头行为可回归验证。

- [ ] **Step 1: 写回归断言**

覆盖：

- logger 名 `uwork_kernel.<域>.<模块>`；
- `UWORK_LOG_LEVEL` 未设无 DEBUG 行；
- DEBUG 开启仍不出现正文；
- 第三方 logger 保持 WARNING；
- 非法 account key 不创建日志/崩溃文件；
- `kernel-fatal` 只保留安全栈帧。

- [ ] **Step 2: 运行确认失败或缺口**

Run: `cd uwork-client/backend && uv run pytest tests/platform/test_observability.py tests/platform/test_lifecycle.py -q`
Expected: 至少一项 FAIL。

- [ ] **Step 3: 最小修复并复跑**

只修本任务列出的行为，不扩展日志功能；不得重新引入 `reply_id`、原始异常 message 或 raw env。

- [ ] **Step 4: 验证**

Run: `cd uwork-client/backend && uv run pytest -q`
Expected: PASS。
Run: `cd uwork-client/backend && uv run ruff check . && uv run mypy`
Expected: EXIT=0。

- [ ] **Step 5: 提交检查点（获授权后）**

建议提交信息：`test(kernel): 运行日志级别、命名与异常路径回归`。

---

## 自检清单

- [ ] 内核不读取/绑定 `reply_id`；入站头只有合法 `trace_id` 进入上下文。
- [ ] 文件名、fatal dump、log path 全部经 `require_account_key`。
- [ ] formatter 单行、WARNING→WARN、无值不写占位；对象/异常 message 不进日志。
- [ ] 出站头复用 context；无 context 生成合法值并只记固定 WARN。
- [ ] `run_in_executor` context 复制已在基础子计划完成；本子计划不重复实现。
- [ ] 未启用 AgentScope TracingMiddleware、未新增日志依赖。
