# 阶段 5 验证报告：客户端核心能力

> 文档角色：阶段 5（客户端核心能力）实施期验证报告——**实施期间增量维护**（每任务收口即回写，防会话中断丢进度）；收官（T-z）定稿。真源：[phase-5-client-core-2026-11.md](../plans/phase-5-client-core-2026-11.md)（计划）＋三端故事 GWT＋[software-design.md](../design/software-design.md)。
> 执行方式：闲时任务·单会话统筹＋泳道并行子代理（worktree）＋共享文件串行合并（2026-11-23 开工守卫通过后回填计划头部）。

## 1. 开工守卫与基线（T01）

- 开工守卫：`git status --porcelain` 空＋计划 §11 自检结论齐（2026-11-23，HEAD=f40010a→887ce18）。
- HEAD 差异核对（2026-11-23 亲验，与计划 §11 ②一致）：本地 13 表/云端 48 表全量（零 DDL 增量预期成立；Q-5 新增 `business_diagnostic_event` 为**第 49 张云端表**，设计已随 T01 登记 §2.6.1/§2.7.1，DDL 落库随 T-c06 实现）；Makefile 既有 e2e-l1/l3/l5/l7/l8/l9（l2/l4/l6/l10 为 T-z 新增）；内核 7 文件 551 行（生成物 runtime_paths.py 42 行不计）；前端 antd ^6.7.1、react ^19.3.1、无 @ant-design/x、无 vitest；ApiError.java 96 行。
- Q-1/Q-2/Q-5 登记回写（T01，2026-11-23）：software-design §2.6.1（诊断域表行＋49 计数）、§2.7.1（business_diagnostic_event DDL）、§3.11.1（能力偏好端点）、§3.18（内核本地端点·能力安装域，新增节）、§4.9（内核本地端点·专家域）、§5.3（个人订阅读取与退订面＋SUBSCRIPTION_NOT_FOUND）、§5.9（个人计费面端点）、§5.12（下单端点扩 personal 受理）、§7.8（/me/organization 增 allowed_capability_ids）、§8.2（SPACE_FOLDER_OUT_OF_SCOPE/SPACE_PRIMARY_REQUIRED 补登）、§8.13（内核本地端点·空间/会话/记忆/知识库域，新增节）、§9.5（诊断上送与聚合通道＋DIAGNOSTIC_EVENT_INVALID＋admin 聚合端点）、§9.10（模型偏好端点）；ApiError.java 落码 2 个（SUBSCRIPTION_NOT_FOUND/DIAGNOSTIC_EVENT_INVALID）。D-1（US-PLT-17 数据通路）与 D-3（内核端点登记格式）随本轮回写闭环；D-2（RAG 两模式）留 T-c08 实现前核证；D-4 按裁定不扩。
- docs/design/README.md §4 链路表核对：L1/L2/L4/L6/L10 判据行已齐，无需补行。

## 2. 实现前核证记录（Q-x/P-10）

| # | 核证项 | 结论 | 证据 |
|---|---|---|---|
| Q-3 | @ant-design/x 与 antd ^6.7.1 兼容 | **通过**：最新稳定版 **2.10.0**，peerDependencies=`antd ^6.1.1`＋`react >=18.0.0`；本仓 antd ^6.7.1＋react ^19.3.1 满足（2026-11-23 npm registry 亲验）。引入动作落 T-a07（届时 `pnpm view` 复核最新稳定版后安装） | `npm view @ant-design/x@2.10.0 peerDependencies` |
| Q-4 | 前端组件测试基建 | **通过**（2026-11-23）：vitest 5.1.1＋jsdom 31.0.1＋@testing-library/react 16.3.3（＋必需 peer @testing-library/dom 10.4.2）＋@testing-library/jest-dom 8.0.0＋@vitejs/plugin-react 6.3.0，均 `pnpm view` 核证最新稳定且与既有 vite ^8.3.8 栈相容（jest-dom 8 peer 恰要求 vitest ≥5，故不与 console 钉版 vitest 4 混搭）；`make client-check` 扩为 typecheck＋组件测试两门，主仓库合并后亲验全绿（1 passed/1）。冒烟=App.test.tsx（window.uwork 全量签名桩→真实渲染登录页）；electron.vite.config.ts 不存在（electron-vite 默认布局），vitest 配置零别名圈定 src/renderer/src 与构建同构 | wt/q4-vitest 58e95a3→main 并入；版本矩阵见左 |
| P-10 | skill_paths 粒度/撤销 API（T-b04 实现前核证；2026-11-23 统筹预核证） | **成立（附一项语义修正）**：①粒度——`skill_paths: list[str]` 构造参数逐技能目录（每项须含 SKILL.md，种子按目录逐个打包，`workspace/_local_workspace.py:1644`）；②撤销——公开 API `remove_skill(name, *, agent_id=None)`（`workspace/_local_workspace.py:972`，按 agent-facing 名称删分区目录并更新 .index，删后不复活——分区存在即 equipped 标记）；③种子语义修正——`_setup_skills` 在种子模板非空时**跳过重播种**（"assume the prior run is the source of truth"，`workspace/_base.py:1633`），且 `reset()` 后 skill_paths 不重播——**skill_paths 不能作为既有工作区实例的停用过滤器**。替代机制（官方公开面内）：新会话/新工作区实例以 skill_paths=当日启用集播种；既有实例增量维护走公开 `list_skills`/`add_skill(skill_path, agent_id)`/`remove_skill(name, agent_id)`（新增启用→add_skill、停用→remove_skill）——EVIDENCE-11「种子＋运行副本」两阶段撤销对应＝default 分区＋各 agent 分区逐个 remove_skill＋新实例不再含该目录。种子目录常量 `.seed` 在私有模块 `workspace/_base.py`（SKILL_SEED_DIR），**禁导入**——产品代码只经公开方法触达 | 官方 2.0.12 源码（.venv site-packages）逐行取证，位置见左 |
| P-10b | PATCH 四字段/409/422（T-c04 预核证 2026-11-23） | **成立（附语义修正）**：2.0.12 `PATCH /sessions/{session_id}`（`app/_router/_session.py:478`）为**字段级部分更新**——`exclude_unset` 语义（省略=保持不变、显式 null=清除），**非整对象替换四字段必填**（§9.3 注记为 2.0.9 旧口径，T-c04 落地时回写设计口径）；运行中会话锁 409（"Cannot modify session configuration while the session is running"）；合并后 `SessionConfig.model_validate` 失败 422；凭证不可见 404。模型块 `ChatModelConfig={type, credential_id, model, model_class(默认""), parameters}`（`app/storage/_model/_session.py:111`）——「四字段」指四个必填核心，产品回传完整对象与部分更新语义兼容（安全超集），照计划 T-c04 全量回传不变 | 官方 2.0.12 源码逐行取证 |
| P-10c | RAG 两模式（T-c08/D-2 预核证 2026-11-23） | **成立**：`SearchConfig.mode` 两值（`middleware/_rag.py`）——`"agentic"`＝经 `list_tools` 暴露单一 `search_knowledge` 工具、Agent 自主决定检索（不自动注入）；`"static"`＝每回复首个推理步（`cur_iter==0`）以新用户轮为查询检索并注入 `agent.state.context` HintBlock（可选 HintBlockEvent 供前端展示）。官方 rerank=best-effort（失败保向量序，与 §8.12「失败保向量序并显式标注」兼容——产品补显式标注层）。**模式选择建议**（T-c08 落定并回写 §8.12）：US-CLI-76 判据要求「会话工具面板出现知识库检索工具行」＋「检索失败显式化＋重试入口」——**agentic 模式**为契合形态（工具行=官方工具暴露面；失败可经工具结果显式化）；static 为每轮注入非判据要求 | 同上 |
| P-10d | dream 形态（T-a06 预核证 2026-11-23） | **成立**：ReMe 配置（`middleware/_longterm_memory/_reme/_config.py:149`）含双触发——`dream_cron`（backend=cron，默认 `0 23 * * *` 每日空闲窗口）与 `auto_dream`（backend=base，显式 job 供 deterministic/manual 执行，参数 date/hint/scan_days/max_units/topic_count/topic_diversity_days），同一 `_dream_steps` 管线（extract→integrate→finish，产物=durable digest 节点）。计划 `trigger_dream(source="manual"/"idle")` 直接映射：manual→触发 auto_dream job；idle→dream_cron 每日窗口判定。计费独立项经既有云端链（官方 job 执行走同消费链） | 同上 |
| P-10e | 官方打断端点（T-a07 预核证 2026-11-23） | **成立**：`POST /sessions/{session_id}/interrupt?agent_id=`（`app/_router/_session.py:436`）——202 受理、幂等（空闲会话=静默 no-op）、可打断运行中与 HITL 挂起轮；服务层 `ChatService.interrupt` 取消 chat-run 任务（Agent 收 CancelledError）。产品收尾（已产生 usage 结算 `finished_reason='interrupted'`、SSE 终态行、reply_id 幂等）为内核侧工作，官方透传面无阻塞 | 同上 |
| P-10f | 连接器 MCP 官方类型（T-b07 预核证 2026-11-23） | **成立**：`StdioMCPConfig`（`mcp/_config.py:9`：type/command/args/env/cwd）与 `HttpMCPConfig`（:44：type/url/headers/timeout）公开导出；构造参数 `default_mcps: list[MCPClient]`＋公开 `add_mcp(mcp_client, *, agent_id, session_id)`（`workspace/_local_workspace.py:686`，持久化）。凭证运行时注入面=env（stdio）/headers（http）——与「目录内零凭证、运行时从钥匙串取 key_ref」设计兼容 | 同上 |

## 3. 任务执行台账

| 任务 | 泳道 | commit | 测试结果 | 备注 |
|---|---|---|---|---|
| T01 | 统筹 | 6607c99 | guardrails 三项绿＋CloudSchemaIT 1/1（exit 0） | 登记回写 13 处＋ApiError 2 码；D-1/D-3 闭环 |
| Q-4 基建 | 统筹派发 | 58e95a3（wt/q4-vitest→main 并入） | client-check 扩段后全绿（typecheck＋vitest 1/1）＋guardrails 绿 | 依赖版本矩阵见 §2 |
| T-a01 | a | a02e044（wt/lane-a→main 并入） | test_spaces＋sentinel 43/43、kernel 全量 81/81、lint 8 文件零错 | spaces.py 379 行入台账；偏离点：a01-2 用 BEGIN EXCLUSIVE 真锁注入、a01-4 SQL 种行模拟切主（T-a03 补 API）；bind 挂接仅 POST /v1/sessions/{id}/bind |
| T-c01 | 云 | 6eb4062（wt/lane-cloud→main 并入） | PreferenceIT 3/3（wt 与 main 双处亲验 exit 0，库 uwork_it_cloud） | 延伸补登 PREFERENCE_INVALID/CAPABILITY_POLICY_DENIED＋空态 pref_version=0 语义（§3.11.1/§9.10）；策略判定=active 组织成员＋白名单非空（OQ-09 治理类例外口径） |
| 泳道 A（T-a02~a07） | a | ddbadda~01d21a7（→main ef28297） | kernel 112/112 连跑 3 绿＋client 8/8＋lint 零错 | spaces 四文件拆分（1,307）；BV-1 a03-5 真实 chat 执行组织主体；跨空间零命中红验；@ant-design/x 2.10.0 引入 |
| 泳道 D（T-d03~d09＋d01/d02/d04/d06 前端） | d | 10 提交（→main 289a20e） | vitest 70/70＋tsc 0 错＋smoke:kernel PASS＋paths-check | 冷启动本机中位 430ms；Q-6 真机类三项阻断登记；移交：T-d06 内核半边/Chat 尾部/倍率两挂接点 |
| 泳道 C（T-c02~c08＋P-1 拆分返工） | c | 8＋1 提交（→main 9a71b75） | kernel 154/154＋vitest 22/22＋lint 零错 | §9.3/§8.12 两处设计回写；拆分后全 ≤400 |
| 云端尾段（T-d03 IT＋T-c06） | 云 | eb685bb/0bcb371/0fc5c0b（→main 8286df7） | TrialConversionIT 5/5＋ModelIneffectivenessIT 5/5＋console 101/101 | 云表 48→49；诊断白名单无正文红线；8 个既有 IT 硬编码库名归因修复（d94ecec） |
| 泳道 B（T-b01~b09） | b | 10 提交（→main 4a21935＋收口 7dbc3c9） | kernel 173/173＋client 11/11 | EVIDENCE-11 双阶段撤销红验；BV-3/4/5 落；P-1 拆分 5 新文件全 ≤400；会话内测试数据事故披露（rmtree('/') 被 root 属主拦截零损害，产品面加防护） |
| T-a08 | 统筹（集成代理起＋统筹收） | 4390a85 | e2e-l1 全链 3/3（L1FirstHalfIT＋l1＋l1b） | 体验套餐→默认空间首轮→Σ流水=余额；billing_round.py 355 行入台账 |
| T-d06 | 统筹接管（代理异常终止后） | （本次提交） | test_e2e_l5_client 2/2＋e2e-l5 云端层绿 | 双层根因修复：billing 工厂未挂合成链（统筹一行修复）＋测试缺 provider_price 种子；billing_gate.py 217 行（勘误 2026-11-23：原登记 355 为笔误，2c16bfd 提交时实测 217；同提交 billing_round 355→313） |
| 跨泳道接线 | 统筹 | （本次提交） | client-check 22 文件/109 用例 | 偏好页倍率列/Chat 消耗尾部/BV-2 迁移入口 member 隐藏（main+preload+api 三桥） |
| Makefile 四门 | 统筹 | （本次提交） | e2e-l2 23＋l4 11＋l6 6＋l10 22 例全绿 | e2e-l2/l4/l6/l10 新门＋L1 扩全链；PersonalSubscriptionIT 时钟敏感硬化（既有缺陷归因修复） |
| T-c02 | c | 94fc2ac（wt/lane-c） | test_model_preference 23/23＋sentinel＋guardrails 绿；红验成立（1M 模型 200K 未钳位官方构造 buffer≥trigger 抛错→钳位后过） | model_preference.py 357＋preference_store.py 277 行入台账（P-1 单文件上限拆分：中间件/钳位 vs §3.11.1 缓存契约面）；§3.11.1 四组用例齐（断网编辑/重放中再编辑/多端覆盖/切账号隔离）＋60s 缓存；压缩产品事件（context_compacted/context_compaction_failed+CONTEXT_COMPRESSION_FAILED）经队列入流；偏离点：PUT 断网暂存为 PreferenceStore 组件面（stage_offline_write/replay_pending），proxy 拦截接线留统筹 |
| T-c03 | c | 51ecd8e（wt/lane-c） | test_capability_registry 10/10＋make client-check（typecheck＋vitest 13/13）＋guardrails 绿 | capability_registry.py 312 行＋Settings.tsx 342 行入台账；合并规则红绿例齐（sunset 覆盖 is_available、覆盖层独有模型未知态）；新增 §8.13 登记 GET /v1/models（先登记再实现）；偏离点：不可用三原因中两个商业原因在云端 DTO 现状（仅布尔）下合并展示「套餐不含或组织未授权」，细化待云端泳道；settings.* IPC 为可选域，preload/main 白名单接线待统筹 |
| T-c04 | c | a520ee0（wt/lane-c） | test_model_switch 5/5（真起内核：空闲 200/404 失败状态不变/锁持有 409/422 独立分支/缺 type 拒）＋guardrails 绿 | model_switch.py 183 行入台账；**§9.3 已回写 2.0.12 实证口径**（exclude_unset 部分更新＋四字段全量回传为产品约定安全超集，注明 2026-11-23 核证）；实现走官方机制（ASGI 同进程转发＋票据透传，零自研平行 PATCH） |
| T-c05 | c | 32fbc53（wt/lane-c） | test_model_guard 15/15（含 REQ-QUALITY-04 零正文扫描与假服务白名单断言）＋sentinel＋guardrails 绿 | model_guard.py 346 行入台账；红验成立（无防线空正文以普通 ReplyEndEvent 收尾）；单次重试用官方「吞没 ReplyEndEvent 强制再来一轮」机制；诊断上送形制同审计（Bearer＋device_id＋events[] 五字段白名单），服务端端点待 T-c06；偏离点：flush 时机挂 app.state.diagnostics_uploader（Bearer=UWORK_KERNEL_BEARER 主进程注入），周期触发接线留统筹 |
| T-c07 | c | 7a9cbb3（wt/lane-c） | test_kb_service 11/11（真 Qdrant path 单实例；解析零外发代理断言；跨账号隔离）＋client-check（Knowledge 6/6）＋guardrails 绿 | knowledge_base.py 114＋kb_service.py 396＋kb_import.py 257 行入台账（P-1 单文件上限拆分：建库/删除/检索路由 vs 导入管线状态机；嵌入工厂占位归 knowledge_base）；/v1/kb 端点面按 §8.13 落（含 KbError→HTTPException 形制同 spaces）；偏离点：文档/导入状态落每库 docs.json（engine.db 官方记录挂接待后续——本地未消费官方 hosted KB 面）；app 装配默认嵌入工厂占位报错（网关凭证接线后替换） |
| T-c08 | c | 0c291a7（wt/lane-c） | test_rag_hooks 9/9（工具行判据/跨库不串负例/rerank 三分支/重建后可检索）＋client-check（RetrievalFailureNotice 3/3）＋guardrails 绿 | rag_hooks.py 243 行入台账；**§8.12 已回写 agentic 模式落定**（P-10c/D-2 闭环，注明 2026-11-23 核证）；检索失败显式化双层（retrieval_failed 可重试/retrieval_fatal 停链）＋rerank_failed 标注；偏离点：会话挂库清单为内存态 SessionKbAttachments（挂库端点/界面接线留统筹）；Chat 页消费待泳道 a 并回（前端失败提示位以独立组件 RetrievalFailureNotice＋测试承载） |

## 4. 内核预算台账（估算→实测；随任务收口回填）

| 泳道 | 模块 | 估算 | 实测 |
|---|---|---|---|
| a | spaces 四文件 | ≈300 | 1,307（T-a01/a02/a05） |
| a | space_policy/memory_registry/dream/interrupt | ≈340 | 343/102/235/146 |
| b | installer_core/guard/api/links/recover＋custom（2）＋connector_directory＋capability_assembly＋expert（2）＋migration_import | ≈1,460 | 3,640（勘误 2026-11-23：原小计 3,638 为求和笔误） |
| c | model_preference＋preference_store（P-1 拆分） | ≈120 | 357＋277（T-c02） |
| c | capability_registry | ≈80 | 312（T-c03） |
| c | model_switch（计划外列：T-c04 产品端点） | — | 183（T-c04） |
| c | model_guard | ≈120 | 346（T-c05） |
| c | knowledge_base＋kb_service＋kb_import（P-1 拆分） | ≈280 | 114＋396＋257＝767（T-c07，kb_service 含 /v1/kb 路由面） |
| c | rag_hooks | ≈100 | 243（T-c08） |
| 统筹 | billing_round＋billing_gate（计划外新增；勘误补登 2026-11-23，T-z 时漏登） | — | 313＋217＝530（T-a08/T-d06） |
| — | **合计（产品层基线 509＋新增 9,031；勘误 2026-11-23：原 9,003/8,494 漏计 billing 530 与 db.py 增量 7，另基线 app.py 扩写 236 已含、identity/device/proxy 零变化）** | **≈3,309/3,500** | **9,540——超限，R-1 处置：计划 §7 登记待裁；单文件全 ≤400 达标** |

> 泳道 c 前端新增（不计内核台账）：Settings.tsx 342＋Knowledge.tsx 238＋RetrievalFailureNotice.tsx 50（组件测试另计）。

## 5. 待裁与阻断清单（T-z 定稿）

**待裁（1 项）**：

| # | 事项 | 现状与建议 |
|---|---|---|
| TC-1 | **内核预算超限**：产品层实测 **9,540 行 vs 总上限 3,500**（基线 509＋新增 9,031；勘误 2026-11-23 见 §4 注；单文件全 ≤400 达标） | **已裁定收口（2026-11-23 用户裁定选项 B）**：上限上调 9,600（架构 §9/A-3/ADR-004 同步）＋GUARDRAIL-16 脚本化门禁（scripts/guardrails/kernel_budget.py）＋瘦身轮落地（错误基类八域收敛/连接样板 tx_db·connect_db/错误映射 error_to_http 统一/视图与构造器收敛/DIAG 残留与 app.py 双注册清除，9,540→9,449；280/280＋mypy＋ruff 全绿）；裁定支撑=audit-kernel-budget-2026-11.md |

**阻断（Q-6 真机类＋阶段 4 沿用，移交阶段 6 发布工程）**：

| # | 项 | 本机已覆盖 | 阻断部分 |
|---|---|---|---|
| BL-1 | US-CLI-56 真机安装/更新链 | Fake 更新源全链（提示/验签拒/确认安装/断网跳过/§1.7 数据根不动/双回滚位）8 用例 | 代码签名/公证/真实更新服务无授权环境 |
| BL-2 | US-CLI-50 Windows 双端 | paths-check 双端常量一致性＋可访问性静态检查 | Windows 真机交互用例（本机 darwin/arm64） |
| BL-3 | US-CLI-51 冷启动真机分布 | 本机实测中位 **430ms**（≤3s 内；3 次采样 1138/430/314ms） | Windows/低配真机分布 |
| BL-4 | 真实支付渠道联调（阶段 4 沿用） | Fake 渠道 IT 全量（下单/回调/幂等/冲突处置） | 商户号/沙箱密钥未注入 |

**已定性并解决（留痕）**：
- GatewayRecoveryIT 2 例超时——归因修正：泳道隔离 URL 缺 `forceConnectionTimeZoneToSession=true`（非时钟非代码）；对照实验 4/4 绿；此后 IT 运行统一带 force 参数完整泳道 URL。
- 会话事件披露：d2b20b0 因 `git add -A` 意外纳入用户侧待批准文件 `docs/plans/ops-console-dual-entrance-2026-11.md`（非阶段 5 范围；未重写历史保留在库，以用户侧处置为准；此后本会话一律显式路径 add）。
- 会话内测试数据事故（泳道 b）：`rmtree('/')` 被 root 属主拦截实测零损害；产品面加数据根 tmp/ 包含防护＋测试数据修正。

## 6. 阶段 4 补验项（BV-1~5，全部通过）

| # | 挂载任务 | 证据 | 结论 |
|---|---|---|---|
| BV-1 | T-a03（a03-5） | test_spaces.py::test_a03_5_bv1_org_space_local_folder_execution——组织空间绑定本机文件夹→真实 chat 执行→主体=(organization, org_id)（resolveSubject 口径） | ✅ |
| BV-2 | T-a05＋统筹接线 | 内核半边：test_a05_3（member 拒 SPACE_MIGRATE_FORBIDDEN/admin 可迁/云元数据零本地写）；组件半边：Workspace.test（member 入口隐藏/admin 可见） | ✅ |
| BV-3 | T-b06 | test_bv3_policy_outside_enable_rejects_all_methods[6 组合]＋endpoint 直调——绕过界面直调内核六方式全 403 零落盘 | ✅ |
| BV-4 | T-b04 | test_bv4_policy_outside_enable_rejected_at_kernel——白名单外启用内核层拒且未触达云端写 | ✅ |
| BV-5 | T-b03 | Capabilities.test「组织未授权置灰＋安装禁用并说明」（数据源 /me/organization.allowed_capability_ids） | ✅ |

**P-7 回写**：US-ENT-01/09 补验判据通过，随本报告定稿回写总纲阶段 4 验收门注记。

## 7. 43＋1 条逐条 GWT 核对表（回指编号不复制判据；判据真源=client.md §各节/platform.md §3.6）

**泳道 a · 会话与工作空间（11/11）**

| 故事 | 承载 | 验证载体 | 结果 |
|---|---|---|---|
| US-CLI-11 | T-a01/a02 | test_spaces（上限/重名/默认空间三负例＋首红）＋Workspace.test | ✅ |
| US-CLI-12 | T-a03 | a03-1~2（数据根/记忆根红线首红＋归一判重） | ✅ |
| US-CLI-13 | T-a03 | a03-3（首绑默认主/并发唯一索引） | ✅ |
| US-CLI-14 | T-a04 | test_space_policy 八样本逐条（3~5 官方直放→deny 红验；7/8 维持 R-1/R-2 登记）＋bypass 403 | ✅ |
| US-CLI-15 | T-a03 | a03-4（占用列会话拒 SPACE_FOLDER_IN_USE/文件保留） | ✅ |
| US-CLI-16 | T-a02 | Workspace.test 两组分组/空态/收起；D-09 按会话默认空间 | ✅ |
| US-CLI-17 | T-a05 | 迁移 4 用例（在途 409/同事务/驱逐/审计） | ✅ |
| US-CLI-18 | T-a05 | 跨空间检索零命中红验＋物理隔离负例 | ✅ |
| US-CLI-20 | T-a04 | AGENTS.md 三态（注入/下轮生效/写改硬拒） | ✅ |
| US-CLI-21 | T-a06 | test_dream（双形态/删后 reindex 先行）＋记忆面板零路径暴露断言 | ✅ |
| US-CLI-53 | T-a07 | test_interrupt（interrupted 结算收尾/竞态幂等/新轮可发）＋Chat.test 终态行 | ✅ |

**泳道 b · 能力安装与专家（11/11）**

| 故事 | 承载 | 验证载体 | 结果 |
|---|---|---|---|
| US-CLI-35 | T-b03 | Capabilities.test（三 Tab/四要素/五徽标/BV-5 置灰） | ✅ |
| US-CLI-36 | T-b01/b03 | test_installer_core（状态机/三防红验/中断恢复） | ✅ |
| US-CLI-37 | T-b04 | test_capability_assembly（下一轮生效＋EVIDENCE-11 双阶段撤销红验） | ✅ |
| US-CLI-38 | T-b01 | update 用例（先装新版切流量/失败回退/同版本拒） | ✅ |
| US-CLI-39 | T-b04 | CAPABILITY_NOT_INSTALLED 整轮拒绝不回退云端代理 | ✅ |
| US-CLI-40 | T-b06 | 三类×三方式矩阵＋未确认不落盘红验＋BV-3 | ✅ |
| US-CLI-41 | T-b02 | SCENARIO-01~07 逐条＋链接三不变量自检＋compat 负例 | ✅ |
| US-CLI-30 | T-b08 | test_expert_sync（schema+绑定/补装/授权三态） | ✅ |
| US-CLI-31 | T-b08 | 越权拒绝审计可见＋CONNECTOR_AUTHORIZATION_MISSING＋徽标 | ✅ |
| US-CLI-32 | T-b08 | 人设全数据根扫描零命中红验＋EXPERT_SYNC_FAILED 不降级＋304 分支 | ✅ |
| US-CLI-48 | T-b09 | test_migration_import（只读源/origin=migration/重装清单/范围红线负例） | ✅ |

**泳道 c · 模型偏好与知识库（10＋US-PLT-17）**

| 故事 | 承载 | 验证载体 | 结果 |
|---|---|---|---|
| US-CLI-22 | T-c03 | test_capability_registry（官方卡基线＋覆盖合并）＋Settings.test | ✅ |
| US-CLI-23 | T-c01/c03 | PreferenceIT（后写胜出/空态/隔离）＋断网「缓存于 <时间>」 | ✅ |
| US-CLI-24 | T-c03 | 四控件联动/预算档「高 · 16K」/非法组合不可提交 | ✅ |
| US-CLI-25 | T-c02 | test_model_preference（每轮应用/在途不中断/≤1 轮生效快照断言） | ✅ |
| US-CLI-26 | T-c03 | 三态能力（置灰/锁定/预算档）＋白名单经网关 PoC 门禁（既有） | ✅ |
| US-CLI-27 | T-c02 | 钳位公式用例＋压缩失败 CONTEXT_COMPRESSION_FAILED 不静默截断＋context_compacted | ✅ |
| US-CLI-28 | T-c05 | test_model_guard 四防线正负例＋分型三分支＋诊断无正文扫描 | ✅ |
| US-CLI-29 | T-c04 | test_model_switch（409 待应用/422 分支/失败状态不变；§9.3 已按 2.0.12 实证回写） | ✅ |
| US-CLI-75 | T-c07 | test_kb_service（建库锁模型/状态机失败显式/级联/跨账号隔离/解析零外发） | ✅ |
| US-CLI-76 | T-c08 | test_rag_hooks（工具行/失败显式重试/跨库不串/rerank 三分支/重建）＋§8.12 D-2 回写 | ✅ |
| US-PLT-17 | T-c06 | ModelIneffectivenessIT（聚合/分型/零正文红线）＋console 聚合页 101/101 | ✅ |

**泳道 d · 计费个人面与体验（11/11）**

| 故事 | 承载 | 验证载体 | 结果 |
|---|---|---|---|
| US-CLI-42 | T-d01 | PersonalOrderIT（受理/回调/幂等/游客拒/购前告知数据面）＋PlansPurchase.test | ✅ |
| US-CLI-43 | T-d04 | LedgerTable.test（estimated/final/类型四分/尾差单列/取整不改账本）＋Chat 消耗尾部接线 | ✅ |
| US-CLI-44 | T-d03 | TrialConversionIT（重复阻断/转正式/回看不删）＋Billing.test 批次卡 | ✅ |
| US-CLI-45 | T-d05 | ModelRatio.test 三处同源同值/折叠/未知/公告＋精算器 | ✅ |
| US-CLI-46 | T-d06 | test_e2e_l5_client（三层内核拒/在途耗尽优雅收尾/充值新轮）＋CreditGuard.test＋e2e-l5 云端层 | ✅ |
| US-CLI-73 | T-d02 | PersonalSubscriptionIT（升级折算/无降级入口/past_due→canceled/批次独立）＋MySubscription.test | ✅ |
| US-CLI-49 | T-d09 | OfflineBanner/断网暂存标注未同步 | ✅ |
| US-CLI-50 | T-d09 | paths-check＋a11y 走查＋对比度矩阵（Windows 真机 BL-2 阻断） | ✅（阻断部分见 §5） |
| US-CLI-51 | T-d09 | 冷启动计时脚本（本机中位 430ms；真机分布 BL-3 阻断） | ✅（阻断部分见 §5） |
| US-CLI-56 | T-d08 | Fake 更新源 8 用例（验签拒首红/回滚位/§1.7 断言）；真机链 BL-1 阻断 | ✅（阻断部分见 §5） |
| US-CLI-70 | T-d07 | settings.test（三选一即时生效/token 单源/负例无壁纸 CSS）＋对比度 ≥4.5 | ✅ |

**核对结论：43＋1 全闭合**（US-CLI-50/51/56 判据中「本机可真实运行部分」全过，真机类按 Q-6 记阻断不冒称）；补验 BV-1~5 全过（单列不计入 43＋1）。

## 8. 完成判据终核（T-z，2026-11-23）

| 判据 | 结果 |
|---|---|
| `make check` 退出码 0 | ✅（guardrails/paths/kernel 280/lint 36 文件/client 109/console 101/cloud 全量） |
| `make e2e-l1/l2/l4/l5/l6/l10` 全绿 | ✅（l1=3 例全链含 l1b；l2=23；l4=11；l5 云端层；l6=6；l10=22） |
| console 三件套 | ✅（typecheck＋101 用例＋build exit 0，产物未入库） |
| `make client-check` | ✅（22 文件/109 用例） |
| smoke:kernel / smoke:identity | ✅（agentscope=2.0.12 / T03 驱动器 SMOKE_PASS） |
| 工作树干净、全部提交、未 push | ✅（定稿提交后核验） |
| 计划复选框全勾、台账实测列齐 | ✅（本报告 §4＋计划 §7；TC-1 待裁如实标注） |
| 预算总核算 | ✅ TC-1 已裁定收口（2026-11-23 选项 B：上限 9,600＋GUARDRAIL-16 脚本门禁＋瘦身轮 9,540→9,449，见计划 §7/§10 注记） |
