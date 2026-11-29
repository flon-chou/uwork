# uwork-server 包结构整改实施计划（两级：限界上下文→手册分层）

> 日期=2026-11-28｜类型=实施计划｜状态=**已批准并执行中（2026-11-29 用户批准，以闲时任务执行；执行分支 feat/server-package-structure-2026-11，完成后留待用户复核再合并）**。
> 依据：[调研报告](../reports/research-cloud-architecture-agentscope-java-2026-11.md) §3.3（与《阿里巴巴 Java 开发手册》的逐条对照）、§3.4 F-2、F-3、F-5。
> 执行时点：**自定义模型整改的并行泳道全部合并 main 之后**。包移动会产生大面积 diff，与在途分支必然冲突。
> 执行方式：Qoder 新会话，按上下文串行推进（包移动互相牵连，不并行）。

**Goal:** 让 uwork-server 的包结构符合手册「应用分层」参考模型：顶层是限界上下文，上下文内按 controller、service、dao、model 分层；消除包级环与杂物箱；用 ArchUnit 把边界变成机械护栏。不改任何行为、不改接口、不改表。

**Tech Stack:** Java 25、Spring Boot 4.1、Maven、JUnit 5、ArchUnit（新增，test scope）。

## 1. 目标结构

```
com.uwork.server
├── UworkServerApplication
├── common/          错误体、ID、时钟、令牌、口令哈希、密钥加密、SessionResolver 接口
├── config/          Web 配置、安全 Bean、生产密钥种子守卫、消费面拦截器（随 F-1）
├── identity/        账号、登录会话、登录配置、运营账号、组织与成员邀请、设备与网关令牌
├── commerce/        套餐、定价、账本与轮次、订单与订阅、支付、对账
├── modelgateway/    渠道、模型适配、准入路由、上游中继、计量
├── catalog/         能力与制品、专家
└── platform/        审计、诊断、邮件、模型失效聚合
```

- 上下文内分层包：`controller`、`service`、`dao`、`model`；对第三方平台的封装放 `manager`（手册 Manager 层语义，只在有第三方封装的上下文出现：支付的渠道实现、网关的上游 HTTP、邮件发送）。
- 文件数超过 30 的上下文（identity、commerce、modelgateway）允许在上下文与分层之间加一层子域名，子域名沿用现有包名（如 `commerce/pricing`、`modelgateway/relay`），避免再造一套名字。
- `common` 与 `config` 不依赖任何业务上下文；上下文之间只允许单向依赖，禁止环。
- 基础包命名为 `common`：国内按手册落地的工程惯例把统一错误体、工具与倒置接口放在 common；`shared` 在 Java 语境里容易被理解为并发共享或多模块间共享的构件，语义不如 `common` 直白。`config` 单列，只放 Spring 装配，不放库代码。

## 2. 映射规则

| 现位置 | 去向 | 说明 |
|---|---|---|
| `api/{ApiError,ApiException,GlobalExceptionHandler}`、`common/*` | `common/` | 原样 |
| `api/HealthController` | `common/controller/` | |
| `gateway/ChannelKeyCipher` | `common/` | mail 也用它，属于横切能力 |
| `auth.SessionAuth`、`auth.dto.SessionPrincipal` | `identity` 内实现；`common` 新增 `SessionResolver` 接口 | 其他上下文只依赖接口，消掉 auth↔audit 环 |
| `admin/{AdminAuditWriter,AdminContext}` | `platform/audit/`，更名 `OperatorAuditWriter`、`OperatorContext` | 按职责命名，不再挂在「admin」下 |
| `admin/{AdminAccount*,AdminPassword*,OrganizationAdmin*}` | `identity/` | 运营账号与组织管理回到身份上下文 |
| `admin/{OrgMigrationController,OrgMigrationService}` | `identity/organization/` | 迁移工具属于组织域 |
| `admin/ModelIneffectivenessAdminController` | `platform/diagnostics/` | 数据归属是诊断域 |
| `auth/*`、`organization/*` | `identity/` | 子域：account、organization |
| `gateway/{Device*,GatewayToken*}` | `identity/` | 子域 device |
| `gateway` 其余 | `modelgateway/` | 子域：channel、adapter、relay |
| `pricing/*`、`billing/*`、`plan/*`、`payment/*` | `commerce/` | 子域沿用原名；`payment/*Channel` 归 `commerce/payment/manager` |
| `catalog/*`、`expert/*` | `catalog/` | |
| `audit/*`、`diagnostics/*`、`mail/*`、`config/*` | `platform/`（`config/*` 留在 `config/`） | 邮件发送归 `platform/mail/manager` |
| 各仓库内嵌 `*Row` 记录 | 提为所在上下文 `model` 包的顶层 `*DO` | 落实手册领域模型命名；共 24 个 |
| 根包 `RecoveryProbeAccessor` | `common/` | 测试探针 |

`*Request`、`*Response`、`*View` 记录随所在类进入 `model` 包，命名暂不改（见 §6 Q-1）。

## 3. 护栏

- 新增测试依赖 `com.tngtech.archunit:archunit-junit5`（test scope），版本随首次引入时最新稳定版钉死。
- 规则一：上下文切片无环。规则二：分层方向——controller 不被任何层访问，service 只被 controller 访问，dao 只被 service 与 manager 访问。规则三：`common` 与 `config` 不依赖业务上下文。规则四：类名后缀与所在层一致（controller 包内类以 Controller 结尾，dao 包内类以 DO 或 Repository 结尾）。
- 规则先以 `FreezingArchRule` 冻结现状违规，随移动逐上下文解冻；全部解冻后改为普通规则，纳入 `make cloud-test`。
- `architecture.md` §13.6 护栏清单登记一条「服务端包边界（ArchUnit）」。

## 4. 任务

| # | 任务 | 产出 | 验收 |
|---|---|---|---|
| T0 | 等泳道合并，确认基线 | 无 | `git branch --no-merged main` 为空；基线逐门单跑取证（口径见 §7.1） |
| T1 | ArchUnit 落地并冻结现状 | `ArchitectureRulesTest` | ✅ 测试通过，冻结清单即现状违规清单 |
| T2 | 抽取 common、config | `SessionResolver` 接口、`OperatorAuditWriter`、`OperatorContext`、`ChannelKeyCipher` 归位 | ✅ 编译通过，全量集成测试相对基线无新增失败 |
| T3 | 逐上下文移动：identity → commerce → modelgateway → catalog → platform | 每上下文一次提交 | ✅ 每步 `make cloud-test`＋全量 `it` 组＋`make guardrails`；`git log --follow` 抽样确认纯移动 |
| T4 | `*Row` → `*DO` | 25 个 DO（口径见 §7.3） | ✅ 编译与测试绿 |
| T5 | 解冻 ArchUnit 并纳入门禁 | 规则无白名单 | ✅ 七条规则无冻结项，纳入 `make cloud-test` |
| T6 | 文档回写 | AGENTS.md uwork-server 节增一行包结构约定（需用户确认后改，登记待办）；architecture §13.6 登记 | ✅ `make guardrails` 绿 |

## 5. 风险

| 风险 | 对策 |
|---|---|
| 与在途分支冲突 | T0 硬门：泳道未合并不开工 |
| 包私有类与同包测试（如 `ChannelUpstreamRequest`） | 主类与测试同批移动；T3 每步跑全量集成测试 |
| Spring 组件扫描与代理 | 只改包名不改注解，启动即验证 |
| 移动中夹带改名或改逻辑 | T3 用 `git log --follow` 抽样，diff 只允许 package 与 import 行 |

## 6. 待裁定

| 编号 | 议题 | 建议 |
|---|---|---|
| Q-1 | `*Request`、`*Response`、`*View` 是否批量改为 `*DTO`、`*VO` | 不批量改，随触碰收敛；手册该条为参考级 |
| Q-2 | 手册「类、属性、方法注释必须用 Javadoc」是否强制 | 不引入检查；仓库现行注释极简，若要改请单独裁定 |
| Q-3 | 大上下文允许一层子域 | 允许，子域名沿用现有包名 |

## 7. 执行审核记录（执行轮新增，边执行边回写）

### 7.1 T0 前置门与基线取证（2026-11-29）

- 前置硬门：`git branch --no-merged main` 输出为空（退出码 0），main=2efdae0（≥41f0837），开工。
- 执行分支 `feat/server-package-structure-2026-11` 建于工作树 `.worktrees/server-package-structure`；不碰主区、不推送、不合 main。
- 验收口径变更留痕：本计划 §4 T0 验收原文为「`make check` 绿」；执行轮按用户批准口径改为「基线相对比较」——main 现状即有基线红（kernel-test 既有失败、full-it 恰 3 失败），故各门改前改后逐项单跑记录真实退出码与失败集合，通过判据＝失败集合只减不增，本任务引入的红必须修到与基线同形。

**改前基线（工作树内逐项单跑，真实退出码）：**

| 门 | 退出码 | 失败集合 |
|---|---|---|
| make guardrails | 0 | — |
| make paths-check | 0 | — |
| make kernel-lint | 0 | — |
| make kernel-budget | 0 | — |
| make kernel-test | 2 | 4 ERROR＝test_sentinel 四项（LocalSchemaError business_space 缺 color/icon）；6 FAILED＝test_e2e_l1b 一项、test_e2e_l5_client 两项、test_official_skeleton 一项、test_runtime_auth 两项（与 2026-11-29 既有基线红记载一致） |
| make client-check | 0 | — |
| make console-check | 0 | — |
| make cloud-test | 0 | — |
| make full-it | 2 | 恰 3 失败＝OpsConsoleFlowIT.acceptanceFlowFromCleanDatabase（迁移链计数 8≠6）、DualProductLineIT.noUnregisteredOrPushEndpoints（BYOK 四端点未登记）、CloudSchemaIT.startupMigrationBuildsAllTables；其余 529 例中 DeviceIT 本轮未触发偶发（既有：Ed25519 随机＋指纹末字符篡改约 1/16 恒过，复跑即绿） |

九门改前取证完毕；此后每个 T 步骤跑门只与上表比对，只允许失败集合缩小或持平。

### 7.2 执行过程（逐任务回写）

- **T1（提交 1ad5e7c）**：pom 新增 archunit-junit5:1.4.2（test scope，本地镜像最新稳定版钉死）；`ArchitectureRulesTest` 落七条规则（切片无环＋分层三向＋common/config 不依赖上下文＋controller/dao 命名），全部经 `FreezingArchRule` 冻结，快照 `archunit_store/` 入库。落地差异两条：① 1.4.x 起 `FreezingArchRule` 移至 `library.freeze` 子包；② 包匹配全部锚定 `com.uwork.server`——裸模式（`..dao..`、`..service..`）会撞第三方包（org.springframework.dao、com.wechat.pay.java.service）产生假违规，首版快照已作废重建。规则四现状空跑放行（allowEmptyShould）。验收：ArchUnit 七条常态跑绿，环违规冻结 8049 条类级边。
- **T2**：api/{ApiError,ApiException,GlobalExceptionHandler}→common/、HealthController→common/controller/、shared/* 四件→common/、gateway/ChannelKeyCipher→common/、根包 RecoveryProbeAccessor→common/；admin/{AdminAuditWriter,AdminContext}→platform/audit/ 并更名 OperatorAuditWriter/OperatorContext（全仓 32 文件随改）；common 新增 `SessionResolver` 接口，auth.SessionAuth 实现之，22 个消费类改依赖接口——auth↔audit 环消。测试侧 api/shared 包测试同批移 common。落地差异四条：① `SessionPrincipal` 入 common（计划写 identity 内实现——但接口签名在 common，主体留 identity 会让 common 反向依赖业务包、违反规则三）；② 会话域常量 CHANNEL_USER/CHANNEL_ADMIN 随主体挪 SessionPrincipal（原挂 auth.SessionService，同理不可反向依赖）；③ audit/diagnostics 两 ingestion 控制器原直用 gateway.DeviceRepository（dao），新增 gateway.DeviceService 门面 `requireActiveDeviceOwnedBy`（返回 void、异常语义不变）收敛；④ gateway/{Device*,GatewayToken*} 九文件提前于本步移入 identity/device（计划排 T3）——DeviceService 若留 gateway 包，audit→gateway 边仍构成 audit↔gateway 环，提前移入使 audit/diagnostics→identity 单向。冻结快照随签名变化重录一次（环冻结边 8049→965 行）。剩余环 audit↔auth（auth 五服务引 AuditService）与 billing↔gateway（RoundService↔计量入账）属现状环，T3 对应上下文批处理。
- **T3 批 1 identity（5ca42e9）**：auth 22 类＋dto 8＋admin 五类（AdminAccount*/AdminPassword*/AdminAuthInterceptor）→ identity/account/{controller,service,dao,dto}；organization 12 类＋admin 三类（OrganizationAdminController、OrgMigration*）→ identity/organization/{controller,service}；device 子域补分层。机制调整三件：① 运营鉴权拦截器改自注册（implements WebMvcConfigurer），config.AdminWebConfig 删除——config 不依赖业务上下文（规则三），ADMIN_LOGIN_PATH 常量随拦截器；② 拦截器的 dao 直用改经 AdminAccountService.hasOperatorRole 门面（语义与原 findPlatformRole 比对严格一致，只看角色）；③ DeviceController 的 dao 直用收敛进 DeviceService（注册流程入库，含幂等回读/吊销不复活/会话绑定）＋DeviceRow 提前 DO 化（identity/device/model/DeviceDO）。
- **T3 批 2 commerce（d71c695＋docs 修复）**：pricing/billing/plan/payment 四子域分层归位；payment/*Channel 四类归 payment/manager（手册 Manager 层）；RoundService 的 ModelAdapterService.requireReady 直用改 `commerce/model/ModelReadiness` 端口（ModelAdapterService implements），billing↔gateway 环消。同批测试目录对齐分层包。历史报告 audit-phase5-client-core 的两处源码链接随移动更新（GUARDRAIL-12）。
- **T3 批 3 modelgateway（73ec946）**：gateway 余量按 channel/adapter/relay 三子域分层（relay/manager＝SafeUpstreamHttp/SafeDns/RetryPolicy/Backoff/UpstreamClient 上游 HTTP 封装族）；跨子域原先包私有的类/成员放宽 public（包边界变化的必要伴随）；AdminControllers 更名 AdminChannelController（运营渠道端点，原名复数不符规则四）。
- **T3 批 4 catalog**：catalog＋expert 合并归位 {controller,service,dao,dto}；ExpertImportController 的死注入 ExpertRepository 删除、CapabilityRepository 直用改 CapabilityAdminService.listPublishedCapabilityIds 门面。
- **T3 批 5 platform（b0f2f23）**：audit/diagnostics/mail 归位（mail 的发送封装归 platform/mail/manager）；三重端口倒置断尽上下文环：① common.AuditPort（写审计＋登录尝试计数＋operator 审计三件并入）——identity 12 个 service 与 commerce/modelgateway 消费面全部改依赖端口，AuditService 实现，OperatorAuditWriter 并入删除；② commerce/model/ModelReadiness（批 2）；③ common.DevicePort（ingestion 设备归属校验）。OrganizationProvisioning/OrganizationSeatGuard 实现 commerce 侧端口（OrganizationProvisioningPort/OrganizationSeatGuardPort），identity→commerce 单向保留。diagnostics 词表常量挪 DiagnosticsQueryService（service 不读 controller）。
- **T4＋T5（2c3d7b0＋修复轮）**：内嵌 Row 提为顶层 DO 共 25 个（含 VersionRow 同名歧义两处按域前缀区分、泛名按表语义命名）；controller→dao 直用全部收敛（catalog 三 controller 经 AdminService 只读门面、AdminModelController/ModelsController 经新建 PriceQueryService、ByokGatewayController 经新建 ByokCallService——用量归一化上移 service 层、dao 的 finish 改 finishNormalized 收已归一化用量，Call/Prior 内嵌记录提为 ByokCallDO/ByokCallPriorDO）；CatalogEntry 形状校验挪 model 层（ChannelJson 委托）；解冻后暴露的 PricingController/PublicPlansController/PricingAnnounceConfig（挪 service 层）dao 直用补齐。ArchUnit 七条规则摘除 FreezingArchRule 成普通规则（无冻结项、无白名单），archunit_store 移除，纳入 make cloud-test。
- **执行轮回归修复（端口合并引发，3 件）**：① AuditService.denied 经接口自调用绕过事务代理使 REQUIRES_NEW 失效→denied 留痕随业务事务回滚（AdminPasswordIT/AuthConfigAdminIT 暴露）——自注入代理（@Lazy self）转发恢复独立提交语义；② 设备校验门面统一抛 IllegalArgumentException 覆盖了 diagnostics 原有的 ApiException(DIAGNOSTIC_EVENT_INVALID) 形状（ModelIneffectivenessIT 暴露）——DevicePort 增设纯判定 isActiveOwnedBy，诊断侧自行抛域异常，审计侧保持原形状；③ AuditIT 读 AuditService 源码路径随移动更新。三件均为行为等价性修复，有对应失败 IT 复跑转绿证据。

### 7.3 §1～§3 落地差异与 Q-1/Q-2/Q-3 处置

**Q-1（`*Request/*Response/*View` 是否批量改 DTO/VO）**：按计划建议执行——不批量改，随触碰收敛；dto 子包名保持 `dto`。
**Q-2（Javadoc 强制）**：按计划建议执行——不引入检查，注释风格保持仓库现状（中文极简）。
**Q-3（大上下文一层子域）**：允许并已落地——identity（account/organization/device）、commerce（pricing/billing/plan/payment）、modelgateway（channel/adapter/relay）三层子域沿用现有包名；catalog/platform 未超阈值不设子域，子域内再分层。

**§1～§3 结构落地差异（相对计划文本）**：

1. `SessionPrincipal`、会话域常量入 common（计划写 identity 内）——接口签名在 common 所致（见 §7.2 T2）。
2. `common.AuditPort`、`common.DevicePort`、`commerce/model/ModelReadiness`、`commerce/model/OrganizationProvisioningPort/OrganizationSeatGuardPort` 五个端口接口为消环新增（计划 §2 映射未列，调研 F-2「环自然消失」在高耦合对上需倒置才成立）。
3. `config.AdminWebConfig` 删除，拦截器自注册（规则三 config 不依赖业务上下文的机制解）。
4. `admin.AdminAuthInterceptor` 归 identity/account/controller（计划未列）；`AdminControllers` 更名 AdminChannelController（规则四类名）。
5. gateway 的上游 HTTP 封装族（SafeUpstreamHttp/SafeDns/RetryPolicy/Backoff/UpstreamClient）归 modelgateway/relay/manager，邮件发送归 platform/mail/manager，支付渠道归 commerce/payment/manager——与计划 §1 manager 语义一致。
6. 规则二 c「service 只被 controller 访问」落为「service 只被 controller/service/manager 访问」（同层协作放行）——字面一刀切会冻结出全量 service 互调假违规、无法清零；分层方向核心（dao 不依赖 service、controller 不被访问）保持字面。应用入口类 UworkServerApplication 按类名结构性豁免（根包启动装配非分层组件）。
7. 规则四按顶层类约束（内嵌类型随外部类命名），HandlerInterceptor 按 Web 组件接口结构性豁免。
8. ArchUnit 包匹配全部锚定 `com.uwork.server`（裸 `..dao..` 等会撞第三方包）；FreezingArchRule 于 T5 全解冻后摘除，archunit_store 移除。
9. *Row→*DO 计划口径 24 个，实际提出 25 个（调研与计划统计后新增 SettleBatchRepository.BatchRow 等两处、DeviceRow 已在 T3 批 1 提前提出），全部落各上下文 model 包；VersionRow 两处同名按域前缀区分（CapabilityVersionDO/ExpertVersionDO）。
10. 会话迁移相关历史包（organization 等）随移动保持行为不变；DiagnosticsIngestionController 与 AuditIngestionController 的设备校验经 DevicePort 共用，异常形状按各自域保留（审计＝IllegalArgumentException，诊断＝ApiException(DIAGNOSTIC_EVENT_INVALID)）。

**待办（移交用户）**：AGENTS.md uwork-server 节增一行包结构约定（计划原文注明需用户确认后改，本执行轮不改 AGENTS.md）。
