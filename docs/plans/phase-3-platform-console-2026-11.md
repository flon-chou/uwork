# 阶段 3：平台端管理能力 任务级实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** console（管理控制台）承载 US-PLT 本阶段闭合的全部 16 条 P0（US-PLT-01~14/16/19；US-PLT-17 随客户端上报归阶段 5，US-PLT-15/18 为 P1）：运营鉴权与审计框架、制品与市场目录、专家发布、模型配置面收口、套餐与体验套餐（含注册发放挂点——阶段 1 P-7 预留位落地）、登录配置与邮件配置界面、迁移三件套、对账查询报表与差异处置；验收门＝L7 后端半边 E2E＋平台运营权限负例＋16 条 GWT。

**Architecture:** uwork-console/ 为新 Web 资产（独立 pnpm 工程，工具链首次落地；uwork-console → uwork-server 单向依赖，GUARDRAIL-14 扫描面已含 uwork-console/——本计划实测确认）；server 新增 `catalog`/`expert`/`plan`/`admin` 四域＋auth/mail/billing 增量，模型配置面 UI 直连阶段 2 已实现 admin 接口（不平行实现）；阶段 2 P-9「admin 无鉴权面（dev）」在本阶段以 platform_role 拦截器收口。制品与定义版本不可变（HAZARD-05）、人设仅经鉴权 detail 内存态下发（ADR-014）为本阶段两条红验主线。内核与客户端前端零产品层增量（台账 442 行不变）。

**Tech Stack:** console＝React 19 + Vite + antd（版本口径 Q-4）+ TanStack Query + react-router + TypeScript strict + Vitest/jsdom（对齐 uwork-client/frontend 实装版本族）；server 既有栈零新增第三方依赖（Ed25519 签名与 zip 结构校验用 JDK 内置；multipart 上传用 Spring MVC 内置支持）。

**Spec:** [implementation-plan-2026-11.md](implementation-plan-2026-11.md) §4 阶段 3（八条工作流与验收门唯一口径）＋§2 全局约束（隐含继承，不重述）；[platform.md](../specs/platform.md) US-PLT-01~19（判据真源，不复制）；[software-design/](../design/software-design/README.md) §3（制品与安装——zip 规范保留见 §4.8、三防 §3.3/§3.6）、§4（专家：本地 schema §4.2、五接口 §4.9、资产边界 §4.8/§4.9）、§5.3/§5.9/§5.12（套餐实体/公开套餐/订阅）、§5.5.3（对账三口径与异常主体恢复）、§5.7（倍率可见）、§6.9（已登记 admin 端点）、§7.2（登录配置九项）、§7.4.6（迁入手册）、§7.8（账号域接口与错误码登记）、§7.13（邮件配置）、§1.8（旧资产迁移范围）、§2.6.1/§2.7.1（DDL 唯一真源）；[architecture.md](../design/architecture.md) §3（console 资产边界：平台供给/配置/运营治理，不做成员工作台）、§10 HAZARD-05/11、ADR-014、§13.5/§13.7；[AGENTS.md](../../AGENTS.md)。

## 已定工程决策（本计划拍板，依据注明；与真源冲突以真源为准并回报）

| # | 决策 | 依据 |
|---|---|---|
| P-1 | console 工具链＝uwork-console/ 独立 pnpm 工程（根无 workspace，同 uwork-client/frontend 形制）：React 19＋Vite＋antd（版本随 Q-4 裁定）＋TanStack Query＋react-router＋TypeScript strict＋Vitest/jsdom；**不复用旧管理端脚手架**（仓外 agentcore-ui/apps/admin 为 npm workspace monorepo，Lexical/monaco/xyflow/g2plot/办公文档预览等重依赖与阶段 3 无关），只读参考其布局结构与「密钥只显示已配置」交互先例。备选＝直接搬旧脚手架（弃：依赖面与升级包袱大、workspace 形制与仓内不符） | 架构 §3 复用起点「旧管理端脚手架」；Q-4 版本裁定；环境事实（旧端实测 antd 6.4.5＋vitest） |
| P-2 | operator 鉴权＝Spring MVC `HandlerInterceptor` 统一挂 `/api/v1/admin/**`：复用 `SessionAuth` Bearer 解析＋`business_account.platform_role='operator'` 校验，非 operator（普通账号/无凭证/无效令牌）一律 403（错误码 Q-2）；阶段 2 P-9「无鉴权面」就此收口（现状实测无任何 profile 强制代码） | US-PLT-01 GWT 越权拒绝；总纲阶段 3 条目 1；软件设计 §7.10（校验顺序①） |
| P-3 | 审计埋点双落位：后端每个 admin 写操作服务内落 `system_audit_event`（actor_type='operator'、subject_type/subject_id、metadata 内 before/after 前后值——元数据级），不依赖前端自觉；console 侧统一二次确认组件展示变更 diff 与影响面 | US-PLT-01 GWT＋界面要点；§2.6.1 DDL（operator 枚举与 subject 列已在）；现状 AuditService 硬编码 'account' 需扩展 |
| P-4 | 制品存储＝MVP 云端本地磁盘目录（配置键 `uwork.artifacts.dir` 注入，dev 默认 `uwork-server/artifacts/`），`archive_url` 落存储内相对键；下载经登录态端点流式返回（Content-Length＋sha256 头）；对象存储为部署演进位不引入 | §2.6.1 `business_capability_version.archive_url`；不新增第三方依赖 |
| P-5 | 制品签名＝Ed25519 对制品 sha256 摘要的 detached 签名（JDK 内置；私钥经 env `UWORK_ARTIFACT_SIGNING_KEY` 注入，A 级留云端永不下发）；阶段 3 只在发布记录落签名，验签侧属阶段 5 安装器。备选 HMAC（弃：非对称签名端侧公钥验签才成立） | §4.9 A 级资产口径；US-PLT-02 发布记录含签名 |
| P-6 | 安全扫描 MVP＝结构性校验：清单存在与 schema 校验、插件组件声明一致性、制品内符号链接拒绝（HAZARD-11 制品侧）、深路径与解压尺寸阈值；扫描结论如实登记「结构校验通过」，**不宣称内容级恶意代码扫描**（总纲风险条：本阶段先落登记与校验规则，安装器侧执行在阶段 5） | US-PLT-02 三分类报错；§3.3.1 verifying 阶段；§3.6 规则保留行；总纲阶段 3 风险与回退 |
| P-7 | console 测试＝Vitest＋jsdom 组件级（密钥不回显渲染、常量项禁用、二次确认 diff、精算预览数值等关键交互）＋`pnpm typecheck`＋`pnpm build` 三门；不引入 Playwright——L7 验收门为后端链路 IT（Q-3 子集），浏览器走查按架构 §13.7 以验证报告分别呈现，不冒称自动化覆盖 | ADR-022（不设契约测试类别）；架构 §13.4/§13.7；总纲 §2 测试约束 |
| P-8 | 阶段 2 既有 admin IT 无凭证直调者全量（审核轮逐文件重核）：ChannelAdminIT/OverlayAdminIT/PriceAdminIT/TimeBandAdminIT/FailoverIT/GatewayProxyIT/MeteringIT/BillingAcceptanceIT（后三者以 `POST /api/v1/admin/channels` 播种渠道；BillingAcceptanceIT 兼用 channels PATCH 与 time-bands POST）随 T1 鉴权收口统一播种 operator 账号＋Bearer 头——纯回归改造，`ItAccounts` 增 operator 助手；L5CloudIT 直插 JDBC 播种、不经 admin HTTP，无需改造（原列其为「经 admin 发布驱动」系误记） | 审核轮 grep `/api/v1/admin` 于 it/ 全量核实；P-2 收口的必然影响面 |
| P-9 | 体验套餐发放＝注册主事务内同事务创建 `source='trial'` 批次＋active 订阅（发放幂等键 `trial:account_id` 兜底，§5.5.1 已登记）；DECISION-29 初始值（1000 积分/30 天/全部公开模型）以**种子套餐版本行**承载，代码不写死数值；发放对象=账号不区分注册方式 | §5.3 体验套餐段；§5.5.1 试用 grant 幂等键；总纲阶段 3 条目 5；阶段 1 计划 P-7 预留位 |
| P-10 | 登录配置「强制下线受影响会话」可选开关＝对受影响账号 `policy_version+1`（复用 §7.5 会话失效机制，写审计）；默认不强制（会话保留至自然过期） | §7.2.4 已登录会话行；§7.5 policy_version 口径 |
| P-11 | 制品下架/回滚语义：下架＝`business_capability.status→retired`（版本行与制品文件不动）；回滚＝最新 published 版本行置 retired＋指定上一 published 版本行复置 published（纯状态机操作不改内容，写审计）；再发布新版本=正常新版本行 | US-PLT-03 GWT（不删除制品/回滚上一已发布版本）；§2.6.1 版本行状态枚举 |
| P-12 | console↔server 联调＝dev 用 Vite proxy 把 `/api` 代理到 server:8080 同源；生产内网反代同源部署——不新增 CORS 面 | 架构 §3 部署与网络边界（console 内网）；最小攻击面 |
| P-13 | 对账自动运行装配＝Spring `@EnableScheduling`＋每日恒等/每小时 usage `@Scheduled` 固定 cron（审核轮实测：阶段 2 只交付方法级——server 全 main 源无任何 `@Scheduled`/`@EnableScheduling`，环境事实原「对账已运行」为误记；本阶段在 T15 补装）。IT 仍直调方法（MeteringIT 形制，不依赖调度触发免竞态），装配以调度注册存在性断言 | US-PLT-16「三口径对账自动运行并在差异时告警」故事正文；阶段 2 报告对账=方法级＋IT 驱动（无调度宣称） |

## 待裁定登记表（不由实施者暗定；批准后随执行前置回写登记）

| # | 事项 | 建议值 | 需定时点 |
|---|---|---|---|
| Q-1 | **新增端点与方法位登记缺口**（§6.9/§7.8/§7.13 之外的阶段 3 新端点，按铁律「新增先登记再实现」须先回写 software-design 各域节）。建议清单——管理面（operator 鉴权＋写审计）：`POST/GET /api/v1/admin/capabilities`（建草稿/列表）、`POST /api/v1/admin/capabilities/{id}/versions`（multipart 上传→解析→扫描→草稿）、`POST /api/v1/admin/capabilities/{id}/versions/{v}/publish`、`POST .../retire`（版本行）、`POST /api/v1/admin/capabilities/{id}/retire`（下架）；`POST/GET /api/v1/admin/experts`、`PUT /api/v1/admin/experts/{id}/definitions`（新版本草稿）、`POST /api/v1/admin/experts/{id}/versions/{v}/publish`、`POST /api/v1/admin/experts/{id}/retire`；`POST /api/v1/admin/experts/import-preview`、`POST /api/v1/admin/experts/import`（旧定义转换）；`POST/GET /api/v1/admin/plans`、`POST /api/v1/admin/plans/{id}/versions`、`POST .../versions/{v}/publish`、`POST .../versions/{v}/retire`、`GET /api/v1/admin/trial-metrics`（发放水位）；`GET/PUT /api/v1/admin/auth-config`、`GET /api/v1/admin/auth-config/impact-preview`（受影响存量账号数）；`GET /api/v1/admin/reconcile/daily`、`/hourly`、`/unpaired`、`GET /api/v1/admin/reconcile/rounds/{reply_id}`（三源明细按 reply_id 串联）、`POST /api/v1/admin/billing/subjects/{owner_type}/{owner_id}/reactivate`、`POST /api/v1/admin/billing/adjustments`；`GET /api/v1/admin/audit-events`（时间/操作人/对象筛选，元数据级）；`GET /api/v1/admin/org-migrations/{org_id}`、`POST .../resend-pending`、`POST .../complete`。消费面：`GET /api/v1/capabilities`（?kind= 分页）、`GET /api/v1/capabilities/{id}`、`GET /api/v1/capabilities/{id}/versions/{v}/archive`（登录态下载）。端侧审计上送：`POST /api/v1/audit/events`（登录态 Bearer＋设备一致校验，同 §7.14 形制；批次＋哈希链校验，断链批次拒绝并告警）。已登记可直接用：专家五接口（§4.9）、`GET /api/v1/public/plans`（§5.9）、email-config 两端点（§7.13）。回写落位建议：制品接口新增 §3 接口登记小节；专家管理面增行 §4.9；套餐管理面落 §5.3；登录配置管理端落 §7.2/§7.8；对账管理面落 §5.5.3；审计查询/上送落 §2.6.1 关联段 | 本文建议清单 | 实施前（执行前置） |
| Q-2 | **管理域/制品域错误码登记缺口**：建议 `ADMIN_FORBIDDEN`（403 非 operator）、`CAPABILITY_MANIFEST_MISSING`/`CAPABILITY_MANIFEST_INVALID`/`CAPABILITY_SYMLINK_FOUND`（US-PLT-02 解析三分类）、`CAPABILITY_VERSION_EXISTS`（同版本重复发布，HAZARD-05）、`CAPABILITY_NOT_FOUND`、`PLAN_VERSION_IMMUTABLE`（已发布/已售版本不可原地修改）、`AUTH_CONSTANT_REQUIRED`（常量项配置为关被拒，§7.2.3）、`EXPERT_RATE_LIMITED`（detail 频控超限）、`AUDIT_CHAIN_BROKEN`（端侧链断链批次拒绝）、`ADJUSTMENT_INVALID`（非正向/主体不存在的调整拒绝） | 本文建议清单 | 实施前（执行前置） |
| Q-3 | **阶段 3 验收自动化子集口径**（先例＝阶段 2 Q-3）：L7 E2E 本阶段自动化后端半边＝admin 发布价格/倍率/分时 → `GET /api/v1/pricing` 与 `GET /api/v1/models` 数据同源同值 → 新 `rate_version` 对新轮次生效不追溯＋时段带重叠发布被拦复验；「三处展示同源」UI 收口在阶段 5（US-CLI-45 主责端）。US-PLT-07「公告」本阶段交付数据半边（随 Q-8），公告条/系统通知 UI 随阶段 5（通知载体 US-CLI-57 为 P1）。US-PLT-11「存量引导」以接口半边验收（`/password/set` 与公开配置渲染阶段 1 已就绪，引导 UI 随阶段 5 打磨） | 后端半边＋接口半边 | 实施前 |
| Q-4 | **console UI 库版本口径矛盾**：总纲 §2/架构 §2/platform.md 载体形态均写 AntD 5；客户端实装 `antd ^6.7.1`（verify-phase1 报告工具版本表实证，阶段 1 登录壳引入）；旧管理端 antd 6.4.5。建议 console＝antd 6（与客户端同版本族、共享知识），并回写总纲 §2/架构 §2/platform.md 三处口径；备选＝钉 AntD 5（与仓内实装分叉，不推荐） | antd 6＋三处口径回写 | 实施前（执行前置） |
| Q-5 | **邮件配置存储载体未落库**：总纲阶段 1 条目 8 记述「配置表」，实装为 Spring properties（`uwork.mail.*`＋`@ConditionalOnProperty`，实测），cloud_schema.sql 44 表无邮件配置表；US-PLT-19 要求界面配置＋信封加密＋变更立即生效。建议新表 `system_email_config`（版本化行：provider_type/connection JSON/credential_cipher BLOB/from_domain/from_display/updated_by）登记 §2.6.1/§2.7.1 后实施；`MailSender` 运行时读配置行（dev 日志投递器保留为未配置时兜底）；信封加密复用 `ChannelKeyCipher` 形制与主密钥 | system_email_config 新表 | 实施前（执行前置） |
| Q-6 | **正向积分调整的批次来源值**：`business_credit_lot.source` 枚举（purchase/bonus/refund/grant/trial/compensation）无 adjust；§5.5.3「按既有 adjust 科目追加正向积分调整」。建议＝ledger `entry_type='adjust'`＋新批次 `source='compensation'`；须在软件设计登记后实施 | compensation＋adjust | 实施前（执行前置） |
| Q-7 | **组织迁入（US-PLT-12）依赖时序**：迁入依赖阶段 4 组织域最小面（运营建组织、组织套餐/席位、CSV 批量邀请＝US-ENT-03 能力），总纲已注「与阶段 4 并行时在组织域就绪后收口」。确认：T13 排本阶段末位、组织域未就绪不阻塞阶段 3 其余验收（US-PLT-12 的 GWT 验收随组织域联调补做）；如需提前，是否允许阶段 3 先落组织域最小半边（须先与阶段 4 计划切边界，防重复） | 按总纲「就绪后收口」执行 | 实施前 |
| Q-8 | **价格公告数据半边与提前天数配置载体未登记**：`GET /api/v1/pricing` 现仅返回当轮生效行（PricingController `listEffective(now)` 实测），无未来生效预告；§5.7「默认提前 7 天、管理端可配」。建议：pricing 响应增 `upcoming` 字段（未来生效版本、生效时间与新旧四维价对照）＋配置键 `pricing.announce_lead_days`（管理端可改）；须登记后实施 | upcoming 字段＋配置键 | T7/T16 实施前 |
| Q-9 | **US-PLT-14「runbook 与帮助文档」载体未登记**：建议阶段 3 交付＝IT 不存在性负例（T14）＋运营 runbook 落 `docs/runbooks/dual-product-line.md`（新目录，docs/README.md 导航登记）；帮助文档侧对外文案口径文本在本计划锁定，载体随阶段 5 客户端帮助中心落地 | docs/runbooks/ 新目录 | T14 实施前 |
| Q-10 | **总纲验收门「平台运营权限负例（不可读会话正文、不可跨组织）」载体口径**：建议落为①非 operator 调 `/api/v1/admin/**` 一律 403（全端点采样断言）；②console 不提供组织管理员能力（成员/额度/策略管理属阶段 4 企业端载体），运营侧组织相关查询（迁入看板/审计）按 organization_id 作用域过滤、无未过滤跨组织成员数据面；③审计/对账/报表响应字段白名单断言——不含会话正文、提示词、文件正文与人设（元数据级上限） | 三点负例清单 | T16 实施前 |
| Q-11 | **EXPERT_NOT_PURCHASEABLE 判定源未登记**：§4.9 已登记错误码，但无专家↔套餐/策略关联数据模型（专家自由定价为 P2 演进位）。建议 MVP＝已发布专家对登录账号均可用（无套餐门控面），该码保留契约位不在阶段 3 实现判定，US-PLT-04 对应 GWT 以「未发布→EXPERT_NOT_FOUND」负例替代验证；后续引入门控时再落判定源 | 发布即可用＋契约位 | T5 实施前 |
| Q-12 | **US-PLT-16 每月口径 GWT 无阶段落点**（审核轮新增）：月对账判据（订单收入、用户积分实扣、上游成本与平台承担尾差分列核算毛利）依赖订单/支付面（阶段 4/5）与上游账单（运营对账事项），本计划 16 任务无一承载且未显式划出，而验收门＝「16 条 GWT 逐条过」（总纲阶段 3 行）——两者冲突。建议＝阶段 3 验收按「US-PLT-16 除每月口径外 GWT 全过＋每月口径显式登记随阶段 4 支付与订单面闭合后补验」执行并回写总纲验收门注记；备选＝阶段 3 先落月度报表数据半边（仅用户实扣/平台承担/上游成本三列——无订单侧仍不完整，不推荐） | 除每月口径外全过＋登记延后 | T16 实施前（验收门解释） |
| Q-13 | **`pricing.announce_lead_days`「管理端可改」载体未登记**（审核轮新增；Q-8 回写 §5.7 承接 US-PLT-07 GWT「管理端可配」原文）：Q-1 裁定清单无 pricing 公告配置写入端点；既有先例 `pricing.base_model_id`＝Spring `@Value` 部署级属性（PricingController 实测注入），非管理端可改——配置键已登记但改值入口无载体。建议＝新增 `GET/PUT /api/v1/admin/pricing-config` 登记 §5.7（错误码与字段随实现登记）并随 T7 实现；备选＝降为部署级配置键并同步修 §5.7「管理端可改」措辞（注意：US-PLT-07 GWT 原文为「管理端可配」，降级动判据语义须用户明示） | 新增 admin pricing-config 端点 | T7 实施前 |

## 裁定记录（2026-11-20；用户已逐项拍板，回写真源）

- Q-1：按建议清单全量登记——端点已回写 software-design（§3.17 制品管理面五组＋消费面三端点；§4.9 专家管理面与导入转换；§5.3 套餐管理面；§7.2.2/§7.8 登录配置管理端；§5.5.3 对账管理面；§2.6.1 审计查询/端侧上送关联段；§7.4.6/§7.8 组织迁入三端点）。
- Q-2：错误码按所属域分散登记（§3.17 五码〔MANIFEST_MISSING/MANIFEST_INVALID/SYMLINK_FOUND/VERSION_EXISTS/NOT_FOUND〕、§5.3 `PLAN_VERSION_IMMUTABLE`、§4.9 `EXPERT_RATE_LIMITED`、§7.8 `ADMIN_FORBIDDEN`/`AUTH_CONSTANT_REQUIRED`、§2.6.1 `AUDIT_CHAIN_BROKEN`、§5.5.3 `ADJUSTMENT_INVALID`；建议清单实含 11 码，全部登记）。
- Q-3：确认为后端半边＋接口半边验收口径（先例＝阶段 2 Q-3）。
- Q-4：console＝antd 6，三处口径已回写（总纲 §2 钉版行、架构 §2 拓扑两处、platform.md 载体形态行），与客户端实装 6.7.1 同版本族。
- Q-5：新表 `system_email_config` 已登记（§2.6.1 表清单、§2.7.1 DDL、§7.13 存储载体注记）并同步 cloud_schema.sql；CloudSchemaIT 表数断言同步为 45、执行通过。
- Q-6：正向调整口径＝ledger `entry_type='adjust'`＋新批次 `source='compensation'`（§5.3 登记；DDL 枚举已含 compensation，无需补）。
- Q-7：确认按总纲「组织域就绪后收口」执行；T13 排本阶段末位，组织域未就绪不阻塞阶段 3 其余验收。
- Q-8：pricing 响应增 `upcoming` 字段＋配置键 `pricing.announce_lead_days` 已登记（§5.7）。
- Q-9：确认 runbook 载体＝`docs/runbooks/dual-product-line.md`（新目录，docs/README.md 导航随 T14 登记）。
- Q-10：确认三点负例清单口径（非 operator 403 全端点采样；console 无组织管理员能力、组织查询按 organization_id 作用域；审计/对账/报表字段白名单无正文）。
- Q-11：确认 MVP 发布即可用＋`EXPERT_NOT_PURCHASEABLE` 保留契约位（§4.9 注记；US-PLT-04 以「未发布→EXPERT_NOT_FOUND」负例替代验证）。
- Q-12（2026-11-20 审核轮新增后裁定）：US-PLT-16 每月口径延后——阶段 3 按「除每月口径外 GWT 全过」验收，每月口径显式登记随阶段 4 支付与订单面闭合后补验（总纲验收门已加注记）。
- Q-13（2026-11-20 审核轮新增后裁定）：新增 `GET/PUT /api/v1/admin/pricing-config`（已登记 §5.7，operator 鉴权＋写审计），随 T7 实现，保持 US-PLT-07「管理端可配」判据原语义。

**执行前置：Q-1~Q-11 已完成（2026-11-20）**——全部经用户拍板并回写真源（各项结论见上「裁定记录」）。**审核轮（2026-11-20）新增待裁定 Q-12/Q-13**：分别卡 T16 验收门解释与 T7 公告配置载体，实施前须回拍；另按 P-13 在 T15 补装对账调度（修正环境事实原「已就绪/已运行」误记）。T13 另受阶段 4 组织域就绪约束（Q-7）。按任务序开工。

## 环境事实（2026-11-20 实测）

- Node v25.5.0／pnpm 12.4.2；根无 pnpm workspace（console 独立工程，同 uwork-client/frontend 形制）；uwork-client/frontend 实装 react 19.3.1／antd ^6.7.1／@tanstack/react-query ^5.108.0／react-router ^8.5.1／typescript ^7.0.2／vite ^8.3.8。
- server 九目录（api/audit/auth/billing/config/gateway/mail/pricing/shared，部分含 dto 子包）；IT 基类 `ItBase`/`ItDatabase` 每测试类重建库；`ItAccounts.registerAndLogin` 提供登录态 access；surefire IT 形制 `-Dtest=… -Dgroups=it -Dsurefire.exclude.it=`（Makefile 注记：必须带 -Dtest=）。
- admin 端点现状（gateway/AdminControllers＋pricing 包）：channels GET/POST/PATCH＋`{id}/probe`、model-prices/time-bands/provider-prices/billing-items POST、model-overlays PUT——**全部无鉴权**（P-9 注释自述 dev 态，实测无 profile 强制代码）；`GET /api/v1/models`、`GET /api/v1/pricing`、`GET /api/v1/public/auth-config`（只读合成，无管理写入端点）就绪。
- `AuditService.insert` 硬编码 actor_type='account'（operator 写入需扩展）；`system_audit_event` DDL 已含 actor_type 四值枚举、subject 列与端侧链列（batch_id/chain_index/entry_hash/prev_hash）。
- `ReconcileJob` 三方法（`dailyIdentity`/`hourlyUsage`/`reactivateSubject`）service 方法级就绪（MeteringIT 直调驱动验证；无 HTTP 端点，注释明示管理面随阶段 3）；**全 main 源无任何 `@Scheduled`/`@EnableScheduling`**（审核轮实测）——「自动运行」随 T15 按 P-13 补装。
- cloud_schema.sql 44 表在位（套餐三表、能力两表、专家两表、组织邀请表等 DDL 齐全）；**无邮件配置表**（阶段 1 邮件管道以 Spring properties 实现——Q-5）。
- 既有 IT 无凭证直调 admin 端点者全量＝ChannelAdminIT/OverlayAdminIT/PriceAdminIT/TimeBandAdminIT/FailoverIT/GatewayProxyIT/MeteringIT/BillingAcceptanceIT（后三者经 `POST /api/v1/admin/channels` 播种渠道；审核轮逐文件核实）——T1 收口须按 P-8 回归改造；L5CloudIT 直插 JDBC 播种、不经 admin HTTP，无需改造。
- 护栏现状：`scripts/guardrails/terms.py` SCAN_ROOTS 与 `dep-direction.py` 扫描面**均已含 uwork-console/**（实测脚本），但两脚本 rglob 均不排除 node_modules/dist——console 落 pnpm install 后扫描将遍历第三方文件（terms.py 扫 .js/.mjs/.json），T2 必须接线排除并红验。
- Docker dev-mysql 就绪（13306→3306）；仓外旧管理端 `~/Code/GitCode/lthink/agentcore/agentcore-ui/apps/admin`（React19＋Vite6＋antd 6.4.5＋TanStack Query＋zustand＋vitest，npm workspace monorepo）可只读参考。
- 内核产品层台账 442 行（阶段 2 报告登记值）；本阶段不动 uwork-client/backend 产品层。

---

### Task 1: 运营鉴权拦截器与审计框架收口（US-PLT-01 后端半边）

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/admin/AdminAuthInterceptor.java`（platform_role 校验拦截器，P-2）、`admin/AdminAuditWriter.java`（operator 审计写入助手，P-3）、`audit/AuditQueryService.java`、`audit/AuditQueryController.java`（`GET /api/v1/admin/audit-events`）、`audit/AuditIngestionController.java`＋`audit/AuditChainValidator.java`（端侧哈希链上送接收，断链批次拒绝并告警）、`scripts/dev/operator.sh`（dev 播种：指定账号提为 operator 并写 actor_type='system' 审计，形制对齐 scripts/dev/mysql.sh）
- Modify: `uwork-server/src/main/java/com/uwork/server/audit/AuditService.java`（增 operator/system 写入重载：actor_type/subject_type/subject_id/before/after）；`uwork-server/src/main/java/com/uwork/server/UworkServerApplication.java` 或 `config/`（拦截器注册，仅 `/api/v1/admin/**`）；`uwork-server/src/test/java/com/uwork/server/it/ItAccounts.java`（增 `registerOperator(...)` 助手：注册后直接改 platform_role 并重新登录）
- Test: `uwork-server/src/test/java/com/uwork/server/it/AdminGuardIT.java`、`AuditIngestionIT.java`；按 P-8 修改既有 ChannelAdminIT/OverlayAdminIT/PriceAdminIT/TimeBandAdminIT/FailoverIT/GatewayProxyIT/MeteringIT/BillingAcceptanceIT（播种 operator＋Bearer 头；L5CloudIT 直插 JDBC 无需改）

**Interfaces:**
- Consumes: `SessionAuth.resolve(header) -> SessionPrincipal`（阶段 2）；`AccountRepository`（platform_role 读取）；`AuditService`（阶段 1）。
- Produces: `AdminAuthInterceptor`（preHandle：SessionAuth 解析→`business_account.platform_role='operator'` 校验→非 operator 403 `ADMIN_FORBIDDEN`〔Q-2〕并写 denied 审计；无凭证/无效令牌 401 语义沿用 AUTH_INVALID_CREDENTIALS）；`AuditService.appendOperator(action, operatorId, subjectType, subjectId, before(Map), after(Map))`（metadata 含前后值，元数据级）；`AuditQueryService.query(timeRange, actorId, subjectType/subjectId, action, page)`（只读元数据列白名单——不返回正文类字段）；`POST /api/v1/audit/events`（登录态＋设备一致；body=设备批次 events[]，逐条验 entry_hash/prev_hash 链——断链批次整体拒绝 `AUDIT_CHAIN_BROKEN`＋告警审计〔US-PLT-01 GWT④〕；上送端侧接线归阶段 5，本任务以合成链 IT 验证）。

- [x] **Step 1: 写失败 IT**——AdminGuardIT：普通登录态/无凭证/无效 Bearer 对 admin 采样端点（channels、model-prices、audit-events 等）分别 403/401/401 且服务无副作用；operator 登录态通过；`AuditQueryService` 按 操作人/时间/对象 筛选命中；审计行含 before/after 且无正文字段（字段白名单断言）。AuditIngestionIT：合法合成链整批入库；构造断链批次（第二条 prev_hash 篡改）→整批拒绝＋告警审计行存在
- [x] **Step 2: 跑红** `cd uwork-server && mvn -q test -Dtest='AdminGuardIT,AuditIngestionIT' -Dgroups=it -Dsurefire.exclude.it=`
- [x] **Step 3: 实现 → 跑绿**；P-8 既有 IT 回归改造后 `make cloud-test` 全绿
- [x] **Step 4: 提交** `feat(server): 运营鉴权拦截器与审计框架收口（operator 写入/查询/端侧链上送）`

### Task 2: console 工程骨架与登录（US-PLT-01 console 半边）

**Files:**
- Create: `uwork-console/package.json`、`uwork-console/vite.config.ts`（/api 代理 → localhost:8080，P-12）、`uwork-console/tsconfig.json`（strict）、`uwork-console/index.html`、`uwork-console/src/main.tsx`、`uwork-console/src/App.tsx`（路由表按 platform.md §1.2 信息架构占位各页）、`uwork-console/src/api/http.ts`（fetch 封装＋RFC 9457 错误体解析→统一错误提示；401 跳登录、403 提示无权限）、`uwork-console/src/api/session.ts`（登录/登出/当前账号）、`uwork-console/src/pages/Login.tsx`（复用 `POST /api/v1/auth/login/email`，非 operator 403 即拒并提示——服务端为准）、`uwork-console/src/layout/AdminLayout.tsx`（侧栏导航：目录/专家/模型/套餐/账号与登录/平台服务/组织/迁移/审计与报表）、`uwork-console/src/components/ConfirmChange.tsx`（二次确认弹层：变更 diff 与影响面展示，P-3）、`uwork-console/src/components/SecretConfiguredTag.tsx`（「已配置＋更新时间」标签）、`uwork-console/src/test/setup.ts`
- Modify: `Makefile`（新目标 `console-check`：`cd uwork-console && pnpm typecheck && pnpm test`；并入 `check` 链）；`scripts/guardrails/terms.py`、`scripts/guardrails/dep-direction.py`（rglob 排除 `node_modules`/`dist` 等第三方与构建产物目录，红验后保留）；`AGENTS.md`（console 节补命令速查——实施时随本任务提交）

**Interfaces:**
- Consumes: `POST /api/v1/auth/login/email`（阶段 1）、T1 的 403 语义。
- Produces: `http.request(path, {method, body, token})`（统一错误抛出 `{code,title,detail,trace_id}`）；`session.login(email, password)`／`session.logout()`；`ConfirmChange({title, diffRows, impact, onConfirm})`（全部变更类页面共用）；路由与布局骨架（各业务页 Task 4~15 填充）。

- [x] **Step 1: 脚手架落地**——`cd uwork-console && pnpm install`（React 19＋Vite＋antd〔Q-4 裁定版本〕＋@tanstack/react-query＋react-router＋typescript＋vitest＋jsdom＋@testing-library/react）；`pnpm typecheck` 空骨架过
- [x] **Step 2: 组件级失败测试**——Login：operator 登录成功跳布局、403 提示不进入；ConfirmChange：diff 行与影响面渲染、确认回调；http：RFC 9457 错误体解析与 401 跳转
- [x] **Step 3: 跑红 → 实现 → 跑绿**（`cd uwork-console && pnpm test`；`pnpm build` 过）
- [x] **Step 4: 护栏接线红验**——临时在 `uwork-console/node_modules/` 放置含禁用词样本文件确认改造前会误报/超时，排除规则落地后 `make guardrails` 全绿且正常违规样本（uwork-console/src 内）仍命中（红验证据进验证报告）
- [x] **Step 5: `make console-check` 并入 `make check` 验证全绿**；提交 `feat(console): 管理控制台工程骨架（登录/布局/二次确认组件/护栏接线）`

### Task 3: 制品上架流水线与市场目录后端（US-PLT-02/03）

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/catalog/ArtifactStore.java`（磁盘存取＋sha256，P-4）、`catalog/ArtifactScanner.java`（三防＋清单 schema＋组件声明一致，P-6）、`catalog/ArtifactSigner.java`（Ed25519，P-5）、`catalog/CapabilityAdminService.java`、`catalog/CapabilityRepository.java`、`catalog/CapabilityAdminController.java`（Q-1 端点）、`catalog/CapabilityMarketController.java`（消费面浏览/详情/下载）、`catalog/dto/*.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/CapabilityAdminIT.java`、`CapabilityMarketIT.java`

**Interfaces:**
- Produces: 上架流水线＝`POST /api/v1/admin/capabilities`（kind/publisher/display_name/summary→draft 行）→ `POST /api/v1/admin/capabilities/{id}/versions`（multipart zip：落盘→sha256→**解析三分类**〔缺清单 `CAPABILITY_MANIFEST_MISSING`／字段非法 `CAPABILITY_MANIFEST_INVALID`／含符号链接 `CAPABILITY_SYMLINK_FOUND`〕→扫描结论→签名→draft 版本行）→ `POST .../versions/{v}/publish`（同版本重复发布拒 `CAPABILITY_VERSION_EXISTS`——HAZARD-05 红验；发布记录含 sha256/签名/扫描结论/published_at）；`POST .../versions/{v}/retire`（版本行退役）；`POST /api/v1/admin/capabilities/{id}/retire`（下架：capability.status→retired，新安装不可用——市场接口不再返回；制品与版本行不删，US-PLT-03）；回滚＝对上一 published 版本行再 publish＋当前最新 published 置 retire（P-11 纯状态机，写审计）。消费面：`GET /api/v1/capabilities?kind=&page=`（仅 published 能力＋其 published 版本，元数据分页）、`GET /api/v1/capabilities/{id}`（详情＋版本列表）、`GET /api/v1/capabilities/{id}/versions/{v}/archive`（登录态流式下载，响应头含 sha256）。全部 admin 写操作落 operator 审计（T1 助手）。

- [x] **Step 1: 写失败 IT**——旅程 A 全链（合法插件 zip→流水线→发布→市场可见→下载 sha256 一致）；三分类报错各一例（缺清单/非法字段/含符号链接 zip 构造样本落 tests 资源）；同版本重复发布拒绝（红验）；下架后市场接口不返回、制品文件仍在（P-4 目录断言）；回滚到上一 published 版本且版本行内容未变；发布记录含 sha256/签名/扫描结论；全部写操作有 operator 审计行
- [x] **Step 2: 跑红** `cd uwork-server && mvn -q test -Dtest='CapabilityAdminIT,CapabilityMarketIT' -Dgroups=it -Dsurefire.exclude.it=`
- [x] **Step 3: 实现 → 跑绿**；`make cloud-test` 全绿
- [x] **Step 4: 提交** `feat(server): 制品上架流水线与市场目录后端（三防/签名/不可变/下架回滚）`

### Task 4: console 目录管理页（US-PLT-02/03 界面）

**Files:**
- Create: `uwork-console/src/pages/catalog/CapabilitiesPage.tsx`（列表/筛选/详情）、`uwork-console/src/pages/catalog/VersionUploadWizard.tsx`（上传→解析结果〔三分类错误文案〕→扫描结论摘要→草稿→发布）、`uwork-console/src/pages/catalog/VersionActions.tsx`（发布/退役/下架/回滚，全部走 ConfirmChange）
- Test: `uwork-console/src/pages/catalog/__tests__/*.test.tsx`

**Interfaces:**
- Consumes: T3 全部端点；T2 `http`/`ConfirmChange`。
- Produces: 目录管理页组（路由 `/catalog`）；发布页展示扫描结论摘要与 sha256/签名指纹（US-PLT-02 界面要点）。

- [x] **Step 1: 组件级失败测试**——三分类报错文案与错误码映射展示；发布前 ConfirmChange 展示影响面（市场可见性变化）；下架/回滚二次确认含「不删除制品」说明；同版本冲突错误呈现
- [x] **Step 2: 跑红 → 实现 → 跑绿**（`cd uwork-console && pnpm test && pnpm build`；后同）
- [x] **Step 3: 提交** `feat(console): 目录管理页（上传/三分类报错/发布/下架/回滚）`

### Task 5: 专家定义发布后端与消费五接口（US-PLT-04）

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/expert/ExpertAdminService.java`、`ExpertRepository.java`、`ExpertAdminController.java`（Q-1）、`expert/ExpertController.java`（§4.9 五接口）、`expert/DetailRateLimiter.java`（单账号 60 次/分钟【示例值，配置键注入】）
- Test: `uwork-server/src/test/java/com/uwork/server/it/ExpertAdminIT.java`、`ExpertApiIT.java`

**Interfaces:**
- Produces: 管理面＝`POST /api/v1/admin/experts`（kind/persona/bindings/permissions/authorization_requirements/team_config 分字段编辑→draft）→ `PUT /api/v1/admin/experts/{id}/definitions`（新 definition_version 草稿，definition_hash=内容摘要；`uq_expert_version` 唯一不可变——HAZARD-05）→ `POST .../versions/{v}/publish` → `POST .../{id}/retire`（下架：列表不可见、已安装者无新更新——§4.4 表）。消费面五接口（§4.9 原文为准）：`GET /api/v1/experts`（市场列表元数据分页，鉴权可选）、`GET /api/v1/experts/{id}/schema`（可缓存带版本）、`GET /api/v1/experts/{id}/detail`（**必须鉴权**〔会话令牌〕＋`Cache-Control: no-store`＋频控〔超限 `EXPERT_RATE_LIMITED`，Q-2〕＋`If-None-Match`→304，ETag=definition_hash）、`GET /api/v1/experts/{id}/bindings`（去重规范清单）、`POST /api/v1/experts/version-check`（批量轻校验）。响应字段白名单＝A 级禁止下发（内部成本/未发布计价规则/密钥/评估集不出现；分发明细仅经 detail 下发 persona——ADR-014）；未发布/退役→`EXPERT_NOT_FOUND`；EXPERT_NOT_PURCHASEABLE 按Q-11 裁定口径处理。EXPERT_DEFINITION_CONFLICT（本地版本高于云端）在 version-check 返回（§4.9 已登记）。

- [x] **Step 1: 写失败 IT**——版本化发布流（draft→publish→retire；同 definition_version 重复发布拒绝——红验）；detail 无凭证 401、有令牌 200 且响应头 no-store、同 ETag 请求 304、超频控阈值拒绝；五接口响应字段白名单断言（不含评估集/运营元数据/密钥）；version-check 批量命中变更与 definition_version 高于云端的 CONFLICT；审计行（发布/退役）
- [x] **Step 2: 跑红** `cd uwork-server && mvn -q test -Dtest='ExpertAdminIT,ExpertApiIT' -Dgroups=it -Dsurefire.exclude.it=`
- [x] **Step 3: 实现 → 跑绿**；`make cloud-test` 全绿
- [x] **Step 4: 提交** `feat(server): 专家定义发布后端与消费五接口（版本不可变/detail 频控）`

### Task 6: console 专家定义管理页（US-PLT-04 界面）

**Files:**
- Create: `uwork-console/src/pages/expert/ExpertsPage.tsx`（列表/状态）、`uwork-console/src/pages/expert/DefinitionEditor.tsx`（分页签：人设/绑定/权限/授权要求/团队——US-PLT-04 界面要点）、`uwork-console/src/pages/expert/VersionHistory.tsx`（版本历史与 diff）
- Test: `uwork-console/src/pages/expert/__tests__/*.test.tsx`

**Interfaces:**
- Consumes: T5 管理面端点。
- Produces: 专家管理页组（路由 `/experts`）；编辑器对外文案走审核口径（不出现「不可提取/绝对安全」承诺——组件测试断言禁用文案不出现，§4.8 披露口径）。

- [x] **Step 1: 组件级失败测试**——五分页签编辑与必填校验；版本 diff 渲染；发布 ConfirmChange（含「人设仅经鉴权 detail 内存态下发」影响说明）；对外文案禁用词断言（§4.8 三禁语）
- [x] **Step 2: 跑红 → 实现 → 跑绿**
- [x] **Step 3: 提交** `feat(console): 专家定义管理页（分页签编辑器/版本 diff/发布流）`

### Task 7: console 模型配置面四页（US-PLT-05/06/07/08 界面收口＋Q-8 公告数据半边）

**Files:**
- Create: `uwork-console/src/pages/model/ChannelsPage.tsx`（渠道 CRUD＋探活按钮＋param_mapping/model_catalog JSON 编辑；密钥字段仅「已配置＋更新时间」——SecretConfiguredTag）、`uwork-console/src/pages/model/OverlayPage.tsx`（模型列表：官方卡字段〔context_size/是否支持思考/强制思考——取自渠道 model_catalog 与 §9.2 能力卡口径〕与平台覆盖值并列；四类覆盖表单）、`uwork-console/src/pages/model/PricesPage.tsx`（四维单价＋最低计费＋生效区间＋物化倍率预览＋基准模型行标注＋**本地精算预览**——按 §5.2.3 精算器口径前端计算典型会话成本，§5.10 算例数值为测试基准）、`uwork-console/src/pages/model/TimeBandsPage.tsx`（时段带编辑器：跨零点可视化、星期范围、multiplier/absolute 二选一模式校验、重叠发布错误呈现、典型轮成本对比预览）
- Modify: `uwork-server/src/main/java/com/uwork/server/pricing/PricingController.java`（响应增 `upcoming`——未来生效版本（生效时间＋新旧四维价对照）＋提前天数读 `pricing.announce_lead_days` 默认 7 天，管理端改值载体随 Q-13 裁定——审核轮补：Q-8 裁定后该字段原无实现任务载体，本任务为数据半边承载）
- Test: `uwork-console/src/pages/model/__tests__/*.test.tsx`；`uwork-server/src/test/java/com/uwork/server/it/PricingPublicIT.java`（增 upcoming 断言：存在未来生效版本时返回对照、无未来版本时不出现该字段）

**Interfaces:**
- Consumes: 阶段 2 已实现接口（§6.9/§5.7 登记——`GET /api/v1/pricing` 登记于 §5.7）：channels CRUD/probe、model-overlays PUT、model-prices/provider-prices/billing-items POST、`GET /api/v1/models`、`GET /api/v1/pricing`——**直连不平行实现**；Q-8 已裁定：upcoming 公告数据半边由本任务实现（server 增量见 Files），公告配置面随 Q-13。
- Produces: 模型配置面页组（路由 `/model/*`）；生效预览为前端本地精算（阶段 2 裁定：无独立后端端点、不落审计）。

- [x] **Step 1: 组件级失败测试**——密钥不回显（任何渲染路径无明文断言——US-PLT-05 红线）；探活结果与最近时间展示（不发用户流量文案）；覆盖表单四类字段与冲突合并口径提示（能力以官方卡为准、商业以云端为准）；分时编辑器跨零点区间渲染与二选一校验；重叠发布 409 错误呈现（服务端拦截为准，界面只呈现）；精算预览数值＝§5.10 算例同值断言（公式以软件设计为真源实现，注释只引节号）
- [x] **Step 2: 跑红 → 实现 → 跑绿**（`pnpm test && pnpm build`）
- [x] **Step 3: 提交** `feat(console): 模型配置面四页（渠道/默认档/价格倍率/分时）`

### Task 8: 套餐与体验套餐后端（US-PLT-09/10；GET /api/v1/public/plans；注册发放挂点）

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/plan/PlanAdminService.java`、`PlanRepository.java`、`PlanAdminController.java`（Q-1）、`plan/PublicPlansController.java`（`GET /api/v1/public/plans`——§5.9 已登记）、`plan/TrialGrantService.java`（发放＋水位查询）
- Modify: `uwork-server/src/main/java/com/uwork/server/auth/RegistrationService.java`（注册主事务挂点：发放体验套餐——阶段 1 P-7 预留位落地）；`uwork-server/src/main/resources/db/cloud_schema.sql`（尾部追加体验套餐种子版本行 INSERT——DECISION-29 初始值；该文件是唯一初始化装载点（ItDatabase 与 `scripts/dev/mysql.sh` 均整读），P-9；schema 段不动，初始值本身已登记 §5.3 体验套餐段）
- Test: `uwork-server/src/test/java/com/uwork/server/it/PlanAdminIT.java`、`PublicPlansIT.java`、`TrialGrantIT.java`

**Interfaces:**
- Produces: 管理面＝plan（audience=personal/organization/trial）＋version 全要素（价格/积分/赠送/validity_days/seat_count/billing_cycle）＋`business_plan_version_limit` 键值行（模型集/档位/窗口/并发等限额字段化——差异由限额驱动禁止代码分支，§5.3）；上下架状态流转 draft→published→retired；已发布/已售版本不可原地修改（显式 `PLAN_VERSION_IMMUTABLE`——US-PLT-09 红线，uq 兜底）；`GET /api/v1/admin/trial-metrics`（发放中批次总量水位——US-PLT-10 界面要点的数据半边）。公开面＝在售套餐卡与价格表（免登录、版本缓存口径同 pricing；购买引导登录）。发放＝`TrialGrantService.grantForAccount(accountId)`（注册事务内调用：当前 published trial 版本→`source='trial'` lot＋active 订阅，幂等键 `trial:account_id`〔§5.5.1〕，发放一次；邮箱唯一性兜底重复注册〔uq_account_email〕；trial 限额经 RulesResolver 进预检快照——复用阶段 2 求值链）。

- [x] **Step 1: 写失败 IT**——套餐版本全要素配置与限额行；状态流转；已发布版本修改拒绝（红验）；public/plans 免登录返回在售卡、retired 不出现；**L1 前半判据增补：注册即自动发放一次**（批次 source='trial'、数量/有效期/模型集=种子版本值、active 订阅行在；同邮箱重复注册不重复发放〔幂等键+邮箱唯一双保险〕；无 published trial 版本时不发放不报错——配置驱动）；trial 限额进预检（模型集收窄后预检拒绝〔直插版本行驱动〕）；发放水位计数正确
- [x] **Step 2: 跑红** `cd uwork-server && mvn -q test -Dtest='PlanAdminIT,PublicPlansIT,TrialGrantIT' -Dgroups=it -Dsurefire.exclude.it=`
- [x] **Step 3: 实现 → 跑绿**；`make e2e-l1` 全绿（注册链路回归——发放挂点不破坏 L1 前半）
- [x] **Step 4: 提交** `feat(server): 套餐与体验套餐后端（版本化/公开套餐卡/注册发放挂点）`

### Task 9: console 套餐面（US-PLT-09/10 界面）

**Files:**
- Create: `uwork-console/src/pages/plan/PlansPage.tsx`（套餐列表/建版本全要素表单/限额键值编辑/上下架）、`uwork-console/src/pages/plan/PlanVersionDiff.tsx`（版本列表与 diff）、`uwork-console/src/pages/plan/TrialPlanPage.tsx`（体验套餐配置＋发放中批次总量水位）
- Test: `uwork-console/src/pages/plan/__tests__/*.test.tsx`

**Interfaces:**
- Consumes: T8 管理面端点。
- Produces: 套餐面页组（路由 `/plan`）；差异轴说明文案（个人/组织差异由限额与组织策略配置驱动——界面提示不写死组织判断）。

- [x] **Step 1: 组件级失败测试**——全要素表单校验（audience/billing_cycle/限额）；版本 diff 渲染；已发布版本修改入口禁用（提示只能新建版本）；体验套餐页水位展示；上下架 ConfirmChange
- [x] **Step 2: 跑红 → 实现 → 跑绿**
- [x] **Step 3: 提交** `feat(console): 套餐面（版本 diff/体验套餐/运营水位）`

### Task 10: 登录配置管理面（US-PLT-11 收口）

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/auth/AuthConfigAdminController.java`＋`AuthConfigAdminService.java`（版本化写入 `system_auth_config`〔version+1、updated_by=操作人〕、常量项置关拒绝 `AUTH_CONSTANT_REQUIRED`〔Q-2〕、影响预览查询、可选强制下线〔P-10〕，全部写审计——Q-1 端点）；`uwork-console/src/pages/authconfig/AuthConfigPage.tsx`（九项配置、当前版本号与最近变更操作人、影响预览、二次确认）
- Test: `uwork-server/src/test/java/com/uwork/server/it/AuthConfigAdminIT.java`；`uwork-console/src/pages/authconfig/__tests__/AuthConfigPage.test.tsx`

**Interfaces:**
- Produces: `GET/PUT /api/v1/admin/auth-config`（九项全量——§7.2.1 唯一登记处为键名真源；邮箱密码登录与邮箱注册两项服务端常量置关即拒）；`GET /api/v1/admin/auth-config/impact-preview`（按待发布配置计算受影响存量账号数——如「仅用微信登录且未设密码的账号 N 个」：按 identity 表 provider 覆盖与 password_hash 空统计，直插身份数据驱动 IT）；PUT 可选 `force_logout_affected=true`（受影响账号 policy_version+1——旧 access 下次请求 401，P-10）。生效路径复用既有公开接口（≤60s 缓存过期——IT 以改 version 后轮询 auth-config 断言）。服务端逐端点强制负例注记（审核轮补）：可关闭的登录方式（手机号/微信）均为 P1 通道、阶段 3 无对应端点，`AUTH_METHOD_DISABLED` 强制在阶段 3 结构性不可测——本阶段对应负例＝注册侧 `REGISTRATION_CLOSED` 服务端强制（阶段 1 RegistrationIT 在案）＋常量项置关拒绝；被关闭登录方式对应端点的 `AUTH_METHOD_DISABLED` 强制随 P1 通道（手机号/微信）落地补验。

- [x] **Step 1: 写失败 IT**——九项写入后 `GET /api/v1/public/auth-config` 反映新值（≤60s 轮询断言）且 ETag 变化；常量两项置关 400 拒绝（红验）＋审计行（denied）；影响预览计数正确（直插 wechat-only 无密码身仧行）；强制下线后受影响账号旧 access 401、未勾选时会话保留；每次写审计含操作人与前后值
- [x] **Step 2: 跑红 → 实现 → 跑绿**（server IT＋console 组件测试：常量项开关禁用态、影响预览展示、二次确认 diff）
- [x] **Step 3: 提交** `feat(server,console): 登录配置管理面（九项/常量拒绝/影响预览/强制下线）`

### Task 11: 邮件配置管理面（US-PLT-19 收口）

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/mail/MailConfigRepository.java`（`system_email_config` 访问层——表已随执行前置登记 §2.7.1 并同步 cloud_schema.sql（45 表），CloudSchemaIT 实跑通过，本任务只建访问层不动 DDL）、`mail/MailConfigService.java`（读配置行驱动发送；凭证信封加密——复用 ChannelKeyCipher 形制）、`mail/MailConfigAdminController.java`（`PUT /api/v1/admin/email-config`＋`POST /api/v1/admin/email-config/test`——§7.13 已登记，二次确认+审计）；`uwork-console/src/pages/platform/EmailConfigPage.tsx`（配置摘要：服务商/发件域名/最近变更操作人；凭证仅「已配置＋更新时间」；测试发送目标邮箱与结果即时回显）
- Modify: `mail/SmtpMailSender.java`（由 Spring properties 固定装配改为经 MailConfigService 读配置行动态装配；未配置时回落 DevLogMailSender——dev 兜底）
- Test: `uwork-server/src/test/java/com/uwork/server/it/MailConfigIT.java`；`uwork-console/src/pages/platform/__tests__/EmailConfigPage.test.tsx`

**Interfaces:**
- Produces: `PUT /api/v1/admin/email-config`（provider_type/connection/credential〔信封加密落库，**响应永不回显明文**〕/from_domain/from_display）；`POST .../test`（目标邮箱实际发送一封测试邮件并回显结果——dev 经 DevLogMailSender 收件断言）；配置变更对后续邮件立即生效（变更后新邮件按新配置发送；在途重试按旧配置——IT 以两次配置间投递断言）；投递失败显式 `EMAIL_SEND_FAILED`（§7.13 已登记）＋运营侧失败审计；凭证不出现在日志与导出（审计行 metadata 白名单断言）。

- [x] **Step 1: 写失败 IT**——保存配置后凭证字段任何响应无明文（红负例：响应全文不含凭证串）；测试发送实际投递且结果回显；变更配置后新邮件走新配置（dev 投递器观测 from/连接参数变化）；失败注入→`EMAIL_SEND_FAILED`＋审计；全部写操作审计含操作人
- [x] **Step 2: 跑红 → 实现 → 跑绿**（含 console 组件测试：摘要/凭证不回显/测试发送回显）
- [x] **Step 3: 提交** `feat(server,console): 邮件配置管理面（配置表化/信封加密/测试发送）`

### Task 12: 旧智能体定义转换导入（US-PLT-13）

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/expert/LegacyDefinitionConverter.java`（人设→persona、能力绑定→bindings、团队配置→team_config 三要素映射）、`expert/ExpertImportController.java`（import-preview/import——Q-1/§4.9 登记口径）；`uwork-console/src/pages/migration/ExpertImportPage.tsx`（上传→转换预览〔完整项/缺件项〕→补齐或确认→审核→发布——复用 T6 发布流组件）
- Test: `uwork-server/src/test/java/com/uwork/server/it/ExpertImportIT.java`（脱敏构造样例落 `uwork-server/src/test/resources/legacy/`）；`uwork-console/src/pages/migration/__tests__/ExpertImportPage.test.tsx`

**Interfaces:**
- Produces: `POST /api/v1/admin/experts/import-preview`（上传旧定义导出文件→解析映射→预览：mapped 三要素＋缺件清单〔绑定引用的 capability_id 不在市场 published 集→标缺件，不阻塞〕）；`POST /api/v1/admin/experts/import`（确认→建 draft 专家+定义版本〔复用 T5 版本化发布流：definition_version/hash、uq 唯一〕）；全程审计（旧智能体定义是唯一迁移的旧云端资产）。旧格式样例实施前从仓外只读取证固定（~/Code/GitCode/lthink/agentcore 导出件）；无法完全取证的映射项按缺件标记处理，不臆造映射。

- [x] **Step 1: 取证＋写失败 IT**——脱敏样例三要素映射正确；绑定无对应能力→缺件标记且不阻塞发布（US-PLT-13 GWT）；导入→发布后市场列表可见（复用 T5 面断言）；审计行；畸形文件明确报错不半建
- [x] **Step 2: 跑红 → 实现 → 跑绿**（含 console 预览页组件测试）
- [x] **Step 3: 提交** `feat(server,console): 旧智能体定义转换导入（三要素映射/缺件标记）`

### Task 13: 组织迁入工具（US-PLT-12；依赖阶段 4 组织域最小面——Q-7）

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/admin/OrgMigrationService.java`（流程编排：核验看板数据组装/重发计数/标记完成）、`admin/OrgMigrationController.java`（Q-1 端点；operator 鉴权＋审计）；`uwork-console/src/pages/migration/OrgMigrationPage.tsx`（建组织引导→CSV 上传→批量邀请→核验看板〔名单 vs 已加入 vs 席位〕→重发〔≤3 次〕→标记完成）
- Test: `uwork-server/src/test/java/com/uwork/server/it/OrgMigrationIT.java`；`uwork-console/src/pages/migration/__tests__/OrgMigrationPage.test.tsx`

**Interfaces:**
- Consumes: 阶段 4 组织域接口（运营建组织、组织套餐与席位开通〔联动 T8〕、CSV 批量邀请〔US-ENT-03 能力〕、一步建号流程〔§7.4.2，阶段 1 已有 invited 注册端点〕）——组织域未就绪时本任务只落查询编排与页面、以直插组织/邀请行驱动 IT，联调收口随组织域（Q-7）。
- Produces: `GET /api/v1/admin/org-migrations/{org_id}`（看板：清单 vs 已加入 vs 席位差异＋各邀请重发计数）；`POST .../resend-pending`（对未响应者重发，单邀请 ≤3 次、超限拒绝并提示回告客户负责人）；`POST .../complete`（标记迁入完成）。不迁移旧组织体与用户数据（红线：全程无旧数据写入路径——IT 断言只产生新组织/邀请/成员行）。

- [x] **Step 1: 写失败 IT**（直插行驱动）——看板三列差异计算正确；重发第 4 次拒绝（≤3 上限红验）；标记完成写审计且看板终态；越权（非 operator）403
- [x] **Step 2: 跑红 → 实现 → 跑绿**（含 console 看板组件测试）
- [ ] **Step 3: 组织域就绪后端到端联调收口**（真实建组织→CSV→邮件邀请〔DevLogMailSender〕→接受→看板收敛；GWT 全过留证）——**延后随阶段 4 组织域联调补验（Q-7；组织域未就绪，未自行实现组织域半边）**
- [x] **Step 4: 提交** `feat(server,console): 组织迁入工具（CSV 批量邀请/核验看板/重发上限）`（CSV 批量邀请与建组织引导随阶段 4——Q-7）

### Task 14: 双产品线边界负例与运营 runbook（US-PLT-14）

**Files:**
- Create: `uwork-server/src/test/java/com/uwork/server/it/DualProductLineIT.java`（不存在性断言）；`docs/runbooks/dual-product-line.md`（Q-9 裁定载体；对外文案口径：不设退场时间表/无强推/数据互不相通除显式导出项）
- Modify: `docs/README.md`（runbooks 导航登记——Q-9 裁定后）

**Interfaces:** 验收=US-PLT-14「不存在性」验证：①无自动迁移定时任务（Spring 全部定时任务 bean 清单断言——仅 ReconcileJob 既有任务面）；②无旧产品数据源与跨产品数据访问 bean/配置；③无强推/自动迁移端点（按 §6.9/§7.8/Q-1 已登记端点全集反向断言路由表）；runbook 文案落盘。

- [x] **Step 1: 写断言测试并跑绿**（不存在性测试：先绿为常态）；**红验**——临时注入一个自动迁移定时任务与旧库数据源 bean，断言变红，移除后复绿留证（架构 §13.7 红验规则）
- [x] **Step 2: runbook 落盘**（帮助文档侧文案口径文本一并锁定，载体随阶段 5）
- [x] **Step 3: `make guardrails` 全绿（doc-links 覆盖新文件）**；提交 `test(server): 双产品线边界不存在性负例与运营 runbook`

### Task 15: 对账管理面（US-PLT-16 运营半边）

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/billing/ReconcileQueryService.java`（三口径查询与 reply_id 三源串联）、`billing/ReconcileAdminController.java`（Q-1 端点）、`billing/AdjustmentService.java`（正向调整，Q-6 裁定口径）；`uwork-console/src/pages/reconcile/ReconcilePage.tsx`（三口径分组：每日恒等/每小时差异/未配对清单＋按 reply_id 明细下钻）、`uwork-console/src/pages/reconcile/SubjectActions.tsx`（frozen 主体恢复确认〔二次确认+影响说明〕、正向调整表单）
- Modify: `uwork-server/src/main/java/com/uwork/server/billing/ReconcileJob.java` 或 `config/`（自动运行装配——`@EnableScheduling`＋每日/每小时 `@Scheduled` 固定 cron，P-13：阶段 2 只交付方法级、无任何调度注解）
- Test: `uwork-server/src/test/java/com/uwork/server/it/ReconcileAdminIT.java`；`uwork-console/src/pages/reconcile/__tests__/*.test.tsx`

**Interfaces:**
- Consumes: 阶段 2 `ReconcileJob` 三方法（每日恒等/每小时 usage 对账/`reactivateSubject(ownerType, ownerId)`——方法级就绪、无调度装配，审核轮修正原「自动运行面已就绪」误记；本任务 HTTP 化包装 reactivate，语义不变：差异证据齐备后获授权运营确认恢复、version+1、写审计、不因充值自动恢复、已停止轮不复活；并按 P-13 补装自动运行调度——US-PLT-16「自动运行」落点）。
- Produces: `GET /api/v1/admin/reconcile/daily|hourly|unpaired`（按日期区间查询任务结果与差异清单；字段白名单元数据级）；`GET /api/v1/admin/reconcile/rounds/{reply_id}`（三源明细：网关调用记录×账本流水×调用明细按 reply_id 串联——REQ-QUALITY-06）；`POST /api/v1/admin/billing/subjects/{owner_type}/{owner_id}/reactivate`（operator＋二次确认＋审计）；`POST /api/v1/admin/billing/adjustments`（**仅正向**：新批次 source='compensation'＋ledger entry_type='adjust'〔Q-6〕＋审计；非正向/主体不存在 `ADJUSTMENT_INVALID`；不改历史流水——UPDATE/DELETE 触发器拦截为既有红验复验）。

- [x] **Step 1: 写失败 IT**——直插差异数据→三口径查询与 unpaired 清单命中；reply_id 三源明细串联完整（直插调用记录/流水/明细各一行）；frozen 主体恢复后 status=active、version+1、审计行、且恢复不复活已停止旧轮（复验阶段 2 口径）；调整仅正向（负值/零拒绝）、调整批次与流水同事务、历史流水未被修改（触发器红验复验）；报表响应无正文字段（白名单断言）；调度装配存在性断言（每日/每小时 `@Scheduled` 注册在案，IT 不依赖调度触发——P-13）
- [x] **Step 2: 跑红 → 实现 → 跑绿**（含 console 组件测试）
- [x] **Step 3: 提交** `feat(server,console): 对账管理面（三口径报表/主体恢复/正向调整）`

### Task 16: L7 后端半边 E2E 与验收门（含验证报告）

**Files:**
- Create: `uwork-server/src/test/java/com/uwork/server/it/L7PricingIT.java`、`uwork-server/src/test/java/com/uwork/server/it/AdminPermissionIT.java`；`docs/reports/verify-phase3-platform-console-2026-11.md（历史件，已清理）`
- Modify: `Makefile`（新目标 `e2e-l7`：dev-mysql up → `mvn -q test -Dtest='L7PricingIT,AdminPermissionIT' -Dgroups=it -Dsurefire.exclude.it=`，形制对齐 e2e-l1/l5；upcoming 公告断言并入 L7——Q-8 已裁定增字段，实现载体在 T7）

**Interfaces:** 验收门＝总纲阶段 3 行：L7 后端半边（Q-3 子集）＋平台运营权限负例（Q-10 口径）＋US-PLT P0 16 条逐条 GWT。

- [x] **Step 1: L7PricingIT**——operator 发布新四维单价（新 rate_version＋物化倍率）→ `GET /api/v1/pricing` 与 `GET /api/v1/models` 同源同值（rate_version/单价一致）→ 发布前 open 的轮按旧快照结算、发布后新预检轮取新 rate_version（不追溯——历史批次金额断言不变）；分时发布→新轮按新时段价、旧轮不变；重叠发布被拦复验；upcoming 公告数据半边（随 Q-8 裁定）
- [x] **Step 2: AdminPermissionIT**——非 operator（普通登录态/无凭证/无效令牌）对 admin 全端点族采样 403/401；审计/对账/报表响应字段白名单无正文（Q-10③）；组织作用域查询无未过滤跨组织成员数据面（Q-10②）
- [x] **Step 3: `make check && make e2e-l1 && make e2e-l5 && make e2e-l7 && make poc-gateway` 全绿**（既有门无回归；console-check 已入 check 链）
- [x] **Step 4: 验证报告**——US-PLT P0 16 条逐条 GWT 归集表（每条→IT/组件测试/页面走查证据指针）；T2 护栏红验与 T14 不存在性红验证据；浏览器走查记录（架构 §13.7：与自动化分别呈现，不互相替代）；内核预算零增量登记（台账 442 行不变）；待裁定项处置状态如实登记
- [x] **Step 5: 提交** `test: 阶段 3 平台端验证报告与 L7 验收门`

---

## 范围外（明确不做，防扩张）

- US-PLT-15/18（P1：审计与用量报表完整页、组织开通观测、运营账号管理界面——§7.8 已登记 platform-role/disable/restore 端点位但不实施；首个运营账号 bootstrap 依 §7.10 P-1 由部署脚本写入，阶段 3 只落 dev 播种脚本位）。
- US-PLT-17（P0 但归阶段 5：模型参数不生效率聚合随客户端上报落地）。
- 客户端/内核消费面：市场安装流、专家同步、模型偏好四控件、价格表公告条与倍率三处展示 UI（阶段 5；本阶段交付接口半边——Q-3）。
- 组织域本体：组织实体运行时、席位/转让/解散、策略、成员管理界面（阶段 4；US-PLT-12 只做迁入编排，依赖 Q-7 时序）。
- 支付渠道与订阅购买链（阶段 4/5；public/plans 只读不含下单）。
- 制品内容级恶意代码扫描、对象存储接入、专家 SSE 失效推送（P1/演进位；扫描口径见 P-6 如实披露）。
- console 主题体系（AntD 默认 token，不建第二套主题——架构 §13.5 反面约束）；console 多语言。
- 政务栈实例化与双栈部署（阶段 7）。

## 自检结论（编写时已核）

1. **八条工作流落点**：①console 骨架（platform_role 鉴权/审计埋点）→ Task 1/2；②制品与市场目录（上架/下架/回滚/不可变/能力目录与浏览接口）→ Task 3/4；③专家发布（人设不落分发明细）→ Task 5/6；④模型配置面（US-PLT-05/06/07/08 收口直连）→ Task 7；⑤套餐面（配置＋体验套餐＋注册发放挂点〔阶段 1 P-7 预留位〕）→ Task 8/9；⑥登录配置＋邮件配置界面 → Task 10/11；⑦迁移三件套（组织迁入/旧定义转换/双产品线边界）→ Task 13/12/14；⑧对账面（复用阶段 2 ReconcileJob 与三源数据）→ Task 15。
2. **需求对齐**：US-PLT-01~14/16/19 逐条有承载（Task 1~15）；US-PLT P0 16 条 GWT 归集在 Task 16 验证报告；判据原文不复制，以 platform.md GWT＋软件设计 § 为真源；验收门对齐总纲阶段 3 行（L7〔Q-3 后端半边〕＋权限负例〔Q-10〕＋16 条 GWT）。
3. **设计对齐**：DDL（套餐/能力/专家/审计表）与计价公式、倍率口径、九项配置键不转录（§2.7.1/§5.4.2/§5.2.2/§7.2.1 唯一真源）；新增端点/错误码/邮件配置表/调整来源值全部先登记（Q-1/Q-2/Q-5/Q-6/Q-8）；已实现面与设计不一致处（antd 版本口径 Q-4、邮件配置表缺位 Q-5、admin 无鉴权现状 P-2 收口）均登记不暗改；模型配置面直连阶段 2 接口零平行实现；制品安全按总纲风险条只落登记与校验规则（安装器执行阶段 5）。
4. **范围纪律**：Q-1~Q-11 待裁定不暗定（执行前置段列明回写落位）；范围外清单含 P1/阶段 4/阶段 5/阶段 7 全部边界；全局约束（总纲 §2）隐含继承不重述。
5. **类型/接口一致性**：`AdminAuthInterceptor`/`AuditService.appendOperator`/`AuditQueryService`/`AuditChainValidator`/`CapabilityAdminService` 族/`ExpertAdminService` 族/`PlanAdminService` 族/`TrialGrantService.grantForAccount`/`AuthConfigAdminService`/`MailConfigService`/`LegacyDefinitionConverter`/`OrgMigrationService`/`ReconcileQueryService`/`AdjustmentService` 签名与端点路径在 Interfaces 固定、跨任务一致；console 公共件（http/ConfirmChange/SecretConfiguredTag）在 Task 2 产出供 4~15 消费；P-8 回归改造面写明。
6. **护栏与预算**：GUARDRAIL-06/14 扫描面已含 uwork-console/（实测）——仅缺 node_modules/dist 排除（Task 2 接线＋红验）；Makefile 增 `console-check`（入 check 链）与 `e2e-l7`；内核预算零增量（本阶段全部产出在 uwork-server/ 与 uwork-console/，台账 442 行不变）。

**审核轮修正（2026-11-20，挑剔级复核）**：①P-8/T1/环境事实既有 admin IT 影响面重核——增 FailoverIT/GatewayProxyIT/MeteringIT（无凭证播种渠道）、剔除 L5CloudIT（直插 JDBC）并去 TimeBandAdminIT 重复；②环境事实「对账已运行」为误记（无 `@Scheduled` 装配）——新增 P-13 决策、T15 补装调度；③Q-8 upcoming 字段补实现载体（T7 server 增量）；④T11 过时的「DDL 待登记」措辞清除（Q-5 执行前置已完成）；⑤T12 import 端点名对齐登记（import-confirm→import）；⑥T8 种子装载点明确（cloud_schema.sql 尾部 INSERT）；⑦新增待裁定 Q-12（US-PLT-16 每月口径 GWT 阶段归属）与 Q-13（`pricing.announce_lead_days` 管理端可改载体）；⑧T10 补 `AUTH_METHOD_DISABLED` 阶段 3 结构性不可测注记。判据覆盖复核结论：除 Q-12 所指每月口径外，16 条 P0 故事 GWT（含负例：AUTH_METHOD_DISABLED 注册侧替代、常量项拒绝、同版本拒绝、已售不可改、探活不发用户流量、审计元数据级、迁入重发上限/不迁数据红线等）在 T1~T15 均有落点。
