# 阶段 4 整改计划：审核发现系统化修复

> **For agentic workers:** REQUIRED SUB-SKILL: 使用 `superpowers:subagent-driven-development` 或 `superpowers:executing-plans` 逐任务执行；步骤用复选框跟踪，仅在证据齐备后勾选。
> 状态：**已执行完毕**（2026-11-22 编制并获批准实施；收官证据见 [验证报告](../reports/verify-phase4-remediation-2026-11.md)；发现源自 2026-11-22 阶段 4 系统化审核，§1 发现清单即本计划判据真源；三项用户裁定已并入——business_key 按未决语义、仓库留档全部清理、本轮仅出方案）。

**Goal:** 修复阶段 4 审核全部发现（高危 6＋中危 12＋低危 5，§1 编号 F-01～F-23），按根因组在机制层统一修复——一能力一机制、不加补丁不过度设计；每项修复配套红验用例，收口以全量门＋浏览器走查闭环。

**Architecture:** 六列车：R0 登记回写（铁律先行）→ R1 支付信任链 ＋ R2 组织域语义（并行、文件不相交）→ R3 客户端通道 ＋ R4 console 交互面（并行）→ R5 收口。不新建第二套机制：JSON 写入统一 Hutool、幂等键统一 IdempotencyKeys、支付弹窗统一单组件、写操作错误统一一个助手；内核零增量、DDL 零增量维持。

**Tech Stack:** 沿用总纲 §2 钉版（Java 25/Spring Boot/JDBC/MySQL、React 19＋antd 6＋Vite、Electron 三层、AgentScope 2.0.12 不动）；不引入新依赖。

**Spec:** [software-design.md](../design/software-design.md)（§5.3/§5.9/§5.12/§7.4/§7.8/§7.11 登记为真源，R0 先回写）；[enterprise.md](../design/enterprise.md) §3.1/§3.2（席位判据：md:115「席位已满→邀请拒」＋§7.11「pending 不占席」）；[console-ui.md](../design/console-ui.md) §6（状态注册表单源）；[AGENTS.md](../../AGENTS.md)；[阶段 4 计划](phase-4-enterprise-2026-11.md)（P-3/P-6/P-10/P-11/P-12 原裁定不推翻）。

## 1. 发现清单与根因归组（判据真源）

| # | 级别 | 发现（证据位） | 根因组 | 任务 |
|---|---|---|---|---|
| F-01 | 高 | Fake 渠道无条件 @Component＋缺省密钥入主源码＋渠道缺省 `fake`＋回调公开＋ProdKeySeedGuard 不覆盖支付键（FakePaymentChannel.java:22/OrderService.java:433/RenewalRetryJob.java:302） | G1 支付信任链 | T02 |
| F-02 | 高 | 回调幂等仅判 fulfillment_at 不判状态机：处置后 closed 单可复活履约、未处置 conflict 单被反复重跑（OrderService.java:209-241/ReconcileAdminController.java:80-83） | G1 | T03 |
| F-03 | 高 | 回调金额不比对，amount 参数全函数未用（OrderService.handlePaymentCallback） | G1 | T03 |
| F-04 | 高 | business_key 终身唯一＋回读不过滤状态：同参次月续费回读已付旧单、到期重购撞原始首购键（OrderService.businessKey/回读 :95-112） | G1 | T04 |
| F-05 | 中 | 失败回执分支 past_due/revision+1 不判定关单是否实际生效，重放重复 bump（OrderService.java:193-207） | G1 | T03 |
| F-06 | 中 | 渠道 SDK 在事务与行锁内调用；在途 created 单无超时（重试实际 1 次非 3 次）；催缴邮件未引导控制台支付（RenewalRetryJob.java:96-203/181-187/225） | G1 | T05 |
| F-07 | 中 | 席位创建校验 active+pending+1，违登记「pending 不占席」（InvitationService.java:400-403 vs software-design §7.11、enterprise.md:115） | G2 组织域语义 | T06 |
| F-08 | 中 | 邀请到期每日任务未实现（P-6 裁定半边缺失，仅惰性兜底；过期 pending 永久占计数） | G2 | T07 |
| F-09 | 中 | 迁入重发邮件无链接不重置过期，未与 InvitationService 同源（OrgMigrationService resend） | G2 | T08 |
| F-10 | 中 | subscriptionDetail 空结果抛 EmptyResultDataAccessException→500 非 RFC 9457；0 席位存续态组织套餐页必踩（OrganizationService.java:262） | G2 | T09 |
| F-11 | 中 | PolicyService/OrderService 手拼 JSON 未转义控制字符→500；违 Hutool 纪律（PolicyService.java:177-192/OrderService.java:394-421） | G2 | T04/T10 |
| F-12 | 中 | 邀请发信失败无行级捕获：CSV 中途一封失败整批中断丢失败清单；JSON 路径发信失败已占 pending（InvitationService.java:108/414-451） | G2 | T10 |
| F-13 | 低 | /me/organization 返回体 quota{...} 字段实现有、设计未登记（OrganizationService.java:61-110 vs §7.8） | G2 登记缺口 | T01 |
| F-14 | 低 | 幂等键手拼而 IdempotencyKeys.orderGrant 闲置；运营 CSV 走 audit.append 非 AdminAuditWriter；accept 双定址未登记；code=null 五处违 RFC 9457；DevLogMailSender 日志含明文 token（P-3 表述冲突） | G2 | T01/T10 |
| F-15 | 高 | 客户端组织数据链走内核代理，白名单仅 /v1/auth、/v1/public、/v1/devices——组织端点运行时全 404；违 P-10「不经内核」（org.ts/invite.ts→authedJson→supervisor；proxy.py:73-86） | G3 客户端通道 | T11 |
| F-16 | 高 | InvitedRegister 表单 Form.Item name＋受控 value/onChange 并存，antd 注入 onChange 覆盖 setPassword，submit 读 state 恒空密码（InvitedRegister.tsx:67-80） | G3 | T12 |
| F-17 | 中 | 客户端无组织页常驻入口；open-url/second-instance 注册晚于 whenReady（冷启动丢 token）；requestSingleInstanceLock 返回值未判定（invite.ts:72-104） | G3 | T13 |
| F-18 | 中 | 授权模型视图空数组语义反转：`[]`＝不收窄被当全置灰（Organization.tsx:70/133 vs RoundService.java:255） | G3 | T13 |
| F-19 | 中 | console：写操作失败全静默（六页 onClick 无 catch，违 §6）；单邀 tags Select Enter/失焦后按钮永久禁用（MembersPage.tsx:232-257）；向导丢弃 code_url 无二维码无限轮询（WorkspacePage.tsx:37-49）；支付弹窗 footer=null 无法关闭（OrgPlanPage.tsx:186-193）；角色弹窗残留上次选择一次误点即提权（MembersPage.tsx:48）；StatusTag 缺 archived/expired/revoked/closed 回显英文；ReconcilePage 月份自由文本逐键触发请求且 isError 不渲染（ReconcilePage.tsx:52-62）；失败清单 CSV 引号不转义（MembersPage.tsx:176） | G4 console 交互面 | T14/T15 |
| F-20 | 低 | 内联魔法数未走 token（六处）；静态 Modal.confirm 违 §6（QuotaPage.tsx:106）；invitedJustRegistered 状态无人消费 | G4 | T13/T15 |
| F-21 | — | 浏览器六页走查＋Electron 真机协议唤起未验（阶段 4 报告 §6 已如实登记；随本轮修复后执行） | G5 收口 | T17 |
| F-22 | — | 仓库留档：.worktrees/p4-integration 工作树（与 main 同点）、feat/phase-4-enterprise 与 lane/a/T02 分支、.phase4-queue.archived/（用户裁定：全部清理） | G5 | T19 |
| F-23 | 低 | 阶段 4 报告 IT 数字与实际有出入（61 文件 vs 实际 62；307 例 vs 301 个 @Test 方法）——历史报告不回改，整改报告注记 | G5 | T18 |

**已核对无需修复**（审核确认为真）：组织端点 25 条非 admin 路由鉴权无漏保护；token 32 字节随机＋SHA-256 库存；P-4 席位 SUM 口径；P-5 方案 A 双读；§7.12 锁序与 owner/last-admin 保护；官方 SDK 验签与回调三次一次入账；BigDecimal 全程；HAZARD-24 每日/每周期/SKIP LOCKED；月度报表 UTC＋代开不入收入＋只读无正文；renderer 零 electron 导入＋preload 白名单；组织用量菜单不展示；API 字段与后端返回体抽查一致。

## 2. 已定工程决策（本计划拍板，依据注明）

| # | 决策 | 依据 |
|---|---|---|
| P-R1 | **business_key＝未决购买意图**（业界通行：渠道层 out_trade_no 防重复扣款，业务层防重复提交只作用未支付单）：回读仅 `status='created'`；订单到终态（履约成功/失败关闭/处置关闭/超时关闭）时 `business_key=CONCAT(business_key,'#',id)` 释放键；未处置 payment_conflict 保留原键防同意图重复下单；并发以既有 uq_order_business 兜底＋DuplicateKeyException 回读（InvitationService 先例） | 用户裁定 2026-11-22「按业界做法」；零 DDL、三类订单统一 |
| P-R2 | 回调入账＝订单状态机判定（仅 created 可入账；paid/payment_conflict/closed 幂等 ack）＋金额比对（BigDecimal compareTo≠0→payment_conflict 原因「金额不符」）；处置终态不复活 | §5.12「未处置不得重复发放」语义延伸；F-02/F-03 根因＝单一标志位替代状态机 |
| P-R3 | 客户端组织/邀请出网＝主进程直连 serverOrigin()（human-verification.ts 先例），不经内核；内核代理白名单不扩 | 阶段 4 计划 P-10 原裁定「不经内核」，实现走偏，本轮回正 |
| P-R4 | Fake 渠道＝`@ConditionalOnProperty(uwork.payment.channel=fake)` 装配；`fake` 缺省全删（dev/test 显式配置）；ProdKeySeedGuard 扩支付断言（prod 渠道 ∈ {wechat,alipay} 且密钥非空非仓库值） | P-11「Fake 仅测试载体」语义收紧；F-01 |
| P-R5 | JSON 写入统一 Hutool `JSONUtil.toJsonStr`（LinkedHashMap 保序）；幂等键统一 `IdempotencyKeys`；console 写操作错误统一 `runOp` 助手；支付二维码＋轮询统一单组件 | 一能力一机制；F-11/F-14/F-19 根因＝多套平行实现 |
| P-R6 | 自动续费维持「建单＋控制台扫码支付」机制（不改产品语义）：催缴邮件文案改「请到控制台完成支付」，凭证经 credentialFor 重取有效二维码；Native 无代扣签约不做自动扣款（真实渠道代扣为 P2 演进位，不在本轮发明） | §5.12 renewal 登记语义保留；F-06 只修运营缺陷 |

## 3. 待裁定登记表

无——R0 各登记增量均按既有裁定语义回写（P-6/P-10/P-11/Q-1b 原文），无新语义分叉；`ORG_SUBSCRIPTION_NOT_FOUND` 新码沿 Q-2 命名风格。

## 4. 泳道与依赖（单写者模型）

| 写入面 | 唯一负责人角色 | 约束 |
|---|---|---|
| R0 设计回写＋ApiError | 统筹执行者 | 先登记再放行 R1/R2/R4 |
| R1 payment 包＋OrderService/FulfillmentService/RenewalRetryJob/ReconcileAdminController | 支付执行者 | T02→T03→T04→T05 串行 |
| R2 organization 包＋OrgMigrationService＋PolicyService＋DevLogMailSender | 组织执行者 | T06→T07→T08→T09→T10 串行；**OrderService 的 JSON/幂等键子项归 R1**（文件不相交） |
| R3 客户端 main/renderer | 客户端执行者 | T11→T12→T13 串行；依赖 R0（无后端接口依赖） |
| R4 console 企业域＋StatusTag＋ReconcilePage | 界面执行者 | T14→T15→T16 串行；依赖 R0（StatusTag 消费注册表） |
| R5 收口 | 验证执行者 | 全部完成后 |

```text
R0 → R1 ∥ R2 → R5；R0 → R3 ∥ R4 → R5
```

## 5. 任务清单

### R0/T01 登记回写与错误码（铁律先行）

**修改文件**：docs/design/software-design.md（§5.3/§5.12/§7.4.4/§7.4.6/§7.8）、docs/design/console-ui.md（§6.1）、uwork-server/src/main/java/com/uwork/server/api/ApiError.java。

- [x] §5.12 回写四条：①business_key 未决语义（P-R1 全文：回读仅 created、终态释放键含 `#订单ID` 改写式、conflict 未处置保留键、DuplicateKeyException 回读）；②回调金额比对（验签后金额与订单应付不等→payment_conflict 原因「金额不符」，不入账）；③回调状态机（仅 created 可入账；paid/payment_conflict/closed 幂等 ack 不重跑履约；人工处置=终态 closed 不得复活）；④催缴在途单超时（当日窗口内未支付→closed 并计入尝试次数）＋催缴通知文案口径（引导控制台完成支付，不宣称已扣款——P-R6）。
- [x] §5.3 回写：GET subscription 空态语义——存在 canceled 行→返回最新行（含 status/period_end，前端渲染存续态与续费引导）；无任何订阅行→404 `ORG_SUBSCRIPTION_NOT_FOUND`；错误码随登记节登记。
- [x] §7.8 回写：/me/organization 返回体补 `quota{period,quota_credits,used_credits,remaining_credits}`（本人当期额度行，member 不可读管理面端点的数据源；字段为既有实现回写登记，F-13）。
- [x] §7.4.4 回写：邀请到期每日任务（InvitationExpiryJob：每日将 `status='pending' AND expires_at<now` 置 expired；读取时惰性兜底保留；DualProductLineIT 白名单扩为显式四任务清单——P-6 白名单先例，不放宽任意任务）。
- [x] §7.4.6 回写：迁入重发与组织侧重发同源（复用 InvitationService.resend 语义＝轮换 token、重置 72h、邮件含 `/invite/{token}`；≤3 审计计数口径保留在迁入侧）。
- [x] console-ui §6.1 状态注册表补：archived（已归档）/expired（已过期）/revoked（已撤销）/closed（已关闭）中文标签（StatusTag 单源消费）。
- [x] ApiError 增 `ORG_SUBSCRIPTION_NOT_FOUND`（404，注释指向 §5.3 登记节）；F-14 五处 code=null 调用点的补码属各实现任务。

```bash
make guardrails
```

### R1/T02 渠道装配面收紧（F-01）

**修改文件**：payment/FakePaymentChannel.java、config/ProdKeySeedGuard.java、billing/OrderService.java（channel()）、billing/RenewalRetryJob.java（channel()）、uwork-server/src/main/resources/application.yml（dev 显式 `uwork.payment.channel: fake`）、uwork-server/src/test/resources/application.yml（test 显式同上＋fake secret）。
**测试文件**：uwork-server/src/test/java/com/uwork/server/it/PaymentChannelAssemblyIT.java（新增）。

- [x] FakePaymentChannel 改 `@ConditionalOnProperty(name="uwork.payment.channel", havingValue="fake")`；`@Value` 密钥去缺省（`${uwork.payment.fake.secret}`，缺配置启动失败）；OrderService:433 与 RenewalRetryJob:302 的 `"fake"` 缺省删除（`environment.getRequiredProperty`）。
- [x] ProdKeySeedGuard 扩：prod 下 `uwork.payment.channel` 缺失或不属于 {wechat,alipay} 拒启；对应渠道密钥（WECHAT_PAY_*/ALIPAY_* env 注入位）为空或等于仓库已知值拒启。
- [x] 红验（PaymentChannelAssemblyIT）：①prod profile＋channel=fake→上下文启动失败；②prod＋channel=wechat 无密钥→拒启；③test profile＋显式 fake→装配正常（既有 IT 全量回归依赖此态）。

```bash
mvn -f uwork-server/pom.xml -q test -Dtest='PaymentChannelAssemblyIT,OrderIT,PaymentCallbackIT' -Dgroups=it -Dsurefire.exclude.it=
```

### R1/T03 回调状态机＋金额比对（F-02/F-03/F-05）

**修改文件**：billing/OrderService.java（handlePaymentCallback）、billing/ReconcileAdminController.java（resolveConflict）。
**测试文件**：it/PaymentCallbackIT.java、it/FulfillmentIT.java、it/MonthlyReportIT.java（扩例）。

- [x] 红验先行扩例：①已处置（closed）订单渠道重投 SUCCESS→ack 200 且订单/订阅/批次零变化（现状会复活履约——断言红）；②金额 0.01 对 999 订单的验签合法回调→payment_conflict（原因「金额不符」）不入账（现状全额履约——红）；③失败回执重放第二遍→revision 不再 +1（现状重复 bump——红）。
- [x] 实现：paid 路径入口先判 `locked.status`——非 `created` 直接 return（幂等 ack）；`created` 且 `amount!=null && amount.compareTo(orderAmount)!=0`→conflict 分支（原因「金额不符」，保留 paid_at）；失败回执分支仅在关单 UPDATE 影响行数=1 时才执行 past_due/revision+1。

```bash
mvn -f uwork-server/pom.xml -q test -Dtest='PaymentCallbackIT,FulfillmentIT,MonthlyReportIT,RenewalRetryIT' -Dgroups=it -Dsurefire.exclude.it=
```

### R1/T04 business_key 未决语义（F-04＋F-11 OrderService 半边；P-R1）

**修改文件**：billing/OrderService.java（回读查询、三处终态 UPDATE、DuplicateKeyException 捕获、buildPurchaseContext）、billing/ReconcileAdminController.java（resolveConflict UPDATE）。
**测试文件**：it/OrderIT.java、it/FulfillmentIT.java（扩例）。

- [x] 红验先行扩例：①同参续费第一月支付履约后，第二月再下单→生成新订单且可支付履约（现状回读旧单——红）；②订阅 canceled 后到期重购（first）→新订单不撞原始首购键（现状 ORDER_REQUEST_CONFLICT——红）；③并发双击同参下单→仅一笔 created，第二笔回读（既有 uq 兜底断言）；④含引号/控制字符的组织名/信用代码下单→400 校验错（现状 purchase_context 手拼 JSON 500——红，F-11 半边）。
- [x] 实现：回读查询加 `AND status='created'`；四处置 `business_key = CONCAT(business_key,'#',id)`（履约成功 UPDATE、失败关闭 UPDATE、resolveConflict 关闭 UPDATE、T05 超时关闭 UPDATE）；conflict 未处置不动键；插入捕获 DuplicateKeyException→回读未决单；buildPurchaseContext 改 `JSONUtil.toJsonStr`（LinkedHashMap 保序，P-R5）。

```bash
mvn -f uwork-server/pom.xml -q test -Dtest='OrderIT,FulfillmentIT,OrgProvisioningIT' -Dgroups=it -Dsurefire.exclude.it=
```

### R1/T05 催缴任务出锁＋超时＋文案（F-06；P-R6）

**修改文件**：billing/RenewalRetryJob.java、mail/ 催缴模板。
**测试文件**：it/RenewalRetryIT.java（扩例）。

- [x] 红验先行扩例：①连续 3 日失败→3 笔独立订单（现状第二日被在途单挡住仅 1 笔——红）；②SDK 抛异常→订单落库为 closed、无渠道孤儿单、下日可重试；③催缴邮件正文含「请到控制台完成支付」（现状宣称扣款——文案断言）。
- [x] 实现：扫描建单事务仅落库（created）即提交，渠道 `createPayment` 调用移出事务与订阅行锁；当日窗口已过且仍 created→置 closed（键消费随 T04 机制）再评是否新建当日单；邮件文案改控制台引导。

```bash
mvn -f uwork-server/pom.xml -q test -Dtest='RenewalRetryIT,DualProductLineIT' -Dgroups=it -Dsurefire.exclude.it=
```

### R2/T06 席位创建校验回登记口径（F-07）

**修改文件**：organization/InvitationService.java（创建校验）、organization/OrgAccess.java（计数查询如需）。
**测试文件**：it/InvitationIT.java（扩例）。

- [x] 红验先行扩例：5 席位、4 active＋1 pending→新建邀请成功（现状 ORG_SEAT_FULL——红）；5 active→拒 ORG_SEAT_FULL。
- [x] 实现：创建校验改 `active+1 > effectiveSeats` 拒；pending 计数仅保留给席位三数展示与缩减校验（§7.11 原文）。

```bash
mvn -f uwork-server/pom.xml -q test -Dtest='InvitationIT,OrganizationIT,MemberIT' -Dgroups=it -Dsurefire.exclude.it=
```

### R2/T07 邀请到期任务＋有效 pending 口径（F-08）

**修改文件**：organization/InvitationExpiryJob.java（新增）、organization/OrgAccess.java（pendingInvitationCount）、organization/InvitationService.java（席位相关 pending 计数点）、it/DualProductLineIT.java（白名单四任务）。
**测试文件**：it/InvitationIT.java（扩例）。

- [x] DualProductLineIT SCHEDULED_JOB_WHITELIST 先扩为显式四任务（ReconcileJob/RenewalRetryJob/SubscriptionExpiryJob/InvitationExpiryJob）再装 @Scheduled（P-6 先例：白名单前置处置）。
- [x] 红验先行扩例：①固定时钟推进 pending 过 expires_at→runOnce 后置 expired、列表不再显示 pending（现状恒 pending——红）；②过期未扫描窗口内 pendingInvitationCount 不计过期行（口径＝`status='pending' AND expires_at>now`）。
- [x] 实现：InvitationExpiryJob 直调方法＋注入 Clock（P-6 IT 直调先例）；扫描任务量级＝单 UPDATE（`WHERE status='pending' AND expires_at<?`），不逐行锁。

```bash
mvn -f uwork-server/pom.xml -q test -Dtest='InvitationIT,DualProductLineIT' -Dgroups=it -Dsurefire.exclude.it=
```

### R2/T08 迁入重发同源（F-09）

**修改文件**：admin/OrgMigrationService.java（resend）、organization/InvitationService.java（暴露 resend 语义入口）。
**测试文件**：it/OrgMigrationFlowIT.java（扩例）。

- [x] 红验先行扩例：迁入重发后邀请行 token_hash 已轮换、expires_at 重置 72h、dev 信箱正文含 `/invite/{token}`（现状正文无链接且过期不重置——红）。
- [x] 实现：resend 委托 InvitationService（轮换/重置/发信同源）；≤3 审计计数判定保留迁入侧（§7.4.6 口径不混用）；删旧文案邮件。

```bash
mvn -f uwork-server/pom.xml -q test -Dtest='OrgMigrationFlowIT,InvitationIT' -Dgroups=it -Dsurefire.exclude.it=
```

### R2/T09 订阅读取空态语义化（F-10）

**修改文件**：organization/OrganizationService.java（subscriptionDetail）。
**测试文件**：it/OrganizationIT.java 或 it/FulfillmentIT.java（存续态组织用例扩例）。

- [x] 红验先行扩例：①存续态组织（canceled 订阅）GET subscription→200 返回 canceled 卡（现状 500——红）；②从未订阅组织→404 `ORG_SUBSCRIPTION_NOT_FOUND`（ProblemDetail）。
- [x] 实现：queryForMap 改 queryForList＋`ORDER BY period_end DESC LIMIT 1`；空列表抛 `ORG_SUBSCRIPTION_NOT_FOUND`。

```bash
mvn -f uwork-server/pom.xml -q test -Dtest='OrganizationIT,FulfillmentIT' -Dgroups=it -Dsurefire.exclude.it=
```

### R2/T10 组织域机制统一（F-11/F-12/F-14；OrderService 侧子项归 T03 批次由 R1 承接）

**修改文件**：organization/PolicyService.java、organization/InvitationService.java、organization/OrganizationProvisioning.java、admin/OrgMigrationService.java（importCsvAsOperator 审计通道）、mail/DevLogMailSender.java。
**测试文件**：it/PolicyIT.java、it/InvitationIT.java（扩例）。

- [x] 红验先行扩例：①含引号/控制字符的组织名与模型 id 提交→400 校验错（现状 500——红）；②CSV 三行中第二行发信失败→第一、三行成功且失败清单含第二行（现状整批中断——红）；③JSON 单邀发信失败→该邀请不留 pending（回滚插入）。
- [x] 实现：PolicyService 策略落库与 OrganizationProvisioning purchase_context 改 `JSONUtil.toJsonStr`（LinkedHashMap 保序）；OrganizationProvisioning 幂等键改 `IdempotencyKeys`（删手拼同键）；InvitationService：CSV 行级 try/catch 计 failed 不中断、单邀/CSV 发信失败回滚对应插入；accept 路径仅认 token 定址（invitation_id 通路删除，对齐 §7.8 登记）；importCsvAsOperator 审计改 AdminAuditWriter（actor_type=operator）；DevLogMailSender 正文 URL query 值打码（`token=…`→`token=***`，P-3「明文不落日志」闭环）；五处 code=null（InvitationService:69/196/524、OrgSpaceService:104/114 等）补既有 ApiError 或新登记码。

```bash
mvn -f uwork-server/pom.xml -q test -Dtest='PolicyIT,InvitationIT,InvitedRegisterIT,OrgSpaceIT,OrgMigrationFlowIT' -Dgroups=it -Dsurefire.exclude.it=
```

### R3/T11 客户端组织链直连（F-15；P-R3）

**修改文件**：uwork-client/frontend/src/main/auth.ts（增 authedJsonDirect：serverOrigin() 直连＋Bearer 复用 ensureAccessToken，human-verification.ts:14 先例）、src/main/org.ts、src/main/invite.ts（accept/registerInvited 调用点）。
**测试文件**：uwork-client/frontend 冒烟脚本扩展（smoke:identity 同载体增组织链段）。

- [x] 红验先行：冒烟真实 server 启动→登录→`org:me`/`org:spaces`/`org:leave` 全链 200（现状 404——红）。
- [x] 实现：authedJsonDirect 不经 supervisor；org.ts/invite.ts 全部切换；内核 proxy.py 零改动（P-10 不经内核）；错误体形状与现 IpcResult 一致。

```bash
pnpm --dir uwork-client/frontend smoke:identity && make client-check
```

### R3/T12 设密表单规范化（F-16）

**修改文件**：uwork-client/frontend/src/renderer/src/pages/InvitedRegister.tsx。

- [x] 修法：`Form onFinish={values => submit(values.password)}`，`Form.Item name="password"` 保留 rules，删受控 `password` state 与 Input.Password 的 value/onChange（antd 表单接管）；Mismatch 分支与提示不动。`make client-check` 绿＋冒烟设密路径回归（T11 冒烟段内含）。

### R3/T13 客户端入口/协议时机/置灰语义（F-17/F-18）

**修改文件**：src/main/index.ts＋invite.ts（注册时机、单实例锁）、src/renderer/src/pages/Home.tsx（组织入口）、pages/Organization.tsx（置灰语义）。

- [x] invite.ts：`app.on('open-url')` 与 `second-instance` 注册移至 `app.whenReady()` 之前（macOS 协议冷启动 token 不丢）；`requestSingleInstanceLock()` 返回 false→`app.quit()` 并跳过启动后续。
- [x] Home.tsx：已登录且 org:me 返回归属时显示组织页入口（无归属不显示）。
- [x] Organization.tsx：授权模型视图改 `allowed.length>0` 才收窄（`[]`＝不收窄，对齐 RoundService:255）；删除未消费的 invitedJustRegistered 状态残留（F-20 客户端半项）。
- [x] `make client-check`＋`make guardrails`（GUARDRAIL-14 复验）。

### R4/T14 console 写操作错误统一（F-19 静默半边；P-R5）

**修改文件**：uwork-console/src/api/http.ts 或新增 src/api/runOp.ts（一个助手：`runOp(fn)`＝try/catch→`message.error(problem.detail ?? 通用文案)`）、六页（Workspace/Members/Invitations 内嵌/Quota/Policy/Spaces/OrgPlan）onClick 接入。
**测试文件**：src/domains/enterprise/__tests__/EnterprisePages.test.tsx（扩例）。

- [x] 红验先行扩例：席位满创建邀请→页面出现 `ORG_SEAT_FULL` detail 文案（现状静默——红）。
- [x] 实现：助手一个、六页统一接入；静态 `Modal.confirm`（QuotaPage:106）一并换受控 Modal 或 antd theme 感知形态（§6）。

```bash
pnpm --dir uwork-console typecheck && pnpm --dir uwork-console test
```

### R4/T15 console 断链与状态注册表（F-19 其余＋F-20）

**修改文件**：members/MembersPage.tsx（单邀回 Input＋失败清单 CSV 转义＋角色弹窗 next 随 target 重置）、workspace/WorkspacePage.tsx＋plan/OrgPlanPage.tsx（支付弹窗抽为共享组件：QRCode＋订单轮询＋onCancel 可关闭；向导支付步复用）、components/StatusTag.tsx（消费 §6.1 注册表新增状态）、domains/platform/reconcile/ReconcilePage.tsx（月份改 DatePicker＋isError 渲染）、六页内联魔法数收敛 token。

- [x] 修法要点：单邀输入回 `Input`（Enter 提交）；支付弹窗 `onCancel` 关闭并提示「订单保留，可稍后在套餐页继续支付」；轮询组件卸载清理既有、向导复用后不再无限轮询；StatusTag 中文标签单源；月份 `YYYY-MM` 由组件保证。
- [x] 组件测试扩两例：邀请发送（输入校验＋成功消息＋失败 detail 展示）、向导支付（code_url 渲染二维码＋订单状态收敛后弹窗可关闭）。

```bash
pnpm --dir uwork-console typecheck && pnpm --dir uwork-console test && pnpm --dir uwork-console build
```

### R5/T16 全量门复跑

```bash
make check
mvn -f uwork-server/pom.xml -q test -Dtest='*IT' -Dgroups=it -Dsurefire.exclude.it=
make e2e-l3 e2e-l8 e2e-l9
pnpm --dir uwork-console typecheck && pnpm --dir uwork-console test && pnpm --dir uwork-console build
make client-check && pnpm --dir uwork-client/frontend smoke:identity
```

### R5/T17 浏览器与真机走查（F-21；六链重采先例绑 commit）

- [x] console 六页（/ent、/ent/members〔含邀请〕、/ent/quota、/ent/policy、/ent/spaces、/ent/plan）＋平台域月度页签，浅/深主题截图绑 commit；写操作失败态（席位满/校验失败）各采一证。
- [x] Electron 真机：邮件链接→落地页→uwork:// 唤起→设密建号→组织页→退出（客户-1~5 界面层）；macOS 冷启动协议唤起单独一证（T13 修复项）。

### R5/T18 整改验证报告

- [x] docs/reports/verify-phase4-remediation-2026-11.md：逐 F 编号修复证据（红→绿）、全量门真实退出码、走查证据、F-23 注记（阶段 4 报告 IT 文件数勘误：实际 62，不回改历史报告）。

### R5/T19 仓库清理（F-22；用户裁定全部清理）

- [x] `git worktree remove .worktrees/p4-integration`；`git branch -d feat/phase-4-enterprise lane/a/T02`（祖先不满足时经确认内容已在 main 后用 `-D`）；删除 `.phase4-queue.archived/`。执行前 `git status` 复核无未提交改动（并行会话写入复核纪律）。

## 6. 验收门

| 口径 | 承载 |
|---|---|
| 高危 F-01～F-04、F-15/F-16 修复＋红验 | T02/T03/T04/T11/T12（每项红→绿证据入 T18 报告） |
| 判定标准＝同类事故不再重演 | 金额不符/状态机/键碰撞/代理断链/表单冲突均有锁定用例 |
| 登记零欠账 | R0 全量回写＋guardrails 绿 |
| 全量门＋走查 | T16/T17 |

## 7. 执行纪律

1. 先失败用例→确认目标红因→实现→复绿→影响面回归（总纲 §8 先例）；单任务通过≠收口。
2. 提交、真实渠道联调、外发邮件按实际执行指令的明确授权；无授权不自动 commit/push。
3. 同一 MySQL 测试库单验证进程；只重建明示测试库。
4. 不扩张：不建契约层/mock 夹具、不建客户端测试基建（P1 技术债维持登记）、不动内核与 DDL、不做代扣签约发明（P2 演进位）。

## 8. 计划复核记录

| 项目 | 结论 |
|---|---|
| 发现覆盖 | F-01～F-23 全部映射任务；「已核对无需修复」清单单列防重查 |
| 机制统一非补丁 | JSON/幂等键/错误提示/支付弹窗各归一机制（P-R5）；无新框架新依赖 |
| 防过度设计 | 零 DDL、内核零增量、不建测试基建、代扣不发明（P-R6）；business_key 用最简业界语义（P-R1） |
| 风险前置 | R0 先行满足铁律；泳道文件不相交（OrderService 唯一归 R1）；红验先行全覆盖 |
| 授权边界 | 本计划仅编制待批准，未实施代码、未提交、未清理 |
