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

- `trace_id` 只在入口边界生成（HTTP 请求过滤器、无请求上下文的定时任务入口）并写 MDC；响应头、错误体 `trace_id` 与日志行同源，**禁在异常处理或日志语句里自造 `trace_id`**（§12.2）。
- 应用侧不自开日志文件、不自做滚动；stdout 为唯一交付面，`logback-spring.xml` 只承担 profile 分档（dev 人读 / prod 一行 JSON）与 MDC 字段（§12.4/§12.7）。
- 调用级留痕走专有 logger（`GATEWAY_ACCESS` 先例），字段面以 §6.9 登记为真源；聚合量走 actuator＋micrometer，不用日志行充当指标源。
- JDBC/连接池的 SQL 语句级日志任何档位都不开（语句含用户数据）；级别开关 `logging.level.com.uwork` 绑 `UWORK_LOG_LEVEL`，缺省 INFO（§12.5）。

## 数据库

- 库结构唯一真源＝Flyway 迁移链（`src/main/resources/db/migration`）：改表先登记再新增 `V{n}__x.sql`，**已应用迁移不修改**；本地库经 `make cloud-db-reset` 重建。
- 破坏性迁移用 placeholder 守卫＋专用重置命令（V5 `commercial_reset_authorized` 先例）；普通启动/迁移必须拒绝执行。
- 重建库先授权：停进程→整目录备份＋SHA-256→移动旧目录；失败从备份完整恢复，禁自动删库。

## 通用操作与测试

- 字符串/集合/日期/加密/脱敏优先 Hutool，禁自造工具轮子。
- 单测与 IT 组分离：`make cloud-test` 默认不含 `it` 组；IT 直调真实接口与真实库。
- scoped 验证必须 `-am`（防 ~/.m2 陈旧快照假红）；结果以 surefire XML 为权威，管道退出码不可信。
- 云端审计与运营报表不含会话正文、提示词、文件正文（REQ-QUALITY-04）；密钥只写不回显。