# 知识库功能体验问题调研报告（2026-12）

> 元信息：日期=2026-12-24｜类型=调研报告（证据级）｜状态=**待用户裁定**（本报告只做诊断与证据归拢，不承载目标设计；目标信息架构、接口草案、待回写清单与分阶段实施见 [knowledge-base-ux-2026-12.md](../plans/knowledge-base-ux-2026-12.md)）
> 调研触发：用户反馈「知识库功能太拉胯，对用户非常不友好（模型、索引、切片等不应该显示给用户，都应该是默认的系统行为）。用户能够感知的只有拥有的知识库、每个知识库中的文档、文档的阅读或预览和文档的复制/下载、删除等功能。不要把技术性的东西交给用户！」
> 调研方法：① 现状代码核证（渲染层页面与测试、主进程 IPC、内核知识库模块与本地端点）；② 正典核证（软件设计 §8.12/§8.13/§8.19、§9.11、client-ui、术语表、三端故事）；③ 钉版 AgentScope 2.0.12 官方知识库路由与服务源码核证（判断哪些能力已具备、无需自研）；④ 参考产品截图对照（Qoder 知识库五张）与本机「资料空间」技能说明的交互对照。
> 证据纪律：结论均给出代码文件或正典 § 号；截图证据以文字描述归拢，不链接仓外文件；未核实项在 §8 显式列出；本次只读调研，未改动任何代码与正典。

---

## 1. 结论速览

| # | 问题 | 结论 | 证据等级 |
|---|---|---|---|
| C-1 | 用户当前能看到多少技术概念 | **20 项**。模型 ID、来源档位、向量维度、建库锁定说明、库级索引状态、块数、文档状态机阶段、重建索引入口、建库模型只读区、失败原文等全部在界面上 | 源码级 |
| C-2 | 用户想要的能力有多少是缺的 | **10 项缺失**：文档阅读/预览、下载、复制、单文档删除、库重命名与简介、按名筛选、失败重试、状态自动刷新、导入格式提示不准、导入载荷无上限提示 | 源码级 |
| C-3 | 缺失能力是否需要自研 | **大部分不需要**。官方 2.0.12 已提供文档删除、原件流式读取、下载令牌、库改名与简介、文档名筛选、批量状态查询、支持类型清单；文本视图可复用既有附件解析桥接 | 源码级 |
| C-4 | 哪些能力官方没有 | **文档重命名、文档移动**（官方文档面只有列表、状态、上传、删除、原件读取、下载令牌、块浏览）；整库重建是内核自研保留件 | 源码级 |
| C-5 | 知识库现在能用在对话里吗 | **不能**。会话挂库字段只有内核读取与测试写入，客户端零入口；用户建完库、导完文档后没有任何界面把它挂到会话 | 源码级 |
| C-6 | 合规告知能不能删 | **不能删，只能改措辞**。平台向量模型路径的「外发内容／目标服务／费用」分别明示与确认门是需求判据（US-CLI-75）与内核保留件（§8.19.2 第 3 条），未确认零落盘 | 源码级＋正典 |
| C-7 | 改造的硬约束有哪些 | 本地库＋云嵌入检索、模型网关唯一出网点、日志与诊断零正文、内核单文件 ≤400 行、测试映射门、渲染层零 electron、官方能力优先、预览协议仅服务已登记附件、停靠区仅任务路由挂载 | 正典＋护栏脚本 |
| C-8 | 参考产品可借鉴什么 | 两级信息架构（列表→详情）、详情「左列表＋右阅读区」、阅读区工具（预览/原文切换、复制、下载）、列表项「···」菜单、卡片信息密度、按名搜索、添加入口聚合；**不借鉴**分享/精选/关联工作区/数据源/文件夹/面包屑 | 截图对照 |

---

## 2. 现状：数据模型、接口与信息架构

### 2.1 内核（账号级本地知识库）

| 面 | 现状 | 出处 |
|---|---|---|
| 承载 | 官方知识库管理器（一库一 collection）＋官方文档服务与索引 worker；源文件落 knowledge_bases/<kb_id>/raw/<doc_id>，向量库落 knowledge_bases/index | uwork_kernel/knowledge/base.py（KbBlobStore／KbManager／KbRuntime）、§8.19.2 |
| 服务 | KbService：建库（取账号级向量模型并锁定）、清单、文档清单、导入、删除、重建、检索、云嵌入告知 | uwork_kernel/knowledge/service.py（394 行） |
| 投影 | KbMeta（kb_id／name／embedding_model／dimensions／collection／created_at／description）；ImportRun（doc_id／filename／status／error／chunks／started_at／finished_at） | knowledge/base.py、knowledge/importer.py |
| 本地端点 | GET/POST /v1/kb、DELETE /v1/kb/{id}、GET /v1/kb/{id}/docs、POST /v1/kb/{id}/disclosure、POST /v1/kb/{id}/import、POST /v1/kb/{id}/rebuild、POST /v1/kb/{id}/search | uwork_kernel/api/kb.py（147 行）、§8.13 |
| 错误码 | KB_NOT_FOUND、KB_EMBEDDING_LOCKED、KB_EMBEDDING_UNAVAILABLE、KB_DISCLOSURE_REQUIRED、KB_CONFIRM_REQUIRED；向量模型缺失走 VECTOR_MODEL_REQUIRED | §8.19.4 |
| 官方调用 | OfficialKbApi 同进程 ASGI 客户端：库列表、建库、删库、文档列表（分页 128）、上传文档 | knowledge/importer.py |

### 2.2 主进程与渲染层

| 面 | 现状 | 出处 |
|---|---|---|
| IPC | kb:list、kb:create、kb:remove、kb:docs、kb:disclosure、kb:importDocs、kb:rebuild；文件经 b64 载体过 IPC | src/main/kb.ts（117 行）、src/preload/index.ts 白名单 |
| 类型 | KbCard{kb_id,name,embedding_model,dimensions,embedding_source?,collection,doc_count,index_status}；KbDocRun{doc_id,filename,status,error,chunks}；KbDisclosure{outbound,target_service,cost,file_count,requires_confirmation} | renderer/src/api.ts |
| 查询 | useKnowledgeBases、useKbDocs（无轮询、无失效刷新） | renderer/src/queries/kb.ts |
| 页面 | 单页 Knowledge.tsx（147 行）：库列表（DataList 行）＋新建弹窗＋文档抽屉＋告知弹窗＋重建确认弹窗 | renderer/src/pages/Knowledge.tsx |
| 文案 | kbStatusLabel（就绪／索引中／失败／待处理／解析中／分块中／已停用）；copy/errors.ts 内 KB_* 三条技术文案与「嵌入服务暂不可用」查询文案 | renderer/src/copy/labels.ts、copy/errors.ts |
| 测试判据 | 现有 14 条组件判据断言模型徽标、来源、维度、「嵌入模型建库后不可改」、块数、重建索引流程 | pages/__tests__/Knowledge.test.tsx |

### 2.3 官方 2.0.12 知识库端点面（钉版源码核证）

安装包 agentscope/app/_router/_knowledge_base.py 与 _service/_knowledge_base.py 实际提供的面：

| 官方端点 | 能力 | 对本次改造的意义 |
|---|---|---|
| GET /knowledge_bases/ | 列表（可按 id、name 子串过滤；分页；排序） | 视图含 name、description、created_at、updated_at、document_count、editable；库卡片所需字段已齐 |
| PATCH /knowledge_bases/{id} | 改 name 与 description（源码明示嵌入配置不可改） | **库重命名与简介编辑可直接落地** |
| DELETE /knowledge_bases/{id} | 删库（级联） | 现状已用 |
| GET .../documents | 文档列表（可按 id、文件名子串、状态过滤；分页） | 视图含 filename、size、content_type、status、error、chunk_count、created_at、updated_at；**大小与时间可直接用于列表行** |
| GET .../documents/status | 批量查状态（轮询专用） | **状态自动刷新可直接落地** |
| POST .../documents | 上传并派发索引（异步） | 现状已用 |
| DELETE .../documents/{doc_id} | 删文档：向量→记录→源文件（幂等；源码明示顺序与崩溃可恢复） | **单文档删除可直接落地**（注意源文件一并删除、不可恢复） |
| GET .../documents/{doc_id} | 流式读原件；白名单类型可内嵌（text/plain、text/markdown、application/pdf、png/jpeg/gif/webp/bmp），其余强制附件下载；带 nosniff | **下载与 PDF／图片／文本预览可直接落地** |
| POST .../documents/{doc_id}/download_token | 签发短期令牌（预览 600 秒） | 供浏览器式取原件；本机场景可不用 |
| GET .../documents/{doc_id}/chunks | 按序浏览块 | 技术面，**不接界面** |
| GET /knowledge_bases/supported_content_types | 解析器支持的 media types 与扩展名 | **导入格式提示与文件选择器过滤可由内核下发，不再写死** |

结论：用户可感知能力中的「阅读/预览、下载、删除文档、库改名、筛选、状态刷新」都已有官方承载，改造以**接线与界面为主**，自研只落在主进程通道、文本视图复用与失败重试。

### 2.4 现状信息架构

单页两态：库列表（行式，每行右侧三个按钮「查看文档／重建索引／删除」）→ 点「查看文档」开右侧抽屉，抽屉内是「导入按钮＋拖拽提示＋文档行（名称＋状态＋块数）」。文档**没有任何阅读面**：用户只能看到自己文档的名字、状态和块数，看不到内容，也无法下载、复制或单独删除。

---

## 3. 暴露给用户的技术概念清单

| # | 用户可见文案或元素 | 代码出处 | 正典出处 | 处置方向 |
|---|---|---|---|---|
| 1 | 页头副标题「本地库与云嵌入检索」 | Knowledge.tsx 页头 | client-ui §5「知识库页」行未约束副标题 | 改为用户语言 |
| 2 | 库行标签＝嵌入模型 ID（如 dashscope/qwen3.7-text-embedding-flash） | Knowledge.tsx:98；api.ts KbCard.embedding_model；service.list_kbs 透出 cfg.model | US-CLI-75 界面要点「嵌入模型徽标」；US-CLI-103 界面要点；client-ui 末节「库卡片」 | 移除 |
| 3 | 库行标签「平台模型／本地档」 | Knowledge.tsx:98；api.ts embedding_source；service.list_kbs | US-CLI-103；§8.19.3「来源区分」 | 移除 |
| 4 | 库行描述「嵌入维度 1024 · 嵌入模型建库后不可改」 | Knowledge.tsx DataRow description；api.ts dimensions | client-ui 末节「库卡片」；US-CLI-75 | 移除 |
| 5 | 库级状态「就绪／索引中／失败」 | copy/labels.ts kbStatusLabel；api.ts index_status；importer.index_status_of | US-CLI-75 界面要点 | 改为用户语言（「有文档正在处理」等） |
| 6 | 「重建索引」按钮与确认文案「重建会对文档重新分块并调用嵌入服务，会产生嵌入费用」 | Knowledge.tsx；main/kb.ts kb:rebuild；api/kb.py；service.rebuild_index | US-CLI-76「库治理」；§8.12「删除与重建」；§8.19.2 保留件 5 | 移除入口（端点去留待裁定） |
| 7 | 新建弹窗「建库使用的向量模型」区（模型名、来源、「1536 维」、「配置版本 v2」、「向量模型由平台统一配置」、未就绪时的管理员配置提示） | components/models/ModelDefaultsReadOnly.tsx（仅 Knowledge.tsx:120 消费）；内核 GET /v1/model-defaults | US-CLI-104 全文；§9.11「客户端展示」；client-ui 末节 | 移除（组件随之删除） |
| 8 | 新建弹窗「建库后嵌入模型不可改，换模型须新建库（维度建库即定，切换需全量重嵌入）」 | Knowledge.tsx | US-CLI-75 验收标准；§8.19.2「界面明示」 | 移除 |
| 9 | 创建成功提示「知识库已创建，嵌入模型已锁定」 | Knowledge.tsx | — | 改为「知识库已创建」 |
| 10 | 文档行「5 块」 | Knowledge.tsx:135；api.ts KbDocRun.chunks；importer.run_of | — | 移除 |
| 11 | 文档状态「待处理／解析中／分块中／索引中」 | copy/labels.ts | §8.12「状态机」；US-CLI-75 验收标准 | 合并为「处理中」 |
| 12 | 导入按钮「导入文档（支持 Markdown、文本、PDF、Word）」 | Knowledge.tsx | — | 格式清单改为内核下发（实际解析面含 Excel／PPT／图片，现文案不准） |
| 13 | 「本地解析阶段零外发」 | Knowledge.tsx | §8.12 分阶段验收 | 改写为用户语言 |
| 14 | 告知弹窗「云嵌入数据告知」及三段（外发内容＝文档分块文本片段与后续检索查询文本；目标服务＝云嵌入服务（模型 X，经模型网关）；费用口径＝嵌入调用按 token 计费、独立计费项单列（经网关计量）） | Knowledge.tsx；service.cloud_embedding_disclosure | US-CLI-75 验收标准（分别明示）；§8.19.2 保留件 3 | **保留确认门与三分列结构，措辞去技术化** |
| 15 | 失败原因直出「失败原因：ValueError: 无法解析」 | Knowledge.tsx；importer.run_of error | §8.12「失败显式置 error＋原因」 | 映射为用户语言，原文收进折叠详情 |
| 16 | 错误文案「嵌入模型建库后不可修改，换模型须新建库。」「建库锁定的嵌入模型当前不可用。」「请先确认云嵌入数据告知。」 | copy/errors.ts | §8.19.4 | 改写为用户语言 |
| 17 | 查询失败文案「嵌入服务暂不可用，文档导入与检索已停用；恢复前请勿重试导入。」 | copy/errors.ts queryErrorMessage | — | 改写为用户语言 |
| 18 | 删除确认「将级联清理向量、文档记录与源文件（不可恢复）」 | Knowledge.tsx DangerButton | US-CLI-75（级联清理） | 改写为「文档与内容一并删除，无法恢复」 |
| 19 | 端点仍下发 collection（集合名）等技术字段 | service.list_kbs；api.ts KbCard.collection | §8.13 | 端点响应改为用户可见字段集 |
| 20 | 失败与处理中状态缺少用户可感知文案（只有状态机原值与原文错误） | copy/labels.ts、Knowledge.tsx | — | 新增用户可见状态与文案表 |

---

## 4. 用户可感知能力缺口

| # | 缺口 | 现状 | 可用承载 |
|---|---|---|---|
| G-1 | 文档阅读/预览 | 无任何阅读面 | 官方原件流（PDF／图片／文本／Markdown 可内嵌）＋既有文本视图桥接 uwork_kernel/attachment/extract.py（PDF／Word／Excel／PPT 官方解析器，Word 关图片） |
| G-2 | 文档下载 | 无 | 官方原件流；主进程保存对话框（现有只有 showOpenDialog，需新增保存路径） |
| G-3 | 文档复制 | 无 | 渲染层 navigator.clipboard（既有先例：WorkspacePanel.tsx、AssistantFooter.tsx） |
| G-4 | 单文档删除 | 只能删整库 | 官方 DELETE .../documents/{doc_id}（向量＋记录＋源文件，幂等） |
| G-5 | 库重命名与简介 | 前端未接（建库请求体已支持 description） | 官方 PATCH /knowledge_bases/{id} |
| G-6 | 按文档名筛选 | 无 | 官方文档列表 keywords 参数；库列表 name 参数 |
| G-7 | 失败重试 | 唯一手段是整库重建（带费用确认） | 保留源文件＋官方删除与重传（需先读原件再删，官方删除会连源文件一起删） |
| G-8 | 状态自动刷新 | useKbDocs 无轮询，导入后需手动刷新才见终态 | 官方 documents/status 批量查询 |
| G-9 | 会话挂库入口 | **无**（knowledge_config.knowledge_base_ids 只有内核读取与测试写入） | 官方会话配置字段；界面入口需另立 |
| G-10 | 导入载荷与格式提示 | 渲染层 FileReader 读全文→b64→IPC，无大小上限提示；格式清单写死且不全 | 官方 supported_content_types 下发；沿用 b64 载体时需明确上限与提示 |

---

## 5. 参考产品对照

### 5.1 Qoder 知识库（截图五张，文字归拢）

首页：左侧「已固定」区＋「首页」；顶部「我创建的／分享给我的／精选知识库」标签与搜索框、网格／列表切换；卡片显示名称、知识数量、一段内容摘要、关联工作区、更新时间，另有「创建知识库」虚线卡。详情页：面包屑「知识库 / 库名 …」；左栏「搜索知识」＋「添加知识」（本地文件／数据源／新建文件夹）＋知识列表；右栏为文档阅读区，标签显示文档名、来源类型、最近更新，工具为预览／源码切换、复制、下载；列表项「···」菜单为移动到／重命名／删除。全程不出现模型、索引、切片、向量维度等任何技术词汇。

可借鉴：两级信息架构；详情「左列表＋右阅读区」；阅读区工具组合（预览／原文切换、复制、下载）；列表项「···」菜单承载低频与破坏性操作；卡片信息密度（名称、数量、摘要、更新时间）；按名搜索；添加入口聚合为一个按钮。

不借鉴：分享给我的／精选知识库（UWork 无分享与精选概念）、关联工作区（会话挂库尚未落地）、数据源接入（属连接器域）、已固定区、文件夹层级（官方文档面无目录）、面包屑（client-ui 明示「无面包屑」）、来源类型标签（UWork 文档来源只有本机上传）。

### 5.2 资料空间（本机技能说明，交互对照）

可借鉴：列表行的信息密度（名称、大小、更新时间）；预览优先于下载；重命名与移动就地操作；删除前先给影响面再确认（预览—确认两段式）；按名称搜索；文件夹排在文件之前。

不引入其产品概念：资料空间本身、节点标识、收藏、链接项、配额、跨会话持久盘——这些是另一产品的概念，与 UWork 知识库无关。

### 5.3 对照结论

| 模式 | 采纳 | 理由 |
|---|---|---|
| 列表→详情两级 | 采纳 | 用户心智里「知识库」与「库里的文档」是两个对象 |
| 左列表＋右阅读区 | 采纳 | 阅读是本次核心诉求，文档必须能被看见 |
| 阅读区预览／原文切换、复制、下载 | 采纳 | 与用户点名的「阅读或预览、复制／下载」一一对应 |
| 列表项「···」菜单 | 采纳 | 破坏性操作分级（client-ui 既有纪律） |
| 卡片网格 | 待裁定 | 与现有行式列表的取舍见计划 §6 |
| 分享／精选／固定／关联工作区／数据源／文件夹／面包屑 | 不采纳 | 无对应产品概念或与界面规格冲突 |

---

## 6. 改造约束（逐条带出处）

| # | 约束 | 出处 | 对改造的影响 |
|---|---|---|---|
| 1 | 本地库＋云嵌入检索；平台向量模型经模型网关唯一出网点，本地档本机直连 | §8.12、§8.19.2、§8.19.3、架构（网关唯一出网） | 界面不暴露模型，但后台行为与失败语义不变 |
| 2 | 云嵌入外发告知确认门：未确认零落盘 | US-CLI-75、§8.19.2 保留件 3、KB_DISCLOSURE_REQUIRED | 告知门必须保留，只能改措辞；本地档不触发 |
| 3 | 建库锁定：模型与维度建库即定，换模型须新建库 | §8.19.2、KB_EMBEDDING_LOCKED | 界面不再解释原因；内核约束保留 |
| 4 | 锁定模型不可用时导入与检索显式失败，不静默回退 | KB_EMBEDDING_UNAVAILABLE、US-CLI-75 异常与边界 | 需给出用户语言失败文案 |
| 5 | 主动操作显式拒绝（VECTOR_MODEL_REQUIRED），不降级 | §8.19.1／§8.19.4 | 新建与添加失败需用户语言提示 |
| 6 | 日志与诊断零正文；四类留痕通道各自唯一 | REQ-QUALITY-04、§12.1 | 预览／下载通道不得落文档正文；新增通道须先登记 |
| 7 | 内核单文件 ≤400 行 | GUARDRAIL-16（scripts/guardrails/kernel_budget.py） | knowledge/service.py 已 394 行、base.py 360 行：新增能力必须放新模块 |
| 8 | 内核模块须被同域测试直接导入或登记覆盖 | GUARDRAIL-22（scripts/guardrails/kernel_test_map.py）、testing.md | 新模块同步补测试或登记 |
| 9 | 渲染层禁导入 electron；平台能力经主进程与 preload 白名单 | GUARDRAIL-14、client-ui §8 | 预览与下载通道走主进程 |
| 10 | 受限预览协议 uwork-preview 仅服务已登记附件 | client-infra §11.7 | 知识库文档预览需新通道或先回写扩展口径 |
| 11 | 工作面停靠区仅任务路由挂载 | client-ui §5 | 知识库阅读区必须页面内实现，不能复用停靠区 |
| 12 | 官方能力优先；禁私有模块与 monkeypatch | ADR-018/019/020/021、GUARDRAIL-14 | 文档操作优先接官方端点，不自研解析与存储 |
| 13 | 被替代的旧实现直接删除，不留双轨 | AGENTS.md 编码规约、client-ui §8 | 移除的界面元素与组件一并删除，测试判据同步改写 |
| 14 | 文件名净化与 b64 进程间载体；告知确认后才物化 | importer.sanitize_filename、materialize_b64、§8.19.2 保留件 6 | 新增下载与预览不得绕过净化与门序 |
| 15 | 术语先登记后使用；A.5 禁用词零命中 | glossary 使用纪律、GUARDRAIL-06 | 新术语列入计划待登记清单 |
| 16 | 界面规格：桌面高密度、无面包屑、每页一个主任务一个视觉入口、零色值字面量、无阴影、官方组件优先 | client-ui §1／§5／§7／§8 | 借鉴 Qoder 时只取结构与机制 |

---

## 7. 现状与目标的差距小结

1. **信息架构差距**：现状是「列表＋状态抽屉」，目标是「列表＋详情（左列表右阅读区）」；用户从「看状态」变成「读内容」。
2. **概念暴露差距**：20 项技术概念需要移除或改写，其中 14 项直接删除、5 项改写为用户语言、1 项（告知门）保留结构只改措辞。
3. **能力接线差距**：10 项用户能力缺口里 8 项已有官方承载，缺的是内核本地端点、主进程通道与界面；真正需要自研的只有文档重命名、移动与失败重试。
4. **判据差距**：现有 14 条前端组件判据与内核 test_kb_service.py 中关于模型、维度、来源、集合名、索引状态、块数的断言会随改造失效，需同步改写（不做双轨兼容）。

---

## 8. 未核实与风险

| # | 项 | 状态 | 影响 |
|---|---|---|---|
| U-1 | 大文档（百兆级）经渲染层读取与 IPC 的内存峰值 | 未实测 | 若沿用 b64 载体需设上限与提示；预览与下载建议走主进程流式通道 |
| U-2 | 官方 PATCH 库名是否允许重名 | 未核实（内核不校验；US-CLI-75 记「库名允许重复」） | 重名 UX 需在计划中明确（允许重名，不做唯一性校验） |
| U-3 | 知识库源文件是否需要与附件一致的 hard deny 与路径策略 | 未核实 | 源文件在数据根内、不经用户路径选择，风险低于附件；仍需在设计中明确口径 |
| U-4 | 官方删除文档后索引段释放时延 | 未核实 | 不影响用户可见结果；失败重试需考虑删除后重传产生新文档标识 |
| U-5 | 官方原件流对非白名单类型强制附件下载 | 已核实（源码） | Word／Excel／PPT 不能内嵌预览，只能文本视图或下载 |
| U-6 | 官方文档列表分页上限 128 | 已核实（源码） | 内核已分页聚合；前端一次拉全量在超大库下的表现未实测 |

---

## 9. 待裁定问题（选项与建议见计划 §6）

Q-1 文档重命名是否本轮做（官方无端点）｜Q-2 文档移动到其他知识库是否本轮做（官方无端点，等价重传＋删除并产生费用）｜Q-3 「重建索引」入口与端点是否删除｜Q-4 失败文档「重试」是否本轮做｜Q-5 会话挂库入口是否本轮补（当前知识库无法用于对话）｜Q-6 库内全文搜索是否本轮做（每次查询产生嵌入费用与辅助轮）｜Q-7 预览与下载通道形态（新增受限协议／扩展既有协议／沿用 b64）｜Q-8 列表页形制（卡片网格或行式列表，是否提供视图切换）｜Q-9 云嵌入告知是每次添加都确认，还是首次确认后本库不再重复｜Q-10 单文档删除是否二次确认（官方删除连同源文件，不可恢复）

---

## 10. 证据索引

- 渲染层：uwork-client/frontend/src/renderer/src/pages/Knowledge.tsx、pages/__tests__/Knowledge.test.tsx、api.ts、queries/kb.ts、copy/labels.ts、copy/errors.ts、components/models/ModelDefaultsReadOnly.tsx、components/ui/{DataList,DataRow,DangerButton,CardGrid}.tsx、components/WorkspacePanel.tsx
- 主进程与桥接：uwork-client/frontend/src/main/kb.ts、src/main/attachments.ts（受限预览协议与预览会话形制）、src/preload/index.ts
- 内核：uwork-client/backend/uwork_kernel/knowledge/{base,service,importer,jobs,rag}.py、uwork_kernel/api/kb.py、uwork_kernel/attachment/extract.py、tests/knowledge/test_kb_service.py、tests/knowledge/test_rag_hooks.py
- 官方钉版源码：agentscope/app/_router/_knowledge_base.py、agentscope/app/_service/_knowledge_base.py、agentscope/app/_service/_access.py、agentscope/app/_router/_schema/_knowledge_base.py（2.0.12，本机安装包）
- 正典：软件设计 §8.12、§8.13、§8.19（[space-chat.md](../design/software-design/space-chat.md)）、§9.11（[model-preference.md](../design/software-design/model-preference.md)）、§11.6／§11.7／§11.18（[client-infra.md](../design/software-design/client-infra.md)）、[client-ui.md](../design/client-ui.md)、[glossary.md](../specs/glossary.md) A.2.4／A.3／A.5、需求 [workspace.md](../specs/client/workspace.md) US-CLI-75／76／103、需求 [settings.md](../specs/client/settings.md) US-CLI-104、调研 [research-self-evolution-local-kb-2026-11.md](research-self-evolution-local-kb-2026-11.md)
- 护栏：scripts/guardrails/{terms,doc-links,doc-boundary,kernel_budget,kernel_test_map}.py、docs/conventions/testing.md


