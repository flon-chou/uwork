# UWork 内核 AgentScope 2.0.12 升级与官方能力复用调研报告（2026-11）

> 元信息：日期=2026-11-18｜类型=调研报告（证据级）→ **已采纳并落基线**｜钉版切换（2.0.11 → 2.0.12）与 §5 机会矩阵中四组官方新面的采纳均已按用户裁定（D-1/D-2/D-3/D-5/D-6）写入基线，裁定结果见 §6，落点见 §7。
> 调研触发：用户告知 AgentScope 最新内核版本为 2.0.12，要求升级文档并调研分析新特性；用户补充分析目的=**尽量少自研、合理利用官方已有能力**。
> 调研方法（四路，均证据级）：① PyPI 包元数据（各版本上传时间、`requires_dist`、`requires_python`、`license_expression`）；② GitHub 官方 release `v2.0.12`（`v2.0.11...v2.0.12`，162 条 PR 条目）；③ **两版 sdist 全树源码级比对**（502 vs 530 个 `.py`；公开导出符号集合差；路由、`create_app` 形参、alembic 迁移链、中间件与适配器实现逐点定位）；④ 官方文档站 `docs.agentscope.io/en/versions/2.0.12/**` 页面与 API reference 核证。
> 证据纪律：源码级=两版 sdist 内 `文件:行号`，本轮均已双版对照；官方级=文档 URL；仅取 release note 文字而未落到代码的条目一律标注。行号属本次核证时点（2026-11-18）的 PyPI sdist，**不得当作 2.0.9/2.0.11 旧取证行号的替代品**。

---

## 1. 结论速览

| # | 问题 | 结论 | 证据等级 |
|---|---|---|---|
| C-1 | 2.0.12 是不是可以安全钉的新基线 | **是，兼容面良好**。发布 2026-11-16（2.0.11 为 10-27，间隔 20 天）；`requires_python>=3.11` 与 Apache-2.0 均未变；源码文件 502→530，**新增 28、删除 0**；公开导出符号 **+62 / −1**；`create_app` 形参**只新增 1 个可选参数**；HTTP 路由**删除 1 条（本就是 deprecated 的）、新增 18 条**；SQL 迁移链 +1 档 | 源码级 |
| C-2 | 基础 30 项哨兵在 2.0.12 还成立吗 | **符号级全部命中**（含 `create_app`/`ContextConfig`/`Offloader`/`LocalWorkspaceManager`+`skill_paths`/`default_mcps`/`PermissionEngine`/`TeamRecord`·`TeamMember`·`TeamPipeline`/`ReMeMiddleware`/`SchedulerManager`/`KnowledgeBase`·`RAGMiddleware`·`QdrantStore`/`AsyncSQLAlchemyStorage`·`InMemoryMessageBus`/`TracingMiddleware`/`ModelCallEndEvent`·`ThinkingBlock`/`ResourceAccessPolicyBase`/`SubAgentTemplate`）。`get_current_user_id` 从来不是包导出面，实现位置 `app/deps.py:35`（两版同）。**这只证明「符号在」，不证明「桌面可运行」**——architecture §8 的行为验证一项都没被本轮替代 | 源码级（符号面） |
| C-3 | 唯一的公开面删除是什么，打到我们了吗 | `POST /workspace/skill`（按服务器路径导入技能）+ `AddSkillRequest` 删除。**该端点在 2.0.11 已标 `deprecated=True`**，官方理由：路径在服务端解析，只对单机部署有意义；替代=`POST /skill/upload`（发目录）或 `POST /skill/from-library`（装用户已有）。**对本项目无实质冲击**——我们的技能入口是自研 zip 安装器 + `skill_paths` 固定目录（软件设计 §3.2.1/§3.3.1），从不经过该端点；仍需保留的是 `GET/DELETE /workspace/skill` 与 upload/library 两条装配口 | 源码级 |
| C-4 | 对我们最有价值的官方修复 | **厂商思考参数误发被官方根治**：`thinking_enable` 由各适配器 `bool=False`（意味着未配置也一定下发 `enable_thinking=false`）改为 **`bool \| None = None`（未配置即不下发，交回厂商默认）**，覆盖 DashScope/DeepSeek/Moonshot/Gemini/Ollama 并在 UI 侧统一。这正是 HAZARD-03 与 §6.7 参数保真回归要防的事故 | 源码级 |
| C-5 | 有两处要重测的行为反转 | ① **ReMe `dream` 管线删掉 `dream_topics_step`**（原 `topic_count=3`/`topic_diversity_days=7` 两步参数），digest 目标从「digest 节点 + 兴趣主题」收敛为「仅 digest 节点」（`_reme/_config.py:157` 描述已去掉 interest topics）；**注意 `topic_count`/`topic_diversity_days` 仍留在 `auto_dream` 参数 schema（`:165-169`），已成不被管线消费的死参**——不得据 schema 判断官方仍支持兴趣主题。`auto_dream` 与 `dream_cron` 仍在，R-D（空闲自动 + 手动按钮）裁定不受影响。② ReMe 自身内部模型调用把 `thinking_enable` 从 `False` 改成 `None`（源码注释写明是为保持三态前的兜底语义）——**但经第二轮取证，该默认值只作用于「未注入 `chat_model`」的 env-backed 兜底路径**：`reme/components/as_llm/__init__.py:101-113` 的 `initialize_model()` 在 `self._model is not None` 时直接返回，不消费 config 的 `parameters`。我方按官方公开字段 `ReMeMiddleware.Parameters.chat_model` 注入网关模型实例（`_reme/_middleware.py:281-286`），**因此这条变更不打到我们**；记忆链的思考档位完全由我方注入实例决定 | 源码级（双包：agentscope sdist + reme-ai 0.4.2.3 sdist） |
| C-6 | 新特性里能直接减少自研的是哪几组 | **四组有替代价值**：客户端声明外部工具（含官方内置 `AskUser`）、服务端可编辑聊天队列 + Steering、后台任务只读观测端点、知识库逐个失败隔离。另有一组是**把原本可能要 monkeypatch 的东西参数化了**（`create_app(tool_offload_timeout_secs=…)`）。详见 §5 机会矩阵 | 源码级 |
| C-7 | 新特性里不减少自研、只解锁新产品面的 | ASR（REST + WebSocket 实时转写）、voice profile CRUD + TTS 音色克隆（DashScope/OpenAI）+ MiniMax TTS + Gemini TTS、OpenAI Realtime Live（`turn_based`/`full_duplex` 两模式、与 chat agent 互相委派）。这些当前都不在设计正文里；其中**语音输入的官方成本已降到接近零，直接推翻 R9「维持不补」的原动因** | 源码级+官方 |
| C-8 | 自动任务、身份桥、连接器目录适配要不要跟着改 | **不要**。官方 `background_task_router` 是**只读观测**端点（docstring 原文：read-only endpoints for task observability），不含 missed 对账、水位、空间执行锁、幂等补跑——SELFBUILD-10 原样保留。身份面仍是 `x-user-id` 头（官方 API reference 自述 "will be replaced by JWT auth"），SELFBUILD-09 保留。`default_mcps`/`skill_paths` 仍是实例/路径列表，未见目录扫描机制，SELFBUILD-06 保留 | 源码级 |
| C-9 | 依赖与分发的连带成本 | 核心依赖新增 `referencing`；`dashscope` 由无约束收紧为 `>=1.20.0`；`google-genai>=3.3.0`；`websockets` extra 由 `>=13` 升到 `>=14`。wheel 1.41MB → 1.57MB。政务离线栈需要按新约束重新核包与镜像（architecture §12「私有部署」项） | 源码级 |

---

## 2. 版本事实

| 项 | 2.0.11 | 2.0.12 | 证据 |
|---|---|---|---|
| 发布 | 2026-10-27T02:54Z | 2026-11-16T07:01Z | PyPI 各文件 `upload_time` |
| `requires_python` | >=3.11 | >=3.11 | PyPI 包元数据 |
| 许可 | Apache-2.0 | Apache-2.0 | `license_expression` |
| wheel 体积 | 1,410,855 B | 1,570,820 B | PyPI 文件清单 |
| `src/**/*.py` 文件数 | 502 | 530 | sdist 计数 |
| 公开导出符号 | — | +62 / −1 | 各 `__init__` 的 `__all__`/导入/定义集合并 |
| release PR 条目 | — | 162 条（`v2.0.11...v2.0.12`） | GitHub release `v2.0.12` |

按 PR 前缀分布（release note 计数）：`fix` 118、`feat` 28、`test` 4、`refactor` 1、`chore` 2、`docs` 1；`fix` 集中在 `tool`(15)、`app`(13)、`rag`(13)、`embedding`(12)、`workspace`(8)、`formatter`(8)、`model`(7)、`middleware`(7)。

---

## 3. 兼容性核证

### 3.1 HTTP 面

删除 1 条：

| 方法/路径 | 处置 | 官方理由（源码 docstring 原文） |
|---|---|---|
| `POST /workspace/skill` | 2.0.12 移除（2.0.11 已 `deprecated=True`） | "the path is resolved on the server, which only means anything for a single-host deployment. Use `POST /skill/upload` … or `POST /skill/from-library`" |

新增 18 条，按子系统：

| 子系统 | 端点 | 源码落点 |
|---|---|---|
| 聊天队列与 Steering | `GET /chat/queue`、`PATCH /chat/queue/{item_id}`、`DELETE /chat/queue/{item_id}`、`PATCH /chat/queue/order`、`POST /chat/queue/{item_id}/steer` | `app/_router/_chat.py`；队列持久化 `app/_manager/_chat_input_queue.py`、总线载荷 `app/_chat_input_store.py` |
| ASR | `GET /asr-model/`、`POST /asr/transcriptions`、`POST /asr/realtime/token`、`WS /asr/realtime` | `app/_router/_asr.py:58/91/181/235`；模型 `asr/_dashscope/*` |
| 音色档案 | `GET /`、`POST /`、`POST /clone`、`POST /openai-consent`、`GET /available-engines`、`GET/PATCH/DELETE /{profile_id}` | `app/_router/_voice_profile.py`；记录 `app/storage/_model/_voice_profile.py` |
| 后台任务 | 列表 + 单任务查询（**只读**） | `app/_router/_background_task.py:20/59` |

### 3.2 装配面（`create_app`）

2.0.12 完整形参列表在 `app/_app.py:117-142`；与 2.0.11 逐行比对，**唯一新增**：

```
tool_offload_timeout_secs: float | None = 10.0
```

透传到 `ChatService`（`app/_service/_chat.py:177/255/1118-1125`）与 `app.state`。**意义**：工具卸载超时从「要么吃默认、要么碰官方内部」变成公开配置位，与 GUARDRAIL-17（禁 monkeypatch）不再冲突。

### 3.3 持久化与依赖

- SQL 迁移链新增 `app/storage/_sql/_alembic/versions/0005_voice_profiles.py`（此前为 0001~0004）。**初始化脚本与发布后迁移链各加一档**，MySQL/SQLite 双端需按 GUARDRAIL-10 在真实空库重跑。
- 官方自管表由 13 张增至 **14 张**（`app/storage/_sql/_tables.py` 新增 `voice_profiles`；其余 `agents`/`channels`/`credentials`/`knowledge_bases`/`knowledge_documents`/`mcps`/`messages`/`schedules`/`sessions`/`skills`/`sop_runs`/`sops`/`teams` 未变）。表名与 `business_`/`system_` 前缀无冲突，A-6 豁免边界不变，但软件设计 §2.8 的「13 张」计数与 architecture 相关表述需按钉版重数。
- `referencing` 进核心依赖；`dashscope>=1.20.0`、`google-genai>=3.3.0`、`websockets>=14`（realtime extra）为版本收紧。
- `reme-ai>=0.4.0.6`、`mem0ai>=2.0.0` 约束未变——记忆链换代风险来自 agentscope 侧的 dream 组合变更，不是 ReMe 包升级。

---

## 4. 变更分级

### 4.1 破坏性（1 项）

`POST /workspace/skill` 删除，见 §3.1。影响面：architecture OFFICIAL-14 的「官方工作区装载/移除接口」措辞已限定为 upload / from-library / remove 三条（本轮已改）；OFFICIAL-15（`skill_paths`/`default_mcps` 装配）**不受影响**，两参数在 `app/workspace_manager/_local_workspace_manager.py` 仍在。

### 4.2 行为变更（需重测，6 项）

| # | 变更 | 源码证据（双版对照） | 打到我们的哪条 |
|---|---|---|---|
| B-1 | 思考开关三态化：`thinking_enable: bool=False` → `bool \| None=None`，未配置不下发 | `model/_dashscope/_model.py:53→58`；下发判定 `:287-291`；PR #3398/#3192/#3510/#3521/#3523/#3557 | **利好** HAZARD-03、US-CLI-22~29 参数保真、PoC-1 判据集；**但**我方若曾靠「不填即关思考」的隐含语义，现在变成「不填即跟厂商默认」，必须显式传值 |
| B-2 | ReMe dream 管线删 `dream_topics_step`（`topic_count`/`topic_diversity_days` 两步参数不再消费，仅残留在 `auto_dream` 参数 schema）；digest 描述去掉 interest topics | `middleware/_longterm_memory/_reme/_config.py:63-68`（2.0.11 有、2.0.12 删）、`:157` 描述、`:165-169` 残留死参 | 自进化报告 S-1/§6.1 与 US-CLI-75/76 的「digest/procedure 可读可删」仍成立；**已核我方需求与设计正文从未承诺「兴趣主题」展示，故基线无需改判**；只有将来要开该能力才需自研或提上游 |
| B-3 | ReMe 内部模型调用 `thinking_enable` 由 `False` 改 `None`（注释：保持三态前兜底语义） | `_reme/_config.py:285-290`（2.0.11→2.0.12 diff）；**消费路径已核**：`reme-ai 0.4.2.3` 的 `components/as_llm/__init__.py:101-113` 仅在未注入 model 时用该 `parameters` 构造 provider，注入即跳过；注入点 `agentscope .../_reme/_middleware.py:281-286` 用公开字段 `Parameters.chat_model` | **更正首轮判断：不打到我们**——我方记忆链始终注入网关模型实例，思考档位由注入实例决定。已裁定（2026-11-18）=注入实例显式钉 `thinking_enable=False` 并纳入参数保真断言（见 §6 D-5、软件设计 §9.1/§9.9） |
| B-4 | 会话 PATCH 无法表示时新增 **422**（原只有 409 在途冲突） | `app/_router/_session.py:594-600`（422）与 `:527`（409 仍在）；PR #2745 | EVIDENCE-02 与软件设计 §5.7「在途 PATCH 409、下一轮生效」语义**不变**，但客户端要新增 422 分支，别把校验失败当冲突重试 |
| B-5 | 工具权限判定收紧：Bash 复合命令按**每个子命令**匹配规则；`ACCEPT_EDITS` 自动放行要求**每个**子命令都是文件命令 | PR #3513/#3519 | 强化 ADR-006/HAZARD-21；我方「deny/ask 收窄并如实披露」的文案口径可以更新为更可信，但仍不声称进程沙箱 |
| B-6 | HITL 恢复期间完成的轮次计入 `max_iters`；预算提示按回复边界归位并只回收自己注入的 hint | PR #3645；`middleware/_budget.py:28-45`（`_retire_budget_hints`） | §10 自动任务的轮次/预算语义、SELFBUILD-02「停止信号与轮次归因」实测口径需按新行为重写断言 |

另有 4 项局部修复（半破坏，标登记即可）：`ReMeMiddleware.Parameters.top_k` 加 `ge=1`（`_reme/_middleware.py:174` 区段）；`RAGMiddleware` 多库检索改为逐个隔离（`middleware/_rag.py` 的 `_search_one`/`failures` 逻辑，PR #3976）；Qdrant 检索按集合实际度量归一方向（`rag/_vdb/_qdrant.py:327-346`，让 `score` 恒为越大越好，PR #3958）；Redis 记录值与 TTL 改单命令写入（PR #3806）。

### 4.3 新增能力（8 组，62 个新公开符号）

| 组 | 官方落点 | 关键契约 |
|---|---|---|
| N-1 Steering | `middleware/_steering.py:25 SteeringMiddleware`、`_steering_queue.py:22 SteeringInput`、`app/middleware/_steering_middleware.py` | 在推理边界注入，**不打断在跑的模型/工具调用**；回执四态 `pending/injected/unconsumed/failed`；SDK 侧队列属单事件循环、**不持久**；`injected` 只表示进入上下文，不表示模型遵循 |
| N-2 聊天队列 | `app/_router/_chat.py` 5 端点 + `ChatQueueItem.state ∈ {queued, steering, failed}` | 普通消息 `POST /chat` 返回 `queued` + `queue_item_id`，服务侧 FIFO；已启动项改/删返回 409；队列忙 503 |
| N-3 客户端声明外部工具 | `app/_client_external_tool.py`；`ChatRequest.client_external_tools`（`_schema/_chat.py:46`，≤16 项、去重校验） | 名称强制 `^client__[A-Za-z0-9_-]+$`；`is_external_tool=True`；**`read_only` → ALLOW，否则 ASK**；结果经 `ExternalExecutionResultEvent` 回填；内置客户端工具名当前只有 `Literal["AskUser"]`（`:30`） |
| N-4 后台任务观测 | `app/_router/_background_task.py:20/59` | 只读；WebUI 侧新增后台工具状态与执行时长展示（PR #3883）；卸载占位符带结构化元数据（PR #3853） |
| N-5 ASR | `asr/_dashscope/*`、`app/_router/_asr.py` | 非实时转写 + 实时 WebSocket + token 端点；新增 `DashScopeASRModel`/`DashScopeRealtimeASRModel`；浏览器侧语音输入（PR #3298） |
| N-6 音色与克隆 | `app/_router/_voice_profile.py`、`tts/_voice_cloning_client_base.py`、`tts/_openai/*`、`tts/_minimax/*`、alembic 0005 | voice profile CRUD + clone + openai-consent + available-engines；`MiniMaxTTSModel`；Gemini TTS 型号扩充 |
| N-7 Realtime Live | `realtime/_openai_live/_model.py`、`realtime/_base.py:21 InteractionMode`、`realtime/_events.py:25/31/39/129` | `turn_based`/`full_duplex` 两种时间线共享模式；与 chat agent 互相委派（`DelegationCreatedEvent`/`DelegatedResponseEvent`）；`SessionStarted/Closed/UsageEvent` 属**语音会话**事件，不是计费事件面 |
| N-8 内容拦截归一 | `model/_content_block.py`、`ContentBlockedError`/`ContentBlockedPhase` | **opt-in**（默认关闭）；分 `INPUT`/`OUTPUT` 阶段，把厂商内容审核失败归一为可判读错误 |

---

## 5. 「少自研」机会矩阵（本文主交付）

判定口径：**替代**=自研职责可整块删除；**降档**=自研只剩薄适配层；**不相关**=官方未覆盖该职责；**解锁**=官方新成本≈0 的能力，是否需要由产品裁定。

| 官方能力（2.0.12） | 对应现有条目 | 可替代程度 | 依据与约束 |
|---|---|---|---|
| 客户端声明外部工具 + `client__` 命名空间 + read_only→ALLOW/否则 ASK | SELFBUILD-06/07 相邻面：端侧本地工具与工具确认的产品化通道 | **替代（对「端侧执行工具」的 IPC 协议与权限判定自研）** | 官方每轮声明、≤16、结果走 `ExternalExecutionResultEvent`（N-3）。前提是客户端确实执行并回填；**read_only 声明必须如实**，否则 ADR-006 的禁 BYPASS 会被「客户端自称只读」绕过——这条要进实现前验证 |
| `AskUser` 内置客户端工具 | 「Agent 需要补充信息」的追问交互（当前设计正文**没有**该机制） | **解锁（零自研即可做澄清式追问）** | 官方只提供名字与外部执行回路，UI 呈现仍是我们的客户端工作；不新增 REQ 前不落基线 |
| 聊天队列（服务端可编辑 FIFO） | 若要做「运行中连续发送、待发可改/删/重排」——当前设计正文未规划 | **替代（原必自研的待发队列与顺序变更）** | N-2：状态机与 409/503 语义官方给全；我方只需渲染与错误分支 |
| Steering | US-CLI-53 只覆盖「打断」；「不打断当前工具、下一处推理边界注入」原需自研 | **替代** | N-1；注意 SDK 队列不持久，跨重启的待注入项不归官方 |
| 后台任务只读端点 | SELFBUILD-10 自动任务「执行中/排队」展示面 | **降档** | C-8：missed 对账、水位、`once_consumed_at`、空间锁全部保留自研；官方只给观测 |
| 多库检索逐个失败隔离（一库挂不影响他库上下文；全失败才抛首个错误） | SELFBUILD-11「知识库句柄与显式失败」；R-? 双源检索裁定（多库句柄 + 必配 rerank） | **降档** | `middleware/_rag.py` 隔离逻辑已给，但**部分失败只写日志名**，不给终端事件——「某库检索失败」的显式化仍是我方职责（A-5 失败显式不许包装成成功） |
| Qdrant 按集合度量归一分值方向 | 双源/多库合并排序的自研修正（若原计划自做符号归一） | **替代** | `rag/_vdb/_qdrant.py:327-346`。与「嵌入模型建库锁定」铁律同向：跨库合并前仍需保证 metric 一致，官方只修方向不修可比性 |
| `create_app(tool_offload_timeout_secs=…)` | OFFICIAL-06 卸载面原本可能需要的内部值覆盖 | **替代（消除一处潜在 monkeypatch 需求）** | §3.2；默认 10.0，`None` 为另一种取值，需在实现时确定产品侧是否暴露 |
| SKILL.md 统一按 `utf-8-sig` 读、frontmatter 校验下沉到官方共享安装器 | SELFBUILD-05/07 的技能包校验自研 | **降档** | `skill/_local_loader.py:63-66`、`workspace/_base.py:225`、`workspace/_local_workspace.py:364/659`。我方制品层 zip 三防（深路径/炸弹/符号链接）官方不做，必须保留 |
| ReMe 并发只启动一次（`_start_lock`） | 记忆链中间件并发启动的自研串行化保护（设计正文未登记） | **降档** | `_reme/_middleware.py:213-216/269-283`。属「我们不必再加一层锁」的确认项 |
| 预算提示按回复边界归位、只回收自己注入的 hint | SELFBUILD-02 消费/预算提示展示 | **降档** | `middleware/_budget.py:28-45`：持久上下文里的残留 hint 由官方 retire，我方展示层不必再猜边界 |
| ASR / 音色克隆 / Realtime Live | R9「语音转录输入：维持不补」（README §5）；音色与实时语音当前不在设计正文 | **解锁**（原「不补」的动因是自研成本，不是价值） | N-5/N-6/N-7。政务场景另有录音笔/访谈纪要类需求已被裁定不做，重开 R9 时须一并复核该裁定 |
| 身份仍为 `x-user-id` 头 | SELFBUILD-09 本地身份桥 | **不相关** | 官方 API reference 自述头是临时方案；我方覆盖依赖的写法不变 |
| `default_mcps`/`skill_paths` 仍为实例/路径列表 | SELFBUILD-06 连接器目录适配器 | **不相关** | `app/workspace_manager/_local_workspace_manager.py` 形参面；无新增目录扫描机制，适配器照旧 |

---

## 6. 裁定结果（2026-11-18 用户拍板）与遗留项

| 编号 | 议题 | 裁定 | 状态与落点 | 影响面 |
|---|---|---|---|---|
| D-1 | 端侧本地工具与「追问补信息」是否改走官方 `client_external_tools`/`AskUser`，并禁止自研 IPC | **采纳**：一条能力一个机制，官方通道优先；「`read_only` 声明须如实 + 不得借只读绕过确认」列为实现前红验 | 已落基线：ADR-018、OFFICIAL-29、软件设计 §3.16、US-CLI-79、README §5.7 R-R | SELFBUILD-06/07、ADR-006 |
| D-2 | 待发队列 + Steering 是否进产品面（对应新 US） | **采纳为 P1**：新增 US-CLI-80/81；「不打断在跑调用、下一推理边界注入」与「SDK 队列不持久、`injected` 不表示遵循」写死在 GWT，与 US-CLI-53 打断判据分列 | 已落基线：ADR-019、OFFICIAL-30、软件设计 §11.12、README §2.14/§5.7 R-S | requirements/client.md §3.12、architecture OFFICIAL-03/04 |
| D-3 | R9 语音输入是否重开 | **改判采纳**：口径限「录音转写」纳入 P1（US-CLI-82）；会议/访谈纪要与说话人分离仍为不做项（场景聚焦报告 v2 修正 ① 维持）；实时流式转写不进本轮验收 | 已落基线：ADR-020、OFFICIAL-31、软件设计 §11.13、README §5 表 R9 行改写、§5.7 R9′ | README §5.7、场景报告 §6.3 |
| D-4 | 是否新开「兴趣主题」类能力（官方 2.0.12 起不再承载） | **无需裁定（已核）**：我方需求与设计正文口径一直是 `digest/procedure`，从未承诺兴趣主题展示 → 无改判项，仅登记事实 | 已登记：软件设计 §8.7（dream 产物口径 2.0.12 复核）、自进化报告 §8.2；若将来要开须按自研或提上游立项，且不得把 `auto_dream` schema 里残留的 `topic_count`/`topic_diversity_days` 死参当作官方仍支持的证据 | 无基线变更 |
| D-5 | 记忆链内部模型调用的思考参数取态 | **已裁定（2026-11-18）：注入实例显式钉 `thinking_enable=False` + 纳入参数保真断言**，不把「厂商默认」当成本护栏。实现路径为构造记忆专用网关模型实例后经公开字段 `ReMeMiddleware.Parameters.chat_model` 注入，**零 monkeypatch** | 已落基线：ADR-021、软件设计 §9.1（取态）/§9.9（新增「ReMe 记忆链」行）/§9.10（两条判据）；README §5.7 R-T。生效性仍待一次真实 `auto_memory`/`dream` 请求体确认 | PoC-1 判据集、EVIDENCE-15 |
| D-6 | 哨兵是否从 30 项扩到覆盖 2.0.12 新端点（skill 只读/删除、队列 5 端点、客户端工具声明、后台任务只读、ASR、音色） | **采纳**：只覆盖「我方已采纳」项，未采纳不进哨兵；基础检查数随采纳数一并改写，不留旧数字 | 已落基线：architecture §8 扩至 **37 项**（30 基础 + 7 新增，逐项列名）、§12 采纳面/未采纳面分列；README §5.7 R-U | architecture §8、GUARDRAIL-18 |
| D-7 | 政务离线栈是否随 2.0.12 重打镜像与包清单（新增 `referencing`、三项约束收紧、alembic 0005） | 必做，属发布前动作而非选型变更 | **未落基线（发布前动作）**：architecture §12 私有部署行已列入待验证范围，镜像与包清单在实现期核 | architecture §12 |

---

## 7. 对既有文档的落点

**第一轮已改（升级取证轮，2026-11-18 已落盘）**：

| 文档 | 落点 |
|---|---|
| architecture.md | §3 复用起点、§7 取证说明（增 2.0.12 符号级复核与本报告链接）、OFFICIAL-14（限定为上传/移除接口并注明旧端点删除）、OFFICIAL-16（复合命令按子命令匹配）、§8 目标钉版与 30 项口径、HAZARD-03（三态思考）、§12 新增「2.0.12 新增官方面」待验证行并扩充私有部署行、ADR-002 |
| software-design.md | §2.8 官方表 13→14 并注明表计数属版本相关事实；§3.2.1 技能固定目录补 2.0.12 复核（`skill_paths`/`default_mcps` 仍在、`SKILL.md` 改 `utf-8-sig`、frontmatter 校验下沉官方、旧行号不得沿用）；§9.1 `thinking_enable: bool \| None` 三态字段与「不填即跟厂商默认」语义（含记忆链取态待裁定指针）；§9.3 模型切换新增 422 分支；§8.7 dream 产物口径的 2.0.12 复核；§8.12 本地知识库口径来源段加复核指针与「跨库分值归一不再需要自研」 |
| uwork-panorama.html / uwork-architecture.html | 图内版本标注（3 处） |
| requirements/README.md | §0.1 报告索引新增本报告行 |
| research-self-evolution-local-kb-2026-11.md | 末尾追加 §8「2.0.12 复核」（§8.1 仍成立、§8.2 逐条更正、§8.3 局限）；**含一处原取证表述更正**：该报告 C-1 的「refine/reflect/evolve/notebook/consolid 命中 0」不精确——`reflect` 命中 9–10 个 `.py`（均为散文用法）、`consolid` 命中 2 个（ReMe dream 的 memory consolidation），结论不变但该证据行不得再引用 |
| research-kernel-framework-2026-11.md | 末尾追加 §11「AgentScope 2.0.12 复核」：时点事实更正（PyPI 最新、发布间隔 20 天、依赖与 wheel）、17 维度逐项复核（无结论翻案；⑩RAG 相对优势增强、⑥沙箱与⑤全文检索差距未缩小）、新增能力落在维度表之外的说明 |

历史报告正文（含 2.0.11 行号与当时计数）按裁定保留原样，只做追加。

**第二轮已改（采纳轮，2026-11-18，D-1/D-2/D-3/D-5/D-6 拍板后落盘）**：

| 文档 | 落点 |
|---|---|
| architecture.md | §7 新增 OFFICIAL-29~32；§7 取证索引扩至 EVIDENCE-16（新增 13~16 为 2.0.12 sdist 行号，并注明不得替代旧行号）；§8 哨兵 30→**37 项** 并逐项列名 + 两条行为验证；§9 预算段登记「采纳净效果=减自研，节省额待实现后核算」；§11 新增 ADR-018~021；§12 「2.0.12 采纳面／未采纳面」分列；§13.2 登记 US-CLI-79~82 追溯 |
| software-design.md | 新增 §3.16（端侧工具与澄清式追问，含 4 条错误码与判据 3.16-a~d）、§11.12（待发队列与引导，含 3 条错误码与判据 11.12-a~d）、§11.13（录音转写输入，含 3 条错误码与判据 11.13-a~d）；§5.4.3 辅助调用维度加 `source=asr` 并登记「计量维度未核证不得估算扣费」；§9.1 D-5 取态改为已裁定；§9.9 新增记忆链行 + 未配置用例说明；§9.10 增两条断言 |
| requirements/client.md | 新增 §3.12 与 US-CLI-79~82（P1·GA 后首个版本，各含 GWT 与分场景表）；§4 覆盖率表加 4 行；文首编号规则行与故事总数 78→82 |
| requirements/README.md + overview.md | §0 文件表客户端数 78→82；§2.14 第五轮增补 4 条；§3.1 统计加「第五轮增补」列（客户端 P1 27→31、合计 114→118、P1 32→36）；§3.2 功能域加「对话执行与输入辅助」；§5 R9 行改为已改判；新增 §5.7 第五轮裁定（R9′/R-R/R-S/R-T/R-U/R-V）与待确认 Q-16（ASR 计量）/Q-17（政务栈 ASR 端点可用性）；overview.md §5 非目标新增「语音输出与全双工实时语音会话」行（未采纳面登记） |
| 本报告 | §6 待裁定改为裁定结果并标落点；§7 增本轮落点表 |

**仍遗留（不在本轮范围）**：① 未采纳面（音色档案/TTS 克隆/Realtime Live）不进正文与哨兵，如启用须独立裁定；② §9 与自动化任务对「官方只给只读观测、对账仍自研」的边界已在 architecture SELFBUILD-10 与 OFFICIAL-32 登记，软件设计 §10 正文的分节细化留待实现轮；③ Q-16/Q-17 属实测前待定值项，不由实施者暗定。

---

## 8. 取证索引

| 结论 | 落点 |
|---|---|
| 版本与依赖 | pypi.org/pypi/agentscope/json（2.0.11/2.0.12 `upload_time`、`requires_dist`、`requires_python`） |
| PR 清单与分级 | github.com/agentscope-ai/agentscope release `v2.0.12`（compare `v2.0.11...v2.0.12`） |
| 文件/符号增删、路由增删、`create_app` 形参、alembic 档位 | 本地 `agentscope-2.0.11.tar.gz` 与 `agentscope-2.0.12.tar.gz` 全树比对 |
| 哨兵命中 | 各 `agentscope/**/__init__.py` 的导出集合 |
| 思考三态 | `model/_dashscope/_model.py:53→58`、`:287-291` |
| dream topics 删除、内部 thinking 改 None、ReMe 启动锁 | `middleware/_longterm_memory/_reme/_config.py:54-72/149/154`、`_middleware.py:174/213-216/269-283` |
| **记忆链参数实际消费路径（第二轮取证）** | `reme-ai==0.4.2.3` sdist：`reme/components/as_llm/__init__.py:101-113`（`initialize_model()` 在已注入 model 时直接返回，config 的 `parameters` 不消费）、`:95-99`（model setter 置 `_owns_model=False`）；注入侧 `agentscope .../_reme/_middleware.py:281-292` + 公开字段 `ReMeMiddleware.Parameters.chat_model`（同文件 `Parameters` 类内） |
| 409/422 | `app/_router/_session.py:527`、`:594-600` |
| skill 端点删除与 deprecated 前史 | `app/_router/_workspace.py:243-262`（2.0.11 版含 `deprecated=True` 与 docstring） |
| 多库隔离 / Qdrant 分值归一 / 预算 hint / 技能 frontmatter | `middleware/_rag.py`、`rag/_vdb/_qdrant.py:327-346`、`middleware/_budget.py:28-45`、`workspace/_base.py:225`、`skill/_local_loader.py:63-66` |
| 队列/Steering/客户端工具/后台任务/ASR/音色契约 | `app/_router/_chat.py`、`app/_client_external_tool.py:30/134-152/239-287`、`app/_router/_background_task.py`、`app/_router/_asr.py:58/91/181/235`、`app/_router/_voice_profile.py` |
| 官方文档（队列与 Steering 语义、`x-user-id` 临时身份自述） | docs.agentscope.io `/en/versions/2.0.12/deploy/agent-service#chat-queues-and-steering`、`/en/versions/2.0.12/building-blocks/agent/run-agent#steer-an-active-reply`、`/api-reference/chat/*` |

## 9. 局限（本轮未做的验证）

1. **未运行任何代码**：全部为 sdist 静态比对 + 官方文档，无安装、无冒烟、无桌面空跑。C-2 的「哨兵全部命中」只到符号可见层，architecture §8 要求的重启恢复、凭证、人设、工具撤权、额度停止、内部调用归因**一项未验**。
2. 未做 `thinking_enable` 三态的**实请求抓包**，B-1 的「未配置即不下发」来自代码路径判读。
3. 未核 `dream_topics_step` 删除后 ReMe 0.4.x 产物的实际形态差异（需跑一次真实 dream）。B-3 的「注入即跳过 config 参数」结论来自 agentscope 与 reme-ai 两包 sdist 的静态调用链判读，未经运行时断言；实现期须以一次真实 `auto_memory`/`dream` 请求体确认注入实例的 `thinking_enable=False` 确实生效。
4. 未评估新增依赖（`referencing`、`websockets>=14`）在信创/政务离线源的可用性。
5. 未复核 AgentScope Java 2.0 是否已有 2.0.12 对等版本（research-kernel-framework §7 方案 A′ 的前提）。
