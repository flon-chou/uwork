# 系统运行日志体系基础整改与共享契约实施计划（2026-12）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
>
> 文档角色：前置子计划。必须在 [内核](observability-logging-kernel-2026-12.md)、[客户端](observability-logging-client-2026-12.md)、[云端](observability-logging-server-2026-12.md) 三个子计划之前完成；本计划只处理审核确认的零正文、路径/头校验、选择性 MDC 与上下文缺口，不实现三栈日志功能本体。

**Goal:** 先把现有日志的正文泄漏、路径穿越、头值注入、MDC 过度传播与上下文丢失风险收口，并冻结三栈共享契约，使后续子计划可以在安全边界内独立实施。

**Architecture:** 共享契约只登记三类事实：安全 ID/路径校验、日志值与异常的安全渲染、上下文只传播 `trace_id`/`job`。现有日志先改为固定事件短语＋类名/码/安全栈帧；后续日志模块复用这些校验，不在各自实现中重新定义正则或把对象 `toString()` 进日志。

**Tech Stack:** Python 3.12 标准库；TypeScript/Node；Java 25/Spring Boot 4.1.2；`io.micrometer:context-propagation`（Boot BOM 管理）；护栏 Python 3。

**Spec:** [observability.md §12.3/§12.4/§12.5/§12.6/§12.9/§12.10](../design/software-design/observability.md)、[data-root.md §1.3/§1.4](../design/software-design/data-root.md)。

## Global Constraints

- 不改业务语义、不改业务表、不新增端点；本计划只改日志/路径/上下文安全边界。
- `trace_id` 唯一形态 `^tr[a-z2-7]{10}$`；`account_key` 只允许 `bootstrap` 或 `^[a-z2-7]{12}$`；非法值不得拼入文件名或日志上下文。
- 本轮不绑定入站 `reply_id`；没有可信来源时不写 `reply_id`，不新增 `X-UWork-Reply-Id` 契约。
- 日志值只允许字符串/数字/布尔值；对象、Error、DTO、响应体、请求体不得 `String()`/`toString()` 进入日志。
- 异常只记类名/错误码/安全栈帧（类、方法、文件名、行号），不记 `getMessage()`、正文、路径原文或上游响应。
- `kernel-exit` 不落原始 stderr；只落时间、退出码/信号、stderr 字节数与摘要（不含内容）。
- MDC 只传播 `trace_id`、`job`；不得使用无参 `Slf4jThreadLocalAccessor` 复制整个 MDC。
- 任何日志/文件名/头值校验失败都 fail-closed：丢弃该字段或拒绝写文件，不回退到原始值。
- 提交需用户授权；本计划不预授权提交。

---

## Task F1: 共享安全 ID、路径访问器与生成物

**Files:**
- Create: `uwork-client/backend/uwork_kernel/platform/safe_ids.py`
- Create: `uwork-client/frontend/src/shared/safe-ids.ts`
- Create: `uwork-server/src/main/java/com/uwork/server/common/TraceIds.java`
- Modify: `tools/gen_runtime_paths.py`
- Regenerate: `uwork-client/backend/uwork_kernel/platform/runtime_paths.py`、`uwork-client/frontend/src/main/paths.ts`
- Test: `uwork-client/backend/tests/platform/test_safe_ids.py`、`uwork-client/frontend/src/shared/__tests__/safe-ids.test.ts`、`uwork-server/src/test/java/com/uwork/server/common/TraceIdsTest.java`

**Interfaces:**
- Python：`ACCOUNT_KEY_PATTERN`、`TRACE_ID_PATTERN`、`is_account_key(value)`、`is_trace_id(value)`、`require_account_key(value)`（`None`→`bootstrap`，非法抛 `ValueError`）。
- TS：`ACCOUNT_KEY_PATTERN`、`TRACE_ID_PATTERN`、`isAccountKey`、`isTraceId`、`requireAccountKey`（`null`→`bootstrap`，非法抛 `Error`）。
- Java：`TraceIds.isValid(String)`、`TraceIds.generate()`；不生成 `reply_id`。
- 生成物新增 `runtime_paths.crash_dir()`、`paths.crashDir()`；不手改生成文件。

- [ ] **Step 1: 写失败测试**

Python：

```python
from uwork_kernel.platform.safe_ids import (
    is_account_key, is_trace_id, require_account_key,
)

def test_safe_ids() -> None:
    assert is_trace_id("tra2bcdefghj")
    assert not is_trace_id("bad")
    assert is_account_key("qz4m2xk7ab3c")
    assert not is_account_key("account-a")
    assert require_account_key(None) == "bootstrap"
    assert require_account_key("qz4m2xk7ab3c") == "qz4m2xk7ab3c"
```

TS：

```ts
import { isAccountKey, isTraceId, requireAccountKey } from "../safe-ids";

it("安全 ID 形态与非法值拒绝", () => {
  expect(isTraceId("tra2bcdefghj")).toBe(true);
  expect(isTraceId("bad")).toBe(false);
  expect(isAccountKey("qz4m2xk7ab3c")).toBe(true);
  expect(isAccountKey("account-a")).toBe(false);
  expect(requireAccountKey(null)).toBe("bootstrap");
  expect(() => requireAccountKey("account-a")).toThrow();
});
```

Java：

```java
@Test
void traceIdOnlyAcceptsRegisteredShape() {
    assertThat(TraceIds.isValid("tra2bcdefghj")).isTrue();
    assertThat(TraceIds.isValid("bad")).isFalse();
    assertThat(TraceIds.generate()).matches("tr[a-z2-7]{10}");
}
```

- [ ] **Step 2: 运行确认失败**

Run: `cd uwork-client/backend && uv run pytest tests/platform/test_safe_ids.py -q`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现三栈校验与生成物**

Python `safe_ids.py`：

```python
"""日志/路径安全 ID（§12.3.2）：trace_id 与账号键的唯一形态。"""

from __future__ import annotations

import re

ACCOUNT_KEY_PATTERN = re.compile(r"^[a-z2-7]{12}$")
TRACE_ID_PATTERN = re.compile(r"^tr[a-z2-7]{10}$")


def is_account_key(value: str | None) -> bool:
    return value is not None and ACCOUNT_KEY_PATTERN.match(value) is not None


def is_trace_id(value: str | None) -> bool:
    return value is not None and TRACE_ID_PATTERN.match(value) is not None


def require_account_key(value: str | None) -> str:
    if value is None:
        return "bootstrap"
    if not is_account_key(value):
        raise ValueError("非法账号键")
    return value
```

TS `safe-ids.ts` 使用同两条正则与同语义；Java `TraceIds` 使用 `^tr[a-z2-7]{10}$`、`SecureRandom` 与 32 字符 alphabet。生成器模板补：

```python
def crash_dir() -> Path:
    return data_root() / "crash"
```

```ts
export function crashDir(): string {
  return path.join(dataRoot(), "crash");
}
```

Run: `python3 tools/gen_runtime_paths.py`。

- [ ] **Step 4: 验证**

Run: `cd uwork-client/backend && uv run pytest tests/platform/test_safe_ids.py tests/platform/test_runtime_paths.py -q`
Expected: PASS。
Run: `cd uwork-client/frontend && pnpm exec vitest run src/shared/__tests__/safe-ids.test.ts`
Expected: PASS。
Run: `cd uwork-server && mvn -q -am -Dtest='TraceIdsTest' test`
Expected: PASS。
Run: `make paths-check`
Expected: EXIT=0。

- [ ] **Step 5: 提交检查点（获授权后）**

建议提交信息：`feat(observability): 登记三栈安全 ID 与 crash 路径访问器`。

---

## Task F2: 云端现有日志零正文整改

**Files:**
- Modify: `uwork-server/src/main/java/com/uwork/server/platform/mail/manager/DevLogMailSender.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/catalog/service/ExternalIconService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/catalog/service/PluginUploadService.java`
- Test: `uwork-server/src/test/java/com/uwork/server/platform/mail/manager/DevLogMailSenderTest.java`
- Test: `uwork-server/src/test/java/com/uwork/server/catalog/service/ExternalIconServiceTest.java`（新建最小输出断言）
- Test: `uwork-server/src/test/java/com/uwork/server/catalog/service/PluginUploadServiceTest.java`（扩展现有输出断言）

**Interfaces:**
- Consumes: 共享安全值规则；不引入新 logger 库。
- Produces: 现有 server 日志只含固定事件短语、标识、计数、异常类名/安全栈帧；`DevLogMailSender` 内存信箱行为不变。

- [ ] **Step 1: 写失败测试**

`DevLogMailSenderTest`：

```java
@Test
void devMail日志不写收件人主题与正文(CapturedOutput output) {
    DevLogMailSender sender = new DevLogMailSender();
    sender.send(new MailMessage("recipient@example.com", "验证码主题", "body-marker token=secret"));
    assertThat(output.getOut())
            .contains("dev-mail.sent")
            .doesNotContain("recipient@example.com")
            .doesNotContain("验证码主题")
            .doesNotContain("body-marker")
            .doesNotContain("secret");
    assertThat(sender.lastBody()).contains("body-marker");
}
```

现有图标/插件测试补断言：捕获输出不得含 `e.getMessage()` 的原始文本，只允许异常类名。

- [ ] **Step 2: 运行确认失败**

Run: `cd uwork-server && mvn -q -am -Dtest='DevLogMailSenderTest' test`
Expected: FAIL（当前仍写收件人/主题/正文）。

- [ ] **Step 3: 改现有日志**

`DevLogMailSender.send` 保留内存信箱，删除 masked body 与收件人/主题日志参数，改为：

```java
log.info("dev-mail.sent");
```

`ExternalIconService` 两处 `e.getMessage()` 改为 `e.getClass().getSimpleName()`；`PluginUploadService` 同理。不得把异常对象作为最后一个 SLF4J 参数（避免 message/stack 进入日志）。

- [ ] **Step 4: 验证**

Run: `cd uwork-server && mvn -q -am -Dtest='DevLogMailSenderTest,ExternalIconServiceTest,PluginUploadServiceTest' test`
Expected: PASS。
Run: `cd uwork-server && mvn -q -am -Dtest='MailConfigIT' -Dgroups=it -Dsurefire.exclude.it= test`
Expected: PASS（内存信箱取码行为不变）。

- [ ] **Step 5: 提交检查点（获授权后）**

建议提交信息：`fix(server): 现有日志零正文整改`。

---

## Task F3: 内核现有日志零正文整改与安全栈

**Files:**
- Create: `uwork-client/backend/uwork_kernel/platform/safe_log.py`
- Modify: `uwork-client/backend/uwork_kernel/connector/launcher.py`
- Modify: `uwork-client/backend/uwork_kernel/assembly/cli.py`
- Modify: `uwork-client/backend/uwork_kernel/session/status_stream.py`、`session/status.py`、`session/title.py`
- Test: `uwork-client/backend/tests/platform/test_safe_log.py`

**Interfaces:**
- Produces: `safe_stack_frames(exc, limit=8) -> str`（只输出 `函数@文件名:行号`，不含 message/路径目录）；`safe_error_name(exc) -> str`。
- 现有日志调用改为固定事件短语＋安全字段；禁止 `print`、`exc_info=True`、`logger.error("%s", exc)`。

- [ ] **Step 1: 写失败测试**

```python
from uwork_kernel.platform.safe_log import safe_error_name, safe_stack_frames


def test_safe_stack_has_no_message_or_absolute_path() -> None:
    try:
        raise ValueError("用户正文 marker-secret")
    except ValueError as exc:
        error_name = safe_error_name(exc)
        text = safe_stack_frames(exc)
    assert "marker-secret" not in text
    assert "/Users/" not in text
    assert "test_safe_stack" in text
    assert error_name == "ValueError"
```

- [ ] **Step 2: 运行确认失败**

Run: `cd uwork-client/backend && uv run pytest tests/platform/test_safe_log.py -q`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现安全渲染并改调用点**

```python
"""日志安全渲染（§12.9）：只暴露异常类名与栈帧位置，不暴露 message。"""

from __future__ import annotations

import traceback
from pathlib import Path


def safe_error_name(exc: BaseException) -> str:
    return type(exc).__name__


def safe_stack_frames(exc: BaseException, limit: int = 8) -> str:
    frames = traceback.extract_tb(exc.__traceback__)[-limit:]
    return " ".join(
        f"{frame.name}@{Path(frame.filename).name}:{frame.lineno}" for frame in frames
    )
```

- `connector/launcher.py:194`：改为 `logger.error("spawn-env.exchange_failed error=%s", safe_error_name(exc))`，删除 `print`。
- `session/status_stream.py`、`session/status.py`、`session/title.py`：`exc_info=True` 改为 `error=%s stack=%s`＋`safe_error_name`/`safe_stack_frames`。
- `assembly/cli.py`：不再 `logger.error("%s", exc)`；改为 `logger.error("kernel.already_running pid=%s port=%s", holder.get("pid"), holder.get("port"))`（只取登记元数据）。

- [ ] **Step 4: 验证**

Run: `cd uwork-client/backend && uv run pytest tests/platform/test_safe_log.py tests/platform/test_lifecycle.py tests/session -q`
Expected: PASS。
Run: `cd uwork-client/backend && uv run ruff check . && uv run mypy`
Expected: EXIT=0。
Run: `cd uwork-client/backend && uv run pytest -q`
Expected: PASS（确认既有日志行为未破坏）。

- [ ] **Step 5: 提交检查点（获授权后）**

建议提交信息：`fix(kernel): 现有日志改安全栈并移除 print/exc_info 原文`。

---

## Task F4: 客户端现有日志零正文整改

**Files:**
- Create: `uwork-client/frontend/src/shared/safe-error.ts`
- Modify: `uwork-client/frontend/src/main/auth.ts`、`auth-restore.ts`
- Modify: `uwork-client/frontend/src/main/index.ts`（`console-message`）
- Modify: `uwork-client/frontend/src/main/chat-smoke.ts`
- Test: `uwork-client/frontend/src/shared/__tests__/safe-error.test.ts`

**Interfaces:**
- Produces: `errorNameOf(error: unknown): string`（只返回构造器名或 `UnknownError`）；现有 `console.warn/error` 不再传原始 Error/response text。

- [ ] **Step 1: 写失败测试**

```ts
import { errorNameOf } from "../safe-error";

it("只暴露错误类名", () => {
  expect(errorNameOf(new TypeError("用户正文 marker-secret"))).toBe("TypeError");
  expect(errorNameOf("marker-secret")).toBe("UnknownError");
  expect(errorNameOf({ message: "marker-secret" })).toBe("UnknownError");
});
```

- [ ] **Step 2: 运行确认失败**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/shared/__tests__/safe-error.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现并替换原始错误日志**

```ts
export function errorNameOf(error: unknown): string {
  if (error instanceof Error && /^[A-Za-z0-9_.$-]{1,64}$/.test(error.name)) {
    return error.name;
  }
  return "UnknownError";
}
```

- `auth.ts`、`auth-restore.ts` 的 `console.warn(..., error)` 改为 `console.warn("... error=" + errorNameOf(error))`。
- `index.ts` 的 `console-message` 不再输出 `message`；开发态只输出 `renderer.console source=<basename> line=<n>`，不落 `main.log`。
- `chat-smoke.ts` 不再输出 response body、rounds JSON、DOM 文本；只输出状态码、计数、路由与固定诊断键。

- [ ] **Step 4: 验证**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/shared/__tests__/safe-error.test.ts src/main/__tests__/auth-session.test.ts src/main/__tests__/chat-send.test.ts`
Expected: PASS。
Run: `cd uwork-client/frontend && pnpm typecheck`
Expected: EXIT=0。

- [ ] **Step 5: 提交检查点（获授权后）**

建议提交信息：`fix(client): 现有主进程日志只保留错误类名与固定诊断键`。

---

## Task F5: 选择性 MDC 传播与上下文缺口

**Files:**
- Modify: `uwork-server/pom.xml`（新增 `io.micrometer:context-propagation`，Boot BOM 管版）
- Create: `uwork-server/src/main/java/com/uwork/server/config/MdcPropagationConfig.java`
- Test: `uwork-server/src/test/java/com/uwork/server/config/MdcPropagationConfigTest.java`
- Modify: `uwork-client/backend/uwork_kernel/turn/recovery.py`（直接 `run_in_executor`）
- Test: `uwork-client/backend/tests/turn/test_recovery_context.py`（或现有 recovery 测试补一例）
- 只读审计: `uwork-server/.../ChannelModelSyncService.java`、`UpstreamClient.java`

**Interfaces:**
- Produces: 官方 `ContextPropagatingTaskDecorator`＋`new Slf4jThreadLocalAccessor("trace_id", "job")`；不得复制未知 MDC 键。
- 内核直接 `run_in_executor` 必须 `contextvars.copy_context().run(...)`；`asyncio.to_thread` 已由标准库复制 context，不改。

- [ ] **Step 1: 写失败测试**

Java：

```java
@Test
void 只传播trace_id与job且未知MDC不泄漏() throws Exception {
    TaskDecorator decorator = new MdcPropagationConfig().mdcTaskDecorator();
    MDC.put("trace_id", "tra2bcdefghj");
    MDC.put("job", "ProbeJob");
    MDC.put("secret", "marker-secret");
    ExecutorService pool = Executors.newSingleThreadExecutor();
    try {
        Runnable decorated = decorator.decorate(() -> {
            assertThat(MDC.get("trace_id")).isEqualTo("tra2bcdefghj");
            assertThat(MDC.get("job")).isEqualTo("ProbeJob");
            assertThat(MDC.get("secret")).isNull();
        });
        pool.submit(decorated).get();
    } finally {
        pool.shutdownNow();
        MDC.clear();
    }
}
```

Python：在 recovery 测试中定义一个测试 `ContextVar`，在 executor 调用前设置值，断言 executor 内可见、调用后恢复；不依赖尚未实现的 `observability` 模块：

```python
import asyncio
import contextvars
from contextvars import ContextVar

_probe: ContextVar[str | None] = ContextVar("probe", default=None)


async def _run_in_executor() -> str | None:
    _probe.set("tra2bcdefghj")
    context = contextvars.copy_context()
    loop = asyncio.get_running_loop()
    return await loop.run_in_executor(None, context.run, _probe.get)


def test_run_in_executor_copies_context() -> None:
    assert asyncio.run(_run_in_executor()) == "tra2bcdefghj"
```

- [ ] **Step 2: 运行确认失败**

Run: `cd uwork-server && mvn -q -am -Dtest='MdcPropagationConfigTest' test`
Expected: FAIL（配置/依赖不存在）。

- [ ] **Step 3: 实现官方选择性传播**

```java
package com.uwork.server.config;

import io.micrometer.context.ContextRegistry;
import io.micrometer.context.integration.Slf4jThreadLocalAccessor;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.task.TaskDecorator;
import org.springframework.core.task.support.ContextPropagatingTaskDecorator;

@Configuration
public class MdcPropagationConfig {

    @Bean
    TaskDecorator mdcTaskDecorator() {
        ContextRegistry.getInstance().registerThreadLocalAccessor(
                new Slf4jThreadLocalAccessor("trace_id", "job"));
        return new ContextPropagatingTaskDecorator();
    }
}
```

`pom.xml` 增加无 version 的 `io.micrometer:context-propagation` 依赖。不得使用无参 `Slf4jThreadLocalAccessor()`。

内核 `recovery.py` 的直接 executor 调用改为：

```python
context = contextvars.copy_context()
if await asyncio.get_running_loop().run_in_executor(
    None, context.run, _foreign_live_owner, record
):
```

并补 `import contextvars`。

- [ ] **Step 4: 审计 raw executor**

只读核对 `ChannelModelSyncService`、`UpstreamClient` 的 `ScheduledThreadPoolExecutor` 任务是否产生日志/出站；若当前没有，在本计划记录“当前无日志/出站，未来新增必须显式传递 context”，不改代码；若有，新增最小 `copy_context`/MDC 传递任务，不得宣称官方 decorator 已覆盖。

  **审计记录（2026-12-22）**：两处当前均无日志、无出站。`ChannelModelSyncService.bodyDeadlineScheduler`（线程 `channel-model-body-deadline`）任务只调用 `closeResponse.run()`/`input.close()` 并回收截止计数；`UpstreamClient.watchdog`（线程 `upstream-body-watchdog`）任务只关闭响应流。未来在这两处新增日志/出站必须显式传递上下文（内核 `copy_context`／云端 MDC），不得宣称官方 decorator 已覆盖。

- [ ] **Step 5: 验证**

Run: `cd uwork-server && mvn -q -am -Dtest='MdcPropagationConfigTest' test`
Expected: PASS。
Run: `cd uwork-client/backend && uv run pytest tests/turn -q`
Expected: PASS。
Run: `cd uwork-client/backend && uv run ruff check . && uv run mypy`
Expected: EXIT=0。

- [ ] **Step 6: 提交检查点（获授权后）**

建议提交信息：`fix(observability): MDC 只传播 trace_id/job 并补 executor 上下文`。

---

## Task F6: 零正文与安全边界静态扫描（前置版）

**Files:**
- Create: `scripts/guardrails/log_policy.py`
- Modify: `Makefile`（仅新增 `log-policy` 目标与 `guardrails` 依赖；完整验收扩展由验收子计划负责）
- Test: 直接运行脚本；不在本任务新增行为测试

**Interfaces:**
- Produces: 前置静态门，至少检查：
  - server logger 参数不得出现 `e.getMessage()`、`message.to()`、`message.subject()`、`message.body()`、`printStackTrace`；
  - kernel 不得出现 `print(`、`exc_info=True`、`logger.error("%s", exc)`；
  - main 不得把原始 `error`/response body 传给 console；
  - 三栈 `trace_id`/account key 正则一致；
  - `MdcPropagationConfig` 不得使用无参 `Slf4jThreadLocalAccessor()`。

- [ ] **Step 1: 写脚本**

脚本使用 `Path`/`re` 标准库；不引入 YAML 解析依赖。扫描失败列出文件与行号，退出非零。

- [ ] **Step 2: 接入 Makefile**

`.PHONY` 增加 `log-policy`；`guardrails` 增加 `log-policy`；目标体：

```make
log-policy:
	python3 scripts/guardrails/log_policy.py
```

- [ ] **Step 3: 验证**

Run: `python3 scripts/guardrails/log_policy.py`
Expected: PASS。
Run: `make guardrails`
Expected: EXIT=0。

- [ ] **Step 4: 提交检查点（获授权后）**

建议提交信息：`test(guardrails): 增加日志零正文与安全边界静态门`。

---

## 自检清单

- [ ] 现有 server/kernel/main 日志不再写正文、收件人、主题、原始异常 message、response body 或原始 stderr。
- [ ] `trace_id`、account key、文件名、头值均有 fail-closed 校验；`reply_id` 未从无校验入站头绑定。
- [ ] MDC 只传播 `trace_id`/`job`；未知 MDC 键不会跨线程。
- [ ] 直接 `run_in_executor` 已复制 context；raw executor 的日志/出站面已审计并登记。
- [ ] 前置静态门已接入 `make guardrails`。
- [ ] 本计划没有把 LOG-a/LOG-h/LOG-k 标为已通过；缺口由验收子计划登记。
