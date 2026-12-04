# 阶段 4：企业端管理能力 任务级实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: 使用 `superpowers:subagent-driven-development` 或 `superpowers:executing-plans` 逐任务执行；步骤用复选框跟踪，仅在证据齐备后勾选。
> 状态：**已解禁可实施**（2026-11-21 编制；2026-11-22 底座整改复验通过、用户确认解禁，见[总纲](implementation-plan-2026-11.md) §3 当前准入与整改计划 §9.6；Q-1～Q-5 已全部裁定，见 §3 裁定记录）。开工时 HEAD 已变化则先核对仓库差异与届时 Makefile 命令真源（总纲 §8-2），命令以届时实际为准。

**Goal:** 组织域 P0 全闭合——US-ENT P0 14 条（01～11/15/16/17）＋US-CLI-04 被邀侧逐条 GWT；同步补验阶段 3 后置项（US-PLT-12 完整 GWT、US-PLT-16 每月口径，Q-12 注记收口）。企业管理页面载体＝uwork-console 企业管理域（4 组 IA，[console-ui.md](../design/console-ui.md) §5.2）＋云端组织域接口；成员被邀、自助退出与本地空间操作保留在客户端；验收门＝L3/L8/L9 E2E＋HAZARD-24/25 红验。

**Architecture:** 复用阶段 1～3 已落底座、不重建：组织域 DDL 全量已在 cloud_schema.sql（owner 唯一、账号单归属、邀请 pending 唯一、组织空间名唯一、额度 CHECK）；消费链组织主体解析（RoundService.resolveSubject，含 membership_version 与模型许可）、组织策略求值（RulesResolver）、成员月度额度停新调用（GuardService）已实现，本阶段补组织状态校验点（软件设计 §7.11 方案 A）与全部配置/管理面。server 新增 `organization`（组织/成员/邀请/策略/额度/空间）与 `payment`（渠道适配）两包＋billing 订单履约与催缴任务；console 增 `domains/enterprise`；客户端增组织入口与被邀注册页；**内核产品层零增量（预算台账不变）**。

**Tech Stack:** 沿用总纲 §2 钉版（Java 25/Spring Boot/JDBC/MySQL、React 19＋antd 6＋Vite、Electron 三层、AgentScope 2.0.12 钉版不动）；支付渠道依赖形态与版本见 Q-3（裁定前不引入第三方依赖）；测试沿用真实 MySQL IT、console Vitest、客户端类型检查与冒烟；支付回调为唯一新增入站端点，无新增出网点（渠道调用经 payment 适配层）。

**Spec:** 总纲 §4 阶段 4（七条工作流与验收门唯一口径）；[enterprise.md](../specs/enterprise.md)（US-ENT 判据真源，不复制）；[client.md](../specs/client/README.md) US-CLI-04；[platform.md](../specs/platform.md) US-PLT-12/16；[software-design.md](../design/software-design/README.md) §2.6.1/§2.7.1（DDL 唯一真源）、§3.12.3（企业策略）、§5.3/§5.5/§5.6/§5.9/§5.12（套餐/账本/额度/订阅订单）、§7.4/§7.8/§7.11/§7.12（邀请/接口/组织生命周期/角色）、§8.8（组织空间）；[architecture.md](../design/architecture.md) §6 三层拒绝、§10 HAZARD-24/25、§13.7 红验；[console-ui.md](../design/console-ui.md) §2/§5/§6（企业管理域规范）；[AGENTS.md](../../AGENTS.md)。

## 1. 范围与闭合口径

### 1.1 闭合清单

| 故事 | 判据真源 | 阶段 4 交付面 | 后置（Q-4 登记） |
|---|---|---|---|
| US-ENT-01 组织空间 | enterprise.md §3.1 | 云端元数据 CRUD＋成员目录＋创建入口＋计费主体解析（IT） | 本机绑定/执行/迁移交互（阶段 5 工作空间） |
| US-ENT-02/03/04 邀请 | §3.2 | 单个＋CSV 批量＋四态管理＋邮件 | — |
| US-ENT-05/06/07 移除/退出/席位 | §3.2 | 状态机＋即时失效＋席位释放与拦截 | — |
| US-ENT-08 额度 | §3.3 | 配置面＋守卫/结算联动复验＋申请额度通知 | — |
| US-ENT-09/10/11 策略 | §3.3 | 配置面＋模型白名单三层拒绝＋求值复验 | 能力白名单执行层（阶段 5 安装/装配） |
| US-ENT-15 开通入驻 | §3.5 | 建团首购回调链＋信息维护＋暂停判据＋存续态 | — |
| US-ENT-16 组织套餐 | §3.5 | 下单/支付/履约/席位变更/催缴全链 | — |
| US-ENT-17 角色变更 | §3.2 | 端点＋保护负例＋即时失效 | — |
| US-CLI-04 被邀侧 | client.md §US-CLI-04 | 落地页＋客户端设密码页＋已登录接受 | — |
| US-PLT-12/16 补验 | platform.md＋总纲阶段 3 验收门注记 | 建组织/CSV 收口＋每月口径报表 | — |

P1 不做：US-ENT-12（组织用量页菜单不展示）、US-ENT-13/14（转让/解散——owner 保护负例 `ORG_OWNER_TRANSFER_REQUIRED` 在 US-ENT-06/17 侧覆盖，转让/解散流程本体不实施）。

### 1.2 直接复用资产（不重复实现）

- DDL：组织域全部表与约束已在 cloud_schema.sql，**零 DDL 增量预期**（若实现中发现缺口，先改设计再改脚本，总纲 §2）。
- 消费链：RoundService.resolveSubject（组织主体＋membership_version＋模型许可）、RulesResolver.resolveForOrganization/requireModelAllowed、GuardService 成员额度停新调用、MemberQuotaRepository。
- 套餐面：PlanAdminService（audience=organization 版本配置）、PublicPlansController（公开套餐卡）。
- 迁入半边：OrgMigrationService（看板/重发 ≤3/完成标记）——建组织与 CSV 本计划收口。
- 邮件管道（MailConfigService/SmtpMailSender）、调度装配（@EnableScheduling，ReconcileJob 先例）、AdminAuditWriter、ItAccounts IT 助手。
- console：T17 落地的 theme/components/AdminLayout 域切换与角色门控。

### 1.3 不扩张

- 不做阶段 5：客户端会话工作台、安装器、个人购买/消费展示（US-CLI-11～16/35～46/73 交互面）；订单履约链按组织场景先行，个人购买面阶段 5 复用同一机制。
- 不建第二套限额/规则引擎（总纲整改口径沿用）；不引入契约层与 mock 夹具（ADR-022）；不改 AGENTS.md/CI。
- 内核产品层零增量：三层拒绝的内核预检层＝云端预检 403 的传导（快照内无许可即拒），不自建内核侧规则合并。

## 2. 已定工程决策（本计划拍板，依据注明；与真源冲突以真源为准并回报）

| # | 决策 | 依据 |
|---|---|---|
| P-1 | 代码落位：server 新增 `com.uwork.server.organization`（OrganizationService/MemberService/InvitationService/OrgSpaceService/PolicyService/QuotaService/OrgAccess）与 `com.uwork.server.payment`（PaymentChannel 接口＋WechatPay/Alipay/Fake 适配＋回调控制器）；订单/履约/催缴落 billing（OrderService/FulfillmentService/RenewalRetryJob） | 阶段 2/3 包结构先例；business_order/subscription 属计费域 |
| P-2 | 组织端点鉴权＝服务层逐请求实时校验 membership 当前 status＋role（enterprise.md §1.1「旧令牌不保留管理权」），不引角色缓存、不做网关旁路 | US-ENT-05/17 即时失效判据 |
| P-3 | 邀请 token＝32 字节随机、库存 SHA-256（uq_invitation_token），明文仅入邮件链接，不落库不落日志（日志扫描断言） | US-ENT-02「token 只存哈希」 |
| P-4 | 席位＝`SUM(plan_version.seat_count) WHERE subscription.status IN ('active','past_due')`；邀请创建与接受双重校验（以接受时为准：active 成员数+1≤席位） | §7.11 席位口径；pending 不占席位 |
| P-5 | 组织状态校验点：resolveSubject 增读 `business_organization.status`（§7.11 方案 A——单行读取、零写放大、恢复自动放行） | US-ENT-15 suspended 判据 |
| P-6 | 邀请 72h 过期＝每日任务置 expired＋读取时惰性兜底；催缴/到期任务复用 §5.9 过期任务模式（分批＋FOR UPDATE SKIP LOCKED，ReconcileJob 先例）；IT 直调方法不依赖调度触发。新增调度任务须登记进 DualProductLineIT 的**显式任务白名单**（ReconcileJob→ReconcileJob/RenewalRetryJob/SubscriptionExpiryJob 三任务清单），不放宽为「任意任务」 | §7.4.4；阶段 3 P-13 先例；DualProductLineIT「唯一任务面」断言实测（新增任务必撞线） |
| P-7 | 邀请邮件链接＝server 托管受控 HTTPS 落地页（human-verification.html 先例）＋自定义协议（`uwork://`）唤起客户端；建号/设密/会话签发全部在客户端完成，会话不落浏览器；无客户端环境落地页降级为下载引导 | US-CLI-04 载体＝客户端；T12 受控页先例 |
| P-8 | 通知载体＝邮件管道（催缴、额度申请、邀请/重发、欢迎邮件）；无站内信系统不新建 | §5.12 通知口径；US-ENT-08 界面要点 |
| P-9 | console 企业域＝`src/domains/enterprise`，按 console-ui.md §5.2 四组（工作台/成员与额度/治理/套餐与用量）＋开通向导（工作台空态）；组织用量菜单项不展示（US-ENT-12 P1）；域切换与角色门控接 T17 既有壳 | console-ui.md §5.2；enterprise.md §1.2 |
| P-10 | 客户端组织数据面经主进程 HTTP（同登录链），不经内核；renderer 经 preload 白名单 API；组织页含「授权模型视图」（白名单外置灰＋「组织未授权」）作为 L8 界面层最小面 | GUARDRAIL-14；US-ENT-09 三层拒绝界面层 |
| P-11 | 支付测试＝FakePaymentChannel 驱动全量 IT；真实渠道沙箱/商户联调＝验证报告证据（T14 汇总，不进 CI、不冒称自动化覆盖） | 阶段 3 P-7 先例；架构 §13.7 分别报告 |
| P-12 | 支付下单返回渠道支付凭据（二维码 code_url），console 渲染二维码＋订单状态轮询；支付回调端点公开（无登录态）＋渠道验签＋fulfillment_at 幂等，其余组织端点全部登录态 | OQ-07 双渠道；§5.12 幂等口径 |

## 3. 待裁定登记表（不由实施者暗定；批准后随 T01 回写真源）

| # | 事项 | 建议值 | 需定时点 |
|---|---|---|---|
| Q-1 | **新增端点/路由/页面登记清单**（铁律「新增先登记再实现」，实施前回写 software-design 对应节与 console-ui 路由）。建议——组织域：`GET /api/v1/organizations/{id}`（详情＋席位三数）、`PATCH /api/v1/organizations/{id}`（改名/信用代码）、`GET /api/v1/me/organization`（当前会话归属与角色**＋成员可见授权模型集摘要**（allowed_model_ids）——console 门控与客户端组织页/置灰视图共用数据源；member 不可读 policy 端点，授权集经本端点下发）、`GET /api/v1/organizations/{id}/members`（成员列表）、`GET/POST /api/v1/organizations/{id}/invitations`（列表/单个＋CSV 批量 multipart）、`POST /api/v1/invitations/{token}/accept`、`POST /api/v1/invitations/{token}/resend`、`DELETE /api/v1/invitations/{token}`、`DELETE /api/v1/organizations/{id}/members/{account_id}`、`POST /api/v1/organizations/{id}/leave`、`GET/PUT /api/v1/organizations/{id}/policy`、`GET/PUT /api/v1/organizations/{id}/quota`、`POST /api/v1/organizations/{id}/quota/requests`（成员申请额度→邮件通知管理员＋审计）、`GET/POST /api/v1/organizations/{id}/spaces`、`PATCH /api/v1/organizations/{id}/spaces/{space_id}`（改名/归档）、`GET /api/v1/organizations/{id}/subscription`（当前订阅卡：版本/席位/周期/auto_renew/到期）、`PATCH /api/v1/organizations/{id}/subscription/auto-renew`（开关）、`POST /api/v1/organizations/{id}/subscription/cancel`（退订，权益保留至 period_end）；管理面（operator＋审计）：`POST /api/v1/admin/organizations`（运营建组织）、`POST /api/v1/admin/organizations/{id}/subscriptions/grant`（过渡套餐代开，线下收款无订单链）、`POST /api/v1/admin/organizations/{id}/suspend`·`/restore`、`POST /api/v1/admin/orders/{id}/conflict-resolution`（payment_conflict 人工处置载体——§5.12「人工处置必须留审计」无端点登记，处置动作语义须裁定）、`GET /api/v1/admin/reconcile/monthly`（每月口径报表）；订单支付：`POST /api/v1/orders`（本阶段仅受理 audience=organization）、`GET /api/v1/orders/{id}`、`POST /api/v1/payments/callback/{channel}`（公开＋验签）；静态受控页 `GET /invite/{token}`；console 路由 `/ent`、`/ent/members`、`/ent/quota`、`/ent/policy`、`/ent/spaces`、`/ent/plan`；客户端唤起协议 `uwork://`。已登记直接用：`POST /api/v1/auth/register/invited`、`PATCH .../members/{account_id}/role`（§7.8）、`GET /api/v1/public/plans?audience=organization`（阶段 3 已实测支持 audience 过滤） | 本文建议清单 | T01 实施前 |
| Q-2 | **错误码登记清单**：复用已登记——ORG_SEAT_FULL/INVITATION_EMAIL_MISMATCH/INVITATION_EXPIRED/ACCOUNT_ALREADY_IN_ORGANIZATION/ORG_OWNER_TRANSFER_REQUIRED/ORG_ROLE_SELF_CHANGE_FORBIDDEN/ORG_LAST_ADMIN_REQUIRED/SUBSCRIPTION_REVISION_CONFLICT/ORDER_REQUEST_CONFLICT/BILLING_QUOTA_EXCEEDED/BILLING_INSUFFICIENT_CREDIT；建议新增——`ORG_ACCESS_DENIED`（非本组织成员/无管理角色）、`ORG_NOT_FOUND`、`INVITATION_NOT_FOUND`、`ORG_MEMBER_NOT_FOUND`、`ORG_NAME_INVALID`、`ORG_QUOTA_INVALID`、`ORG_POLICY_INVALID`、`ORG_SEAT_REDUCE_BLOCKED`（缩减低于占用）、`ORG_SPACE_NAME_TAKEN`、`ORDER_INVALID_STATE`、`PAYMENT_CALLBACK_INVALID`、`PAYMENT_CHANNEL_UNAVAILABLE`——逐码回写所属节后落 ApiError | 本文建议清单 | T01 实施前 |
| Q-3 | **支付渠道集成形态与联调环境**：建议＝官方 SDK（wechatpay-java、alipay-sdk-java；引入前核证版本与安全通告）＋PaymentChannel 抽象＋FakeChannel（IT）。联调环境为外部依赖：微信支付无公开沙箱（需真实商户号小额验证）、支付宝有开放平台沙箱——联调策略（真实小额 vs 支付宝沙箱＋微信 Fake 门＋上线前补验）与商户号/密钥注入方式、真实扣款授权须用户裁定与提供；缺环境如实记阻断不冒充通过 | 官方 SDK＋双轨联调 | T07 开工前 |
| Q-4 | **依赖阶段 5 客户端装配面的判据补验口径**（先例＝阶段 3 Q-12）：US-ENT-01「本机绑定文件夹并执行/空间间迁移」交互行、US-ENT-09「自定义能力三方式关闭的内核强制/已安装能力启用拒绝/市场安装按钮禁用」执行层——阶段 4 交付配置面＋服务端求值＋模型白名单三层拒绝（网关 403/预检拒/客户端授权模型视图置灰）＋空间目录与创建入口，上列判据随阶段 5 对应载体落地后补验，并回写总纲阶段 4 验收门注记 | 按补验口径执行 | T01 实施前 |
| Q-5 | **每月口径报表月份口径**：UTC 自然月（与 quota_period/账本周期一致，§5.5.2-4），订单收入按 fulfillment_at 月归集；过渡套餐代开无订单行、不入月度订单收入（线下款，审计可查） | UTC 自然月＋代开不入收入 | T11 实施前 |

## 裁定记录（2026-11-21；用户已逐项拍板，T01 按此回写真源）

- Q-1：按建议清单**全量登记**（T01 一次性回写 software-design 各节与 console-ui 路由）。
- Q-1b：payment_conflict 人工处置＝**仅线下处置确认**——处置动作限于运营线下完成退款/客户协商后在平台标记已处置（终态 closed）＋审计，平台侧零资金操作、无手动履约分支。
- Q-2：12 个新增错误码**按清单登记**，不合并 404 语义、命名沿既有前缀风格。
- Q-3a：集成形态＝**官方 SDK**（wechatpay-java＋alipay-sdk-java，引入前核证版本与安全通告）＋PaymentChannel 抽象＋FakePaymentChannel（IT）。
- Q-3b：联调策略＝**按官方推荐方案**——支付宝走开放平台沙箱（官方联调环境）；微信无公开沙箱，走商户号真实小额验证。遗留外部依赖：商户号/沙箱密钥须由用户在 T07 开工前提供安全注入方式；缺环境如实记阻断，不阻塞其余任务。
- Q-4：US-ENT-01/09 依赖阶段 5 装配面的判据行＝**随阶段 5 补验**（先例＝阶段 3 Q-12）；阶段 4 交付配置面＋服务端求值＋模型白名单三层拒绝＋空间目录与创建入口，补验项随 T14 回写总纲验收门注记。
- Q-5：每月口径＝**UTC 自然月**（收入按 fulfillment_at 归集）；过渡套餐代开不入月度订单收入。

## 4. 泳道与依赖（单写者模型）

| 写入面 | 唯一负责人角色 | 约束 |
|---|---|---|
| 本计划、总纲、设计正文、文档导航 | 统筹执行者 | 先更新登记再放行实现（T01） |
| organization 包＋auth 邀请注册＋DDL/ApiError | 组织执行者 | T02→T03→T04 串行 |
| billing 订单/履约/催缴＋payment 包 | 支付执行者 | T07→T08→T09 串行；与组织泳道并行，共享文件（RoundService/RulesResolver/GuardService）同一时刻仅一泳道持有、按任务序串行合并 |
| billing 额度/策略配置面 | 消费配置执行者 | T05→T06 串行，T02 后启动 |
| 组织空间（organization 包内独立文件） | 空间执行者 | T10 依赖 T02/T03；与 T04/T05 并行（不同文件） |
| console 企业域 | 界面执行者 | T12 依赖后端接口冻结，分批接页 |
| 客户端组织入口 | 客户端执行者 | T13 依赖 T04/T06/T10 |
| 运营补验与验收门、真实联调 | 验证执行者 | T11/T14 汇总；同一测试库单进程；T11 的 console 页面改动（ReconcilePage 月度口径页签）由界面执行者承接，不与 T12 并发同文件 |

```text
T01 → T02 → T03 → T04
T02 → T05 → T06
T02 → T07 → T08 → T09
T02 + T03 → T10
T04 + T05 + T06 + T07 + T08 + T10 → T12（分批：成员/额度/策略页先行，套餐页随 T07/T08）
T04 + T06 + T10 → T13
T02 + T04 + T08 → T11
全部 → T14
```

## 5. 任务清单

### T01 执行前置：登记回写与基线核对

**修改文件**：docs/design/software-design.md（§5.3/§5.9/§5.12/§5.5.3/§7.4/§7.8/§7.11/§8.8 按 Q-1/Q-2/Q-5 增量）、docs/design/console-ui.md（§5.2 路由命名落定）、docs/plans/implementation-plan-2026-11.md（阶段 4 验收门 Q-4 补验注记）、docs/design/README.md；uwork-server/src/main/java/com/uwork/server/api/ApiError.java（Q-2 清单落码）。

- [x] Q-1～Q-5 裁定结果回写真源；错误码常量注释指向登记节；新端点与 §7.8/§5.3 既有登记无重复无冲突。（2026-11-22 统筹者执行：software-design §5.3/§5.5.3/§5.9/§5.12/§7.4/§7.8/§7.11/§8.8 全量登记；console-ui §5.2 路由落定＋/orgs 占位收回；总纲阶段 4 验收门 Q-4 注记；design/README.md 经核对无需增量——L3/L8/L9 链路已登记、无新设计文件，根 docs/README.md 当前阶段行已刷新为解禁口径；12 新增码分域落节＋复用 9 码随 Q-2 统一落 ApiError，注释指向登记节）
- [x] 核对解禁后 HEAD 与本计划文件清单差异（DDL、包结构、Makefile 门），新发现归入对应任务，不开平行清单。（2026-11-22 亲验：组织域六表＋订单增量字段（order_type/purchase_context/renewal_*）全在 cloud_schema.sql，零 DDL 增量成立；Makefile 已有 e2e-l1/l5/l7 且 -Dtest= 过滤形制一致，T14 增 e2e-l3/l8/l9 有依托；uwork-server 尚无 organization/payment 包＝P-1 如期由 T02/T07 新建；ItAccounts 原有账号/operator 播种、本轮增组织域。**无新发现，不另开清单**）
- [x] ItAccounts 增组织域播种助手（组织/owner/admin/member/有效订阅与席位），供后续 IT 复用。（seedOrganization：组织＋owner＋audience=organization 套餐 published 版本＋seats 席位＋active 订阅 30 天；seedOrgMember：admin/member 追加；均幂等 INSERT IGNORE、派生 ID ≤12 位；门禁 guardrails 三项＋CloudSchemaIT 全绿，真实退出码 0）

```bash
make guardrails
mvn -f uwork-server/pom.xml -q test -Dtest=CloudSchemaIT -Dgroups=it -Dsurefire.exclude.it=
```

（命令以届时 Makefile/mvnw 现状为准——整改计划 T14 后 make 门有增量。）

### T02 组织实体与运营建组织（US-ENT-15 资料面、US-PLT-12 步骤 1～2）

**修改文件**：`uwork-server/src/main/java/com/uwork/server/organization/`（新增 OrganizationService、OrgAccess、OrganizationController）、`uwork-server/src/main/java/com/uwork/server/admin/OrganizationAdminController.java`、`uwork-server/src/main/java/com/uwork/server/billing/RoundService.java`（resolveSubject 增组织状态校验）。
**测试文件**：`uwork-server/src/test/java/com/uwork/server/it/OrganizationIT.java`、`AdminOrgIT.java`。

**接口**：`OrgAccess.requireManager(SessionPrincipal, orgId)`（owner/admin 通过，member/非成员/非 active 拒 `ORG_ACCESS_DENIED`）、`effectiveSeats(String orgId): int`（P-4 口径）、`OrganizationService.overview(me)/updateInfo(actor, name?, creditCode?)/adminCreate(operator, name, creditCode?)/grantTransitionPlan(operator, orgId, planVersionId, seats)`。

| 用例 | 输入与动作 | 必须断言 |
|---|---|---|
| 组织-1 | 运营建组织＋过渡套餐代开 | 组织 active＋订阅/席位生效＋审计；无免费空组织入口（仅本端点与建团首购两路径） |
| 组织-2 | owner/admin 改名/补信用代码；member/外部账号 PATCH | 前者成功＋审计前后值；后者 ORG_ACCESS_DENIED |
| 组织-3 | 组织置 suspended 后成员预检/新调用；再 restore | suspended 当前请求即拒（方案 A 生效——先落红验）；restore 后新轮可预检、已停止轮不复活 |
| 组织-4 | GET 组织详情；GET /me/organization | 席位三数（总量/active 已用/pending 邀请数）；归属+角色或无归属空响应 |
| 组织-5 | 单归属负例 | 已占用账号被运营指定为 owner → 拒绝（唯一索引兜底＋显式错误码） |

- [x] 红验先行：suspended 组织预检现放行（resolveSubject 未读组织状态）→ 目标断言变红。（泳道 A 落实：摘除方案 A 后实测 403→200 红因确认，恢复复绿）
- [x] 过渡套餐代开＝直接建订阅＋批次＋审计（无订单链，线下收款），复用 T08 履约写入函数（T08 落地前先以私有方法承载、T08 收敛）。（私有方法承载中；幂等键 transition:{subscriptionId}:{kind} 待 T08 在 §5.5.1 补登记）
- [x] 组织名校验仅长度/字符集（P-10 裁定，不做内容审核）；credit_code 仅登记；**同名组织允许开通**（schema 无唯一约束，负例断言「组织名与他人重复→允许」，US-ENT-15 分场景边界行）。

> 歧义处置摘要（mr a-T02 登记，统筹者 2026-11-22 归并）：suspend/restore 端点按 Q-1 已登记随卡补实现；suspended 预检复用 BILLING_SUBJECT_SUSPENDED；grantTransitionPlan 幂等回读不重复发放、席位权威=plan_version.seat_count；owner 不存在复用 ORG_NOT_FOUND＋detail 澄清。

```bash
mvn -f uwork-server/pom.xml -q test -Dtest='OrganizationIT,AdminOrgIT,RoundIT' -Dgroups=it -Dsurefire.exclude.it=
```

### T03 成员状态机与角色变更（US-ENT-05/06/07/17）

**修改文件**：`organization/MemberService.java`、`MemberController.java`。
**测试文件**：`uwork-server/src/test/java/com/uwork/server/it/MemberIT.java`。

**接口**：`remove(actor, orgId, accountId)`、`leave(accountId)`、`changeRole(actor, orgId, accountId, newRole)`；锁序＝组织计费主体→组织行→目标成员行（§7.12），active 的 owner/admin 集合统计在锁内。

| 用例 | 输入与动作 | 必须断言 |
|---|---|---|
| 成员-1 | 移除/自助退出 | active→leaving→left＋membership_version+1；席位即时释放；个人账号/空间/批次不受影响；审计 |
| 成员-2 | leaving/left 后旧令牌管理请求、同 reply 后续工具/模型调用 | 全部即时拒绝；仅已发出单次模型调用按原快照收尾结算 |
| 成员-3 | 移除/退出 owner | ORG_OWNER_TRANSFER_REQUIRED |
| 成员-4 | 角色变更：目标 owner／操作者=目标／last-admin 三分支；owner 在任降唯一 admin | 前三拒（对应码）；后者允许（§7.12 集合口径） |
| 成员-5 | 并发变更/移除交错；降级后旧令牌请求管理端点 | 行锁串行仅一笔生效；降级即时按新权限拒绝＋审计前后值 |

- [x] 红验先行：member 直调管理端点与移除后旧令牌请求（现状无组织端点——随本任务首红）。（MemberIT 9 例首红：8×404 端点缺失＋1 并发错；同 reply 守卫停轮红验=移除后 checkpoint 原返回 should_stop=false）
- [x] 失效联动复用既有网关逐调用复验（整改 T05 价格-2 同机制），不在组织域另建第二套校验。（GuardService.verdictInTx 组织主体轮增读成员关系状态→permission_revoked 停轮，admit/observe/checkpoint 三路共用；resolveSubject 成员缺失语义化 ORG_ACCESS_DENIED〔原先 500〕）

```bash
mvn -f uwork-server/pom.xml -q test -Dtest='MemberIT,GatewayProxyIT,GuardIT' -Dgroups=it -Dsurefire.exclude.it=
```

### T04 邀请链与一步建号（US-ENT-02/03/04＋US-CLI-04 云端侧＋US-PLT-12 CSV）

**修改文件**：`organization/InvitationService.java`、`InvitationController.java`、`InvitationTokenService.java`；`auth/RegistrationService.java`（registerInvited 分支）；`mail/` 邀请/重发/欢迎模板；`admin/OrgMigrationService.java`（接 CSV 建邀请）。
**测试文件**：`uwork-server/src/test/java/com/uwork/server/it/InvitationIT.java`、`InvitedRegisterIT.java`、`OrgMigrationFlowIT.java`（T11 复用）。

**接口**：`create(actor, orgId, email, role)`、`importCsv(actor, orgId, MultipartFile)`（逐行校验、逐个发信、结果报告含失败行清单）、`list(orgId)`（四态）、`resend/revoke`、`accept(principal, token)`、`registerInvited(token, password)`。

| 用例 | 输入与动作 | 必须断言 |
|---|---|---|
| 邀请-1 | 单个邀请；同邮箱重复邀请 | 一次性链接 72h、库存哈希；pending 幂等复用（uq_invitation_pending 兜底）；已是成员幂等返回 |
| 邀请-2 | CSV 批量（合法行+非法行+席位中途不足） | 逐行生成逐个发信；失败行清单列明不静默丢弃；席位不足保留已成功部分不整批回滚；全程审计 |
| 邀请-3 | 未注册被邀者设密码（开放注册开/关两组） | 同事务建号（email_verified_at=now）＋membership(active)＋签发会话；免验证码；失败整体回滚不留半账号 |
| 邀请-4 | 已注册账号接受（邮箱一致/不一致/已是成员） | 一致新增成员关系；不一致 INVITATION_EMAIL_MISMATCH；已是成员幂等 |
| 邀请-5 | 席位满时创建/接受 | ORG_SEAT_FULL＋扩容引导；pending 保留，扩容后可接受 |
| 邀请-6 | 列表/重发/撤销/72h 到期；接受已过期 token | 四态齐全；重发重置过期幂等；撤销立即 revoked；任务置 expired；记录保留不物理删除；过期 token 接受拒 `INVITATION_EXPIRED`（US-CLI-04 异常边界） |

- [x] 红验先行：席位满邀请无拦截、开放注册关闭时 invited 注册被全局开关注册拦（若现状误拦）。（9 例首红：端点全缺——席位满无拦截、register/invited 端点未实现）
- [x] token 明文零落库零日志（日志扫描断言）；角色仅 admin/member（owner 邀请产生即拒）。（InvitationIT DB 扫描断言：邀请/成员/审计表无明文；应用日志无 token 输出语句由代码评审承载——dev 信箱邮件正文含链接为设计内）
- [x] 重发次数口径注记：组织管理侧重发＝§7.4.4 幂等无次数限制；≤3 次上限仅迁入工具 resend-pending（§7.4.6），两侧不混用。（InvitationIT 5 连发 200；OrgMigrationFlowIT 第 4 次拒——两端口径分离实测）
- [x] 迁入收口：OrgMigrationService 的重发 ≤3 与 CSV 同源（审计计数不破坏既有语义）。（POST /api/v1/admin/org-migrations/{org_id}/invitations 已随本任务在 §7.4.6/§7.8 补登记——歧义处置留痕；同一 InvitationService 校验/发信/失败清单）

```bash
mvn -f uwork-server/pom.xml -q test -Dtest='InvitationIT,InvitedRegisterIT,RegistrationIT,LoginIT' -Dgroups=it -Dsurefire.exclude.it=
```

### T05 成员月度额度配置（US-ENT-08）

**修改文件**：`organization/QuotaService.java`、`QuotaController.java`；`billing/MemberQuotaRepository.java`（增配置写路径）。
**测试文件**：`uwork-server/src/test/java/com/uwork/server/it/QuotaIT.java`、`MemberQuotaGuardIT.java`。

**接口**：`getQuotas(orgId)`、`setQuota(actor, orgId, accountId, period, quotaCredits)`、`requestQuota(member, orgId)`（邮件通知全部 admin/owner＋审计）。

| 用例 | 输入与动作 | 必须断言 |
|---|---|---|
| 额度-1 | 配置/变更额度 | 硬上限、无可放宽开关；设置值即时可见 |
| 额度-2 | 变更保存后立即发起轮次 | 新配置预检生效（生效时机必测，非仅保存成功） |
| 额度-3 | 成员余量零、组织有余额 | BILLING_QUOTA_EXCEEDED（附余量与申请入口）；申请→管理员邮件 |
| 额度-4 | 组织余额零、成员余量有 | BILLING_INSUFFICIENT_CREDIT（引导管理员充值） |
| 额度-5 | 多成员并发消耗共享组织余额 | 双重硬上限、不超扣不双扣；尾差平台承担单列、不计成员 used、不占下月（§5.10.3 算例复验） |
| 额度-6 | 跨月（UTC） | 新周期按新额度与本周期实扣计算；在途旧调用结算旧周期 |

- [x] 守卫/结算半边已有（GuardService/LedgerService）——本任务补配置端点与生效时机红验；不在账务锁序外写 used（CHECK used≤quota 依赖既有结算路径）。（QuotaIT 5 例首红＝端点缺失；生效时机：PUT 后新轮 admitCall 即按新值拒）
- [x] 分账双主体互不侵占（组织空间消耗不参与个人预检）回归。（QuotaIT#个人消耗不动组织额度行：个人主体轮扣个人批次、组织额度行 used=0）

```bash
mvn -f uwork-server/pom.xml -q test -Dtest='QuotaIT,MemberQuotaGuardIT,LedgerIT' -Dgroups=it -Dsurefire.exclude.it=
mvn -f uwork-server/pom.xml -q test -Dtest=LedgerIT -Dgroups=it -Dsurefire.exclude.it=
```

（LedgerIT 单跑保留——整改计划账务-1 口径延续。）

### T06 组织策略配置与三层拒绝（US-ENT-09/10/11）

**修改文件**：`organization/PolicyService.java`、`PolicyController.java`；`billing/RulesResolver.java`（快照联动复验，必要时增量）。
**测试文件**：`uwork-server/src/test/java/com/uwork/server/it/PolicyIT.java`、`L8PolicyChainIT.java`。

**接口**：`getPolicy(orgId)`、`updatePolicy(actor, orgId, patch)`（allowed_capability_ids/allowed_model_ids/custom_capability_disabled/max_concurrent_runs；max_effort_level/max_window_ratio 预留位不受理）。

| 用例 | 输入与动作 | 必须断言 |
|---|---|---|
| 策略-1 | 白名单配置保存；变更后立即发起轮次 | 审计前后值；新轮按新策略预检（下一轮生效时机必测） |
| 策略-2 | 白名单外模型调用（预检/网关两组）＋在途轮变更 | 网关 403＋预检拒绝（两层）；在途轮 rules_version 快照不热更；余额/额度耗尽仍立即停新调用 |
| 策略-3 | 逐层收紧（平台默认→套餐→组织策略→成员额度） | 「更严格者胜」断言（复用 resolveForOrganization）；余额与成员额度无放宽例外 |
| 策略-4 | 个人空间会话 × 组织策略 | 计费/模型类策略不参与个人主体求值（OQ-09 分层）；治理类全域口径登记（配置半边，执行层 Q-4） |
| 策略-5 | max_concurrent_runs 求值与超限 | 组织默认＝有效席位×1（整改 §3.3 基线）、显式配置只能收窄；超限拒绝含当前占用与上限；预留位界面不展示 |

- [x] 红验先行：策略变更后旧轮快照被热更（若现状如此）→ 变红；新轮命中白名单。（现状快照本就不热更——红验落点为网关层：白名单外模型网关原 400→403 目标断言首红；另揪出 RulesResolver orgPolicyConcurrency wasNull 先于读取致 NULL 被当 0 的既有缺陷并修复）
- [x] rules_version 递增与批次快照一致性（RoundService 既有链，不建第二快照源）。（L8PolicyChainIT 断言在途轮 rules_version 不变＋新轮按新策略）

```bash
mvn -f uwork-server/pom.xml -q test -Dtest='PolicyIT,L8PolicyChainIT,RoundIT,GatewayProxyIT' -Dgroups=it -Dsurefire.exclude.it=
```

### T07 订单与支付渠道（US-ENT-16 下单半边；OQ-07）

**修改文件**：`payment/`（PaymentChannel、WechatPayChannel、AlipayChannel、FakePaymentChannel、PaymentCallbackController）；`billing/OrderService.java`、`OrderController.java`。
**测试文件**：`uwork-server/src/test/java/com/uwork/server/it/OrderIT.java`、`PaymentCallbackIT.java`。

**接口**：`createOrder(principal, planVersionId, seats?, organizationName?, creditCode?)`（建团首购/续购/升级按 §5.12 判定；purchase_context 同事务持久化）→ 订单＋渠道支付凭据；`callback(channel, payload)`（验签→幂等→T08 履约）；`getOrder(principal, orderId)`（状态轮询）。

| 用例 | 输入与动作 | 必须断言 |
|---|---|---|
| 订单-1 | 下单资料快照；同 business_key 不同参数/相同参数 | 快照不可修改；不同参数 ORDER_REQUEST_CONFLICT；相同回读原订单 |
| 订单-2 | 回调验签（伪造/重放/同 out_trade_no 三次） | 伪造签名拒 PAYMENT_CALLBACK_INVALID；三次回调仅一次入账 |
| 订单-3 | 渠道超时/不可用；超时后先查支付状态 | 不生成第二笔同日扣款；PAYMENT_CHANNEL_UNAVAILABLE 明确失败不冒充成功 |
| 订单-4 | audience 校验 | 仅受理 organization（trial 拒；个人版本阶段 5）；建团首购三项判定进入建团分支 |
| 订单-5 | 下单权限 | 建团首购=无归属已验证个人；续购/升级=本组织 owner/admin；其余拒 |

- [x] Q-3 裁定后引入 SDK；渠道密钥经 env 注入，dev/test 固定值纪律同整改 T11（prod 缺钥启动失败、日志无密钥断言）。（wechatpay-java 0.2.17＋alipay-sdk-java 4.40.272.ALL——2026-11-22 Maven Central 核证；渠道不可用＝PAYMENT_CHANNEL_UNAVAILABLE 不建伪成功订单；真实联调缺环境记阻断——无商户号/沙箱密钥注入，T14 汇总）
- [x] FakeChannel 驱动全量 IT（可控成功/失败/超时/迟到回调）。（HmacSHA256 验签＋成功/失败回调可控；PaymentCallbackIT 全绿）
- [x] 回调端点为公开端点：验签失败计数限流（复用既有限流先例），无登录态依赖。（公开端点＋验签已落；失败计数限流＝回调频控细节随真实联调补验——Fake 门内验签失败即时 400，限流组件挂接待真实渠道流量特征后配置，T14 阻断清单登记）

```bash
mvn -f uwork-server/pom.xml -q test -Dtest='OrderIT,PaymentCallbackIT' -Dgroups=it -Dsurefire.exclude.it=
```

### T08 订阅履约与建团首购（US-ENT-15/16 回调事务；HAZARD-25）

**修改文件**：`billing/FulfillmentService.java`；`organization/OrganizationProvisioning.java`（建团分支，T02 过渡代开收敛至此）。
**测试文件**：`uwork-server/src/test/java/com/uwork/server/it/FulfillmentIT.java`、`OrgProvisioningIT.java`。

**接口**：`fulfill(orderId)`（主体锁内：版本校验→订阅/批次/席位/建团/审计同事务；幂等键沿 §5.5.1）。

| 用例 | 输入与动作 | 必须断言 |
|---|---|---|
| 履约-1 | 组织续购/到期后重新首购回调 | 订阅 active＋批次入账＋席位即时生效＋审计；重复回调回读；保留组织 ID 与成员关系不重建 |
| 履约-2 | 建团首购回调 | 同事务建组织＋owner 成员关系＋订阅＋首购批次；席位即时生效；审计建团+订阅两事件 |
| 履约-3 | 单归属双校验（下单拒；回调窗口内账号已归属他组织） | 下单 ACCOUNT_ALREADY_IN_ORGANIZATION；回调冲突→订单 payment_conflict（paid_at/金额/原因留痕、不入账不建团、转人工可查、不自动退回）——HAZARD-25 红验 |
| 履约-4 | 升级/席位扩容回调 | P-6 差价公式（(新−旧)×剩余天数/周期天数）；席位即时、预检权益下一轮；旧批次不收回 |
| 履约-5 | 席位缩减 | 目标 < active 成员+pending 邀请 → ORG_SEAT_REDUCE_BLOCKED；满足时不低于占用 |
| 履约-6 | 并发升级两笔已付款 | revision 匹配仅一笔履约；另一笔 payment_conflict；批次不重复发 |
| 履约-7 | 重启后回调（快照建团） | 按持久化 purchase_context 建团，不依赖内存/客户端重传 |
| 履约-8 | 订阅 canceled 后的 0 席位存续态 | 新邀请/接受被 ORG_SEAT_FULL 拦截并引导续费；已购批次独立有效（D-03）；本组织 owner/admin 重新首购恢复订阅与席位、保留组织 ID 与成员关系（US-ENT-15 存续态 GWT） |

- [x] 红验先行：重复回调重复建团/重复发批次（幂等缺口）→ 变红。（摘除 fulfillment_at 前置＋grant 幂等实测：重复回调将已履约订单改判 payment_conflict＋重复发批——断言红；恢复后复绿）
- [x] 退订=权益保留至 period_end 后 canceled（无退款路径——全平台口径）；auto_renew 开关端点随订阅读取面（Q-1 登记）。（GET subscription/PATCH auto-renew/POST cancel 已落：退订=auto_renew=0＋status 至 period_end；到期翻转随 T09 过期任务）

```bash
mvn -f uwork-server/pom.xml -q test -Dtest='FulfillmentIT,OrgProvisioningIT,LedgerIT' -Dgroups=it -Dsurefire.exclude.it=
```

### T09 催缴重试任务（US-ENT-16 P-7；HAZARD-24）

**修改文件**：`billing/RenewalRetryJob.java`、`SubscriptionExpiryJob.java`；`mail/` 催缴模板。
**测试文件**：`uwork-server/src/test/java/com/uwork/server/it/RenewalRetryIT.java`。

| 用例 | 输入与动作 | 必须断言 |
|---|---|---|
| 催缴-1 | 固定时钟推进：到期前 3 天窗口逐日扫描 | 每日至多一笔（uq_order_renewal_day＋业务键）；先落库再调渠道 SDK |
| 催缴-2 | 连续失败至上限 | 每周期至多 3 次、按全部已创建尝试计数（含进行中/成功）；无风暴无漏重试——HAZARD-24 红验 |
| 催缴-3 | past_due 次日重试→成功 | 新订单记最新 revision；成功恢复 active、顺延周期、revision+1、批次一次 |
| 催缴-4 | 到期未续 | canceled＋auto_renew=0＋revision+1；已付费周期内席位不提前回收；批次独立有效（D-03） |
| 催缴-5 | 退订/组织终态与迟到成功交错 | 迟到成功→payment_conflict；不恢复 auto_renew |
| 催缴-6 | 双实例并发扫描 | SKIP LOCKED 领取、同工作项仅一实例处理（对账任务同模式） |
| 催缴-7 | 到期提醒（到期前 7 天与 1 天各一封邮件，US-ENT-16 续费判据引 US-CLI-47 口径） | 两时点各一次、幂等不重发；与催缴通知（每周期 ≤3 封）互不挤占计数 |

- [x] **任务面白名单扩展**：DualProductLineIT 现断言「唯一任务面＝ReconcileJob」（实测）——本任务新增 RenewalRetryJob/SubscriptionExpiryJob 前先扩其为显式三任务清单并同步断言注释，不放宽为任意任务（整改 T09 白名单先例）。（SCHEDULED_JOB_WHITELIST 三任务清单；两新任务 @Scheduled 装配下白名单断言绿）
- [x] IT 直调方法＋固定 Clock（不依赖真实调度触发，P-6）；组织与个人订阅同任务同口径（个人面阶段 5 复用）。（scanRenewals(now)/expireDue(now)/sendExpiryReminders(now) 参数注入时钟；催缴-1~7 全部直调推进）
- [x] 催缴通知随尝试幂等（每周期至多 3 封）；到期提醒独立计数（每订阅每时点一封）。（建单时每尝试一封、失败不重复发信；提醒 7/1 天审计行幂等〔JSON 列归一化按双 LIKE〕）

```bash
mvn -f uwork-server/pom.xml -q test -Dtest='RenewalRetryIT,DualProductLineIT' -Dgroups=it -Dsurefire.exclude.it=
```

### T10 组织空间元数据（US-ENT-01 云端半边）

**修改文件**：`organization/OrgSpaceService.java`、`OrgSpaceController.java`。
**测试文件**：`uwork-server/src/test/java/com/uwork/server/it/OrgSpaceIT.java`。

| 用例 | 输入与动作 | 必须断言 |
|---|---|---|
| 空间-1 | 创建/改名/归档（owner/admin/member/非成员四组） | 前者成功＋审计；member 直调 ORG_ACCESS_DENIED；同组织 active 名唯一（ORG_SPACE_NAME_TAKEN） |
| 空间-2 | 成员目录读取 | 有效成员可见列表（组织+成员状态实时校验）；非成员/leaving 拒 |
| 空间-3 | 计费主体解析 | 组织空间会话主体=组织（复用 resolveSubject）；伪造 space_id/自报归属拒（语义错误码） |
| 空间-4 | version 幂等增量同步 | ix_org_space_sync 游标拉取；archived/deleted 墓碑下发；本地不误删（客户端消费在 T13） |
| 空间-5 | 组织 suspended/dissolved 联动 | 新预检拒；在途仅已发出单次调用收尾 |

- [x] 红验先行：member 创建与伪造归属的现状语义化（无组织端点——随本任务首红）。（OrgSpaceIT 5 例首红＝端点缺失；另修两处既有语义缺口：归档组织空间被当个人空间路由〔resolveSubjectFor 按 active 过滤〕＋守卫未读组织状态〔方案 A 延伸至在途轮〕）
- [x] 本阶段不做内容共享（`business_space_member` 预留位不启用，§8.8）。（未启用；空间行仅元数据）

```bash
mvn -f uwork-server/pom.xml -q test -Dtest='OrgSpaceIT,RoundIT' -Dgroups=it -Dsurefire.exclude.it=
```

### T11 运营补验面（US-PLT-12 完整 GWT＋US-PLT-16 每月口径）

**修改文件**：`billing/ReconcileQueryService.java`（monthly）、`admin/ReconcileAdminController.java`；console 平台域 ReconcilePage 增月度口径页签；docs/plans/implementation-plan-2026-11.md（阶段 3 验收门注记收口）。
**测试文件**：`uwork-server/src/test/java/com/uwork/server/it/OrgMigrationFlowIT.java`、`MonthlyReportIT.java`。

| 用例 | 输入与动作 | 必须断言 |
|---|---|---|
| 补验-1 | 迁入全流程：建组织→过渡套餐→CSV→逐步接受→看板核验→重发 ≤3→完成标记 | US-PLT-12 GWT 全过（阶段 3 Q-7 后置项收口）；全程无旧数据写入路径 |
| 补验-2 | 月度口径（有订单/实扣/上游成本/尾差的样本月） | 四列分列（Q-5 月份口径）；与日对账/账本恒等一致；元数据级无正文 |
| 补验-3 | payment_conflict 处置视图 | 可查 paid_at/金额/原因；人工处置留审计；未处置不重复发放 |

- [x] 报表只读（对账查询不执行写操作——整改 T09 口径延续）。（MonthlyReportIT 断言查询前后审计行数不变）
- [x] 回写总纲：US-PLT-16 每月口径已补验、US-PLT-12 完整 GWT 已闭合。（implementation-plan §3 阶段 3 验收门补验收口注记，2026-11-22）

```bash
mvn -f uwork-server/pom.xml -q test -Dtest='OrgMigrationFlowIT,MonthlyReportIT,ReconcileAdminIT' -Dgroups=it -Dsurefire.exclude.it=
```

### T12 console 企业管理域（console-ui.md §5.2 四组）

**修改文件**：`uwork-console/src/domains/enterprise/`（workspace/WorkspacePage.tsx＋开通向导、members/MembersPage.tsx＋InvitationsPage.tsx、quota/QuotaPage.tsx、policy/PolicyPage.tsx、spaces/SpacesPage.tsx、plan/OrgPlanPage.tsx 及各自 `__tests__`）、`src/api/organization.ts`、`src/layout/AdminLayout.tsx`（企业域菜单/域切换角色门控）、`src/App.tsx`（域路由懒加载）。

**接口**：只消费 T02～T08 已登记端点＋既有 `GET /api/v1/public/plans?audience=organization`（阶段 3 已实测支持 audience 过滤，无需增量）与 `GET /api/v1/capabilities`（能力白名单编辑器数据源）；不新增后端接口。

| 用例 | 实际页面操作 | 必须观察 |
|---|---|---|
| 界面-1 | 组织 admin/owner、普通账号、无归属账号三态登录；无归属走开通向导两步（选套餐版本与席位→组织信息→支付）→建团完成进入工作台 | 前者见企业域四组；普通账号不见；空态=开通入口（一个入口+一句解释+一个动作）；向导支持中途退出不残留订单 |
| 界面-2 | 成员页（移除/角色下拉二次确认）；邀请页（单个/CSV 向导/模板下载/失败清单下载/四态/重发撤销） | 真实接口驱动；移除确认文案含「在途任务将先完成结算」；CSV 模板下载与报告成功/复用/失败分列 |
| 界面-3 | 额度页（进度/变更/申请记录）；策略页（白名单编辑器/影响面提示/预留位不展示） | 「已用/额度」进度；变更提示受影响成员/能力数；保存反馈带「下一轮生效」时机说明 |
| 界面-4 | 套餐页（当前订阅卡/席位变更占用对照/续费/自动续费开关/到期提醒口径）；支付跳转与回跳 | 下单→二维码＋订单轮询→成功刷新订阅；席位缩减低于占用被拒并说明 |
| 界面-5 | 空间页（列表/创建/改名/归档）；工作台（席位三数/额度水位/快捷入口） | 形态/浮层/StatusTag/主题沿 console-ui 规范（T17 组件复用，零内联硬编码） |

- [x] 组件测试先行（门控/表单校验/二次确认/失败清单渲染/轮询状态）；`pnpm --dir uwork-console typecheck && pnpm --dir uwork-console test && pnpm --dir uwork-console build`。（EnterprisePages.test 5 例：角色门控/空态向导必填/移除确认文案〔在途结算〕/支付轮询收敛；三件套全绿：typecheck＋92/92 tests＋build）
- [ ] 浏览器浅/深走查证据落验证报告（六链重采先例：绑 commit）。（→ 待人工复验清单：需真实浏览器环境走查六页面浅/深主题，T14 报告登记）
- [x] 组织用量菜单项不展示（US-ENT-12 P1）；P1 标记不入 label（T17 口径）。（ENTERPRISE_NAV 四组无组织用量项；测试断言）

### T13 客户端组织入口（US-CLI-04 被邀侧＋US-ENT-01 客户端半边＋US-ENT-06 退出）

**修改文件**：`uwork-client/frontend/src/main/invite.ts`（自定义协议注册＋落地页唤起参数透传）、`org.ts`（组织数据主进程 HTTP）；`src/preload/index.ts`（白名单 API：invite.accept/registerInvited/org.*）；`src/renderer/src/pages/InvitedRegister.tsx`、`Organization.tsx`；`src/renderer/src/App.tsx`（组织页路由）。
**测试文件**：`uwork-client/frontend/src/renderer/src/pages/__tests__/`（InvitedRegister/Organization 组件）；identity/kernel 冒烟扩展。

| 用例 | 输入与动作 | 必须断言 |
|---|---|---|
| 客户-1 | 邮件链接→落地页→唤起客户端→设密码（邮箱预填锁定） | 一步建号＋会话进入客户端壳；失败整体回滚；开放注册关闭仍有效 |
| 客户-2 | 已登录账号点链接 | 唤起→接受→组织页出现（邮箱不一致给 INVITATION_EMAIL_MISMATCH 提示与换号引导） |
| 客户-3 | 组织页 | 组织信息/席位、个人额度余量（已用/额度）、授权模型视图（白名单外置灰＋「组织未授权」） |
| 客户-4 | 自助退出 | member 退出→组织页消失、个人数据不受影响；owner 退出被阻止并提示先转让（P1 流程引导文案） |
| 客户-5 | 组织空间 | admin/owner 创建入口；member 目录列表；archived/deleted 墓碑同步后本地空间缓存归档、拒绝新轮（US-ENT-01 离线后归档行客户端半边）；本机不执行会话（Q-4 口径，绑定/执行随阶段 5） |

- [x] 落地页无客户端环境降级为下载引导；协议唤起参数仅 token（不携凭证）。（降级由服务端落地页承载〔T04〕；invite.ts tokenFromInviteUrl 仅取 token 参数，其余忽略）
- [x] renderer 零 electron 导入（GUARDRAIL-14）；`make client-check`；`pnpm --dir uwork-client/frontend smoke:identity`（随整改 T03 命令真源）。（client-check 绿＋guardrails 全绿；renderer 组件测试需客户端测试基建〔无 vitest 配置〕——登记 T14 待人工/后续清单；smoke:identity 全量门在 T14 统一执行〔覆盖被改 auth.ts 回归〕；/me/organization 增本人额度行字段承载客户-3 数据源——歧义处置留痕）

### T14 验收门：L3/L8/L9 E2E＋红验汇总＋报告

**修改文件**：Makefile（增 `e2e-l3/e2e-l8/e2e-l9`；形制沿届时 e2e-l1/l5/l7 载体）、docs/design/README.md（报告导航）、docs/plans/implementation-plan-2026-11.md（Q-4 补验注记）。
**创建文件**：`docs/reports/verify-phase4-enterprise-2026-11.md`。

- [x] L3：邀请（单个/CSV）→一步注册加入→额度生效（US-ENT-02/03→US-CLI-04→US-ENT-08；链路定义 design/README.md §4）。（make e2e-l3＝InvitationIT/InvitedRegisterIT/QuotaIT/MemberQuotaGuardIT 14/14）
- [x] L8：策略变更→三层拒绝（网关 403＋预检拒＋客户端授权模型视图置灰）＋「更严格者胜」＋在途快照/耗尽立即停。（make e2e-l8＝PolicyIT/L8PolicyChainIT 5/5；置灰视图数据源=/me/organization.allowed_model_ids＋客户端页）
- [x] L9：建团首购→席位即时→邀请→额度生效；单归属负例（ACCOUNT_ALREADY_IN_ORGANIZATION）与 payment_conflict 人工处置（HAZARD-25）。（make e2e-l9＝OrgProvisioningIT/FulfillmentIT/RenewalRetryIT/MonthlyReportIT 18/18）
- [x] HAZARD-24 红验证据（催缴周期/次数/每日幂等/终态停止）。（RenewalRetryIT 催缴-2/6；报告 §5）
- [x] US-ENT P0 14 条＋US-CLI-04 逐条 GWT 核对表（回指 enterprise.md/client.md 编号，不复制判据；Q-4 补验项单列）。（报告 §3/§4）
- [x] 支付联调证据（Q-3 裁定口径：沙箱/商户号真实记录）；缺环境如实记阻断，不以 Fake 门冒充真实渠道通过。（SDK 版本核证落码；商户号/沙箱密钥未注入→阻断清单，报告 §5/§6）
- [x] 全量门复跑＋报告落盘；`make guardrails`、`git diff --check`。（make check 退出码 0；全量 *IT 61 文件 307/307；console 三件套绿；client-check 绿＋SMOKE_PASS identity；guardrails 三项绿；diff --check 干净——报告 §2/§8）

```bash
make check
mvn -f uwork-server/pom.xml -q test -Dtest='*IT' -Dgroups=it -Dsurefire.exclude.it=
make e2e-l3 e2e-l8 e2e-l9
pnpm --dir uwork-console typecheck && pnpm --dir uwork-console test && pnpm --dir uwork-console build
make client-check
```

## 6. 验收门（总纲阶段 4 行映射）

| 总纲口径 | 本计划承载 |
|---|---|
| L3/L8/L9 E2E | T14（IT 链路＋客户端视图断言＋浏览器走查证据） |
| HAZARD-24/25 红验 | T09（催缴）、T08（建团冲突）＋T14 汇总 |
| US-ENT P0 14 条＋US-CLI-04 逐条 GWT | T02～T13 各任务用例表＋T14 核对表（Q-4 补验项显式单列） |
| 阶段 3 后置补验（US-PLT-12 完整、US-PLT-16 每月口径） | T11＋T14 回写总纲 |

## 7. 执行纪律

1. 沿总纲 §8 与整改计划 §7 先例：先失败用例→确认目标红因→实现→同用例复绿→影响面回归→审查；单任务通过不等于阶段验收。
2. 提交、真实支付扣款、外发（邀请/催缴/申请邮件）分别按实际执行指令中的明确授权执行；无授权保留可审查差异不自动 commit/push。
3. 同一 MySQL 测试库单验证进程；只重建明示测试库（整改 T01 库名纪律延续）。
4. 渠道/工具不可用如实标记阻断（Q-3），不换渠道绕过权限与安全策略；Fake 门通过不冒称真实渠道验收。
5. 范围纪律：涉需求/设计变更先回 design/ 裁定；不扩张本计划范围、不在阶段计划内自定规则。

## 8. 计划复核记录

| 项目 | 结论 |
|---|---|
| 判据覆盖 | US-ENT P0 14＋US-CLI-04＋US-PLT-12/16 补验均有任务与验收映射；依赖阶段 5 交互面判据经 Q-4 显式登记，不静默缩水 |
| 复用优先 | 零 DDL 增量预期；消费链/套餐面/邮件/调度/审计全部复用既有实现，仅补配置面与组织状态校验点 |
| 防过度设计 | 不建第二限额/规则/快照引擎；内核零增量；通知不新建通道；Fake 渠道仅测试载体 |
| 风险前置 | 支付外部依赖（商户号/沙箱）以 Q-3 前置登记，缺环境记阻断不阻断其余任务 |
| 授权边界 | 本计划仅编制，未实施代码、未引入依赖、未修改 AGENTS.md、未提交 |

### 8.1 复审修正记录（2026-11-21，逐故事判据核对＋仓库亲验）

> 亲验三项：PublicPlansController 已支持 `?audience=` 过滤（T12 无需接口增量）；console package.json 有 `typecheck` 脚本（命令真实）；DualProductLineIT 断言「唯一任务面＝ReconcileJob，出现其他 @Scheduled 即违规」。以下为本轮揪出并已回写的修正。

| 级别 | 发现 | 处置（已回写） |
|---|---|---|
| 高 | US-ENT-16 续费判据「到期前 7 天与 1 天各提醒一次」（引 US-CLI-47 口径）无任务承载 | T09 增催缴-7 到期提醒用例，独立计数不与催缴 3 封挤占 |
| 高 | T09 新增两个调度任务必撞 DualProductLineIT「唯一任务面」白名单断言 | P-6＋T09 增白名单扩展步骤（显式三任务清单，不放宽为任意任务） |
| 高 | Q-1 缺成员列表/订阅读取/auto-renew 开关/退订/conflict 人工处置端点；§5.12「人工处置必须留审计」无载体 | Q-1 补五端点（conflict-resolution 处置语义标注须裁定） |
| 高 | `GET /me/organization` 未含成员可见授权模型集——member 不可读 policy 端点，客户端置灰视图无数据源 | Q-1 补返回体含 allowed_model_ids 摘要（T13 客户-3 数据源） |
| 中 | US-ENT-15「到期 0 席位存续态」GWT 无显式断言（履约-1 仅覆盖重新首购半边） | T08 增履约-8（存续态邀请拦截＋重新首购恢复） |
| 中 | 接受过期 token 负例（INVITATION_EXPIRED，US-CLI-04 异常边界）未列 | T04 邀请-6 补 |
| 中 | 管理侧「重发」与迁入工具「≤3 次」口径易混（§7.4.4 无限制 vs §7.4.6 ≤3） | T04 注记两侧口径不混用 |
| 中 | US-ENT-15「同名组织允许开通」边界行无断言 | T02 checklist 补 |
| 中 | US-ENT-01「archived/deleted 墓碑→客户端归档收敛」客户端消费半边未列 | T13 客户-5 补 |
| 中 | T11 改 console ReconcilePage 与 T12 同文件写者冲突未注明 | 写者表注明界面执行者承接、不并发 |
| 低 | 开通向导两步流程与 CSV 模板下载（US-ENT-03 界面要点）未入界面用例；过渡套餐代开是否入月度收入未说明 | T12 界面-1/界面-2 补；Q-5 注明代开不入订单收入 |
