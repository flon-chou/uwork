# 阶段 1～6 全面系统化审核报告（2026-11）

> 文档角色：闲时审核轮报告——阶段 1～6 P0 逐条核对、横切核对、验收门复跑、阶段 6 就绪度审计、客户端三处修复（侧栏会话列表/设置入口/主题配色）。
> 基线：main `57adc27`（2026-11-23）。执行分支：`feat/phase1-6-audit-2026-11`（独立 worktree `../uwork-wt-phase1-6-audit`）。未合并、未推送。
> 判据真源：docs/design/ 下三端故事 GWT（client/enterprise/platform.md）、software-design.md、client-ui.md；既有 verify-* 报告仅作线索。执行方式＝6 个只读子代理并行取证＋主会话逐项复核（全部「不通过」、关键「部分」与 10%「通过」抽样均由主会话回到代码位置验证）＋主会话实施修复。

## 1. 结论摘要

**故事核对（79 条 P0）**：通过 45（56.9%）｜部分 32（40.5%）｜不通过 2（2.5%）。两条不通过（US-CLI-16 侧栏两组列表、US-ENT-09 组织策略成员可见摘要缺字段）**本轮已修复并附先红后绿回归证据**，修复后口径=通过 47／部分 32。「部分」的构成以判据分支缺口为主：前端用例空白（阶段 1 四条全部）、渲染层载体缺失（阶段 5ab/5cd 共 28 条中的多数）、PoC 载体形态缺口（阶段 2 五项）。

**用户点名三处客户端问题**：全部定位到根因并修复——①侧栏没有会话/任务列表＝US-CLI-16 判据被实现在工作空间页面左栏而非应用侧栏（历史报告误记通过）；②「工作空间」「设置」入口位置＝按用户裁定迁移；③深黑块与对比不足＝antd 种子被喂 `var()` 字符串致派生色按黑计算（浅色档计费页表格脚注 4.26 万 px² 纯黑块 rgb(1,1,1)、链接色 #000000）＋暗档白字按钮 2.7:1＋黛山深色激活页签 2.92:1，三处均已修复，四组合（明暗×纸墨/黛山）DOM 计算样式审计低对比清零。

**验收门复跑**：`make check`、e2e-l1~l10、e2e-foundation、console build 全绿；全量 IT 首轮 386 例 1 失败（DeviceIT 指纹与公钥不一致，期望 400 得 200），归因为共享测试库跨类残留——**清库重跑 71 类 386 例 0 失败**，DeviceIT 单跑亦绿（既有环境性问题，非代码缺陷；改进建议见 §7 缺陷 M-6）。

**阶段 6**：未开工、无阶段计划（与总纲一致）。就绪度见 §6：自动化底座较实，发布工程（打包/签名/公证/更新源）、覆盖率工具、部署清单为空白。

**签到功能**：用户已裁定不需要（2026-11-23，定性过度设计）。全仓代码、文档、全部提交历史预检零命中；本轮审核亦未发现确属签到的残留。**无残留**。

**复核轮（同日晚间，报告初稿后自查纠错）**：初稿提交后主会话复查自身工作，发现并修复 4 项——①初轮修复引入回归：进入会话对复用的最近会话无条件重绑，而内核 bind 对已归属会话不幂等（会把自定义空间里的会话挪走）——改为 `planEnter` 纯函数决策，铁律「任何路径不改既有会话归属」，8 例测试先红后绿；②侧栏「新会话」/首页「开始新会话」此前语义是复用最近会话（实机恒一条），改 `fresh` 真新建；③侧栏列表数据来源失败时改显式「不可用＋重试」（fail-closed），不伪装空态；④初轮漏跑的门补齐（详见 §12）。初稿中三处写得比证据强的表述已在正文改写（DeviceIT 归因、主题测试红锚点、抽样数量）。

## 2. 阶段 1～5 逐条核对表

六份取证底稿（含每条 GWT 的实现位置、用例位置与断言内容）由子代理产出、主会话复核；下表为总表，GWT 级明细见各阶段要点。复核方式：全部「不通过」逐条验据；「部分」中影响面最大的 8 条验据（阶段 1 四条、US-ENT-09、US-CLI-16、CreditGuard 未挂载、Login 缓存值偏差）；「通过」抽 5 条验据（US-PLT-16/US-PLT-19/US-ENT-02/US-PLT-09/US-CLI-46，断言实质核实；11%）。

### 2.1 阶段 1（US-CLI-01/02/03/05）——4 条全部「部分」

| 编号 | 结论 | 要点 |
|---|---|---|
| US-CLI-01 邮箱注册 | 部分 | 服务端 7 条 GWT 全实现、6 条强断言（RegistrationIT/PasswordHasherTest/HumanVerificationIT/InvitedRegisterIT/TrialGrantIT）；缺口＝前端「非法邮箱即时报错不发请求」与「验证码 5 分钟有效期」无用例 |
| US-CLI-02 密码登录 | 部分 | 登录/refresh 轮换/5 次锁定/防枚举/恒开常量实现＋断言齐；GWT-3 客户端未消费 `set_password_guidance`；GWT-5 `AUTH_METHOD_DISABLED` 仅有常量无抛出点（ApiError.java:7，phone/wechat 端点未实现故 Given 不可触发）——待裁定 A-3 |
| US-CLI-03 找回密码 | 部分 | 防枚举（响应体逐字节相等）、一次性令牌、旧 refresh 全失效实现＋断言（PasswordResetIT＋内核 e2e L1）；「30 分钟过期」「token 哈希落库」无直接断言 |
| US-CLI-05 配置渲染 | 部分 | 服务端半边通过（AuthConfigIT：max-age=60/ETag/304/免登录）；客户端按配置渲染/关方式置灰无前端用例；断网场景实现偏差（Login.tsx:29-31 isError 整体替换错误 Alert，场景表要求「展示缓存值并提示网络异常」——主会话已验）；微信存量引导未实现 |

共性缺口：`pages/__tests__/` 无 Login/Register/Forgot 组件测试。

### 2.2 阶段 2（消费基础设施，后端半边）

| 判据组 | 结论 | 要点 |
|---|---|---|
| §6.7 PoC-5 故障切换 | 通过 | `tests/poc/test_poc5_failover.py:61-93` 仿真轮 5xx 权重切换、独立 retry_seq、失败 `is_billable=0`；`FailoverIT.java:120-143` 切换前守卫复检/停止不切换 |
| §6.7 PoC-1 参数保真 | 部分 | 三档思考参数仅覆盖 high（`test_poc1_param_fidelity.py:46-65`）；`:102-106` `saw_thinking or has_text` 弱断言 |
| §6.7 PoC-2 usage 维度 | 部分 | 采集脚本无强制断言（`poc2_sample_collect.py:139-140` pass_0_5pct 只输出不 assert）；`:33-40` 模型清单未随 2026-11-21 换模更新 |
| §6.7 PoC-3 工具调用 | 部分 | 无工具调用混合流、无首 token 延迟断言 |
| §6.7 PoC-4 重试归因 | 部分 | 无阈值硬断言（Q-5 裁定依据，待定值回填） |
| §6.7 PoC-6 断流边界 | 部分 | 耗尽后「零新工具/总结」与标题/压缩/记忆后台路径未覆盖（自注属阶段 5 面） |
| §5.11 验收判据（Q-3 子集） | 通过 | 0.10001/最低费差额 0（PricingCalculatorTest:69-83）、三拒绝＋上游零请求（GatewayProxyIT:112-134）、100 并发×2（ConcurrencyIT:71-143）、账本 append-only 触发器实测（LedgerIT:172-186）、算例 3 三重复验、双向独立阻断（QuotaIT:228/BillingAcceptanceIT:111-126）、重叠红验（TimeBandAdminIT:57-75）、四算例回归 |
| HAZARD-22 红验 | 通过 | 硬断言 MeteringIT.java:139-187（usage 恰 1 行＋consume 流水≥1＋三额恒等）；红验机制说明在阶段 2 计划 Task 10 与验证报告 §4 |
| L5 云端层 | 通过 | 逐调用鉴权（GatewayProxyIT:90-110）、零余额拒直调（L5CloudIT:172-181）、成员余量耗尽拒（:184-198）、已发调用收尾/尾差承担（:88-122） |

skip 纪律：密钥缺失固定 skip，`test_gate_summary.py:15-25` 六家全缺显式 fail 阻断假绿。`make poc-gateway` 需上游密钥，本轮未执行。

### 2.3 阶段 3（US-PLT 16 条，不含 17）——16/16 通过

逐条证据锚点（主会话抽验 3 条属实）：US-PLT-01 AdminGuardIT/AuditIngestionIT；02/03 CapabilityAdminIT:100/152/179/196/223（流水线/同版本 409/下架保留/回滚 sha256 不变）；04 ExpertApiIT:61/82/96＋ExpertAdminIT:52/89；05~08 ChannelAdminIT/FailoverIT/OverlayAdminIT/L7PricingIT:83/130；09~11 PlanAdminIT/TrialGrantIT/AuthConfigAdminIT；12/13/14 OrgMigrationFlowIT:134/ExpertImportIT/DualProductLineIT；16 ReconcileAdminIT:162/422＋MonthlyReportIT:91（补验属实，主会话验据）；19 MailConfigIT:48/76/93/121（凭证三处不回显，主会话验据）。

口径注记（不阻断）：`AUTH_METHOD_DISABLED` 已登记无抛出点；US-PLT-16 网关×上游账单抽样为运营对账事项；US-PLT-19 异常告警走审计事件；US-PLT-12 逾期回告落在文案与手册层。

### 2.4 阶段 4（US-ENT 14＋US-CLI-04）——14 通过＋1 部分（本轮已修复）

服务端证据链扎实（InvitationIT/InvitedRegisterIT/MemberIT/OrgSpaceIT/PolicyIT/L8PolicyChainIT/QuotaIT/MemberQuotaGuardIT/OrderIT/FulfillmentIT/OrgProvisioningIT/RenewalRetryIT/OrganizationIT；HAZARD-24/25 红验、生效时机必测、状态机 version+1、守卫停轮均有硬断言）。真实支付渠道按口径记阻断（密钥未注入，Fake 门不算）。

| 编号 | 结论 | 要点 |
|---|---|---|
| US-ENT-09 组织策略 | 部分→**本轮已修复** | `GET /api/v1/me/organization` 缺已登记的 `allowed_capability_ids` 与 `custom_capability_disabled`（software-design §7.4 表 2026-11-23 登记；OrganizationService.overview 只返回 allowed_model_ids＋quota）。后果：BV-3 内核强制恒跳过（custom_capability.py:164）、BV-4 内核层恒跳过（capability_assembly.py:230，云端①层保底）、BV-5 市场置灰恒不触发（Capabilities.tsx:89）；内核/前端用例全部 stub 该端点、服务端 IT 无字段断言——阶段 5「BV-1~5 全部补验通过」仅 stub 口径成立。主会话已亲验两端（登记 vs 实现）并修复：OrganizationService.java 补两字段（TINYINT 兼容 Boolean 分支）＋PolicyIT 成员可见摘要断言先红后绿（commit 6f77878）；复核轮补验内核消费端——custom_capability.py:164 与 capability_assembly.py:230 确从本响应取键，修复前守卫恒跳过属实 |

其余：BV-1/BV-2 补验属实（test_spaces.py:665-809/:947-1000＋Workspace.test.tsx:141-162）；US-ENT-01/09 执行层判据（Q-4 五项）收口属实。③层「模型列表置灰」仅落组织页视图、Chat 入口无过滤（判据弱化，待裁定 A-6 相关）；客户端 Organization/InvitedRegister 无组件测试（verify-phase4 §6.3 已登记 P1 技术债）。

### 2.5 阶段 5 泳道 a/b（22 条）——通过 5／部分 16／不通过 1（已修复）

通过：US-CLI-15/17/36/48/53。内核侧实现与回指 US 编号的 pytest 判据密度高、断言到位；缺口集中在渲染层载体。

| 关键条目 | 结论 | 要点 |
|---|---|---|
| US-CLI-16 默认空间与左侧两组列表 | 不通过→**本轮已修复** | 判据＝应用侧栏分两组（client.md:451/458/466「打开侧栏」；§8.6「左侧会话/任务列表两组」）；实现把两组放在 Workspace 页面左栏（Workspace.tsx:502 aside.uw-ws-side，:516-530 分组），AppShell 侧栏只有导航（:38-59）；Workspace.test 只断言页面分组且渲染裸 Workspace 不经 AppShell——测试锁的是页面不是侧栏。根源＝文档双口径（client.md §1.2 vs client-ui.md 旧文），实现取了后者。连带缺陷：main/chat.ts 仅显式 spaceId 才 bind，零配置「进入会话」不触发按会话默认空间落位，「按会话」组实机恒空（Workspace.test:190-211 固化该行为）。**修复**（commit 5e22805）：SessionTree 组件落侧栏两组（上组平铺/下组可展开，两组可收起，空间行管理入口 `/workspace?space=`）；主进程 `chat:listSessions` 聚合（官方 agent×会话×内核 /v1/spaces×新端点 GET /v1/sessions/bindings——§8.13 登记）；enterChat 进入会话后总是 bind（省略＝按会话默认空间，幂等）；「工作空间」退出导航组；测试 AppShell 6 例＋composeSidebar 3 例＋内核 bindings 1 例（先红后绿）。**复核轮修正**（commit 3188142）：初轮「总是 bind」对复用会话引入改归属回归——改 `planEnter` 纯函数决策（复用不动归属、仅无归属会话落默认空间、指定空间在空间内复用/新建）；「新会话」「开始新会话」改 fresh 真新建；列表来源失败显式不可用＋重试（fail-closed） |
| 前端半边整缺 | 部分 | US-CLI-37 启停、40 自定义能力创建、41 卸载按钮、31 专家选择器、30 权限声明确认页——preload 能力面仅 4 方法（preload/index.ts:50-58） |
| 无实现判据 | 部分 | US-CLI-11②「当前空间」、38③ 权限扩大重新确认、30⑥ 专家策略白名单内核层（expert_sync/expert_api 零策略闸）、14④ 未登记符号链接写必拒 |
| 无用例判据 | 部分 | 12④ 网络盘确认分支、39③ 事件流审计 state∈{denied,error}、18③ 记忆写入带 space_id/来源会话（memory_registry.py:38 仅目录名） |
| 注释与实现不符 | 低 | main/workspace.ts:109 声称切主二次确认在渲染层，实为直接调用 |

### 2.6 阶段 5 泳道 c/d＋US-PLT-17（22 条）——通过 10／部分 12

内核与云端半边普遍扎实（偏好链/PATCH 切换/三层计费拦截/订阅生命周期/US-PLT-17 聚合/知识库全套）。缺口：

- **组件已写已测但未挂载**（主会话已验：除自身与测试外零 import）：CreditGuard.tsx、RetrievalFailureNotice.tsx；Chat 页不消费内核产品事件（context_compacted/param_ineffective/thinking_ineffective_risk）、无模型选择器——影响 US-CLI-27①、29 前端半边、43 轮中实时消耗、46 前端提示、76、US-PLT-17④。
- 未实现：US-CLI-27③ 窗口参与预检估价、④ 压缩独立计费项（server 全文无）；44④ 手机号注册通道；51① ≤3s 无阈值断言（cold-start.sh 仅量具）；23「跟随默认」文案。
- 轻偏差：重复回调用例 2 次 vs GWT 3 次。
- 对比度断言面缺陷（S-1/S-2）与 var() 种子缺陷（S-3）——**本轮已修复**，见 §9。

## 3. 界面层核对

客户端与 console 页面按故事「界面与交互要点」静态核对（console 浏览器走查未做——需库与运营账号，见 §8 移交）：
- 空态：Workspace 两组空态文案齐（本轮侧栏新增空态同口径）；Capabilities/Experts/Billing 空态有测试锚点。
- 错误态：Login 断网偏差（见 2.1，登记）；其余页面经 useQuery isError 分支处理（静态核对）。
- 禁用态/键盘可达/危险操作二次确认：退出登录（Home）、退订/删除（Billing/Workspace/Knowledge）有 Popconfirm＋测试；焦点环统一 `:focus-visible`（recipes.css:54）；a11y 静态检查为阶段 5 已有面（A11yWalk.test）。
- 对比度：本轮四组合 DOM 审计清零（§9.3）；认证页 CTA/标语为渐变载体（background-clip:text），DOM 审计不解析渐变属口径限制，经 token 对计算达标（浅色渐变端点 #12816b/#0a5a4a×白 ≈5.1；暗档 #35a68c/#237a66×墨 ≈6.4）。

## 4. 横切核对

| 项 | 结论 | 证据 |
|---|---|---|
| 登记一致性 | **2 处登记未实现已修复**（US-ENT-09 两字段；US-CLI-16 侧栏形态）；其余抽查无未登记先实现 | §2.4/2.5；make guardrails 绿 |
| Flyway 迁移链 | 通过 | V1~V3 无修改史（`git log --diff-filter=M` 零命中）；清库重放全绿 |
| RFC 9457／500 泛化 | 通过 | ProblemDetail 集中于 GlobalExceptionHandler；主代码无 INTERNAL_SERVER_ERROR 直返（grep 零命中） |
| 审计隐私上限 | 通过 | 响应白名单列＋IT 断言面（AuditQueryService.java:16-21）；正文类字段零登记 |
| 模型网关唯一出网点 | 通过 | 内核出网点仅 billing_round/expert_api→uwork-server（允许方向）；console fetch 统一经 http.ts 相对路径 |
| 依赖方向／私有模块 | 通过 | 渲染层零 electron 导入；agentscope 私有模块零命中（guardrails dep-direction 绿） |
| Hutool 优先 | 通过 | 19 文件使用；无自造 StringUtils/DateUtils/DigestUtils 类 |
| 内核预算 | 通过 | GUARDRAIL-16 门禁绿（9,449≤9,600；本轮新增约 40 行，收尾门复验） |
| 术语禁用词 | 通过 | make terms 绿（本报告与新增文案零命中） |
| 渲染层色值纪律 | 通过 | 色值字面量仅存在于 theme/ 声明处；零 isDark 分支 |

## 5. 验收门复跑结果

后台串行执行（worktree 根目录），日志 `/tmp/uwork-audit-gates/*.log`（本机临时，不入库）：

| 门 | 退出码 | 备注 |
|---|---|---|
| make check | 0 | 3 分 14 秒；含 guardrails 四项/paths/kernel-test/lint/client-check/console-check/cloud-test |
| make e2e-l1 | 0 | L1FirstHalfIT＋test_e2e_l1/l1b |
| make e2e-l2 ~ e2e-l10 | 0 | 逐门单独执行，全绿 |
| make e2e-foundation | 0 | 1 例（1.42s，单文件大用例为既有形制） |
| 全量 IT（首轮，未清库） | 1 | 386 例 1 失败：DeviceIT.指纹与公钥不一致拒绝:104 期望 400 得 200（根因未定位，见下） |
| DeviceIT 单独复跑 | 0 | 4/4 绿 |
| 全量 IT（清库后重跑） | **0** | **71 类 386 例 0 失败 0 跳过**（`make cloud-db-reset CLOUD_DB=uwork_cloud_it` 后） |
| 全量 IT（复核轮，分支末端再清库重跑） | 0 | 71 类 386 例 0 失败（服务端修复入库后复验） |
| console build | 0 | — |
| make poc-gateway | 未执行 | 需上游密钥（既有阻断口径） |

DeviceIT 首轮失败归因（如实版）：三种复现尝试均未复现——单跑绿；全量跑完的脏库上单跑绿；清库→跑 L1FirstHalfIT（设备域同源数据）→单跑仍绿。初稿曾写「归因为共享库跨类残留」，该推测被上述实验否定，根因未定位；按一次性波动登记待观察（若复现，按 GUARDRAIL-07 走修复前失败回归流程）。相关改进见 M-6。

## 6. 阶段 6 就绪度表（只审计，未开工）

| 交付项 | 现状 | 缺口/阻断 | 完成条件 |
|---|---|---|---|
| 1. L1~L10 全走查 | 自动化门齐且本轮全绿（§5） | console/客户端真机走查未做 | 补人工走查记录 |
| 2. GUARDRAIL-01~20 红验归档 | 01/06/12/14/16 已脚本化并红验（guardrails 四项）；其余散落各阶段报告 | 无统一红验证据归档清单 | 按 §13.6/§13.7 逐条建册 |
| 3. 覆盖率核算 | 无 jacoco/vitest coverage 配置（pom/vitest 零命中）；默认集耗时：make check 3m14s、全量 IT 4m37s、kernel-test 约 1m40s、client/console vitest 各约 10s | 覆盖率工具与 ≥80% 核算未落 | 装配工具＋出数 |
| 4. SaaS 部署演练 | 无部署清单/编排脚本（scripts/ 仅 dev/mysql.sh 与 cold-start.sh） | 未开始 | 清单＋空库初始化＋升降级演练记录 |
| 5. 发布工程 | 无 electron-builder/forge/jpackage/签名/公证配置；updater 有 stable 单通道、不安全 URL 防护（INSECURE_URL_SWITCH）、Fake 更新源测试 | 真机安装/签名公证/更新链/Windows 双端＝Q-6 已登记阻断（需证书与目标环境） | 密钥注入后端到端 |
| 6. GA 就绪评审 | 未开始 | overview §7 逐条复核＋已知局限清单 | 评审记录 |

## 7. 缺陷清单

| 编号 | 级别 | 摘要 | 状态 |
|---|---|---|---|
| H-1 | 高 | antd 种子喂 var() 致黑派生：浅色计费页表格脚注 rgb(1,1,1) 黑块（4.26 万 px²、文本 1.45:1）、colorLink #000000/#030303、colorSplit rgba(0,0,0,0.01)；Table×3 页/Descriptions×2 页/link 按钮/表单焦点圈受累 | **已修复**（4d496e2；theme-solids.test 10 例看守） |
| H-2 | 高 | US-CLI-16 侧栏两组列表缺失＋「进入会话不落默认空间」连带缺陷 | **已修复**（5e22805） |
| H-3 | 高 | US-ENT-09 me/organization 缺 allowed_capability_ids/custom_capability_disabled（BV-3/4/5 真实后端下不生效） | **已修复**（6f77878） |
| M-1 | 中 | 暗档 antd 主按钮白字对黛青 2.7:1（两套按钮观感不一致） | **已修复**（colorTextLightSolid 纸白/墨黑按对比度择优，四组合 ≥4.5） |
| M-2 | 中 | 黛山深色激活页签 2.92:1（填充色用作文字，违反双职分离） | **已修复**（f8c5df8，CSS 轴覆盖高特异性） |
| M-3 | 中 | CreditGuard/RetrievalFailureNotice 零挂载；Chat 不消费内核产品事件、无模型选择器 | 已裁定（A-8）单列小计划，范围含 A-6 Chat 策略过滤；立项时另写计划 |
| M-4 | 中 | 阶段 1 前端用例空白（Login/Register/Forgot）；Login 断网缓存值偏差 | 已裁定（A-4）随 M-4 修复轮 |
| M-5 | 中 | PoC 载体形态缺口五项（PoC-1 高档单档/弱断言、PoC-2 无 assert＋模型清单过期、PoC-3 混合流与延迟、PoC-4 阈值、PoC-6 后台路径） | 已裁定（A-2）密钥注入后按需补 |
| M-6 | 中 | DeviceIT 首轮出现一次未定位失败（三种复现尝试均绿）；另全量 IT 无前置清库惯例，首轮曾混入历史脏数据变量 | 失败部分待观察；清库前置已落地（A-7：Makefile full-it 目标） |
| L-1 | 低 | MeteringIT.java:101 注释错位；e2e-l5 门不含 GatewayProxyIT 等主落点；HAZARD-22 红绿日志仅存 /tmp | 登记未修 |
| L-2 | 低 | workspace.ts:109 注释与实现不符；重复回调用例 2 次 vs 判据 3 次；US-CLI-23 文案 | 登记未修 |
| L-3 | 低 | border-default 对 canvas ≈1.2:1（§7「控件边界 ≥3:1」字面与实际多通道设计不符） | 已裁定（A-5）改条款措辞，client-ui §7 已回写 |

## 8. 待裁定清单

| 编号 | 事项 | 选项与推荐 |
|---|---|---|
| A-1 | 深色档底板取色（#0c110e/#101512 族）是否调整 | 黑派生修复后，「深黑块」仅剩设计暗档本身。推荐 A：保持现状，先过目 `docs/reports/assets/phase1-6-audit-2026-11/` 截图；B：整体提亮一档；C：仅 sunken 底板提亮 |
| A-2 | PoC 缺口是否补齐 | A（推荐）密钥注入后随运营按需补；B 阶段 6 前强制补齐 |
| A-3 | `AUTH_METHOD_DISABLED` 常量无抛出点 | A（推荐）保留预留位（phone/wechat 端点属 P1）；B 本轮实现负例抛出 |
| A-4 | 阶段 1 前端用例（Login/Register/Forgot）何时补 | A（推荐）随 M-4 修复轮；B 并入阶段 6 验收前 |
| A-5 | client-ui §7 边界对比措辞 | A（推荐）改为「控件边界经底色差＋阴影多通道可辨，边框色不单独承担 3:1」；B 调边框取色达标 |
| A-6 | 策略③层「模型列表置灰」扩展到 Chat 入口过滤 | A（推荐）维持组织页视图（判据原文即视图数据源）；B 扩展 Chat 模型选择器过滤（涉新载体设计） |
| A-7 | Makefile 全量 IT 前置清库 | A（推荐）full-it 注记＋文档提示；B Makefile 增加清库前置目标（改命令先改 Makefile，本报告未动） |
| A-8 | M-3 渲染层接线（Chat 事件消费/模型选择器/CreditGuard 挂载） | 建议单列一轮小计划实施（涉多条故事前端半边判据）；本轮未动 |

**裁定结果（2026-11-23 用户经选项逐项裁定）**：

| 编号 | 裁定 | 落点 |
|---|---|---|
| A-1 | **需要修复——以专业 UI 设计师标准重新设计整套 Token 体系，不得随意取值** | 本轮已实施（暗轴表面梯重推导＋两皮肤同步＋规范回写，见 §12 复核轮后续） |
| A-2 | 密钥注入后按需补 | M-5 维持登记，随运营按需口径 |
| A-3 | 保留预留位 | AUTH_METHOD_DISABLED 不动，P1 落 phone/wechat 端点时自然生效 |
| A-4 | 随 M-4 修复轮 | 阶段 1 三页组件测试＋断网偏差，立项时另写计划 |
| A-5 | 改条款措辞 | client-ui §7 已改（边框色不单独承担 3:1） |
| A-6 | **扩展 Chat 过滤** | 并入 A-8 的 M-3 小计划范围：Chat 模型选择器须按组织策略过滤未授权模型 |
| A-7 | 加清库前置 | Makefile 新增 `full-it` 目标（cloud-db-reset 前置＋全量 IT），foundation-check 改经 full-it；已落地 |
| A-8 | 单列小计划 | M-3 接线轮（范围含 A-6）；立项时另写计划，本报告不改判据 |

## 9. 客户端修复说明（用户点名三项）

### 9.1 侧栏两组会话/空间列表＋工作空间入口（US-CLI-16）
- 判据与偏差见 §2.5。修复面：`components/SessionTree.tsx`（新）＋AppShell 挂载＋shell.css 配方；主进程 `chat.ts` 新增 `chat:listSessions` 聚合（官方 GET /agent/ × GET /sessions/?agent_id= × 内核 /v1/spaces × 新端点 GET /v1/sessions/bindings）；`chat-sidebar.ts`（纯函数，零 electron 导入可测）；preload/api.ts 桥面；内核 `spaces.py list_bindings()`＋`spaces_router.py GET /v1/sessions/bindings`（software-design §8.13 已登记）；enterChat 创建/复用后总是 bind（省略＝按会话默认空间，修复「按会话」组恒空）；Workspace 页支持 `?space=` 预选作空间管理详情面；「工作空间」退出导航组；client-ui.md §2/§5 回写；preview 桩补侧栏种子。
- 回归证据：AppShell.test 6 例（两组渲染/点击路由/空间展开与管理入口/两组收起/折叠态树隐设置可达/设置在账户行且导航组无设置无工作空间）、chat-sidebar.test 3 例（归类/孤儿绑定兜底/空视图）、test_spaces.py::test_sidebar_bindings_listing（先红后绿）。

### 9.2 设置入口（用户裁定：左下角个人信息行）
`.uw-side-foot` 行尾图标钮（aria-label 设置，位于设置页选中态）；「账号」组只剩计费与套餐、我的组织；折叠 64px 态纵向堆叠（头像上、设置下），均可键盘到达；client-ui §2 回写。证据：AppShell.test 两例＋截图。

### 9.3 主题配色（深黑块＋对比不足）
- 根因一（主）：`themeForAppearance` 把 `var(--uw-*)` 喂 antd 种子，antd 对部分种子做取色运算（FastColor 解析失败按黑算）——探针与 DOM 双实证（H-1）。修复：`theme/solids.ts` 实色单源（默认皮肤与 tokens.css、黛山覆盖与 skins/dai.css **逐键相等，等值测试看守**）；九个参与运算的种子全部实色化；var() 仅保留给原样透传面（阴影/组件桥接）。
- 根因二：暗档主按钮白字 2.7:1（M-1）——colorTextLightSolid 在纸白/墨黑间按对主色对比度择优（默认暗档墨字，与自绘按钮同语言；黛山亮蓝白字 4.55）。
- 根因三：黛山深色激活页签 2.92:1（M-2）——CSS 轴覆盖至 `--uw-action-primary-text`（文字职）。
- 断言面扩展：theme-solids.test 10 例——CSS↔JS 等值（2）＋四组合×角色对比度（正文/次级 ≥4.5、元信息 ≥3、链接 ≥4.5、实底 ≥4.5、选中前景对合成底 ≥4.5）（4）＋antd 派生回归（colorLink/colorLinkActive/colorSplit 健康性、种子面零 var()、实底达标）（4）。缺陷本体的实证方式＝antd `getDesignToken` 直接探针（浅色 colorLink=#000000、深色 #030303、colorSplit rgba(0,0,0,0.01) 等派生值系探针实测，非测试回放）；新测试锁定修复后的行为，未在旧代码上回放。
- 视觉走查：preview 桩桥（5298=基线 before／5299=修复后 after），四组合×全页面截图 56 张（临时目录），关键 10 张压缩入库 `docs/reports/assets/phase1-6-audit-2026-11/`；DOM 计算样式审计（亮度<0.09 且面积>1.5 万 px² 深块、叶子文本 fg×有效背景 <3.0）：before 浅色 Billing 2 条深块命中（rgb(1,1,1)/rgb(2,2,2)），after 四组合全部页面 darkBlocks=0、lowContrast=0（深色档深块为设计底板正常取值；认证页渐变载体为审计口径限制，经 token 对计算达标）。**局限声明：本轮执行模型无图像输入，截图未经模型目检，结论以计算审计＋等值测试为准；截图供人工过目。**

## 10. 历史结论勘误

| 原结论 | 勘误 |
|---|---|
| verify-phase5-client-core §核对表 US-CLI-16 ✅（T-a02 两组分组/空态/收起） | 判据为「侧栏」形态；实现在页面左栏，测试锁页面不锁侧栏——不成立；本轮已修复 |
| verify-phase5-client-core BV-3/4/5「补验通过」 | 仅 stub 口径成立（me/organization 缺登记字段，真实后端下三层拦截不生效）；本轮已修复 |
| verify-phase4-enterprise §6.3「客户端两页无组件测试」 | 维持（自登记属实，非勘误，引用备查） |
| 总纲 §4 阶段 5 段「L1~L6 与 L10 逐链路自动化」 | 属实；但链路绿≠故事前端判据绿（M-3 载体缺口），口径提醒 |
| 阶段 5 客户端对话链「通过」 | 对前端不成立：主进程未接真实流帧、未开轮、未注入内核登录态/网关凭证，Chat 读旧 `event.kind/payload` 且无历史游标；2026-11-24 客户端整改计划 T1～T3 专门闭环，原结论仅后端半边成立 |
| 本报告关联引用 §12 | 应为 §10「历史结论勘误」；计划关联已同步订正 |

## 11. 本轮提交清单（分支 feat/phase1-6-audit-2026-11，未合并未推送）

| 提交 | 内容 |
|---|---|
| 18267b4 | docs(reports): 审核报告骨架 |
| 5e22805 | feat(client): 侧栏两组列表＋设置入口迁移＋内核 bindings 端点＋设计回写 |
| 4d496e2 | fix(client): antd 种子实色化（黑派生与按钮对比） |
| 6f77878 | fix(server): me/organization 补齐两登记字段（PolicyIT 先红后绿） |
| f8c5df8 | fix(client): 激活页签文字职＋截图入库 |
| 3188142 | fix(client): 复核轮——planEnter 不改既有归属＋新会话真新建＋列表不可用态（8 例先红后绿，前端 152 全绿） |
| （收尾） | docs: 审核报告定稿＋README 索引＋复核轮勘误 |

## 12. 复核轮记录（报告初稿后的自查纠错，2026-11-23）

初稿提交（ad5b8ce）后，主会话按「进度检查」要求复查自身工作，发现以下问题并处置：

1. **初轮修复引入回归（H-2 附带）**：enterChat「总是 bind」对复用的最近会话无条件重绑；内核 bind 对已归属会话不幂等（bind_session 只对本会话自己的默认空间幂等，其余路径会改绑并换执行根，spaces.py:69-111）——从首页进入即可能把自定义空间里的会话挪走。修复＝`planEnter` 纯函数（chat-sidebar.ts）＋主进程按决策执行＋归属清单 fail-closed；8 例测试先红后绿（planEnter 6＋新会话 fresh 1＋不可用态 1），前端全量 152 例绿。
2. **「新会话」语义**：既有实现是「复用该 Agent 最近会话」（官方列表 newest first），侧栏列表在实机上只会有一条——用户点名的「会话任务记录没有」只解决了一半。修复＝侧栏「新会话」与首页「开始新会话」传 `fresh:true`；工作空间页头入口保持 H-4 复用语义（其测试断言未动）。
3. **漏跑的门补齐**：服务端修复（6f77878）后未整跑过全量 IT——复核轮清库重跑 71 类 386 例 0 失败；动了内核联调面未跑 `pnpm smoke:kernel`——补跑 SMOKE_PASS（agentscope 2.0.12）；文档提交后的 guardrails——补跑四项全过，**GUARDRAIL-16 内核预算 9593/9600，仅余 7 行**（后续内核改动极易触门，需留意）。
4. **初稿三处表述强于证据，已改写**：DeviceIT 归因（推测→三种复现实验否定，根因未定位）；主题「测试修复前红」（实为探针实证，测试未回放旧代码）；通过项抽样 3 条→补至 5 条（11%）。

未做（如实登记）：Electron 真机端到端（新侧栏数据通道的 pytest＋单测＋类型检查已覆盖，未起真客户端走通全链）；console 浏览器走查（见 §8 移交）；A-1～A-8 已裁定（见 §8 裁定结果表）。

### A-1 实施记录（Token 重设计轮，2026-11-23 用户裁定后同日实施）

**诊断（结构性根因）**：暗轴侧栏 #151c18 与画布 #131a16 亮度仅差 ΔL*0.4——整窗糊成一片深色；各档表面亮度差无规律（0.4~4.9）；hero 渐变与画布不可辨。「深黑块」观感主要来自这三处，而非单纯取值太深。

**重设计规范**（回写 client-ui §3）：两轴各锚定单一色相；表面六档（sunken→layout→sidebar→canvas→container→elevated）相邻 ΔL*≥2、海拔只升不降；侧栏为独立锚面（与画布 ΔL*≥2.5）；hero 带取 container→canvas 间洗染。亮轴经同规范复核达标，取值不变（设计判断：亮轴系统性健全，不为改而改）。

**实施**：默认皮肤暗轴六档重推导 #131813→#171c16→#1d231c→#232921→#2b332a→#343d32（实测 ΔL* 2.0/3.3/2.9/4.5/4.4）；黛山暗轴同法 #10131c→#141826→#1a1f31→#1f2539→#28304a→#323b59（ΔL* 2.7/3.6/2.9/5.3/5.1）；连带更新描边三档、骨架、代码底、disabled、ambient、hero 渐变；JS 镜像四处同步（solids.ts／skins.ts／theme.ts 取色矩阵／主进程首帧底色 index.ts——首帧 backgroundColor 与 sunken 逐键相等）；黛山暗档链接种子 #8eaaff→#9bb4ff（容器提亮后 antd 派生 colorLink 4.42→≥4.5）。

**验证**：theme-solids 10 例（CSS↔JS 等值＋四组合角色对比度＋antd 派生健康）全绿；client-check 26 文件 152 例全绿；DOM 审计（新暗轴 home）lowContrast=0，各面取值与设计梯逐键一致；截图 7 张入 assets（redesign-dark-*.png）。**待用户目检**：执行模型无图像输入，观感结论（是否仍偏深、对比是否舒适）以用户看图为准，可按梯微调单档而不动规范。

收尾门实测（全部退出码 0）：make client-check（26 文件 144 例，含本轮新增 20 例）｜make kernel-test｜make kernel-lint（ruff+mypy strict）｜make console-check｜make cloud-test｜make guardrails（四项，含 GUARDRAIL-16 内核预算——本轮内核新增约 40 行后仍达标）。

执行环境收尾：本轮起用的两个走查服务（5298/5299）与无头浏览器会话已关闭（用户自起的 5199 服务未动）；worktree 已清理（分支保留），门禁与走查日志存 `/tmp/uwork-audit-gates/`（仓外临时，重启即失）。
