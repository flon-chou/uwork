# 系统运行日志体系云端落地子计划（2026-12）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
>
> 文档角色：云端子计划。依赖 [基础整改与共享契约](observability-logging-foundation-2026-12.md) 完成后实施；基础子计划已落地选择性 MDC、server 现有零正文整改与 `TraceIds`，本计划不重复实现。

**Goal:** 在 Spring Boot 4.1.2 上落地 `trace_id` Filter/MDC 同源、异常体与邮件域同源、日志级别分档、Boot 内置 ECS、异步/定时上下文保持，并补齐 standalone MockMvc 与结构化日志验收。

**Architecture:** `TraceIdFilter` 只在 HTTP 入口采信/生成 `trace_id`；`TraceContext` 负责 MDC 与定时任务入口；`GlobalExceptionHandler`/邮件域只读上下文；异步传播复用基础子计划已注册的官方 `ContextPropagatingTaskDecorator`＋选择性 `Slf4jThreadLocalAccessor("trace_id","job")`；结构化日志与级别全部走 Boot 官方配置。

**Tech Stack:** Java 25 · Spring Boot 4.1.2 · Spring Framework 7 · SLF4J/Logback · Maven · JUnit 5。

**Spec:** [observability.md §12.3/§12.6/§12.7/§12.9/§12.10/§12.11](../design/software-design/observability.md)、[coding-java.md](../conventions/coding-java.md)。

## Global Constraints

- 依赖基础子计划已提供的 `TraceIds`、`MdcPropagationConfig`（选择性 `trace_id`/`job`）与 server 现有日志整改；不重复创建同类工具。
- `TraceIdFilter` 只处理 `X-UWork-Trace-Id`；不读取 `reply_id`；入站非法值丢弃并重新生成，不回显。
- 响应头在 chain 前设置，并在 chain 后未提交时再次设置，保证错误路径不丢头。
- 异常日志只记 status/code/异常类名/安全栈帧，不记 `getMessage()`、请求体、DTO、响应体。
- 云端 `UWORK_LOG_LEVEL` 的枚举边界必须先裁定：Boot `LogLevel` 还接受 `TRACE/FATAL/OFF`，且枚举转换大小写敏感；不得声称 Boot 自动限制为四级。
- 不写 `EnvironmentPostProcessor`、不建 `logback-spring.xml`、不引日志 encoder；结构化日志与文件滚动只用 Boot 内置 ECS 与 `logging.file.name`/`logging.logback.rollingpolicy.*`。
- 提交需用户授权；本计划不预授权提交。

---

## Task S1: `trace_id` Filter、MDC 同源与异常/邮件域

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/common/TraceContext.java`
- Create: `uwork-server/src/main/java/com/uwork/server/common/TraceIdFilter.java`
- Create: `uwork-server/src/main/java/com/uwork/server/config/TraceFilterConfig.java`
- Create: `uwork-server/src/main/java/com/uwork/server/common/SafeLog.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/common/GlobalExceptionHandler.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/platform/mail/service/MailConnectionTester.java`、`MailConfigService.java`
- Update tests: `GlobalExceptionHandlerTest.java`、`HealthTest.java`、`ApiExceptionMappingTest.java`、`CapabilityContentEndpointTest.java`、`RoutingErrorIT.java`、`MailConnectionTesterTest.java`、`MailConfigServiceTest.java`、`NonDevConfigurationIT.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/TraceContextIT.java`

**Interfaces:**
- Consumes: 基础 `TraceIds`、选择性 `MdcPropagationConfig`。
- Produces:
  - `TraceContext.HEADER`、`MDC_TRACE_ID="trace_id"`、`MDC_JOB="job"`、`generate()`、`isValid()`、`current()`、`inJob()`；
  - `TraceIdFilter`：最高优先级 `FilterRegistrationBean`；
  - `SafeLog.errorName(Throwable)`、`SafeLog.stackFrames(Throwable)`；
  - 错误体 `trace_id`、响应头、日志 MDC 同源。

- [ ] **Step 1: 写失败测试**

`TraceContextIT` 覆盖：

```java
@Test
void 合法头响应头与错误体同源() throws Exception { /* 404 + X-UWork-Trace-Id + body.trace_id */ }

@Test
void 非法头重新生成且不回显() throws Exception { /* header/body 均为 tr[a-z2-7]{10}，不等于 bad */ }

@Test
void 响应提交前错误路径仍保留响应头() throws Exception { /* 4xx/5xx 都断言 header */ }
```

更新 standalone MockMvc 的三个测试：

- `GlobalExceptionHandlerTest`、`HealthTest`、`CapabilityContentEndpointTest` 的 builder 都加 `.addFilters(new TraceIdFilter())`；
- `CapabilityContentEndpointTest` 的 `$.trace_id` 改为匹配 `tr[a-z2-7]{10}`，并断言响应头同值；
- `ApiExceptionMappingTest` 在调用 handler 前后设置/清理 `MDC.trace_id`；
- `RoutingErrorIT` 的 `[a-z2-7]{12}` 改为 `tr[a-z2-7]{10}`，并断言响应头＝错误体；
- `MailConnectionTesterTest`、`MailConfigServiceTest`、`NonDevConfigurationIT` 整个测试类用 `@BeforeEach/@AfterEach` 设置/清理合法 MDC，避免 `Map.of(..., trace_id, null)`。

- [ ] **Step 2: 运行确认失败**

Run: `cd uwork-server && mvn -q -am -Dtest='GlobalExceptionHandlerTest,HealthTest,ApiExceptionMappingTest,CapabilityContentEndpointTest,MailConnectionTesterTest,MailConfigServiceTest' test`
Expected: FAIL（Filter/TraceContext 不存在或 trace_id 断言不匹配）。

- [ ] **Step 3: 实现 `TraceContext` 与 Filter**

`TraceContext`：

```java
public static <T> T inJob(String job, Supplier<T> action) {
    String traceId = TraceIds.generate();
    long started = System.nanoTime();
    try (MDC.MDCCloseable trace = MDC.putCloseable(MDC_TRACE_ID, traceId);
            MDC.MDCCloseable jobScope = MDC.putCloseable(MDC_JOB, job)) {
        log.debug("定时任务开始 job={}", job);
        try {
            return action.get();
        } finally {
            log.debug("定时任务结束 job={} duration_ms={}", job,
                    (System.nanoTime() - started) / 1_000_000);
        }
    }
}
```

`TraceIdFilter`：

- 入站头经 `TraceIds.isValid`；非法/缺失生成；
- chain 前 `response.setHeader`；
- `try (MDC.putCloseable(...))` 包裹 chain；
- `finally` 在 `!response.isCommitted()` 时再次 `setHeader`；
- 不读取 `reply_id`，不记录入站头原文。

`TraceFilterConfig` 用 `FilterRegistrationBean`＋`Ordered.HIGHEST_PRECEDENCE`＋`/*`。

- [ ] **Step 4: 改异常与邮件域**

`GlobalExceptionHandler`：

- 四处 `ShortId.next()` 改为 `TraceContext.current()`；
- 5xx 统一 `log.error("请求处理失败 status={} code={} error={} stack={}", ...)`，栈用 `SafeLog.stackFrames`，不传 `Throwable`；
- 4xx 不新增 ERROR；保留既有错误体形状。

`MailConnectionTester`、`MailConfigService`：

- 删除 trace 用途的 `ShortId.next()`；
- 统一 `TraceContext.current()`；
- `Map.of`/审计 metadata 不得接收 null；非请求调用方必须先确认在 `TraceContext.inJob` 或其他已登记入口内。

- [ ] **Step 5: 验证**

Run: `cd uwork-server && mvn -q -am -Dtest='GlobalExceptionHandlerTest,HealthTest,ApiExceptionMappingTest,CapabilityContentEndpointTest,MailConnectionTesterTest,MailConfigServiceTest,NonDevConfigurationIT' test`
Expected: PASS。
Run: `cd uwork-server && mvn -q -am -Dtest='RoutingErrorIT,TraceContextIT,MailConfigIT' -Dgroups=it -Dsurefire.exclude.it= test`
Expected: PASS（surefire XML 0 failures）。

- [ ] **Step 6: 提交检查点（获授权后）**

建议提交信息：`feat(server): trace_id Filter、MDC 同源与安全异常日志`。

---

## Task S2: 日志级别分档与 Boot 内置 ECS

**Files:**
- Modify: `uwork-server/src/main/resources/application.yml`
- Modify: `uwork-server/src/test/resources/application.yml`
- Test: `uwork-server/src/test/java/com/uwork/server/config/LoggingConfigurationTest.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/CloudStructuredLoggingIT.java`、`CloudLogLevelDefaultIT.java`

**Interfaces:**
- Consumes: S1 的 `trace_id`/`job` MDC；基础子计划的选择性传播。
- Produces: Boot 官方 `logging.level`、官方文件滚动与 ECS、dev 人读 pattern、非 dev ECS JSON；不写自定义 encoder/后处理器。

- [ ] **Step 0: 级别边界裁定（实施前必须完成）**

在正典/本子计划记录以下二选一，未裁定不得实施：

- **推荐（官方优先）**：云端接受 Boot `LogLevel` 全部枚举，但产品部署只注入 `DEBUG/INFO/WARN/ERROR`；§12.7 明确“产品口径四级，Boot 额外枚举不属于产品契约”；
- **严格四级**：增加一个很小的启动校验，拒绝 `TRACE/FATAL/OFF` 与非法大小写；这会重新引入自研，不作为默认方案。

无论选择哪项，都不得写“Boot 自动保证四级”。

- [ ] **Step 1: 写失败测试**

`LoggingConfigurationTest` 读取 `src/main/resources/application.yml` 的 YAML documents，断言：

- base：`logging.level.root=INFO`、`logging.level.com.uwork=${UWORK_LOG_LEVEL:INFO}`、JDBC/Hikari 为 WARN；
- dev document：`spring.config.activate.on-profile=dev`，pattern 含 `%clr(`、`%X{trace_id:-}`、`%X{job:-}`；
- base document：`logging.file.name=logs/uwork-server.log`、`logging.logback.rollingpolicy.*`（5MB/7 天/100MB/启动清理）、`logging.pattern.file` 含 `trace_id`/`job` 槽位；
- 非 dev document：`logging.structured.format.console=ecs`、`logging.structured.format.file=ecs`、`logging.structured.ecs.service.name=uwork-server`。

`CloudStructuredLoggingIT` 断言一行可解析 JSON，包含 `@timestamp`、`log.level`、`log.logger`、`message`、`service.name`、`trace_id`、`ecs.version`；`CloudLogLevelDefaultIT` 断言默认 INFO 不输出 DEBUG、INFO 可输出。

- [ ] **Step 2: 运行确认失败**

Run: `cd uwork-server && mvn -q -am -Dtest='LoggingConfigurationTest' test`
Expected: FAIL（application.yml 无 logging 段）。

- [ ] **Step 3: 修改配置**

主配置追加：

```yaml
logging:
  file:
    name: logs/uwork-server.log
  logback:
    rollingpolicy:
      max-file-size: 5MB
      max-history: 7
      total-size-cap: 100MB
      clean-history-on-start: true
  pattern:
    file: "%d{yyyy-MM-dd'T'HH:mm:ss.SSSXXX} %-5p %logger{36} [%thread] trace_id=%X{trace_id:-} job=%X{job:-} - %msg%n"
  level:
    root: INFO
    com.uwork: ${UWORK_LOG_LEVEL:INFO}
    org.springframework.jdbc.core: WARN
    org.springframework.jdbc.datasource: WARN
    com.zaxxer.hikari: WARN

---
spring:
  config:
    activate:
      on-profile: dev
logging:
  pattern:
    console: "%clr(%d{yyyy-MM-dd'T'HH:mm:ss.SSSXXX}){faint} %clr(%-5p){} %clr(%logger{36}){cyan} %clr([%thread]){faint} %clr(trace_id=%X{trace_id:-}){faint} %clr(job=%X{job:-}){faint} - %msg%n"

---
spring:
  config:
    activate:
      on-profile: "!dev"
logging:
  structured:
    format:
      console: ecs
      file: ecs
    ecs:
      service:
        name: uwork-server
```

测试配置追加同一 dev pattern；不引入 `logback-spring.xml`。

- [ ] **Step 4: 验证**

Run: `cd uwork-server && mvn -q -am -Dtest='LoggingConfigurationTest' test`
Expected: PASS。
Run: `cd uwork-server && mvn -q -am -Dtest='CloudStructuredLoggingIT,CloudLogLevelDefaultIT' -Dgroups=it -Dsurefire.exclude.it= test`
Expected: PASS；如 ECS 键名与断言不符，以 Boot 4.1.2 实际输出冻结并回写 §12.6，不修改 formatter。

- [ ] **Step 5: 提交检查点（获授权后）**

建议提交信息：`feat(server): 日志级别分档与 Boot 内置 ECS 配置`。

---

## Task S3: 异步与定时任务上下文

**Files:**
- Modify: `uwork-server/src/main/java/com/uwork/server/commerce/billing/service/ReconcileJob.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/commerce/billing/service/RenewalRetryJob.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/commerce/billing/service/SubscriptionExpiryJob.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/identity/organization/service/InvitationExpiryJob.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/UworkServerApplication.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/TraceAsyncIT.java`、`TraceScheduledIT.java`

**Interfaces:**
- Consumes: S1 `TraceContext.inJob`；基础子计划 `MdcPropagationConfig`；Boot 官方 `applicationTaskExecutor`。
- Produces: 五个 `@Scheduled` 入口与启动恢复监听均带 `trace_id`＋`job`；StreamingResponseBody 异步行保留入口 `trace_id`。

- [ ] **Step 1: 写失败测试**

`TraceAsyncIT` 使用 `@Import` 明确导入测试配置（补 `org.springframework.context.annotation.Import`），测试 controller 返回 `StreamingResponseBody` 并在异步体记录固定 INFO；断言输出含 `trace_id=tra2bcdefghj`。

`TraceScheduledIT` 直接调用 `InvitationExpiryJob.scheduledExpiry()`，断言输出含 `job=InvitationExpiryJob.scheduledExpiry` 与 `trace_id=tr[a-z2-7]{10}`。

- [ ] **Step 2: 运行确认失败**

Run: `cd uwork-server && mvn -q -am -Dtest='TraceAsyncIT,TraceScheduledIT' -Dgroups=it -Dsurefire.exclude.it= test`
Expected: FAIL（入口未包 `inJob` 或异步 MDC 未传播）。

- [ ] **Step 3: 包装入口**

- `ReconcileJob.scheduledRecovery`：`TraceContext.inJob("ReconcileJob.scheduledRecovery", this::recoverPending)`；
- `ReconcileJob.dailyIdentity`：提取原方法体为 private 方法，公开入口包 `TraceContext.inJob`；
- `RenewalRetryJob.scheduledRenewalScan`、`SubscriptionExpiryJob.scheduledExpiry`、`InvitationExpiryJob.scheduledExpiry` 同样包装；
- `UworkServerApplication.recoveryOnStartup` 包 `TraceContext.inJob("startup.recovery", ...)`；
- 不新增 `@Scheduled` 方法，不改变 `DualProductLineIT` 白名单。

- [ ] **Step 4: 验证**

Run: `cd uwork-server && mvn -q -am -Dtest='TraceAsyncIT,TraceScheduledIT,DualProductLineIT' -Dgroups=it -Dsurefire.exclude.it= test`
Expected: PASS（surefire XML 0 failures）。

- [ ] **Step 5: 提交检查点（获授权后）**

建议提交信息：`feat(server): 定时与异步入口保持 trace_id/job 上下文`。

---

## 自检清单

- [ ] Filter 不读 `reply_id`；响应头与错误体同源，错误路径不丢头。
- [ ] `GlobalExceptionHandler`/邮件域只读 MDC；无 `ShortId.next()` 生成 trace。
- [ ] 5xx 日志不写 message/请求体/响应体；安全栈不含 message。
- [ ] 级别边界已裁定，未声称 Boot 自动限制四级。
- [ ] ECS 使用 Boot 内置配置；无 encoder、logback-spring、后处理器。
- [ ] 选择性 MDC 已由基础子计划提供；本计划不复制整个 MDC。
- [ ] 五个调度入口与启动恢复均带 `trace_id`/`job`；raw executor 审计结论已登记。
