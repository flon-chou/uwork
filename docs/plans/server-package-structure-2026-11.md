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
| T0 | 等泳道合并，确认基线 | 无 | `make check` 绿 |
| T1 | ArchUnit 落地并冻结现状 | `ArchitectureRulesTest` | 测试通过，冻结清单即现状违规清单 |
| T2 | 抽取 common、config | `SessionResolver` 接口、`OperatorAuditWriter`、`OperatorContext`、`ChannelKeyCipher` 归位 | 编译通过，全量集成测试绿 |
| T3 | 逐上下文移动：identity → commerce → modelgateway → catalog → platform | 每上下文一次提交 | 每步 `make cloud-test`＋全量 `it` 组＋`make guardrails` 绿；`git log --follow` 抽样确认只移动不改内容 |
| T4 | `*Row` → `*DO` | 24 个 DO | 编译与测试绿 |
| T5 | 解冻 ArchUnit 并纳入门禁 | 规则无白名单 | `make cloud-test` 含 ArchUnit |
| T6 | 文档回写 | AGENTS.md uwork-server 节增一行包结构约定（需用户确认后改）；architecture §13.6 登记 | `make guardrails` 绿 |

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

### 7.3 §1～§3 落地差异与 Q-1/Q-2/Q-3 处置（收口时汇总）

（收口时填写。）
