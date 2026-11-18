# UWork 内核框架选型调研报告（2026-11）

> 元信息：日期=2026-11-11｜类型=调研报告（证据级）｜状态=**v3 增量（2026-11-11）：调研分析交付物，方向未拍板**；本报告只做证据级对比，不改任何架构基线文档（architecture.md / software-design.md 仍以 AgentScope 为基线）
> 重整说明：经用户裁定（2026-11-11），全文移除 Claude Agent SDK 与 OpenAI Agents SDK 的全部评估内容（表格列、方案、证据条目、OQ 项均删），结论编号重排；本版为唯一有效版本，此前零散修订作废。
> 调研触发：用户提出重新评估内核框架（旧产品 WorkDeck 用 AgentScope，UWork 继承同栈），点名候选 DeepSeek Harness、CoworkOS、LangChain、CoWork-OS、Qwen Code；动因两条：①客户端 TS，希望内核语言统一；②被 DeepSeek Harness「一切皆插件」吸引。不考虑旧产品兼容。
> 调研方法（分批并行，均证据级）：① dsh 全仓 shallow clone 源码级取证（两路侦察：能力面 12 问 + 模型层/协议/桌面形态 10 问）；② CoWork-OS 全仓源码级取证（两路侦察，2026-11-11 补证轮）；③ Mastra 全仓源码级补证（2026-11-11）；④ AgentScope Java 2.0 应用骨架调研（官方文档+源码）；⑤ qwen-code 全仓源码级取证（两路侦察，含 v1.0.0-preview tag 核查）；⑥ LangChain/LangGraph、Microsoft Agent Framework、CrewAI 官方文档级横扫（未做源码级，见 §8 OQ-2）。
> 证据纪律：源码级结论均带文件路径/行号或 tag 实证；文档级结论带 URL；「CoworkOS」初轮检索误判「查无此项目」已由用户指正更正（教训登记见 §2.3）；未核实项在 §8 显式列出。
> v3 增量（2026-11-11）：合入「消费形态三级分类」（§2.1，判定轴=进程主权）与「开源协议与商用合规」（§2.2）两轴再分析，新增 C-10、§7.1 选型准则五问与主权视角重排、OQ-11/OQ-12。本轮只做调研分析与文档合入，不拍板；v2 排除项内容不再引入（排除裁定见 §2.3）。

---

## 1. 结论速览

| # | 问题 | 结论 | 证据等级 |
|---|---|---|---|
| C-1 | UWork 零代码，现在换框架的成本是什么 | 仅文档返工：architecture.md §7（OFFICIAL-01~28 复用地图）、ADR-002/007/013 周边判定、内核规约 Python 章节需重写；无沉没代码。**窗口期有限，内核开工后成本逐月上升** | 文档级 |
| C-2 | dsh 对 OFFICIAL-01~28 的覆盖 | **22/28 有对应物，其中 7 项实质更强**（模型层 ~40 家+OpenAI 兼容网关、token 用量持久化含非对话调用、进程级沙箱四后端、事件溯源会话+FTS5 检索、多工作区、RBAC 可启用、固定目录技能热装载）；**硬缺口 3：长期记忆、RAG/知识库、消息渠道（P2 可接受）**；架构级差异 2：单实例单 owner（多账号需多实例）、**凭证=明文 YAML 落盘（600 权限；OS 钥匙串 provider 官方 deferred；credentials seam 可插拔，可自建钥匙串 provider 补位）** | 源码级 |
| C-3 | Mastra 源码级核实结论（修正文档级初判） | **比文档级印象强得多**：进程沙箱（seatbelt/bwrap，local-sandbox.ts）、SKILL.md 装载（workspace/skills）、Qdrant 向量 store、纯 LibSQL 可跑的 Server（REST/SSE+审批端点，无 PG/Redis 强制）、cron 持久化、30+ 存储后端均**官方内置**；slack/telegram/teams/discord 渠道内置（**无钉钉/飞书**）；ee 边界小（memory/rag/server 均不踩）。仍需自研：多账号身份（仅单 resourceId）、内部调用 usage 汇聚（标题/摘要无 usage 输出）、Electron 集成层（无官方示例）、会话全文检索（无 FTS）。风险：~2 minor/周 + 1.0 以来 9 处 BREAKING | 源码级 |
| C-4 | LangChain/LangGraph 1.x 形态 | 双语言同步 GA（JS 1.6.4 / Py 1.4.10，MIT）；~20 个内置 middleware（摘要/HITL/子代理/文件系统/Shell）；自托管 LangGraph Server 免费（threads/runs REST+SSE+cron）但**依赖 Postgres/Redis**，Electron 分发偏重；无进程沙箱、create_agent 无原生技能装载（Deep Agents 才有）、流式 usage 有累计重复坑（#30429）。**仅作对照锚点，未做源码级补证**（OQ-2） | 官方文档级 |
| C-5 | AgentScope 现状独占优势收窄 + Java 路线成立 | ReMe（auto_memory+dream 蒸馏形态）近似独有（qwen-code 原生记忆亦含 dream/extract，形态呼应）；Qdrant 官方库模式被 Mastra（@mastra/qdrant）追平；渠道独占被 qwen-code（中文全家桶）反超、被 CoWork OS（20+ 含飞书/企微）与 Mastra（slack/discord/teams/telegram）追平。**AgentScope Java 2.0（2026-07 GA）经核实有完整官方应用层**（agentscope-service：Spring Boot dataplane/gateway/scheduler+Go controlplane+React 前端；starter 兼容 Boot 4.0.4；ReMe/Qdrant/权限/技能/调度/子代理 11 项全对齐；缺失：轻量单机骨架、桌面样板、计费事件需自封装）——「内核+云端统一 Java」路线成立（§7 方案 A′） | 源码级+官方 |
| C-6 | CoWork OS 终评 | **开源桌面 AI 工作台成品**（MIT，TS/Electron，macOS/Win/Linux headless），能力面与 UWork 产品形态最同构（多 App Profile≈单机多账号、凭证 safeStorage→keychain 逐字段加密=红线范本、usage 按 purpose 全打标、审批内联卡片+无人在场一律拒绝、20+ 渠道含飞书/企微、自定义 OpenAI 兼容 baseURL）。**但不作内核候选**：无框架/内核边界（executor.ts 45,850 行巨石与产品深耦合）、Control Plane 私有 RPC 无版本承诺无 SDK、fork 即同类竞品绑定、缺 RAG/向量检索与 UI 中文本地化。可借鉴四范本（§9） | 源码级 |
| C-7 | qwen-code 终评 | **完整 agent 平台**（Apache-2.0，TS monorepo，v0.27.1 @2026-11-09，每日 1-2 版，~7.4 万测试用例，阿里主导）：沙箱三体系（seatbelt/docker/podman/bwrap+landlock 自动回退+网络隔离）、**原生长期记忆含 dream/extract**、**10 渠道包中文全家桶**（dingtalk 8k LOC/feishu/wecom/weixin/qqbot…）、299 模型 registry（models.dev 投影）+自定义 OpenAI 兼容 baseUrl、错过补偿、CLI zh+web-shell EN/ZH 双语。缺口：无内置 RAG（仅 external-context 外部契约）、内部调用 usage 不可见（同 Mastra）、OAuth 凭证明文（MCP token 走 keychain hybrid）、CLI 单用户。集成面比 CoWork OS 开放（`qwen serve` daemon REST/SSE=官方 desktop 同构、web-shell 可组件嵌入），比 dsh 封闭（无内核组合架构）。**1.0 tag 实证：`v1.0.0-preview`（2026-11-11 10:58 打标），为精简重构线（仅 cli/core/ink-shim/resource），非主 monorepo 升版——1.0 线启动中、形态未定（OQ-10）** | 源码级 |
| C-8 | 终局路线格局与取舍轴 | 活路线五条：A（AgentScope Py 基线）/ A′（AgentScope Java 统一云端栈）/ B（dsh+补位）/ C（Mastra+补位）/ G（qwen-code+补位）；LangGraph.js（D）为对照锚点；CoWork OS 否决（范本转 §9）。终选三强 **B/C/G**，取舍轴=「治理深度（B）vs 交付广度（C）vs 中文生态与 DashScope 协同（G）vs 栈统一（A′）」；推荐与 M0 门禁退路顺位见 §7 | 分析 |
| C-9 | 成熟度排序（2026-11） | LangChain/LangGraph（GA 一年+）＞ MS AF（GA 半年）＞ AgentScope Java（GA 4 月，v2.0.4）＞ Mastra（v1 stable 两周，高频 minor）＞ CrewAI（1.15）＞ AgentScope Py（2.0.x 持续）＞ CoWork OS（0.5.x，2-6 周/版）＞ qwen-code（0.x 每日发版+1.0 重构线未定）＞ **dsh（0.2.2-rc.1 dev preview，明告 breaking）** | 官方/仓库 |
| C-10 | 形态与协议再分析结论（v3 新增） | 形态分层（库/运行时/成品）是比能力打分更优先的选型轴（§2.1）；对自研闭源商业产品而言，MIT 与 Apache-2.0 均可分发，真正的合规分水岭是「EE 付费分区是否踩线」（Mastra）与「商标面/私有协议绑定」（CoWork OS），而非 OSI 开源许可本身（§2.2） | 源码级+分析 |

---

## 2. 候选全景与分类

### 2.1 消费形态三级分类（判定轴=进程主权）

判定轴=进程主权：内核语义（会话/审批/沙箱/事件契约）由谁的代码定义、能否不 fork 上游即替换或包裹。

| 形态级 | 判定依据 | 候选 | 寄居/替换方式 | 断供自救体量 |
|---|---|---|---|---|
| **库/框架** | 宿主进程 import 包，内核语义由宿主代码组装定义；升级=包版本门；可按包 fork 替换 | Mastra、LangGraph/LangChain、MS Agent Framework、CrewAI、AgentScope（Python 与 Java 均为库形态） | import 进自有进程；按包升级/换包/单包 fork | 最小（按包 fork，单包~多包级） |
| **运行时平台** | 内核可寄居插件/profile，但会话、审批、沙箱、事件语义由上游契约定义 | DeepSeek Harness（dsh：Cordis 插件树 + profile web/headless/sdk/acp） | 插件树/profile 寄居，内核契约跟随上游 | 中等（按 seam 自建薄层，或整仓 fork 含 vendor 树） |
| **成品/产品服务** | 面向终端用户的成品，无内核边界可插拔，只能 CLI/daemon 寄居或整体 fork | qwen-code（CLI/`qwen serve` daemon + extension 机制）、CoWork OS（Electron 成品，executor.ts 45,850 行巨石、无内核边界） | qwen-code：daemon+extension 寄居；CoWork OS：仅整体 fork | 大~极大（整仓 fork；CoWork OS 巨石文件近乎不可自救） |
| 闭源产品（参照行，不计入三级） | 仅对标参考，不可构建 | Claude Cowork、Snowflake CoWork | 无（不可构建） | 无自救路径 |

> 注①（AgentScope 双重性）：AgentScope 在库形态之外同时提供官方应用骨架（`create_app` / agentscope-service），属「库 + 官方运行骨架」双列；按判定轴其内核语义仍由宿主代码组装定义，归库/框架级——§4 将其列于 Harness 类对比即取骨架形态视角，与本表归属不冲突（§4/§5 既有分组与表格维持原样）。
> 注②：§4/§5 的能力对比全部成立在这一形态分层之上；把「成品」当「框架」比较是 v2 的方法论缺陷，本版修正。
> 注③：MS AF 的 HarnessAgent 与 Mastra 的 agent harness 正向 harness 形态靠拢，但仍需宿主进程承载（侦察结论）。MS AF 因无 TS SDK，在「语言统一」动因下结构性出局，仅作对照存档。

### 2.2 开源协议与商用合规（2026-11-11 取证）

证据等级：源码级（仓库文件 file:line）＞文档级（官方 URL）＞推断；未做源码补证的条目一律标「文档级，待补证」。

| 候选 | 协议 | 证据 | NOTICE/patent 义务 | 商用分区（EE） | 商标面 | 闭源商用分发结论 |
|---|---|---|---|---|---|---|
| dsh | MIT（Copyright (c) 2026 DeepSeek） | 源码级：`LICENSE`、`THIRD_PARTY_NOTICES.md`（README.md:77 链接；生成式维护+断言校验，见 §10）；`vendor/` 下 cordis/cosmokit/group/hmr/include/loader/logger-console/schemastery/timer 共 9 包 LICENSE 全 MIT（本次已复核） | MIT 不含专利授权；需保留版权与许可声明，随附第三方声明 | 无 | 未见限制性商标声明 | **可闭源商用分发**；fork 合规成本最低 |
| CoWork OS | MIT（Copyright (c) 2025 CoWork-OSS Contributors） | 源码级：`LICENSE`；`README.md:177`（本次已复核） | 同 MIT 义务 | 无 | **风险**：「Cowork」是 Anthropic 产品名，项目自声明未获背书、权利人要求即改品牌（README.md:177） | 协议可分发，但 **fork 后必须自建品牌与命名** |
| qwen-code | Apache-2.0 | 源码级：`LICENSE`；main 无 `NOTICE`、`patches/` 仅 2 个（`@pierre+trees+1.0.0-beta.6.patch`、`ink+7.0.3.patch`）、third_party/ 无内容（本次已复核；取证记录称「third_party/ 为空」，本次复核为目录不存在，口径差异无实质影响）；**`v1.0.0-preview` tag 树内含 NOTICE＝2026-11-11 取证会话记录，本次未复核**（tag 树读取需 git，本轮禁用） | Apache-2.0 含专利授权；有 NOTICE 义务——**1.0 线第三方声明范围需跟踪（OQ-11）** | 无 | 未登记（成品寄居形态下对外露出自有产品面；推断级） | 可闭源商用分发（以履行 Apache-2.0 义务为前提） |
| Mastra | Apache-2.0（core）+ `ee/` Enterprise 区 | 源码级：`LICENSE.md:1-16`（EE 区=`@mastra/core/auth/ee`、`@mastra/core/agent-builder/ee`、`@mastra/editor/ee`，其余 Apache-2.0）；运行时 license key 门禁=`packages/_internals/auth/src/ee/license.ts`（本次已复核） | Apache-2.0 专利授权；NOTICE 按依赖清单传递 | **有**（上述三区按 `ee/LICENSE` 授权，运行时 key 门禁） | 未见限制性商标声明 | **可闭源商用，前提=产品面不启用 EE 特性**；UWork 关心的 memory/rag/server/workflows/channels/stores 未踩 EE 区（§5.1）；升级护栏流程需加「EE 边界回归检查」 |
| AgentScope Python | Apache-2.0 | PyPI 包元数据（2.0.11；2026-11-11 取证，本次已复核 pypi.org/project/agentscope） | Apache-2.0 专利授权+NOTICE | 无 | 无 | 可闭源商用分发 |
| AgentScope Java | Apache-2.0 | 源码级：仓库根 `LICENSE`（本次已复核 /tmp/agentscope-java-research） | 同上 | 无 | 无 | 可闭源商用分发 |
| LangGraph/LangChain | MIT | **文档级，待补证**（官方仓库/文档声明，未源码复核，OQ-12） | MIT 义务（文档级） | 库本体未见 EE 分区；商业面在云服务（LangSmith/LangGraph Platform）（文档级） | 未登记 | 初判可分发；源码级补证见 OQ-12 |
| MS Agent Framework | MIT | **文档级，待补证**（官方仓库/文档声明，未源码复核，OQ-12） | MIT 义务（文档级） | 无（文档级） | 未登记 | 初判可分发；OQ-12 |
| CrewAI | MIT | **文档级，待补证**（官方仓库/文档声明，未源码复核，OQ-12） | MIT 义务（文档级） | 无（文档级） | 未登记 | 初判可分发；OQ-12 |

### 2.3 点名候选澄清

- **DeepSeek Harness (dsh)**：真实。DeepSeek 官方开源，MIT，基于 Cordis 4.1.0（vendor 内置），"Everything is a Plugin"；developer preview。证据：GitHub deepseek-ai/deepseek-harness、deepseek.com/harness。
- **"CoworkOS"（初轮误判更正）**：初轮两轮检索未命中即判「查无此项目」，**该结论错误**——用户指正实为 `github.com/CoWork-OS/CoWork-OS`，2026-11-11 已克隆并完成源码级取证（§4）。教训登记：断言「不存在」前必须穷举资产（大小写变体/连字符变体），检索引擎未命中≠不存在。
- **LangChain**：真实，现状见 §5。用户语境下应同时评估 LangGraph（agent 运行时主体）。
- **Qwen Code**：真实（github.com/QwenLM/qwen-code）。**1.0 tag 实证**：远端 867 tag 中唯一 1.0 系=`v1.0.0-preview`（2026-11-11 10:58 打标），为精简重构线（仅 packages/cli、core、ink-shim/resource，npm 化，Node≥20，描述「Shared CLI and agent runtime for internal development」），非主 monorepo（22 包，v0.27.1）升版；无稳定 v1.0.0。
- **排除裁定（2026-11-11，用户裁定）**：Claude Agent SDK、OpenAI Agents SDK 不纳入候选，本报告不含其评估内容。

### 2.4 时点事实

UWork 仓库当前仅含 docs/（零代码）。AgentScope 选型尚在纸面；本次若切换，成本=设计返工。AgentScope PyPI 最新 2.0.11（2026-10-27），与 architecture.md 钉版一致；AgentScope Java 2.0 已 GA（2026-07，java.agentscope.io）。

---

## 3. 统一评估维度（由 UWork 内核需求推导）

来源：architecture.md §7 OFFICIAL-01~28 + 需求总纲 P0/P1（记忆链、本地知识库 P0·M2、自动任务 P1、专家团 P1、渠道 P2）+ 云端边界（自研模型网关=OpenAI 兼容、计费依赖 token 事件、单机多账号、凭证红线=OS 钥匙串）。

17 维度：①语言/运行时 ②形态定位 ③license/商用 ④成熟度 ⑤会话与 API 面（server/事件流/检索/持久化格式）⑥权限与沙箱 ⑦技能与 MCP 装载 ⑧上下文压缩 ⑨长期记忆 ⑩RAG/知识库 ⑪调度与后台任务 ⑫模型层（供应商/OpenAI 兼容 baseURL/thinking 控制/模型元数据）⑬token 用量事件（计费）⑭团队/子代理 ⑮消息渠道 ⑯身份与多账号 ⑰桌面形态样板。

---

## 4. Harness 运行时类对比（AgentScope / dsh / CoWork OS / qwen-code）

| 维度 | AgentScope 2.0.11（现状基线） | DeepSeek Harness 0.2.2-rc.1 | CoWork OS 0.5.62 | qwen-code 0.27.1 |
|---|---|---|---|---|
| ①语言 | Python 3.12（Java 2.0 另存在） | TypeScript，Node≥24.9 | TS，Electron，macOS/Win/Linux headless | TS monorepo，Node≥22 |
| ③license | Apache-2.0（钉版 fork 纪律） | MIT | MIT | Apache-2.0 |
| ④成熟度 | 持续迭代；升级靠 30 哨兵对冲 | dev preview，明告 breaking changes | 542 星小团队；2-6 周/版；~15.7k 测试+独立安全审计 | 阿里主导；每日 1-2 版；~7.4 万用例；1.0 重构线启动 |
| ⑤会话/API | create_app REST+SSE；SQLite 表存储 | 事件溯源 JSONL(zstd 多代迁移)+fork/resume+**FTS5 全文检索**；Typert RPC(WebSocket mux+HTTP 桥) | SQLite 单库（better-sqlite3+async worker）；多任务=队列+git worktree 隔离；Control Plane WS JSON 帧（100+ 方法，无版本承诺） | JSONL 转录+sidecar（无 SQLite）；`qwen serve` daemon 多会话 REST+SSE；ACP WS/SSE；web-shell 可组件嵌入 |
| ⑥权限/沙箱 | 询问式五档，**无进程沙箱**；BYPASS 禁用裁定 | **真沙箱**：Seatbelt/bwrap/Landlock/ACL/SSH 远程；预设 workspace-write/danger-full-access 等；审批事件 fail-closed；多根 additionalWritableRoots | 沙箱三层：sandbox-exec（Seatbelt）/Docker/Cua Space 远程（无 bwrap）；四档 Access Profile；**审批=内联卡片，无人在场一律拒绝** | **沙箱三体系**：seatbelt+docker/podman+bwrap/landlock 自动回退，`--unshare-net` 网络隔离；审批五档（PLAN/DEFAULT/AUTO_EDIT/AUTO/YOLO）+classifier |
| ⑦技能/MCP | skill_paths 固定目录+zip 导入；MCPClient Stdio/Http | 固定目录多 provider+Chokidar 热监听，**无 zip**（解包归自研安装器）；MCP；插件=npm/git bundle+市场 index | bundled JSON 技能+registry（GitHub raw 远端目录）+ZIP 导入检疫；MCP client 完整（oauth）；111 个仓内 MCP server 模板 | SKILL.md（.qwen/.agents user+project 级+pending 待确认区）+extensions（install 命令）；MCP client/host 完整（OAuth+keychain hybrid） |
| ⑧压缩 | ContextConfig，可关截断回退 | token meter 自动触发；**失败记录错误不静默截断** | 主动压缩至 55% 目标；90% 触发；6144 token 九段式摘要 | 三档阈值阶梯（默认 0.85 窗口，对齐 claude-code）；连续失败 3 次熔断、hard 档绕过；CJK 感知 |
| ⑨长期记忆 | **ReMe（auto_memory+dream）官方内置** | **无** | SQLite memory_items+Memory Repo（markdown+本地 git，git 硬化）opt-in 默认关；按 App Profile 隔离 | **原生 core/src/memory/（remember/forget/search/dream/extract）**+external-context 外部语料契约（Mem0/自建 REST/PolarDB）+opt-in Mem0 |
| ⑩RAG | **QdrantStore 官方库模式** | **无** | **无** | **无内置**（external-context Generic HTTP 契约可挂自建服务） |
| ⑪调度 | SchedulerManager+/schedule | RFC5545+跨重启+latest-only 补投；jobs 运行时 | at/every/cron+时区，jobs.json 持久化；**无错过补跑** | durable cron scheduled_tasks.json；**错过补偿存在**（missed one-shot 批量 confirm-first）；投递 target 支持渠道 |
| ⑫模型层 | 4 厂商参数；经自研网关转发 | **~40 家目录+自定义 OpenAI 兼容 baseURL+compat.thinkingFormat**；模型卡可逐字段覆盖 | 30+ 路由；**自定义 OpenAI 兼容/Anthropic 兼容 baseURL**；每会话切模型；能力元数据 registry | **自定义 OpenAI 兼容 baseUrl（modelProviders：wireApi/capabilities/generationConfig）**；thinking 统一五档+每模型 efforts/disableField；**299 模型 registry**；fastModel 侧查询 |
| ⑬token 计费 | 对话事件四类 token；**压缩/记忆等外溢调用只能估算**（EVIDENCE-10） | **usage 持久化于 assistant/message；压缩/标题调用也留痕** | usage 契约完整（cached/cacheWrite 含 5m/1h TTL）；**每次调用落 SQLite 带 purpose 标签**（内部调用全部可见）——最细 | 统一 Gemini 形态 usage 元数据（Anthropic cache 归一+provenance）；usage_record.jsonl 持久化（每模型 cached/thoughts）；**内部调用（auto-title）无独立 usage**；压缩仅暴露 compact_metadata |
| ⑭团队/子代理 | Team/Pipeline/SubAgentTemplate | 共享任务 DAG 看板+CAS revision；subagent 统一激活 API | 无团队编排面（Bot 单代理） | Agent Teams（subagent teammates）+内置子代理+agent-host 协调者↔多 daemon 长轮询 |
| ⑮渠道 | **钉钉/飞书/discord 官方包** | 无（webhook seam+GitHub 适配器） | **20+（telegram/slack/discord/whatsapp/teams/feishu/wecom/matrix/line/signal/email/imessage…）** | **10 渠道中文全家桶**：dingtalk（7,969 LOC）/qqbot/github/feishu/wecom/weixin/telegram/email/gitlab/dws；SessionRouter 持久映射+绑定会话多轮 |
| ⑯身份/多账号 | get_current_user_id override 点；产品层自建账号目录 | 匿名安装 id+launch token cookie；remote-access **RBAC 可启用**；多账号=多 DSH_HOME 实例 | **多 App Profile（各自隔离 db/凭证/渠道/技能/会话）**≈UWork 单机多账号语义；无多用户/团队账号 | CLI 单用户；managed-agent-server 承担**多租户**（Java Spring Boot：X-Qwen-Tenant-Id/MySQL/Runtime Broker K8s，云端形态） |
| ⑰桌面样板 | 无（自建 Electron） | **自带 Electron app+desktop-host+electron-updater**；官方结论：自建客户端不必 fork desktop | **Electron 成品**（daemon 内嵌/独立双形态；Tauri 无） | **Tauri 2 薄壳**（spawn serve+web-shell）+live-host（Electron 39 语音浮层）；CLI zh/zh-TW、web-shell EN/ZH |
| 凭证 | 落盘未实证（既有已知限制表） | **明文 YAML**（600 权限；keychain provider deferred；seam 可插拔） | **safeStorage→OS keychain 只封 AES data key，逐字段加密存 SQLite，无明文落盘路径**（红线范本） | OAuth `~/.qwen/oauth_creds.json` **明文**；MCP token=keychain(keytar)→0600 文件 hybrid；API key 无加密层 |

> qwen-code 1.0 事实：`v1.0.0-preview`（2026-11-11 10:58 打标）为精简重构线（仅 cli/core/ink-shim/resource，npm 化），非主 monorepo 升版；跟随其 1.0 定形前存在架构漂移风险（OQ-10）。

---

## 5. 编排 SDK 类对比（LangGraph / Mastra / MS AF / CrewAI）

| 维度 | LangChain 1.4/LangGraph 1.2（JS 1.6/1.7） | Mastra v1 stable | MS Agent Framework 1.0 | CrewAI 1.15 |
|---|---|---|---|---|
| ①语言 | Py+JS 双 GA | TS | .NET/Py（Go preview，**无 TS**） | Py |
| ③license | MIT | Apache-2.0（ee 例外） | MIT | MIT |
| ④成熟度 | GA 2025-10，最久 | **v1 2026-10-28（两周）** | GA 2026-04-03 | 持续 |
| ⑤会话/API | 开源库无 server；自托管 LangGraph Server 免费（threads/runs REST+SSE+cron）**需 Postgres/Redis** | **自带 Server（REST/SSE）+Studio；纯 LibSQL 即可跑（无 PG/Redis 强制，补证更正）** | 无本地 server（Foundry 托管） | 无 server |
| ⑥权限/沙箱 | interrupt HITL；**无进程沙箱** | requireToolApproval+suspend/resume 审批端点；**进程沙箱 seatbelt/bwrap（local-sandbox.ts，补证更正）** | 审批+standing rules（harness 默认启用）；无沙箱 | human_input；无沙箱 |
| ⑦技能/MCP | MCP 一等；**create_agent 无原生技能装载**（Deep Agents 才有 SKILL.md） | MCP 完整；**SKILL.md 装载（workspace/skills，补证更正）** | MCP 原生+**Agent Skills 装载**（.NET 默认/Py opt-in） | MCP 演进中；技能=tools |
| ⑧压缩 | SummarizationMiddleware | 有（处理器面） | harness 内 | 无内置 |
| ⑨记忆 | Store+LangMem | **working+semantic recall 内置** | ChatHistoryMemoryProvider（**Py 未提供**）+file | **统一 Memory 类内置** |
| ⑩RAG | 组件化+Deep Agents file_search | **内置（含 GraphRAG/Vector Query Tool）；Qdrant/pgvector 等官方 store（补证更正）** | 向量 store 抽象+harness RAG | **Knowledge 内置（ChromaDB）** |
| ⑪调度 | Server cron（需 PG/Redis）；开源库无 | **workflows/agent cron 内置** | 无（靠 Foundry/外部） | OSS 无（Platform Triggers） |
| ⑫模型层 | init_chat_model 数十家+自定义 base_url+reasoning_effort 近似统一+**model.profile 元数据** | AI Gateway 40+（AI SDK 生态）+自定义 baseURL | OpenAI 系可自定义 endpoint，**无通用兼容层** | LiteLLM+自定义 baseURL |
| ⑬token 计费 | usage_metadata 标准；**流式累计重复坑 #30429** | **流式 usage+TokenCostControl 限额；内部调用（标题/摘要/记忆抽取）无 usage 输出，仅 observability span 可见（补证）** | 流式 token_usage | usage_metrics **汇总粗粒度** |
| ⑭团队/子代理 | supervisor/swarm 官方包+SubAgentMiddleware | networks/supervisor/subagents | Workflows+background agents | Crew 流程+Flows |
| ⑯多账号 | 无（自建） | 无（自建） | 云身份（Entra/Foundry） | 无 |
| ⑰桌面 | 无（Studio 仅调试 IDE） | **Electron 可内嵌本地 server** | 无 | 无 |

### 5.1 Mastra 源码级补证要点（2026-11-11，修正上表文档级结论）

- **补证更正（上表已同步标注）**：进程沙箱 seatbelt/bwrap 存在（core/src/workspace/sandbox/local-sandbox.ts:8-9）；SKILL.md 装载存在（core/src/workspace/skills/）；Qdrant/pgvector 官方 store 存在（stores/qdrant）；Server 纯 LibSQL 可跑（pubsub 默认 InMemory，无 PG/Redis 强制）。
- **渠道**：内置 slack/telegram/teams/discord（channels/）；**钉钉/飞书不存在**——UWork P2 渠道 seam 需自建。
- **记忆形态**：thread/resource 两级（resourceId 可承载空间隔离语义）；working memory+semantic recall 默认关（lastMessages=10）；另有 observational-memory 处理器族——**与 ReMe「auto_memory+dream 蒸馏」形态不同**，P0 记忆链裁定若选 Mastra 需按新形态重新裁定（OQ-7）。
- **计量缺口**：标题/摘要/记忆抽取等内部调用不输出 usage（仅 observability span）——缓解=UWork 全量调用经云端网关计量（网关侧完整），内核侧仅展示口径受损。
- **会话检索**：无 FTS/全文检索等价物（dsh 有 SQLite FTS5）——会话列表/历史搜索需自建。
- **成熟度风险**：@mastra/core 已至 1.82.x，~2 minor/周，core CHANGELOG 1.0 以来 9 处 BREAKING 标注；docs 40 个页面含 experimental 标注；ee 边界小（memory/rag/server/workflows/channels/stores 均不踩 EE，仅 ee/ 目录与 auth/agent-builder/editor 的 ee 入口）。

---

## 6. 与 UWork P0/P1 的碰撞点

### 6.1 Harness 类

| 碰撞点 | 现行裁定 | AgentScope | dsh | CoWork OS | qwen-code |
|---|---|---|---|---|---|
| P0 记忆链（ADR-007 ReMe auto_memory+dream，按空间目录） | 官方内置 | ✅ | ❌ | ⚠️ memory_items+opt-in Memory Repo（按 Profile 非按空间） | ✅ 原生记忆含 dream（形态需 M0 核实） |
| P0·M2 本地知识库（US-CLI-75/76，Qdrant path，零自研管线） | 官方库模式 | ✅ | ❌ | ❌ | ❌（可经 external-context 契约挂自建服务） |
| 单机多账号（accounts/{key} 隔离、按账号计费） | 产品层目录模型 | ⚠️ override 点 | ⚠️ 多实例 | ✅ 多 App Profile（最接近） | ❌（managed 多租户为云端形态，不同源） |
| 凭证红线（OS 钥匙串，禁明文落盘） | M0 实测+禁用条款 | ⚠️ 落盘未实证 | ⚠️ 明文 YAML（seam 补位） | ✅ keychain 范本 | ⚠️ OAuth 明文（MCP token 已有 keychain hybrid 范式） |
| 渠道（P2 延后，留 seam） | OFFICIAL-21 seam | ✅（钉/飞/discord） | ⚠️ webhook seam | ✅ 20+ 含钉飞 | ✅ 10 渠道中文全家桶 |
| 计费对账（用量回传与调用链同设计，HAZARD-22） | 链路内结算 | ⚠️ 外溢调用估算 | ✅ 全留痕 | ✅ purpose 打标最细 | ⚠️ 内部调用不可见（usage_record 汇总为准） |

### 6.2 编排 SDK 类

| 碰撞点 | Mastra | LangGraph | MS AF | CrewAI |
|---|---|---|---|---|
| P0 记忆链 | ✅（形态不同，需重裁 OQ-7） | ✅ Store+LangMem | ⚠️ Py 缺 | ✅ |
| P0·M2 本地知识库 | ✅（Qdrant 官方 store，管线自组） | ⚠️ 组件自组 | ⚠️ 抽象（Qdrant provider 未核实） | ⚠️ ChromaDB |
| 单机多账号 | ❌（单 resourceId） | ❌ | ❌ | ❌ |
| 凭证红线 | 自建面小 | 自建面小 | — | — |
| 渠道 | ⚠️ slack/discord/teams/telegram，无钉飞 | ❌ | ❌ | ❌ |
| 计费对账 | ⚠️ 内部调用不可见 | ⚠️ 流式去重坑 | ✅ | ⚠️ 汇总粗 |

---

## 7. 组合方案（供后续裁定，本轮不拍板）

- **方案 A：维持 AgentScope Python（基线不变）**。0 返工；动因①（TS 统一）不满足、动因②不满足；沙箱缺失、模型覆盖 4 家、外溢调用计费估算三项弱点保留。
- **方案 A′：AgentScope Java 2.0 统一后端栈**。内核+云端统一 Java（官方 agentscope-service 应用层 + Spring Boot starter 兼容 Boot 4.0.4；11 项能力全对齐，含 ReMe/Qdrant/权限/技能/调度/子代理与钉飞渠道）；GA 4 个月（v2.0.4），Apache-2.0。代价：**桌面轻量宿主需自建**（service 面向分布式部署，需从 service-dataplane 裁剪或内嵌 Spring Boot，内存/启动开销待实测 OQ-9）；无 Electron 样板；计费事件需在 ChatUsage 流上自封装；「UI TS+内核 Java」不满足动因①的字面（但消灭 Python 栈）。
- **方案 B（倾向推荐）：dsh 内核 + 补位薄层**。动因①②全满足；治理/计费/会话事件面全候选最深（usage 全留痕、审批审计事件、事件溯源+FTS5）。补位清单：记忆薄层（Qdrant path 模式照搬+ReMe 思路平移，或包 Mastra observational-memory/LangMem 作 Cordis 插件内库层）、RAG 薄层（同模式）、多账号=DSH_HOME/profile 编排层、**钥匙串 credentials provider 自建**（seam 契约清晰，官方已留位，估 150-250 行级）。M0 门禁 1→3（dsh 空跑 / 记忆 PoC / RAG PoC）；哨兵扩到 session 格式版本+Typert 协议面。内核自研预算 3.5k → **约 7~10k 行**；ADR-002/007/013 周边重写。最大风险=0.2.x dev preview，由 M0 门禁裁决。
- **方案 C：Mastra 内核 + 补位薄层**。P0 记忆/RAG 官方内置（直接落地，**但记忆形态与 ReMe 不同，dream 蒸馏裁定需重开 OQ-7**）；server/沙箱/技能/cron/渠道（非钉飞）官方内置。补位清单：多账号身份（单 resourceId 上层封装）、内部调用计量汇聚（或接受网关侧为准）、会话全文检索自建、Electron 集成层自建、钉飞渠道（P2）。内核自研预算 **约 5~8k 行**。风险：高频版本 churn（~2 minor/周+9 BREAKING，需锁版本+升级护栏流程）。
- **方案 G：qwen-code daemon 内核 + 补位薄层**。`qwen serve`（REST/SSE daemon）作内核+自建 Electron 客户端（官方 desktop 同构）或 web-shell 组件嵌入；动因①满足、②部分满足（阿里生态与 DashScope 协同）。补位清单：RAG 内置缺（external-context 契约挂自建 Qdrant 服务或做 extension）、内部调用计量、OAuth 凭证钥匙串化（参照其 MCP token 的 keychain hybrid）、单机多账号编排。内核自研预算 **约 5~8k 行**。独特收益：中文渠道全家桶（P2 提前解锁）、中文 i18n 现成、原生记忆含 dream（与 P0 记忆链形态呼应）、沙箱三体系、299 模型 registry、错过补偿。风险：0.x 每日发版、SDK experimental 无版本化承诺、**1.0 重构线形态未定**（架构漂移）、巨石文件、maintainer-only 贡献门禁（补位薄层可能受其门禁约束）、managed 多租户与单机多账号语义不同源。
- **方案 D（对照锚点）：LangGraph.js + 产品面全自研**。生态与双语言最稳；server 依赖 PG/Redis 与 Electron 分发冲突；预算 15k+（未做源码级补证，OQ-2）。
- **否决存档：CoWork OS**——成品同构但无内核边界（§4）：黑盒托管绑死私有协议+竞品上游漂移风险，fork 整仓剥离成本极高且巨石文件违反代码治理纪律；缺 RAG 与中文 UI。其范本转入 §9。

### 7.1 自研产品选型准则（五问，v3 新增）

> 逐方案按五问给判定；行数预算沿用本节各方案既有正文，不重复展开。此为准入筛与排序工具，**不是本轮拍板**。

| 问 | A（AgentScope Py） | A′（AgentScope Java） | B（dsh） | C（Mastra） | G（qwen-code） | D（LangGraph，对照） |
|---|---|---|---|---|---|---|
| ①进程主权 | 库形态：内核语义由宿主代码定义，主权自持 | 库形态：同左；承载面=自建桌面宿主 | 运行时平台：交出内核契约定义权（会话/审批/沙箱/事件=dsh 契约），以插件/profile 寄居、不 fork | 库形态：主权自持（server 亦由库自组） | 成品寄居：daemon 即交出进程主权；extension 面受上游门禁 | 库形态：主权自持 |
| ②协议合规 | Apache-2.0，无 EE 分区（§2.2） | Apache-2.0，无 EE 分区（§2.2） | MIT，无 EE；保留声明即可，fork 合规成本最低（§2.2） | Apache-2.0 **有 EE 分区**：须不启用 EE 特性+升级护栏加「EE 边界回归检查」（§2.2） | Apache-2.0；NOTICE 义务，1.0 线跟踪（OQ-11） | MIT（文档级，OQ-12） |
| ③上游漂移与断供自救 | 包级 fork 体量最小；上游 2.0.x 持续迭代 | 同左（Java 线 GA 4 月） | dev preview 明告 breaking；自救=按 seam 自建薄层或整仓 fork（vendor 树随行，中等体量） | 漂移最快（~2 minor/周+9 BREAKING）；自救=锁版本+按包 fork（体量小） | 每日发版+1.0 重构线未定+maintainer-only 贡献门禁；自救=整仓 fork（体量大、巨石文件） | GA 一年+最稳；包级 fork（文档级） |
| ④缺口补位成本 | 0（基线不动） | 桌面宿主自建（量待 OQ-9） | ≈7~10k 行 | ≈5~8k 行 | ≈5~8k 行 | ≈15k+ |
| ⑤生态耦合 | 模型 4 厂商经自研网关；钉/飞/discord 官方渠道包；Py 栈与 TS 客户端异构 | Java 统一云端栈；模型/渠道面同 A；消灭 Python 栈但不动因①字面 | ~40 家模型+OpenAI 兼容网关同构；无钉飞（webhook seam 自建）；TS 全栈满足动因① | AI Gateway 40+（AI SDK 生态）；无钉飞；TS | DashScope/阿里协同最紧（299 registry+中文渠道全家桶+i18n 现成）；OpenAI 兼容 baseUrl 可挂自研网关 | 生态最稳，但 server 依赖 PG/Redis 与桌面分发冲突 |

> 取舍要点：终选三强 **B/C/G**，取舍轴=「治理深度（B）vs 交付广度（C）vs 中文生态与 DashScope 协同（G）vs 栈统一（A′）」。UWork 的差异化卖点（本地安装制、可治理、计费对账）与 dsh 强项重叠度最高且动因①②同时满足，故 B 倾向推荐；G 的记忆/渠道/i18n 现成度最高但上游治理可控性最差（门禁+1.0 重构+每日发版+无 API 承诺），其独有风险须 M0 PoC 验证；C 以更小自研面为诱惑，代价是版本 churn 与记忆形态裁定重开。三者的 dev-preview/高频发版风险统一由 M0 PoC 门禁裁决，门禁红按 B→G→C 顺位退，沉没成本仅 PoC 本身。
> **v3 主权视角重排（§7.1 五问映射）**：在自研产品主权视角（五问①）下重排权重——库形态（A/A′/C）主权权重上升：内核语义由自有代码定义，断供自救=按包 fork；运行时寄居（B=dsh）为折中：拿到治理深度与事件面，交出内核契约定义权，自救路径=按 seam 自建薄层或整体 fork（MIT 使 fork 合规成本最低）；成品/产品服务形态风险后置：G（qwen-code）以 daemon 寄居即交出进程主权，CoWork OS 维持否决、只留范本（§9）。能力视角（上文 B 倾向推荐）与主权视角（库形态抬升）两轴并陈——**此为分析结论排序，不是本轮拍板**，终选与权重留待后续裁定轮。

---

## 8. 未核实项与限制（OQ）

| # | 项 | 状态（2026-11-11） | 触发条件 |
|---|---|---|---|
| OQ-1 | dsh `.credentials.yaml` 是否明文 | **已关闭：明文 YAML**（refs 节明文存 API key；600 权限；诊断不回显值；README 明示 OS-keychain provider 官方 deferred、同 UID 进程可读）→ 补位项=自建钥匙串 credentials provider（seam 可插拔） | 方案 B 入选后进 SELFBUILD 清单 |
| OQ-2 | 文档级候选的源码级补证覆盖 | **Mastra/CoWork OS/qwen-code 已源码级；LangChain/LangGraph、MS AF、CrewAI 仍文档级** | LangGraph/MSAF/CrewAI 入围主候选时补证 |
| OQ-3 | AgentScope Java 应用骨架 | **已关闭：存在**（agentscope-service：Spring Boot dataplane/gateway/scheduler+Go controlplane+React 前端；starter BOM=Boot 4.0.4；11 项能力全对齐；缺轻量单机骨架/桌面样板/计费事件自封装） | 方案 A′ 入选后实测 OQ-9 |
| OQ-4 | dsh 多实例（多账号）的内存/端口开销 | 未关闭 | 方案 B 设计轮 |
| OQ-5 | LangGraph Server 自托管在 Electron 内的体积/运维实测 | 未关闭 | 方案 D 入围 |
| OQ-6 | Mastra breaking 节奏 | **已关闭：~2 minor/周，core 1.0 以来 9 处 BREAKING，docs 40 页含 experimental**——风险定级=高频次+中破坏，需锁版本+升级护栏流程 | 方案 C 入选即执行 |
| OQ-7 | Mastra observational-memory 能否承载 ReMe 式 dream 蒸馏（auto_memory+夜间整合） | 未关闭——两形态不同（§5.1），方案 C 需重开 P0 记忆链裁定 | 方案 C 入选 |
| OQ-8 | dsh 钥匙串 credentials provider 自建工程量 | 未关闭——seam 契约清晰（set/unset/describe/records），初估 150-250 行级 | 方案 B 入选后进 SELFBUILD |
| OQ-9 | AgentScope Java 桌面轻量宿主开销（service-dataplane 裁剪 vs 内嵌 Spring Boot：内存/启动/分发体积） | 未关闭 | 方案 A′ 入选 |
| OQ-10 | qwen-code 1.0 重构线定形 | **部分关闭：`v1.0.0-preview` tag 实证（2026-11-11，精简重构线 cli/core/ink-shim/resource，非主 monorepo 升版）；1.0 最终形态未定** | 方案 G 入选则 M0 前跟踪其 1.0 定形 |
| OQ-11 | qwen-code v1.0.0-preview 线的 NOTICE/第三方声明范围（main 无 NOTICE、tag 树内含 NOTICE——后者为 2026-11-11 取证会话记录，本次未复核，§2.2；1.0 定形时一并跟踪） | 未关闭 | 方案 G 入选 |
| OQ-12 | LangGraph/MSAF/CrewAI 的 LICENSE 与贡献门禁源码级补证（§2.2 三条文档级行） | 未关闭 | 三者任一入围 |

---

## 9. 可借鉴实现范本（跨候选，转入 UWork 设计资产）

| 来源 | 范本 | 适用 |
|---|---|---|
| CoWork OS | 凭证：Electron safeStorage→OS keychain 只封 AES-256-GCM data key，逐字段加密存 SQLite，无明文落盘路径（docs/secrets-encryption.md:8-13） | 凭证红线实现的直接参照（无论选哪条路线） |
| CoWork OS | 计量：每次模型调用落 SQLite 行带 `source_kind/source_id/purpose`（llm/usage-telemetry-sql.ts:10-14），内部调用全部打标 | 内核侧计量打标设计（对账三口径的客户端侧） |
| CoWork OS | 审批：会话内联审批卡片（Deny/Allow-once/Always）+无人在场一律拒绝（fail-closed） | 审批交互与安全默认语义 |
| CoWork OS | 多 App Profile（各自隔离 db/凭证/渠道/技能/会话，ProfileManager.ts:14-20） | 单机多账号目录/隔离模型 |
| qwen-code | MCP token 的 keychain(keytar)→0600 文件 hybrid（hybrid-token-storage.ts:18-26） | TS 内核钥匙串降级策略 |
| qwen-code | external-context 外部 RAG 契约（MCP context_search/context_remember+UserPromptSubmit 召回） | 内核-本地知识库服务的接缝设计 |
| qwen-code | model-registry.json（models.dev 投影 299 模型+能力声明） | 模型能力元数据的生成式维护模式 |
| qwen-code | channels SessionRouter（chatId→sessionId 持久映射+门控） | P2 渠道 seam 的会话绑定设计 |
| dsh | credentials seam 可插拔位（官方明示 keychain provider deferred，README Known Limitations） | 方案 B 的钥匙串 provider 自建落点 |
| dsh | session 格式多代迁移链（vN→vN+1 逐级迁移，committed generation 不可改名） | 会话持久化格式演进策略 |
| Mastra | observational-memory 处理器族 | 方案 C 的记忆链形态验证对象 |
| AgentScope Java | agentscope-service 参考架构（dataplane/gateway/scheduler 分层） | 方案 A′ 的桌面宿主裁剪起点 |

---

## 10. 证据索引

- AgentScope：pypi.org/project/agentscope（2.0.11 @2026-10-27）、java.agentscope.io（v2 GA 2026-07）、既有 OFFICIAL-01~28 取证（architecture.md §7，2.0.9 实装）
- dsh：/tmp/dsh-research（shallow clone @2026-11-11）；github.com/deepseek-ai/deepseek-harness、deepseek.com/harness；关键文件：docs/architecture.md、docs/api-gateway.md、docs/subsystems/*（permission-presets/approval/sandbox/skills/workspace/schedule/working-directory）、packages/llm/llm/src/types.ts:182-196、packages/llm/llm-pi-ai/README.md、packages/api/remote-access/README.md、apps/desktop/README.md、root package.json:4-9
- 补证轮（2026-11-11）：
  - Mastra：/tmp/mastra-research（shallow clone）；github.com/mastra-ai/mastra；关键文件 packages/core/src/memory/memory.ts:94-97、core/src/workspace/sandbox/local-sandbox.ts:8-9、core/src/workspace/skills/、stores/qdrant、packages/server/src/server/handlers/agents.ts:2094+、core/src/workflows/scheduler/scheduler.ts:21-23、llm model.loop.ts:372-423、LICENSE.md:6-12、npm 版本曲线（1.33.0→1.38.0，5 周）
  - AgentScope Java：/tmp/agentscope-java-research（shallow clone）；api.github.com/repos/agentscope-ai/agentscope-java（6323 stars，v2.0.4 @2026-10-08）；java.agentscope.io/v2；agentscope-dependencies-bom/pom.xml:107（Boot 4.0.4）；ChatUsage.java:23-80
  - dsh 凭证：packages/credentials/credentials-local/README.md（明文 refs+600 权限+keychain deferred 原文）、src/index.ts
  - CoWork OS：/tmp/coworkos-research（shallow clone）；github.com/CoWork-OS/CoWork-OS；关键文件 src/electron/agent/executor.ts（45,850 行）、daemon.ts（21,126 行）、control-plane/protocol.ts:235-460、llm/usage-telemetry-sql.ts:10-14、llm/openai-compatible-provider.ts:147-223、utils/safe-storage.ts:20-38、docs/secrets-encryption.md:8-13、docs/access-profiles.md、docs/memory-repo-phase1-design.md:3、profiles/ProfileManager.ts:14-20、gateway/channels/（20+）、CHANGELOG.md:21-582
  - qwen-code：/tmp/qwencode-research（shallow clone @默认分支 v0.27.1）；github.com/QwenLM/qwen-code；tag 取证=git ls-remote（867 tags，唯一 1.0 系=v1.0.0-preview）+git show v1.0.0-preview:package.json（name=qwen-code/1.0.0/「Shared CLI and agent runtime for internal development」）；关键文件 core/src/services/sessionService.ts、core/src/memory/（dream/extract）、core/src/config/approval-mode.ts:8-12、sandbox/execute-sandbox.ts:21-38、bwrap-execution.ts:88-99、core/src/services/cronScheduler.ts:160-166、models/types.ts:80-110、providers/presets/custom-provider.ts、usageHistoryService.ts:37-60、chatCompressionService.ts:107-136、channels/base/src/SessionRouter.ts:18-60、cli/src/serve/run-qwen-serve.ts、web-shell/README.md（renderManagedAgentWebShell）、desktop/README.md（Tauri 2）、managed-agent-server（Spring Boot 多租户）、CHANGELOG.md:15-1303
- 协议合规核查（2026-11-11 取证，v3 合入所引；除注明外本次已复核对应 /tmp 取证目录）：
  - dsh：/tmp/dsh-research `LICENSE`（MIT，Copyright (c) 2026 DeepSeek）、`THIRD_PARTY_NOTICES.md`（README.md:77 链接；生成式维护流程=`.agents/notes/implemented/process/2026-07-30-generated-third-party-notices.md`，断言校验=`python/sdk/tests/test_release_version.py:170,176-178`）；`vendor/` 下 cordis/cosmokit/group/hmr/include/loader/logger-console/schemastery/timer 共 9 包 LICENSE 均 MIT（源码级，本次已复核）
  - CoWork OS：/tmp/coworkos-research `LICENSE`（MIT，Copyright (c) 2025 CoWork-OSS Contributors）、`README.md:177`（「Cowork」为 Anthropic 产品名、未获背书、权利人要求即改品牌——原文）（源码级，本次已复核）
  - qwen-code：/tmp/qwencode-research `LICENSE`（Apache-2.0）、main 无 `NOTICE`、`patches/` 仅 2 个（`@pierre+trees+1.0.0-beta.6.patch`、`ink+7.0.3.patch`）、third_party/ 无内容（源码级，本次已复核；取证记录称「third_party/ 为空」，本次复核为目录不存在，口径差异无实质影响）；**`v1.0.0-preview` tag 树内 NOTICE＝2026-11-11 取证会话记录，本次未复核**（tag 树读取需 git，本轮禁用；跟踪入 OQ-11）
  - Mastra：/tmp/mastra-research `LICENSE.md:1-16`（EE 区清单：`@mastra/core/auth/ee`、`@mastra/core/agent-builder/ee`、`@mastra/editor/ee`，区外 Apache-2.0）、`packages/_internals/auth/src/ee/license.ts`（运行时 license key 门禁）（源码级，本次已复核）
  - AgentScope：Python=PyPI 元数据（Apache-2.0，2.0.11 @2026-10-27；2026-11-11 取证，本次已复核 pypi.org/project/agentscope）；Java=/tmp/agentscope-java-research 仓库根 `LICENSE`（Apache-2.0）（源码级，本次已复核）
- 文档级候选（未源码级，OQ-2）：
  - LangChain/LangGraph：langchain.com/blog/langchain-langgraph-1dot0、docs.langchain.com（middleware/memory/agentic-rag/cron-jobs/deploy-standalone-server）、github.com/langchain-ai/langchain/issues/30429、issue #34548
  - MS AF：devblogs.microsoft.com/agent-framework（1.0 GA）、learn.microsoft.com/agent-framework（harness/skills/tool-approval/memory/vector-stores）
  - CrewAI：docs.crewai.com（memory/knowledge/mcp/crews）、releases

---

## 11. AgentScope 2.0.12 复核（2026-11-18 追加）

> 按裁定「原文按取证时点保留、不改写」追加。本节只复核本报告**涉及 AgentScope 的时点事实与维度结论**在钉版切到 2.0.12 后是否仍成立；对 dsh / CoWork OS / qwen-code / Mastra 等候选的取证未重做，其结论不受影响。核证方式=PyPI sdist 两版全树静态比对 + 官方文档站，未运行代码。变更全貌与自研替代评估见 [research-kernel-upgrade-2.0.12-2026-11.md](research-kernel-upgrade-2.0.12-2026-11.md)。

### 11.1 时点事实更正

| 本报告原文（2026-11-11 取证） | 2026-11-18 现状 |
|---|---|
| §2.4「AgentScope PyPI 最新 2.0.11（2026-10-27），与 architecture.md 钉版一致」 | PyPI 最新=**2.0.12（2026-11-16）**，architecture.md 钉版已同步切至 2.0.12。相邻版本间隔 20 天，可作为 §4 ④成熟度的迭代速度实测值 |
| §4 表列名「AgentScope 2.0.11（现状基线）」 | 基线现为 2.0.12；下表逐项复核后，**该列结论无一翻案** |
| §10 证据索引「Python=PyPI 元数据（2.0.11 @2026-10-27）」 | 已在 2.0.12 复核：许可仍 Apache-2.0（`license_expression`）、`requires_python>=3.11` 未变；核心依赖新增 `referencing`，`dashscope` 收紧为 `>=1.20.0`、`google-genai>=3.3.0`、realtime extra `websockets>=14`；wheel 1.41MB→1.57MB |

### 11.2 逐维度复核

| 维度 | 2.0.12 复核结果 | 对本报告结论的影响 |
|---|---|---|
| ④成熟度 | 基础 30 项检查（28 个 API 符号 + `skill_paths`/`default_mcps`）在 sdist 导出面**全部命中**；公开导出符号 +62/−1，源码文件 502→530（删除 0）；`create_app` 仅新增 1 个可选形参；HTTP 路由删 1（2.0.11 已 `deprecated` 的按服务器路径导入技能端点）增 18 | 「持续迭代 + 升级靠哨兵对冲」的定性**成立且获得一次实测样本**：一次 minor 升级的公开面回收成本≈0。但符号命中≠桌面可运行，architecture §8 的行为验证一项未做 |
| ⑤会话/API | `create_app` REST+SSE 与 SQLite 表存储不变；官方表 13→14（新增 `voice_profiles`，`app/storage/_sql/_tables.py`），SQL 迁移链 +1 档 | 结论不变；仍**无全文检索**（对 dsh 的 FTS5 差距未缩小） |
| ⑥权限/沙箱 | 仍无进程沙箱；收紧点=复合命令按**每个子命令**匹配规则、自动放行要求每个子命令都是文件命令 | **与 dsh / CoWork OS / qwen-code 的真沙箱差距未缩小**；我方 ADR-006「禁 BYPASS、如实披露读范围」的口径继续有效 |
| ⑦技能/MCP | `skill_paths` 固定目录 + 种子/运行副本机制仍在；官方**删除**按服务器路径导入技能的 HTTP 端点，替代为上传目录/装用户已有两条；`SKILL.md` 读取与 frontmatter 校验下沉官方共享安装器 | 「zip 导入」自始至终是我方安装器职责，未变；CoWork OS 的「ZIP 导入检疫」仍是官方内置，该维度相对位置不变 |
| ⑧压缩 | `ContextConfig` 与可关截断回退未变（触发比上限 0.9 同旧取证） | 不变 |
| ⑨长期记忆 | ReMe 仍官方内置（其他候选仍无同等承载）；但 dream 管线**删除兴趣主题步骤**、内部模型调用的思考开关改由厂商默认 | 「自进化 MVP 载体=ReMe 链」的选型结论**不变**；记忆链 token/延迟实测需重做 |
| ⑩RAG | `QdrantStore` 官方库模式仍在，并新增多库检索逐个失败隔离、按集合度量归一分值方向 | AgentScope 在本维度的**相对优势增强**（对照列四家仍为「无」） |
| ⑪调度 | `SchedulerManager` + `/schedule` 未变；新增的后台任务端点是**只读观测**（官方 docstring 原文：read-only endpoints for task observability） | 「错过对账/补跑仍需自研」的结论**不变**，且已核清官方边界 |
| ⑫模型层 | 思考开关三态化（未配置不下发）覆盖各适配器；新增 ASR/TTS/实时语音模型类 | 「4 厂商参数 + 经自研网关转发」定性不变；**本轮未复核**是否新增自定义 OpenAI 兼容 baseURL，对 dsh/qwen-code 的目录广度差距按旧口径看待，需另行实测 |
| ⑬token 计费 | 对话事件四类 token 未变；实时语音的 `SessionUsageEvent` 属语音会话事件，**不是计费事件面** | **EVIDENCE-10 的核心结论不变**：压缩/记忆等内部调用仍只能估算，计量必须在网关闭合 |
| ⑭团队/子代理 | `TeamRecord`/`TeamMember`/`TeamPipeline`/`SubAgentTemplate` 符号仍命中 | 不变 |
| ⑮渠道 | 钉钉/飞书/discord 官方包在 **2.0.11 已存在**（本轮曾把渠道相关 PR 误读为 2.0.12 新增，已按双版比对排除）；2.0.12 未新增渠道 | 不变 |
| ⑯身份/多账号 | 身份面仍是 `x-user-id` 头，官方 API reference 自述该头为临时方案、将被 JWT 替换；`get_current_user_id` 仍非包导出面（`app/deps.py:35`，两版同） | 「产品层自建账号目录」结论不变；官方已表态方向，我方本地身份桥（SELFBUILD-09）保留且未来可对接 JWT |
| ⑰桌面样板 | 仍无官方桌面宿主 | 不变 |

### 11.3 2.0.12 新增能力落在本报告 17 维度之外

聊天队列与 Steering、客户端声明外部工具（含内置 `AskUser`）、ASR/音色克隆/实时语音，均是本报告维度表未覆盖的新面：**不影响选型排序**（这些不是 AgentScope 相对落后的维度），但会改变「哪些东西需要自研」的估算，已单独落在升级报告 §5 机会矩阵与 §6 待裁定表（D-1~D-7）。

### 11.4 未复核项

AgentScope Java 是否已有与 Python 2.0.12 对等的版本线未复核（§7 方案 A′ 的前提）；新增依赖在信创/政务离线源的可用性未核。
