# Java 编码规约（uwork-server · 云端后台服务）

> 铁律入口见根 AGENTS.md；表/接口/错误码登记真源＝software-design/（§号经登记索引定位）。

## 包结构与架构门

- Java 25＋Spring Boot；包＝上下文切片（identity/catalog/commerce/modelgateway/platform）＋common/config。
- ArchUnit 机械门（`ArchitectureRulesTest`，纳入 make cloud-test）：切片无环；分层方向 controller←service←dao/manager；common/config 不依赖业务上下文；分层包内顶层类名后缀一致。
- 禁引用 uwork-client 资产，跨端只走接口（GUARDRAIL-14 扫描）。

## 接口与错误

- 错误体统一 RFC 9457 ProblemDetail：`{type,title,status,code,detail,trace_id}`，`GlobalExceptionHandler` 统一落；成功响应直接返回资源 JSON，**无 `{code,message,data}` 包装**（ADR-022）。
- 错误码先登记 software-design 再实现；字段级契约登记在所属模块节，不设 contracts 资产。
- 接口兼容性由消费方直调真实接口的集成测试暴露，不建 schema 契约管线。

## 日志与可观测

（口径真源＝software-design/observability.md §12，本节只写执行细则）

- `trace_id`（`tr`＋10 位 `[a-z2-7]`）只在最高优先级 Servlet Filter 入口采信/生成并写 MDC，`finally` 清理；响应头与 RFC 9457 错误体 `trace_id` 同源，**异常处理器读 MDC，禁在异常处理或日志语句里自造**（§12.3.2/§12.6）。
- 用 Spring Boot 4.1 内置结构化日志与官方文件滚动：dev 控制台人读 pattern 用 `%clr(...)` 配色并加 `%X{trace_id:-}`/`%X{job:-}`；dev 与非 dev 均写 `logging.file.name=logs/uwork-server.log`＋`logging.logback.rollingpolicy.*`（5MB/7 天/100MB/启动清理）；dev 文件用含 `trace_id`/`job` 的人读 pattern，非 dev 文件与控制台均用 `logging.structured.format.file/console=ecs`（只读文件部署可用 `logging.console.enabled=false` 关闭控制台）；不手写 logback 编码器、不引日志第三方依赖、不建 `logback-spring.xml`（§12.6）。
- 异步与流式：`MdcPropagationConfig` 注册选择性 `Slf4jThreadLocalAccessor("trace_id", "job")`＋`ContextPropagatingTaskDecorator` 复制 MDC（只复制两个键）；`@Scheduled` 与启动恢复经 `TraceContext.inJob` 入口生成 `trace_id` 并记 `job=`（开始/结束仅 DEBUG，默认 INFO 不输出周期噪声）；访问日志字段仍以调用对象为入参真源、不以 MDC 为真源（§12.3.3/§12.3.4）。
- 记录规范：SLF4J `{}` 占位符；异常经 `SafeLog.errorName`/`SafeLog.stackFrames` 只记类名与安全栈帧，禁传 Throwable、禁记 `getMessage()`（Boot ECS 会输出 `error.message`）；禁拼接、禁把 DTO/请求体 `toString` 进日志；调用级留痕走专有 logger（`GATEWAY_ACCESS` 一行 JSON，字段真源 §6.9）；聚合量走 actuator＋micrometer。
- JDBC/连接池/ORM 的 SQL 语句级日志任何档位都不开（`application.yml` 固定 `org.springframework.jdbc.core`/`org.springframework.jdbc.datasource`/`com.zaxxer.hikari` 为 WARN）；级别开关 `logging.level.com.uwork` 绑 `UWORK_LOG_LEVEL`，缺省 INFO——Boot 官方 `LogLevel` 接收 `TRACE/FATAL/OFF` 且绑定宽松大小写不敏感，产品部署只注入 `DEBUG/INFO/WARN/ERROR`，严格四级校验待裁定（§12.7）。

## 数据库

- 库结构唯一真源＝Flyway 迁移链（`src/main/resources/db/migration`）：改表先登记再新增 `V{n}__x.sql`，**已应用迁移不修改**；本地库经 `make cloud-db-reset` 重建。
- 破坏性迁移用 placeholder 守卫＋专用重置命令（V5 `commercial_reset_authorized` 先例）；普通启动/迁移必须拒绝执行。
- 重建库先授权：停进程→整目录备份＋SHA-256→移动旧目录；失败从备份完整恢复，禁自动删库。

## 通用操作与测试

- 字符串/集合/日期/加密/脱敏优先 Hutool，禁自造工具轮子。
- 单测与 IT 组分离：`make cloud-test` 默认不含 `it` 组；IT 直调真实接口与真实库。
- scoped 验证必须 `-am`（防 ~/.m2 陈旧快照假红）；结果以 surefire XML 为权威，管道退出码不可信。
- 云端审计与运营报表不含会话正文、提示词、文件正文（REQ-QUALITY-04）；密钥只写不回显。