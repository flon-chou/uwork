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
| b | installer_core/guard/api/links/recover＋custom（2）＋connector_directory＋capability_assembly＋expert（2）＋migration_import | ≈1,460 | 3,638 |
| c | model_preference＋preference_store（P-1 拆分） | ≈120 | 357＋277（T-c02） |
| c | capability_registry | ≈80 | 312（T-c03） |
| c | model_switch（计划外列：T-c04 产品端点） | — | 183（T-c04） |
| c | model_guard | ≈120 | 346（T-c05） |
| c | knowledge_base＋kb_service＋kb_import（P-1 拆分） | ≈280 | 114＋396＋257＝767（T-c07，kb_service 含 /v1/kb 路由面） |
| c | rag_hooks | ≈100 | 243（T-c08） |
| — | **合计（产品层基线 509＋新增 8,494）** | **≈3,309/3,500** | **9,003——超限，R-1 处置：计划 §7 登记待裁；单文件全 ≤400 达标** |

> 泳道 c 前端新增（不计内核台账）：Settings.tsx 342＋Knowledge.tsx 238＋RetrievalFailureNotice.tsx 50（组件测试另计）。

## 5. 待裁与阻断清单（随发现登记）

- **已定性并解决（2026-11-23）**：GatewayRecoveryIT 2 例超时（云端泳道全量回归报告为「时钟偏差 +16h」——**归因修正**：非时钟、非代码，是泳道隔离 URL 缺 `forceConnectionTimeZoneToSession=true` 致会话时区不一致；对照实验 4/4 全绿）。**处置**：统筹曾试改主类/pom 钉 UTC 未生效已完全回退（零代码变更）；**此后所有 IT 运行统一用完整泳道 URL**：`SPRING_DATASOURCE_URL="jdbc:mysql://127.0.0.1:3306/<泳道库>?connectionTimeZone=UTC&forceConnectionTimeZoneToSession=true"`（该参数组合为 test 配置既有形态，phase-4 绿基线同款）。
- **会话事件披露**：d2b20b0（波次 1 收口提交）因 `git add -A` 意外纳入用户侧未提交文件 `docs/plans/ops-console-dual-entrance-2026-11.md`（2026-11-23 用户拍板的运营端双入口整改计划，状态=待批准，非阶段 5 范围）。为不重写已建提交保留在库；该文件内容未由本会话审定，后续以用户侧处置为准。此后本会话一律显式路径 add。

## 6. 阶段 4 补验项（BV-1~5）

| # | 挂载任务 | 状态 |
|---|---|---|
| BV-1 | T-a03（a03-5） | 待执行 |
| BV-2 | T-a05 | 待执行 |
| BV-3 | T-b06 | 待执行 |
| BV-4 | T-b04 | 待执行 |
| BV-5 | T-b03 | 待执行 |
