# 服务端架构与 AgentScope Java 复用评估（2026-11）

> 元信息：日期=2026-11-28｜类型=调研报告（证据级）｜状态=**v3：包结构目标已裁定（两级：限界上下文→手册分层），agentscope-java 限时 PoC 已完成；实施计划与处置项待批准，批准不等于开工**。本报告不改 architecture.md / software-design.md。
> 调研触发：用户四问——①uwork-server 架构（包结构、软件设计）是否合理；②模型网关能否改用 agentscope-java 最新版模型层；③官方 agentscope-extensions-studio 能否作审计追踪底座；④官方 agentscope-extensions-training 有无用处。并要求区分内核（AgentScope Python 2.0.12 钉版）与管理端两侧场景。
> 调研方法：① 服务端结构量化（包树、import 矩阵、分层构成、事务/鉴权/测试分布）＋关键类源码阅读；② agentscope-java **v2.0.5 源码**（浅克隆 tag `5df96ea`）逐类核对＋官方模型文档页全文；③ Studio、Training 两模块源码树、类说明与依赖；④ 三路并行文档级调研（供应商逐页、Studio 服务端仓库、Training 与 Python 侧对应物）；⑤ 既往裁定回查（软件设计 §6、阶段 2 计划 P-1、自进化调研裁定）。
> 证据纪律：【实证】=主会话读到源码或原文；【子代理取证】=并行调研返回、主会话未逐条复核；【推断】=基于资料推理；【未取证】在 §7 列出。

---

## 1. 结论速览

| # | 问题 | 结论 | 证据等级 |
|---|---|---|---|
| C-1 | 服务端架构是否合理 | **技术选型与规模匹配，不需要推倒；但包结构不符合《阿里巴巴 Java 开发手册》的分层参考模型**：16 个业务域平铺、靠类名后缀分层、无 DO/DTO/VO 模型命名、基础设施与业务域同级、`admin` 按角色混装。是否按手册重构已裁定为目标结构「两级：限界上下文→手册分层」（§3.6，计划见 [server-package-structure-2026-11.md](../plans/server-package-structure-2026-11.md)）。另有 8 项发现，3 项值得尽快处理：消费面鉴权靠逐端点手工调用、横切类型落在业务包形成包级环、服务端自身零可观测。 | 实证 |
| C-2 | 网关改用 agentscope-java 模型层 | **自定义渠道能力上可以被它替代；PoC 后仍不建议替代**。两条原论据被数据否定并收回：请求侧几乎无损（七组请求体厂商参数全部到达）、延迟开销不到 1 毫秒。成立的只有两条：响应侧无法原样中继（默认重编码每帧带 5 个计算属性、字节 197%；mixin 修补后仍丢 `service_tier`、`annotations`、未知顶层字段与汇总事件正文，且置空发生在 `OpenAIClient` 内部）；依赖面（44 个 jar、Jackson 2＋Reactor＋okhttp 5 与现服务并存）。Anthropic 路径另无传输层注入口。阶段 2 计划 P-1「不沿用 SDK 中间表示」仍成立。 | 实证＋PoC |
| C-3 | Studio 作审计追踪底座 | **不能**。Studio 是开发期可视化调试工具（官方自述），默认推送完整消息与提示词，无主体/前后值/哈希链/保留策略/查询鉴权，与 REQ-QUALITY-04 正面冲突；其服务端仓库已公告停止维护、待归档；Python 内核侧没有 Studio。审计的真实缺口在端侧上传器未实现，而不在底座。 | 实证 |
| C-4 | Training 扩展 | **无用**。它是给 Java 进程内 Agent 接 Trinity-RFT 在线强化学习的影子采样适配器；我们的 Agent 跑在 Python 内核，云端不跑 Agent。与 2026-11-10「权重级训练不入 MVP」裁定一致。 | 实证 |

---

## 2. 两侧场景区分（内核 Python / 云端 Java）

| 维度 | 内核（AgentScope Python 2.0.12） | 云端 uwork-server（Java 25 / Spring Boot 4.1） |
|---|---|---|
| 职责 | 跑 Agent：会话、工具循环、记忆、能力装配 | 账号、组织、计费、模型网关、审计、制品市场；**不跑 Agent** |
| 对模型层的需求 | 需要消息抽象、工具调用循环、思考块、多模态 → 官方模型类是正确选择，已在用（OFFICIAL-09/10/11） | 只需 HTTP 转发＋帧级用量提取；**不需要任何消息抽象** |
| 供应商适配归属 | 内核侧官方模型类按厂商方言构造请求（软件设计 §6.3.4） | 网关只做白名单透传与字段改名，不构造请求；六家预设全部是 OpenAI 兼容协议 |
| 与 agentscope-java 的关系 | 无关（不同语言实现，能力面不对等，版本线独立） | `pom.xml` 零 agentscope 依赖；P-1 已弃用其 SDK 中间表示 |
| Studio | 2.0.12 包内无 Studio，只剩 `TracingMiddleware`（OFFICIAL-24，当前未接线） | Studio 是 Java 模块，但服务端是独立 Node 程序 |
| Training | 2.0.12 无训练模块（1.0.x 的 `agentscope.tuner` 已移除【子代理取证】） | 模块存在，但要求进程内跑 Java Agent 并部署 Trinity-RFT |

结论先行：**内核侧用官方 Python 能力是正确且既定的；把 Java 版能力搬到云端，只在云端也跑 Java Agent 时才成立，而云端不跑 Agent。**

---

## 3. 服务端架构评估

### 3.1 现状画像

| 项 | 数据 |
|---|---|
| 规模 | 主源码 223 个文件、约 2.3 万行；测试 105 个文件（73 个 `*IT`＋25 个 `*Test`＋支撑类）；135 个端点；6 个迁移脚本（V1 建 49 张表） |
| 风格 | 16 个业务域顶层包；Spring MVC（Servlet）＋JdbcTemplate 手写 SQL＋Flyway；无 ORM、无 Spring Security（仅 Argon2 编码器）；Jackson 3；record DTO；构造器注入（`@Autowired` 仅 3 处且均合法）；RFC 9457 错误体 |
| 分层构成 | 44 控制器 / 58 服务 / 21 仓库 / 25 组件；最大文件 `billing/OrderService.java` 806 行，无超长方法 |
| 包间依赖（被引用最多的包） | `auth` 被 10 个包引用、`admin` 被 10 个包引用、`api` 被全部包引用；`gateway→pricing` 10 个类型、`gateway→billing` 5 个、`billing→pricing` 6 个、`billing→organization` 3 个 |
| 事务 | `@Transactional` 12 个文件（auth、audit 为主）；`TransactionTemplate` 17 个文件（billing、organization、plan 为主） |
| 测试 | 集成测试全部 `@SpringBootTest`＋MockMvc 直连真实 MySQL；网关用 `FakeUpstreamServer` 与恢复探针注入点；审计链有 golden vectors；`make cloud-test` 默认不含集成测试组 |

### 3.2 应保持

1. **模块化单体**，规模与阶段匹配，没有过早拆服务，也没有引入 ORM 或分层框架（包结构对照手册的结论见 §3.3）。
2. **集成测试直调真实接口**（ADR-022）——73 个集成测试是这个仓库最值钱的资产。
3. **网关核心链路**（软件设计 §6.5）：严格 DTO 白名单＋未登记字段显式拒绝、单请求候选快照＋切换前守卫复检、SSRF 安全出口（DNS 钉扎、禁重定向与代理）、体流空闲看守、失败尝试不计费——全部针对「参数保真＋资金守卫」定制。
4. 端点与错误码在设计文档登记；定时任务白名单（DualProductLineIT）；计费定时任务用 SKIP LOCKED 防双实例。
5. **外部依赖面小**：除 Spring Boot/Jackson 外仅 jjwt、hutool、okhttp、flyway、mysql 与两个支付 SDK。

### 3.3 与《阿里巴巴 Java 开发手册》的对照

对照基线为手册 v1.2.0 公开转载原文（较新版本对个别条目有增删，见 §7 第 9 项）；项目自身没有成文的服务端包结构规范（AGENTS.md 只约定技术栈、数据真源、错误体与 Hutool）。

| 手册条目（约束级别） | 原文要点 | 当前实现 | 符合 |
|---|---|---|---|
| 命名风格 9【强制】 | 包名统一小写，点分隔符之间有且仅有一个自然语义的英语单词，统一单数 | `com.uwork.server.{admin,api,…}.dto` | 符合 |
| 工程结构·应用分层 1【推荐】 | 开放接口层、Web 层、Service 层、Manager 层、DAO 层，默认上层依赖于下层 | 层只体现在类名后缀（43 Controller / 49 Service / 21 Repository），无分层包；DAO 边界可穿透（55 个类直接持有 JdbcTemplate，其中 34 个不是仓库类，含 5 个控制器）；对第三方的封装（支付渠道、上游 HTTP、邮件）散落各域，没有 Manager 层 | 不符合 |
| 命名风格 15【参考】分层领域模型 | DO 与表一一对应、DTO、VO；`xxxDO/xxxDTO/xxxVO` | DO、DTO、VO 后缀类各 0 个；以仓库内嵌 `*Row`（24 个）充当 DO，`*Request/*Response`（28 个）与 `*View`（5 个）充当 DTO 与 VO；`dto` 子包只在 6 个域里存在 | 不符合 |
| 命名风格 15【参考】方法命名 | Service 与 DAO 层方法用 get、list、count、save、update、remove、delete 前缀 | `findEffectiveProvider`、`listActive`、`recordSwitchAttempt` 等混用 | 部分不符合 |
| 命名风格 13【强制，v1.2.0】 | Service 与 DAO 暴露接口，实现类以 Impl 结尾 | 49 个 Service 全是具体类，无接口 | 不符合（该条在后续版本已不再保留，本次未核对） |
| 注释规约 1【强制】 | 类、类属性、类方法的注释必须使用 Javadoc 规范 | 223 个类型文件里 90 个有类级 Javadoc（粗估），方法与属性级未统计 | 不符合 |
| 注释规约 10【参考】 | 好的命名、代码结构是自解释的，注释力求精简准确 | 与上一条存在张力，仓库实践更贴近本条 | — |

平铺结构的额外问题（手册未规定，但影响可维护性）：基础设施（api、config、shared）、横切关注点（audit、diagnostics）、业务域（auth、organization、admin、pricing、billing、plan、payment、gateway、catalog、expert）与支撑能力（mail）同级并列，没有分组；`admin` 按角色而非按域混装运营账号、改密、组织管理、迁移工具、模型失效聚合五类控制器；域间依赖只靠约定，没有 ArchUnit 一类的机械护栏。

**结论**：技术选型层面成立，包结构层面不符合手册。可选目标结构见 §3.6，待裁定。

### 3.4 发现（按处置优先级）

**F-1 消费面鉴权是「逐端点手工调用」——建议尽快**

- 现象：管理端有路径拦截器（`/api/v1/admin/**`，登录口除外，漏配即拒绝）。用户面没有对应防线，靠各控制器方法手动调用 `sessionAuth.resolve(...)`，漏调即匿名可访问。
- 证据：`config/AdminWebConfig.java:27-29`；44 个控制器里 17 个没有任何显式鉴权调用（多为走管理端拦截器的控制器或设计上的公开端点，另有把校验下沉到服务层的）。测试为按端点的集成测试（SessionAuthIT、AdminGuardIT、AdminPermissionIT 等），未见到「全端点匿名访问必须拒绝」的扫描类测试。
- 影响：安全姿态是漏配即放行；新增端点的正确性依赖作者记忆。
- 建议（减法）：一个消费面拦截器（公开白名单：登录注册找回、公开套餐、支付回调、健康检查、网关令牌口与网关出口）＋一个全端点匿名扫描集成测试。先写扫描测试定位现状，再上拦截器。
- 等级：模式【实证】；「当前是否存在漏保护端点」【未逐端点核验】。

**F-2 横切类型落在业务包，形成包级环——建议尽快，纯移动**

- 现象：`auth.SessionAuth`（登录态主体）被 9 个包引用；`admin.AdminAuditWriter`（审计写入器）被 9 个包引用；`admin.AdminContext` 被 auth、mail 引用；audit 与 diagnostics 伸手 `gateway.DeviceRepository`，mail 伸手 `gateway.ChannelKeyCipher`。
- 环：auth↔admin（auth 引 AdminAuditWriter/AdminContext，admin 引 AccountRepository/SessionService/SessionAuth）；auth↔audit（auth 五个服务引 AuditService，AuditIngestionController 引 SessionAuth）。
- 证据：`auth/RegistrationService.java:10`、`audit/AuditIngestionController.java:5-7`、`diagnostics/DiagnosticsIngestionController.java:7`、`mail/MailConfigService.java:7`。
- 影响：包边界不能当职责边界读；想加包级依赖护栏也无从写起。
- 建议：把「登录态主体、管理端主体、审计写入器、设备仓库、密钥加密」五类移入 `common`（或 identity、audit），环自然消失，不改行为。

**F-3 `gateway` 包是四个子域的杂物箱——建议，纯移动**

- 54 个文件 5031 行，混装：设备与网关令牌（`Device*`、`GatewayToken*`）、渠道与模型管理（`Channel*`、`AdminModel*`、`Overlay*`、`ModelsController`）、上游代理与计量（`GatewayController`、`UpstreamClient`、`SafeDns`、`SafeUpstreamHttp`、`GatewayCodec`、`ChannelRouter`、`AdmissionService`、`MeteringEndpoint`）、适配资产（`ChannelAdapterService`、`ModelAdapterService`、`ParamMapping`、`ChannelJson`）。软件设计 §6.5.1 自己就把它拆成鉴权、路由、适配、密钥、计量五个职责。
- 建议：按四个子域建子包，与 F-2 的设备仓库搬迁同批做。

**F-4 服务端自身零可观测——建议单独立项**

- 现象：`pom.xml` 无 actuator、micrometer、otel；MDC 0 处；Logger 仅 3 个文件；无访问日志。网关只有落库的调用记录，没有延迟、错误率指标与请求级日志关联。
- 影响：PoC-4（延迟开销 P50/P99）没有度量手段；线上排障只能靠库表。
- 建议：actuator＋micrometer＋一条结构化访问日志（request_id、reply_id、retry_seq、渠道、状态、耗时；不含正文）。云端不需要 agentscope-java 的 tracing，Spring 自带够用。

**F-5 数据访问位置与事务风格两套约定——登记约定，随触碰收敛**

- 现象：55 个类直接持有 JdbcTemplate，其中 34 个不是仓库类（含 5 个控制器：`MeBillingController`、`ReconcileAdminController`、`CapabilityPreferenceController`、`DiagnosticsIngestionController`、`PreferenceController`）；organization 包 10 个类用 JdbcTemplate、0 个仓库。事务声明式与编程式并存。
- 建议：登记两条约定（控制器不持有 JdbcTemplate；写路径事务统一一种写法），不单独立项。

**F-6 商业化域按概念切四个包，边界糊——暂不动**

- 现象：pricing（21 文件）、billing（30）、plan（6）、payment（5）互相咬合；前二十大文件里八个在此簇（`OrderService` 806、`RoundService` 491、`RenewalRetryJob` 437、`PriceRepository` 409、`ReconcileJob` 397、`CallAccountService` 347、`PlanAdminService` 311、`FulfillmentService` 309）。
- 建议：该区域 2026-11-25 刚重整，稳定后再评估是否合并为一个包内分子域，避免连续两次搬家。

**F-7 文档与实现的漂移——文档治理**

- a) **DDL 双写**：AGENTS.md 同时声明「表、字段唯一登记在 software-design.md」与「库结构唯一真源＝Flyway 迁移链」；设计文档 §2.7.1 内嵌 48 张表的 DDL，V1 迁移建 49 张。抽样对账 `system_audit_event` 列定义一致，V5/V6 之后是否逐列同步未核验。建议设计文档只留表清单＋关键约束＋业务规则，DDL 以迁移链为真源。
- b) 阶段 2 计划 P-1 写「JDK HttpClient」，实现是 OkHttp 4.12（`uwork-server/pom.xml:115-118`）。计划是历史件，仅提示。
- c) 端侧审计链，见 §5.3。

**F-8 小瑕疵**

- `ErrorClassifier.SWITCHABLE` 从未被返回（`gateway/ErrorClassifier.java:13`，`classify` 只返回 RETRYABLE 与 PASS_THROUGH）。
- `GatewayController` 两处 `new ObjectMapper()`（`:38` 静态、`:273` 每次调用）。
- 全限定名内联 757 处，集中在 GatewayController，可读性噪音。

### 3.5 软件设计文档层面的观察（不建议现在动）

- [software-design.md](../design/software-design/README.md) 3336 行，按主题而非按系统组织：§5、§6、§7 绑定云端，§1、§3、§4、§8～§11 绑定客户端，读者难以一眼判断哪节约束服务端。
- 正文里大量「（2026-11-xx 裁定）」日期注记承担了变更记录的职责，密度已影响阅读。
- 只登记为观察；文档重整按用户既定的调研、设计、计划三级口径另行处理。

### 3.6 建议处置顺序（供裁定）

| 顺序 | 项 | 性质 | 风险 |
|---|---|---|---|
| 0 | 包结构整改：目标已裁定＝两级（限界上下文→手册分层），计划 [server-package-structure-2026-11.md](../plans/server-package-structure-2026-11.md) 待批准 | 结构性整改，须等并行泳道（自定义模型整改的云端泳道）合并后执行，否则大面积冲突 | 高（大面积移动） |
| 1 | F-1 匿名扫描测试 → 消费面拦截器 | 加一条防线，减 N 处手工调用 | 低（先测后改） |
| 2 | F-2＋F-3 横切类型归位、网关拆子包（若选平铺方案） | 纯移动，不改行为 | 低（编译器兜底） |
| 3 | F-4 可观测最小面 | 新增依赖 actuator/micrometer | 中（需定指标清单） |
| 4 | F-5 约定登记、F-7a DDL 单一真源 | 文档 | 低 |
| 5 | F-6 商业化域边界 | 等重构稳定后评估 | — |

---

## 4. 问题 2：模型网关能否改用 agentscope-java 模型层

### 4.1 官方现状

| 项 | 事实 | 等级 |
|---|---|---|
| 版本 | 最新稳定 **2.0.5（2026-11-14，tag `5df96ea`）**；Maven `latest` 指向预发布 2.1.0-BETA1；Apache-2.0；JDK 17 基线 | 实证（tag、LICENSE）／子代理取证（JDK 基线、发布日期） |
| 模块 | 模型实现不在 core，在 6 个 `agentscope-extensions-model-*`（openai、openai-official、dashscope、gemini、anthropic、ollama）；官方供应商页实列 **10 家**：OpenAI、OpenAI Responses、DeepSeek、GLM、Kimi、MiniMax、DashScope、Gemini、Anthropic、Ollama。DeepSeek、GLM、Kimi、MiniMax 复用 `OpenAIChatModel` 加各自兼容 formatter。OpenRouter、vLLM、Groq、Mistral、豆包、混元等**没有专有实现**，只能走通用 OpenAI 兼容类 | 实证（源码树）／子代理取证（文档逐页） |
| core 强依赖 | reactor-core 3.8.2、Jackson 2.21.1（`com.fasterxml`）、okhttp 5.3.2、MCP SDK 0.17.2、OpenTelemetry、tree-sitter 原生库、sqlite-jdbc、jsonschema-generator 等 | 实证（2.0.4 本地 pom，2.0.5 同口径） |
| 调用形态 | 唯一入口 `Model.stream(List<Msg>, List<ToolSchema>, GenerateOptions)` 返回 `Flux<ChatResponse>`，无同步 API | 实证 |

### 4.2 供应商覆盖对照

| 官方供应商 | 官方类／协议 | 我们现有通道 | agentscope-java 独有面 |
|---|---|---|---|
| OpenAI | `OpenAIChatModel`／Chat Completions | 预设 `openai`，覆盖 | Responses API（`OpenAIResponsesChatModel`，官方 SDK） |
| DeepSeek | 复用 OpenAIChatModel | 预设 `deepseek`，覆盖 | — |
| GLM | 同上＋`GLMFormatter` | 预设 `zhipu`，覆盖 | — |
| Kimi | 同上＋`KimiFormatter` | 预设 `moonshot`，覆盖 | — |
| MiniMax | 同上＋`MiniMaxFormatter` | 预设 `minimax`，覆盖 | — |
| DashScope | `DashScopeChatModel`／原生 SDK | 预设 `dashscope`（兼容模式），覆盖 | 原生多模态（音频、视频、文档） |
| Gemini | `GeminiChatModel`／google-genai | 自定义渠道（OpenAI 兼容端点）△ | Gemini 原生 API |
| Anthropic | `AnthropicChatModel`／官方 SDK | 自定义渠道（anthropic 协议），覆盖 | — |
| Ollama | `OllamaChatModel`／原生 | 自定义渠道（OpenAI 兼容），覆盖 | — |

△ Gemini 的 OpenAI 兼容端点为常识，本次未取证（§7）。**覆盖差距只在三处原生面：Responses API、Gemini 原生、DashScope 原生多模态。**

### 4.3 决定性差异（源码级，v2.0.5）

1. **接入即重编码，透传性质消失。** `Model` 的唯一入口是 `stream(List<Msg>, List<ToolSchema>, GenerateOptions)`，官方没有「OpenAI 或 Anthropic JSON → Msg」请求解析器（只有 `OpenAIResponseParser`），走这条线要自写转换层，等于回到 P-1 弃用的「SDK 中间表示」。更贴近的是扩展内的 `OpenAIClient.call/stream(OpenAIRequest)`：`OpenAIRequest` 带 `@JsonAnySetter`，顶层未知字段可往返，`OpenAIMessage.content` 是 `Object` 原样保留；但其余嵌套 DTO（消息、内容块、响应、choice、tool_call、usage）都是 `@JsonIgnoreProperties(ignoreUnknown = true)`，未建模的嵌套字段静默丢弃，响应只能是 `Flux<OpenAIResponse>` 再重编码成 SSE。无论哪条线，网关都从「逐帧原样中继」（`GatewayCodec.java:15`）变成「解析→重编码」，保真边界从零转换退化为 DTO 覆盖面；「未登记字段显式拒绝」也要在转换前自己做一遍才能保住。
2. **兼容 formatter 静默删参（仅在选用供应商专线路由时）。** 走 `kimi:`、`glm:`、`minimax:` 等 ModelRegistry 专线会用各家兼容 formatter：`MiniMaxFormatter.removeUnsupported` 无日志置空 thinkingBudget、reasoningEffort、frequencyPenalty、presencePenalty、parallelToolCalls、responseFormat、seed；`GLMFormatter.stripUnsupportedSamplingParams` 删 frequency_penalty、presence_penalty、thinking_budget、stream_options（只打 debug 日志）。走通用 `openai:`＋`baseUrl` 的自定义渠道路径不经过这些 formatter，未知顶层参数进 `extraParams` 原样透传。与软件设计 §6.5.3「未登记字段显式拒绝，不静默丢弃」的冲突只在前一种路由成立。
3. **Anthropic 没有一等的 thinking 参数，但可以透传。** `AnthropicChatModel` 与其 formatter 没有 thinking 开关或 budget 映射，`GenerateOptions.thinkingBudget` 不会转成 Anthropic 的 `thinking`；但 `AnthropicToolsHelper.applyAdditionalBodyParams` 会把 `additionalBodyParams` 经 `putAdditionalBodyProperty` 放进请求体，`additionalBodyParams("thinking", {...})` 能到达上游。思考三档与预算型的映射要我们自己写。
4. **SSRF 安全出口：OpenAI 兼容路径可注入，Anthropic 路径不可。** `OpenAIChatModel.Builder.httpTransport(...)` 接受完整的自定义传输实现，DNS 钉扎、禁重定向与禁代理可以施加到自定义 OpenAI 兼容渠道；`AnthropicChatModel.Builder` 只有 baseUrl、apiKey、authToken、proxy、cacheTtl 等，没有 client 或 transport 入口，Anthropic 兼容的自定义地址（政务私网、本地回环）加不上这道防线。Gemini 与 OpenAI Responses 同样走官方 SDK 自带客户端。
5. **依赖与既有约束冲突。** Jackson 2 与我们的 Jackson 3 并存两套；okhttp 5.3.2 与我们的 4.12.0 冲突；引入 Reactor 与 `UpstreamClient.java:17`「不引 WebFlux/Reactor」的明示裁定相反；另带进 MCP SDK、OTel、tree-sitter 原生库、sqlite-jdbc。
6. **故障转移、负载均衡、限流不存在**（core 与模型扩展全树只有 `RateLimitException` 一个异常类）。重试走 Reactor `Retry.backoff`，不认识我们的轮次、余额守卫复检，这部分无论如何都得自持。
7. **流式没有 isLast、没有公开 accumulator**，用量在末块到达；我们已有 `AnthropicUsageAccumulator` 与帧级观测。

### 4.4 自定义渠道替代：三种接入形态

自定义渠道＝`custom_base_url`＋`custom_protocol`（openai 或 anthropic）。agentscope-java 两边都连得上：`OpenAIChatModel.builder().baseUrl(u).endpointPath(p)`、`AnthropicChatModel.builder().baseUrl(u)`。差别在接入形态：

| 形态 | 请求路径 | 响应路径 | 保真 | 问题 |
|---|---|---|---|---|
| A 官方 Model API | JSON → 自写转换 → `Msg`＋`ToolSchema`＋`GenerateOptions`（厂商参数走 `additionalBodyParams`） | `Flux<ChatResponse>` → 重编码为 SSE | 取决于 Msg 与 ChatResponse 的建模面 | 自写转换层；`ChatResponse` 只有 id、content、usage、metadata、finishReason |
| B 扩展内 DTO 级 | JSON → `OpenAIRequest`（顶层 any-setter，content 原样） | `Flux<OpenAIResponse>` → 重编码为 SSE | 顶层高，嵌套受 DTO 覆盖面限制 | `OpenAIClient` 非文档化 API；只有 OpenAI 方言；绕过 Model 层没有重试 |
| C 原始报文 | `callApi(...)` 返回原始字符串（仅非流式） | 流式只有 `HttpTransport.stream` → `Flux<String>` | 字节级 | 此时它只是一个 HTTP 客户端，且带 Reactor |

三种形态都要把 Flux 桥接成阻塞中继；core 的强依赖（Jackson 2、Reactor、MCP SDK、OTel、tree-sitter、sqlite-jdbc）照样进来。**对「连到自定义端点」这件事，三种形态都没有带来现有 OkHttp 透传之外的新能力。**

### 4.5 它比我们强的地方（如实登记）

- `ChatUsage` 七字段：input、output、cached、cacheCreation、reasoning、toolUsePrompt、time——我们的计量目前是从 SSE 帧里按厂商字段名提取，没有统一结构。
- `Credential.listModels()` 返回 `ModelCard`（modelName、displayName、contextSize），可辅助模型同步与上下文窗口元数据。
- `GenerateOptions.additionalBodyParams` 可承载厂商扩展参数，OpenAIChatFormatter 确实合并。
- `ExecutionConfig` 重试（3 次、2s→30s 指数退避）【子代理取证】。

### 4.6 PoC 实测（B 形态 DTO 级，2026-11-28）

用户裁定做一次限时 PoC。工装、运行日志与依赖清单见 `docs/reports/assets/research-cloud-architecture-agentscope-java-2026-11/poc/`（本地假上游，不用真实密钥、零费用；JDK 25、agentscope 2.0.5）。三条路径：基线＝OkHttp 原样中继（现网关做法）；传输层原始流＝只用 agentscope 传输层拿 data 行；B 形态＝`JSON → OpenAIRequest → OpenAIClient.stream → 重编码`。输入是六家预设与自定义字段的七组请求体（含 `enable_thinking`、`thinking_budget`、`reasoning_effort`、`thinking_enable`、`thinking`、`reasoning`、多模态内容块、工具历史、`cache_control`），SSE 脚本覆盖思考分块、正文、工具调用分块、带缓存与推理 token 的用量帧、MiniMax 式汇总事件与注释行。

| 维度 | 结果 | 判定 |
|---|---|---|
| 请求保真 | 七组请求体的厂商参数、工具、多模态内容块全部到达上游。只丢两项：assistant 消息里显式的 `content: null` 被省略（NON_NULL 序列化，主流兼容端点接受省略）；`tool_calls[0]` 上的未建模嵌套字段（探针 `x_extra`）被丢弃 | 基本无损。「请求侧需自写转换」只对 Model API 形态成立，此处收回 |
| 延迟 | 5 轮、每轮预热 30 次后测 200 次：B 相对基线 P50 +0.17～0.51 毫秒、P99 +0.69～2.22 毫秒（另 1 轮回环噪声离群，剔除）；约一半来自传输层（JDK HttpClient＋Reactor） | 远低于 PoC-4 阈值（P50 ≤50 毫秒、P99 ≤150 毫秒），不是阻碍 |
| 响应保真（默认重编码） | 事件数与顺序保持、`[DONE]` 正确。但每帧多出 5 个计算属性（`effectiveErrorMessage: "Unknown error"`、`effectiveErrorCode`、`chunk`、`firstChoice`、`choices[].effectiveMessage`），data 字节 2688→5301（197%）；丢失 `service_tier`、`delta.annotations` 与未建模顶层字段；汇总事件的 `message` 被 `OpenAIClient` 内部置空；后续工具调用分块被注入默认 `type: "function"` | 不合格：既膨胀又带误导性伪字段 |
| 响应保真（mixin 屏蔽计算属性后） | 字节 2688→2243（83%），伪字段消失。残余丢失不变：`service_tier`、`annotations`、未知顶层字段、汇总事件 `message`、注入的 `type`；值为 null 的 `finish_reason`、`logprobs`、`refusal` 被省略（语义等价） | 仍有不可修的损失（置空发生在客户端内部） |
| 传输层细节 | 传输层原始流会过滤 SSE 注释行（`: keep-alive`）与 `[DONE]`；现网关逐行原样中继 | 次要 |
| 依赖面 | 仅 core＋model-openai 两模块：44 个 jar、29.2 MB（sqlite-jdbc 13.6 MB、reactor-core、jackson-databind 2.21.1、okhttp 5.3.2＋kotlin-stdlib、MCP SDK 4 个、OpenTelemetry 10 个、tree-sitter 2 个）；与现服务的 Jackson 3、okhttp 4.12 并存 | 成立 |

### 4.7 判定

- **不引入；自定义渠道不用它替代。** PoC 把结论收窄为两条成立、两条被数据否定：
  - 成立：① 响应侧无法原样中继——默认重编码带伪字段且字节翻倍，mixin 修补后仍丢 `service_tier`、`annotations`、未知顶层字段与汇总事件正文，而这些丢失发生在 `OpenAIClient` 内部，绕开它就等于自写 SDK；② 依赖面——44 个 jar，Jackson 2＋Reactor＋okhttp 5 与现服务并存。
  - 不成立（更正）：请求侧保真与延迟开销都不是问题，此前「双向有损」「性能」两条措辞收回。
- 若将来确认内核官方模型类不消费上述丢失字段、愿意接受「逐帧原样中继」这条契约的放松，B 形态在技术上可用；但那是对 PoC-3 与 REQ-MODEL-07 的改判，须显式裁定，不默认成立。
- **何时重评**：只在需要 Responses API、Gemini 原生、DashScope 原生多模态这类非 OpenAI、非 Anthropic 协议上游时。届时优先在网关内加一个上游编码器（一协议一文件，与软件设计 §6.8「一渠道一文件」一致），而不是引入整套框架；若确需引入，按内核同款纪律：钉版＋哨兵测试＋PoC-1、3、4 全过。
- **登记建议**：软件设计 §6.4 评估矩阵没有 agentscope-java 一列，建议把本节结论并入 §6.3.4「不另写 SDK」的依据，避免日后重复评估。

---

## 5. 问题 3：Studio 能否作为审计追踪底座

### 5.1 Studio 是什么

| 项 | 事实 | 等级 |
|---|---|---|
| 官方定位 | 仓库标题「AgentScope Studio: Development-Oriented Visualization Toolkit」；正文「a powerful local visualization toolkit designed for developers… develop, debug, and evaluate agent-based applications」；功能为 Project Management、Runtime Visualization、Tracing、Agent Evaluation、Built-in Copilot | 实证（README 原文） |
| 归属与形态 | Java 模块 `agentscope-extensions-studio`（SDK）＋独立 Node 服务端（npm `@agentscope/studio`，启动命令 `as_studio`，Node 20 以上）＋Web 控制台；服务端存储为 SQLite | 实证（SDK、安装说明）／子代理取证（SQLite） |
| 上行数据 | `StudioMessageHook` 在每次 Agent 回复后把**完整 `Msg`** 经 HTTP 推到 `/v1/traces`（`PushMessageRequest{runId, replyId, name, role, msg}`）；`TelemetryTracer` 把 `gen_ai.input.messages`、`gen_ai.output.messages`、`gen_ai.system_instructions`、工具调用入参与结果写入 span | 实证（源码） |
| 数据模型 | project → run（含 pid、runDir）→ reply；无操作人、无组织、无前后值 | 实证（`RegisterRunRequest` 等字段） |
| 完整性 | 无哈希链、无签名、无防篡改；查询端点无鉴权、无导出端点、未见保留策略 | 子代理取证 |
| 维护状态 | 仓库 README 顶部 Archive Notice：「AgentScope Studio is no longer maintained as a standalone tool… This repository will remain available in read-only mode for reference and will be archived soon.」 | 实证（README 原文） |
| Python 侧 | 2.0.12 无 Studio；只有 `TracingMiddleware`（OTel，端点可自定义，同样采集消息内容） | 子代理取证＋本地包树实证 |

### 5.2 与审计需求逐项对照

| 审计需求（我们的口径） | 现有实现 | Studio |
|---|---|---|
| 谁对什么做了什么 | `system_audit_event`：actor_type、actor_id、action、subject_type、subject_id、outcome | 无 |
| 变更前后值 | operator 审计 metadata 的 before/after | 无 |
| 防篡改 | 端侧哈希链＋云端续接校验＋只追加 | 无 |
| 拒绝也留痕 | `appendDenied` 独立事务提交 | 无 |
| 不含会话正文（REQ-QUALITY-04） | 载荷白名单限键数、深度、长度 | **默认推送正文与提示词** |
| 可查询 | `/api/v1/admin/audit-events`，operator 鉴权 | tRPC 端点无鉴权 |
| 政务网可部署 | 云端 Java 同部署面 | 需额外 Node 服务与出站长连接 |

### 5.3 审计的真实缺口（顺带发现，不在四问范围内）

- 云端按设计公式完整实现：`SHA-256(hex_decode(prev_hash) ‖ uint64_be(chain_index) ‖ UTF8(payload_json))`，创世 64 个零、链位置从 1 起（[software-design.md](../design/software-design/README.md) §2.6.1；`AuditChainValidator.java:22`），含设备行锁、幂等重传、断链整批拒绝。
- 内核侧只有 `uwork_kernel/spaces.py:272-296` 一个本地写入器，公式是十六进制字符串拼接 `sha256(prev_hash + chain_index + payload_json)`、链位置从 0 起，与云端不一致；**没有任何上传器**调用 `POST /api/v1/audit/events`，`business_audit_outbox` 只有写入没有读取方。
- `tests/test_audit_payload.py:20-23` 按设计公式与 golden vectors 断言，但断言对象是测试内自己实现的函数，不是产品代码。
- 搜索 docs/plans 全部计划，未找到端侧上传器的对应任务（`AuditChainValidator` 注释写「端侧内核阶段 5 按同公式上送」，阶段 5 计划与验证里只有诊断通道的类比提及）。请核对是计划内未排还是遗漏。

### 5.4 判定

- **不能作审计底座。** 它是给开发者看轨迹的调试面板，不是不可抵赖的审计凭证；采集内容与隐私上限正面冲突；服务端已停维护；Python 内核侧根本接不上。
- 唯一可借鉴的是 OTel 语义约定里的元数据属性词表（模型名、token 用量、时延）。若将来在内核启用官方 `TracingMiddleware`（OFFICIAL-24），必须自建 SpanProcessor 剥离正文属性、指向自有端点、默认关闭——这属于自研收口，不是底座。
- 审计要补的是 §5.3 的端侧上传器闭环（统一公式、实现上传、与云端 ingest 联调），不是换底座。

---

## 6. 问题 4：Training 扩展有无用处

| 项 | 事实 | 等级 |
|---|---|---|
| 定位 | Java 模块，**在线训练的影子流量采集与奖励回传客户端**：`TrainingRunner` 把 `TrainingRouter` 挂为系统 Hook，按采样率或显式标记挑请求，用 `AgentCloner` 反射克隆 Agent 并换成指向 Trinity 的影子模型异步重跑，收集 msg_id，调用自定义 `RewardCalculator` 算奖励，POST `/feedback`，定时 POST `/commit` 触发训练 | 实证（类说明与源码树） |
| 不做什么 | 不生成 SFT 数据集文件、不执行训练、不含评估；训练由外部 Trinity-RFT（Python＋GPU）完成 | 实证 |
| 成熟度 | 无模块 README；依赖 2.0 起已标弃用的 Hook API；并发串数据缺陷 #3499 未修；`AgentCloner` 只支持 ReActAgent | 子代理取证 |
| 与我们的匹配 | Agent 跑在 Python 内核，云端不跑 Agent；影子 Agent 是绕过网关的第二条模型调用通道，违背「模型网关是唯一出网点」铁律；需要 GPU 训练集群与奖励函数 | 实证（铁律见 AGENTS.md） |

**判定：无用。** 与自进化调研裁定一致——推理时自进化由 ReMe 记忆链承载（L1），权重级训练登记演进位不排期。「显式标记高质量调用」的产品动机已由「立即整理记忆」承载，不需要此模块。

---

## 7. 未核实项

| # | 项 | 原因 |
|---|---|---|
| 1 | 消费面当前是否存在漏保护端点 | 未逐端点核验 135 个端点；建议以匿名扫描测试实证 |
| 2 | 设计文档 §2.7.1 的 DDL 与 V5/V6 迁移是否逐列同步 | 只抽样对账了 `system_audit_event` |
| 3 | Gemini 的 OpenAI 兼容端点 | 常识，本次未取证 |
| 4 | JDK 25 下 agentscope-java 实际运行兼容性 | 无 Issue 也无声明，只知基线 17 |
| 5 | Studio 服务端是否在未读文件中有清理逻辑 | 子代理只读了 router、database、models、otel processor |
| 6 | Java master 分支 `TelemetryTracer` 是否仍在（2.1 采集口径是否变化） | 本报告基于已发布的 2.0.5 |
| 7 | InvitationExpiryJob、ReconcileJob 的多实例保护 | 未见 SKIP LOCKED，未读实现 |
| 8 | 子代理报告中的 ExecutionConfig 默认值、各供应商环境变量名、Trinity-RFT 硬件要求、Issue 编号 | 未逐条复核 |
| 9 | 手册较新版本对「Service 与 DAO 暴露接口、实现类 Impl 结尾」「类注释写创建者与日期」等条目的去留 | 只对照了 v1.2.0 转载原文 |
| 10 | 真实上游下的 B 形态：本 PoC 用本地假上游，未验证各厂商真实分块形态与内核官方模型类对重编码流的实际解析 | 用户裁定为限时 PoC，真实密钥联调不在本次范围 |

## 8. 来源

- 本仓：`uwork-server/pom.xml`；`src/main/java/com/uwork/server/**`（网关、审计、鉴权相关类）；`src/main/resources/db/**`；`src/test/**`；[software-design.md](../design/software-design/README.md) §2.6.1、§6；[architecture.md](../design/architecture.md) §7、§11；[phase-2-consumption-infra-2026-11.md](../plans/phase-2-consumption-infra-2026-11.md) P-1；[research-self-evolution-local-kb-2026-11.md](research-self-evolution-local-kb-2026-11.md)；`uwork-client/backend/uwork_kernel/spaces.py`、`tests/test_audit_payload.py`、`pyproject.toml`。
- agentscope-java v2.0.5 源码（github.com/agentscope-ai/agentscope-java，tag `5df96ea`）：`agentscope-core/…/model/{ChatUsage,ChatResponse,GenerateOptions,Model}.java`；`agentscope-extensions-model-openai/…/compat/{minimax/MiniMaxFormatter,glm/GLMFormatter}.java`；`agentscope-extensions-model-anthropic/**`；`agentscope-extensions-studio/**`；`agentscope-extensions-training/**`。
- 官方文档：https://java.agentscope.io/v2/zh/docs/building-blocks/model ；https://java.agentscope.io/v2/zh/integration/model/index （及各供应商子页）；https://java.agentscope.io/v2/zh/integration/ecosystem/studio 。
- Studio 服务端：https://github.com/agentscope-ai/agentscope-studio （Archive Notice 原文）。
- Maven Central：https://repo1.maven.org/maven2/io/agentscope/agentscope-core/ ；本地缓存 `agentscope-core-2.0.4-sources.jar`。

## 9. 版本与变更

- v1（2026-11-28）：首版，四问全部给出判定；F-7c（端侧审计上传器）为调研过程中的顺带发现。
- v2（2026-11-28）：按用户质疑重核。§3 新增与《阿里巴巴 Java 开发手册》的逐条对照，C-1 由「整体合理」改判为「选型成立、包结构不符合手册」；§4 补读 `OpenAIClient`、`OpenAIRequest`、各 DTO、`AnthropicChatModel.Builder`、`HttpTransport`，新增三种接入形态对照（§4.4），更正两处——Anthropic 的 thinking 可经 `additionalBodyParams` 透传（原写「无请求侧 thinking」）、静默删参只在供应商专线路由成立（原写为普遍现象），并明确 OpenAI 兼容路径可注入自定义传输。判定不变。
- v3（2026-11-28）：用户裁定包结构目标＝两级（限界上下文→手册分层），执行排在并行泳道合并后，计划见 [server-package-structure-2026-11.md](../plans/server-package-structure-2026-11.md)；agentscope-java 做限时 PoC（B 形态），§4.6 登记实测数据，§4.7 据数据收窄判定——请求侧与延迟两条论据收回，响应侧保真与依赖面成立。
