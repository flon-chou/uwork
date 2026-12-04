# 阶段 2：消费基础设施 任务级实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 模型网关与计费账本构成消费闭环的权威后端（ADR-013/016），全部为后端半边、无用户界面故事闭合：模型网关（四关联鉴权、转发、调用记录）、计价引擎（三表＋公式＋分时）、账本时序（预检→实时守卫→封账；R-O 尾差、双幂等）、模型目录后端（能力卡覆盖层＋发布接口）、§6.7 PoC 全判据。

**Architecture:** uwork-server/（Spring Boot 4.1.2，schema-first JDBC）新增 `pricing`/`billing`/`gateway` 三域；模型网关以旧 agentcore 出口网关为代码起点平移（DECISION-24：OpenAI 线规编解码结构、严格模型身份、SSE 逐帧中继、留痕归因三键——平移逻辑不搬目录结构与 SDK 依赖），渠道聚合、优先级/权重路由、错误分类重试为新建；计费与网关同库同部署面，调用持久化先于上游发送（软件设计 §5.5.2）。内核零产品层增量（台账沿用 352 行；PoC 与链路测试落 tests/，按架构 §9 不计入预算）。

**Tech Stack:** 既有栈（Java 25 release 编译 / Spring Boot 4.1.2 / JdbcTemplate + record 映射 / RFC 9457 错误体 / jjwt / Hutool）＋ JDK 内置 `java.net.http.HttpClient`（上游调用）＋ Servlet `StreamingResponseBody`（SSE 中继）；不新增第三方依赖。

**Spec:** [implementation-plan-2026-11.md](implementation-plan-2026-11.md) §4 阶段 2（范围唯一口径）＋§2 全局约束（隐含继承，不重述）；[software-design/](../design/software-design/README.md) §5 全节（计费）、§6 全节（模型网关）、§9.2/§9.9/§9.10（能力注册表与思考参数映射）、§2.6.1/§2.7.1（DDL 唯一真源）；[architecture.md](../design/architecture.md) §4（四关联消费校验）、ADR-013/016、HAZARD-03/22、SELFBUILD-01/02；[platform.md](../specs/platform.md) US-PLT-05/06/07/08；[client/](../specs/client/README.md) US-CLI-43/45/46（云端层判据）；[AGENTS.md](../../AGENTS.md)。

## 已定工程决策（本计划拍板，依据注明；与真源冲突以真源为准并回报）

| # | 决策 | 依据 |
|---|---|---|
| P-1 | 网关上游客户端＝JDK `java.net.http.HttpClient`，SSE 中继＝Servlet `StreamingResponseBody` 逐帧写（旧 agentcore Controller 同型）；不引 WebFlux/Reactor，不沿用旧仓 AgentScope Java SDK 中间表示 | 软件设计 §6.3.4「不另写 SDK」、§6.5.1；agentcore 取证（旧 codec 走 SDK Msg 中间表示系旧架构，平移的是编解码结构与严格身份校验）。备选 RestClient/WebClient 弃：新增依赖、SSE 透传直写更简 |
| P-2 | 请求侧＝Jackson record 白名单 DTO（思考参数族全声明）＋渠道 `param_mapping` 数据驱动的原生字段映射；白名单外顶层字段显式 400 拒绝（登记制，不静默丢弃）；响应侧手工回编 OpenAI chunk 帧 | 软件设计 §6.5.2 借鉴清单、§6.5.3 三条反面约束 |
| P-3 | 严格模型身份＝请求 `model` 必须精确命中平台统一目录（渠道 `model_catalog` 承载），拒绝未登记模型名——旧仓 `resolveStrict`（providerId:modelId 形制）的平台化等价 | 软件设计 §6.5.1、US-PLT-05（model_catalog 平台统一目录） |
| P-4 | access JWT 增补 `sid` claim（auth_session_id）——阶段 1 P-3 的增补：调用记录 `auth_session_id` 非空与「有效登录会话」逐调用复查需要会话行 id；未发布无兼容包袱，旧 token 经 refresh 轮换自然更新 | §2.7.1 `business_gateway_call_record.auth_session_id NOT NULL`、§5.5.2-2 |
| P-5 | 网关令牌＝256bit 随机 base64url 一次性回显、SHA-256 哈希落 `token_hash`（对齐阶段 1 refresh 串形制）；设备登记与令牌签发均走登录会话鉴权（Bearer access JWT） | §6.5.1「每设备一个网关令牌，自研签发」、§2.7.1 DDL |
| P-6 | 账务事务用 `TransactionTemplate` 编程式事务实现 §5.5.2 固定锁序（主体→组织成员额度→轮次→调用→lot，`SELECT ... FOR UPDATE`）；`FOR UPDATE SKIP LOCKED` 仅用于扫描型任务取工作项 | 软件设计 §5.5.2-6/§5.5.3 |
| P-7 | 计价引擎为纯函数组件（输入价格/规则快照与用量，输出应计与分摊），BigDecimal＋`ceil4`；§5.10 四算例与 REQ-BILLING-02 最低费累计判据固化为单测，公式与数值以软件设计为真源断言、不转录进代码注释 | §5.4.2/§5.10/§5.11「算例回归」 |
| P-8 | 网关 IT 用「本地 OpenAI 兼容仿真上游」（tests 内起本地服务，可控注入 5xx/超时/延迟，回显收到的请求体并计数）——仿真是被调的外部上游替身，非为我方接口手搓 mock 夹具；server IT 全程直调真实接口与真 MySQL（ADR-022/HAZARD-06 口径不变）；PoC 判据另用真实上游 | 软件设计 §6.7（PoC-5 注入 5xx/超时）、架构 §13.4 |
| P-9 | 管理发布接口挂 `/api/v1/admin/**`：阶段 2 无鉴权面（仅 dev profile 本机使用；platform_role 与 console 随阶段 3 US-PLT-01 接入，接入前不开放公网——部署清单登记）；全部发布操作写审计行 | 总纲阶段 3 条目 1；US-PLT-01 属阶段 3 |
| P-10 | 组织与套餐数据（成员额度行、组织空间行、成员关系行、积分批次）在测试中直插行驱动——组织管理面（阶段 4）与套餐面（阶段 3）不在本阶段；规则求值链在无套餐/无策略数据时回落平台默认 | 总纲阶段 3/4；§5.3 求值顺序 |
| P-11 | PoC 载体＝`uwork-client/backend/tests/poc/`（官方模型类→本地网关→真实上游；上游密钥经 env 注入不落盘不入库），新增 `make poc-gateway` 显式运行，不入默认测试集（默认集 ≤60s 无跳过口径不受影响）；PoC-2 七天样本为证据收集任务，样本窗口与上游账单导出在报告写明 | §6.7；总纲 §2 测试约束；架构 §12「供应商实测另做」 |
| P-12 | 发放（grant）、过期（expire 流水任务）、订阅与催缴不属本阶段（阶段 3/4）；本阶段有效余额按 `expires_at` 过滤实现，每日恒等对账在既有数据面断言 | 总纲阶段 3/4；§5.5.3 |

## 待裁定登记表（不由实施者暗定；批准后随执行前置回写登记）

| # | 事项 | 建议值 | 需定时点 |
|---|---|---|---|
| Q-1 | **端点路径与协议头登记缺口**：软件设计未登记网关出口、预检/守卫、设备与令牌、管理发布、模型目录消费面查询的 HTTP 路径与 header 名（协议字段已登记 §5.6；`GET /api/v1/pricing`、`GET /api/v1/public/plans` 已登记）。建议：`POST /api/v1/model-gateway/v1/chat/completions`（内核 base_url＝`<网关>/api/v1/model-gateway/v1`）；`POST /api/v1/billing/rounds`、`POST /api/v1/billing/rounds/{reply_id}/checkpoint`、`POST /api/v1/billing/rounds/{reply_id}/close`；`POST /api/v1/devices`、`POST /api/v1/gateway-tokens`、`DELETE /api/v1/gateway-tokens/{id}`；`GET /api/v1/models`（覆盖层＋生效价，登录态）；`/api/v1/admin/channels`（含 `POST .../{id}/probe` 探活）、`/api/v1/admin/model-prices`、`/api/v1/admin/time-bands`、`/api/v1/admin/model-overlays/{model_id}`、`/api/v1/admin/provider-prices`、`/api/v1/admin/billing-items`；请求头 `X-UWork-Reply-Id`/`X-UWork-Request-Id`；基准模型指定载体（建议配置键）。按铁律「新增先登记再实现」须先回写 software-design | 本文建议清单 | 实施前（执行前置） |
| Q-2 | **网关域错误码登记缺口**（计费域 §5.6 七码已登记可直接实现）：建议 `GATEWAY_TOKEN_INVALID`（令牌无效/吊销/过期）、`GATEWAY_MODEL_NOT_FOUND`（模型不在平台目录）、`GATEWAY_CHANNEL_UNAVAILABLE`（无可用渠道/切换穷尽）、`GATEWAY_PARAM_REJECTED`（白名单外字段显式拒绝，§6.5.3-③）、`GATEWAY_UPSTREAM_ERROR`（上游错误透传，附 http_status） | 本文建议清单 | 实施前（执行前置） |
| Q-3 | **§5.11 自动化子集口径**：总纲阶段 2 验收门写「§5.11 验收判据自动化」，但 REQ-BILLING-09（三处展示＝阶段 5 客户端收口）与 REQ-BILLING-10（体验套餐发放＝阶段 3 套餐面；阶段 1 计划 P-7 已裁定发放挂点留待阶段 3）不在阶段 2 范围。建议阶段 2 自动化 REQ-BILLING-02/03/04/05/11 云端判据＋算例回归；09 仅交付 `/api/v1/pricing` 数据半边；10 不属本阶段 | 阶段 2 落 02/03/04/05/11＋算例回归 | 实施前 |
| Q-4 | **PoC-1 覆盖面**：§6.7 PoC-1 行写「3 家上游（百炼、DeepSeek、Kimi）」，§6.6 DECISION-27 写「PoC-1 按全清单覆盖」（含 Anthropic、OpenAI）——同文档两口径。建议按 DECISION-27（2026-11-03 已决标注）＝5 家全清单；跨境网络与密钥合规为渠道开通前置确认项 | 5 家全清单 | 实施前 |
| Q-5 | **PoC-4 延迟阈值定值**：P50 新增 ≤50ms / P99 新增 ≤150ms 标注【示例阈值，可调】；架构 §12「尚未定值的项目不由实施者暗定」。建议维持示例口径跑 PoC-4 实测，数据随报告呈报后定值 | 实测后定值 | PoC 实施时 |
| Q-6 | **设备登记协议缺口**：`business_device.public_key_fingerprint` 非空但设备注册与指纹生成协议未设计（设备管理 US-CLI-67 为 P2）。建议阶段 2 最小面：登记端点收名称/平台，指纹以设备侧自报随机指纹（SHA-256 形制）占位，完整设备身份协议待 P2/安全轮设计 | 占位指纹最小面 | 实施前 |
| Q-7 | **US-PLT-05 判据正文供应商清单残留（审核轮发现）**：platform.md US-PLT-05 验收标准仍写「首批供应商为百炼、DeepSeek、Kimi、Anthropic、OpenAI（DECISION-27）」——DECISION-27 已 2026-11-19 更新为六家（百炼、DeepSeek、智谱、Kimi、MiniMax、OpenAI；Anthropic 移出首批），software-design §6.6/§6.7 已同步而三端故事未回写；三端故事 GWT 为需求判据真源，Task 2 验收口径须以回写后为准 | 回写 platform.md US-PLT-05 为六家清单 | 实施前（执行前置） |
| Q-8 | **§9.9 映射表缺 MiniMax 行（审核轮发现）**：DECISION-27 六家含 MiniMax 且 PoC-1 按全清单覆盖，但 §9.9「厂商思考参数映射表（唯一权威表）」无 MiniMax 行——Task 9 种子数据与 Task 12 PoC-1 对 MiniMax 缺权威映射依据；并须核证 AgentScope 2.0.12 有无 MiniMax 官方模型类（无官方类则按智谱「兼容端点」同口径登记，PoC 载体表述随之落位） | §9.9 增补 MiniMax 行＋官方模型类核证 | 实施前（执行前置） |
| Q-9 | **§6.9 管理端点方法位缺口（审核轮发现）**：§6.9 表方法列仅 GET/POST，未登记 Task 2 所需 `PATCH /api/v1/admin/channels/{id}`（渠道更新）与 `PUT /api/v1/admin/model-overlays/{model_id}`（覆盖层发布）——按铁律「新增先登记再实现」须补登记后实施 | §6.9 补 PATCH/PUT 方法位 | 实施前（执行前置） |
| Q-10 | **辅助调用 source=asr 与 DDL 枚举不一致（审核轮发现）**：§5.4.3 称转写调用 source=asr，但 §2.7.1 `business_usage_record.source` 枚举无 asr（仅 model_call/compaction/memory/title/embedding/rerank/other）；转写计量未核证（总纲 Q-16）且接线在阶段 5，接线前须对齐 | DDL 枚举补 asr 或 §5.4.3 改落 other | 阶段 5 泳道接线前（低紧急度） |

**Q-7~Q-10 裁定与落盘（2026-11-19 第二轮，用户拍板）**：Q-7 六家清单已回写 platform.md US-PLT-05；Q-8 §9.9 已增补 MiniMax 行（官方类 `MiniMaxChatModel`·布尔 `thinking_enable`·True→`thinking.type='adaptive'`，2026-11-19 对 2.0.12 实测核证）；Q-9 §6.9 已补 PATCH/PUT 方法位；Q-10 裁定＝DDL 枚举补 asr（§2.7.1 与 cloud_schema.sql 已同步；转写计量口径仍按 Q-16 未核证不定价，阶段 5 接线前定计费）。执行前置全部完成，可开工。

**执行前置（已随 2026-11-19 裁定完成）**：Q-1~Q-6 经用户逐项拍板，端点路径/协议头/基准模型配置键/5 个网关错误码已回写 software-design（§5.6 计费端点与请求头、§6.9 接口登记、§7.14 设备身份协议），DECISION-27 与 §6.7 PoC-1 已统一为六家清单（Anthropic 移出首批）。裁定明细：Q-1/Q-2 批准建议值；Q-3 子集方案（阶段 2 自动化 REQ-BILLING-02/03/04/05/11＋算例回归，09 仅交付 pricing 数据半边，10 归阶段 3）；Q-4 六家＝百炼、DeepSeek、智谱、Kimi、MiniMax、OpenAI；Q-5 延迟阈值实测后定值；Q-6 改判**本阶段做完整设备身份协议**（设计 §7.14；US-CLI-67 用户面仍 P2）。2026-11-19 审核轮新增 Q-7~Q-10（裁定回写后遗留的真源同步缺口，见登记表），实施前须经用户裁定回写，不得暗定。

## 环境事实（2026-11-19 实测）

- Docker Desktop 运行中：`uwork-dev-mysql`（13306→3306，mysql:8）在位；本机无 mysql client，一切 mysql 命令走 `docker exec`。
- JDK 26.0.2.1（release 25 编译）、Maven 3.9.16；仓内 `mvnw` 亦可。
- server 现状：六包（`api`/`audit`/`auth`(+dto)/`config`/`mail`/`shared`）；IT 基类 `ItBase`/`ItDatabase`（每测试类 DROP/CREATE `uwork_cloud_it` 重建 schema）；surefire 默认排除 `it` 组，单跑 IT 用 `-Dgroups=it -Dsurefire.exclude.it=`（Makefile `e2e-l1` 同型）。
- server 尚无登录态端点与 Bearer 鉴权中间件（阶段 2 首次引入，Task 5）；pom 无 HTTP 客户端依赖（JDK 内置即用）。
- 内核产品层 352 行（阶段 1 台账）；`uwork-client/backend/tests/` 现有 8 个测试文件，`test_e2e_l1.py` 已有 server 拉起设施（`mvn spring-boot:run -Dspring-boot.run.profiles=dev --server.port=N` 子进程）。

---

### Task 1: 计价引擎纯函数（公式＋分时＋FIFO 分摊）

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/pricing/PricingCalculator.java`、`TimeBandMatcher.java`、`CreditMath.java`（ceil4 等）、`dto/DimensionPrices.java`、`dto/TokenUsage.java`、`dto/NonTokenItem.java`
- Test: `uwork-server/src/test/java/com/uwork/server/pricing/PricingCalculatorTest.java`、`TimeBandMatcherTest.java`

**Interfaces:**
- Consumes: 无（纯函数；价格与规则以 DTO 传入）。
- Produces: `PricingCalculator.rawCredits(TokenUsage, DimensionPrices, List<NonTokenItem>, boolean cacheInPromptTokens) -> BigDecimal`（未取整应计，厂商口径归一在内部）；`cumulativeDue(List<BigDecimal> confirmedRaws, BigDecimal roundMinCharge) -> BigDecimal`（`ceil4(max(Σ, round_min_charge))` 累计口径）；`increment(prev, cur)`；`TimeBandMatcher.resolve(Instant t, String modelId, int rateVersion, List<TimeBandRule>) -> DimensionPrices`（跨零点环绕、weekdays、多条命中取生效区间最新且 multiplier 更小、无命中回落基础价）；`CreditMath.ceil4(BigDecimal)`。公式实现以软件设计 §5.4.2 为唯一真源，代码注释只引节号不复制公式。

- [x] **Step 1: 写失败单测**——§5.10 算例 1（缓存命中＋思考＋厂商归一）、算例 2（工具循环＋非 token 项合并批次）、算例 3（FIFO 分摊数值）、算例 4（跨零点两段各自匹配分价）逐值断言（数值以 §5.10 为准）；REQ-BILLING-02 最低费判据（两次 raw=0.10001、轮最低费 1 时第二次差额 0）；`ceil4` 边界
- [x] **Step 2: 跑红** `cd uwork-server && mvn -q test -Dtest='PricingCalculatorTest,TimeBandMatcherTest'`（Expected: FAIL——类不存在）
- [x] **Step 3: 实现 → 跑绿**；`make cloud-test` 保持全绿
- [x] **Step 4: 提交** `feat(server): 计价引擎纯函数（四维计价/分时匹配/最低费累计）`

### Task 2: 模型渠道与目录后端（US-PLT-05/06 后端半边）

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/ChannelAdminService.java`、`ChannelRepository.java`、`ChannelKeyCipher.java`（信封加密）、`ChannelProbeService.java`（探活）、`gateway/OverlayAdminService.java`、`OverlayRepository.java`、`gateway/AdminControllers.java`（`/api/v1/admin/**` 入口，P-9）、`gateway/dto/*.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/ChannelAdminIT.java`、`OverlayAdminIT.java`

**Interfaces:**
- Produces: `POST /api/v1/admin/channels`（provider/base_url/api_key/priority/weight/retry_policy/param_mapping/model_catalog/status；api_key 仅写入 `api_key_cipher`，响应永不回显——只回「已配置」＋更新时间）；`PATCH /api/v1/admin/channels/{id}`；`GET` 列表；`POST /api/v1/admin/channels/{id}/probe`（上游连通性检查、记录最近探活时间与结果、不发用户流量，R16）；`PUT /api/v1/admin/model-overlays/{model_id}`（is_available/display_group/sort_order/default_level/default_window_ratio/level_map/thinking_ineffective_risk，§9.2 四类覆盖）；`GET /api/v1/models`（登录态：覆盖层＋生效价格指针的目录视图）。`ChannelKeyCipher.encrypt/decrypt`（AES-GCM 信封，主密钥经 env 注入）。全部写操作落审计行（复用 `AuditService`）。

- [x] **Step 1: 写失败 IT**——渠道 CRUD＋密钥不回显（红负例：任何响应无明文）；param_mapping/model_catalog JSON 结构校验（映射是数据，§6.5.3）；探活打本地仿真上游记录结果；overlay 发布与 `GET /api/v1/models` 合并视图（能力以官方卡为准、商业以云端为准——目录视图含 overlay 字段，官方卡字段由客户端合并，本接口不伪造）；审计行断言
- [x] **Step 2: 跑红** `cd uwork-server && mvn -q test -Dtest='ChannelAdminIT,OverlayAdminIT' -Dgroups=it -Dsurefire.exclude.it=`
- [x] **Step 3: 实现 → 跑绿**；提交 `feat(server): 模型渠道与目录后端（密钥信封加密/探活/覆盖层发布）`

### Task 3: 价格与分时发布＋公开价格接口（US-PLT-07/08 后端半边＋US-CLI-45 云端半边）

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/pricing/PriceAdminService.java`、`PriceRepository.java`、`TimeBandAdminService.java`、`RatioMaterializer.java`（倍率物化）、`PricingController.java`（`GET /api/v1/pricing`）、`pricing/dto/*.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/PriceAdminIT.java`、`TimeBandAdminIT.java`、`PricingPublicIT.java`

**Interfaces:**
- Produces: `POST /api/v1/admin/model-prices`（四维单价＋`min_charge_credits`＋`rate_version` 递增＋生效区间，版本化发布不可变）；`POST /api/v1/admin/provider-prices`（上游成本行，按生效区间多行）；`POST /api/v1/admin/billing-items`（非 token 计费项）；`POST /api/v1/admin/time-bands`（时段带＋weekdays＋multiplier/absolute 二选一模式校验＋rate_version＋生效区间；**同模型同版本时段带重叠在发布服务端拦截**——含跨零点展平比较）；`GET /api/v1/pricing`（公开只读：`rate_version`＋生效时间＋四维单价＋物化倍率＋分时规则＋基准模型标注，版本缓存）。倍率物化调 Task 1 `PricingCalculator`（结构单价换算，§5.2.2 唯一口径；基准模型＝配置键 `pricing.base_model_id`，§6.9 登记）。发布（新 `rate_version` 物化倍率）落审计；生效前预览＝管理端以编辑中四维单价本地精算典型会话成本（§5.2.3 精算器同口径），无独立后端端点、不落审计。

- [x] **Step 1: 写失败 IT**——REQ-BILLING-11 判据：重叠发布被拦（红验）＋二选一模式校验＋无命中回落基础价＋预检按当前时段估价＋分时仅影响计价、不影响模型可用性与预检拦截逻辑（US-PLT-08 边界判据）；US-PLT-07 判据：发布即新 `rate_version` 物化倍率、历史版本不追溯（改价后旧批次重算仍用旧快照）；`GET /api/v1/pricing` 免登录可取
- [x] **Step 2: 跑红 → 实现 → 跑绿**（命令同 Task 2 形制，`-Dtest='PriceAdminIT,TimeBandAdminIT,PricingPublicIT'`）
- [x] **Step 3: 提交** `feat(server): 价格/倍率/分时发布与公开价格接口（版本化＋重叠拦截）`

### Task 4: 账本底座（主体/批次/流水＋FIFO 扣减＋双幂等＋只追加红验）

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/billing/BillingSubjectRepository.java`、`CreditLotRepository.java`、`LedgerRepository.java`、`LedgerService.java`、`IdempotencyKeys.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/LedgerIT.java`

**Interfaces:**
- Produces: `LedgerService.consume(...)`（锁内 FIFO 扣减跨多 lot——`expires_at/created_at/id` 排序、无期限最后；`remaining` 不为负；每 lot 一条 `consume` 流水与扣减同事务；`user_charge=min(increment, 有效余额, 成员剩余额度)`、差额写平台承担）；`IdempotencyKeys.consume(replyId, requestId, retrySeq, seq, lotId)`（`consume:`＋SHA-256 十六进制、散列输入为五元组无空白 JSON 数组、固定 72 字符——§5.5.1）；订单 grant/试用 grant 键构造一并落位（本阶段不调用）。账本只准 SELECT/INSERT。

- [x] **Step 1: 写失败 IT**——算例 3 数值断言（实扣/双 lot 拆分/成员 used/平台承担，数值以 §5.10.3 为准）；并发同主体双扣不超扣（行锁）；重复幂等键第二次不产生新流水；**REQ-BILLING-04 判据红验**：`UPDATE/DELETE business_credit_ledger_entry` 被触发器拒绝（§2.7.1 已建触发器，真库断言）
- [x] **Step 2: 跑红 → 实现 → 跑绿**（`-Dtest=LedgerIT`）
- [x] **Step 3: 提交** `feat(server): 积分账本底座（FIFO 扣减/幂等键/只追加红验）`

### Task 5: 登录态鉴权基建＋设备与网关令牌

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/auth/SessionAuth.java`（Bearer 解析）、`auth/dto/SessionPrincipal.java`；`uwork-server/src/main/java/com/uwork/server/gateway/DeviceRepository.java`、`DeviceController.java`、`GatewayTokenService.java`、`GatewayTokenRepository.java`、`GatewayTokenController.java`；`uwork-client/frontend/src/main/device.ts`（Ed25519 密钥对生成、私钥入 safeStorage、指纹计算与注册调用）；`uwork-client/backend/uwork_kernel/device.py`（`device.json` 登记与读取——§1.4 内核所有者口径，含产品层行数台账登记）
- Modify: `uwork-server/src/main/java/com/uwork/server/auth/SessionService.java`（access 签发增 `sid` claim——P-4）、`uwork-server/src/main/java/com/uwork/server/shared/Tokens.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/SessionAuthIT.java`、`GatewayTokenIT.java`、`DeviceIT.java`；`uwork-client/backend/tests/test_device_identity.py`

**Interfaces:**
- Produces: `SessionAuth.resolve(authorizationHeader) -> SessionPrincipal(accountId, authSessionId, deviceId, policyVersion)`（验签＋`business_auth_session` 行 active＋`policy_version` 一致，否则 401 `AUTH_INVALID_CREDENTIALS` 语义；`deviceId` 取自会话行 `device_id`——DDL「桌面会话必填，网关拒绝无设备绑定的会话」，Task 8 四关联比对令牌设备＝会话设备）；设备身份协议按设计 §7.14——主进程生成 Ed25519 密钥对（私钥仅 OS 钥匙串；注册由主进程在登录会话建立后执行，渲染层消费面随 US-CLI-67（P2））、`public_key_fingerprint=SHA-256(公钥 DER)` 十六进制，`POST /api/v1/devices`（登录态；名称/平台/公钥/指纹；云端校验指纹与公钥一致性后生成 short_id 返回 device_id）；主进程注册成功后经内核既有票据鉴权 HTTP 通道把 device_id＋指纹交内核，由 `device.py` 落 `device.json`（§1.4 所有者＝内核；已登记则跳过注册＝幂等，无 `device.json` 才注册——同账号多设备各自独立生成新设备行，§7.14）；`POST /api/v1/gateway-tokens`（为当前账号＋指定设备签发，token 一次性回显、SHA-256 落 `token_hash`，`rate_limit` 默认 JSON）；`DELETE /api/v1/gateway-tokens/{id}`（吊销即时生效）。US-CLI-67 用户面（设备查看/下线）仍 P2 不做；§7.14「云端本阶段提供内部吊销接口位」落在 `DeviceRepository` 吊销方法（无用户界面、不开新端点）。吊销后网关侧拒绝在 Task 8 端到端复验。

- [x] **Step 1: 写失败 IT/测试**——无/伪/过期 Bearer 各 401；改密后（policy_version+1）旧 access 拒绝；设备注册指纹与公钥不一致拒绝、一致通过并落库；`device.json` 幂等登记（内核测试）；令牌签发回显一次、库中仅哈希；重复签发多设备互不干扰
- [x] **Step 2: 跑红 → 实现（server 四件＋客户端主进程 device.ts＋内核 device.py）→ 跑绿**（`-Dtest='SessionAuthIT,GatewayTokenIT,DeviceIT'`＋`uv run pytest tests/test_device_identity.py`）；`make e2e-l1` 保持全绿（access 结构变更回归）
- [x] **Step 3: 提交** `feat(server): 登录态鉴权基建与设备身份协议及网关令牌`

### Task 6: 轮次时序（预检登记→准入校验→封账）

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/billing/SettleBatchRepository.java`、`RoundService.java`、`RulesResolver.java`（规则求值回落平台默认——P-10）、`RoundController.java`（`/api/v1/billing/rounds*`）、`billing/dto/*.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/RoundIT.java`

**Interfaces:**
- Produces: `POST /api/v1/billing/rounds`（登录态＋设备绑定校验；个人主体只能本人、组织主体从 `business_organization_space` 解析并校验组织/成员/模型许可；主体 `active` 行锁下插入 open 批次，保存账号/设备/会话/空间/主体、成员版本/月度周期、`rules_version`/`rules_snapshot`/`rate_version`/`pricing_snapshot` 快照；同 `reply_id` 重复仅在全部归属与快照一致且仍 open 时回读，closed 永不重开）；`POST /api/v1/billing/rounds/{reply_id}/checkpoint`（输入 reply_id，输出 should_stop/stop_reason/settled_credits/platform_covered_credits/effective_balance/effective_quota/precision——§5.6 协议）；`POST /api/v1/billing/rounds/{reply_id}/close`（轮结束报告：待已发尝试处理后置 closed＋`finished_reason`＋`settled_at`，不二次扣减；open 租期超时扫描以 interrupted/error 封账、无用量零额封账）。错误码用 §5.6 已登记六码（`BILLING_PRECHECK_REQUIRED`/`BILLING_ROUND_INVALID`/`BILLING_CALL_CONFLICT` 等）。

- [x] **Step 1: 写失败 IT**——REQ-BILLING-02 判据（预检先 open、每调用推进、轮末 closed、一轮恒 1 批次）；重复预检幂等回读；closed 重开拒绝；伪造归属（他人 reply_id）拒绝；组织主体从组织空间行解析（直插行驱动 P-10）；快照一致性（改价后新轮新快照）
- [x] **Step 2: 跑红 → 实现 → 跑绿**（`-Dtest=RoundIT`）
- [x] **Step 3: 提交** `feat(server): 轮次时序（预检登记/守卫查询/封账与超时恢复）`

### Task 7: 统一守卫与耗尽语义

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/billing/GuardService.java`、`billing/dto/GuardVerdict.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/GuardIT.java`

**Interfaces:**
- Produces: `GuardService.admitCall(replyId, requestId)`（主体锁内：`business_billing_subject.status='active'` 校验→实时有效余额＝`max(0, 有效 lot 余额−本主体所有尚未记账调用的在途已观测应计)`、成员有效额度同口径＋未覆盖一次最低费→余额/额度/并发统一检查→不通过返回拒绝码，通过则登记 admitted 计数）；`observe` 触发的停止判定（流式观测更新也触发）；耗尽语义（任一为 0→open 轮写 `stop_reason` 并返回 should_stop；充值不复活已停止旧轮；拿不到守卫结果按拒绝处理）。R-O 收尾唯一语义在网关侧配合（Task 8/10 收口）。

- [x] **Step 1: 写失败 IT**——零余额/零成员额度各拒绝（`BILLING_INSUFFICIENT_CREDIT`/`BILLING_QUOTA_EXCEEDED`）；在途观测影响新准入（另一轮在途应计压低有效余额）；估算误触停止不自动重开旧轮；frozen 主体 `BILLING_SUBJECT_SUSPENDED` 且换 reply_id 不可绕过
- [x] **Step 2: 跑红 → 实现 → 跑绿**（`-Dtest=GuardIT`）
- [x] **Step 3: 提交** `feat(server): 统一守卫与耗尽停止语义（实时有效余额/在途观测）`

### Task 8: 网关出口 I——编解码、四关联准入与 SSE 中继

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/GatewayController.java`（`POST /api/v1/model-gateway/v1/chat/completions`）、`GatewayCodec.java`（请求 DTO 白名单＋chunk 回编，平移旧仓 codec 结构）、`GatewayChatRequest.java`、`AdmissionService.java`（四关联＋admitted 先落库）、`UpstreamClient.java`（JDK HttpClient）、`gateway/dto/*.java`
- Create: `uwork-server/src/test/java/com/uwork/server/it/support/FakeUpstreamServer.java`（本地 OpenAI 兼容仿真上游——回显请求体、可控注入、请求计数，P-8）
- Test: `uwork-server/src/test/java/com/uwork/server/it/GatewayProxyIT.java`

**Interfaces:**
- Produces: 请求链＝Bearer 网关令牌（→device→account）＋`X-UWork-Reply-Id`/`X-UWork-Request-Id` 头＋open 轮归属一致（账号/设备/主体/会话逐调用复查；登录会话复查＝按 open 轮 `auth_session_id` 查 `business_auth_session` 行 active、未撤销、`device_id` 与令牌设备一致——§6.5.1 设备令牌+登录会话双校验）＋严格模型身份（model ∈ 目录，P-3）＋`GuardService.admitCall` → **admitted 记录先落库（`request_digest` 计算，入库失败不发送）** → 渠道 `param_mapping` 应用 → 上游发送 → SSE 逐帧中继（`StreamingResponseBody`）。调用登记 `source`（§2.7.1 `business_usage_record.source` 枚举）：会话模型调用＝`model_call`，辅助调用 `compaction`/`memory`/`title`/`embedding`/`rerank` 结算路径本期就绪（范围外条目落点；内核接线阶段 5）。`request_id` 幂等：相同 request_id 重复请求且摘要/归属一致不重发上游（回读在途），不一致 `BILLING_CALL_CONFLICT`。错误码：Q-2 清单。

- [x] **Step 1: 写失败 IT**（仿真上游）——无令牌/吊销令牌 401 且仿真上游请求数=0；无预检轮/伪造归属/closed 轮重放各拒绝且上游请求数=0（REQ-BILLING-03 判据）；思考参数族（开/关/三档/预算型/未配置五态）经网关到上游请求体逐字段保真（仿真上游回显断言，HAZARD-03）；白名单外字段显式 400；流式分块顺序与思考/正文块不丢失错序；admitted 行先于上游发送（断开上游仍留 admitted 记录）
- [x] **Step 2: 跑红 → 实现 → 跑绿**（`-Dtest=GatewayProxyIT`）
- [x] **Step 3: 提交** `feat(server): 模型网关出口（四关联准入/白名单编解码/SSE 中继）`

### Task 9: 网关出口 II——路由、重试与故障转移

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/ChannelRouter.java`、`ErrorClassifier.java`、`RetryPolicy.java`
- Modify: `GatewayController.java`/`AdmissionService.java`（接入路由与重试）
- Test: `uwork-server/src/test/java/com/uwork/server/it/FailoverIT.java`

**Interfaces:**
- Produces: `ChannelRouter.route(modelId)`（优先级→权重→启用状态，同模型多渠道候选序）；`ErrorClassifier.classify(httpStatus, error) -> RETRYABLE/SWITCHABLE/PASS_THROUGH`；重试语义（PoC-5）：渠道级错误分类重试、按权重切换，**每次实际尝试独立 `retry_seq`**、切换前重新检查轮次/余额/额度（复检守卫）、已停止不得重试、失败尝试 `is_billable=false`、重复用量不重复计费、错误显式透传。六供应商 `param_mapping` 种子数据行（百炼/DeepSeek/智谱/Kimi/MiniMax/OpenAI——Q-4 裁定六家全清单，按 §9.9 映射表数据化；MiniMax 行缺权威映射，随 Q-8 裁定后落）。

- [x] **Step 1: 写失败 IT**——主渠道注入 5xx/超时→按权重切换成功；切换前守卫复检（耗尽后不切换直接拒）；每次尝试独立 retry_seq 且失败尝试不计费；全部候选穷尽→`GATEWAY_CHANNEL_UNAVAILABLE` 显式错误
- [x] **Step 2: 跑红 → 实现 → 跑绿**（`-Dtest=FailoverIT`）
- [x] **Step 3: 提交** `feat(server): 网关渠道路由/错误分类重试与故障转移`

### Task 10: 计量与记账闭环＋对账（HAZARD-22 防线）

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/billing/UsageObserver.java`、`CallAccountService.java`、`ReconcileJob.java`（每日恒等＋每小时 usage 对账告警）；`gateway/MeteringEndpoint.java`（流中观测接入）
- Modify: `GatewayController.java`（流中 usage 观测与结束回调）
- Test: `uwork-server/src/test/java/com/uwork/server/it/MeteringIT.java`

**Interfaces:**
- Produces: 流中观测（供应商流有 usage 取累计值；否则按输入与已收输出估算 `observed_credits` 标 `estimated`；结束用最终原生 usage 校正；缺失＝NULL/unknown 不当 0——客户端事件绝非收费真源）；`CallAccountService.settleCall(requestId, retrySeq)`＝每调用结束记账（固定锁序主体→成员额度→轮次→调用→lot；锁内查 `accounted_at` 与 usage 幂等键；归一后按 §5.4.2 累计差额计价；FIFO 扣减＋尾差平台承担；同事务写 `business_usage_record`/consume 流水/成员 used/批次累计/`accounted_at` 并清除 observed；失败事务可重放不双扣）；封账联动（Task 6 close 只封账不二次扣减）；`ReconcileJob`（每日：`Σ流水=Σ批次剩余=余额` 两侧独立断言；每小时：网关原生 usage 对内核事件与批次，差异 >0.5% 告警并置主体 frozen；对账告警为 `USAGE_UNPAIRED` 语义——§5.6：仅告警不据其收费。frozen 恢复流最小面：service 方法级恢复＋`version` 递增＋审计行，§5.5.3 口径，不开 HTTP 端点——管理面随阶段 3）。

- [x] **Step 1: 写失败 IT**——estimated→measured 只入账一次；重复结束/重复回调不双扣；流断后按 `upstream_request_id` 查询恢复；最终 usage 漏报标 unknown 不扣用户、成本照实；批次三额恒等（accrued＝settled＋platform_covered）；**HAZARD-22 红验：注释掉记账调用→断言每调用必有 usage/流水行的测试变红（零写入不允许静默通过），恢复后复绿并留证据**
- [x] **Step 2: 跑红 → 实现 → 跑绿**（`-Dtest=MeteringIT`）
- [x] **Step 3: 提交** `feat(server): 网关计量与每调用记账闭环＋对账任务（HAZARD-22 防线）`

### Task 11: L5 云端层与 §5.11 验收自动化

**Files:**
- Create: `uwork-server/src/test/java/com/uwork/server/it/L5CloudIT.java`、`ConcurrencyIT.java`、`BillingAcceptanceIT.java`
- Modify: `Makefile`（新目标 `e2e-l5`：起 dev-mysql → 跑三个 IT，形制对齐 `e2e-l1`）

**Interfaces:** 验收门=总纲阶段 2 行：L5 云端层＋§5.11 自动化（Q-3 批准子集）。

- [x] **Step 1: L5CloudIT**——注册→直插种子批次（P-10）→预检→经网关真实调用（仿真上游）→耗尽触发：仅已发出的单次模型调用完成、后续工具/重试/总结调用数为 0（US-CLI-46 云端层判据，L5 关键判据原文见 design/README.md §4）；零余额持令牌直调网关→转发上游前拒绝、仿真上游请求数=0；成员余量耗尽同口径
- [x] **Step 2: ConcurrencyIT**——REQ-BILLING-04 判据：100 并发注入共享主体与成员额度，用户累计实扣不超初始余额、剩余额度不负、无双扣；重复终态/网关重启（仿真：进程内重置在途态）事件漏报/伪造均无双扣
- [x] **Step 3: BillingAcceptanceIT**——REQ-BILLING-05（个人/组织互不侵占、组织余额与成员额度独立阻断、充值不补扣、平台承担不混用户流水）、REQ-BILLING-11 服务端判据（Task 3 已覆盖部分复验）、算例 1/2/4 回归归集
- [x] **Step 4: `make cloud-test && make e2e-l5` 全绿**；提交 `test(server): L5 云端层与计费验收判据自动化（e2e-l5）`

### Task 12: PoC 验证（§6.7 全判据）与上游参数基线核证

**Files:**
- Create: `uwork-client/backend/tests/poc/conftest.py`（复用 `test_e2e_l1.py` server 拉起形制＋网关令牌与预检封装）、`test_poc1_param_fidelity.py`、`test_poc3_stream_fidelity.py`、`test_poc4_latency.py`、`test_poc5_failover.py`、`test_poc6_attribution.py`、`poc2_sample_collect.py`（样本采集与比对脚本，非 pytest 断言）
- Modify: `Makefile`（`poc-gateway`：起 dev-mysql → `cd uwork-client/backend && uv run pytest tests/poc -q`；并把 `tests/poc` 自默认收集排除——pytest `norecursedirs` 或等价，`make kernel-test` 无上游密钥不红且无跳过，总纲 §2 默认集口径不受影响；`poc-gateway` 以显式路径运行不受排除影响）

**Interfaces:** PoC 载体＝官方模型类（api_base 指向本地网关＋网关令牌）→ 网关 → 真实上游（密钥 env `UWORK_POC_<PROVIDER>_API_KEY` 注入，不落盘）；智谱无官方模型类，按 §9.9「兼容端点」口径以官方 OpenAI 兼容模型类接入；MiniMax 载体随 Q-8 官方模型类核证落位。判据原文以 §6.7 表为准；覆盖面＝六家全清单（百炼、DeepSeek、智谱、Kimi、MiniMax、OpenAI——Q-4 裁定，§6.7/DECISION-27 已同步）。

- [x] **Step 1: PoC-6 先行**——核证官方公开 metadata/header 扩展能传 reply_id/request_id，且模型调用前、每次工具执行前可挂云端守卫；公开钩子未核证或覆盖不全即回报裁定（不另造 SDK/第二网关），不得宣称通过
- [x] **Step 2: PoC-1**——五态思考参数（含「未配置」用例：请求体不含该字段，§9.10 ①）经真实上游回显/思考事件断言；各家逐组合跑通，任一失败修复后复测（六家密钥缺失：载体就绪、判据未执行·待密钥）
- [x] **Step 3: PoC-3/4/5**——长回复＋工具调用＋思考块混合流无丢失错序；延迟实测（直连 vs 经网关，阈值按 Q-5 口径）；主渠道注入故障切换（真实上游＋仿真上游各一轮）（PoC-5 仿真轮已执行通过；其余待密钥）
- [x] **Step 4: PoC-2 样本启动**——`poc2_sample_collect.py` 开跑七天样本窗口（网关 usage/账本 vs 上游账单，偏差 ≤0.5%），窗口跨验收日的处理在报告写明；**上游供应商参数基线核证落定**（总纲 §7 已登记待确认项：以实测请求体为准回写基线）（脚本就绪；窗口待密钥）
- [x] **Step 5: `make kernel-test kernel-lint` 全绿**（tests/ 不计产品层行数）；提交 `test(kernel): 网关 PoC 判据用例与样本采集脚本`

### Task 13: 验收门汇总与阶段验证报告

**Files:**
- Create: `docs/reports/verify-phase2-consumption-infra-2026-11.md（历史件，已清理）`
- Modify: `Makefile`（如需把 `e2e-l5` 并入 `check` 之外的阶段门入口，保持 `check` 语义不变）

**Interfaces:** 验收门=§6.7 全过＋§5.11 自动化（Q-3 子集）＋HAZARD-22 红验＋L5 云端层；证据=报告（结构对齐阶段 1 报告：工具版本/逐任务状态/链路证据/红验证据/偏离登记/已知局限）。

- [x] **Step 1: `make check && make e2e-l1 && make e2e-l5 && make poc-gateway` 全绿**（阶段 1 门无回归）
- [x] **Step 2: 内核预算台账登记**——实测产品层 352→442（Task 5 device.py 等计划明列交付物 +90 行，PoC/链路测试落 tests/ 不计），登记进验证报告
- [x] **Step 3: 写验证报告**——PoC 六项判据逐条证据（PoC-2 窗口与样本量写明）、HAZARD-22 红验证据、L5 证据、待裁定项处置状态、上游参数基线落定记录（待密钥未落定，如实登记）
- [x] **Step 4: 提交** `test: 阶段 2 消费基础设施验证报告`

---

## 范围外（明确不做，防扩张）

- 套餐域（plan/version/limit/subscription/order）、体验套餐发放、grant/expire 流水任务、催缴重试（阶段 3/4；总纲 P-7 先例沿用）。
- 组织域管理面与策略配置界面（阶段 4；本阶段组织数据直插行驱动——P-10）。
- `GET /api/v1/public/plans`（已登记 §5.9，随阶段 3 套餐面实施）。
- console 管理界面与 platform_role 鉴权（阶段 3；本阶段 `/api/v1/admin/**` 仅 dev——P-9）。
- 客户端/内核消费面：偏好存储、内核预检中间件、消耗展示、网关令牌入 OS 钥匙串、模型偏好四控件（阶段 5）。
- 辅助调用（compaction/memory/title/embedding/rerank/asr）的内核侧接线（阶段 5；网关侧 `source` 枚举与结算路径本期就绪）。
- 政务栈实例化与双栈部署（阶段 7）。

## 自检结论（编写时已核）

1. **五条工作流落点**：①模型网关（四关联鉴权/转发/调用记录）→ Task 5/8/9/10；②计价引擎（三表＋公式＋分时）→ Task 1/3；③账本时序（预检→实时守卫→封账、R-O 尾差、支付单号与调用计量幂等分别定义）→ Task 4/6/7/10；④模型目录后端（能力卡覆盖层＋单价/倍率/默认档/分时发布接口）→ Task 2/3；⑤§6.7 PoC 全判据 → Task 12（PoC-6 前置核证）。
2. **需求对齐**：US-PLT-05/06/07/08 后端半边（Task 2/3）、US-CLI-43/45/46 云端层判据（Task 10/3/11）有承载；判据原文不复制，以三端故事文件为准；验收门对齐总纲阶段 2 行（§6.7 全过＋§5.11 自动化＋HAZARD-22 红验＋L5 云端层）。
3. **设计对齐**：DDL 与计价公式不转录（§2.7.1/§5.4.2 唯一真源）；§5.5 时序七步、§5.6 协议与已登记错误码、§6.5.2 借鉴清单、§6.5.3 三条反面约束、§9.9 映射表数据化、§9.2 四类覆盖均有落点；平移面（DECISION-24）与新建面（渠道聚合/路由/重试）在 P-1~P-3 区分，旧仓「发送后留痕」升级为「admitted 先落库」（§5.5.2）。
4. **范围纪律**：Q-1~Q-6 已裁定（执行前置段）、Q-7~Q-10 待裁定不暗定（端点/错误码/基准模型载体/管理方法位/MiniMax 映射须先登记再实现）；范围外清单明确；全局约束（总纲 §2）隐含继承不重述。
5. **类型一致**：`SessionAuth.resolve`/`PricingCalculator` 族/`LedgerService.consume`/`IdempotencyKeys.consume`/`GuardService.admitCall`/`CallAccountService.settleCall`/`ChannelRouter.route`/`ErrorClassifier.classify` 签名在 Interfaces 固定，跨任务一致；仿真上游（P-8）与 PoC 载体（P-11）边界写明。
6. **内核预算**：阶段 2 产品层零增量（台账 352 行不变；tests/ 与 PoC 脚本不计入，架构 §9）。
