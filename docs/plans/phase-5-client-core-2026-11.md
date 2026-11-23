# 阶段 5：客户端核心能力 任务级实施计划

> 文档角色：阶段 5 任务级实施计划初稿——四泳道任务分解、验收门映射、补验项挂载、预算估算与待裁定登记。**只做编排与映射，不复制判据**；与真源冲突时以真源为准并回报。本文件已于 2026-11-22 完成裁定落盘：Q-1～Q-7、P-1～P-10 全部裁定（§2/§3 表内注记）；D-1/D-3 随 Q-5/Q-2 落地、D-2/D-4 按建议处置；登记回写由 T01 执行。本文件不自行定规则（总纲 §8-4）。
> 真源声明：范围与验收判据以总纲 [implementation-plan-2026-11.md](implementation-plan-2026-11.md) §4 阶段 5 与三端故事 GWT 为准（[client.md](../design/client.md) 43 条＋[platform.md](../design/platform.md) US-PLT-17）；模块、表、接口、状态机与错误码以 [software-design.md](../design/software-design.md) 为准；链路定义见 [design/README.md](../design/README.md) §4；术语以 [glossary.md](../design/glossary.md) 为准；红验口径见 [architecture.md](../design/architecture.md) §13.7。
> 执行方式标注位（总纲 §8-3）：**闲时任务·单会话统筹＋泳道并行子代理（worktree）＋共享文件串行合并**（2026-11-23 开工守卫通过后回填）。按复选框跟踪；本文档不维护执行进度（GUARDRAIL-04）。
> 自检结论标注位（见 §11，初稿编制轮回填）：①`make guardrails` 通过；②任务引用路径/命令对仓库现状逐一核实；③43＋1 条映射表齐；④阶段 4 两项补验已挂任务。
> 排期纪律：以验收门推进，不设日历排期与工作量承诺（总纲 §1）。

**Goal:** US-CLI 剩余 43 条 P0＋US-PLT-17 全闭合——会话与工作空间、能力安装装配、专家同步、模型偏好、个人本地知识库、计费个人面、迁移向导与 P0 体验项；同步补验阶段 4 Q-4 登记的 US-ENT-01/09 执行层判据（§6）。验收门＝L1~L6 与 L10 逐链路自动化＋内核预算总核算（≤3,500 行/单文件 ≤400 行）＋L4 人设不落盘与 GUARDRAIL-19 凭证/人设磁盘扫描红验＋EVIDENCE-11 官方技能副本撤销与停用过滤覆盖红验＋43＋1 条逐条 GWT 核对表。

**Architecture:** 复用阶段 0~4 已落底座，不重建：内核单账号运行时与票据桥（uwork_kernel，当前产品层 7 文件 551 行、生成物 42 行不计预算）、本地 13 表与云端 48 表 schema 全量（零 DDL 增量预期）、消费链（预检→调用→实时守卫→封账，RoundService/GuardService/LedgerService）、模型网关与计价引擎、制品目录与市场端点、专家五端点、公开定价/套餐接口、订单与订阅履约（组织侧先例，个人面复用同一机制）、支付渠道（Fake 驱动 IT）。本阶段主体在客户端两端：内核新增空间/安装/装配/专家同步/偏好/知识库产品模块（预算大户，§7 台账管控），前端从登录壳扩展为完整工作台（Electron 三层＋antd 6＋AntD X 待引入）；云端只补账号级偏好与个人计费面端点＋US-PLT-17 聚合面。**先登记再实现**：新增端点/错误码/内核产品端点清单经 Q-1/Q-2 裁定后由 T01 回写 software-design 对应节。

**Tech Stack:** 沿总纲 §2 钉版：Python 3.12＋AgentScope 2.0.12 钉版不动（ruff＋mypy strict）、React 19＋antd ^6.7.1（实装核对）＋AntD X（**未引入，Q-3 核证后引入**）＋TanStack Query＋Vite＋Electron 三层、Java 25/Spring Boot/JDBC/MySQL、console（US-PLT-17 聚合页）。测试：内核 pytest（真起内核＋仿真上游先例 `tests/test_e2e_foundation.py`）、server IT（真实 MySQL＋FakeUpstreamServer 先例）、前端类型检查（`make client-check`）＋**组件测试基建待建（Q-4）**、console Vitest 三件套。无新增出网点（内核出网仍只经控制面代理与模型网关）。

**Spec:** 总纲 §4 阶段 5（泳道与验收门唯一口径）＋§2 全局约束；[client.md](../design/client.md) 43 条 GWT（§1.1 映射）；[platform.md](../design/platform.md) US-PLT-17；[software-design.md](../design/software-design.md) §1.3/§1.7/§1.8（目录树/操作影响矩阵/旧根迁移）、§3（能力安装全域）、§4（专家）、§5.3/§5.4/§5.5/§5.6/§5.7/§5.9/§5.12（计费与订阅）、§7.8（接口契约）、§8（工作空间全域含 §8.3/8.4/8.5/8.6/8.7/8.12）、§9（模型偏好全域）、§11.1/§11.3（设备级设置/自动更新）；[architecture.md](../design/architecture.md) §6（消费边界/离线不执行）、§8（EVIDENCE-11/15）、§9（预算）、§12（实现前验证项）、§13.5（界面四硬规则）；[AGENTS.md](../../AGENTS.md)。

---

## 1. 范围与闭合口径

### 1.1 泳道映射表（43＋1 条逐条 → 任务；GWT 真源只回指不复制）

**泳道 a · 会话与工作空间（11 条）**

| 故事 | 判据真源 | 承载任务 | 备注 |
|---|---|---|---|
| US-CLI-11 创建工作空间 | client.md §3.2 | T-a01/T-a02 | 上限 20/同账号活跃名唯一（部分索引已落 local_schema） |
| US-CLI-12 绑定文件夹 | §3.2 | T-a03 | 数据根/记忆根红线（§8.5 L1）；**补验 BV-1 挂载** |
| US-CLI-13 设置主文件夹 | §3.2 | T-a03 | 每设备一主、并发唯一索引、执行根回落规则 |
| US-CLI-14 路径安全边界 | §3.2 | T-a04 | 八样本 1~6 进门禁、7~8 登记残留 R-1/R-2、bypass 403 |
| US-CLI-15 解绑文件夹 | §3.2 | T-a03 | 执行根占用阻止、磁盘文件保留 |
| US-CLI-16 默认空间（按会话）与左侧两组 | §3.2 | T-a02 | D-09 按会话落默认空间、平铺不分组 |
| US-CLI-17 会话迁移 | §3.2 | T-a05 | 空闲迁移 409 口径、记忆不迁移、审计；**补验 BV-2 挂载** |
| US-CLI-18 空间内记忆共享 | §3.2 | T-a05 | 跨空间零命中负例必测、归档/回收站写入门禁 |
| US-CLI-20 空间约定文件（AGENTS.md） | §3.2 | T-a04 | 每轮注入系统提示、写改硬拒 |
| US-CLI-21 记忆查看与删除 | §3.2 | T-a06 | dream 双形态（R-D）、digest/procedure、路径不暴露 |
| US-CLI-53 打断当前轮与打断后状态 | §3.8 | T-a07 | interrupted 结算收尾、竞态 reply_id 幂等 |

**泳道 b · 能力安装与专家（11 条）**

| 故事 | 判据真源 | 承载任务 | 备注 |
|---|---|---|---|
| US-CLI-35 浏览能力市场 | §3.5 | T-b03 | 三 Tab 四要素、来源徽标五类、组织未授权置灰（**补验 BV-5**） |
| US-CLI-36 安装能力 | §3.5 | T-b01/T-b03 | 校验→三防→固定目录；中断恢复；凭证入钥匙串 |
| US-CLI-37 启用与停用 | §3.5 | T-b04 | 下一轮生效＋官方副本撤销（EVIDENCE-11）；**补验 BV-4 挂载** |
| US-CLI-38 能力更新 | §3.5 | T-b01 | 先装新版再切流量、失败回退、同版本不可覆盖 |
| US-CLI-39 未安装不可用 | §3.5 | T-b04 | `CAPABILITY_NOT_INSTALLED`、不回退云端代理执行 |
| US-CLI-40 自定义能力 | §3.5 | T-b06 | 三类×三方式矩阵、Agent 创建未确认不落盘红线、组织禁用三方式全关（**补验 BV-3 挂载**） |
| US-CLI-41 插件安装与卸载 | §3.5 | T-b02 | 七步、软链接方案 A、Windows 回退、七场景 SCENARIO-01~07 |
| US-CLI-30 安装专家 | §3.4 | T-b08 | schema+绑定落盘、绑定补装、授权三态 |
| US-CLI-31 使用专家 | §3.4 | T-b08 | 越权拒绝、`CONNECTOR_AUTHORIZATION_MISSING` |
| US-CLI-32 专家定义实时同步 | §3.4 | T-b08 | 人设不落盘（L4/GUARDRAIL-19 红验）、`EXPERT_SYNC_FAILED` 不降级 |
| US-CLI-48 旧能力导入向导 | §3.7 | T-b09 | 只读源、origin=migration、重装清单、可重试可跳过（L6） |

**泳道 c · 模型偏好与知识库（10＋US-PLT-17）**

| 故事 | 判据真源 | 承载任务 | 备注 |
|---|---|---|---|
| US-CLI-22 模型列表与默认档 | §3.3 | T-c03 | 官方卡＋云端覆盖合并（§9.2）、不可用置灰三原因 |
| US-CLI-23 逐模型覆盖与重置 | §3.3 | T-c01/T-c03 | 云端为准＋本地缓存、断网「缓存于 <时间>」 |
| US-CLI-24 四控件编辑 | §3.3 | T-c03 | 五档映射表 §9.9、滑杆区间、非法组合不可提交 |
| US-CLI-25 轮粒度生效 | §3.3 | T-c02 | 中间件每轮应用、在途不中断、无 409 自动重试 |
| US-CLI-26 不支持的思考能力 | §3.3 | T-c03 | 置灰/锁定/预算档、参数白名单经网关 PoC 门禁 |
| US-CLI-27 窗口调小与压缩 | §3.3 | T-c02 | 钳位公式、`context_compacted`、不静默截断 |
| US-CLI-28 参数不生效的可观测失败 | §3.3 | T-c05 | 四道防线 §9.5、空正文两码、完成原因分型 |
| US-CLI-29 会话中切换模型 | §3.3 | T-c04 | PATCH 例外回传完整四字段、409/422 分支 |
| US-CLI-75 本地知识库：创建与建库 | §3.10 | T-c07 | Q-7 已裁（云嵌入唯一档）；嵌入模型建库锁定 |
| US-CLI-76 知识库检索与治理 | §3.10 | T-c08 | 检索失败显式化、跨库不串、rerank 默认关（R-F） |
| US-PLT-17 模型参数不生效率聚合 | platform.md §3.6 | T-c06 | 数据通路待 Q-5 裁定；console 平台域聚合页 |

**泳道 d · 计费个人面与体验（11 条）**

| 故事 | 判据真源 | 承载任务 | 备注 |
|---|---|---|---|
| US-CLI-42 浏览与购买套餐 | §3.6 | T-d01 | 游客可浏览（公开接口已有）、购前告知、双渠道 |
| US-CLI-43 轮次消耗展示与账本一致 | §3.6 | T-d04 | 阶段实时扣减、reply_id 归集、在途估算标注、尾差分列 |
| US-CLI-44 体验套餐与转化引导 | §3.6 | T-d03 | 发放后端已有（TrialGrantIT）；本阶段客户端面＋试用转正式联测 |
| US-CLI-45 倍率与分时价展示 | §3.6 | T-d05 | 三处同源同值、`GET /api/v1/pricing` 已有（含 upcoming）、精算器 |
| US-CLI-46 积分不足拦截与优雅收尾 | §3.6 | T-d06 | 三层拦截全链（L5）、优雅收尾、充值继续新轮 |
| US-CLI-73 个人订阅生命周期 | §3.9 | T-d02 | 升级按天折算（P-6）、无降级入口、到期重购（L10） |
| US-CLI-49 断网提示与离线边界 | §3.8 | T-d09 | 离线不执行、本地启停暂存标注未同步 |
| US-CLI-50 双端与可访问性 | §3.8 | T-d09 | Windows/macOS 双端（真机类口径 §9 风险 R-5）、键盘可达、对比度 |
| US-CLI-51 冷启动性能 | §3.8 | T-d09 | ≤3s 性能用例（真机测量口径 R-5） |
| US-CLI-56 应用内自动更新 | §3.8 | T-d08 | 手动触发下载安装（已裁定）、验签、回滚位；真机链路口径 R-4 |
| US-CLI-70 外观设置 | §3.8 | T-d07 | 三选一、token 单源、负例断言无壁纸/CSS 注入口 |

计数核对：a 11＋b 11＋c 10＋US-PLT-17＋d 11＝**43＋1**，与总纲阶段 5 行一致（阶段 1 已闭合 01/02/03/05、阶段 4 已闭合 04 不在本表）。

### 1.2 直接复用资产（不重复实现）

- **内核**：单账号运行时与票据桥（app/identity/device/proxy）、`runtime_paths` 生成物（GUARDRAIL-05）、`init_databases` 双库、官方执行链探针与仿真上游（`tests/test_official_execution_probe.py`、`test_e2e_foundation.py` 先例）。
- **云端**：预检/守卫/封账全链（RoundService/GuardService/LedgerService/RulesResolver）、模型网关与参数保真 PoC 门禁（`make poc-gateway`）、市场三端点＋制品下载（§3.17）、专家五端点（§4.9）、`GET /api/v1/pricing`（含 upcoming，L7 已验）、`GET /api/v1/public/plans`（含 plan_version_id 定位符）、订单/回调/履约/催缴（§5.12 组织侧全量，个人面按同机制扩展）、体验套餐发放（TrialGrantIT）、`GET /api/v1/me/organization`（含 allowed_model_ids）。
- **本地库**：13 表全量（business_space/space_folder/space_session/space_member/capability_install/install_operation/expert_install/pending_reply/settle_outbox/audit_outbox/system_preference_cache/automation_task_definition/automation_task_occurrence，2026-11-22 HEAD 亲验），**零 DDL 增量预期**；发现缺口先改 §2.7.2 再改脚本（总纲 §2）。
- **前端**：Electron 三层与 KernelSupervisor（票据签发/请求通道）、auth/org/invite IPC 白名单先例、authStore/restore 形态。
- **console**：AdminLayout 域切换与角色门控、平台域页面形制（ReconcilePage 先例）、Vitest 三件套。

### 1.3 不扩张

- 不做 P1/P2：US-CLI-19/33/34/47/52/54/55/57~65/68/71/72/74/77/78/79~82 全部不在本阶段（设置中心总览 US-CLI-72 为 P1，本阶段各设置项按主责故事落，不做统一清单页）。
- 不建第二套：权限引擎/记忆引擎/RAG 管线/队列状态机/支付与订单机制/对账规则引擎均复用既有与官方（§3.2/§8.9/§11.12 口径）；内核预检不自建规则合并（快照由云端求值下发，§5.3）。
- 不动既有门：e2e-l1/l3/l5/l7/l8/l9、foundation-check、poc-gateway 既有断言不回退；`make check` 全量绿是每任务回归底线。
- 涉需求/设计变更只登记 Q/D 项（§3），不在本计划内自定规则；不扩总纲 §4 阶段 5 范围。

## 2. 已定工程决策（2026-11-22 用户裁定全数确认；与真源冲突以真源为准并回报）

| # | 决策 | 依据 |
|---|---|---|
| P-1 | 内核代码落位（每文件 ≤400 行）：泳道 a＝`spaces.py`（SpaceWorkspaceManager＋空间/绑定/迁移）＋`space_policy.py`（L3/L4＋附加目录注入＋AGENTS.md 钩子）＋`memory_registry.py`＋`dream.py`＋`interrupt.py`；泳道 b＝`installer_core.py`（状态机/切换）＋`installer_guard.py`（验签/三防/扫描）＋`installer_links.py`（链接/junction/复制回退）＋`installer_recover.py`（对账恢复）＋`connector_directory.py`（§3.2.2 唯一适配模块）＋`capability_assembly.py`（skill_paths 过滤构造＋副本撤销）＋`custom_capability.py`＋`expert_sync.py`＋`migration_import.py`；泳道 c＝`model_preference.py`＋`model_guard.py`＋`capability_registry.py`＋`knowledge_base.py`（§8.9 注册表）＋`kb_service.py`＋`rag_hooks.py`；泳道 d 内核零增量（消费展示走事件流与既有云端端点，打断收尾计泳道 a） | §3/§8/§9 自研清单与单文件上限；装配入口统一经 `app.py` 挂中间件（共享文件按任务序串行合并，阶段 4 先例） |
| P-2 | 会话渲染层＝AntD X 气泡组件单源（ADR-009）：消息流/思考块折叠/工具卡/轮次消耗尾部全部 AntD X 组件族；SSE 消费直连内核官方事件流端点（renderer 经 preload 白名单通道转发，不引 electron 进渲染层，GUARDRAIL-14） | 总纲阶段 5 泳道 a 第 1 条；架构 §13.5 四硬规则 |
| P-3 | 验收门 e2e 形制沿既有先例：新增 `make e2e-l2/l4/l6/l10`（T-z 落 Makefile，形制沿 e2e-l3「server IT 组合」与 e2e-l1「IT＋内核 pytest」两种既有载体）；L1 扩为全链（既有 `e2e-l1` 增内核后半：体验批次→首轮对话→尾部消耗）；L5 扩链（既有 `e2e-l5` 云端层之上补内核预检拒绝与前端提示断言，断言落内核 pytest＋组件测试） | Makefile 现有 target 亲验；surefire `-Dtest=` 过滤形制（Makefile 注释口径） |
| P-4 | 内核预算台账按任务增量登记（任务收口时把实测行数记入本文件 §7 台账与验证报告）；估算非承诺（架构 §9「不给未经验证的总代码量承诺」）；单文件触 400 行即拆分；阶段总核算在 T-z | 总纲 §2 内核预算行、GUARDRAIL-16 |
| P-5 | 前端落位：renderer 新增 `pages/Chat.tsx`（会话工作台）＋`Workspace.tsx`/`Capabilities.tsx`/`Experts.tsx`/`Billing.tsx`/`Settings.tsx`/`Knowledge.tsx`/`MigrationWizard.tsx`；main 新增 `workspace.ts`/`capabilities.ts`/`experts.ts`/`billing.ts`/`settings.ts`（settings.device.json 载体）＋`updater.ts`；preload 白名单逐模块扩展（renderer 零 electron 导入） | §11.1 模块清单；preload 既有 auth/org/invite 白名单先例 |
| P-6 | 云端新端点落位：模型偏好→`com.uwork.server.pricing.PreferenceController`（business_model_preference 属定价域）；能力偏好→`catalog.CapabilityPreferenceController`；个人计费面（余额/流水/订阅读取与变更）→`billing.MeBillingController`；orders 个人受理扩展 OrderService（同一机制，§5.12 已预告）；US-PLT-17→`admin.ModelIneffectivenessAdminController`（ReconcileAdminController 形制） | §2.6.1 域归属；阶段 2~4 包结构先例 |
| P-7 | 补验项回写：US-ENT-01/09 补验判据通过后随 T-z 回写总纲阶段 4 验收门注记（先例＝阶段 4 T11 回写阶段 3 Q-12） | 总纲阶段 4 Q-4 注记 |
| P-8 | US-PLT-17 告警形态 MVP＝聚合视图阈值标记（异常升高行高亮），不新建告警通道（邮件/通知通道不扩）；按时间与模型渠道过滤复用对账查询先例 | platform.md US-PLT-17 界面要点；§5.9 通知不新建通道先例 |
| P-9 | US-CLI-56 更新器＝electron-updater 形态（§11.3「发行链组件」登记位）；MVP 仅 stable 通道全量；「下载与安装均用户手动触发」已裁定不推翻；真机安装链路（签名/公证/更新服务）无授权环境时记阻断（§9 R-4），Fake 通道（本地静态更新源）驱动自动化断言 | §11.3；总纲阶段 6 发布工程承接端到端闭环 |
| P-10 | 历史锚定重申（不新增规则）：官方私有模块禁导入、禁 monkeypatch（GUARDRAIL-14 扫描面已含内核与前端源码）；`skill_paths` 装配粒度与撤销 API 为**实现前核证项**（§3.2.1「未核证，不是官方 API 承诺」）——双能力负例取证不满足即回评，不虚构函数名 | 架构 §8/§12；AGENTS.md 内核纪律 |

## 3. 待裁定登记表（Q-x 开放问题；D-x 设计缺口。不由实施者暗定，裁定后 T01 回写真源）

| # | 事项 | 建议值 | 需定时点 |
|---|---|---|---|
| Q-1 | **云端新增端点/错误码登记清单**（铁律「新增先登记再实现」）。建议——账号级偏好与个人计费面：`GET/PUT /api/v1/me/model-preferences`（§9.10 表已有，端点未登记）、`GET/PUT /api/v1/me/capability-preferences`（§3.11.1 同）、`GET /api/v1/me/balance`（余额＋有效批次摘要只读）、`GET /api/v1/me/ledger`（流水分页，区分在途估算/最终实测/平台尾差，US-CLI-43⑨ 明细页数据源）、`GET /api/v1/me/subscription`（个人订阅卡；空态语义沿组织侧 `ORG_SUBSCRIPTION_NOT_FOUND` 先例另登个人态错误码）、`PATCH /api/v1/me/subscription/auto-renew`、`POST /api/v1/me/subscription/cancel`；订单扩展：`POST /api/v1/orders` 受理 `audience='personal'`（first/renewal/upgrade 同一机制，一次性充值包沿 first 批次路径）；`GET /api/v1/me/organization` 响应体增成员可见**授权能力集摘要 `allowed_capability_ids`**（同 allowed_model_ids 先例——member 不可读 policy 端点，US-CLI-35「组织未授权」置灰视图数据源，当前无下发位）；管理面：`GET /api/v1/admin/model-ineffectiveness`（US-PLT-17 聚合）。错误码新增建议：`SPACE_FOLDER_OUT_OF_SCOPE`（§8.2 未显式登记路径行——核对 §2.7.2 注释后补登）、个人订阅空态码、诊断上送相关码随 Q-5 | 已裁定按建议登记（2026-11-22），T01 回写 | T01 实施前 |
| Q-2 | **内核本地产品端点登记口径**：内核 `/v1/**` 产品面（空间/文件夹/会话关联、安装与启停、专家同步、知识库、打断、诊断事件）当前无 software-design 登记先例（阶段 1 仅代理透传）。建议＝在 §8/§3/§4 对应节按「方法＋路径＋语义」同规格登记内核本地端点清单（`/v1/spaces/**`、`/v1/capabilities/**`、`/v1/experts/**`、`/v1/kb/**`、`/v1/chat/{session_id}/interrupt` 等，详表随 T01 回写），与云端端点同一铁律 | 已裁定按建议登记（2026-11-22），T01 回写 | T01 实施前 |
| Q-3 | **AntD X 引入与版本**：总纲 §2 钉版含「＋AntD X」，但 `uwork-client/frontend/package.json` 当前**无 `@ant-design/x` 依赖**（亲验）。建议＝引入与 antd ^6.7.1 兼容的 @ant-design/x 稳定版（引入前核证版本矩阵与安全通告，先例＝支付 SDK 核证）；若与 antd 6 存在兼容冲突如实回报裁定，不降级到自研气泡 | 已裁定：核证后引入（2026-11-22） | T-a07 开工前 |
| Q-4 | **客户端前端组件测试基建**：阶段 4 T13 已登记「renderer 组件测试需客户端测试基建（无 vitest 配置）」缺口；本阶段客户端交互面大户，组件测试不可缺。建议＝引入 vitest＋jsdom＋@testing-library/react（对齐 uwork-console 既有配置先例），`make client-check` 扩为 typecheck＋组件测试（Makefile 为命令真源，随本项一并改） | 已裁定：本阶段建（2026-11-22） | T-a02 开工前 |
| Q-5 | **US-PLT-17 诊断数据通路**（D-1 关联）：§9.5 四道防线只登记「记 `param_ineffective` 诊断事件（不含正文）」，端侧产生、云端聚合（US-PLT-17）之间的上送通道与存储**未登记**。建议＝新增元数据级批量上送端点 `POST /api/v1/diagnostics/events`（登录态＋设备一致校验，形制同 `POST /api/v1/audit/events` 但不进审计哈希链）＋云端聚合表（business_diagnostic_event，回写 §2.6.1/§9.5 登记；字段＝模型/渠道/完成原因分型/事件类型/时间，无正文）。备选＝网关侧从调用记录推断（不完整：思考块命中是端侧判定）——不建议 | 已裁定：独立通道＋聚合表（2026-11-22） | T-c06 开工前 |
| Q-6 | **真机类验证授权口径**（先例＝阶段 4 真实渠道联调阻断）：US-CLI-56 真机安装/更新链路（签名公证与更新服务）、US-CLI-50 Windows 双端用例、US-CLI-51 冷启动 ≤3s 真机测量——本机为 macOS（darwin/arm64），Windows 环境与发布链未授权时**记阻断不冒称**（自动化仅覆盖可在本机真实运行的部分：Fake 更新源断言、路径常量双端一致性、可访问性静态检查），阻断清单落 T-z 报告并移交阶段 6 发布工程 | 已裁定：按阻断口径（2026-11-22） | T-d08/T-d09 开工前 |
| Q-7 | **总纲 §7 已登记「本地嵌入服务是否收费」——已裁定（2026-11-22）**：当前不支持本地 Ollama 嵌入、留演进位；嵌入一律云嵌入经模型网关计费。判据与术语已回写 client（US-CLI-49/75/76）、software-design（辅助调用表＋§8.12）、glossary A.2.4、overview 非目标表、architecture 部署图；总纲 §7 行已注记收口 | 已裁定收口；T-c07/T-c08 按新口径执行（本文件已同步修订） | 已收口 |

**设计缺口登记（D-x；需回 design/ 補设计后实现，不在本计划内定稿）**

| # | 缺口 | 处置建议 |
|---|---|---|
| D-1 | US-PLT-17 数据通路缺口（同 Q-5）：诊断事件上送通道与云端存储表未登记 | 随 Q-5 裁定回写 §9.5/§2.6.1/§7.8（已裁定：独立通道＋聚合表；T01 回写） |
| D-2 | RAGMiddleware 检索模式落点「static/agentic 模式随实现定」（§8.12 表内遗留）：模式选择与挂接参数无登记值 | T-c08 实现前核证官方两模式行为差异后回写 §8.12 定稿；核证记录入验证报告 |
| D-3 | 内核产品端点无登记格式先例（同 Q-2） | 随 Q-2 裁定确立登记格式（已裁定；T01 回写） |
| D-4 | 电子更新通道枚举与灰度口径【值级遗留】（§11.3 已标注）：MVP 建议＝仅 stable 通道全量，通道集合与灰度源维持 P2 演进位登记不动 | 本阶段不扩，阶段 6 发布工程再定 |

## 4. 泳道与依赖（四泳道可并行；共享文件单写者）

| 写入面 | 唯一负责人角色 | 约束 |
|---|---|---|
| 本计划、总纲、设计正文登记、文档导航 | 统筹执行者 | T01 先登记后放行实现 |
| 内核泳道 a（spaces/space_policy/memory_registry/dream/interrupt＋app.py 挂接段） | 空间执行者 | T-a01→T-a02→T-a03→T-a04→T-a05→T-a06 串行；T-a07 依赖 T-a01 与 Q-3 |
| 内核泳道 b（installer_*/connector_directory/capability_assembly/custom_capability/expert_sync/migration_import） | 安装执行者 | T-b01→T-b02/T-b03/T-b05/T-b06；T-b04 依赖 T-b01＋T-c01；T-b07 独立并行；T-b08 依赖 T-b01/T-b04；T-b09 依赖 T-b01 |
| 内核泳道 c（model_*/capability_registry/knowledge_base/kb_service/rag_hooks） | 偏好执行者 | T-c01→T-c02/T-c03；T-c04/T-c05 独立（依赖 T-a01 挂接点）；T-c06 依赖 T-c05＋Q-5（已裁）；T-c07（Q-7 已裁：云嵌入唯一档）；T-c08 依赖 T-c07 |
| 云端个人面（pricing/catalog/billing/admin 新端点）＋console 聚合页 | 云端执行者 | 与内核泳道并行；OrderService 与组织侧共享——本阶段由本角色独持 |
| 前端页面（renderer 各页＋main 各模块＋preload） | 客户端执行者 | 页面文件不相交可并行；preload/index.ts 与 App.tsx 为共享文件，按任务序串行合并（阶段 4 先例） |
| 验收门与报告 | 验证执行者 | T-z 汇总；同一 MySQL 测试库单进程；补验项与阻断清单单列 |

```text
T01（登记回写）→ 全部实现任务
T-a01 → T-a02 → T-a03 → T-a04 → T-a05 → T-a06
T-a01 ＋ Q-3 → T-a07 → T-a08（L1 全链；另依赖 T-d03）
T-b01 → T-b02 ／ T-b03 ／ T-b05 ／ T-b06；T-b01 ＋ T-c01 → T-b04；T-b08 ← T-b01＋T-b04；T-b09 ← T-b01；T-b07 独立
T-c01 → T-c02 ／ T-c03；T-c04、T-c05 ←（挂接点依赖 T-a01）；T-c05 ＋ Q-5（已裁）→ T-c06；T-c07（Q-7 已裁）→ T-c08
T-d01 → T-d02；T-d03 独立；T-a07 ＋ T-d01 → T-d04 → T-d06；T-d05 独立；T-d07 独立；Q-6 → T-d08/T-d09
全部 → T-z（验收门＋报告＋预算总核算）
```

并行性：a/b/c/d 四泳道在 T01 后可并行启动；泳道间仅四条汇合边（T-b04←T-c01 偏好单源；T-b08←T-b04 装配；T-a08←T-d03＋T-a07；T-d04←T-a07）；内核 `app.py` 挂接与 `db.py` 为共享文件，跨泳道改动按任务序串行合并。

## 5. 任务清单

> 通例（不逐任务重复）：TDD＝先写失败测试（红因确认）→实现→同用例复绿→影响面回归（`make check` 相关段）→提交（Conventional Commits，作用域 kernel/client/server/console/docs）；测试与生成物不计内核预算；涉设计正文变更一律先经 §3 登记（T01 或任务内回写步骤）。

### T01 执行前置：登记回写与基线核对

**目标**：Q-1/Q-2（及其连带 D-1/D-3）裁定结果回写真源；开工 HEAD 与本计划差异核对。
**Files**：修改 docs/design/software-design.md（§2.6.1/§2.7.1/§2.7.2 核对、§3/§4/§8/§9 各域端点与错误码增量登记）、docs/design/README.md（§4 链路表如需 L1 后半/L2/L4/L6/L10 判据补充——只补链路行不含新链路）、docs/plans/implementation-plan-2026-11.md（§7 移入 Q-7 的行如裁定收口则注记）；uwork-server/src/main/java/com/uwork/server/api/ApiError.java（已裁定码落常量，注释指向登记节）。
**Interfaces**：无产品接口；产出＝登记完备的端点/错误码/内核端点清单。
**TDD**：
- [x] Q-1/Q-2 裁定回写（含 D-1/D-3 闭环或登记延后理由）；新端点与 §3.17/§4.9/§5.9/§5.12/§7.8 既有登记无重复无冲突
- [x] 核对 HEAD 差异：DDL（预期零增量）、Makefile target、内核/前端包结构、ApiError 现状；新发现归入对应任务不开平行清单
- [x] Q-3/Q-4 核证记录留痕（版本矩阵/测试基建配置），失败如实回报不暗定

```bash
make guardrails
mvn -f uwork-server/pom.xml -q test -Dtest=CloudSchemaIT -Dgroups=it -Dsurefire.exclude.it=
```

### 泳道 a · 会话与工作空间

#### T-a01 执行根与会话关联（SpaceWorkspaceManager 骨架；US-CLI-11 半边；§8.3）

**Files**：创建 `uwork-client/backend/uwork_kernel/spaces.py`、`uwork-client/backend/tests/test_spaces.py`；修改 `uwork_kernel/app.py`（产品路由挂接）。
**Interfaces**：产出 `SpaceWorkspaceManager(account_dir: Path)`——`create_space(name: str, kind: str = "normal") -> SpaceRow`、`resolve_execution_root(session_id: str) -> Path`、`bind_session(session_id: str, space_id: str | None) -> SessionBinding`（None＝按会话默认空间，D-09）；消费官方 `POST /sessions/`（不传 cwd、不把 space_id 传为官方 workspace_id）。错误码：`SPACE_SESSION_UNBOUND`/`SPACE_EXECUTION_ROOT_UNAVAILABLE`（§8.3 已登记）；内核端点按 Q-2 清单。
**用例**：

| 用例 | 输入与动作 | 必须断言 |
|---|---|---|
| a01-1 | 未指定空间创建会话 | 各自落 kind=default 默认空间、目录=账号层 `spaces/<space_id>/`、命名「默认空间 · <序号>」 |
| a01-2 | 官方会话创建成功但本地关联写入失败（注入中断） | 显式报错可幂等补齐；不运行无归属会话 |
| a01-3 | 执行根失效（路径删除）后执行会话 | 提示重新绑定，不静默切主文件夹 |
| a01-4 | S1 根 A 创建→切主到 B→新建 S2；清缓存/重启 | S1 恒用 A、S2 用 B（§8.3 固定用例） |

- [x] 红验先行：无关联会话执行被拒（现状无空间产品面——随本任务首红）
- [x] 预算台账登记（spaces.py 实测行数，估 ≈300）→ 实测 379（§7 台账）

```bash
cd uwork-client/backend && uv run pytest tests/test_spaces.py -q
make kernel-lint
```

#### T-a02 空间 CRUD 与左侧两组（US-CLI-11/16；§8.2/§8.6）

**Files**：修改 `uwork_kernel/spaces.py`、`tests/test_spaces.py`；创建 `uwork-client/frontend/src/main/workspace.ts`、`src/renderer/src/pages/Workspace.tsx`＋`__tests__/Workspace.test.tsx`；修改 `src/preload/index.ts`、`src/renderer/src/App.tsx`。
**Interfaces**：产出 `list_spaces() -> list[SpaceRow]`、`rename_space(space_id, name)`、`convert_default(space_id)`（默认空间转普通）、`archive_space(space_id)`；preload `workspace.list/create/rename/archive`。约束断言＝同账号活跃名唯一（部分索引兜底）、上限 20、默认空间不可删只可归档、左侧两组可收起（组件测试断言分组渲染）。
**TDD**：
- [x] 内核侧先红（重名/超限/默认空间删除三负例）→实现→绿
- [x] 组件测试（Q-4 基建就绪后）：两组分组、空态入口、收起交互
- [x] `make client-check` 扩段后全绿（Q-4 裁定落 Makefile）

```bash
cd uwork-client/backend && uv run pytest tests/test_spaces.py -q
make client-check
```

#### T-a03 绑定/解绑/主文件夹（US-CLI-12/13/15；§8.2/§8.5-L1；**补验 BV-1**）

**Files**：修改 `uwork_kernel/spaces.py`、`tests/test_spaces.py`；前端 Workspace 页绑定交互。
**Interfaces**：产出 `bind_folder(space_id, real_path, device_id) -> FolderRow`（L1 绑定校验：存在/可读/非数据根内任何目录/非记忆根/真实路径归一判重/网络盘提示确认）、`set_primary(space_id, folder_id)`、`unbind(folder_id)`（执行根占用列出会话并拒 `SPACE_FOLDER_OUT_OF_SCOPE`；主文件夹解绑先指定新主 `SPACE_PRIMARY_REQUIRED`）；换机探测标 broken。
**用例**：

| 用例 | 输入与动作 | 必须断言 |
|---|---|---|
| a03-1 | 绑定数据根内目录/记忆根 | 拒绝（红线） |
| a03-2 | 同真实路径重复绑定（含符号链接归一） | 判重拒绝 |
| a03-3 | 首绑默认主；并发设主 | 前者默认主；后者仅一成功（部分索引） |
| a03-4 | 解绑被执行根指向的目录 | 列占用会话并阻止；在途轮不中断 |
| a03-5 | **BV-1 补验**：组织空间绑定本机文件夹并执行会话 | 会话在本机执行根执行、消耗记组织主体（enterprise.md §3.1 对应交互行；复用阶段 4 resolveSubject 断言） |

- [x] 红验先行：数据根内绑定现状无拦截——首红
- [x] BV-1 补验证据留痕（进 T-z 报告补验清单）

```bash
cd uwork-client/backend && uv run pytest tests/test_spaces.py -q
```

#### T-a04 附加文件夹注入与路径安全（US-CLI-14/20；§8.4/§8.5）

**Files**：创建 `uwork_kernel/space_policy.py`、`tests/test_space_policy.py`；修改 `uwork_kernel/app.py`（中间件挂接）。
**Interfaces**：产出 `SpacePolicyMiddleware`（每轮 `on_reply` 注入附加工作目录条目＋`deny_rules`/`ask_rules` 读黑名单预置；AGENTS.md 存在时作为系统提示附加、写/编辑/Bash 重定向硬拒）＋ASGI 过滤器（`permission_mode=bypass` 接口层 403）；读黑名单默认值与 CI 比对一致（§8.5 语义唯一处）。
**用例**：§8.5 八样本逐条——样本 1~6 进门禁（任一不符即红点）、样本 7/8 断言仍穿透并维持 R-1/R-2 登记；AGENTS.md 三态（存在注入/变更下轮生效/缺失静默）＋改写硬拒；bypass 403；`DONT_ASK` 目录收缩（§8.4 无人值守行，组织空间用例）。
- [x] 红验先行：样本 3~5 现状直放（官方只读沙路径）→ deny 命中变红
- [x] 预算台账登记（space_policy.py，估 ≈180）

```bash
cd uwork-client/backend && uv run pytest tests/test_space_policy.py -q
make kernel-lint
```

#### T-a05 会话迁移与记忆共享隔离（US-CLI-17/18；§8.6/§8.7；**补验 BV-2**）

**Files**：修改 `uwork_kernel/spaces.py`；创建 `uwork_kernel/memory_registry.py`、`tests/test_memory_registry.py`（迁移用例并入 test_spaces.py）。
**Interfaces**：产出 `migrate_session(session_id, target_space_id)`（空闲校验 409、同事务更新 space_id/execution_root/device_id、驱逐旧工作区缓存、写审计、跨账号拒绝、组织空间间迁移需管理员权限）；`MemoryRegistry`（`registry[space_id]=(实例, 引用计数)` 单例、显式关闭、归档/回收站写入门禁）。
**用例**：在途迁移禁用；跨空间检索命中恒 0（负例必测）；记忆删除后索引重建先于成功返回；归档空间挂接不装配不写入；**BV-2 补验**＝组织空间间迁移交互行（member 入口隐藏、admin 可迁、云元数据不由本地改）。
- [x] 红验先行：跨空间串忆（若现状直用官方默认目录则必串）→ 物理隔离后零命中
- [x] 预算台账登记（memory_registry.py，估 ≈40）

```bash
cd uwork-client/backend && uv run pytest tests/test_spaces.py tests/test_memory_registry.py -q
```

#### T-a06 记忆页与 dream 双形态（US-CLI-21；§8.7）

**Files**：创建 `uwork_kernel/dream.py`、`tests/test_dream.py`；前端 Workspace/记忆页（记忆卡片、立即整理按钮）。
**Interfaces**：产出 `trigger_dream(space_id, source: "manual" | "idle") -> DreamRun`（官方 dream 能力适配＋`dream_cron` 空闲窗口判定；计费独立项单列——复用既有云端计费链，内核不新建计费）；记忆条目 `list/delete`（删除即时生效同 a05）。
**用例**：手动触发一次；客户端在线空闲每日窗口一次；产物 digest/procedure 可读可删、来源标注原会话；界面不暴露记忆库物理路径（组件测试断言）；零余额不启动整理（US-CLI-43④ 口径联测落 T-d06）。
- [x] 预算台账登记（dream.py，估 ≈60）

```bash
cd uwork-client/backend && uv run pytest tests/test_dream.py -q
make client-check
```

#### T-a07 会话工作台与打断（US-CLI-53；ADR-009/P-2）

**Files**：创建 `uwork_kernel/interrupt.py`、`tests/test_interrupt.py`；前端 `pages/Chat.tsx`＋`__tests__/Chat.test.tsx`、`src/main/chat.ts`（SSE 通道）、preload 扩展。
**Interfaces**：产出 `interrupt(session_id) -> InterruptResult`（透传官方停止端点；已产生 usage 归集、结算批次 `finished_reason='interrupted'`、SSE「已打断」终态行；竞态 reply_id 幂等不重复结算；挂起工具确认一并取消）；前端＝AntD X 消息流（思考块折叠/工具卡/轮次消耗尾部占位）、新会话空态（问候语＋输入框＋预置问题，不设独立欢迎页）。
**用例**：打断收尾按已产生 usage 结算并标注；打断后同会话可发新轮；最后事件已落的竞态不重复结算；打断不产生空正文错误码（与 `EMPTY_ASSISTANT_OUTPUT` 区分）。
- [x] 红验先行：打断后无终态行/重复结算（现状无产品打断面——首红）
- [x] Q-3 核证通过后引入 @ant-design/x；组件测试覆盖终态行与打断按钮
- [x] 预算台账登记（interrupt.py，估 ≈60）

```bash
cd uwork-client/backend && uv run pytest tests/test_interrupt.py -q
make client-check
```

#### T-a08 L1 后半链路（体验套餐→首轮对话→尾部消耗）

**Files**：创建 `uwork-client/backend/tests/test_e2e_l1b.py`（真起 server＋内核＋仿真上游，形制沿 test_e2e_l1.py）；修改 Makefile（`e2e-l1` 增后半段或并列 target——按届时裁定落）。
**Interfaces**：消费既有注册/登录链＋TrialGrant 发放＋T-a07 会话链；断言＝注册即发放一次（source='trial'）→未选空间会话落默认空间→选择模型发起首轮→回复尾部展示本轮消耗与余额→`Σ流水=余额`（只读视图）。
- [x] 链路首红（现状无会话产品面）→逐任务复绿→`make e2e-l1` 全链绿

```bash
cd uwork-client/backend && uv run pytest tests/test_e2e_l1b.py -q
make e2e-l1
```

### 泳道 b · 能力安装与专家

#### T-b01 安装器核心（US-CLI-36/38；§3.3.1/§3.3.3）

**Files**：创建 `uwork_kernel/installer_core.py`、`installer_guard.py`、`tests/test_installer_core.py`。
**Interfaces**：产出 `install(archive: Path, capability_id: str, origin: str) -> InstallResult`——阶段机 `downloading → verifying → staging → installing → committed`（operation 先持久化；同卷 rename 切换；更新保留旧版备份；SQL 提交与 rename 非同事务靠恢复协议收敛）；`update(...)`（先装新版再切流量、失败回退、同版本拒绝）；`InstallerGuard.verify(archive) -> Report`（sha256＋平台签名＋解包三防：zip 深路径/炸弹/制品内符号链接必拒）。错误码：`CAPABILITY_LINK_FAILED`（§3.5）。
**用例**：合法制品全流水；恶意制品（链接/炸弹）拒且无可装配半成品、载荷清理、仅元数据级失败证据（红验）；更新失败恢复旧版；崩溃注入（各阶段落库前后）后重启只得旧版可用/新版可用/明确 broken 三态。
- [x] 红验先行：制品含符号链接现状无校验——首红
- [x] 预算台账登记（installer_core＋guard，估 ≈540，触 400 上限即按 P-1 再拆）

```bash
cd uwork-client/backend && uv run pytest tests/test_installer_core.py -q
make kernel-lint
```

#### T-b02 插件七步与软链接（US-CLI-41；§3.3.2/§3.4/§3.5/§3.13）

**Files**：创建 `uwork_kernel/installer_links.py`、`tests/test_plugin_install.py`。
**Interfaces**：产出 `install_plugin(archive) -> PluginInstallResult`（七步；组件 ID+compat_range 判定；链接方案 A 相对链接、target 解析须在数据根内；macOS symlink/Windows junction/复制+links.json 回退）；卸载＝只删插件目录、补装组件保留改标「独立安装 · 原由插件 X 补装」、孤儿不自动删。
**用例**：SCENARIO-01~07 逐条自动化（§3.13 表）；链接 target 越界拒绝＋未登记链接/固定目录内出现链接的启动自检告警（§3.6 三条不变量红验）；「已装 3.0、要求 >=1.0 <2.0」不得判兼容（§3.8）。
- [x] 预算台账登记（installer_links.py，估 ≈120）

```bash
cd uwork-client/backend && uv run pytest tests/test_plugin_install.py -q
```

#### T-b03 市场消费面（US-CLI-35/36 UI；**补验 BV-5**）

**Files**：创建 `uwork-client/frontend/src/main/capabilities.ts`（制品下载/安装编排经内核）、`src/renderer/src/pages/Capabilities.tsx`＋`__tests__/`；修改 preload/App。
**Interfaces**：消费既有 `GET /api/v1/capabilities`（?kind=）＋`/{id}`＋`/{id}/versions/{v}/archive`（§3.17 已登记直用）；产出内核安装端点（Q-2 清单）。断言＝三 Tab（插件/技能/连接器）、卡片四要素、已安装徽标跳转、来源徽标五类、组织白名单外「组织未授权」＋安装按钮禁用并说明（**BV-5**）。
- [x] 组件测试：Tab 切换/四要素渲染/已装态/未授权置灰（数据源＝/me/organization.allowed_model_ids 同型能力集——能力集下发端点随 Q-1 核对，无则并登）

```bash
make client-check
```

#### T-b04 启停与装配（US-CLI-37/39；EVIDENCE-11 红验；**补验 BV-4**）

**Files**：创建 `uwork_kernel/capability_assembly.py`、`tests/test_capability_assembly.py`。
**Interfaces**：产出 `AssemblyInput.build(account_id) -> list[Path]`（账号启用单源∩物理安装∩授权状态∩组织策略→逐能力目录构造 skill_paths 输入，不传全根）＋`revoke(capability_id)`（经官方公开装配/移除 API 撤销工作区播种副本与 Agent 运行副本）；装配前校验启用清单（未安装调用一律 `CAPABILITY_NOT_INSTALLED`，不回退云端代理执行）。
**用例**：启用下一轮装配加入、在途快照不变；停用下一轮移除、副本撤销后不可调用（**EVIDENCE-11 红验：种子与运行副本两阶段均撤销**）；停用过滤不进下次输入；策略外启用三层拒绝之内核层（绕过界面直调内核被拒——**BV-4**）；云端保存成功设置/列表即时更新。
- [x] **实现前核证（P-10）**：2.0.12 `skill_paths` 逐能力目录粒度与公开撤销 API 双能力负例取证；不满足即回报回评（§3.2.1），不虚构函数名
- [x] 红验先行：停用后旧副本仍可调用（若现状只过滤下次输入）→ 撤销后变红
- [x] 预算台账登记（capability_assembly.py，估 ≈160）

```bash
cd uwork-client/backend && uv run pytest tests/test_capability_assembly.py -q
```

#### T-b05 中断恢复与幂等修复（§3.7）

**Files**：创建 `uwork_kernel/installer_recover.py`、`tests/test_installer_recover.py`（或并入 test_installer_core.py）。
**Interfaces**：产出 `reconcile(data_root) -> RecoverReport`（启动与每次安装前触发：非终态操作扫描七分支处置；无主目录移 quarantine/；quarantine 无 TTL 自动删除）。
**用例**：§3.7 逐分支（下载/校验/staging 中断重入、installing 重放、旧版恢复、双不可信标 broken、孤儿隔离、内容清单不符 broken、链接清单比对）；「无操作表引用且已终态的 staging 才可清理」负例。
- [x] 预算台账登记（installer_recover.py，估 ≈140）

```bash
cd uwork-client/backend && uv run pytest tests/test_installer_recover.py -q
```

#### T-b06 自定义能力（US-CLI-40；§3.12；**补验 BV-3**）

**Files**：创建 `uwork_kernel/custom_capability.py`、`tests/test_custom_capability.py`；前端自定义能力创建/编辑页。
**Interfaces**：产出 `create_custom(kind, payload, origin: "custom" | "agent_created", confirmed: bool) -> CapabilityId`（三类×三方式；12 字符随机短 ID 本地查重；本地导入自签＋「未验证发布者」＋同级安全扫描；Agent 创建未经确认**不落盘**红线）；组织禁用 `custom_capability_disabled=1` 时内核校验安装来源三方式全拒（**BV-3**，成员账号全域口径 OQ-09）。
**用例**：三×三矩阵逐格；未确认不落盘（红线用例）；编辑产生新版本旧版可回滚；删除确认＋引用影响面提示；策略禁用双层强制（云端拒＋内核拒）。
- [x] 红验先行：Agent 创建草案直接落盘（若实现走捷径）→ 未确认路径拒绝
- [x] 预算台账登记（custom_capability.py，估 ≈120）

```bash
cd uwork-client/backend && uv run pytest tests/test_custom_capability.py -q
```

#### T-b07 连接器适配器与凭证红线（§3.2.2/§3.10）

**Files**：创建 `uwork_kernel/connector_directory.py`、`tests/test_connector_directory.py`。
**Interfaces**：产出 `ConnectorDirectory.scan(root) -> list[ConnectorSpec]`（connector.json 清单解析）＋`build_configs(specs) -> list[StdioMCPConfig | HttpMCPConfig]`（官方类型；凭证运行时从 OS 钥匙串取 key_ref，目录内零凭证）。
**用例**：扫描→构造→经 default_mcps/add_mcp 注入；连接器目录全树扫描无凭证明文（**GUARDRAIL-19 红验**，test_e2e_l1.py 扫描先例扩展）；唯一适配模块（dep-direction 断言无其他模块触碰连接器目录结构）。
- [x] 预算台账登记（connector_directory.py，估 ≈80）

```bash
cd uwork-client/backend && uv run pytest tests/test_connector_directory.py -q
make guardrails
```

#### T-b08 专家安装/使用/同步（US-CLI-30/31/32；§4；L4）

**Files**：创建 `uwork_kernel/expert_sync.py`、`tests/test_expert_sync.py`；前端 `pages/Experts.tsx`＋`main/experts.ts`。
**Interfaces**：消费既有专家五端点（§4.9 直用）；产出 `ExpertSync.fetch_detail(expert_id, etag) -> Detail`（内存正文 TTL 10 分钟；304 但内存缺失→无条件重取；失败 `EXPERT_SYNC_FAILED` 会话不启动）、`check_versions(pairs) -> Changes`（>60s 批量轻校验）、安装＝schema+绑定落 `business_expert_install`＋绑定补装（复用 T-b01）＋授权三态检测；变更分支处置（人设下一轮生效/绑定增补装/移除不卸载/授权新增引导）。
**用例**：§4.10 SCENARIO-01~06 逐条；**人设不落盘红验**＝安装/会话/同步/临时文件与日志全数据根扫描无人设正文（GUARDRAIL-19）；本地版本高于云端 `EXPERT_DEFINITION_CONFLICT`；缺授权调用 `CONNECTOR_AUTHORIZATION_MISSING`＋徽标；越权调用拒绝审计可见；绑定补装完成前按未安装拒绝。
- [x] 红验先行：磁盘扫描现状（若缓存正文即红）；TTL 释放后 304 分支
- [x] 预算台账登记（expert_sync.py，估 ≈180）

```bash
cd uwork-client/backend && uv run pytest tests/test_expert_sync.py -q
```

#### T-b09 旧能力导入向导（US-CLI-48；§1.8；L6）

**Files**：创建 `uwork_kernel/migration_import.py`、`tests/test_migration_import.py`；前端 `pages/MigrationWizard.tsx`（首启检测＋设置入口）。
**Interfaces**：产出 `scan_legacy(root=~/.workdeck) -> ScanReport`（只读旧安装登记与文件）、`import_items(ids) -> ImportReport`（兼容项转换装入固定目录 origin=migration；不兼容项重装清单标注市场对应项）；迁移物范围红线＝不迁账号凭证/会话历史/空间绑定/记忆/票据（断言旧根内这些路径零读取零写入）。
**用例**：SKILL.md 形态兼容导入＋「自旧版本导入」标；失败不损坏旧目录、可重试可跳过；范围红线负例；新旧数据互不相通。
- [x] 预算台账登记（migration_import.py，估 ≈120）

```bash
cd uwork-client/backend && uv run pytest tests/test_migration_import.py -q
```

### 泳道 c · 模型偏好与知识库

#### T-c01 偏好云端端点与缓存契约（US-CLI-23 半边；§3.11.1/§9.10）

**Files**：创建 `uwork-server/.../pricing/PreferenceController.java`、`catalog/CapabilityPreferenceController.java`＋`tests/.../it/PreferenceIT.java`；内核侧 `system_preference_cache` 读写并入 `uwork_kernel/model_preference.py`（T-c02 建）。
**Interfaces**（Q-1 登记后实施）：`GET/PUT /api/v1/me/model-preferences`（defaults/overrides/pref_version；后写胜出无 CAS）、`GET/PUT /api/v1/me/capability-preferences`（enabled_capability_ids）；本地缓存契约＝`payload_json` 双域独立版本＋`pending_write_json` 离线暂存＋重连重放仅清被确认 local_write_id（§3.11.1 全契约）。
**用例**：多端后写胜出收敛；断网写暂存标注未同步；恢复重放中再编辑不丢新编辑；切账号隔离；策略外能力启用云端拒。
- [x] 红验先行：端点缺失首红

```bash
mvn -f uwork-server/pom.xml -q test -Dtest=PreferenceIT -Dgroups=it -Dsurefire.exclude.it=
```

#### T-c02 偏好中间件与窗口钳位（US-CLI-25/27；§9.3/§9.4）

**Files**：创建 `uwork_kernel/model_preference.py`、`tests/test_model_preference.py`；修改 `uwork_kernel/app.py`。
**Interfaces**：产出 `PreferenceMiddleware.on_reply`（`agent.model.parameters = merge(当前参数, 本轮偏好)` 保持官方参数类；`trigger_ratio` 等按窗口换算钳位：`trigger=clamp(window/size,0.30,0.90)`、`reserve=min(0.10,trigger/2)`、`buffer=min(0.20,trigger-0.05)`、`compression_fallback_to_truncation=False`）；保存端与运行前双钳位；偏好 60s 缓存。
**用例**：在途回复不中断且参数字段不变、下一轮生效 ≤1 轮（REQ-QUALITY-02 快照断言）；同轮多调用同配置；1M 模型 200K 非法抬到 300K 并提示；压缩失败 `CONTEXT_COMPRESSION_FAILED` 拒绝不静默截断；`context_compacted` 事件＋「已压缩 N 条」提示；ReMe 记忆链注入实例思考恒 False（§9.9 末行断言）。
- [x] 红验先行：窗口低于下限现状官方构造抛错（未钳位）→ 钳位后按提示路径通过
- [x] 预算台账登记（model_preference.py，估 ≈120）

```bash
cd uwork-client/backend && uv run pytest tests/test_model_preference.py -q
```

#### T-c03 能力注册表合并与偏好页（US-CLI-22/23/24/26；§9.1/§9.2/§9.7/§9.9）

**Files**：创建 `uwork_kernel/capability_registry.py`（官方卡＋云端覆盖合并端点）、`tests/test_capability_registry.py`；前端 `pages/Settings.tsx` 模型偏好页签＋`__tests__/`。
**Interfaces**：产出 `merged_models(account) -> list[ModelView]`（官方 ModelCard 能力/窗口为基线＋云端 overlay 可用性/默认档/展示；冲突能力以官方卡为准商业以云端为准）；偏好页两页签（默认/自定义）四控件（思考开关/强度五档含预算档文案/显示状态/窗口滑杆区间刻度＋置灰说明）、三预设批量入口、重置（单模型/全部）、倍率列悬浮（§5.7）、不可用整行置灰三原因、强制思考锁图标。
**用例**：四控件联动（关思考强度禁用显示「已关闭」）；非法组合不可提交；预算档「高 · 16K」文案（映射表 §9.9 驱动）；断网缓存标注；多端同步（复用 T-c01 IT）；能力卡三态（不支持置灰/恒开锁定/仅预算档）。
- [x] 预算台账登记（capability_registry.py，估 ≈80）

```bash
cd uwork-client/backend && uv run pytest tests/test_capability_registry.py -q
make client-check
```

#### T-c04 会话中切换模型（US-CLI-29；§9.3 PATCH 例外）

**Files**：修改 `uwork_kernel/proxy.py` 或新增产品端点（按 Q-2 清单）、`tests/test_model_switch.py`；前端 Chat 页模型选择器。
**Interfaces**：产出 `switch_model(session_id, full_config) -> SwitchResult`（官方 PATCH 整对象替换——回传类型/凭证引用/模型/参数四字段全量；失败不改本地状态显示「切换未生效」；运行中 409 显示「待应用」不自动重试；422 校验失败分支不复用冲突重试）。
**用例**：空闲切换成功下一轮显示实际生效值；PATCH 失败本地状态不变；运行中 409；422 分支文案。
- [x] 实现前核证：2.0.12 PATCH 四字段必填与 409/422 行为（官方注释取证，§9.3 已有 2.0.9 实证需对 2.0.12 复核）

```bash
cd uwork-client/backend && uv run pytest tests/test_model_switch.py -q
```

#### T-c05 空正文防线与诊断四道（US-CLI-28；§9.5）

**Files**：创建 `uwork_kernel/model_guard.py`、`tests/test_model_guard.py`。
**Interfaces**：产出 `ModelGuardMiddleware`（防线一：`on_reply` 包装事件流记 `thinking_seen`；防线二：期望关却见思考块→`param_ineffective` 诊断事件不含正文；防线三：空正文→`EMPTY_ASSISTANT_OUTPUT`/`UPSTREAM_EMPTY` 不当成功；防线四：`thinking_ineffective_risk` 标记模型下一轮提示改非思考/提高上限）；完成原因分型（超时/中断/完成）不断言错因；仅 token≈0 真偶发单次重试、思考挤占不重试；诊断事件上送通道按 Q-5 裁定接线。
**用例**：四防线各有正负例（仿真上游注入思考块/空文本/超时）；诊断事件与日志无正文（REQ-QUALITY-04 扫描）；分型留痕三分支。
- [x] 红验先行：空正文现状当成功返回——首红
- [x] 预算台账登记（model_guard.py，估 ≈120）

```bash
cd uwork-client/backend && uv run pytest tests/test_model_guard.py -q
```

#### T-c06 US-PLT-17 聚合面（Q-5 裁定后）

**Files**：创建 `uwork-server/.../admin/ModelIneffectivenessAdminController.java`＋`tests/.../it/ModelIneffectivenessIT.java`；console `src/domains/platform/` 聚合页＋`__tests__`。
**Interfaces**（Q-1/Q-5 登记后实施）：`GET /api/v1/admin/model-ineffectiveness`（按模型聚合事件率＋两错误码占比；完成原因分型统计；时间与模型渠道过滤）；console 聚合视图（过滤＋异常升高阈值标记 P-8）；诊断上送端点与存储按裁定落。
**用例**：事件率聚合正确；分型统计不断言错因；任意诊断内容不含正文（红线）；高风险标记联动客户端下一轮提示（与 T-c05 防线四联测）。

```bash
mvn -f uwork-server/pom.xml -q test -Dtest=ModelIneffectivenessIT -Dgroups=it -Dsurefire.exclude.it=
pnpm --dir uwork-console typecheck && pnpm --dir uwork-console test && pnpm --dir uwork-console build
```

#### T-c07 本地知识库：创建与建库（US-CLI-75；§8.12；Q-7 已裁：云嵌入唯一档）

**Files**：创建 `uwork_kernel/knowledge_base.py`（句柄注册表）、`kb_service.py`、`tests/test_kb_service.py`；前端 `pages/Knowledge.tsx`。
**Interfaces**：产出 `create_kb(name, embedding_model) -> KbId`（一库一目录 `data/kb/{kb_id}/`；Qdrant path 单实例每库一 collection；manifest 无密钥；嵌入模型＝云嵌入档经模型网关、建库锁定不可改——Q-7 裁定后无本地嵌入档）、`import_docs(kb_id, files) -> ImportRuns`（官方管线状态机 pending→…→ready/error，失败显式置 error；异步不阻塞；源文件与索引分目录）、`delete_kb/delete_doc`（级联清理二次确认）；解析阶段零外发断言（本地 Parser 无外发，抓包/代理断言）；云嵌入分别告知外发片段/目标服务/费用（经网关计费——Q-7 裁定后嵌入一律云嵌入）。
**用例**：建库锁模型（改模型拒绝＋UI 明示新建库）；导入状态机推进与失败显式；删除级联；跨账号隔离；解析零外发正例＋云嵌入告知分支。
- [x] 预算台账登记（knowledge_base＋kb_service，估 ≈280）

```bash
cd uwork-client/backend && uv run pytest tests/test_kb_service.py -q
```

#### T-c08 知识库检索与治理（US-CLI-76；§8.12；D-2 核证）

**Files**：创建 `uwork_kernel/rag_hooks.py`、`tests/test_rag_hooks.py`；Chat 页检索挂接与失败提示。
**Interfaces**：产出 RAG 挂接（`extra_agent_middlewares` 与记忆中间件同点；static/agentic 模式按 D-2 核证结论回写 §8.12 后落）、检索失败显式化（回复侧暴露＋「重试检索」入口，不沿用官方记日志继续；主流程不阻断；耗尽/鉴权拒绝按 US-CLI-46 停链不按 best-effort）、rerank 开关（默认关；开启分别告知外发候选片段/查询文本与独立计费；失败保向量序并标注）、重建索引（停句柄后一键重建派生态）。
**用例**：挂库检索注入；检索失败显式＋重试；跨库不串（负例必测）；rerank 三分支；重建后可检索；会话工具面板出现知识库检索工具行（分组口径同 US-CLI-71 先例、P1 页面不做只留工具行）。
- [x] D-2 核证记录留痕（两模式行为差异→回写设计）
- [x] 预算台账登记（rag_hooks.py，估 ≈100）

```bash
cd uwork-client/backend && uv run pytest tests/test_rag_hooks.py -q
```

### 泳道 d · 计费个人面与体验

#### T-d01 个人购买面（US-CLI-42；§5.9/§5.12）

**Files**：修改 `uwork-server/.../billing/OrderService.java`（受理 personal）＋新建 `MeBillingController.java`；创建 `tests/.../it/PersonalOrderIT.java`；前端 `pages/Billing.tsx` 套餐卡＋下单（二维码＋订单轮询复用阶段 4 组件形制）。
**Interfaces**（Q-1 登记后）：`POST /api/v1/orders` 受理 `audience='personal'`（本人；first/renewal/upgrade；一次性充值包沿 first 批次路径）；`GET /api/v1/me/balance`、`GET /api/v1/me/ledger`；购前告知（积分不可兑换法币、过期不补）；游客浏览走既有公开套餐/定价接口、购买引导登录。
**用例**：个人下单→回调→批次入账（Fake 渠道驱动）；重复回调仅一次入账；游客浏览可购买拒；购前告知文案断言；一次性充值包无订阅行。
- [x] 红验先行：个人 audience 现状被拒（OrderService 仅 organization——亲验 :315）→ 受理后过

```bash
mvn -f uwork-server/pom.xml -q test -Dtest='PersonalOrderIT,PaymentCallbackIT' -Dgroups=it -Dsurefire.exclude.it=
```

#### T-d02 订阅生命周期个人半边（US-CLI-73；§5.3/§5.12；L10）

**Files**：修改 `billing/OrderService/FulfillmentService`（个人主体分支复用同一机制）；创建 `tests/.../it/PersonalSubscriptionIT.java`；前端「我的套餐」卡（版本/周期/auto_renew 开关/到期）＋升级差价明细页。
**Interfaces**（Q-1 登记后）：`GET /api/v1/me/subscription`、`PATCH auto-renew`、`POST cancel`；升级差价＝(新−旧)×剩余天数/周期天数（P-6）回调后立即生效；无降级入口（界面无入口断言）。
**用例**：升级折算与立即生效、预检权益下一轮；试用转正式同事务（试用行 canceled、批次保留）；past_due 重试至多 3 次→canceled（复用 RenewalRetryJob 同任务同口径）；并发升级仅一笔生效另一 payment_conflict；订阅有效余额零仍拒新调用；one_time 无升降级界面。
- [x] 复用断言优先：履约/催缴既有 IT 组织侧先例直接映射个人主体参数化扩展，不复制实现

```bash
mvn -f uwork-server/pom.xml -q test -Dtest='PersonalSubscriptionIT,RenewalRetryIT' -Dgroups=it -Dsurefire.exclude.it=
```

#### T-d03 体验套餐与转化（US-CLI-44）

**Files**：前端 Billing 页余额/批次卡＋转化引导；创建 `tests/.../it/TrialConversionIT.java`（试用转正式云端半边联测，客户端面走组件测试）。
**Interfaces**：消费既有 TrialGrant 发放；断言＝注册即发放一次（多通道一致）、余额页展示体验批次与到期、用尽/到期后历史会话完全可回看＋新发送拦截引导、转化路径明确。
**用例**：重复获取阻断；历史可见负例（耗尽后回看不删）；体验转正式（联 T-d02）。
- [x] 客户端组件测试：批次卡/到期展示/转化引导文案

```bash
mvn -f uwork-server/pom.xml -q test -Dtest='TrialGrantIT,TrialConversionIT' -Dgroups=it -Dsurefire.exclude.it=
make client-check
```

#### T-d04 消费展示（US-CLI-43；§5.4/§5.5/§5.10）

**Files**：前端 Chat 页轮次消耗尾部＋Billing 明细页；内核消费事件透传（SSE 事件流已有，不新建通道）。
**Interfaces**：消费既有预检/checkpoint/close 端点与 `GET /api/v1/me/ledger`（Q-1）；断言＝执行中实时累计与余额同步展示、轮末一个 reply_id 结算批次＋N 明细、在途 `precision=estimated` 与最终实测区分标注、尾差平台承担单列不混入消费、改价不追溯（旧 rate_version 断言沿既有 LedgerIT）、展示层整数向上取整不改账本精度、事件外调用单列（「含记忆整理 X 积分」，联 T-a06）。
**用例**：一轮多调用阶段推进展示；估算→实测切换标注；明细页类型区分（发放/消费/过期/尾差）；并发不超扣展示口径（复用 ConcurrencyIT 数据）。

```bash
mvn -f uwork-server/pom.xml -q test -Dtest='LedgerIT,BillingAcceptanceIT' -Dgroups=it -Dsurefire.exclude.it=
make client-check
```

#### T-d05 倍率三处展示与精算器（US-CLI-45；§5.7/OQ-05）

**Files**：前端三处（模型选择器悬浮卡/偏好页列/Billing 价格表）＋精算器入口；组件测试。
**Interfaces**：消费既有 `GET /api/v1/pricing`（含 upcoming）；断言＝三处同源同值、四维单价展开、分时折叠在详情卡内默认收起、无规则不显示时段条目、数据缺失「未知」禁假值、公告条＋upcoming 展示、精算器按四维单价估算仅供预算展示。
**用例**：三处同值断言；缺失「未知」；分时折叠；变更公告（upcoming 联动）。

```bash
make client-check
```

#### T-d06 积分不足三层拦截全链（US-CLI-46；§5.6；L5 扩链）

**Files**：内核预检拒绝接线（`uwork_kernel/proxy.py`/装配链）、`tests/test_e2e_l5_client.py`（内核侧：零余额直调内核无预检→`BILLING_PRECHECK_REQUIRED`；在途耗尽仅当前已发出模型调用完成）；前端提示与「继续此任务」新轮入口；组件测试。
**Interfaces**：消费既有云端网关逐调用强制鉴权（e2e-l5 云端层已绿不回退）；断言＝前端提示/内核拒/云端拒三层齐；优雅收尾（停止下一工具与「给结论」调用、保留已得输出、`partial_due_to_credit` 原因、尾差展示）；充值后新轮不自动续跑不补扣。
**用例**：零余额发送拒＋充值入口；低余额不以整轮预估不足拒；在途耗尽收尾；绕过前端直调内核拒；工具请求不执行；组织额度 `BILLING_QUOTA_EXCEEDED`＋申请入口（复用阶段 4 端点）。

```bash
cd uwork-client/backend && uv run pytest tests/test_e2e_l5_client.py -q
make e2e-l5
```

#### T-d07 外观设置三选一（US-CLI-70；§11.1）

**Files**：前端 `main/settings.ts`（settings.device.json 读写、schema 版本化、损坏回退默认）＋Settings 外观页；组件测试。
**Interfaces**：产出 `settings.device.json` 键域 `appearance.mode`（light/dark/system）；断言＝三选一即时生效持久化无需重启、跟随系统解析 OS 偏好、AntD ConfigProvider token 单源、负例断言设置面无壁纸/拟态玻璃/自定义 CSS 注入入口、两主题对比度取色矩阵 ≥4.5（联 T-d09）。

```bash
make client-check
```

#### T-d08 应用内自动更新（US-CLI-56；§11.3；P-9/Q-6）

**Files**：创建 `uwork-client/frontend/src/main/updater.ts`；Settings 关于与更新页；`tests/`（主进程可测部分）。
**Interfaces**：产出 updater 策略薄层（启动延迟检查＋每日＋手动入口；发现仅提示；下载落 cache/；验签失败拒装留痕元数据级诊断事件；安装用户确认退出安装；失败保留两份回滚位）；stable 通道展示。
**用例**：Fake 更新源（本地静态服务）驱动——新版本提示、验签失败拒绝、安装确认流程、断网静默跳过、升级不触碰数据根账号层（§1.7 升级行断言）；**真机安装/公证/更新服务链路按 Q-6 记阻断**。
- [x] 红验先行：验签失败现状无校验——首红

```bash
make client-check
pnpm --dir uwork-client/frontend smoke:kernel
```

#### T-d09 离线边界、双端与可访问性、冷启动（US-CLI-49/50/51；Q-6 口径）

**Files**：前端离线提示横幅与状态管理、`paths.ts` 双端一致性（生成物护栏已有）；`tests/`（a11y 静态检查与键盘走查用例、冷启动计时脚本）。
**Interfaces**：断言＝断网明确提示需联网校验（积分/专家定义）、本地已装能力可见可管理、账号级启停断网暂存标注未同步（§3.11.1 契约联测）、`EXPERT_SYNC_FAILED` 不启动（联 T-b08）；路径统一平台 API（`make paths-check`＋架构测试禁自拼）；键盘可达与标签、对比度取色矩阵、危险操作二次确认；冷启动 ≤3s（本机 SSD＋5 能力已装实测计时）；首启建目录不报错＋旧根检测触发迁移引导（联 T-b09）。
- [x] Windows 双端真机用例与冷启动真机分布按 Q-6 记阻断/待人工，不以单平台冒称双端

```bash
make paths-check
make client-check
```

### T-z 验收门：L1~L6/L10 逐链路＋红验汇总＋预算总核算＋报告

**Files**：修改 Makefile（增 `e2e-l2/e2e-l4/e2e-l6/e2e-l10`，形制沿既有；L1 扩全链、L5 扩链）；修改 docs/design/README.md（报告导航）、docs/plans/implementation-plan-2026-11.md（阶段 4 验收门补验收口注记＝P-7、§7 待确认行如收口则注记）；创建 `docs/reports/verify-phase5-client-core-2026-11.md`。

- [x] **L1 全链**：注册→邮箱验证→登录→体验套餐发放→首轮对话→尾部消耗（T-a08；`make e2e-l1` 扩段全绿）
- [x] **L2**：市场安装→启用→会话调用→计费扣减→展示（T-b03/T-b04；IT＋内核 pytest 组合——`CAPABILITY_NOT_INSTALLED` 负例、阶段扣减、一轮一批次 N 明细）
- [x] **L4**：专家发布/定义变更→客户端同步→生效（T-b08；人设不落盘磁盘扫描红验＋变更下一轮生效＋`EXPERT_SYNC_FAILED` 不降级）
- [x] **L5 全链**：三层拦截＋优雅收尾（T-d06；云端层既有＋内核/前端层新增）
- [x] **L6**：旧能力迁移导入（T-b09；只读源、origin=migration、重装清单、可重试可跳过）
- [x] **L10 个人半边**：订阅生命周期（T-d02；升级折算/无降级入口/past_due 重试→canceled/批次独立）
- [x] **内核预算总核算**：产品层 ≤3,500 行、单文件 ≤400 行、测试与生成物不计（GUARDRAIL-16；台账逐任务汇总＋超限处置留痕）——**实测 9,540 超限（勘误 2026-11-23：原 9,003 漏计 billing 530＋db 增量 7）；TC-1 已裁定（2026-11-23 选项 B）：上限上调 9,600＋GUARDRAIL-16 脚本化门禁＋瘦身轮落地（错误基类/连接样板/错误映射统一等，9,540→9,449，280/280＋mypy＋ruff 全绿），勾选收口**
- [x] **GUARDRAIL-19 红验**：数据根与导出物无凭证明文/人设正文/禁止上传正文（凭证目录扫描＋人设全树扫描，test_e2e_l1.py 先例扩展）
- [x] **EVIDENCE-11 红验**：官方技能种子副本与运行副本撤销、停用过滤不进下次输入（T-b04 用例归档）
- [x] **43＋1 条逐条 GWT 核对表**（分泳道；回指 client.md/platform.md 编号不复制判据；阶段 4 补验项单列——§6 五项）
- [x] **阻断清单**：真机类（Q-6）与真实渠道联调遗留（阶段 4 阻断沿用：个人购买真实渠道未注入商户号——Fake 门不冒称）如实登记
- [x] 全量门复跑：`make check` 退出码 0＋新增 e2e 门全绿＋console/client 三件套＋`git diff --check`

```bash
make check
make e2e-l1 e2e-l2 e2e-l4 e2e-l5 e2e-l6 e2e-l10
pnpm --dir uwork-console typecheck && pnpm --dir uwork-console test && pnpm --dir uwork-console build
make client-check
pnpm --dir uwork-client/frontend smoke:kernel && pnpm --dir uwork-client/frontend smoke:identity
```

## 6. 阶段 4 补验项挂载清单（总纲阶段 4 Q-4 注记裁定；先例＝阶段 3 Q-12）

| # | 补验判据（回指 enterprise.md，不复制） | 挂载任务 | 验证形态 |
|---|---|---|---|
| BV-1 | US-ENT-01「本机绑定文件夹并执行」交互行 | T-a03（用例 a03-5） | 内核 pytest：组织空间绑定＋会话在本机执行根执行＋主体=组织（复用 resolveSubject 断言） |
| BV-2 | US-ENT-01「空间间迁移」交互行 | T-a05 | 内核 pytest＋组件测试：member 入口隐藏、admin 可迁、云元数据不被本地修改 |
| BV-3 | US-ENT-09「自定义能力三方式关闭的内核强制」 | T-b06 | 绕过界面直调内核被拒（双层强制内核层负例） |
| BV-4 | US-ENT-09「已安装能力启用拒绝」 | T-b04 | 云端下发拒绝＋内核装配前校验（三层拒绝内核层） |
| BV-5 | US-ENT-09「市场安装按钮禁用」 | T-b03 | 组件测试：白名单外卡片「组织未授权」＋安装按钮禁用并说明 |

补验项通过后随 T-z 回写总纲阶段 4 验收门注记（P-7）；核对表单列不计入本阶段 43＋1 通过数。

## 7. 内核预算台账（分泳道估算＋超限处置；估算非承诺，P-4）

现状基线（2026-11-22 HEAD 亲验）：`uwork_kernel` 7 文件 551 行，其中 `runtime_paths.py` 42 行为生成物不计——**产品层基线 509 行，余量 2,991 行**。

| 泳道 | 模块（P-1 落位） | 估算 | 实测 | 承载任务 |
|---|---|---|---|---|
| a | spaces（拆分后四文件） | ≈300 | 1,307（364＋394＋400＋149） | T-a01/a02/a05（触 400 按拆：crud/folders/router 报备） |
| a | space_policy | ≈180 | 343 | T-a04 |
| a | memory_registry | ≈40 | 102 | T-a05 |
| a | dream | ≈60 | 235 | T-a06 |
| a | interrupt | ≈60 | 146 | T-a07 |
| b | installer_core | ≈360 | 398 | T-b01 |
| b | installer_guard | ≈180 | 320 | T-b01 |
| b | installer_api（P-1 拆分报备：端点面） | — | 309 | T-b01/b03/b09 |
| b | installer_links | ≈120 | 399 | T-b02 |
| b | installer_recover | ≈140 | 400 | T-b05 |
| b | connector_directory | ≈80 | 187 | T-b07 |
| b | capability_assembly | ≈160 | 302 | T-b04 |
| b | custom_capability＋custom_staging（拆分报备） | ≈120 | 498（262＋236） | T-b06 |
| b | expert_sync＋expert_api（拆分报备） | ≈180 | 538（400＋138） | T-b08 |
| b | migration_import | ≈120 | 289 | T-b09 |
| c | model_preference＋preference_store（拆分报备） | ≈120 | 634（357＋277） | T-c02 |
| c | model_guard | ≈120 | 346 | T-c05 |
| c | capability_registry | ≈80 | 312 | T-c03 |
| c | model_switch（P-1 清单外新增报备） | — | 183 | T-c04 |
| c | knowledge_base＋kb_service＋kb_import（拆分报备） | ≈280 | 767（114＋396＋257） | T-c07 |
| c | rag_hooks | ≈100 | 243 | T-c08 |
| d | 零增量（消费展示走事件流与云端端点；打断收尾计入泳道 a） | 0 | 0 | — |
| 统筹 | billing_round＋billing_gate（计划外新增；勘误补登 2026-11-23，见 audit-kernel-budget-2026-11.md §5——T-a08/T-d06 统筹任务新增产品代码，T-z 时漏登本表） | — | 530（313＋217） | T-a08/T-d06 |

累计：估算口径 ≈3,309/3,500；**实测产品层合计 9,540（基线 509＋新增 9,031；勘误 2026-11-23：原登记 9,003 漏计 billing 两文件 530 与 db.py 增量 7，见 audit-kernel-budget-2026-11.md §5）——超 3,500 上限，按 R-1 预授权处置：削减优先序①②已耗尽（官方粒度/撤销面核证通过、无共享安装器可复用）；TC-1 已裁定（2026-11-23 选项 B）：上限上调 9,600（架构 §9/ADR-004 同步）＋GUARDRAIL-16 脚本化门禁＋瘦身轮落地（错误基类/连接样板/错误映射统一/视图构造器收敛等，9,540→9,449）；单文件全部 ≤400（GUARDRAIL-16 达标）。**

- 依据：§8.9 自研清单（spaces ≈300/偏好注入段/记忆注册表 ≈40/ASGI ≈30/KB 注册表 ≈60 为设计既有估算，其余为计划级估算）；架构 §9 明示旧总计不作承诺、实际成本经官方复用验证后核算——**每任务收口把实测行数回写本表**（「估算→实测」两列），T-z 总核算。
- 余量评估：估算口径下余量 ≈190 行，属紧张区间。削减优先序（超限处置）：①`skill_paths` 装配粒度核证若官方公开 API 粒度满足则 capability_assembly 显著下降；②installer_guard 扫描规则若官方共享安装器（2.0.12 frontmatter 校验下沉）可复用则瘦身；③仍超限＝先削减重复自研再另行裁定不上调（总纲 §2 原文口径）。
- 单文件触 400 行即拆（如 kb_service → kb_service＋kb_import）；不得把同一职责拆到预算外规避（架构 §9）。

## 8. 验收门映射（总纲阶段 5 行 → 本计划承载）

| 总纲口径 | 本计划承载 |
|---|---|
| L1~L6 与 L10 逐链路自动化 | T-a08（L1 全链）、T-b03/T-b04＋T-z（L2）、T-b08＋T-z（L4）、T-d06＋T-z（L5 扩链）、T-b09＋T-z（L6）、T-d02＋T-z（L10）；L3/L7/L8/L9 已于阶段 3/4 落门不在本阶段门内（回归不回退） |
| 内核预算总核算（≤3,500/单文件 ≤400，GUARDRAIL-16） | §7 台账逐任务登记＋T-z 总核算 |
| L4 人设不落盘＋凭证不入目录磁盘扫描红验（GUARDRAIL-19） | T-b07（凭证目录扫描）、T-b08（人设全树扫描）、T-z 汇总 |
| EVIDENCE-11 官方技能副本撤销与停用过滤覆盖红验 | T-b04（实现前核证＋双阶段撤销断言）、T-z 归档 |
| US-CLI 43＋US-PLT-17 逐条 GWT | §1.1 映射表（每条 ≥1 任务）＋各任务用例表＋T-z 核对表（补验项单列） |
| 阶段 4 补验收口 | §6 五项＋T-z 回写总纲注记（P-7） |

## 9. 风险与回退

| # | 风险 | 处置与回退 |
|---|---|---|
| R-1 | **内核预算超限**（估算余量 ≈190 行） | 先削减重复自研（§7 削减优先序）再另行裁定不上调（总纲 §2/架构 §9）；不得拆职责到预算外规避 |
| R-2 | **官方行为与取证不符**（skill_paths 逐能力粒度、公开撤销 API、PATCH 四字段、RAG 两模式、dream 形态等实现前核证项） | 回架构 §12 验证项复核，不绕过不 fork 不虚构函数名；核证失败即暂停对应装配方案回报裁定（P-10；§3.2.1 原文口径） |
| R-3 | **AntD X 与 antd 6 兼容冲突**（Q-3） | 引入前核证版本矩阵；冲突如实回报裁定，不降级自研气泡（ADR-009 不破坏） |
| R-4 | **真机类验证无授权环境**（US-CLI-56 真机安装链路、Windows 双端、冷启动真机分布） | 记阻断不冒称（Q-6；先例＝阶段 4 真实渠道联调阻断）；自动化仅覆盖本机可真实运行部分；阻断移交阶段 6 发布工程 |
| R-5 | **真实支付渠道未注入**（阶段 4 遗留商户号/沙箱密钥） | 个人购买 IT 全量 Fake 渠道驱动；真实联调沿用阻断清单，不以 Fake 门冒称（P-11 先例） |
| R-6 | **人设/凭证意外落盘**（专家正文、连接器凭证、诊断正文） | GUARDRAIL-19 扫描红验进每相关任务收口（T-b07/T-b08/T-c05），非仅终验 |
| R-7 | **偏好/启停多端一致性缺陷**（后写胜出/离线重放） | §3.11.1 缓存与写入契约全量用例进 T-c01（断网编辑/重放中再编辑/多端覆盖/切账号隔离四组） |
| R-8 | **共享文件合并冲突**（app.py/preload/App.tsx/OrderService 跨泳道） | §4 单写者表与串行合并约定；违背即回退到任务序重放 |

## 10. 执行纪律

1. 沿总纲 §8 与阶段 4 §7 先例：先失败用例→确认目标红因→实现→同用例复绿→影响面回归→审查；单任务通过不等于阶段验收。
2. 提交信息 Conventional Commits（作用域 kernel/client/server/console/docs，首行 ≤100 字符）；无用户明确授权不自动 commit/push（保留可审查差异）。
3. 官方边界：不修改不 monkeypatch 官方源码、不导入私有模块（GUARDRAIL-14 扫描面含内核与前端）；涉官方能力调用改动必跑 `tests/test_sentinel.py`（AGENTS.md）。
4. 同一 MySQL 测试库单验证进程；只重建明示测试库（阶段 4 库名纪律延续）。
5. 缺环境/缺授权如实记阻断（Q-6/R-4/R-5），不换渠道绕过、不以 Fake 冒称真实验收。
6. 范围纪律：涉需求/设计变更先回 design/ 裁定（§3 Q/D 项），不扩张本计划范围、不在阶段计划内自定规则（总纲 §8-4）。

## 11. 初稿自检结论（编制轮回填）

| 项目 | 结论 |
|---|---|
| ① `make guardrails` | **通过**（terms/doc-links/dep-direction 三项真实执行，退出码 0；本文无禁用词命中、相对链接可解析） |
| ② 路径/命令对仓库现状核实 | **已逐一核实**（2026-11-22 HEAD）：内核 7 文件 551 行/生成物 42 行；本地 13 表与云端 48 表全量（零 DDL 增量预期）；server 已有 pricing/capabilities/experts/orders(仅组织)/rounds/me-organization 端点与 FakeUpstreamServer、ItAccounts 先例；OrderService.java:315 仅受理 organization；前端 antd ^6.7.1 无 @ant-design/x、无 vitest；Makefile 既有 e2e-l1/l3/l5/l7/l8/l9（l2/l4/l6/l10 为 T-z 新增）；backend 仿真上游与 cloud_stack 先例齐 |
| ③ 43＋1 映射表 | **齐**（§1.1：泳道 a 11＋b 11＋c 10＋US-PLT-17＋d 11＝43＋1，每条 ≥1 任务） |
| ④ 阶段 4 补验挂载 | **已挂**（§6：BV-1→T-a03、BV-2→T-a05、BV-3→T-b06、BV-4→T-b04、BV-5→T-b03；随 T-z 回写总纲注记） |
| 遗留 | Q-1~Q-7 已裁定、P-1~P-10 已确认（2026-11-22）；D-1~D-4 按 §3 注记处置；执行方式待开工时裁定（头部标注位） |
