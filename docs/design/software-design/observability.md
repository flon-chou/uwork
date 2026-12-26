# 12. 系统运行日志体系

> 元信息：角色=域设计·跨端运行日志（客户端主进程/渲染层、本地内核、云端、控制台留痕口径唯一登记处）｜状态=基线 v2（2026-12-13 按语言×架构×场景重设计；2026-12-22 三端实现与验收回写，已落地证据与未关闭项见 §12.11/§12.12）
> 上游：REQ-QUALITY-04（隐私上限）、REQ-QUALITY-06（reply_id 串联可观测）、US-CLI-62（内核状态与重启）、US-CLI-63（崩溃转储与本地诊断）
> 关联：§1.3/§1.4（`logs/`、`crash/` 目录与容量行）、§6.9（网关访问日志字段与指标）、§9.5（诊断事件上送与聚合）、§2.6.1（审计哈希链）、§11.8/§11.9（内核监管与诊断包）、architecture §4（RFC 9457 错误体）、GUARDRAIL-GW-01 / GUARDRAIL-LOG-01
> 边界：本文只定「运行日志与访问日志」的生成、格式、落盘、级别、关联与脱敏；诊断事件字段在 §9.5、审计事件在 §2.6.1、网关访问日志字段在 §6.9，本文不重复定义。

## 12.1 定位与四类留痕通道分界

本域回答三件事：**谁在什么场景读哪一份日志**（§12.2/§12.10）、**跨进程跨层靠什么串起来**（§12.3）、**红线怎么守住**（§12.9/§12.11）。系统有且只有四类留痕通道，各自事实源、消费者与离机方式不同，**不得互相充当**（不用运行日志代替审计取证，不用审计表代替排障日志，不用诊断事件通道搬运日志行）。

| 通道 | 标准词 | 目的 | 消费者 | 落点 | 是否离机 | 含正文 |
|---|---|---|---|---|---|---|
| 运行日志 | `runtime_log` | 本机/本实例排障 | 用户、支持人员、开发、运维 | 端侧 `logs/` 文件（§12.10）；云端 Boot 文件与 stdout（§12.6/§12.10） | 仅随诊断包导出（§11.9）时离机 | 否 |
| 访问日志 | `access_log` | 一次外部调用的调用级留痕 | 采集器、对账 | 云端 stdout 专有 logger `GATEWAY_ACCESS`（§6.9） | 由部署侧采集 | 否 |
| 诊断事件 | `diagnostic_event` | 元数据级质量信号云端聚合 | 平台运营聚合面 | `business_diagnostic_event`（§9.5/§2.7.1） | 是（独立通道上送） | 否 |
| 审计事件 | `audit_event` | 不可抵赖的「谁对什么做了什么」 | 合规、审计查询 | `system_audit_event` 哈希链（§2.6.1） | 是（白名单载荷） | 否 |

运行日志与访问日志是**过程证据**（可滚动、可丢、不作合规依据）；诊断事件与审计事件是**结构化记录**（有表、有链、有幂等键，作运营与合规依据）。一个事实只在所属通道留一次痕。

## 12.2 场景与读取面（先定谁读，再定写什么）

| 场景 | 触发 | 读取面 | 关联键 | 排障完成标志 |
|---|---|---|---|---|
| S-1 用户报障→支持定位 | 用户反馈某次请求失败/卡住，给出界面短标识或诊断包 | 诊断包内 `logs/`（§12.10）＋云端日志文件/stdout 按同值过滤 | `trace_id` | 同值 `trace_id` 在客户端与云端两侧各检索到该请求行，不看正文即可判定失败发生在哪一层 |
| S-2 本地开发调试 | 本机复现、跑测试 | `<数据根>/logs/*.log`＋终端 `UWORK_LOG_LEVEL=DEBUG` | 无也行；有则 `trace_id`（`reply_id` 本轮不绑定入日志上下文） | DEBUG 只见分段耗时与状态字段，正文仍零命中（§12.7） |
| S-3 云端值班排障 | 5xx、告警、用户提供短标识 | 云端 Boot 文件（prod ECS JSON）＋stdout＋actuator/micrometer（§6.9） | `trace_id`；业务一律 `reply_id` | 同请求日志行含 时间/级别/logger/trace_id/异常类与栈；业务表内查不到 `trace_id` 列值 |
| S-4 网关调用对账与拒绝分析 | 某次模型调用失败、计费或拒绝疑问 | `GATEWAY_ACCESS` 访问日志行＋网关调用记录表（§6.9） | `request_id`（业务关联 `reply_id`） | 每次调用恰一行，流式中断/拒绝/不可用同样留行 |
| S-5 内核异常退出与崩溃取证 | 内核退出、主进程崩溃、渲染层白屏 | `main.log`、`kernel.log`、`kernel-exit.log`、`crash/`（§12.10） | `account_key=<account_id 或 bootstrap>`；`trace_id` 若有 | 退出码/信号、时间、stderr 字节数与 SHA-256 摘要可得（不落原文）；重启后「上次异常退出」判定与转储存在一致（界面提示随 US-CLI-63 延期） |
| S-6 隐私红线验证 | 发布前、新增日志行后 | 红验产物（§12.9 机制） | 唯一标记文本 | 唯一标记提示词全链路零命中 |

## 12.3 运行时拓扑与标识贯通

### 12.3.1 写入者矩阵（谁写哪个面，为何是单写者）

| 运行时 | 进程模型 | 日志写入面 | 单写者依据 |
|---|---|---|---|
| 客户端主进程（Electron / TypeScript） | 单实例（`requestSingleInstanceLock`） | `logs/main.log`；渲染层摘要经 IPC 归并后仍由主进程写 | 单实例锁保证同机同数据根只有一个写者；内核不写该文件 |
| 本地内核（Python / uvicorn + FastAPI） | 每账号一个进程（账号级单例锁，§11.8）；无账号为引导运行时 | `logs/kernel.log`（单文件；历次活跃运行依次追加） | 任一时刻只有一个活跃内核（主进程串行启停），进程内单写者 |
| 云端（Java / Spring Boot） | 无状态、可多副本 | `logs/uwork-server.log`（Boot 文件）＋stdout（可按部署关闭） | 每个副本各自文件与 stdout；文件由 Boot RollingFileAppender 单写者，stdout 由部署面聚合与限额（§12.10） |
| 控制台（React，浏览器） | 用户浏览器页面 | 无落盘、无采集、无上报 | 不产运行日志（§12.5 末） |

### 12.3.2 三个关联标识（语义分层，互不替代）

| 标识 | 语义 | 形态 | 生成点 | 是否入库 |
|---|---|---|---|---|
| `reply_id` | 一次用户输入到回复结束的执行轮（业务主键，术语表 A.2.4） | 短 ID（§2.2） | 内核 | 是 |
| `request_id` | 一次模型网关调用（出口头登记 §6.9） | `krq` + 6 位十六进制 | 内核 | 是（`business_gateway_call_record`） |
| `trace_id` | 一次「入口事件」的日志关联键 | `tr` + 10 位 `[a-z2-7]`，共 12 字符 | **只允许在入口边界生成** | 否 |

**`trace_id` 规则（唯一口径）**：

1. **形态与校验**：`^tr[a-z2-7]{10}$`，前缀 `tr` 便于在界面与 grep 中自识别，与 `krq` 前缀族同思路。入站头值只在完全匹配该模式时采信；缺失或非法一律忽略并重新生成——不信任外部值，也不回显未校验值。
2. **生成边界只有四类**：云端 HTTP 入口 Servlet Filter；无请求上下文的定时任务入口（云端 `@Scheduled` 等，须同时记 `job=<名称>`）；客户端主进程对内核/云端的每次出站调用（主进程即该边界的入口）；内核无上下文的后台出站（有上下文时沿用，不新生成）。业务代码与异常处理一律读当前上下文，**禁止在错误处理或日志语句里自造 `trace_id`**（实现与静态门见 §12.11 LOG-c）。
3. **传递载体唯一**：跨进程只经请求头 `X-UWork-Trace-Id`（横切约定，不是端点，不改 §6.9 端点登记面）。同进程内按语言惯用法承载：Python 用 `contextvars`＋日志 Filter；Java 用 SLF4J MDC＋Filter；Node 主进程用显式传参（不引隐式全局上下文）。渲染层与控制台不生成、不持有。
4. **回传同源**：云端响应头 `X-UWork-Trace-Id` 与 RFC 9457 错误体 `trace_id` 属性同源同值（由入口 Filter 统一写入，异常处理器读 MDC，不再各自 `ShortId.next()`）。内核响应头回写同值，响应体结构不变。界面若展示短标识，取值优先级＝错误体 `trace_id` ＞ 响应头。
5. **流式与时序**：响应头必须在响应提交前写入；SSE/流式响应沿用开启该流的请求 `trace_id`，流内后续异步阶段须显式传递（§12.3.4）。网关访问日志字段来源仍是调用自身的 `request_id`/`reply_id`，不以线程上下文为真源——上下文缺失只影响该行 `trace_id` 为空，不得影响调用记录正确性。
6. **职责边界**：`trace_id` 只做日志聚合，**不进业务表、不进审计载荷、不参与幂等与对账**——业务关联一律用 `reply_id`/`request_id`（REQ-QUALITY-06）。

### 12.3.3 逐边界传播表

| 边界 | 方向 | 生成或采信 | 载体 | 缺失/异常时 |
|---|---|---|---|---|
| 主进程 → 内核 | 出站 HTTP | 主进程每次调用生成 | 请求头 | 无（入口即生成） |
| 主进程 → 云端 | 出站 HTTP | 主进程每次调用生成 | 请求头 | 无 |
| 内核入站 | ASGI 中间件 | 采信合法头值，否则生成 | 请求头 → `contextvars` | 无 |
| 内核 → 云端 | 出站 httpx | 沿用当前上下文；无上下文则生成 | 请求头 | 上下文缺失记一行 WARN 并新生成 |
| 云端入站 | Servlet Filter | 采信合法头值，否则生成 | 请求头 → MDC → 响应头 | 无 |
| 云端 → 上游模型/外部服务 | 出站 | 沿用当前上下文，不新生成 | 不回传外部 | — |
| 云端定时任务/异步线程 | 任务入口 | 入口生成＋`job=` | 入口写 MDC；线程池经 TaskDecorator 复制 | 无 |
| 内核后台线程（看门狗等） | 内部 | 允许缺省（不填占位值） | 须记固定事件短语 | 允许无 `trace_id` |
| 渲染层 ↔ 主进程 | Electron IPC | 不生成；主进程代理出站时生成 | 主进程内显式传参 | — |

### 12.3.4 语言级上下文机制对照

| 运行时 | 上下文载体 | 入口注入点 | 跨异步/线程保持 | 清理 |
|---|---|---|---|---|
| Python 内核 | `contextvars.ContextVar`（`trace_id`；`reply_id` 本轮不从入站头绑定） | ASGI 中间件（与票据中间件同层） | `asyncio.create_task` 自动继承；`run_in_executor`/`to_thread` 须 `copy_context`；裸线程显式传参 | 中间件 `finally` 中 `reset(token)` |
| TS 主进程 | 显式上下文参数 | 出站包装函数生成 | 显式传参，无隐式丢失 | — |
| Java 云端 | SLF4J MDC | `OncePerRequestFilter`（最高优先级）＋任务入口 | `ThreadPoolTaskExecutor` 配 `TaskDecorator` 复制 MDC（`StreamingResponseBody` 走该执行器） | Filter `finally` 中 `MDC.clear()` |
| 渲染层/控制台 | 无（不落盘） | — | — | — |

## 12.4 Python 内核落地

- **logger 树与命名**：库代码 logger 名形如 `uwork_kernel.<域>.<模块>`（`getLogger(__name__)` 或同值字面量，`test_kernel_logger_names_follow_module_path` 守门）；根配置只在 `cli.main` 调 `configure_kernel_logging()` 一次，**禁止库内自加 handler/basicConfig，禁止 `print` 充当日志**。
- **处理器与格式**：标准库 `RotatingFileHandler` 写单文件 `logs/kernel.log`（5MB × 3 backup，UTF-8）＋`StreamHandler(stderr)` 双写；formatter 输出 §12.8 端侧行语法（ISO-8601 毫秒带偏移，`WARNING` 归一输出 `WARN`）；行尾由日志 Filter 追加当前上下文键（无值不写占位）。
- **级别与开关**：根与 `uwork_kernel` 默认 INFO；`UWORK_LOG_LEVEL` 由主进程校验后 spawn 透传（§12.7）。
- **第三方噪声**：uvicorn/`uvicorn.access`/`uvicorn.error` 经 `log_config=None` 汇入根日志后显式压到 WARNING；`httpx`/`httpcore` 压到 WARNING；官方组件 logger 不抬高其级别——官方输出若含正文，按 §12.9 红验处置，不以「官方输出」豁免。
- **异常记录**：经 `safe_log.safe_error_name`／`safe_stack_frames` 只记异常类名与安全栈帧（固定事件短语＋`error=%s stack=%s`）；**禁止 `exc_info=True`、禁止 `logger.error("%s", exc)` 传入异常对象**，不记 `Throwable`／异常 message 或任何用户可控文本；禁止把请求体、提示词、文件内容作为格式化参数。
- **未捕获钩子**：`sys.excepthook`、`threading.excepthook`、asyncio loop 异常处理器（含 lifespan 异常）统一转 ERROR（固定事件短语＋安全栈，`install_kernel_exception_hooks`／`install_asyncio_exception_handler`／`install_lifespan_exception_handler`）；`faulthandler` 写 `crash/kernel-fatal-<key>.txt`（覆盖单份）用于段错误取证。
- **退出证据**：内核被 `SIGKILL` 时无法自写，单文件 `kernel-exit.log` 由主进程覆盖落盘（`account_key` 记入行内；§12.5/§12.10），内核自身只写启停 INFO 行。

## 12.5 Electron 客户端落地（TypeScript：主进程＋渲染层；控制台另列）

**主进程**：

- **logger 模块**：自建单文件模块（不新增第三方依赖；不引 electron-log——写路径须服从 §1.3 数据根、字段与红线由本域唯一约束且须与内核行同构）。唯一文件 `<logsDir()>/main.log`，路径取 `src/main/paths.ts` 生成物；写前判大小做 5MB×3 轮转（`.1→.2→.3` 依次让位）；UTF-8 单行；写失败降级到 stderr 且不抛；退出前 flush。
- **装配时序**：`app.whenReady` 之前（单实例锁判定后）安装，早于窗口创建与内核 spawn。
- **进程级钩子**：`uncaughtException` → ERROR 并 flush 后退出；`unhandledRejection` → ERROR；`render-process-gone`/`child-process-gone` → ERROR（含 `reason`、`exitCode`）；渲染层 `console-message` 仅在开发态转 stderr，**不落 main.log**（避免把渲染层任意 console 文本落盘）。
- **渲染层上报**：preload 暴露单方法（`diagnostics.reportRendererError`）→ IPC → 主进程写 `ERROR main.renderer renderer.error error=<ErrorName> frame=<file:line> route=<path>`；采集点：`AppErrorBoundary.componentDidCatch`（含 `level="card"` 子边界）、`window` 的 `error` 与 `unhandledrejection`。**字段白名单**：错误名、栈首帧、路由模板（去查询串与参数）；不记 `error.message`、不记整段栈、不记组件 props 与任何用户文本。
- **崩溃与重启**：ready 前 `app.setPath("crashDumps", <数据根>/crash)` 并 `crashReporter.start({ uploadToServer: false })`，minidump 落 `crash/`，默认保留 7 天、上限 100MB（由内核后台维护线程异步清理，主进程不做同步扫描）；正常退出标记（`tmp/`）缺失且有转储/退出证据 → 重启后 `wasPreviousExitAbnormal()` 判定上次异常退出并记 WARN（界面提示与诊断包随 US-CLI-63 延期，§12.12）。
- **内核监管事件**：已落拉起、就绪、停止、异常退出事件（`kernel.start`/`kernel.ready`/`kernel.stop`/`kernel.exit`，INFO/ERROR）；启动失败或异常退出写 `kernel-exit.log`（覆盖单份：时间、`account_key`、`exitCode`/`signal`、stderr 字节数与 SHA-256 摘要，不落原始 stderr 也不重复落全量 stderr）。自动拉起重试、连续 3 次转「需手动重启」与手动重启事件行随 US-CLI-62 路径落地时同步补齐。日志入口（US-CLI-62）指向 `logs/` 与 `kernel-exit.log`。
- **必须记的生命周期行**：应用启动（版本、是否打包）、单实例拒启、协议唤起（不记令牌）、账号切换、登录/登出（不记令牌）、内核启停、更新检查结果与安装开始。
- **文件预览与下载（2026-12-24；2026-12-25 统一）**：统一受限预览通道（`uwork-preview`，来源分附件与知识库文档）签发预览会话、下载保存与原件流读取只记来源类型、对象标识（`attachment_id` 或 `kb_id`／`doc_id`）、内容类型、字节数与结果；失败只记错误类名与原因分类，不落文档名、文档正文与保存路径；渲染层预览组件不上报正文。

**渲染层**：不写文件、不读日志路径、不生成/不持有 `trace_id`；只经上条 IPC 上报错误摘要。

**控制台（uwork-console，浏览器）**：不产运行日志、不采集、不上报；失败展示以云端错误体 `trace_id` 为锚点（现状 `http.ts` 已将其解析入错误展示对象）；不做前端上报——无合规采集端点，排障价值已由云端 `trace_id` 覆盖；若未来需要另立端点与脱敏方案（§12.13）。

## 12.6 Java 云端落地（Spring Boot 4.1 / Logback）

- **框架能力优先**：不手写 logback JSON encoder、不引 logstash-logback-encoder、不新增日志依赖；用 Spring Boot 4.1.2 内置结构化日志与官方文件滚动声明式配置（不建 `logback-spring.xml`）。
- **profile 分档**（`application.yml`）：
  - 基础级别与文件滚动：`logging.level.root: INFO`、`logging.level.com.uwork: ${UWORK_LOG_LEVEL:INFO}`、`org.springframework.jdbc.core`／`org.springframework.jdbc.datasource`／`com.zaxxer.hikari`: `WARN`；`logging.file.name: logs/uwork-server.log` 启用 Boot 官方文件日志（dev 与非 dev 均生效，可用 `LOGGING_FILE_NAME` 覆盖路径）；`logging.logback.rollingpolicy` 设 `max-file-size: 5MB`、`max-history: 7`、`total-size-cap: 100MB`、`clean-history-on-start: true` 由 Boot 内置 `SizeAndTimeBasedRollingPolicy` 滚动清理；`logging.pattern.file` 含 `%X{trace_id:-}` 与 `%X{job:-}` 槽位供 dev 人读文件使用；
  - dev：控制台默认人读 pattern，`logging.pattern.console` 使用 Boot 官方 `%clr(...)` 配色并内嵌 `%X{trace_id:-}` 与 `%X{job:-}` 槽位；
  - 非 dev（`!dev`）：`logging.structured.format.file: ecs` 与 `logging.structured.format.console: ecs` 同用内置 ECS 格式化（覆盖文件与 stdout 的人读 pattern），`logging.structured.ecs.service.name: uwork-server`；保留 stdout 供部署采集，若确定只读文件可用官方 `logging.console.enabled: false` 关闭控制台输出。
- **ECS 实际键集（Boot 4.1.2 冻结，LOG-d 唯一字段集）**：

| 槽位 | ECS 键 | 出现条件 |
|---|---|---|
| 时间 | `@timestamp` | 恒有 |
| 级别 | `log.level` | 恒有 |
| logger | `log.logger` | 恒有 |
| 线程 | `process.thread.name` | 恒有 |
| 消息 | `message` | 恒有 |
| 服务名 | `service.name`（固定 `uwork-server`） | 恒有 |
| ECS 版本 | `ecs.version`（`8.11`） | 恒有 |
| 关联 trace | `trace_id`（顶层 MDC 键） | 当前 MDC 含 `trace_id` 时 |
| 关联 job | `job`（顶层 MDC 键） | 定时任务上下文时 |
| 异常（Boot 能力位） | `error.type`／`error.message`／`error.stack_trace` | 仅当向 logger 传入 Throwable；本项目禁传（见记录规范），日志行不输出 |

  - 未配置的服务字段（`service.version`／`service.environment`／`service.node.name`）、`process.pid`（需 `spring.application.pid`）与 marker `tags` 当前配置不输出；MDC 仅 `trace_id`／`job`，**禁止用 customizer 或额外 MDC 键逐项目加字段**。
- **请求入口**：`TraceIdFilter`（`OncePerRequestFilter`，`TraceFilterConfig` 以 `FilterRegistrationBean` 注册、`Ordered.HIGHEST_PRECEDENCE`、`/*`）——只采信合法 `X-UWork-Trace-Id`，缺失或非法重新生成；`MDC.putCloseable("trace_id", ...)` 包裹 chain；chain 前写响应头，`finally` 在响应未提交时再次写同值；不读取 `reply_id`，不记录入站头原文。选 Filter 而非 `HandlerInterceptor`：覆盖异常处理与流式响应提交前的响应头写入，且不依赖 MVC 映射。
- **错误体同源**：`GlobalExceptionHandler` 的 `trace_id` 读 `TraceContext.current()`（MDC）；邮件域 `MailConfigService`／`MailConnectionTester` 同改；`ShortId.next()` 不再用于 trace。
- **异步与定时**：`MdcPropagationConfig` 注册选择性 `Slf4jThreadLocalAccessor("trace_id", "job")`＋`ContextPropagatingTaskDecorator`（只复制两个键；`StreamingResponseBody` 异步体沿用入口 `trace_id`）；`@Scheduled`（`ReconcileJob`、`RenewalRetryJob`、`SubscriptionExpiryJob`、`InvitationExpiryJob`）与启动恢复 `recoveryOnStartup` 经 `TraceContext.inJob(job, ...)` 入口生成 `trace_id`、写 `job`、开始/结束仅记 DEBUG（默认 INFO 不产生每分钟噪声）并在结束时清理 MDC。
- **记录规范**：SLF4J `{}` 占位符；**异常一律不传 Throwable、不记 `Throwable.getMessage()`**——经 `SafeLog.errorName`／`SafeLog.stackFrames` 只记异常类名与安全栈帧（避免 Boot ECS 输出 `error.message` 或 dev 堆栈带出原文消息）；禁字符串拼接与 `String.format`；禁把 DTO／响应体／请求体 `toString` 进日志，只记标识与计数；消息中文、键名英文。
- **访问日志 `GATEWAY_ACCESS`**：维持专有 logger 一行 JSON（字段真源 §6.9）；prod 结构化后该行 `message` 仍为内嵌 JSON，采集规则＝按 logger 名分流再二次解析；每次调用恰一行，终局失败/拒绝/中断同样留行；`protocol` 取值含 `decisions`（§6.5.8），字段集沿用 §6.9 既有字段，不落 `state`/`questions`/`answers`/`probabilities`/图片字节。
- **第三方噪声**：JDBC/连接池/ORM 的 SQL 语句级日志任何档位不开（语句含用户数据等价于正文）；`org.springframework.jdbc.core`／`org.springframework.jdbc.datasource`／`com.zaxxer.hikari` 固定 `WARN`、Flyway 保持默认；不得用 DEBUG 做 SQL 调试。
- **指标与日志分工不变**（§6.9）：聚合量走 actuator＋micrometer，事件行看日志；不新增日志查询端点。

## 12.7 级别策略与开关

| 级别 | 使用判据 |
|---|---|
| ERROR | 用户可见失败或需人工介入（验签拒装、连续拉起失败、未捕获异常、上游终局不可用） |
| WARN | 已降级仍可继续（重试后成功、预热跳过、缓存重建、孤儿批次收尾失败） |
| INFO | 生命周期与状态迁移（启停、登录登出、拉起内核、发布与同步完成、轮次开始） |
| DEBUG | 仅显式开关下的分段耗时与内部状态；默认不开，生产无常开路径 |

- **端侧枚举**：只接受 `DEBUG / INFO / WARN / ERROR`（Python 的 `WARNING` 输出归一为 `WARN`）；主进程 `UWORK_LOG_LEVEL` 解析归一大小写并向内核 spawn 透传同一值（单一入口覆盖两层），未设或非法值回落 INFO 并记固定 WARN（只记长度，不回显原值）；内核直接收到非法值时同样回落 INFO 并记 `log.level_invalid length=<n>`。只影响自有 logger，第三方噪声按 §12.4/§12.6 固定压制。
- **云端枚举真实边界（未裁定，如实登记）**：`logging.level.com.uwork: ${UWORK_LOG_LEVEL:INFO}` 直接绑定 Spring Boot 官方 `LogLevel`。Boot 4.1.2 枚举全集为 `TRACE / DEBUG / INFO / WARN / ERROR / FATAL / OFF`，且 `LoggingApplicationListener` 经 `Binder`＋`ApplicationConversionService`（`LenientStringToEnumConverterFactory`）绑定，**大小写不敏感并忽略非字母数字分隔符**（如 `debug`→`DEBUG`、`off`→`OFF`）；Boot 并不自动限制为四级。当前实现按“官方全集绑定”落地，**产品部署只注入 `DEBUG/INFO/WARN/ERROR`**，`TRACE/FATAL/OFF` 不属于产品契约；是否增加最小启动校验拒绝其余枚举**待用户裁定**，未裁定前不写“Boot 自动限制四级”。
- **提级不放开红线**：开 DEBUG 只允许增加行与字段，不允许因此写出正文。

## 12.8 行格式与字段

端侧（内核与主进程同构）行语法：`<时间> <LEVEL> <logger> <事件短语>[ k=v]...`

- 时间：ISO-8601 到毫秒、带本地时区偏移（如 `2026-12-13T10:21:05.482+08:00`），方便与用户报障时刻对齐。
- logger：内核 `uwork_kernel.<域>.<模块>`；主进程 `main` / `main.renderer`。
- 事件短语：固定字面量（不得拼接变量），点分或下划线；其后键值对按固定顺序，键 `snake_case`，值单行（含空白或引号时用 JSON 字符串字面量转义）；**禁止把用户可控文本直接作为键值**（只给标识与长度摘要，§12.9）。
- 上下文键固定在消息尾：端侧为 `trace_id`（无值不写占位）；云端 dev pattern 与 ECS 顶层 MDC 键为 `trace_id`、`job`（dev pattern 缺省输出 `-`）。主进程无隐式 trace 上下文，行内不含 `trace_id`；`reply_id`/`session_id` 等业务关联键本轮不从入站头绑定到日志上下文，业务事件如需携带标识须作为事件字段按 §12.9 白名单记录。
- 示例：
  - `2026-12-13T10:21:05.482+08:00 INFO uwork_kernel.turn.admission round start reply_id=r3x… session_id=s7y… trace_id=tra2bcdefg`
  - `2026-12-13T10:21:06.015+08:00 WARN main log.level_invalid raw_length=13`
- 云端：dev 人读 pattern（含 `trace_id`/`job` 槽位）；非 dev 每行一条 ECS JSON（字段集见 §12.6 冻结表）。
- 访问日志字段面以 §6.9 为唯一真源，本条不重复定义。

## 12.9 零正文红线与禁写清单

所有通道共用同一隐私上限（REQ-QUALITY-04）。以下内容在任何日志行、访问日志、错误摘要与诊断包文件中都不得出现：

1. 会话消息正文、用户输入原文、提示词与系统提示词分层内容（expert.md §4.12），以及账号个人偏好正文（`accounts/<key>/personal-preference.json`，含读取/保存/注入失败告警；不落运行日志、访问日志、诊断事件、审计事件与诊断包，§11.19）。
2. 文件与附件正文、附件原始路径（只允许 `attachment_id` ＋ 大小/mtime 摘要）。
3. 记忆正文、知识库原始内容、文档摘要、库简介与检索命中片段（知识库文档阅读、预览与下载通道同此：只记 `kb_id`／`doc_id`、内容类型、大小与失败原因分类，不落文档名、文档正文与原件路径；`retrieval_hits` 产品事件仅供对话内来源展示，不落运行日志、访问日志、诊断事件与审计事件）。
4. 专家人设与委派档案正文（expert.md §4.2 内存生命周期同口径：不写日志、不写磁盘、不进诊断事件）。
5. 凭证与密钥：登录令牌、网关令牌、内核票据、BYOK 上游密钥、代理凭据、钥匙串内容（§3.10 红线）；连接串与环境变量值。
6. 邮箱正文与收件人地址（只允许阶段、耗时与 `trace_id`）；上游原始响应体。
7. 决策模型判定正文：`state`、`questions`、`answers`、`probabilities`、图片字节与工具入参原文（不得进入运行日志、访问日志（含 `GATEWAY_ACCESS` `protocol=decisions`）、审计事件、指标、错误摘要与诊断包；决策辅助降级审计仅允许 `scene`/`reason`/`error_class`/`space_id`/`session_id`，§8.19.1）。

唯一豁免沿用既有登记口径：**上游拒绝用户参数时的脱敏摘要**（错误首行截 200 字，§6.5.2/术语表 A.2.6）——仅限云端错误面与网关拒绝记录，不构成把正文写入日志的通道。

执行点（源头不写，不设通用脱敏 Filter 兜底）：渲染层走上报字段白名单；内核异常只记类名/码；云端只记标识与计数；新增日志行的评审自问「是否含任何用户可控字符串」。校验方式：三端统一红验——用一次唯一标记提示词贯穿「渲染层发送 → 主进程 → 内核 → 网关 → 云端」全链路，随后扫描 `kernel.log`、`main.log`、`kernel-exit.log`、诊断包导出物与云端日志文件/stdout 捕获，命中即红（GUARDRAIL-GW-01 既有面扩为 GUARDRAIL-LOG-01）；诊断包另在导出前做一次同正则集的校验（§12.10）。

- 决策模型相关 `state`、`questions`、`answers`/`probabilities` 与图片字节禁入运行日志、访问日志、诊断事件、审计事件与诊断包；`GATEWAY_ACCESS` 新增 `protocol=decisions`（字段集沿用 §6.9，无正文）；审计事件 `decision.assist_degraded` 仅记场景/原因分类/异常类名/空间与会话标识（零正文，§8.19.1）。

## 12.10 落盘、轮转、保留与诊断包

端侧所有文件一律落 §1.3 已登记目录（不新增目录层），路径只经生成物常量（内核 `runtime_paths.logs_dir()`、主进程 `logsDir()`），**禁止任何模块自拼 `logs` 子路径**（GUARDRAIL-05 同源纪律）。

| 运行端 | 文件（唯一清单） | 写者 | 级别/格式 | 轮转保留 |
|---|---|---|---|---|
| 本地内核 | `logs/kernel.log` | 内核 | INFO；端侧行（§12.8） | 5MB × 3 backup |
| 客户端主进程 | `logs/main.log` | 主进程 | INFO；端侧行（§12.8） | 5MB × 3 backup |
| 内核退出证据 | `logs/kernel-exit.log` | 主进程 | 覆盖式单份：时间、`account_key`、退出码/信号、stderr 字节数与 SHA-256 摘要（不落原文） | 不滚动 |
| 崩溃转储 | `crash/*.dmp`（Electron minidump）＋`crash/kernel-fatal-<key>.txt`（Python faulthandler） | 主进程 / 内核 | 原始转储 | 7 天、≤100MB；内核后台维护线程清理（§12.10） |
| 云端 | `logs/uwork-server.log`（Boot 文件）＋stdout | 应用 | dev 控制台与文件人读；非 dev ECS JSON（§12.6） | Boot 官方滚动：5MB/文件、7 天、总量 100MB、启动清理；stdout 保留时由部署面限额 |
| 控制台 | 无 | — | — | — |

- **写入约束**：UTF-8、`\n` 单行、写失败不影响业务（降级 stderr）；单写者见 §12.3.1。
- **容量**：`main.log` 与 `kernel.log` 各自为单文件 5MB×3（各 ≤20MB），`kernel-exit.log` 覆盖单份；端侧日志无跨族清理，不按账号生成多份文件。`crash/` 保留 7 天且 ≤100MB；清理仅在 `crash/` 需要，由内核启动后的后台线程异步执行（Electron `crashReporter` 无官方保留策略，故保留最小清理），不占用主进程启动资源。
- **崩溃与「上次异常退出」**：`crash/` 默认保留 7 天、上限 100MB，内核后台维护线程清理；官方 `crashReporter`（`uploadToServer: false`）转储落 `crash/`；正常退出标记（`tmp/`）缺失且有转储/退出证据即判定上次异常退出并记 WARN（界面提示与诊断包随 US-CLI-63 延期，§12.12）。
- **诊断包（US-CLI-63）**：成员＝上表 `logs/` 全部日志文件（可直接 glob）＋`crash/` 最近转储＋版本/OS/设备指纹摘要；≤50MB（超限按最旧滚动日志优先裁剪，转储优先保留并提示）；导出前用 §12.9 同正则集校验，不通过中止并提示；上传默认关闭。**本轮未实现（LOG-h 明确延期）**。
- **云端部署面**：Boot 官方文件滚动负责应用内日志清理（`logs/uwork-server.log`，dev 人读、非 dev ECS，`total-size-cap=100MB`、`max-history=7`、`clean-history-on-start=true`），需为 `logs/` 挂载持久卷；stdout 保留时由容器 `--log-driver json-file --log-opt max-size=5m --log-opt max-file=3`（约 15MB/容器）或 systemd journal 限额（`SystemMaxUse=100M`＋`MaxRetentionSec=7day`）兜底；若确定只读文件，可用 Boot 官方 `logging.console.enabled=false` 关闭 stdout，不再需要部署面限额。政务网日志不跨网出口，采集面留在政务网内；导出物与运维交接件按 §11.9 口径。

## 12.11 验收判据（机械断言）

| # | 判据 | 断言方式 | 当前状态与证据（2026-12-22 验收） |
|---|---|---|---|
| LOG-a | 零正文全链路红验 | 唯一标记提示词贯穿全链路后，内核日志、`main.log`、`kernel-exit.log`、诊断包导出物、云端日志文件/stdout 捕获全部零命中（扩自 GUARDRAIL-GW-01） | **待授权/待验收**：未取得付费模型调用授权，未执行真实链路；各栈局部零正文单测见本表各行与 `tests/platform/test_observability.py`、`logging.test.ts`、`log-cleanup.test.ts`、`diagnostics.test.ts`、`MailConfigIT`、`CloudStructuredLoggingIT`；不得标通过 |
| LOG-b | `trace_id` 同源 | 一次失败请求：响应头＝错误体 `trace_id`＝该请求日志行 `trace_id`（内核与云端各验一侧）；业务表无 `trace_id` 列值 | **已覆盖（分项）**：`TraceContextIT`（合法头响应头＝错误体、非法头重新生成、404/500 保留头）、内核 `tests/platform/test_observability.py`（中间件响应头＝上下文、formatter/DEBUG 行 `trace_id=`）、`TraceAsyncIT`/`TraceScheduledIT`、`MailConfigIT` 日志行含 `trace_id=`；迁移链无 `trace_id` 列（`log_policy.py` 扫描）；同一云端失败请求的日志行等值未单独断言（由 Filter MDC 同源结构保证） |
| LOG-c | 生成点唯一 | 静态扫描：`trace_id` 生成调用只出现在云端入口 Filter 与定时任务入口、主进程出站包装、内核入口与上下文缺失出站边界，业务与异常处理零自造 | **已覆盖（静态门）**：`scripts/guardrails/log_policy.py` 扫描三栈生成点白名单（内核仅 `platform/observability.py`；主进程仅 `main/trace.ts`；云端 `TraceIds.generate` 仅 `TraceContext`、`TraceContext.generate` 仅 `TraceIdFilter`），纳入 `make guardrails` |
| LOG-d | 云端 prod 可采集 | prod 每行为可解析 JSON 且顶层键集合等于 §12.6 冻结表（含 `trace_id` 槽位）；dev 档不产 JSON 且含 `trace_id` 槽位 | **部分覆盖**：`CloudStructuredLoggingIT` 断言一行可解析 ECS JSON 与核心键 `@timestamp`/`log.level`/`log.logger`/`message`/`service.name`/`trace_id`/`ecs.version`；`LoggingConfigurationTest` 断言 `!dev` ECS 配置与 dev pattern 含 `trace_id`/`job` 槽位；顶层键集合逐键等值与 dev 运行不产 JSON 无独立断言 |
| LOG-e | 异步上下文保持 | `@Scheduled` 与 `StreamingResponseBody` 的日志行带 `trace_id`（任务另带 `job=`）；内核 asyncio 任务行带入口 `trace_id` | **部分覆盖**：`TraceAsyncIT`、`TraceScheduledIT` 通过；内核 asyncio 子任务继承未写显式用例（依赖 `contextvars` 原生继承，`run_in_executor` 由基础子计划覆盖） |
| LOG-f | 轮转与预算 | `main.log`/`kernel.log` 各自 5MB×3 且单文件族总量 ≤20MB；云端非 dev 走 Boot 官方滚动（5MB、7 天、总量 100MB、启动清理）；`crash/` 7 天且 ≤100MB 由内核后台清理 | **部分覆盖**：客户端 `logging.test.ts`（`rotateIfNeeded` 5MB×3、`mainLog` 轮转与族总量）、`tests/platform/test_crash_cleanup.py`（`crash/` 7 天与容量、后台线程）；内核 `RotatingFileHandler(5MB×3)` 为配置常量，无专门超限轮转用例；云端 `LoggingConfigurationTest` 断言 Boot 滚动与 ECS 文件配置，实际滚动由 Boot/Logback 官方实现 |
| LOG-g | 退出证据 | `kill -9` 内核后 `kernel-exit.log` 含 `account_key`、退出码/信号、时间、stderr 字节数与 SHA-256 摘要（不落原文），且无全量 stderr 重复落盘 | **部分覆盖**：`kernel-exit.test.ts`（异常退出写安全证据且日志无 stderr 原文、正常 `stop()` 不写、覆盖单份）、`log-cleanup.test.ts`（`kernel-exit.log` 只写安全元数据、非法账号键拒绝）；未做真实 `kill -9` 端到端演练 |
| LOG-h | 诊断包一致 | 导出清单可由 §12.10 表格直接 glob 得到，无第二份清单；≤50MB；含标记样本的包在导出前被拒绝 | **明确延期**：US-CLI-63 诊断包导出与设置页 UI 本轮未实现，不得用基础日志已实现替代 |
| LOG-i | 渲染层摘要白名单 | 上报行只含允许键（错误名/首帧/路由），不出现 `error.message`、整段栈或渲染层 console 文本 | **已覆盖（单测）**：`diagnostics.test.ts`（`sanitizeRendererErrorReport` 白名单、非对象返回 null、IPC 只写允许键）、`AppErrorBoundary.test.tsx`（边界与 window 事件上报仅含 `error_name`/`frame`/`route`，不含 `marker-secret`） |
| LOG-j | 级别开关 | 未设 `UWORK_LOG_LEVEL` 无 DEBUG 行；设 DEBUG 时正文红线仍零命中；SQL 语句级日志在任何档位都不出现 | **部分覆盖**：内核 `tests/platform/test_observability.py`（默认无 DEBUG、DEBUG 仍零正文与 trace、第三方压级、非法级别不回显）、客户端 `logging.test.ts`（默认 INFO、阈值、非法级别回落）、云端 `CloudLogLevelDefaultIT`（默认 INFO 无 DEBUG）；SQL 压级仅由 `LoggingConfigurationTest` 断言配置 WARN；云端 DEBUG 档正文红验无独立运行断言 |
| LOG-k | 控制台无产 | 控制台构建产物无日志上报端点调用（静态扫描） | **已覆盖（静态门）**：`scripts/guardrails/log_policy.py` 扫描 `uwork-console/src` 禁止 `reportRendererError`、`diagnostics:renderer-error`、`window.uwork.diagnostics`、`sendBeacon` 与日志上报端点字符串，纳入 `make guardrails` |

## 12.12 现状基线与缺口（实证）

| # | 端 | 已实现（证据） | 剩余缺口（对齐 v2） |
|---|---|---|---|
| 1 | 内核 | `configure_kernel_logging()` 落单文件 `logs/kernel.log`（INFO、标准库 `RotatingFileHandler` 5MB×3、stderr 双写、uvicorn 汇入根日志后压级）；`platform/observability.py` 提供 `TraceContextFilter`／`EndpointFormatter`／`TraceIdMiddleware`／出站 trace hooks／sys·threading·asyncio·lifespan 异常钩子与 `faulthandler`；`platform/crash_cleanup.py` 由 `cli.main` 启动后台线程清理 `crash/`（7 天/100MB），主进程不做目录扫描；`UWORK_LOG_LEVEL` 开关；logger 命名收口；回归 `tests/platform/test_observability.py`、`test_crash_cleanup.py`、`test_lifecycle.py`、`test_safe_ids.py`、`test_safe_log.py` | 5MB×3 轮转无专门超限用例；asyncio 子任务 trace 继承无显式用例；全链路红验（LOG-a）待授权 |
| 2 | 主进程 | `logging.ts` 唯一 `logs/main.log`（5MB×3、标量字段、`formatScalar` 不 String 化未知类型）；`log-cleanup.ts` 只写 `logs/kernel-exit.log`（覆盖单份：时间、`account_key`、退出码/信号、stderr 字节数与 SHA-256，不落原文）与正常退出标记，不做日志/崩溃目录清理；`diagnostics.ts` 官方 `crashReporter`（`uploadToServer:false`）、进程钩子、上次异常退出判定、渲染层白名单 IPC；`trace.ts` 出站 trace 头；`index.ts`/`kernel.ts`/`auth.ts`/`invite.ts`/`updater-ipc.ts` 安全生命周期行；用例 `logging.test.ts`、`log-cleanup.test.ts`、`diagnostics.test.ts`、`trace.test.ts`、`kernel-exit.test.ts`、`lifecycle-logging.test.ts` | `logs/` 仅按单文件轮转（main/kernel 各 ≤20MB、kernel-exit 单份）；崩溃清理已移交内核后台线程；US-CLI-63 诊断包导出与设置页 UI、上次异常退出界面提示未实现（LOG-h 延期）；US-CLI-62 自动拉起/手动重启事件行随该功能路径补齐；无真实 `kill -9` 端到端演练 |
| 3 | 云端 | `TraceIdFilter`／`TraceFilterConfig`／`TraceContext`／`SafeLog`；`GlobalExceptionHandler` 与邮件域读 MDC 同源；`MdcPropagationConfig` 选择性 `Slf4jThreadLocalAccessor("trace_id","job")`＋`ContextPropagatingTaskDecorator`；`application.yml` 级别分档、dev `%clr` 人读控制台与人工读文件、Boot 官方文件滚动（`logs/uwork-server.log`，dev 与非 dev 均写文件，5MB/7 天/100MB/启动清理，非 dev ECS 文件与 stdout）；`TraceContext.inJob` 包调度与启动恢复；用例 `TraceContextIT`、`TraceAsyncIT`、`TraceScheduledIT`、`CloudStructuredLoggingIT`、`CloudLogLevelDefaultIT`、`LoggingConfigurationTest`、`MdcPropagationConfigTest`、`MailConfigIT` 及单测 | 级别枚举边界待裁定（Boot 接受 TRACE/DEBUG/INFO/WARN/ERROR/FATAL/OFF，宽松大小写不敏感；产品部署只注入四级，无严格四级启动校验）；LOG-d 键集合逐键等值与 dev 不产 JSON 无独立断言；云端失败请求日志行等值未单测直断；SQL 压级仅配置断言；云端日志文件卷挂载与 stdout 采集面开关随部署登记 |
| 4 | 控制台 | `http.ts` 已把错误体 `trace_id` 解析进错误展示对象；不产运行日志、不采集、不上报；LOG-k 静态门守门 | 无运行日志/上报为口径而非缺口；未来上报端点须另立合规与脱敏方案（§12.13） |
| 5 | 文档与护栏 | §1.3/§1.4、§6.9、§11.8、§11.9 边界登记；本文件 §12 为唯一登记处；`scripts/guardrails/log_policy.py` 落地并接入 `make guardrails`（LOG-c 生成点、零正文高风险模式、选择性 MDC、共享 ID 正则、reply 头隔离、`kernel-exit` 元数据、`formatScalar` 标量边界、控制台无产、迁移链无 `trace_id`）；`AGENTS.md` 与 `architecture.md` GUARDRAIL-LOG-01 同步 | LOG-a 全链路红验未授权未执行；LOG-h 明确延期；云端级别边界待用户裁定 |

## 12.13 演进位（登记不排期）

- 端侧集中式日志查询与上传（默认关闭，须过 §11.9/§12.10 脱敏校验后才有资格立项）。
- 内核启用官方 TracingMiddleware（OFFICIAL-24）时的 SpanProcessor 剥离正文收口——属自研收口，不构成第二套留痕通道。
- 云端跨实例链路追踪（OTel）：在 `trace_id` 贯通跑通、确有跨实例关联需求前不引入。
- 控制台/渲染层前端错误上报端点：须先有合规采集端点与脱敏方案，不属默认口径。
