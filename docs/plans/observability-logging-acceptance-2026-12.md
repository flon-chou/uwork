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
- 清理数值（500MB、1GB、Docker 10m×5、journal 500M/7day）在实施前必须得到用户/部署面确认；未确认时保留设计中的【示例】标记，不把示例改成硬约束。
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

- [ ] **Step 1: 建立状态矩阵**

逐条登记：

| 判据 | 状态 | 证据 |
|---|---|---|
| LOG-a | 待授权/待验收 | 全链路唯一标记扫描；真实模型调用需授权 |
| LOG-b | 待云端/内核用例 | `TraceContextIT`、内核 middleware 测试 |
| LOG-c | 待护栏 | `log_policy.py` 生成点扫描 |
| LOG-d | 待云端用例 | `LoggingConfigurationTest`、`CloudStructuredLoggingIT` |
| LOG-e | 待云端用例 | `TraceAsyncIT`、`TraceScheduledIT` |
| LOG-f | 待客户端/内核用例 | `log-cleanup.test.ts`、kernel rotation 测试 |
| LOG-g | 待客户端用例 | `kernel-exit.test.ts` |
| LOG-h | 明确延期 | US-CLI-63 诊断包未实现 |
| LOG-i | 待客户端用例 | renderer whitelist 测试 |
| LOG-j | 待云端用例 | 默认 INFO/DEBUG 开关测试 |
| LOG-k | 待护栏 | 控制台静态扫描 |

- [ ] **Step 2: 登记三个实施前裁定**

在总纲与本计划写明：

1. 云端 `UWORK_LOG_LEVEL` 是否接受 Boot 的 `TRACE/FATAL/OFF`；
2. 清理数值是否确认；
3. LOG-a 是否允许真实模型调用、预算与测试账号。

未裁定项保持“待裁定”，不得进入实现或文档硬约束。

- [ ] **Step 3: 验证**

Run: `python3 scripts/guardrails/doc-links.py && python3 scripts/guardrails/terms.py`
Expected: EXIT=0。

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

- [ ] **Step 1: 扩展脚本**

至少增加：

- server：logger 参数不得出现 `e.getMessage()`、`message.to()`、`message.subject()`、`message.body()`、`printStackTrace`；
- kernel：不得出现 `print(`、`exc_info=True`、`logger.error("%s", exc)`；`TraceIdMiddleware` 不得读取 `x-uwork-reply-id`；
- client：`formatScalar` 不得对 `unknown` 使用 `String(value)`；`writeKernelExitEvidence` 不得把 `stderrTail` 原文写入文件；main 不得把原始 Error/response body 传给 console；
- server：`MdcPropagationConfig` 不得使用无参 `Slf4jThreadLocalAccessor()`；`TraceIdFilter` 不得读取 reply header；
- 三栈 `trace_id`/account key 正则一致；
- `uwork-console/src` 不得出现 `reportRendererError`、`diagnostics:renderer-error`、日志上报端点或 `window.uwork.diagnostics`（LOG-k）。

- [ ] **Step 2: 接入 Makefile/AGENTS/architecture**

`make guardrails` 必须包含 `log-policy`；AGENTS.md 的护栏速查与 architecture 的 GUARDRAIL-LOG-01 行同步脚本路径和判据范围。

- [ ] **Step 3: 验证**

Run: `python3 scripts/guardrails/log_policy.py`
Expected: PASS。
Run: `make guardrails`
Expected: EXIT=0。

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

- [ ] **Step 1: 回写 observability §12.6/§12.7**

- §12.6 登记 Boot 4.1 ECS 实际冻结字段与选择性 MDC（`trace_id`/`job`）；
- §12.7 明确云端级别边界裁定结果；若未裁定，保留待裁定说明，不写错误承诺；
- 记录 `kernel-exit` 不落原始 stderr 的安全元数据口径。

- [ ] **Step 2: 回写 §12.10/§12.11/§12.12**

- §12.10 只写已确认清理数值；未确认数值继续标【示例】或“部署面待登记”；
- §12.11 逐条回指自动化用例或明确“待授权/延期”；
- §12.12 只勾销有证据的缺口；LOG-a/LOG-h/LOG-k 未完成时保持未关闭。

- [ ] **Step 3: 回写 data-root 与分栈细则**

- `data-root.md` 不把示例值改成硬约束，除非 A1 已记录确认；
- 三份 conventions 只同步已落地且不重复正典的执行细则。

- [ ] **Step 4: 验证**

Run: `make guardrails paths-check`
Expected: EXIT=0。
Run: `python3 scripts/guardrails/doc-links.py`
Expected: EXIT=0。

---

## Task A4: 全量验证与最终状态

**Files:**
- 不新增代码文件；证据放 `tmp/`，任务结束清理。

**Interfaces:**
- Consumes: 四份子计划与 A2/A3。
- Produces: 真实验证记录与最终状态矩阵。

- [ ] **Step 1: 分栈验证**

Run: `make kernel-test kernel-lint client-check cloud-test`
Expected: EXIT=0。

Run: `cd uwork-server && mvn -q -am -Dtest='RoutingErrorIT,TraceContextIT,TraceAsyncIT,TraceScheduledIT,CloudStructuredLoggingIT,CloudLogLevelDefaultIT,MailConfigIT,DualProductLineIT' -Dgroups=it -Dsurefire.exclude.it= test`
Expected: surefire XML 0 failures/0 errors。

Run: `cd uwork-client/backend && uv run pytest -q`
Expected: PASS。

Run: `cd uwork-client/frontend && pnpm typecheck && pnpm test`
Expected: EXIT=0。

- [ ] **Step 2: LOG-a 处理**

- 未获授权：不执行真实模型调用，状态保持“待授权/待验收”；
- 获授权：使用唯一标记贯穿全链路，扫描 kernel/main/kernel-exit/诊断包/云端 stdout；任何命中即红；
- 记录授权范围、测试账号、费用边界与扫描结果，不把授权外调用写成通过。

- [ ] **Step 3: 最终状态**

逐条更新 A1 矩阵；任何未执行命令、未授权调用、未实现 LOG-h/LOG-k 不得写“通过”。任务结束清理 `tmp/` 证据。

---

## 自检清单

- [ ] 每条 LOG 判据都有真实证据或明确延期/待授权状态。
- [ ] LOG-a 未在未授权情况下调用真实模型。
- [ ] LOG-h 未因基础日志实现而误标通过。
- [ ] LOG-k 有控制台静态扫描。
- [ ] 清理数值未从【示例】静默升级为硬约束。
- [ ] 正典只回写已验证事实，未新增带日期战役稿。
- [ ] 所有验证命令真实执行并保留结果摘要。
