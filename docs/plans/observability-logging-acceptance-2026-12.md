# 系统运行日志体系验收与正典收口子计划（2026-12）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
>
> 文档角色：收口子计划。依赖 [基础](observability-logging-foundation-2026-12.md)、[内核](observability-logging-kernel-2026-12.md)、[客户端](observability-logging-client-2026-12.md)、[云端](observability-logging-server-2026-12.md) 全部完成；本计划不替未完成子计划补功能。

**Goal:** 用机械护栏、自动化用例与正典回写核对 §12.11/§12.12，如实登记已实现/部分实现/延期项，不把未跑过的验证或未授权的真实模型调用写成通过。

**Architecture:** 验收只消费四份子计划的真实产物与测试结果；`log_policy.py` 做静态不变量，自动化测试做行为判据，正典只回写已验证事实与明确延期项。

**Tech Stack:** Python 3 · Makefile · Maven surefire XML · pytest · vitest · Markdown。

**Spec:** [observability.md §12.11/§12.12](../design/software-design/observability.md)、[data-root.md §1.3/§1.4](../design/software-design/data-root.md)、[architecture.md GUARDRAIL-LOG-01](../design/architecture.md)。

## Global Constraints

- 验收以真实命令退出码、surefire XML、pytest/vitest 输出为证据；管道退出码与“看起来绿”不算证据。
- LOG-a 全链路红验若需要真实模型调用，必须先取得用户对付费调用的明确授权；未授权只登记待验收。
- LOG-h 诊断包导出/设置页 UI 明确延期；不得用“基础日志已实现”替代。
- LOG-k 必须有控制台静态扫描；未实现不得标绿。
- 清理按官方能力收敛并保持较小体积：端侧 `main.log`/`kernel.log` 单文件各 5MB×3、`kernel-exit.log` 单份、`crash/` 100MB/7 天由内核后台清理；云端 Boot 官方文件滚动（dev 与非 dev 均写文件）5MB/7 天/总量 100MB、stdout 保留时由部署面限额（Docker `5m×3`、journal `100M/7day`）；已回写设计、data-root、AGENTS 与代码默认值。
- 文档与注释中文；不新增带日期的 design/specs 战役稿。

---

## Task A1: 验收状态矩阵与待裁定项

**Files:**
- Modify: `docs/plans/observability-logging-2026-12.md`（状态表）
- Create/Modify: `docs/plans/observability-logging-acceptance-2026-12.md`（本文件）
- Modify: `docs/design/software-design/observability.md`（仅在有证据后回写状态）

**Interfaces:**
- Consumes: 四份子计划的实际交付与测试结果。
- Produces: §12.11 每条判据的状态、证据命令、延期原因；§12.12 每项缺口的状态。

- [x] **Step 1: 建立状态矩阵**

逐条登记（2026-12-22 最终状态；详细逐条证据见 §12.11 与 A4 执行记录）：

| 判据 | 状态 | 证据 |
|---|---|---|
| LOG-a | 待授权/待验收 | 未获付费模型调用授权，未执行全链路唯一标记扫描；各栈局部零正文单测见下表行 |
| LOG-b | 已覆盖（分项） | `TraceContextIT`（头＝体、非法重生成、404/500）、内核 `tests/platform/test_observability.py`（中间件与日志行）、`TraceAsyncIT`/`TraceScheduledIT`、`MailConfigIT`；迁移链无 `trace_id`（`log_policy.py` 扫描）；云端失败请求日志行等值未单测直断 |
| LOG-c | 已覆盖（静态门） | `scripts/guardrails/log_policy.py` 三栈生成点白名单扫描，纳入 `make guardrails` |
| LOG-d | 部分覆盖 | `CloudStructuredLoggingIT` 核心键、`LoggingConfigurationTest` 配置断言；键集合逐键等值与 dev 不产 JSON 无独立断言 |
| LOG-e | 部分覆盖 | `TraceAsyncIT`、`TraceScheduledIT`；内核 asyncio 子任务继承无显式用例 |
| LOG-f | 部分覆盖 | `logging.test.ts`、`test_crash_cleanup.py`、`LoggingConfigurationTest`（Boot 官方滚动配置）；内核 5MB×3 仅配置常量无超限用例 |
| LOG-g | 部分覆盖 | `kernel-exit.test.ts`、`log-cleanup.test.ts` 安全元数据（单文件 `kernel-exit.log`，不落 stderr 原文）；无真实 `kill -9` 端到端 |
| LOG-h | 明确延期 | US-CLI-63 诊断包导出/设置页 UI/异常退出界面提示未实现 |
| LOG-i | 已覆盖（单测） | `diagnostics.test.ts`、`AppErrorBoundary.test.tsx` |
| LOG-j | 部分覆盖 | 内核/客户端/云端默认 INFO 与 DEBUG 开关用例；云端 SQL 压级仅配置断言、云端 DEBUG 零正文无运行断言 |
| LOG-k | 已覆盖（静态门） | `log_policy.py` 扫描 `uwork-console/src` 禁止上报标识与日志上报端点 |

- [x] **Step 2: 登记三个实施前裁定**

在总纲与本计划写明（2026-12-22 现状，均未替用户拍板）：

1. 云端 `UWORK_LOG_LEVEL` 是否接受 Boot 的 `TRACE/FATAL/OFF`：**未裁定**；实现按推荐绑定 Boot 官方 `LogLevel` 全集，产品部署只注入 `DEBUG/INFO/WARN/ERROR`。Boot 4.1.2 经 `Binder`＋`ApplicationConversionService`（`LenientStringToEnumConverterFactory`）绑定，枚举转换**大小写不敏感并忽略非字母数字分隔符**（经源码与实测核实，原计划“大小写敏感”表述已更正）；正典 §12.7 如实记录，未写“自动限制四级”；严格四级需另立启动校验任务。
2. 清理方案（端侧单文件 `main.log`/`kernel.log` 各 5MB×3、`kernel-exit.log` 单份、`crash/` 100MB/7 天内核后台清理；云端 Boot 官方文件滚动（dev 与非 dev 均写文件）5MB/7 天/总量 100MB、stdout 保留时部署面限额）：**已按官方能力收敛**；已同步设计、data-root、AGENTS 与代码默认值。
3. LOG-a 是否允许真实模型调用、预算与测试账号：**未授权**；未执行真实模型调用，LOG-a 保持待授权/待验收，不得标通过。

- [x] **Step 3: 验证**

Run: `python3 scripts/guardrails/doc-links.py && python3 scripts/guardrails/terms.py`
Expected: EXIT=0。结果：EXIT=0。

---

## Task A2: 扩展日志护栏与 LOG-k 静态扫描

**Files:**
- Modify: `scripts/guardrails/log_policy.py`
- Modify: `Makefile`（若基础子计划尚未接入）
- Modify: `AGENTS.md`（护栏项数与 `log-policy` 速查）
- Modify: `docs/design/architecture.md`（GUARDRAIL-LOG-01 机械脚本路径）

**Interfaces:**
- Consumes: 基础子计划的前置扫描规则。
- Produces: 生成点唯一、零正文高风险模式、选择性 MDC、路径/头校验、清理规则与控制台无产的机械门。

- [x] **Step 1: 扩展脚本**

至少增加：

- server：logger 参数不得出现 `e.getMessage()`、`message.to()`、`message.subject()`、`message.body()`、`printStackTrace`；
- kernel：不得出现 `print(`、`exc_info=True`、`logger.error("%s", exc)`；`TraceIdMiddleware` 不得读取 `x-uwork-reply-id`；
- client：`formatScalar` 不得对 `unknown` 使用 `String(value)`；`writeKernelExitEvidence` 不得把 `stderrTail` 原文写入文件；main 不得把原始 Error/response body 传给 console；
- server：`MdcPropagationConfig` 不得使用无参 `Slf4jThreadLocalAccessor()`；`TraceIdFilter` 不得读取 reply header；
- 三栈 `trace_id`/account key 正则一致；
- `uwork-console/src` 不得出现 `reportRendererError`、`diagnostics:renderer-error`、日志上报端点或 `window.uwork.diagnostics`（LOG-k）。

- [x] **Step 2: 接入 Makefile/AGENTS/architecture**

`make guardrails` 必须包含 `log-policy`；AGENTS.md 的护栏速查与 architecture 的 GUARDRAIL-LOG-01 行同步脚本路径和判据范围。

- [x] **Step 3: 验证**

Run: `python3 scripts/guardrails/log_policy.py`
Expected: PASS。结果：PASS（含合成违规样本红验，新规则均命中）。
Run: `make guardrails`
Expected: EXIT=0。结果：EXIT=0。

---

## Task A3: 正典回写（只写已验证事实）

**Files:**
- Modify: `docs/design/software-design/observability.md`
- Modify: `docs/design/software-design/data-root.md`
- Modify: `docs/conventions/coding-python.md`、`coding-java.md`、`coding-typescript.md`（仅同步已落地细则）
- Modify: `AGENTS.md`（护栏速查）

**Interfaces:**
- Consumes: A1 状态矩阵、A2 护栏、四份子计划测试证据。
- Produces: 无日期正典的唯一口径；不写实施过程叙事。

- [x] **Step 1: 回写 observability §12.6/§12.7**

- §12.6 登记 Boot 4.1 ECS 实际冻结字段与选择性 MDC（`trace_id`/`job`）；
- §12.7 明确云端级别边界裁定结果；若未裁定，保留待裁定说明，不写错误承诺；
- 记录 `kernel-exit` 不落原始 stderr 的安全元数据口径。

- [x] **Step 2: 回写 §12.10/§12.11/§12.12**

- §12.10 清理已按官方能力收敛并回写：端侧单文件 `main.log`/`kernel.log` 各 5MB×3、`kernel-exit.log` 单份、`crash/` 100MB/7 天由内核后台清理；云端 Boot 官方文件滚动（dev 与非 dev 均写文件）5MB/7 天/总量 100MB、stdout 保留时由部署面限额；
- §12.11 逐条回指自动化用例或明确“待授权/延期”；
- §12.12 只勾销有证据的缺口；LOG-a/LOG-h/LOG-k 未完成时保持未关闭（LOG-k 已由 A2 静态门补齐并经 `make guardrails` 验证）。

- [x] **Step 3: 回写 data-root 与分栈细则**

- `data-root.md` 不把示例值改成硬约束，除非 A1 已记录确认（A1 未确认，保持原样）；
- 三份 conventions 只同步已落地且不重复正典的执行细则。

- [x] **Step 4: 验证**

Run: `make guardrails paths-check`
Expected: EXIT=0。结果：EXIT=0。
Run: `python3 scripts/guardrails/doc-links.py`
Expected: EXIT=0。结果：EXIT=0。

---

## Task A4: 全量验证与最终状态

**Files:**
- 不新增代码文件；证据放 `tmp/`，任务结束清理。

**Interfaces:**
- Consumes: 四份子计划与 A2/A3。
- Produces: 真实验证记录与最终状态矩阵。

- [x] **Step 1: 分栈验证**

Run: `make kernel-test kernel-lint client-check cloud-test`
Expected: EXIT=0。

Run: `cd uwork-server && mvn -q -am -Dtest='RoutingErrorIT,TraceContextIT,TraceAsyncIT,TraceScheduledIT,CloudStructuredLoggingIT,CloudLogLevelDefaultIT,MailConfigIT,DualProductLineIT' -Dgroups=it -Dsurefire.exclude.it= test`
Expected: surefire XML 0 failures/0 errors。

Run: `cd uwork-client/backend && uv run pytest -q`
Expected: PASS。

Run: `cd uwork-client/frontend && pnpm typecheck && pnpm test`
Expected: EXIT=0。

- [x] **Step 2: LOG-a 处理**

- 未获授权：不执行真实模型调用，状态保持“待授权/待验收”；
- 获授权：使用唯一标记贯穿全链路，扫描 kernel/main/kernel-exit/诊断包/云端 stdout；任何命中即红；
- 记录授权范围、测试账号、费用边界与扫描结果，不把授权外调用写成通过。

- [x] **Step 3: 最终状态**

逐条更新 A1 矩阵；任何未执行命令、未授权调用、未实现 LOG-h/LOG-k 不得写“通过”。任务结束清理 `tmp/` 证据。

### 验证执行记录（2026-12-22）

- `make guardrails paths-check`：EXIT=0（terms、doc-links、doc-boundary、dep-direction、kernel-budget、kernel-test-map、client-retirement、log-policy 与 paths-check 全通过）。
- `python3 scripts/guardrails/doc-links.py && python3 scripts/guardrails/terms.py`：EXIT=0。
- `make kernel-test kernel-lint`：EXIT=0（pytest：1123 passed，15 warnings；ruff：All checks passed；mypy：170 source files，no issues）。
- `make client-check`：EXIT=0（tsc 通过；vitest：168 files / 1490 tests passed）。
- `make cloud-test`：EXIT=0（surefire XML 0 failures / 0 errors）。
- 云端 scoped IT（上列 `mvn -q -am ...` 命令）：EXIT=0；surefire XML 逐类：`RoutingErrorIT` 7、`TraceContextIT` 3、`TraceAsyncIT` 1、`TraceScheduledIT` 1、`CloudStructuredLoggingIT` 1、`CloudLogLevelDefaultIT` 1、`MailConfigIT` 28、`DualProductLineIT` 3，合计 45 tests，0 failures / 0 errors / 0 skipped。
- LOG-a：未获授权，未调用真实模型，保持待授权/待验收；未执行全链路唯一标记扫描。
- 环境实测：MySQL 8.4（127.0.0.1:3306，`uwork_cloud_it`）可用；JDK 26.0.2.1 运行 Spring Boot 4.1.2（`java.version=25` 编译目标通过）；uv 0.12.15；pnpm 12.4.2。
- 执行偏差说明：计划原称 Boot 枚举转换“大小写敏感”，经 Boot 4.1.2 源码（`LenientStringToEnumConverterFactory`）与实测（`debug`→`DEBUG`、`off`→`OFF`）更正为宽松大小写不敏感，已回写总纲、本计划与正典 §12.7；`data-root.md` 按待裁定口径未改动。
- 后续收敛修订（2026-12-22，官方能力优先）：云端改用 Boot 官方文件滚动（dev 与非 dev 均写 `logs/uwork-server.log`，5MB/7 天/总量 100MB/启动清理；dev 文件人读、非 dev ECS 文件与 stdout），dev 控制台 pattern 加 `%clr`；内核日志与退出证据改单文件 `logs/kernel.log`/`logs/kernel-exit.log` 并移除跨族清理，`crash/` 保留内核后台线程清理；同步三端文档与测试。复跑：`make kernel-test kernel-lint` EXIT=0（pytest 1128 passed；ruff/mypy 171 source files）、`make client-check` EXIT=0（vitest 168 files / 1483 tests）、`make cloud-test` EXIT=0、`TraceAsyncIT`/`TraceScheduledIT` surefire 各 1 全过、`make guardrails paths-check` EXIT=0。

---

## 自检清单

- [x] 每条 LOG 判据都有真实证据或明确延期/待授权状态。
- [x] LOG-a 未在未授权情况下调用真实模型。
- [x] LOG-h 未因基础日志实现而误标通过。
- [x] LOG-k 有控制台静态扫描。
- [x] 清理按官方能力收敛并保持较小体积（端侧 `main.log`/`kernel.log` 单文件各 5MB×3、`kernel-exit.log` 单份、`crash/` 100MB/7 天内核后台清理；云端 Boot 官方文件滚动（dev 与非 dev 均写文件）5MB/7 天/总量 100MB，stdout 保留时由部署面限额）。
- [x] 正典只回写已验证事实，未新增带日期战役稿。
- [x] 所有验证命令真实执行并保留结果摘要。
