# Agent 自进化与个人本地知识库调研报告（2026-11）

> 元信息：日期=2026-11-10｜类型=调研报告（证据级）｜状态=**已裁定（2026-11-10）**——Q-1~Q-4 经用户裁定落盘（dream=空闲自动+手动按钮；本地知识库采纳 P0·M2、向量库=Qdrant path；rerank=统一目录+默认关+独立计费；演进位=overview §5），落点见 requirements/README §5.4 与 US-CLI-75/76；权重级训练登记 overview §5 P2 行
> 调研触发：MVP 需求新增「Agent 支持自进化」与「个人本地知识库」。口径澄清（用户 2026-11-10 补充）：R6 延后的是**云端企业知识库**（P2 seam，OFFICIAL-22）；本次新提的是**个人本地知识库**（数据与索引全在用户客户端本地、不上云），且架构需评估「本地个人库 + 云端企业库」双源检索共存。
> 调研方法（三路并行，均证据级）：① AgentScope 官方文档 MCP + 钉版 2.0.11 源码核证；② 自进化生态源码调研（AgentEvolver / ReMe / Trinity-RFT）；③ 桌面产品源码级对照（Cherry Studio v2 / AnythingLLM master）。
> 证据纪律：结论均带源（官方文档页 / 源码文件+行号 / 仓库与 issue）；未核实项在 §5 显式列出，不按论文或宣传默认成立。

---

## 1. 结论速览

| # | 问题 | 结论 | 证据等级 |
|---|---|---|---|
| C-1 | AgentScope 官方有「自进化」模块吗 | **没有独立模块**。2.0.11 全树 1211 文件中 refine/reflect/evolve/notebook/consolid 关键词命中 0；官方文档站无 self-evolution 独立页。推理时自进化由**长期记忆**（AgenticMemory / ReMe / Mem0 三中间件）承载，Skill 仅加载、SOP 手写 | 源码级 |
| C-2 | MVP 自进化的现成载体 | **已在用的 ReMe**：`auto_memory`（写每日卡）→ `auto_dream`（蒸馏成 `digest/procedure` 运行手册）→ 检索复用，全在钉版中间件进程内。两个缺口：dream 默认靠 23:00 cron 需桌面显式触发；0.4.x 遗忘/效用淘汰未证实 | 源码级 |
| C-3 | 权重级自进化（AgentEvolver / Trinity-RFT）适用吗 | **不适用桌面 MVP**（连演进位都偏远）：两者均为 RL 训练框架，AgentEvolver 依赖 verl/vllm/torch/ray、无 agentscope 依赖、示例单机 8 卡；Trinity-RFT 需 GPU 集群与可验证奖励 | 源码级 |
| C-4 | 个人本地知识库有官方承载吗 | **有完整官方承载**：`QdrantStore(path=)` 进程内落盘（或 MilvusLiteStore .db）+ `OllamaEmbeddingModel` 本地嵌入 + 库模式直用或 `create_app` 单进程服务模式——「文件+索引+嵌入都不出端」可全官方实现 | 源码级 |
| C-5 | 双源检索（本地个人库+云端企业库）可行吗 | **有官方依据**：`RAGMiddleware(knowledge_bases=[...])` 原生消费多库句柄列表（可混不同嵌入模型）；云端企业库可子类化 `KnowledgeBase` 做 REST 代理句柄接入同一列表；但源码明示**跨库分数不可严格比较，混库必须配 rerank 模型** | 源码级 |
| C-6 | 知识库生命周期铁律 | **嵌入模型建库后不可改**（切换=清空全部向量重嵌入），AgentScope（DimensionPolicy）/ Cherry Studio（建库锁定）/ AnythingLLM（官方警示弹窗）三方一致 | 源码级 |
| C-7 | 桌面竞品存储选型对照 | Cherry Studio v2 = better-sqlite3 + sqlite-vec（每库一 `index.sqlite`，cosine）；AnythingLLM = LanceDB 嵌入式（namespace=workspace slug）；AgentScope 官方 = Qdrant 本地 / Milvus Lite | 源码级 |

---

## 2. AgentScope 官方自进化机制

### 2.1 概念底座：自进化的官方形态是「长期记忆中间件」，不是独立模块

核心包（2.0.11）中与「自进化」相关的能力全部以 agent middleware 形态分散承载：

| 承载体 | 形态 | 自进化相关能力 | 边界 |
|---|---|---|---|
| `AgenticMemoryMiddleware` | 中间件（原生） | Agent 自主创建/维护/使用 Markdown 记忆；prompt 强制 feedback/project 记忆写成「规则 + Why + How to apply」，并**同时记录成功与失败** | 文件级，无蒸馏 |
| `ReMeMiddleware` | 中间件（`agentscope[memory-reme]` → reme-ai 0.4.x） | 监听对话自动抽取写回（`auto_memory`）；夜间 `auto_dream` 蒸馏整合；跨会话检索注入 | 遗忘/淘汰未证实（§5） |
| `Mem0Middleware` | 中间件（集成 Mem0） | 第三方记忆栈接入 | 外部依赖 |
| Skill | 加载器 | SKILL.md 渐进暴露 | **不会从经验自动生成技能** |
| SOP | 开发者手写 | 流程复用 | 官方标注实验性（EXP），非自动沉淀 |
| Plan | 四工具（TaskCreate/Get/List/Update） | 任务规划 | 无 notebook/反思机制 |
| ContextConfig | 配置 | 上下文压缩 | 只压缩，不沉淀 |

证据：`v2.0.11` 全树 1211 文件，关键词 refine/reflect/evolve/notebook/consolid/plan（自进化语义）命中 0；文档站 2.0.11 目录无 self-evolution/持续学习独立教程页。

### 2.2 机制图谱：三个层次

| 层次 | 机制 | 代表 | UWork 适配判断 |
|---|---|---|---|
| L1 推理时记忆自进化 | 经验→记忆→蒸馏→复用，不改权重 | AgenticMemory / ReMe 0.4.x / Mem0 | **MVP 主载体**（ReMe 已在用，OFFICIAL-19） |
| L2 评估反馈环 | 对回复质量打分反哺 | 核心包**无内置**；可选 SOP verifier / OpenJudge 类 | 演进位；若引入需自研策略薄层过 A-1/A-3 检验 |
| L3 训练时权重进化 | RL 训练更新模型权重 | AgentEvolver（GRPO）/ Trinity-RFT | **不适用**：需 GPU 集群、可验证奖励；Tinker 云后端可免本地 GPU 仍属演进位 |

### 2.3 三种官方长期记忆实现对照

| 维度 | AgenticMemoryMiddleware | ReMeMiddleware | Mem0Middleware |
|---|---|---|---|
| 存储 | Markdown 文件（可挂 E2B 沙箱 backend） | 文件原生 Markdown 库（进程内嵌 ReMe） | Mem0 外部栈 |
| 写回 | Agent 自主写（Read/Write/Edit 工具） | 监听对话自动抽取（`auto_memory` 每日卡） | Mem0 自动 |
| 蒸馏 | 无 | `auto_dream` 四阶段 → `digest/{procedure,personal,wiki}` | 无 |
| 检索 | 文件相关性检索（`_retrieve_relevant_files`） | `static_control` 注入 + `memory_search`（vector_weight 0.7 + BM25 混合） | Mem0 检索 |
| 隔离 | workdir | 写回按 `agent.state.session_id` 隔离、检索覆盖整个 workspace_dir | — |
| 依赖 | 无 | `reme-ai>=0.4.0.6`（pyproject L155） | mem0 |

**个性化协作的正确姿势**（与 UWork「按空间隔离」对齐）：一空间一 `workspace_dir`（即现行 `memory/{space_id}/.reme` 口径，architecture §2），否则跨空间记忆串读。

### 2.4 自进化全生命周期映射

| 阶段 | 官方机制 | 证据落点 |
|---|---|---|
| ① 经验产生 | Agent reply + 工具轨迹 | `on_reply` / `on_reasoning` 钩子（ReMe 中间件 L312/L385） |
| ② 记忆固化 | ReMe `auto_memory` 写每日卡；AgenticMemory 强制 feedback/project 成「规则+Why+How to apply」（含失败经验） | ReMe auto_memory；`_agentic_memory/_middleware.py` L97–138 |
| ③ 蒸馏提升 | ReMe `auto_dream` 四阶段（Extract/Integrate/…/Finish）产出 `digest/procedure`（runbook 形态：Trigger/Steps/Pre-conditions/Failure modes/Sources；动作 CREATE/CORROBORATE/REFINE/CORRECT） | `reme/steps/evolve/dream/{extract,integrate,finish}.py`；`integrate.yaml::integrate_system_prompt_procedure` |
| ④ 检索复用 | `static_control` 注入 + `memory_search` 工具 + Skill 渐进暴露 | `_reme/_config.py` `search`/`node_search` |
| ⑤ 评估反馈 | **核心包无内置**；SOP verifier / OpenJudge 可选；权重级反馈属 AgentEvolver/Trinity-RFT | 全树检索 0 命中 |

ReMe 0.3.x（`reme_v3` 分支）另有一套 task memory 效用淘汰管线（score 分成败 → success/failure/comparative 抽取 → validation → 向量库；deletion/update_metadata），但 **0.4.x（main=0.4.2.2，钉版所用）已重写为文件原生，该管线是否保留未核实**（§5-②）。

### 2.5 权重级框架为何不适用（证据）

| 框架 | 定位 | 关键证据 | 结论 |
|---|---|---|---|
| AgentEvolver（modelscope 下，agentscope-ai/ 返回 404） | RL 训练框架（GRPO 权重更新），三机制全服务训练：self-questioning（环境画像→随机游走→LLM 抽任务→过滤混配，产训练集）、self-navigating（rollout 注入 ReMe 历史经验，训练前剥离并异步回写摘要）、self-attributing（ADCA-GRPO 步级归因） | `requirements.txt`=verl/vllm/torch/ray、**无 agentscope**；`examples/run_overall.sh` 单机 8 卡；论文 arXiv:2511.10395 自称 preliminary experiments | 桌面 MVP 不适用，演进位也偏远 |
| Trinity-RFT | LLM 强化微调（Explorer/Trainer/Buffer + verl） | 需 GPU 集群与可验证奖励；Tinker 云后端教程可免本地 GPU（仍属演进位）；有 agentscope_websearch 集成示例 | 不适用 MVP |

---

## 3. 个人本地知识库：架构设计与实现原理

### 3.1 AgentScope 官方管线（钉版 2.0.11）

官方 RAG 由五个**可独立替换**的模块组成：

| 模块 | 职责 | 本地承载 |
|---|---|---|
| Parser | 原始文件 → `Section` 列表（按自然边界：PDF 页/PPT 页/Markdown 标题块/整图） | `TextParser/PDFParser/PPTParser/WordParser/ExcelParser/ImageParser`（`rag/_parser`） |
| Chunker | `Section` → `Chunk`，**不跨 Section 合并** | `ApproxTokenChunker`（默认）；chunker 类型与参数存入 KB 记录，索引 worker 按记录重建实例 |
| Embedding Model | `Chunk` → 向量 | `OllamaEmbeddingModel`（本地，nomic-embed-text 等，credential 带 host URL）；另有 DashScope/OpenAI/Gemini；`FileEmbeddingCache` 文件级嵌入缓存 |
| Vector Store | 向量存取检索 | `QdrantStore(path=…)` **进程内落盘、无需服务进程**；`MilvusLiteStore`（.db）；可扩展 `VectorStoreBase`（create/delete/has_collection、insert、delete、search、list_documents + `__aenter__/__aexit__` 七方法生命周期） |
| KnowledgeBase handle | 绑定「嵌入模型+向量库 collection（可选 metadata_filter）」，只暴露 search / insert_document / delete_document / list_documents 四操作 | collection 首用即建（`ensure_collection` 幂等记忆化）；`metadata_filter` 为同 collection 多逻辑库的纵深防御机制 |

两种装配形态，**同一套官方机制**：

| 形态 | 装配 | 适用 |
|---|---|---|
| 库模式 | 业务代码直接构造 `KnowledgeBase(embedding_model, vector_store)` 并传入 `RAGMiddleware` | UWork 内核单进程（个人本地库） |
| 服务模式 | `create_app(knowledge_base_manager=CollectionPerKbManager, blob_store=LocalBlobStore, parsers, chunkers, enable_index_worker=True)` → 全套 `/knowledge_bases` REST 端点；索引 worker 可内嵌单进程或独立进程（`run_worker`） | 云端企业库（多租户）；单进程模式内嵌 worker，SQLite+内存总线即可跑 |

**服务模式全生命周期**（官方已内置，无需自研）：

- 建库：`POST /knowledge_bases/` 按嵌入模型输出维度分配向量 collection 并持久化 KB 记录（`CreateKnowledgeBaseRequest/Response`）；维度策略由 `DimensionPolicy` 把关（建库定维度）。
- 文档状态机：`pending → parsing → chunking → indexing → ready/error`；索引失败显式置 error，不静默。
- 租约自愈：API 进程常驻 sweeper，文档卡在 pending（API 崩溃于存储写与总线发布之间）时即使全部 worker 离线也能恢复。
- 级联删除：删 KB 级联清理向量 + 记录 + 原文件（blob store）；隔离策略 MVP 唯一实现为 `CollectionPerKbManager`（每 KB 一 collection）。
- 钉版成熟度：v2.0.11（2026-10-27）已含 KB 删除作用域强制、集合初始化串行化、Ollama 嵌入用量统计修复。

### 3.2 RAGMiddleware 接线与检索行为

| 项 | 官方行为 | 对 UWork 的含义 |
|---|---|---|
| 构造 | `RAGMiddleware(knowledge_bases=[…], parameters, rerank_model)`；构造器只认句柄列表、**无类型强校验** | 云端企业库可子类化 `KnowledgeBase` 做 REST 代理句柄混入同一列表（双源检索接入点） |
| static 模式 | 每轮检索并把结果注入提示；**检索失败=记日志继续回复** | 与架构 A-5「失败显式」有张力：产品层须把「本该命中知识库但检索失败」显式暴露，不能沿用官方静默口径（§5-①） |
| agentic 模式 | 注册 `_SearchKnowledgeTool`，Agent 自主决定何时检索，可传 `knowledge_bases` 参数限范围 | 适合与记忆检索并存的多工具面 |
| 跨库合并 | 多库结果按**原始分数**排序，docstring 明示跨库分数「不可严格比较」；`rerank_model`（ChatModel）从 `rerank_candidate_k` 候选中选最终 top_k（best-effort，失败保向量序） | **混库必配 rerank**；候选上限有显式 bound |
| 参数 | mode / top_k / score_threshold / hint_template（`{context}` 占位符必须恰好一次，否则构造报错）/ rerank_candidate_k | 服务模式还有 `GET /knowledge_bases/middleware/parameters_schema` 端点供前端 schema 驱动渲染 |

### 3.3 桌面产品源码级对照

| 维度 | Cherry Studio（main=2026-11，v2 重构版） | AnythingLLM（master=2026-11） | AgentScope 2.0.11（官方） |
|---|---|---|---|
| 向量存储 | 自研 **better-sqlite3 + sqlite-vec** 扩展，cosine 距离、BLOB 存向量，**每库一个 `index.sqlite`**（`BetterSqlite3VectorIndex.ts` L5/L22；`createIndexStore.ts` L26-63） | 默认 **LanceDB 嵌入式**（`VECTOR_DB ?? "lancedb"`，helpers L88）；可选 pinecone/chroma/weaviate/qdrant/milvus/pgvector 等 | `QdrantStore(path=)` / `MilvusLiteStore`，均进程内落盘 |
| 落盘布局 | `{userData}/Data/KnowledgeBase/{baseId}/`，**源文件 `raw/` 与索引 `.cherry/` 分离**（pathStorage.ts L37/48/57/80；pathRegistry.ts L275） | `STORAGE_DIR/lancedb`（桌面版=用户数据目录/storage；Win `%APPDATA%`、mac `~/Library/Application Support/anythingllm-desktop`）；源文件 JSON 落 `storage/documents/` | blob store（`LocalBlobStore`）+ 向量库分离 |
| 嵌入 | 通用 `AiService.embedMany`，任意已配置 provider（含 Ollama）；本地嵌入有 1024 token 输入/200 overlap 上限并据此二次细分块（limits.ts L1-2） | 默认 `native` = transformers.js 本地跑 `Xenova/all-MiniLM-L6-v2`，模型缓存 `STORAGE_DIR/models`；可切 ollama/lmstudio/openai 等 | `OllamaEmbeddingModel`（本地）或云供应商 |
| 解析/分块 | 按扩展名分发 `@vectorstores/*` readers（embedjs 作者新包，package.json L164-166）；token 计数、结构感知、带 overlap，chunkSize/Overlap/separator 逐库存 SQLite（schemas/knowledge.ts L43） | 自研 PDFLoader（pdfjs）+ langchain DocxLoader + EPub/Xlsx/OCR/Audio；`TextSplitter` 默认 **chunkSize 1000 / overlap 20** | Parser×6 + ApproxTokenChunker，参数存 KB 记录 |
| 检索重排 | 可选 `rerankModelId` 经 `AiService.rerank` 重排（rerank.ts L24-59） | — | `rerank_model`（ChatModel 重排，跨库必配） |
| namespace/隔离 | 每 KB 独立目录+独立 index.sqlite | namespace = workspace **slug**（slugify 名称，空则 uuidv4）= LanceDB 表名 | 每 KB 一 collection（CollectionPerKbManager）或 metadata_filter |
| 生命周期入口 | `createBase:93 / deleteBase:97 / addItems:122 / deleteItems:130 / reindexItems:134`（KnowledgeService.ts），索引/重建/删除走异步 JobHandler | `addDocumentToNamespace`（先查 vector-cache 命中免重嵌）；`purgeDocument()` 清缓存+源文件+关联+向量；watch 热更新 `sync-watched-documents`；删 workspace=`delete-namespace` | REST 全套端点 + 文档状态机 + sweeper |
| 空间回收 | `deleteKnowledgeItemVectors` 删向量行、`purgeKnowledgeSubtreeWithinLock` 清整树、`removeOrphanBaseArtifacts` 孤儿目录回收 | vector-cache 与源文件分路径清理 | 级联删除（向量+记录+原文件） |
| 隐私 | 向量与源文件均落本地 userData，存储/清理代码**无任何网络上传**；仅嵌入/检索/重排调用用户自选 API（选 Ollama 全离线） | 默认栈（LanceDB+native+本地 LLM）纯本地；**electron 打包层不在 master/desktop 分支，桌面外呼行为未能源码级核实**（§5-④） | 选 Qdrant path + Ollama 即全离线 |

### 3.4 生命周期铁律（三方一致，可直接写入设计约束）

1. **嵌入模型建库锁定**：AnythingLLM 切换嵌入器=清空全部向量并把所有 workspace 文档移出（前端 ChangeWarningModal 官方文案，源文件保留待重嵌入）；AgentScope `DimensionPolicy` 建库定维度；Cherry Studio 建库时锁定。→ UWork 个人本地库必须在建库 UI 上锁定嵌入模型，换模型=新建库+可选迁移。
2. **级联删除**：删库/删文档必须同时清理向量、记录、源文件（三方一致）；Cherry 另有孤儿目录回收，官方有 sweeper 租约自愈。
3. **源文件与索引分离**：raw 与索引分目录（Cherry `raw/`+`.cherry/`；AnythingLLM documents/+lancedb/；官方 blob store+向量库）→ 支持重建索引与「删索引留原件」。
4. **索引异步任务化+显式失败态**：Cherry JobHandler；官方文档状态机 error 态；→ 长文档入库不阻塞 UI，失败可见。
5. **嵌入缓存复用**：AnythingLLM vector-cache（同文档重嵌入免算）；官方 `FileEmbeddingCache` → 省时省配额。

### 3.5 双源检索：本地个人库 + 云端企业库共存

| 关注点 | 方案 | 官方依据 |
|---|---|---|
| 统一接入 | 本地库（真句柄）+ 云端企业库（子类化 `KnowledgeBase` 的 REST 代理句柄）同列传入 `RAGMiddleware(knowledge_bases=[…])`；可混不同嵌入模型 | 构造器无类型强校验（`_rag.py` L800-820） |
| 跨库排序 | **必须配 rerank 模型**（LLM 重排官方缓解手段）；无 rerank 时按原始分数排且 docstring 明示不可严格比较 | `_SearchParams`/`_SearchKnowledgeTool`（`_rag.py` L81-183） |
| 企业库共享 | `ResourceAccessPolicyBase`（kind 含 `KNOWLEDGE_BASE`），服务本身无用户/成员模型，可见性映射可对接组织成员关系表 | Resource Sharing 官方文档 |
| 权限与隐私边界 | 本地库数据/索引/嵌入不出端（Ollama）；云端库经模型网关按组织策略（三层拒绝口径不变，architecture §101）；检索内容是否上行由「当前会话挂了哪些库」显式决定 | 架构 §6 云-端边界 |
| 失败语义 | 本地检索失败官方静默继续 → UWork 须显式化（A-5）；云端句柄失败按网关错误码透传 | §3.2 |

### 3.6 UWork 治理规则平移（software-design §8.7 现行记忆治理 → 本地知识库）

现行记忆域已裁定的治理规则可直接平移：目录级物理隔离（一库一目录）、句柄单例注册表、写入门禁、删除后重建索引、备份口径、内部调用计费。挂接点：内核为「中间件工厂每轮装配」，与官方 `extra_agent_middlewares` 工厂一致，KB 中间件与记忆中间件同点挂接，无需新机制。

---

## 4. UWork MVP 落地建议（供裁定，未登记为新需求）

> 本节为调研推导的建议项，编号 Q-* 为待裁定项；裁定后按文档集纪律落 US 编号与软件设计落点，不直接视为已采纳。

| # | 建议 | 依据 | 建议优先级 | 待裁定 |
|---|---|---|---|---|
| S-1 | MVP 自进化 = 现行 ReMe 链补全两个产品化动作：①「立即整理记忆」显式触发 dream（替代 23:00 cron）；②记忆页展示 `digest/procedure`（运行手册）可读可删 | C-1/C-2；中间件已进程内，零新机制 | P1·M2（挂 US-CLI-21 记忆页） | Q-1：dream 触发的交互形态（手动按钮/空闲自动/关机前） |
| S-2 | 自进化评估反馈环、权重级训练（AgentEvolver/Trinity-RFT）**不入 MVP**，登记演进位 | C-3 | 不排期 | Q-2：演进位登记位置（enterprise.md 演进位 vs architecture） |
| S-3 | 个人本地知识库采用官方库模式：`QdrantStore(path=data/kb/{kb_id}/)` + 建库时锁嵌入模型（默认推荐 Ollama 本地档，可选云嵌入档）+ `RAGMiddleware` 挂接 | C-4/C-6；零自研管线 | P0·M2 | Q-3：本地向量库选型确认（Qdrant path / Milvus Lite / sqlite-vec 自研对照后择官方） |
| S-4 | 嵌入模型建库锁定 + 换模型=新建库，UI 明示「不可改」原因 | C-6 三方一致铁律 | P0（随 S-3） | — |
| S-5 | 双源检索：云端企业库以子类化 REST 代理句柄接入同一 `RAGMiddleware`，**混库必配 rerank**；企业库共享机制预留 `ResourceAccessPolicyBase`（P2 seam，R6 维持） | C-5 | P2（架构留 seam，MVP 不实现云端库） | Q-4：rerank 模型默认档与计费口径 |
| S-6 | 本地库治理规则平移 §8.7：一库一目录、写入门禁、删后重建索引、内部调用计费 | §3.6 | P0（随 S-3） | — |
| S-7 | 知识库检索失败显式化：static 模式下「挂了库但检索失败」须在回复侧暴露，不沿用官方静默继续 | A-5 张力（§5-①） | P0（随 S-3） | — |

**与现行文档的关系**：R6（云端企业知识库 P2 seam）口径不变；本报告为「个人本地知识库」新增口径提供官方依据，裁定后需同步 client.md（新增 US-CLI 条目）、software-design（§8 记忆域旁新增 KB 域）、architecture §2 拓扑（内核挂 KB 中间件一行）——列入待同步清单，待 Q-1~Q-4 裁定后一并执行。

---

## 5. 风险与不确定项（显式登记，不按默认成立）

| # | 项 | 状态 | 影响与处理 |
|---|---|---|---|
| ① | RAGMiddleware static 模式检索失败官方=「记日志继续回复」 | 已核实（源码） | 与 A-5 失败显式冲突；产品层必须显式化（S-7），不能依赖官方行为 |
| ② | ReMe 0.4.x 是否保留 0.3.x 的效用淘汰/遗忘（`memory_deletion`/`update_metadata`） | **未核实**：0.4.x integrate prompt 只写 additive 动作（CREATE/CORROBORATE/REFINE/CORRECT，「never remove existing links」） | 「记忆自动遗忘」能力不可按论文默认成立；如需淘汰须自建策略层或等上游 |
| ③ | AgentEvolver「无 agentscope 依赖」判断 | 基于 requirements.txt + 抽样源码，未全仓穷举 | 不影响结论方向（RL 框架定位已由论文/示例坐实） |
| ④ | AnythingLLM 桌面打包层外呼行为 | **未核实**：electron 打包层不在 master/desktop 分支，仅官方文档佐证数据本地存储 | 对照结论限定在 server/collector 层 |
| ⑤ | AnythingLLM 官方文档站全站 Cloudflare 403 | LanceDB「无服务进程」等文档页未能直接抓取，数据位置有搜索快照佐证 | 证据等级降半档，已在表中标注 |
| ⑥ | Cherry Studio v1 具体存储（LibSQL/LanceDB）未确认 | 迁移代码有 `not_embedjs` 守卫，v1=embedjs 已证实 | 不影响 v2 结论 |
| ⑦ | Cherry Studio 分块默认数值（chunkSize/Overlap） | DTO/UI 层未取证（参数逐库存 SQLite 已证实） | 不影响架构结论 |
| ⑧ | 原调研会话在成稿阶段遭遇模型调用连续失败 | 已处置：本报告由并行会话依据原会话记录与子代理产物汇总成稿（§7） | 证据链完整，无损失 |

---

## 6. 证据登记表

### 6.1 路线①：官方文档 + 钉版 2.0.11 源码核证（主会话）

| 结论 | 证据 |
|---|---|
| RAG 五模块（Parser/Chunker/Embedding/VectorStore/KB handle） | docs `/en/versions/2.0.11/building-blocks/rag`；`src/agentscope/rag/__init__.py` |
| Qdrant 本地模式 `path=` 进程内落盘 | `rag/_vdb/_qdrant.py`（源码全文核证 521 行） |
| VectorStoreBase 扩展契约（7 方法+异步生命周期） | `rag/_vdb/__init__.py`；docs rag 页 |
| Ollama 本地嵌入 | `embedding/_ollama/__init__.py` → `_model.py`；docs embedding 页（credential 带 host URL） |
| 嵌入四供应商 + FileEmbeddingCache | `embedding/__init__.py` L4-27 |
| RAGMiddleware 多库构造、参数、static 失败静默、rerank best-effort | `middleware/_rag.py`（核证 1021 行：构造器 L800-820、Parameters L648、`_SearchParams` L105、`_SearchKnowledgeTool` L131、`on_reply` L859） |
| 跨库分数不可严格比较、rerank 为官方缓解 | `_rag.py` docstring（L81-94 rerank prompt 与候选上限） |
| 服务模式生命周期：状态机/租约自愈/级联删除/单进程内嵌 worker | docs `/en/versions/2.0.11/deploy/rag-service`；`app/rag/index_worker/__init__.py`（203 行）；`app/rag/knowledge_base_manager/__init__.py` |
| `create_app` KB 装配参数（manager/blob_store/parsers/chunkers） | docs agent-service `ParamField knowledge_base_manager` L196-209 |
| 建 KB 按嵌入维度分配 collection | OpenAPI `POST /knowledge_bases/`（CreateKnowledgeBaseRequest/Response） |
| KB 中间件参数 schema 端点 | OpenAPI `GET /knowledge_bases/middleware/parameters_schema` |
| Resource Sharing（企业库共享） | docs `/en/versions/2.0.11/deploy/resource-sharing`（ResourceAccessPolicyBase，kind 含 KNOWLEDGE_BASE，服务无成员模型） |
| 长期记忆三实现 + ReMe 进程内进程外差异 | docs `/en/versions/2.0.11/building-blocks/long-term-memory`；`middleware/_longterm_memory/__init__.py` |
| v2.0.11（2026-10-27）KB 修复清单 | release notes（KB 删除作用域强制、集合初始化串行化、Ollama 嵌入用量修复） |
| UWork 挂接点=中间件工厂每轮装配 | 官方 `extra_agent_middlewares` 工厂口径；软件设计现行装配 |

### 6.2 路线②：自进化生态源码调研（子代理，全部源码级）

| 结论 | 证据（路径/行号/函数） |
|---|---|
| AgentEvolver 仅 modelscope 下；无 release/tag；论文自称 preliminary | GitHub API `repos/modelscope/AgentEvolver`；`/releases`=[]；[arXiv:2511.10395](https://arxiv.org/abs/2511.10395) |
| self-questioning 生命周期 | `docs/guidelines/task_manager.md`；`agentevolver/module/task_manager/{env_profiles.py,strategies/,filters/,data_mixture.py}` |
| self-navigating 关键类 | `agentevolver/module/exp_manager/exp_manager.py`：`ExperienceManager` L33、`summarize_in_batch` L56、`allocate_train_mode` L167 等 |
| self-attributing=ADCA-GRPO | `adv_processor/semantic_attribution.py::evaluate_step_flags_parallel`；`adca_grpo.py::compute_prm_grpo_advantages`（约 +10% 性能、−40% 训练步） |
| 训练循环顺序 | `trainer/ae_ray_trainer.py`：`fit` L1029、`submit_summary_task` L1184、`collect_summary_result` L1340 |
| 无 agentscope 依赖 / 8 卡 | `requirements.txt`（verl/vllm/torch/ray）；`examples/run_overall.sh` `n_gpus_per_node=8` |
| 论文数据 | README 表：Qwen2.5-7B avg@8 15.8→45.2；14B 29.8→57.6 |
| ReMe 仓库状态 | `agentscope-ai/ReMe` 3776★，最新 release v0.4.2.2（2026-11-05），PyPI `reme-ai` 0.4.2.2 |
| 0.3.x task memory 效用淘汰管线 | 分支 `reme_v3`：`reme/extension/procedural_memory/summary/{success,failure,comparative}_extraction.py`、`retrieve/{memory_deletion,update_memory_metadata}.py` |
| 0.4.x dream 四阶段与产物 | `v0.4.2.2:docs/en/auto_dream.md`；`reme/steps/evolve/dream/{extract,integrate,finish}.py` |
| procedure=runbook 蒸馏 | `v0.4.2.2:reme/steps/evolve/dream/integrate.yaml::integrate_system_prompt_procedure`（Trigger/Steps/Pre-conditions/Failure modes/Sources；CREATE/CORROBORATE/REFINE/CORRECT） |
| ReMe 论文 | [arXiv:2512.10696](https://arxiv.org/abs/2512.10696)（ACL'26-Findings）：Qwen3-8B+ReMe > memoryless Qwen3-14B |
| ReMeMiddleware 非薄封装（553 行） | `agentscope v2.0.11:middleware/_longterm_memory/_reme/_middleware.py`：类 L88、`_build_app` L227、`on_reply` L312、`on_reasoning` L385、`_write_back` L489 |
| 最小配置与 dream 调度 | 同版本 `_reme/_config.py`（377 行）：`dream_cron` L154（`"0 23 * * *"`）、`auto_dream` L159（scan_days=2/max_units=5/topic_count=3）、`search` L~180（vector_weight 0.7） |
| 安装 extra 钉版 | `pyproject.toml` L155 `memory-reme=["reme-ai>=0.4.0.6"]` |
| AgenticMemory 强制成败双记 | `_agentic_memory/_middleware.py`（960 行）：feedback L97–138（"Record from failure AND success"、Why/How to apply）、`on_reply` L568、`_retrieve_relevant_files` L709 |
| Skill 无自动沉淀 | `skill/{_base.py,_local_loader.py}`（仅加载）；docs `tool/skill.mdx` |
| 无 plan notebook/self-refine | v2.0.11 全树 1211 文件关键词命中 0 |
| Trinity-RFT 定位 | [README](https://github.com/agentscope-ai/Trinity-RFT)（Explorer/Trainer/Buffer；[arXiv:2505.17826](https://arxiv.org/abs/2505.17826)）；Tinker 免 GPU 教程 `tutorial/example_tinker_backend.html` |

### 6.3 路线③：桌面产品源码级对照（子代理）

**Cherry Studio**（blob 前缀 `github.com/CherryHQ/cherry-studio/blob/main/`，基于 gh-proxy 镜像 main@HEAD 完整克隆）：

| 结论 | 文件 | 位置 |
|---|---|---|
| sqlite-vec+cosine+BLOB | src/main/features/knowledge/pipeline/vectorstore/indexStore/BetterSqlite3VectorIndex.ts | L5,L22 |
| 每库 index.sqlite | …/vectorstore/indexStore/createIndexStore.ts | L26-63 |
| 库目录 raw/.cherry 分离 | …/features/knowledge/pathStorage.ts | L37,48,57,80 |
| 落盘 Data/KnowledgeBase | src/main/core/paths/pathRegistry.ts | L275;L51 |
| v1=embedjs（迁移守卫） | …/migration/v2/migrators/KnowledgeVectorMigrator.ts | L818-821 |
| embedMany 通用 provider | …/pipeline/indexing/embed.ts | L14-40,67-70 |
| 本地嵌入 token 上限 | src/main/ai/localModel/capabilities/embedding/limits.ts | L1-2 |
| rerank | …/pipeline/indexing/rerank.ts | L24-59 |
| 分块算法/参数持久化 | …/indexing/splitter.ts；src/main/data/db/schemas/knowledge.ts | L109-161；L43 |
| 生命周期入口 | …/features/knowledge/KnowledgeService.ts | L93,97,122,130,134 |
| 向量删除/子树清除/孤儿回收 | …/vectorstore/vectorCleanup.ts；…/ingestion/subtreePurge.ts | L7,L42；L18 |

**AnythingLLM**（master 分支）：

| 结论 | 文件 | 函数/符号 |
|---|---|---|
| 默认 lancedb+全部选项 | server/utils/helpers/index.js | `getVectorDbClass()` L88 |
| LanceDB 落盘路径 | server/utils/vectorDbProviders/lance/index.js | `get uri()` |
| native 模型/运行时/缓存 | server/utils/EmbeddingEngines/native/index.js | `Xenova/all-MiniLM-L6-v2`、`pipeline("feature-extraction")` |
| 切换嵌入器=全量重嵌入 | frontend/src/pages/GeneralSettings/EmbeddingPreference/index.jsx | `ChangeWarningModal` L315 |
| 分块默认 1000/20 | server/utils/TextSplitter/index.js | `determineMaxChunkSize` |
| 嵌入+缓存复用 | lance/index.js | `addDocumentToNamespace`（`cachedVectorInformation`） |
| namespace=slug | server/endpoints/workspaces.js | `delete-namespace` L334 |
| 删文档/watch 重嵌入/删 workspace | …/files/purgeDocument.js；jobs/sync-watched-documents.js；workspaces.js | `purgeDocument()`；`refreshDocument`；`deleteForWorkspace` |

---

## 7. 调研执行说明

- 调研主会话：`2ee752cc-ab47-4ed6-bb99-a1137cdf725b`（2026-11-10 09:13–11:47）。三路证据收齐后，主会话在「撰写报告」单步遭遇模型调用连续失败（疑似配额/单次输出过大触发重试循环），经用户确认由并行会话停止该回合并依据会话记录与子代理产物代写本报告，证据链无损失。
- 子代理产物（JSONL 全文，可复核）：`~/.qoder/projects/-Users-flonchou-Code-GitCode-uwork/c4ec0ce2-ba07-405b-ba04-e2f29bf5444e/subagents/`（自进化生态、Cherry Studio、AnythingLLM 三份成功产物；首轮合并版产品调研子代理在汇总阶段失败，由后两路拆分重发替代）。
- 本报告引用的官方源码行号均为核证时点（2026-11-10）的 main/钉版 2.0.11 快照。

---

## 8. 2.0.12 复核（2026-11-18 追加）

> 按裁定「原文按取证时点保留、不改写」，本节以追加方式记录钉版升到 2.0.12 后本报告结论的存活情况。核证方式=PyPI sdist `agentscope-2.0.11` 与 `agentscope-2.0.12` 全树静态比对（`src/**/*.py` 502 → 530），未运行任何代码。本节行号属 2.0.12 sdist，不回写也不替代 §6 的旧行号。跨版本变更全貌见 [research-kernel-upgrade-2.0.12-2026-11.md](research-kernel-upgrade-2.0.12-2026-11.md)。

### 8.1 结论仍成立

| 原结论 | 2.0.12 判读 |
|---|---|
| C-1 官方无独立「自进化」模块；推理时自进化由长期记忆中间件承载，Skill 仅加载 | 成立。新增的 28 个文件集中在 ASR/TTS/realtime/voice profile/聊天队列，无记忆或技能自进化模块 |
| 自进化 MVP 载体=现行 ReMe 链 + dream 显式触发（R-D 双形态） | 成立。`dream_cron`（2.0.12 `_reme/_config.py:149`）与 `auto_dream`（`:154`）仍在，`ReMeMiddleware` 类位置未变（`_middleware.py:88`） |
| S-1：`digest/procedure` 产物可读可删、来源可标注 | 成立，且范围更收敛（见 8.2 第 4 行） |
| 本地知识库有全官方承载（五模块 + Qdrant path 单实例多 collection + Ollama 本地嵌入），嵌入模型建库后不可变、双源检索必配 rerank | 符号面与管线面均成立（`KnowledgeBase`/`RAGMiddleware`/`QdrantStore` 全部命中）；行为侧有两处改善，见 8.2 第 6 行 |
| Cherry Studio / AnythingLLM 对照结论 | 不涉及本次变更（第三方仓） |

### 8.2 取证表述需更正或重测

| # | 原文（2.0.11 时点） | 2.0.12 复核结果 | 对本项目的影响 |
|---|---|---|---|
| 1 | 「`v2.0.11` 全树 1211 文件，refine/reflect/evolve/notebook/consolid 命中 0」 | **该证据表述不精确，不得再引用**。本轮按单词边界正则重数：sdist `src/**` 为 802 文件 / 502 个 `.py`（与"1211 文件"的统计口径不同）；`refine`/`evolve`/`notebook` 命中 0（两版相同），但 `reflect` 命中 9（2.0.12 为 10）个 `.py`——均为 "…reflects…" 的散文用法，`consolid` 命中 2 个 `.py`（`_reme/_config.py`、`_reme/_middleware.py`），指 dream 的 memory consolidation | 「无自进化模块」的**结论不变**（命中项都不是独立能力）；但官方确实把「记忆固化」命名为 consolidation 并落在 dream 管线内，术语对齐时应以此为准，不宜声称官方无此概念 |
| 2 | ReMeMiddleware「非薄封装（553 行）」及类/方法行号 | 562 行；`_build_app` 227→231、`on_reply` 312→322、`on_reasoning` 385→395、`_write_back` 489→499 | 实现期取行号须按钉版重取；「非薄封装」的判断随行数继续成立 |
| 3 | `dream_cron` L154 / `auto_dream` L159 | 上移至 `:149` / `:154`（因删除 5 行 topics 步骤） | 无实质影响 |
| 4 | digest 承载「digest 节点 + 兴趣主题」（§6.1 记录 `dream_topics_step`、`topic_count=3`/`topic_diversity_days=7`） | **官方已删除该步骤**：`dream_topics_step` 从 `_dream_steps()` 移除，`auto_dream` 描述去掉 "and interest topics"（`_config.py:157`）；**但 `topic_count`/`topic_diversity_days` 仍留在 `auto_dream` 参数 schema（`:165-169`），已成不被管线消费的死参** | 本产品需求与设计正文从未承诺「兴趣主题」展示（正文口径即 `digest/procedure`），**故无需改判**；若未来要开该能力，官方不再承载，需自研或向上游提议，并注意别再按 schema 里残留的死参判断官方支持 |
| 5 | 记忆链内部模型调用 `thinking_enable=False` | 默认值改为 `None`（`_config.py:285-290`，注释：保持三态化前的兜底语义=不下发、用厂商默认）。**第二轮取证更正其影响面**：该 config 只在「未注入模型」的 env-backed 兜底路径被消费——`reme-ai==0.4.2.3` 的 `reme/components/as_llm/__init__.py:101-113` 在 `self._model is not None` 时直接返回，不读 config 的 `parameters`；我方按公开字段 `ReMeMiddleware.Parameters.chat_model` 注入网关模型实例（`_middleware.py:281-286`），故**记忆链思考档位由我方决定，不被此变更打到** | 已裁定（2026-11-18）：注入的记忆专用模型实例显式钉 `thinking_enable=False` 并纳入参数保真断言，见软件设计 §9.1/§9.9 与升级报告 D-5；实现期仍须以一次真实 dream 请求体确认生效（静态判读≠实测） |
| 6 | 本地库检索为多库句柄合并 + 必配 rerank（自研侧原可能需修正分值方向） | ① `RAGMiddleware` 多库检索改**逐个失败隔离**（单库失败不影响他库上下文，全失败才抛首个错误）；② Qdrant 按集合实际度量**归一分值方向**（`rag/_vdb/_qdrant.py:327-346`，`score` 恒为越大越好）；③ 官方表 13→14（新增 `voice_profiles`，`app/storage/_sql/_tables.py`） | 跨库合并的自研分值归一不再需要（软件设计已同步）；但**部分失败只写日志、不发终端事件**，「某库检索失败」的显式化仍是我方职责（A-5 不许包装成成功）；官方表计数是版本相关事实，已改为按钉版重数 |
| 7 | 技能装载=固定目录 + `skill_paths` 种子/运行副本；`LocalSkillLoader` | 机制不变；新增 `SKILL.md` 统一按 `utf-8-sig` 读、frontmatter 校验下沉官方共享安装器（`skill/_local_loader.py:63-66`、`workspace/_base.py:225`）；**`POST /workspace/skill`（按服务器路径导入技能）在 2.0.12 删除**（2.0.11 已标 deprecated） | zip 制品三防（深路径/炸弹/符号链接）官方不做，自研保留；我方技能入口不经该端点，安装链无冲击 |

### 8.3 复核局限

本轮为静态比对：未跑真实 dream 以确认删除 topics 步骤后记忆产物形态的实际差异，也未抓包验证三态思考的真实请求体。§8.2 第 4/5 行的行为结论须在实现前实测复核。
