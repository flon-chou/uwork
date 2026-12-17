# 12. 系统运行日志体系

> 元信息：角色=域设计·跨端运行日志（客户端主进程/渲染层、本地内核、云端、控制台留痕口径唯一登记处）｜状态=基线 v2（2026-12-13 按语言×架构×场景重设计；实现缺口见 §12.12，不代表已交付）
> 上游：REQ-QUALITY-04（隐私上限）、REQ-QUALITY-06（reply_id 串联可观测）、US-CLI-62（内核状态与重启）、US-CLI-63（崩溃转储与本地诊断）
> 关联：§1.3/§1.4（`logs/`、`crash/` 目录与容量行）、§6.9（网关访问日志字段与指标）、§9.5（诊断事件上送与聚合）、§2.6.1（审计哈希链）、§11.8/§11.9（内核监管与诊断包）、architecture §4（RFC 9457 错误体）、GUARDRAIL-GW-01 / GUARDRAIL-LOG-01
> 边界：本文只定「运行日志与访问日志」的生成、格式、落盘、级别、关联与脱敏；诊断事件字段在 §9.5、审计事件在 §2.6.1、网关访问日志字段在 §6.9，本文不重复定义。

## 12.1 定位与四类留痕通道分界

本域回答三件事：**谁在什么场景读哪一份日志**（§12.2/§12.10）、**跨进程跨层靠什么串起来**（§12.3）、**红线怎么守住**（§12.9/§12.11）。系统有且只有四类留痕通道，各自事实源、消费者与离机方式不同，**不得互相充当**（不用运行日志代替审计取证，不用审计表代替排障日志，不用诊断事件通道搬运日志行）。

| 通道 | 标准词 | 目的 | 消费者 | 落点 | 是否离机 | 含正文 |
|---|---|---|---|---|---|---|
| 运行日志 | `runtime_log` | 本机/本实例排障 | 用户、支持人员、开发、运维 | 端侧 `logs/` 文件（§12.10）；云端 stdout | 仅随诊断包导出（§11.9）时离机 | 否 |
| 访问日志 | `access_log` | 一次外部调用的调用级留痕 | 采集器、对账 | 云端 stdout 专有 logger `GATEWAY_ACCESS`（§6.9） | 由部署侧采集 | 否 |
| 诊断事件 | `diagnostic_event` | 元数据级质量信号云端聚合 | 平台运营聚合面 | `business_diagnostic_event`（§9.5/§2.7.1） | 是（独立通道上送） | 否 |
| 审计事件 | `audit_event` | 不可抵赖的「谁对什么做了什么」 | 合规、审计查询 | `system_audit_event` 哈希链（§2.6.1） | 是（白名单载荷） | 否 |

运行日志与访问日志是**过程证据**（可滚动、可丢、不作合规依据）；诊断事件与审计事件是**结构化记录**（有表、有链、有幂等键，作运营与合规依据）。一个事实只在所属通道留一次痕。

## 12.2 场景与读取面（先定谁读，再定写什么）

| 场景 | 触发 | 读取面 | 关联键 | 排障完成标志 |
|---|---|---|---|---|
| S-1 用户报障→支持定位 | 用户反馈某次请求失败/卡住，给出界面短标识或诊断包 | 诊断包内 `logs/`（§12.10）＋云端 stdout 按同值过滤 | `trace_id` | 同值 `trace_id` 在客户端与云端两侧各检索到该请求行，不看正文即可判定失败发生在哪一层 |
| S-2 本地开发调试 | 本机复现、跑测试 | `<数据根>/logs/*.log`＋终端 `UWORK_LOG_LEVEL=DEBUG` | 无也行；有则 `trace_id`/`reply_id` | DEBUG 只见分段耗时与状态字段，正文仍零命中（§12.7） |
| S-3 云端值班排障 | 5xx、告警、用户提供短标识 | 进程 stdout（prod 结构化 JSON）＋actuator/micrometer（§6.9） | `trace_id`；业务一律 `reply_id` | 同请求日志行含 时间/级别/logger/trace_id/异常类与栈；业务表内查不到 `trace_id` 列值 |
| S-4 网关调用对账与拒绝分析 | 某次模型调用失败、计费或拒绝疑问 | `GATEWAY_ACCESS` 访问日志行＋网关调用记录表（§6.9） | `request_id`（业务关联 `reply_id`） | 每次调用恰一行，流式中断/拒绝/不可用同样留行 |
| S-5 内核异常退出与崩溃取证 | 内核退出、主进程崩溃、渲染层白屏 | `main.log`、`kernel-exit-<key>.log`、`crash/`（§12.10） | `key=<account_id 或 bootstrap>`；`trace_id` 若有 | 退出码/信号、时间、stderr 尾部可得；重启后「上次异常退出」提示与转储存在一致 |
| S-6 隐私红线验证 | 发布前、新增日志行后 | 红验产物（§12.9 机制） | 唯一标记文本 | 唯一标记提示词全链路零命中 |

## 12.3 运行时拓扑与标识贯通

### 12.3.1 写入者矩阵（谁写哪个面，为何是单写者）

| 运行时 | 进程模型 | 日志写入面 | 单写者依据 |
|---|---|---|---|
| 客户端主进程（Electron / TypeScript） | 单实例（`requestSingleInstanceLock`） | `logs/main.log`；渲染层摘要经 IPC 归并后仍由主进程写 | 单实例锁保证同机同数据根只有一个写者；内核不写该文件 |
| 本地内核（Python / uvicorn + FastAPI） | 每账号一个进程（账号级单例锁，§11.8）；无账号为引导运行时 | `logs/kernel-<account_id 或 bootstrap>.log` | 每账号一进程一文件族，进程内单写者；换账号即另一文件族 |
| 云端（Java / Spring Boot） | 无状态、可多副本 | 仅 stdout，不写文件 | 每个副本各自 stdout，由部署面聚合与轮转（§12.10） |
| 控制台（React，浏览器） | 用户浏览器页面 | 无落盘、无采集、无上报 | 不产运行日志（§12.5 末） |

### 12.3.2 三个关联标识（语义分层，互不替代）

| 标识 | 语义 | 形态 | 生成点 | 是否入库 |
|---|---|---|---|---|
| `reply_id` | 一次用户输入到回复结束的执行轮（业务主键，术语表 A.2.4） | 短 ID（§2.2） | 内核 | 是 |
| `request_id` | 一次模型网关调用（出口头登记 §6.9） | `krq` + 6 位十六进制 | 内核 | 是（`business_gateway_call_record`） |
| `trace_id` | 一次「入口事件」的日志关联键 | `tr` + 10 位 `[a-z2-7]`，共 12 字符 | **只允许在入口边界生成** | 否 |

**`trace_id` 规则（唯一口径）**：

1. **形态与校验**：`^tr[a-z2-7]{10}$`，前缀 `tr` 便于在界面与 grep 中自识别，与 `krq` 前缀族同思路。入站头值只在完全匹配该模式时采信；缺失或非法一律忽略并重新生成——不信任外部值，也不回显未校验值。
2. **生成边界只有四类**：云端 HTTP 入口 Servlet Filter；无请求上下文的定时任务入口（云端 `@Scheduled` 等，须同时记 `job=<名称>`）；客户端主进程对内核/云端的每次出站调用（主进程即该边界的入口）；内核无上下文的后台出站（有上下文时沿用，不新生成）。业务代码与异常处理一律读当前上下文，**禁止在错误处理或日志语句里自造 `trace_id`**（现状六处散生成，见 §12.12）。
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
| Python 内核 | `contextvars.ContextVar`（`trace_id`、`reply_id`） | ASGI 中间件（与票据中间件同层） | `asyncio.create_task` 自动继承；`run_in_executor`/`to_thread` 须 `copy_context`；裸线程显式传参 | 中间件 `finally` 中 `reset(token)` |
| TS 主进程 | 显式上下文参数 | 出站包装函数生成 | 显式传参，无隐式丢失 | — |
| Java 云端 | SLF4J MDC | `OncePerRequestFilter`（最高优先级）＋任务入口 | `ThreadPoolTaskExecutor` 配 `TaskDecorator` 复制 MDC（`StreamingResponseBody` 走该执行器） | Filter `finally` 中 `MDC.clear()` |
| 渲染层/控制台 | 无（不落盘） | — | — | — |

## 12.4 Python 内核落地

- **logger 树与命名**：库代码一律 `logging.getLogger(__name__)`，名形如 `uwork_kernel.<域>.<模块>`；根配置只在 `cli.main` 调 `configure_kernel_logging()` 一次，**禁止库内自加 handler/basicConfig，禁止 `print` 充当日志**。现存 `uwork_kernel.migration_audit`、`uwork_kernel.expert_audit` 两处特例按运行日志通道归属，命名收口列入 §12.12。
- **处理器与格式**：`RotatingFileHandler`（5MB × 3 backup，UTF-8）＋`StreamHandler(stderr)` 双写；formatter 输出 §12.8 端侧行语法（ISO-8601 毫秒带偏移，`WARNING` 归一输出 `WARN`）；行尾由日志 Filter 追加当前上下文键（无值不写占位）。
- **级别与开关**：根与 `uwork_kernel` 默认 INFO；`UWORK_LOG_LEVEL` 由主进程校验后 spawn 透传（§12.7）。
- **第三方噪声**：uvicorn/`uvicorn.access`/`uvicorn.error` 经 `log_config=None` 汇入根日志后显式压到 WARNING；`httpx`/`httpcore` 压到 WARNING；官方组件 logger 不抬高其级别——官方输出若含正文，按 §12.9 红验处置，不以「官方输出」豁免。
- **异常记录**：`logger.error("<事件短语>", exc_info=True)`；异常 message 可能携带用户可控文本时（参数校验类），只记异常类名与错误码，不记完整 message；禁止把请求体、提示词、文件内容作为格式化参数。
- **未捕获钩子**：`sys.excepthook`、`threading.excepthook`、asyncio loop 异常处理器统一转 ERROR（固定事件短语）；`faulthandler` 写 `crash/kernel-fatal-<key>.txt`（覆盖单份）用于段错误取证（目标态）。
- **退出证据**：内核被 `SIGKILL` 时无法自写，`kernel-exit-<key>.log` 由主进程落盘（§12.5/§12.10），内核自身只写启停 INFO 行。

## 12.5 Electron 客户端落地（TypeScript：主进程＋渲染层；控制台另列）

**主进程**：

- **logger 模块**：自建单文件模块（不新增第三方依赖；不引 electron-log——写路径须服从 §1.3 数据根、字段与红线由本域唯一约束且须与内核行同构）。唯一文件 `<logsDir()>/main.log`，路径取 `src/main/paths.ts` 生成物；写前判大小做 5MB×3 轮转（`.1→.2→.3` 依次让位）；UTF-8 单行；写失败降级到 stderr 且不抛；退出前 flush。
- **装配时序**：`app.whenReady` 之前（单实例锁判定后）安装，早于窗口创建与内核 spawn。
- **进程级钩子**：`uncaughtException` → ERROR 并 flush 后退出；`unhandledRejection` → ERROR；`render-process-gone`/`child-process-gone` → ERROR（含 `reason`、`exitCode`）；渲染层 `console-message` 仅在开发态转 stderr，**不落 main.log**（避免把渲染层任意 console 文本落盘）。
- **渲染层上报**：preload 暴露单方法（`diagnostics.reportRendererError`）→ IPC → 主进程写 `ERROR main.renderer renderer.error error=<ErrorName> frame=<file:line> route=<path>`；采集点：`AppErrorBoundary.componentDidCatch`（含 `level="card"` 子边界）、`window` 的 `error` 与 `unhandledrejection`。**字段白名单**：错误名、栈首帧、路由模板（去查询串与参数）；不记 `error.message`、不记整段栈、不记组件 props 与任何用户文本。
- **崩溃与重启**：ready 前 `app.setPath("crashDumps", <数据根>/crash)` 并 `crashReporter.start({ uploadToServer: false })`，minidump 落 `crash/`，保留 7 天（启动清理）；正常退出标记（`tmp/`）缺失且有转储/退出证据 → 重启后置「上次异常退出」提示（US-CLI-63）。
- **内核监管事件**：拉起、就绪、异常退出、自动拉起重试、连续 3 次转「需手动重启」、手动重启、停止均落 INFO/WARN/ERROR；启动失败或异常退出写 `kernel-exit-<key>.log`（覆盖单份：时间、`exitCode`/`signal`、stderr 尾部 ≤4000 字符，不重复落全量 stderr）。日志入口（US-CLI-62）指向 `logs/` 与 `kernel-exit-<key>.log`。
- **必须记的生命周期行**：应用启动（版本、是否打包）、单实例拒启、协议唤起（不记令牌）、账号切换、登录/登出（不记令牌）、内核启停、更新检查结果与安装开始。

**渲染层**：不写文件、不读日志路径、不生成/不持有 `trace_id`；只经上条 IPC 上报错误摘要。

**控制台（uwork-console，浏览器）**：不产运行日志、不采集、不上报；失败展示以云端错误体 `trace_id` 为锚点（现状 `http.ts` 已将其解析入错误展示对象）；不做前端上报——无合规采集端点，排障价值已由云端 `trace_id` 覆盖；若未来需要另立端点与脱敏方案（§12.13）。

## 12.6 Java 云端落地（Spring Boot 4.1 / Logback）

- **框架能力优先**：不手写 logback JSON encoder、不引 logstash-logback-encoder、不新增日志依赖；用 Spring Boot 4.1 内置结构化日志声明式配置（不建 `logback-spring.xml`）。
- **profile 分档**：
  - dev：默认人读 pattern，`logging.pattern.console` 内嵌 `%X{trace_id:-}` 槽位；
  - prod（及任何非 dev）：`logging.structured.format.console: ecs` 输出一行 JSON，`logging.structured.ecs.service.name: uwork-server`；
  - **字段集**（语义槽位）：时间、级别、logger、线程、消息、异常类与栈、`trace_id`（上下文）、服务名。MDC 条目由内置 formatter 随结构化上下文输出；**实现时把 ECS 实际键名冻结登记为本表唯一字段集**并进判据 LOG-d，禁止逐项目自由加字段。
- **请求入口**：新增 Servlet Filter（`OncePerRequestFilter`，最高优先级；按 `FilterRegistrationBean` 显式顺序）——采信/生成 `trace_id` → `MDC.put` → 放行 → 提交前写响应头 → `finally` 清理。选 Filter 而非 `HandlerInterceptor`：覆盖异常处理与流式响应提交前的响应头写入，且不依赖 MVC 映射。
- **错误体同源**：`GlobalExceptionHandler` 的 `trace_id` 读 MDC（删除四处 `ShortId.next()`），邮件域两处同改（§12.12 缺口 3）。
- **异步与定时**：`ThreadPoolTaskExecutor` 配 `TaskDecorator` 复制 MDC（`StreamingResponseBody` 在该执行器上运行）；`@Scheduled`（`ReconcileJob`、`RenewalRetryJob`、`SubscriptionExpiryJob`、`InvitationExpiryJob` 等）入口生成 `trace_id` 并记 `job=<方法名>`；其他裸线程同样要求。
- **记录规范**：SLF4J `{}` 占位符，异常对象作最后一个参数；禁字符串拼接与 `String.format`；禁把 DTO/响应体/请求体 `toString` 进日志，只记标识与计数；消息中文、键名英文。
- **访问日志 `GATEWAY_ACCESS`**：维持专有 logger 一行 JSON（字段真源 §6.9）；prod 结构化后该行 `message` 仍为内嵌 JSON，采集规则＝按 logger 名分流再二次解析；每次调用恰一行，终局失败/拒绝/中断同样留行。
- **第三方噪声**：JDBC/连接池/ORM 的 SQL 语句级日志任何档位不开（语句含用户数据等价于正文）；Hikari 连接池保持 WARN、Flyway 保持默认；不得用 DEBUG 做 SQL 调试。
- **指标与日志分工不变**（§6.9）：聚合量走 actuator＋micrometer，事件行看日志；不新增日志查询端点。

## 12.7 级别策略与开关

| 级别 | 使用判据 |
|---|---|
| ERROR | 用户可见失败或需人工介入（验签拒装、连续拉起失败、未捕获异常、上游终局不可用） |
| WARN | 已降级仍可继续（重试后成功、预热跳过、缓存重建、孤儿批次收尾失败） |
| INFO | 生命周期与状态迁移（启停、登录登出、拉起内核、发布与同步完成、轮次开始） |
| DEBUG | 仅显式开关下的分段耗时与内部状态；默认不开，生产无常开路径 |

- 四级枚举跨端统一（Python 的 `WARNING` 输出归一为 `WARN`）。
- 开关：端侧 `UWORK_LOG_LEVEL`（主进程解析校验并向内核 spawn 透传同一值，单一入口覆盖两层）；云端 `logging.level.com.uwork: ${UWORK_LOG_LEVEL:INFO}`；只影响自有 logger，第三方噪声按 §12.4/§12.6 固定压制；非法值按 INFO 并记一条 WARN。
- **提级不放开红线**：开 DEBUG 只允许增加行与字段，不允许因此写出正文。

## 12.8 行格式与字段

端侧（内核与主进程同构）行语法：`<时间> <LEVEL> <logger> <事件短语>[ k=v]...`

- 时间：ISO-8601 到毫秒、带本地时区偏移（如 `2026-12-13T10:21:05.482+08:00`），方便与用户报障时刻对齐。
- logger：内核 `uwork_kernel.<域>.<模块>`；主进程 `main` / `main.renderer`。
- 事件短语：固定字面量（不得拼接变量），点分或下划线；其后键值对按固定顺序，键 `snake_case`，值单行（含空白或引号时用 JSON 字符串字面量转义）；**禁止把用户可控文本直接作为键值**（只给标识与长度摘要，§12.9）。
- 上下文键固定在消息尾：`trace_id`、`reply_id`、`session_id`、`job`、`source` 等；无值不写占位。
- 示例：
  - `2026-12-13T10:21:05.482+08:00 INFO uwork_kernel.turn.admission round.start reply_id=r3x… session_id=s7y… trace_id=tra2bcdefg`
  - `2026-12-13T10:21:06.015+08:00 WARN main kernel.start.retry attempt=2 delay_ms=15000 key=boot… trace_id=trq7mnopqr`
- 云端：dev 人读 pattern（含 `trace_id` 槽位）；prod 每行一条 ECS JSON（字段集见 §12.6 冻结表）。
- 访问日志字段面以 §6.9 为唯一真源，本条不重复定义。

## 12.9 零正文红线与禁写清单

所有通道共用同一隐私上限（REQ-QUALITY-04）。以下内容在任何日志行、访问日志、错误摘要与诊断包文件中都不得出现：

1. 会话消息正文、用户输入原文、提示词与系统提示词分层内容（expert.md §4.12）。
2. 文件与附件正文、附件原始路径（只允许 `attachment_id` ＋ 大小/mtime 摘要）。
3. 记忆正文、知识库原始内容与检索命中片段。
4. 专家人设与委派档案正文（expert.md §4.2 内存生命周期同口径：不写日志、不写磁盘、不进诊断事件）。
5. 凭证与密钥：登录令牌、网关令牌、内核票据、BYOK 上游密钥、代理凭据、钥匙串内容（§3.10 红线）；连接串与环境变量值。
6. 邮箱正文与收件人地址（只允许阶段、耗时与 `trace_id`）；上游原始响应体。

唯一豁免沿用既有登记口径：**上游拒绝用户参数时的脱敏摘要**（错误首行截 200 字，§6.5.2/术语表 A.2.6）——仅限云端错误面与网关拒绝记录，不构成把正文写入日志的通道。

执行点（源头不写，不设通用脱敏 Filter 兜底）：渲染层走上报字段白名单；内核异常只记类名/码；云端只记标识与计数；新增日志行的评审自问「是否含任何用户可控字符串」。校验方式：三端统一红验——用一次唯一标记提示词贯穿「渲染层发送 → 主进程 → 内核 → 网关 → 云端」全链路，随后扫描 `kernel-*.log`、`main.log`、`kernel-exit-*.log`、诊断包导出物与云端 stdout 捕获，命中即红（GUARDRAIL-GW-01 既有面扩为 GUARDRAIL-LOG-01）；诊断包另在导出前做一次同正则集的校验（§12.10）。

## 12.10 落盘、轮转、保留与诊断包

端侧所有文件一律落 §1.3 已登记目录（不新增目录层），路径只经生成物常量（内核 `runtime_paths.logs_dir()`、主进程 `logsDir()`），**禁止任何模块自拼 `logs` 子路径**（GUARDRAIL-05 同源纪律）。

| 运行端 | 文件（唯一清单） | 写者 | 级别/格式 | 轮转保留 |
|---|---|---|---|---|
| 本地内核 | `logs/kernel-<account_id 或 bootstrap>.log` | 内核 | INFO；端侧行（§12.8） | 5MB × 3 backup |
| 客户端主进程 | `logs/main.log` | 主进程 | INFO；端侧行（§12.8） | 5MB × 3 backup |
| 内核退出证据 | `logs/kernel-exit-<account_id 或 bootstrap>.log` | 主进程 | 覆盖式单份：时间、退出码/信号、stderr 尾部 ≤4000 字符 | 不滚动 |
| 崩溃转储 | `crash/*.dmp`（Electron minidump）＋`crash/kernel-fatal-<key>.txt`（Python faulthandler） | 主进程 / 内核 | 原始转储 | 7 天清理（§1.4） |
| 云端 | 无文件，stdout 唯一交付面 | 应用 | dev 人读 / prod ECS JSON（§12.6） | 部署面负责 |
| 控制台 | 无 | — | — | — |

- **写入约束**：UTF-8、`\n` 单行、写失败不影响业务（降级 stderr）；单写者见 §12.3.1。
- **容量**：单族 5MB ×（1＋3）＝20MB；`logs/` 总量软上限 500MB（数值权威在 §1.4 属性行）；逼近上限按**最旧写入的账号日志族整族删除**，与 §11.9 诊断包「最旧滚动日志优先裁剪」同序，不逐行截断。
- **崩溃与「上次异常退出」**：`crash/` 保留 7 天、启动清理；正常退出标记（`tmp/`）缺失且有转储/退出证据即置提示（US-CLI-63/§11.9）。
- **诊断包（US-CLI-63）**：成员＝上表 `logs/` 全部日志族（可直接 glob）＋`crash/` 最近转储＋版本/OS/设备指纹摘要；≤50MB（超限按最旧滚动日志优先裁剪，转储优先保留并提示）；导出前用 §12.9 同正则集校验，不通过中止并提示；上传默认关闭。
- **云端部署面**：应用侧不自开文件、不自做滚动；容器 `--log-driver json-file --log-opt max-size/max-file` 或 systemd journal 限额，随两套部署（公网 SaaS / 政务网）登记；政务网日志不跨网出口，采集面留在政务网内；导出物与运维交接件按 §11.9 口径。

## 12.11 验收判据（机械断言）

| # | 判据 | 断言方式 |
|---|---|---|
| LOG-a | 零正文全链路红验 | 唯一标记提示词贯穿全链路后，内核日志、`main.log`、`kernel-exit`、诊断包导出物、云端 stdout 捕获全部零命中（扩自 GUARDRAIL-GW-01） |
| LOG-b | `trace_id` 同源 | 一次失败请求：响应头＝错误体 `trace_id`＝该请求日志行 `trace_id`（内核与云端各验一侧）；业务表无 `trace_id` 列值 |
| LOG-c | 生成点唯一 | 静态扫描：`trace_id` 生成调用只出现在云端入口 Filter、主进程出站包装、内核上下文缺失分支三处，业务与异常处理零自造 |
| LOG-d | 云端 prod 可采集 | prod 每行为可解析 JSON 且顶层键集合等于 §12.6 冻结表（含 `trace_id` 槽位）；dev 档不产 JSON 且含 `trace_id` 槽位 |
| LOG-e | 异步上下文保持 | `@Scheduled` 与 `StreamingResponseBody` 的日志行带 `trace_id`（任务另带 `job=`）；内核 asyncio 任务行带入口 `trace_id` |
| LOG-f | 轮转与预算 | 单族写入超 5MB 产生 `.1/.2/.3` 且族总量 ≤20MB；逼近 `logs/` 软上限按最旧账号族整族回收 |
| LOG-g | 退出证据 | `kill -9` 内核后 `kernel-exit-<key>.log` 含退出码/信号、时间与 stderr 尾部，且无全量 stderr 重复落盘 |
| LOG-h | 诊断包一致 | 导出清单可由 §12.10 表格直接 glob 得到，无第二份清单；≤50MB；含标记样本的包在导出前被拒绝 |
| LOG-i | 渲染层摘要白名单 | 上报行只含允许键（错误名/首帧/路由），不出现 `error.message`、整段栈或渲染层 console 文本 |
| LOG-j | 级别开关 | 未设 `UWORK_LOG_LEVEL` 无 DEBUG 行；设 DEBUG 时正文红线仍零命中；SQL 语句级日志在任何档位都不出现 |
| LOG-k | 控制台无产 | 控制台构建产物无日志上报端点调用（静态扫描） |

## 12.12 现状基线与缺口（实证）

| # | 端 | 已实现（证据） | 缺口（对齐 v2） |
|---|---|---|---|
| 1 | 内核 | `configure_kernel_logging()` 落 `logs/kernel-<key>.log`，INFO、`RotatingFileHandler` 5MB×3、stderr 双写；uvicorn `log_config=None` 汇入根日志；`X-UWork-Request-Id=krq<hex6>` 随网关调用 | 无 `UWORK_LOG_LEVEL`；无 ASGI 关联中间件与 `contextvars` 上下文；formatter 为默认 `asctime`（无时区偏移、毫秒非 ISO-8601）；未归一 `WARN`；第三方库未显式压级；`migration_audit`/`expert_audit` logger 命名漂移；无未捕获钩子与 `faulthandler` |
| 2 | 主进程 | 生成物常量 `logsDir()` 存在；单实例锁已实现；spawn 内核时透传 `process.env`；已挂渲染层 `console-message` | **零调用方**：无 logger 模块、`main.log` 零写入；内核 stdout 被 `stdio` 丢弃、stderr 只留内存尾部 4000 字符；未挂 `uncaughtException`/`unhandledRejection`/`render-process-gone`；无 `crashReporter`；无渲染层上报 IPC；无 `kernel-exit` 落盘；无正常退出标记；`crash/` 已在 §1.3 与生成器清单，但 `paths.ts`/`runtime_paths.py` 未生成对应常量访问器 |
| 3 | 云端 | Spring Boot 4.1.2（自带结构化日志能力）；actuator＋micrometer 已装且仅暴露 `health,info,prometheus`；`GATEWAY_ACCESS` 专有 logger 一行 JSON；`GlobalExceptionHandler` 已在错误体写 `trace_id` | 无请求 Filter 与 MDC；`trace_id` 六处散生成（异常处理四处＋邮件域两处）且**与日志行不同源**；`application.yml` 无 `logging` 段与 profile 结构化配置；`@Scheduled`/异步执行器无上下文装饰；SQL 级压级未登记 |
| 4 | 控制台 | `http.ts` 已把错误体 `trace_id` 解析进错误展示对象 | 无运行日志、无上报（为口径而非缺口） |
| 5 | 文档 | §1.3/§1.4、§6.9、§11.8、§11.9 已登记各自边界；本文件 v2 为唯一登记处 | 旧分栈细则与索引说明随 v2 同步（已回写）；`GUARDRAIL-LOG-01` 的机械脚本尚未落地（§12.11 为脚本规格） |

## 12.13 演进位（登记不排期）

- 端侧集中式日志查询与上传（默认关闭，须过 §11.9/§12.10 脱敏校验后才有资格立项）。
- 内核启用官方 TracingMiddleware（OFFICIAL-24）时的 SpanProcessor 剥离正文收口——属自研收口，不构成第二套留痕通道。
- 云端跨实例链路追踪（OTel）：在 `trace_id` 贯通跑通、确有跨实例关联需求前不引入。
- 控制台/渲染层前端错误上报端点：须先有合规采集端点与脱敏方案，不属默认口径。
