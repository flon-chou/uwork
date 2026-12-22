# 系统运行日志体系客户端落地子计划（2026-12）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
>
> 文档角色：客户端子计划。依赖 [基础整改与共享契约](observability-logging-foundation-2026-12.md) 完成后实施；不修改内核与云端实现。

**Goal:** 在 Electron 主进程落地唯一 `main.log`、轮转与清理、trace 出站、崩溃/退出证据和渲染层错误摘要；全部值经安全标量/安全 ID 边界，不落原始 stderr、Error、DTO 或用户文本。

**Architecture:** Node/Electron 没有官方滚动文件日志与保留期能力，因此保留最小自研 `logging.ts`（单文件 5MB×3 轮转）与 `log-cleanup.ts`（仅写单文件 `kernel-exit.log` 与正常退出标记）；日志目录不做跨族清理，`crash/` 清理由内核后台线程承担；崩溃与 IPC 使用 Electron 官方 `crashReporter`/`ipcMain`；trace 头由主进程出站包装生成；渲染层只经 preload 单方法上报错误名、栈首帧与路由模板。

**Tech Stack:** TypeScript · Electron 45 · Node fs/crypto/path · React · vitest。

**Spec:** [observability.md §12.5/§12.7/§12.8/§12.9/§12.10](../design/software-design/observability.md)、[coding-typescript.md](../conventions/coding-typescript.md)。

## Global Constraints

- 依赖基础子计划 `src/shared/safe-ids.ts`、`src/shared/safe-error.ts`、`paths.crashDir()`；不重复定义 ID 正则。
- logger 字段只接受 `string | number | boolean`；对象/Error/数组/函数不渲染；事件短语与字段不得含 CR/LF。
- 非法 `UWORK_LOG_LEVEL` 回落 INFO，只记固定事件与长度，不记原始值。
- `kernel-exit.log` 不写原始 stderr；单文件覆盖，行内写 `account_key`、时间、退出码/信号、stderr 字节数与 SHA-256 摘要。
- 清理按官方能力收敛并保持较小体积：`main.log`/`kernel.log` 单文件各 5MB×3、`kernel-exit.log` 单份；`crash/` 100MB、保留 7 天由内核后台线程清理；云端非 dev Boot 官方文件滚动 5MB/7 天/总量 100MB（stdout 保留时 Docker `5m×3`、journal `100M/7day` 兜底）。
- `reply_id` 不从入站头读取；渲染层不生成/持有 `trace_id`。
- `console-message` 不写 `main.log`，开发态也只输出 source basename 与行号，不输出 message。
- 提交需用户授权；本计划不预授权提交。

---

## Task C1: 主进程 logger 与退出证据规则

**前置裁定**：日志与崩溃清理按官方能力收敛：`main.log`/`kernel.log` 单文件 5MB×3，`crash/` 100MB/7 天移交内核后台清理，主进程不做目录扫描清理。

**Files:**
- Create: `uwork-client/frontend/src/main/logging.ts`
- Create: `uwork-client/frontend/src/main/log-cleanup.ts`
- Test: `uwork-client/frontend/src/main/__tests__/logging.test.ts`、`log-cleanup.test.ts`

**Interfaces:**
- Consumes: `safe-ids.ts`、`paths.logsDir()`、`paths.crashDir()`。
- Produces:
  - `parseLogLevel`、`configureMainLogging`、`resolvedLogLevel`、`formatLogLine`、`rotateIfNeeded`、`mainLog`；
  - `writeKernelExitEvidence()` 只写单文件 `kernel-exit.log` 的安全元数据；
  - `hasKernelExitEvidence()` 只认单文件 `kernel-exit.log`；`writeCleanExitMarker()`、`consumeCleanExitMarker()`。

- [ ] **Step 1: 写失败测试**

覆盖：

```ts
it("对象/Error/数组不进入日志", () => {
  expect(formatLogLine("INFO", "main", "event", { value: { message: "secret" } } as never))
    .not.toContain("secret");
});

it("非法级别不回显原始环境值", () => {
  process.env.UWORK_LOG_LEVEL = "marker-secret";
  configureMainLogging();
  expect(readFileSync(logFile, "utf8")).toContain("log.level_invalid").not.toContain("marker-secret");
});

it("kernel-exit 不写 stderr 原文", () => {
  writeKernelExitEvidence(logs, "qz4m2xk7ab3c", {
    timestamp: "2026-12-22T10:00:00.000+08:00", exitCode: 1, signal: null,
    stderrTail: "用户正文 marker-secret",
  });
  expect(readFileSync(file, "utf8")).toContain("stderr_tail_bytes=").not.toContain("marker-secret");
});

it("删除失败不标记已删除，超限返回 overLimit", () => { /* 用只读/不存在路径模拟 */ });
```

- [ ] **Step 2: 运行确认失败**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/main/__tests__/logging.test.ts src/main/__tests__/log-cleanup.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现 logger**

- `formatScalar(value: string | number | boolean)`：非三类值返回 `null`，不 `String()`；
- `formatLogLine` 先清理 event/field 的 CR/LF；字段键只允许 `snake_case`；
- `rotateIfNeeded` 保持 5MB×3；
- 写失败降级 stderr，且 stderr 行同样只含安全字段；
- 不保留空实现 `flushMainLog`；同步写无需 flush API。

- [ ] **Step 4: 实现退出证据**

- 不实现日志族/崩溃目录清理（`crash/` 清理由内核 `platform/crash_cleanup.py` 后台线程负责）；
- `writeKernelExitEvidence` 用 `requireAccountKey` 写单份 `kernel-exit.log`，行内含 `account_key`、`stderr_tail_bytes` 与 `createHash("sha256")` 摘要，不写 tail；
- `hasKernelExitEvidence` 只检查 `logs/kernel-exit.log` 是否存在。

- [ ] **Step 5: 验证**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/main/__tests__/logging.test.ts src/main/__tests__/log-cleanup.test.ts`
Expected: PASS。
Run: `cd uwork-client/frontend && pnpm typecheck`
Expected: EXIT=0。

- [ ] **Step 6: 提交检查点（获授权后）**

建议提交信息：`feat(client): 主进程安全 logger 与日志清理规则`。

---

## Task C2: 主进程 trace、诊断装配与渲染层摘要

**Files:**
- Create: `uwork-client/frontend/src/main/trace.ts`
- Create: `uwork-client/frontend/src/main/diagnostics.ts`
- Create: `uwork-client/frontend/src/shared/renderer-error.ts`
- Create: `uwork-client/frontend/src/renderer/src/diagnostics.ts`
- Modify: `uwork-client/frontend/src/preload/index.ts`
- Modify: `uwork-client/frontend/src/renderer/src/api.ts`、`components/AppErrorBoundary.tsx`、`main.tsx`
- Test: `src/main/__tests__/trace.test.ts`、`diagnostics.test.ts`、`src/renderer/src/components/__tests__/AppErrorBoundary.test.tsx`

**Interfaces:**
- Consumes: C1 logger/cleanup、基础 `safe-ids.ts`/`safe-error.ts`、Electron 官方 crashReporter/IPC。
- Produces:
  - `newTraceId()`、`withTraceHeader(init)`；
  - `installMainDiagnostics()`、`markCleanExit()`、`sanitizeRendererErrorReport(raw)`；
  - preload `diagnostics.reportRendererError(report)`；
  - renderer `reportRendererError()`、`installRendererErrorReporting()`。

- [ ] **Step 1: 写失败测试**

- trace：形态、每次生成不同、保留原 headers；
- diagnostics：`sanitizeRendererErrorReport` 只保留错误名/首帧/去查询串路由；非对象返回 null；
- renderer：错误边界触发一次上报，payload 无 `message`/`stack`；
- `crashReporter.getLastCrashReport()` 与 `kernel-exit` 任一存在时标记上次异常退出。

- [ ] **Step 2: 运行确认失败**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/main/__tests__/trace.test.ts src/main/__tests__/diagnostics.test.ts src/renderer/src/components/__tests__/AppErrorBoundary.test.tsx`
Expected: FAIL（模块/接口不存在）。

- [ ] **Step 3: 实现主进程 trace 与 diagnostics**

- `trace.ts` 使用 `randomBytes(10)`＋32 字符 alphabet；`withTraceHeader` 用官方 `Headers` 覆盖写入 `X-UWork-Trace-Id`；
- `diagnostics.ts`：
  - `configureMainLogging()` 由 `index.ts` 先调用，diagnostics 不重复配置；
  - 不做 logs/crash 目录扫描清理（崩溃清理由内核后台线程承担）；
  - `app.setPath("crashDumps", crashDir())` 后 `crashReporter.start({ uploadToServer: false })`；
  - 用官方 `crashReporter.getLastCrashReport()`＋`hasKernelExitEvidence()` 判定上次异常退出；
  - `uncaughtException`/`unhandledRejection`/`render-process-gone`/`child-process-gone` 只记错误类/安全字段；
  - IPC 只接收白名单摘要，不接收 message/整段栈。
- 不创建 `flushMainLog` 空实现；退出前同步写已落盘。

- [ ] **Step 4: 实现 preload/renderer 上报**

- preload 只暴露 `diagnostics.reportRendererError` 单方法；
- renderer `UworkBridge.diagnostics` 可选声明，避免测试 fixture 类型断裂；
- `AppErrorBoundary.componentDidCatch` 与浏览器 `error`/`unhandledrejection` 统一调用 `reportRendererError`；
- 路由只取 pathname，去 query/hash；首帧只取首个 `at` 帧并截断。

- [ ] **Step 5: 验证**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/main/__tests__/trace.test.ts src/main/__tests__/diagnostics.test.ts src/renderer/src/components/__tests__/AppErrorBoundary.test.tsx`
Expected: PASS。
Run: `cd uwork-client/frontend && pnpm typecheck`
Expected: EXIT=0。

- [ ] **Step 6: 提交检查点（获授权后）**

建议提交信息：`feat(client): trace 出站、官方 crash 诊断与渲染层摘要上报`。

---

## Task C3: 主进程生命周期、kernel-exit 与出站接线

**Files:**
- Modify: `uwork-client/frontend/src/main/index.ts`
- Modify: `uwork-client/frontend/src/main/kernel.ts`
- Modify: `uwork-client/frontend/src/main/auth.ts`、`invite.ts`、`updater-ipc.ts`
- Update tests/mocks: `src/main/__tests__/kernel-ready.test.ts`、`kernel-artifact-key.test.ts`、`kernel-exit.test.ts`

**Interfaces:**
- Consumes: C1/C2、`paths.logsDir()`、`safe-ids.ts`。
- Produces: 主进程启动/退出日志、kernel 生命周期日志、kernel-exit 安全证据、每次出站 trace 头、渲染层 dev console 只输出安全 source/line。

- [ ] **Step 1: 写失败测试**

- kernel 异常退出写单文件 `kernel-exit.log`（行内含 `account_key`），内容无 stderr 原文；
- 正常 `stop()` 不写异常证据；
- spawn env 透传归一后的 `UWORK_LOG_LEVEL`；
- `KernelSupervisor.request/healthy` 带 trace 头；
- 主进程启动、单实例、协议唤起、登录/登出、账号切换、更新检查/安装开始均有固定 INFO 行且无令牌/邮箱/URL。

- [ ] **Step 2: 运行确认失败**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/main/__tests__/kernel-exit.test.ts src/main/__tests__/kernel-ready.test.ts src/main/__tests__/kernel-artifact-key.test.ts`
Expected: FAIL。

- [ ] **Step 3: 接线**

- `index.ts`：单实例锁成功后 `configureMainLogging()`→`installMainDiagnostics()`→`app.start`；锁失败只写 stderr，不写 `main.log`；
- `console-message` 只在开发态输出 `renderer.console source=<basename> line=<n>`；
- `will-quit` 停内核后 `markCleanExit()`；
- `kernel.ts`：启动/就绪/停止/异常退出记固定事件；`kernel-exit.log` 用安全 key（写入行内）与安全元数据；主进程不做日志/崩溃目录清理；env 传 `resolvedLogLevel()`；
- `auth.ts`/`invite.ts`/`updater-ipc.ts` 只记固定事件、状态、计数与安全 ID，不记邮箱、令牌、URL、原始 error。

- [ ] **Step 4: 验证**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/main/__tests__/kernel-exit.test.ts src/main/__tests__/kernel-ready.test.ts src/main/__tests__/kernel-artifact-key.test.ts src/main/__tests__/auth-session.test.ts src/main/__tests__/updater.test.ts`
Expected: PASS。
Run: `cd uwork-client/frontend && pnpm typecheck`
Expected: EXIT=0。

- [ ] **Step 5: 提交检查点（获授权后）**

建议提交信息：`feat(client): 主进程生命周期、kernel-exit 与出站 trace 接线`。

---

## 自检清单

- [ ] logger 不渲染对象/Error/数组；非法级别不反显 raw 值。
- [ ] `kernel-exit.log` 不落 stderr 原文；`account_key` 经校验后写入行内。
- [ ] 主进程不做日志/崩溃目录清理；`crash/` 清理由内核后台线程负责且失败不伪报成功。
- [ ] 主进程出站统一带 `X-UWork-Trace-Id`；渲染层不持有 trace。
- [ ] 崩溃判定使用官方 `crashReporter.getLastCrashReport()`；IPC 只收白名单摘要。
- [ ] 主进程生命周期行不写令牌、邮箱、URL、原始异常与 response body。
