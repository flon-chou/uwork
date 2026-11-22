# 阶段 4 整改验证报告：审核发现系统化修复

> 类型：验证报告｜日期：2026-11-22｜执行载体：主会话统筹＋四并行泳道（R1/R2 worktree＋泳道库隔离，R3/R4 主树）｜真源：[整改计划](../plans/phase-4-remediation-2026-11.md)（发现编号 F-01～F-23 出其 §1；走查新增 F-24～F-28 随本轮登记）。本报告为当时证据，不作为当前口径依据。

## 1. 执行概览与提交清单

R0 登记回写先行（6e62567），四泳道并行实施后并入 main，集成期另修走查新发现 4 项。泳道 worktree 与分支已随 T19 清理（内容全部并入 main）。

| 列车 | 任务 | 提交 | 红验→复绿 |
|---|---|---|---|
| R0 | T01 登记回写八处＋ORG_SUBSCRIPTION_NOT_FOUND 落码 | 6e62567 | guardrails 三项绿；ApiError 编译绿 |
| R1 | T02 渠道装配面收紧 | 89d8f29 | 装配面 8 例（红 6：fake 无条件装配/密钥缺省可启/守卫不拦 fake）→8/8 |
| R1 | T03 回调状态机＋金额比对 | 0bf093a | 红三例（closed 复活履约/0.01 全额履约/失败重放 revision 3≠2）→4/4，回归 19/19 |
| R1 | T04 business_key 未决语义＋purchase_context Hutool | 1f82e99 | 红四例（次月回读已付旧单/到期重购撞键/并发 DuplicateKey 500/控制字符 JSON 500）→17/17 |
| R1 | T05 催缴出锁＋超时关单＋控制台文案 | eba872c | 红（第 2 日建单被在途单挡/文案无引导）→RenewalRetryIT 10/10＋白名单 3/3 |
| R2 | T06 席位创建校验回登记口径 | b4659cb | 红（4 active＋1 pending 误拒 409）→5 active 仍拒 ORG_SEAT_FULL |
| R2 | T07 邀请到期每日任务＋有效 pending 口径 | 327fb15 | 红（过期 pending 计入三数/任务类缺失）→白名单四任务＋直调复绿；JDBC UTC 与 NOW(6) 八小时墙钟差一并修正（留痕③） |
| R2 | T08 迁入重发同源 | cae21a4 | 红（token 未轮换/邮件无链接）→轮换＋重置 72h＋链接吻合；OrgMigrationIT 断言随新语义更新（8bcfdc3） |
| R2 | T09 订阅读取空态语义化 | 54553cb | 红（canceled 存续态 500×2）→最新行 200/无订阅 404 ORG_SUBSCRIPTION_NOT_FOUND |
| R2 | T10 组织域机制统一（Hutool/行级回滚/AdminAuditWriter/日志脱敏/code=null 补码） | cf560a0 | 红（引号 id 500/发信失败 pending 残留）→载荷校验 400＋行级事务回滚＋CSV 清单不中断 |
| R3 | T11 组织链主进程直连 | 5bfabc4 | 红（smoke 组织链 401/404）→org:me 200、leave 到达 ORG_NOT_FOUND、SMOKE_PASS |
| R3 | T12 设密表单交 antd 接管 | 0e3680e | 恒空密码红因消除；client-check 绿 |
| R3 | T13 协议时机/单实例锁/冷启动缓冲/Home 入口/[]不收窄 | c9c3c3c | client-check＋guardrails＋smoke 全绿 |
| R4 | T14 runOp 错误出口六页接入 | c9b5cf9 | 红（席位满静默）→detail 文案浮现；受控二次确认替换静态 Modal.confirm |
| R4 | T15 支付弹窗单组件＋单邀回 Input＋状态表扩＋月选控件 | cd19a15 | 组件测试先行两例＋ReconcilePage 测试扩；console 三件套绿 |
| 集成 | F-24 登录去全域门＋域按角色锁定 | 8020fd2 | 走查红（owner 被拒管理端）→实机 owner 直达企业域、单域锁定、operator 双域 |
| 集成 | F-25 工作台快捷入口路由化（随 F-28 提交承载） | 1ee21b5 内 | 走查红（/ent#/ent/members 哈希死链）→实机跳转 /ent/members |
| 集成 | F-27 额度列表成员左连可首配 | 8580349 | 红（未配置成员不在列）→QuotaIT 6/6＋实机首配 0→2000 闭环 |
| 集成 | F-28 公开卡补 plan_version_id＋console 对齐裸数组 | 1ee21b5 | 红（向导无法定位版本）→PublicPlansIT 断言＋实机在售版本渲染＋续费按钮 |
| 收口 | 测试桩对齐＋渲染补 Router | bce4d55 | console 97/97 |

## 2. 全量验收门结果（收官执行，真实退出码）

| 门 | 结果 |
|---|---|
| 全量 `*IT`（63 文件） | 退出码 0，383 用例 0 失败 0 错误 |
| `make check`（guardrails＋paths＋kernel＋client＋console＋cloud 单元） | 退出码 0（首轮 console 桩随 F-28 形状未更新失败，bce4d55 修正后复跑绿） |
| `make e2e-l3 e2e-l8 e2e-l9` | 退出码 0 |
| console 三件套 | typecheck 绿；97/97（较基线 +5）；build 绿 |
| `make client-check` | 绿 |
| smoke:identity（T03 驱动器：隔离库＋真实 server 18085） | SMOKE_PASS，退出码 0（含组织链直连段） |
| LedgerIT 单跑（foundation-check 第 50 行常设门） | 退出码 0——R1 泳道报告的「基点单跑红」经复现归因为泳道库残留状态，非代码缺陷 |
| `git diff --check` / GUARDRAIL-01 首行 | 干净 / 全部 ≤100 字符（钩子实测拦下 3 次超限后改短） |

## 3. 逐发现修复核对表

| # | 级别 | 修法（一句话） | 验证证据 |
|---|---|---|---|
| F-01 | 高 | Fake 条件装配＋密钥必填＋prod 守卫扩支付键 | PaymentChannelAssemblyIT 8/8 |
| F-02 | 高 | 回调仅 created 入账＋终态幂等 ack＋处置不复活 | PaymentCallbackIT 4/4（红三例转绿） |
| F-03 | 高 | 验签后金额 compareTo 不符→payment_conflict 留痕 | 同上红例 2 |
| F-04 | 高 | business_key 终态释放键＋回读仅未决单 | OrderIT/FulfillmentIT 17/17（跨月/重购/并发三红例转绿） |
| F-05 | 中 | 失败回执按关单影响行数 bump revision | 同 F-02 红例 3 |
| F-06 | 中 | SDK 出锁外呼＋在途单超时关单＋文案引导控制台 | RenewalRetryIT 10/10 |
| F-07 | 中 | 创建校验改 active+1（pending 不占席，§7.11） | InvitationIT 红→绿＋实机三数 3/2/0 |
| F-08 | 中 | InvitationExpiryJob＋白名单四任务＋有效 pending 口径 | InvitationIT＋实机待接受 0（过期行不计） |
| F-09 | 中 | 迁入重发复用 resend（轮换/重置/带链接） | OrgMigrationFlowIT＋OrgMigrationIT 新断言 |
| F-10 | 中 | 订阅空态 404 ORG_SUBSCRIPTION_NOT_FOUND | OrganizationIT/FulfillmentIT |
| F-11 | 中 | JSON 统一 JSONUtil（安全转义＋校验 400） | QuotaIT/PolicyIT/OrderIT |
| F-12 | 中 | 行级 try/catch 不中断＋发信失败回滚插入 | InvitationIT 红二例转绿 |
| F-13 | 低 | quota 字段登记回写 §7.8 | guardrails 绿 |
| F-14 | 低 | IdempotencyKeys/AdminAuditWriter/双定址对齐/日志脱敏/code 补码 | 各 IT 回归绿 |
| F-15 | 高 | 主进程直连 serverOrigin（不经内核，P-10 回正） | smoke 组织链红→SMOKE_PASS |
| F-16 | 高 | Form onFinish 值直传，删受控并存 | client-check＋smoke |
| F-17 | 中 | 协议注册前置＋单实例锁＋Home 入口 | client-check 绿 |
| F-18 | 中 | 授权模型 length>0 才收窄 | 实机策略页占位语义＋Organization.tsx:136 |
| F-19 | 中 | runOp 统一出口/单邀 Input/PaymentModal 共享可关/角色弹窗重置/StatusTag 扩状态/月份 DatePicker/CSV 转义 | 组件测试＋实机（失败 detail 浮现、弹窗两段确认） |
| F-20 | 低 | 魔法数收敛 token；死状态删除 | console 三件套绿 |
| F-21 | — | 浏览器走查完成（见 §4）；Electron 真机协议唤起仍待人工（无真机授权） | §6 遗留 |
| F-22 | — | 全部清理：3 worktree＋4 分支（均 merged）＋.phase4-queue.archived | `git branch -a` 仅 main |
| F-23 | 低 | 本报告注记：阶段 4 报告「61 文件/307 例」与实际（62 文件）有小出入，不回改历史报告 | 本节 |
| F-24 | 高（走查新增） | 登录只验凭据＋域可见性按角色（§5.1） | 实机 owner/admin/operator 三态 |
| F-25 | 中（走查新增） | 快捷入口 href 哈希改路由跳转 | 实机跳转 /ent/members |
| F-26 | 低（走查新增，不修） | 有效期/过期时间裸 ISO 串观感问题 | 遗留登记 §6 |
| F-27 | 中（走查新增） | 额度列表成员左连（未配置可首配） | QuotaIT 红→绿＋实机 0→2000 闭环 |
| F-28 | 中（走查新增） | 公开卡补 plan_version_id＋console 自持类型对齐 | PublicPlansIT＋实机在售版本渲染 |

## 4. 浏览器走查证据（T17）

环境＝隔离库 uwork_e2e_walk（IT 种子）＋真实 server 8080＋console dev；走查后已清理。**工具限制说明**：chrome-devtools 截图落盘被工作区根限制、macOS 屏幕捕获无权限——像素截图未能落库，本节以 a11y 快照文本与会话内截图为证据（六链重采的截图绑 commit 留待有权限环境补采）。

- 企业域六页（/ent、/ent/members〔邀请 Tab〕、/ent/quota、/ent/policy、/ent/spaces、/ent/plan）深浅双主题渲染正确；owner 单域锁定、operator 双域切换（§5.1）。
- 实机交互链：邀请发送成功（待处理＋72h＋重发/撤销）；额度首配两段确认闭环（0→2000）；策略页占位语义（留空=不收窄）；套餐页订阅卡＋在售版本＋续费按钮；月度口径页签（DatePicker＋四列分列＋代开列）。
- 走查抓出并修复 F-24/F-25/F-27/F-28（§3）；审计轮漏网项补入整改闭环。

## 5. 歧义处置留痕

| 处置 | 落点 |
|---|---|
| F-24 前走查发现的 registerInvited 返回体透传会话凭据经渲染层桥（既有行为） | 待裁项 §6（建议后续以 accountView 式投影收口，P1） |
| R1：code=null 五处补码选 ORDER_INVALID_STATE＋ORG_NAME_INVALID | cf560a0/1f82e99 注释 |
| R1：引号组织名按 P-10 放行，以安全转义＋正向断言承载 F-11 | 1f82e99 |
| R2：code=null 复用登记码映射（载荷→ORG_POLICY_INVALID 等） | cf560a0 注释 |
| R2：accept 域本就仅 token 定址，管理面双定址为 §7.4.5 登记形态保留 | cf560a0（如后续收窄定址须同步 console MembersPage） |
| R2：JDBC UTC 参数与会话 NOW(6) 八小时差修正 | 327fb15 |
| R3：anonJsonDirect 匿名基座扩展／serverOrigin 本地复刻 | 5bfabc4 |
| R4：PaymentModal 落 domains/enterprise/payment（组件边界仅 StatusTag） | cd19a15 |
| R4：antd6 DatePicker dayjs 类型→非受控＋dateString | cd19a15（实操留待浏览器走查——已完成，实机正常） |
| F-25 修复随 F-28 同文件提交承载（未单独成笔） | 1ee21b5 |
| console 稳定性：97/97 双跑绿后收官轮出现 1 例 jsdom/rc-table 计时闪失，未复现 | 本报告 §2 注记 |

## 6. 遗留与待人工清单

1. **Electron 真机协议唤起**（uwork:// 冷启动/second-instance）：需真机授权实测，本轮以代码审查＋单实例锁判定＋冷启动缓冲承载，未真机验证。
2. **真实支付渠道联调**（Q-3b 延续）：商户号/沙箱密钥仍未注入，Fake 门不冒称通过（口径不变）。
3. **F-26 日期格式**（低）：订阅卡有效期、邀请过期时间、空间更新时间为裸 ISO 串——观感优化项，留待 UI 打磨轮。
4. **registerInvited 凭据透传**（待裁）：一步建号返回体会话凭据经渲染层桥，建议后续投影收口（P1）。
5. **renderer 组件测试基建**（P1 技术债，口径不变）：本轮不建。
6. **console 测试计时闪失**（低）：jsdom 下 rc-table getComputedStyle 噪音，两轮稳定复绿，未定位到确定性缺陷。

## 7. F-23 勘误注记

阶段 4 验证报告（verify-phase4-enterprise-2026-11.md §2.2）记载「61 个 IT 文件、307 用例」；本次实测 63 文件（含本轮新增）／383 用例，历史文档不回改，以本报告为整改轮证据。原报告用例数与实测数的差异部分来自 R2/R3/R4 新增用例，非原文虚报。
