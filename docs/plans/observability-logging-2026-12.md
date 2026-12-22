# 系统运行日志体系实施总纲（2026-12）

> 文档角色：战役总纲。需求与设计真源＝[software-design/observability.md](../design/software-design/observability.md) §12（v2）；目录/容量真源＝[data-root.md](../design/software-design/data-root.md) §1.3/§1.4；分栈细则＝[coding-python.md](../conventions/coding-python.md)、[coding-java.md](../conventions/coding-java.md)、[coding-typescript.md](../conventions/coding-typescript.md)。
>
> 本总纲取代此前单体实施计划。实施按下列子计划推进；子计划之间只通过本文与基础子计划登记的共享契约衔接，不互相复制实现。

**Goal:** 在不引入平行日志体系的前提下，先消除现有零正文风险与上下文/路径安全隐患，再分栈落地 §12 v2 的运行日志能力，最后用护栏与验收计划收口。

**Architecture:** 先落基础子计划（现有日志整改、共享 ID/路径校验、选择性 MDC、验收缺口登记），再并行实施内核、客户端、云端三个子计划，最后由验收子计划统一跑护栏、正典回写与跨端验收。官方能力优先：Spring Boot 4.1 内置结构化日志、Spring/Micrometer 上下文传播、SLF4J MDC、Electron crashReporter/IPC、Python 标准库 logging/contextvars/faulthandler/httpx event hooks。

**Tech Stack:** Python 3.12 · uv · FastAPI · pytest；TypeScript · Electron · vitest；Java 25 · Spring Boot 4.1.2 · Maven；护栏 Python 3。

**Spec:** [observability.md §12](../design/software-design/observability.md)、[data-root.md §1.3/§1.4](../design/software-design/data-root.md)、[client/infra.md](../specs/client/infra.md)。

## 子计划与依赖

| 顺序 | 子计划 | 范围 | 依赖 | 可独立交付 |
|---|---|---|---|---|
| 0 | [基础整改与共享契约](observability-logging-foundation-2026-12.md) | 现有零正文整改、共享 ID/路径校验、选择性 MDC、验收缺口登记 | 无 | 是，作为其余三栈前置 |
| 1 | [内核落地](observability-logging-kernel-2026-12.md) | Python trace/格式/级别/中间件/出站头/异常钩子 | 基础子计划 | 是 |
| 2 | [客户端落地](observability-logging-client-2026-12.md) | Electron logger/清理/trace/crash/渲染层摘要 | 基础子计划 | 是 |
| 3 | [云端落地](observability-logging-server-2026-12.md) | Filter/MDC/级别/ECS/异步/定时任务 | 基础子计划 | 是 |
| 4 | [验收与正典收口](observability-logging-acceptance-2026-12.md) | 护栏、跨端验收、LOG-a/h/k 状态、正典回写 | 1～3 完成 | 是 |

基础子计划完成后，内核、客户端、云端可以并行；验收子计划不得在任一栈未完成时把 §12.12 标为全部关闭。

## 共享契约（所有子计划必须遵守）

- **`trace_id`**：唯一形态 `^tr[a-z2-7]{10}$`；只在入口边界生成；跨进程唯一载体 `X-UWork-Trace-Id`；入站值不合法即丢弃并重新生成；业务代码、异常处理器、日志语句不得自造。
- **`account_key`**：日志/崩溃文件名只接受 `bootstrap` 或 `^[a-z2-7]{12}$`；非法值不得拼入路径。
- **`reply_id`**：本轮不从入站 HTTP 头绑定到日志上下文；没有可信来源时不写 `reply_id`，不新增头契约。
- **MDC**：只传播 `trace_id` 与 `job` 两个键；不得使用复制整个 MDC 的无参 `Slf4jThreadLocalAccessor`。
- **零正文**：不写会话/提示词/文件/记忆/人设正文、凭证、邮箱地址与正文、上游原始响应；异常只记类名/码/安全栈帧，不记 `Throwable.getMessage()`；`kernel-exit` 不落原始 stderr。
- **日志值**：端侧 logger 只接受字符串/数字/布尔值；对象、Error、DTO、响应体不得 `String()`/`toString()` 进入日志。
- **日志等级**：`DEBUG / INFO / WARN / ERROR`；端侧非法值回落 INFO 并记 WARN；云端若采用 Boot 官方枚举，必须在正典明确是否允许 `TRACE/FATAL/OFF` 与大小写规则，不能声称 Boot 自动限制为四级。
- **清理**：内核/主进程单族 5MB×3；`logs/` 500MB 软上限按最旧账号族整族删除并保护 `main`/活跃族；`crash/` 7 天且 ≤1GB；`kernel-exit` 覆盖单份且不含原始 stderr；云端 stdout 由部署面轮转。所有数值在基础子计划中登记为“已确认”或“待部署面确认”，不得默默把设计中的【示例】变成硬约束。

## 实施前待裁定项

以下三项未裁定前，不进入对应实现，不把示例值或未授权验证写成硬约束：

1. **云端级别枚举**：推荐采用 Boot 官方 `LogLevel` 全集、产品部署只注入四级；若坚持严格四级，需另立一个最小启动校验任务。
2. **清理数值**：`logs/` 500MB、`crash/` 1GB/7 天、Docker `10m×5`、journal `500M/7day` 当前仍是设计示例或部署面待登记值；确认前不改 data-root 的【示例】标记。
3. **LOG-a 真实链路**：若需要真实模型调用，必须先取得测试账号、费用边界与用户授权；未授权只保留待验收状态。

## 验收缺口登记

- **LOG-a 全链路零正文红验**：需要跨端真实链路；涉及模型调用时必须另行取得付费调用授权，未授权前只能登记为待验收，不得声称通过。
- **LOG-h 诊断包一致性**：US-CLI-63 诊断包导出/设置页 UI 不在本轮范围；保持“明确延期”，不得把 LOG-h 标为已实现。
- **LOG-k 控制台无产**：由验收子计划增加静态扫描；未完成前不得标绿。
- **LOG-b/c/d/e/f/g/i/j**：分别由云端/内核/客户端子计划提供自动化用例，验收子计划只做汇总与复核。

## 非目标

- 不实现 US-CLI-63 诊断包 zip 导出、上传开关与设置页 UI。
- 不引入 OTel/Tracing、electron-log、logstash-logback-encoder、logback-spring.xml。
- 不改业务表、不加 `trace_id` 列、不把 `trace_id` 写入审计载荷。
- 不在本轮修改代码；本总纲与子计划只登记实施路径。

## 执行纪律

- 每子计划按任务完成后先汇报，提交需用户授权；不预授权提交。
- 提交前跑 `make guardrails` 与所改子项目测试；云端 scoped 验证带 `-am`，IT 过滤必须带 `-Dtest=`，以 surefire XML 为权威。
- 任何子计划发现共享契约需要变更，先回写基础子计划/正典，再继续实施，不在子计划内平行定义。
