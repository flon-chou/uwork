# 阶段 4 验证报告：企业端管理能力

> 类型：验证报告｜日期：2026-11-22｜执行载体：`.worktrees/p4-integration`（分支 `feat/phase-4-enterprise`）｜单代理一次性执行（存量归并＋T03～T14）
> 真源：[阶段 4 计划](../plans/phase-4-enterprise-2026-11.md)；判据真源=三端故事 GWT（enterprise/client/platform.md）；本报告为当时证据，不作为当前口径依据。

## 1. 执行概览与提交清单

首步存量归并：泳道 A（lane/a/T02，tip 430ba7b）经 `git merge --ff-only` 并入 integration；mr 门证据核验（文件清单与 `git show --stat` 一致）后在主测试库复跑 OrganizationIT/AdminOrgIT/RoundIT 19/19 绿；`.phase4-queue` 归档为 `.phase4-queue.archived`，泳道工作树移除（分支留档）；transition 幂等键待办随 T08 落实。

| 任务 | 提交 | 红验先行 | 复绿证据（真实用例数） | 影响面回归 |
|---|---|---|---|---|
| T02 归并＋勾选 | 6426d2a | （泳道 A 已红验：suspended 预检 403→200 实测） | 主库复跑 19/19（Organization 4＋AdminOrg 4＋Round 11） | — |
| T03 成员状态机/角色变更 | 9b607a0 | MemberIT 9 例首红（8×404 端点缺失＋并发错）＋移除后 checkpoint 原不停轮 | MemberIT 9/9 | MemberIT/GatewayProxyIT/GuardIT/DualProductLineIT/RoundIT 52/52 |
| T04 邀请链/一步建号 | 52f45ef | 9 例首红（端点缺失：席位满无拦截、registerInvited 未实现） | InvitationIT 5＋InvitedRegisterIT 2＋OrgMigrationFlowIT 2 | ＋RegistrationIT/LoginIT/DualProductLineIT/OrgMigrationIT 共 35/35 |
| T05 额度配置面 | 03b600f | QuotaIT 5 例首红（端点缺失）；生效时机＝PUT 后新轮 admitCall 即按新值拒 | QuotaIT 5＋MemberQuotaGuardIT 2（§5.10.3 算例 3 复验：实扣 min(应计,余额,余量)=50、尾差 32.25 平台承担不计 used 不追扣、FIFO） | ＋LedgerIT/DualProductLineIT/GuardIT 32/32＋LedgerIT 单跑绿 |
| T06 策略配置/三层拒绝 | 6ae4038 | 网关层红验：白名单外模型网关原 400→目标 403 断言首红；另揪出并修复 RulesResolver wasNull 先于读取致策略 NULL 被当 0 的既有缺陷 | PolicyIT 3＋L8PolicyChainIT 2 | ＋RoundIT/GatewayProxyIT/GuardIT/DualProductLineIT 48/48 |
| T07 订单/支付渠道 | f59d554 | OrderIT 4 例首红（端点缺失） | OrderIT 4＋PaymentCallbackIT 1（伪造拒/三次回调一次入账/失败 closed） | ＋DualProductLineIT 8/8 |
| T08 履约/建团首购 | a80dfca | 摘除 fulfillment_at 前置＋grant 幂等实测：重复回调将已履约订单改判 payment_conflict——断言红，恢复复绿 | FulfillmentIT 6（含 P-6 差价运行时公式、HAZARD-25 冲突、存续态、退订面）＋OrgProvisioningIT 3 | ＋LedgerIT/OrderIT/PaymentCallbackIT/AdminOrgIT/DualProductLineIT 27/27 |
| T09 催缴重试任务 | 7896131 | （白名单先扩三任务清单再装 @Scheduled——撞线前置处置） | RenewalRetryIT 7（催缴-1~7） | ＋DualProductLineIT/PaymentCallbackIT/FulfillmentIT 17/17 |
| T10 组织空间元数据 | 08c535a | OrgSpaceIT 5 例首红（端点缺失）＋两处既有语义缺口修复（归档空间被当个人空间路由；守卫未读组织状态） | OrgSpaceIT 5 | ＋RoundIT/GuardIT/MemberIT/QuotaIT/PolicyIT/L8PolicyChainIT 51/51 |
| T11 运营补验面 | 3245725 | （MonthlyReportIT/OrgMigrationFlowIT 扩例红绿随实现） | MonthlyReportIT 2＋OrgMigrationFlowIT 3（补验-1 全流程） | ＋ReconcileAdminIT/DualProductLineIT/OrgMigrationIT 22/22 |
| T12 console 企业域 | a58a5b5 | （组件测试先行随页开发） | EnterprisePages 5（门控/向导必填/移除文案/轮询收敛） | console 三件套：typecheck＋92/92＋build |
| T13 客户端组织入口 | 84d6fc6 | （client-check＋guardrails 为门；红绿详见 §6 待人工） | client typecheck 绿＋GUARDRAIL-14 绿 | smoke:identity 归 T14 全量门 |
| T14 验收门 | （本提交） | — | e2e-l3/l8/l9＝37/37；全量门见 §2 | — |

## 2. 全量验收门结果

| 门 | 命令 | 结果 |
|---|---|---|
| 默认门全量 | `make check`（guardrails＋paths-check＋kernel-test＋kernel-lint＋client-check＋console-check＋cloud-test） | 见 §2.1 |
| 全量集成 | `mvn -q test -Dtest='*IT' -Dgroups=it -Dsurefire.exclude.it=` | 见 §2.2 |
| L3/L8/L9 | `make e2e-l3 e2e-l8 e2e-l9` | 37/37 绿（Invitation 5＋InvitedRegister 2＋Quota 5＋MemberQuotaGuard 2＋Policy 3＋L8 2＋OrgProvisioning 3＋Fulfillment 6＋RenewalRetry 7＋MonthlyReport 2） |
| console 三件套 | `pnpm --dir uwork-console typecheck && test && build` | typecheck 绿；92/92；build 绿 |
| 客户端 | `make client-check`；`pnpm --dir uwork-client/frontend smoke:identity` | typecheck 绿；冒烟见 §5/§6 |
| 其他 | `make guardrails`；`git diff --check` | 全绿 |

### 2.1 / 2.2 结果明细（2026-11-22 收官执行，真实退出码）

- `make check`＝退出码 0：guardrails 三项＋paths-check＋内核 pytest 77 passed＋ruff/mypy（All checks passed）＋client typecheck＋console 92/92＋cloud-test（单元）全绿。
- 全量 `*IT`＝退出码 0：**61 个 IT 文件、307 用例、0 失败 0 错误**（含全部新域 IT 与既有回归面）。

## 3. US-ENT P0 14 条＋US-CLI-04 逐条 GWT 核对表

判据回指 [enterprise.md](../design/enterprise.md) / [client.md](../design/client.md) 编号，不复制判据；承载用例=计划 T03～T13 用例表。

| 故事 | GWT 覆盖（承载） | 结论 |
|---|---|---|
| US-ENT-01 组织空间 | 云端半边：空间-1~5（OrgSpaceIT：四组权限/同名唯一/成员目录/主体=组织/伪造与归档拒/游标墓碑/ suspended 联动）＋客户端目录/创建/墓碑展示（T13 Organization 页） | 过（Q-4 补验项单列 §4） |
| US-ENT-02 邀请-单个 | 邀请-1（InvitationIT：72h/库存哈希/pending 幂等/owner 产生即拒/token 零落库 DB 扫描） | 过 |
| US-ENT-03 邀请-CSV | 邀请-2（逐行逐信/失败清单不静默/席位中途不足保留已成功）＋界面（模板/失败清单下载，T12） | 过 |
| US-ENT-04 邀请四态管理 | 邀请-6（列表四态/重发重置过期幂等/撤销立即/过期接受拒 INVITATION_EXPIRED） | 过 |
| US-ENT-05 移除成员 | 成员-1/2/3/5（MemberIT：状态机两跳＋version+1/席位即时释放/个人资产不受影响/审计/旧令牌即时拒/守卫停轮/owner 保护/并发仅一笔生效） | 过 |
| US-ENT-06 成员退出 | 成员-1（leave 半边）＋客户端-4（T13：member 退出组织页消失、owner 阻止提示先转让） | 过（owner 阻止界面文案属客户端展示层，交互走查列待人工） |
| US-ENT-07 席位管理 | 组织-4（席位三数）＋邀请-5（满员拦截/扩容后可接受/释放） | 过 |
| US-ENT-08 成员月度额度 | 额度-1~6（QuotaIT＋MemberQuotaGuardIT：硬上限/生效时机/双耗尽码/算例 3 尾差/跨月/分账回归）＋申请邮件（P-8） | 过 |
| US-ENT-09 能力/模型白名单 | 配置面（PolicyIT 策略-1）＋三层拒绝（L8PolicyChainIT 策略-2：网关 403＋预检 400＋客户端置灰视图数据源 /me/organization.allowed_model_ids）＋分层 OQ-09（策略-4：个人主体不受组织策略） | 过（Q-4 补验项单列 §4） |
| US-ENT-10 并发上限 | 策略-5（默认=席位、只能收窄、超限 429 带占用与上限、预留位不受理）＋催缴-6（SKIP LOCKED 双实例） | 过 |
| US-ENT-11 生效时机与审计 | 策略-1/2（下一轮生效必测、在途快照不热更、审计前后值） | 过 |
| US-ENT-15 开通入驻 | 建团三项判定（OrderIT 订单-4）＋建团回调（OrgProvisioningIT 履约-2/7：同事务建团、快照建团、审计两事件、席位即时）＋信息维护（OrganizationIT 组织-2）＋暂停判据（组织-3 方案 A＋空间-5 在途守卫停）＋存续态（履约-8） | 过 |
| US-ENT-16 组织套餐 | 下单/幂等/差价/席位缩减/权限（OrderIT 订单-1/3/4/5）＋回调幂等（PaymentCallbackIT）＋履约矩阵（FulfillmentIT 履约-1/3/4/5/6）＋催缴（RenewalRetryIT 催缴-1~7，HAZARD-24）＋退订/auto-renew/到期提醒（FulfillmentIT 订阅面） | 过（真实渠道联调阻断见 §5） |
| US-ENT-17 角色变更 | 成员-4/5（MemberIT：三分支拒/owner 在任降唯一 admin 允许/并发互降集合保护/降级即时拒＋审计） | 过 |
| US-CLI-04 被邀侧 | 云端：邀请-3/4（InvitedRegisterIT：开放注册关仍有效/免验证码/失败整体回滚/邮箱一致接受/MISMATCH/已是成员幂等/单归属拒）＋落地页（InvitationIT：仅携 token/下载降级）；客户端：T13 InvitedRegister（设密页/已登录自动接受/换号引导）＋协议唤起（仅 token） | 过（Electron 端到端走查列待人工 §6） |
| US-PLT-12/16 补验 | OrgMigrationFlowIT 补验-1 全流程；MonthlyReportIT 补验-2/3（四列分列/恒等/代开不入收入/只读/冲突处置） | 过（总纲已收口注记） |

## 4. Q-4 补验项单列（依赖阶段 5 装配面；先例=阶段 3 Q-12）

- US-ENT-01「本机绑定文件夹并执行/空间间迁移」交互行——阶段 4 交付空间目录/创建/墓碑与计费主体解析；绑定与执行随阶段 5 工作空间。
- US-ENT-09「自定义能力三方式关闭的内核强制/已安装能力启用拒绝/市场安装按钮禁用」执行层——阶段 4 交付配置面＋服务端求值＋模型白名单三层拒绝；能力执行层随阶段 5 安装/装配。

## 5. HAZARD 红验与支付联调证据

- **HAZARD-24（催缴风暴）**：RenewalRetryIT 催缴-2——连续失败至上限，每日至多一笔（uq_order_renewal_day＋业务键＋当日预检）、每周期 3 笔封顶按全部已创建尝试计数、第 4 日不再建单、通知每尝试一封 ≤3/周期；无风暴无漏重试实证。
- **HAZARD-25（建团冲突吞款）**：FulfillmentIT 履约-3——回调窗口内账号已归属他组织 → payment_conflict（paid_at/金额/原因留痕、不入账不建团、不自动退款）；MonthlyReportIT 补验-3——处置视图可查、线下处置确认终态 closed＋审计、未处置重复回调不发放。
- **支付真实渠道联调（Q-3b）**：SDK 引入已核证（wechatpay-java 0.2.17、alipay-sdk-java 4.40.272.ALL，Maven Central 2026-11-22 查证）；**阻断**：微信商户号与支付宝沙箱密钥未注入（env：WECHAT_PAY_*／ALIPAY_*），真实渠道下单/回调验签未执行——不以 Fake 门冒称通过（P-11）。缺钥行为已验证为明确失败（PAYMENT_CHANNEL_UNAVAILABLE、不建伪成功订单，OrderIT 订单-3）。

## 6. 阻断清单与待人工复验清单

**阻断清单（外部依赖未注入，不阻塞其余验收）**
1. 微信支付商户号/密钥（无公开沙箱，Q-3b 真实小额）——真实下单与回调验签未执行。
2. 支付宝开放平台沙箱密钥——同上。
3. 回调验签失败计数限流：组件挂接点已留（公开端点＋即时 400 已验），限流参数随真实渠道流量特征配置。

**待人工复验清单（需人工判断或环境不可自动化）**
1. 浏览器浅/深主题走查：console 企业域六页（/ent、/ent/members〔含邀请 Tab〕、/ent/quota、/ent/policy、/ent/spaces、/ent/plan）＋平台域对账月度页签——六链重采先例需真实浏览器截图绑 commit。
2. Electron 客户端走查：邮件链接→落地页→uwork:// 唤起→设密建号→组织页（客户-1~5 界面层）；协议注册需真机（macOS open-url / Windows second-instance）。
3. 客户端 renderer 组件测试：客户端无测试基建（无 vitest 配置），InvitedRegister/Organization 组件测试待基建后补（P1 技术债登记）。
4. identity/kernel 冒烟扩展（邀请/组织链主进程半边）随 T14 全量门执行——结果见 §2.2。
5. 邮件真实投递（SMTP）：dev 日志投递器承载全部 IT；真实 SMTP 收件未授权（外发授权边界）。

## 7. 歧义处置留痕汇总

| 处置 | 落点 |
|---|---|
| 迁入 CSV 端点补登记（§7.4.6/§7.8） | T04 提交（先登记再实现） |
| 重发/撤销双定址（token 或 invitation ID——管理面明文不可见） | InvitationService |
| 邀请路径不发体验套餐（个人批次面阶段 5） | T04 提交 |
| /me/organization 增本人当期额度行（member 不可读管理面 quota 端点；向后兼容字段） | T13 提交 |
| 回读意图比对剔除 purchaser＋TreeMap 键序规范化（MySQL JSON 列重排） | OrderService |
| 组织并发策略取值 wasNull 先于 getInt 的既有缺陷修复 | T06 提交 |
| 建团首购邮箱「以邀请为准锁定展示」（唤起仅携 token，邮箱由服务端绑定） | InvitedRegister＋本报告 |
| 客户端无测试基建——renderer 组件测试转待人工/后续 | 本报告 §6 |

## 8. 门执行记录（收官回填）

- `make check`：退出码 0（内核 77＋ruff/mypy＋client-check＋console 92/92＋cloud-test）。
- 全量 `*IT`：退出码 0——61 文件 307/307。
- `make e2e-l3 e2e-l8 e2e-l9`：37/37 绿（退出码 0）。
- console 三件套：typecheck 绿；92/92；build 绿。
- `make client-check`：绿；`smoke:identity`：SMOKE_PASS（隔离库 uwork_e2e_foundation＋真实 server 18085，退出码 0）。
- `make guardrails`：三项全绿；`git diff --check`：干净。
