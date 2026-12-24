# 知识库体验重构实施计划（2026-12）

> **状态：2026-12-24 用户审核通过，T0 正典回写已执行**（§4 清单除第 14 条外全部落地）；2026-12-25 T1–T9 代码实现完成并通过审核，审核发现的 5 处问题已全部修复，正典回写与修复均已本地提交（未推送）。
> 体裁：计划——只定目标态、界面规格草案、接口草案、待回写清单、待裁定与实施顺序；调研证据与现状诊断见 [research-knowledge-base-ux-2026-12.md](../reports/research-knowledge-base-ux-2026-12.md)。
> 实施前置：§4 待回写正典清单已落地（接口、字段、错误码先登记再实现）；§6 待裁定问题按建议选项执行；代码实现（T1 起）已于 2026-12-25 获授权并完成。

**目标**：把知识库从「暴露模型、索引、切片的运维面板」改成「用户只感知知识库、文档与文档内容」的资料管理体验：两级信息架构（列表→详情）、详情页左列表右阅读区、文档阅读/预览与复制/下载/删除，技术概念零暴露，后台行为保持不变。

**技术栈**：Electron＋TypeScript strict＋React＋Ant Design＋TanStack Query（渲染层与主进程）；Python 3.12 内核（官方 AgentScope 2.0.12 知识库栈，钉版不变）；不新增第三方运行时依赖。

**范围**：知识库列表页、知识库详情页、文档阅读区、文档操作（复制／下载／删除）、添加文档、库重命名与简介、用户可见状态与文案、内核本地端点投影与新增文档端点、主进程通道与 preload 白名单、相关测试判据改写。

**不包含**：会话挂库入口、库内全文搜索、文档重命名与移动、文件夹层级、回收站与撤销、云端企业知识库（P2）、跨设备同步——理由与后续安排见 §10。

---

## 1. 设计原则

| # | 原则 | 含义 |
|---|---|---|
| P-1 | 用户只感知三件事 | 拥有的知识库、每个知识库里的文档、文档内容与操作（阅读/预览、复制、下载、删除） |
| P-2 | 技术概念零暴露 | 模型、来源档位、维度、切片、索引、集合名、状态机阶段、费用口径里的技术名词一律不出现在界面 |
| P-3 | 系统默认行为后台化 | 建库取账号级向量模型并锁定、分块、索引、检索、重排全部后台完成；用户只在失败时看到原因与下一步 |
| P-4 | 合规不打折 | 外发告知与确认门保留（US-CLI-75、§8.19.2 保留件 3），只改措辞；未确认零落盘不变 |
| P-5 | 失败显式且可行动 | 每种失败都有用户语言原因＋下一步（重试／下载原件／删除／联系管理员），原文收进折叠详情 |
| P-6 | 不做双轨 | 被移除的界面元素、组件、字段与测试判据一并删除或改写，不留兼容分支 |

---

## 2. 目标信息架构与界面规格草案

### 2.1 知识库列表页（路由 /knowledge）

- 页头：H1「知识库」＋副标题「整理你的资料，方便随时查阅」；右侧页面级唯一动作「新建知识库」。
- 工具条：搜索框「搜索知识库」（按库名本地过滤；库数 ≥2 时显示）。
- 列表：卡片网格（复用 components/ui/CardGrid.tsx），每张卡片——
  - 名称（单行省略，悬停显示全名）；
  - 「N 份文档」；
  - 简介（最多两行；无简介时显示「暂无简介」）；
  - 最近更新（相对时间，悬停显示绝对时间）；
  - 状态提示，仅在有在途或失败时出现：「有文档正在处理」或「N 份文档处理失败」；
  - 右上「···」菜单：重命名、编辑简介、删除（危险项）；
  - 整卡点击进入详情，菜单点击不触发进入。
- 空态：卡内安静文字「还没有知识库」＋「新建知识库」按钮（不用整块插画空态）。
- 读取失败：行内文字＋「重试」（沿用 QueryState 形制，文案去技术化），不伪装成空态。
- 不显示：模型、来源、维度、集合名、索引状态字样、文档块数。

### 2.2 知识库详情页（路由 /knowledge/:kbId）

- 顶栏（行高 42，与聊天顶栏同线）：返回按钮＋库名＋右侧「···」菜单（重命名、编辑简介、删除知识库）；不用面包屑（client-ui 明示无面包屑）。
- 左栏（宽 300，可折叠）：
  - 搜索框「搜索文档」（按文档名本地过滤）；
  - 「添加文档」主按钮；左栏与阅读区都接受文件拖入；
  - 文档行：类型图标＋文档名（单行省略）＋副行「大小 · 添加时间」＋状态标记（处理中转圈／失败红点／可用无标记）＋行尾「···」菜单（复制、下载、删除）;
  - 空态「还没有文档」＋「添加文档」。
- 右栏（自适应，最小宽 480）：文档阅读区（§2.3）。
- 未选文档时右栏显示「选择一个文档查看内容」。

### 2.3 文档阅读区

- 标签头：文档名＋类型标签（PDF／Word／Excel／PPT／图片／文本／Markdown）＋「添加于 YYYY-MM-DD HH:mm」＋工具组（预览／原文切换、复制、下载）。
- 正文按类型分派：

| 文档类型 | 默认视图 | 可切换 | 复制 | 下载 |
|---|---|---|---|---|
| Markdown | 渲染预览 | 原文 | 复制原文 | 支持 |
| 文本 | 原文（等宽） | — | 支持 | 支持 |
| PDF | 内置阅读器 | 文本视图 | 复制文本视图 | 支持 |
| 图片 | 图片预览 | — | 不提供 | 支持 |
| Word／Excel／PPT | 文本视图＋提示「仅显示文字内容，下载可查看完整排版」 | — | 支持 | 支持 |
| 其他 | 「此格式暂不支持在线查看」 | — | 不提供 | 支持 |

- 处理中：显示「正在处理这份文档，完成后即可查看内容」＋「下载原件」（原件在添加时已保存，处理中也可下载）。
- 处理失败：显示「这份文档没能处理成功」＋用户语言原因（§2.7）＋动作「重试」「下载原件」「删除」＋折叠「技术详情」（官方原文，默认收起）。

### 2.4 文档操作

| 操作 | 行为 | 提示 |
|---|---|---|
| 复制 | 把当前视图文本（原文或文本视图）写入剪贴板；不可解析类型不提供 | 成功「已复制」，失败「复制失败，请重试」 |
| 下载 | 主进程保存对话框（默认文件名＝原文件名）→ 流式写盘 | 成功「已保存」，失败给用户语言原因 |
| 删除 | 二次确认 → 官方删除（向量＋记录＋源文件一并删除） | 确认文案「删除后文档和内容一并删除，无法恢复」；成功「文档已删除」 |
| 重命名、移动 | 本轮不做（Q-1／Q-2） | — |

### 2.5 添加文档

- 入口：左栏「添加文档」按钮（主进程文件选择对话框，多选；过滤器由内核下发的支持类型生成）＋拖入左栏或阅读区。
- 流程：选择文件 → （平台向量模型路径）告知确认 → 提交 → 列表出现「处理中」行 → 轮询批量状态端点（2 秒间隔，全部终态后停止）→ 状态更新。
- 告知弹窗（保留三分列结构，措辞改写）：

| 项 | 文案 |
|---|---|
| 标题 | 添加前请确认 |
| 将发送到平台 | 文档中的文字片段，以及你在对话中提出的问题 |
| 接收方 | 平台的文档处理服务 |
| 费用 | 按用量计费，从积分中扣除 |
| 脚注 | 文件本身保存在本机，只有文字片段会发送 |
| 按钮 | 「已知悉，添加文档」／「取消」（默认焦点在取消） |

- 本地档路径（内核返回 requires_confirmation=false）：不弹窗，直接添加。
- 上限与提示：单文件上限与单次数量上限在实施时按实测校准并写入文案（超出时提示「文件过大，请拆分后再添加」）；提示语不出现技术名词。

### 2.6 新建／编辑知识库弹窗

- 字段：库名（必填，≤60 字）、简介（可选，≤200 字）；编辑弹窗复用同一组件（重命名＋简介）。
- 不出现：向量模型区、来源、维度、配置版本、「建库后不可改」说明。
- 创建按钮禁用条件：账号级向量模型未就绪（内核只读判定，界面不展示模型信息）；禁用时提示「暂时无法创建知识库，请联系管理员完成平台配置后重试。」
- 创建失败按内核错误码给用户语言提示（§2.7）。

### 2.7 用户可见状态与文案

库级（列表卡片与详情顶栏）：

| 内部条件 | 用户可见 |
|---|---|
| 无在途且无失败 | 不显示状态 |
| 有文档在途 | 「有文档正在处理」 |
| 有文档失败 | 「N 份文档处理失败」 |

文档级（列表行与阅读区）：

| 官方状态 | 用户可见 | 标记 |
|---|---|---|
| pending／parsing／chunking／indexing | 处理中 | 转圈 |
| ready | 可用 | 无标记 |
| error | 处理失败 | 红点 |

失败原因映射（内核归类 error_code → 用户文案）：

| 归类 | 触发特征 | 用户文案 | 下一步 |
|---|---|---|---|
| unreadable | 解析异常、无法解析 | 文件内容无法读取，可能已损坏或格式不受支持 | 下载原件、删除 |
| scanned | 扫描件、无文字层 | 这份文件是扫描件，暂时无法读取其中的文字 | 下载原件、删除 |
| timeout | 超时 | 处理超时，请重试 | 重试 |
| quota | 余额或额度不足 | 积分不足，处理已停止 | 查看额度 |
| service | 模型或服务不可用 | 平台服务暂时不可用，请稍后重试 | 重试 |
| unknown | 其他 | 处理失败，可重试；下载原件可保留文件 | 重试、下载原件 |

通用文案：

| 场景 | 文案 |
|---|---|
| 创建成功 | 知识库已创建 |
| 库名为空 | 请输入知识库名称 |
| 删除知识库 | 知识库已删除 |
| 删除文档 | 文档已删除 |
| 添加成功 | 已添加 N 份文档，正在处理 |
| 复制成功 | 已复制 |
| 保存成功 | 已保存 |
| 读取失败 | 读取失败，请稍后重试 |
| 无法创建 | 暂时无法创建知识库，请联系管理员完成平台配置后重试 |
| 无法添加 | 暂时无法添加文档，请稍后重试 |

### 2.8 系统默认行为范围

| 技术概念 | 现状暴露 | 目标 | 后台行为（不变） |
|---|---|---|---|
| 嵌入模型与来源 | 库行标签、建库弹窗只读区 | 不展示 | 建库取账号级向量模型并锁定；不可用时导入与检索显式失败 |
| 向量维度 | 库行描述、建库弹窗 | 不展示 | 建库即定 |
| 切片与分块 | 文档行块数、状态「分块中」 | 不展示 | 官方分块器 |
| 索引与集合 | 状态「索引中／就绪」、集合名 | 不展示 | 官方索引 worker；失败文档提供「重试」 |
| 整库重建 | 按钮＋费用确认 | 移除入口 | 端点去留待裁定（Q-3）；失败重试按单文档触发 |
| 云嵌入告知 | 技术措辞弹窗 | 保留确认门、改措辞 | 未确认零落盘 |
| 检索与重排 | 无界面 | 不新增 | 会话侧行为不变 |
| 计费 | 无界面 | 不新增 | 按模型价格计费、独立计费项不变 |

---

## 3. 接口与字段草案

### 3.1 内核本地端点（登记处：软件设计 §8.13）

| 方法 | 路径 | 请求 | 响应 | 变更 |
|---|---|---|---|---|
| GET | /v1/kb | — | {kbs:[{kb_id,name,description,doc_count,created_at,updated_at,state}]} | 删除 embedding_model、dimensions、embedding_source、collection、index_status；state ∈ idle／processing／attention |
| POST | /v1/kb | {name,description?} | {kb_id,name,description,created_at} | 响应去掉模型、维度、集合名 |
| PATCH | /v1/kb/{id} | {name?,description?} | 同上 | **新增**（官方 PATCH） |
| DELETE | /v1/kb/{id} | {confirm} | {kb_id,removed_docs} | 响应文案改用户语言 |
| GET | /v1/kb/{id}/docs | keyword? | {docs:[{doc_id,filename,size,content_type,state,error_code,error_detail,created_at,updated_at}]} | 删除 chunks 与六态 status；state ∈ processing／ready／failed；新增 size、content_type、error_code、时间 |
| DELETE | /v1/kb/{id}/docs/{doc_id} | — | {doc_id} | **新增**（官方删除：向量＋记录＋源文件） |
| GET | /v1/kb/{id}/docs/{doc_id}/content | — | 原件字节流（带 Content-Type 与 Content-Disposition） | **新增**；仅主进程消费 |
| GET | /v1/kb/{id}/docs/{doc_id}/text | — | {text,text_size} | **新增**；复用 uwork_kernel/attachment/extract.text_view_bytes |
| POST | /v1/kb/{id}/docs/{doc_id}/retry | — | {doc_id,state} | **新增**（Q-4）：先读原件→官方删除→重传，doc_id 变更 |
| GET | /v1/kb/supported-content-types | — | {media_types:[],extensions:[]} | **新增**（官方 supported_content_types） |
| POST | /v1/kb/{id}/disclosure | {files:[{filename}]} | {outbound,target_service,cost,file_count,requires_confirmation} | 字段名不变，值改用户语言 |
| POST | /v1/kb/{id}/import | {files,confirmed_disclosure} | {runs:[…]} | 不变（runs 用新文档投影） |
| POST | /v1/kb/{id}/rebuild | {confirm} | — | 界面移除；端点去留见 Q-3 |
| POST | /v1/kb/{id}/search | {query,top_k} | {results} | 不变；不接界面 |

### 3.2 错误码（登记处：软件设计 §8.19.4）

| 错误码 | 状态 | 语义 | 用户文案 |
|---|---|---|---|
| KB_DOC_NOT_FOUND | 404 | 文档不存在或已删除 | 文档不存在或已删除 |
| KB_DOC_TEXT_UNAVAILABLE | 404 | 该格式没有文本视图 | 此格式暂不支持在线查看 |
| KB_DOC_RETRY_UNSUPPORTED | 409 | 源文件不可用，无法重试 | 无法重试，请重新添加文档 |
| KB_NOT_FOUND／KB_EMBEDDING_LOCKED／KB_EMBEDDING_UNAVAILABLE／KB_DISCLOSURE_REQUIRED／KB_CONFIRM_REQUIRED／VECTOR_MODEL_REQUIRED | 不变 | 语义不变 | 文案改用户语言 |

### 3.3 主进程与 preload

- src/main/kb.ts 保留清单、建库、改名、删除、导入、告知；新增 src/main/kb-docs.ts 承载文档删除、原件流、文本视图、重试、支持类型、下载保存对话框与受限预览通道。
- 新增 IPC：kb:update、kb:removeDoc、kb:docText、kb:retryDoc、kb:supportedTypes、kb:download（保存对话框）、kb:previewDoc（签发预览会话）。原计划的 kb:docContent（主进程内流式消费，不回渲染层）实施时移除——渲染层无调用方，预览与下载改走 uwork-kb-doc 受限协议，正典登记行同步删除。
- preload 白名单与 renderer/src/api.ts 类型同步，保持可选形与缺桥显式提示分支。
- 预览通道按 Q-7 选定形态实施；安全口径沿用附件预览（脚本禁执行、nosniff、仅本机、零正文日志）。

### 3.4 渲染层

- 新增 pages/knowledge/KnowledgeListPage.tsx、KnowledgeDetailPage.tsx、DocumentReader.tsx、AddDocumentDialog.tsx、KbMetaDialog.tsx（新建与编辑复用）、copy/knowledge.ts（状态与失败文案）；queries/kb.ts 扩展列表、文档、轮询与变更。
- 删除 components/models/ModelDefaultsReadOnly.tsx（已核实唯一消费方是知识库页）与 copy/labels.ts 的 kbStatusLabel 及其测试断言。
- routes.ts 增 /knowledge/:kbId，RouteAudit 测试同步。

---

## 4. 待回写正典清单（2026-12-24 已执行；第 14 条随 Q-1 裁定 A 不改）

| # | 文件 | § | 拟改内容 |
|---|---|---|---|
| 1 | docs/specs/client/workspace.md | §3.10 US-CLI-75 | 验收标准删去「UI 明示建库后不可改及原因」与「嵌入模型徽标」；界面与交互要点改为「库卡片（名称／文档数／简介／最近更新）＋详情页文档列表与阅读区」；异常与边界保留内核错误码语义、界面文案改用户语言；分场景表「换嵌入模型」行改为「换模型须新建库，界面不解释技术原因」 |
| 2 | docs/specs/client/workspace.md | §3.10 US-CLI-76 | 「库治理…查看库级治理信息（文档数／索引状态／嵌入模型）」改为「文档数与处理状态」；「重建索引」条目按 Q-3 裁定改写或删除 |
| 3 | docs/specs/client/workspace.md | §3.18 US-CLI-103 | 界面与交互要点「知识库页模型徽标显示当前生效的账号级向量模型与来源」删除；补「界面不展示模型、维度、索引与块数」 |
| 4 | docs/specs/client/settings.md | §3.19 US-CLI-104 | 整条改写为「新建知识库不展示模型信息」或作废（随 Q-3 一并裁定）；同文件「向量模型（建库）」表格行同步；断网边界行保留 |
| 5 | docs/specs/glossary.md | A.2.4、A.3 | 知识库／本地知识库／记忆模型／向量模型条目中「仅新建知识库弹窗只读展示向量模型」等表述删除；A.3「向量模型／嵌入／本地档」行补「界面不展示模型与维度」；登记 §5 的四条新术语 |
| 6 | docs/design/software-design/space-chat.md | §8.12 | 「建库锁嵌入模型」行删去界面明示要求；「状态机」行补用户可见三态投影；「删除与重建」行按 Q-3 裁定；「分阶段验收」补文档阅读、下载、删除验收 |
| 7 | docs/design/software-design/space-chat.md | §8.13 | 端点表增 PATCH /v1/kb/{id}、DELETE /v1/kb/{id}/docs/{doc_id}、GET .../content、GET .../text、POST .../retry、GET /v1/kb/supported-content-types；改 GET /v1/kb 与 /v1/kb/{id}/docs 的响应字段登记 |
| 8 | docs/design/software-design/space-chat.md | §8.19.2 | 保留件 3（告知门）补用户语言措辞口径；保留件 5（一键重建）按 Q-3 裁定；「建库锁定…界面明示」改为「内核约束，界面不解释」 |
| 9 | docs/design/software-design/space-chat.md | §8.19.3 | 「模型选择」行删去客户端只读展示 |
| 10 | docs/design/software-design/space-chat.md | §8.19.4 | 错误码表增 KB_DOC_NOT_FOUND、KB_DOC_TEXT_UNAVAILABLE、KB_DOC_RETRY_UNSUPPORTED |
| 11 | docs/design/software-design/space-chat.md | §8.19.5 | 验收补「界面零技术概念」「文档阅读、下载、删除可用」「失败文案为用户语言」 |
| 12 | docs/design/software-design/model-preference.md | §9.11 | 「客户端展示」行与「验收」行删去新建弹窗只读展示；改为「客户端任何位置不展示向量模型与维度」 |
| 13 | docs/design/software-design/client-infra.md | §11.7、§11.18.2、§11.18.7 | 受限预览协议扩展或新增知识库文档通道（按 Q-7）；IPC 白名单补新增通道；本地端点登记同步 |
| 14 | docs/design/software-design/data-model.md | §2.7.2 | 仅当 Q-1 采纳「本地显示名映射」方案时新增本地表，否则不改 |
| 15 | docs/design/software-design/observability.md | §12 | 预览与下载通道的零正文与留痕口径（不落文档正文；失败只记类名与原因分类） |
| 16 | docs/design/client-ui.md | §5、末节、§10 | 「知识库页」行重写（列表页、详情页、阅读区、添加文档、告知弹窗）；末节「建库向量模型只读展示与自定义模型用途」删去知识库相关条目；§10 增知识库验收判据 |
| 17 | docs/design/architecture.md | 新增 ADR-037 | 「知识库用户可见面与系统默认行为边界」裁定（技术概念零暴露＋合规告知保留） |
| 18 | docs/specs/client/README.md | REQ↔US 索引 | 若新增「知识库文档阅读与操作」故事则登记（现有最大编号 US-CLI-204，建议 US-CLI-205） |

---

## 5. 待登记术语（登记到 docs/specs/glossary.md 后方可使用）

| 中文名 | 代码标识 | 定义 | 适用面 |
|---|---|---|---|
| 知识库文档 | kb_document | 知识库中的一份文档记录（官方文档记录＋本地保留的源文件），是用户可见实体 | 三处统一 |
| 文档阅读区 | kb_reader | 知识库详情页右侧的文档阅读与预览区，承载预览／原文切换、复制与下载 | 客户端 |
| 文档处理状态 | doc_state | 官方文档状态机对用户可见的三态投影：处理中／可用／处理失败；不暴露解析、分块、索引阶段 | 客户端与内核 |
| 知识库状态 | kb_state | 库级用户可见三态：无提示／有文档正在处理／有文档处理失败 | 客户端与内核 |

---

## 6. 待裁定问题

| # | 问题 | 选项 | 建议 | 影响与回写点 |
|---|---|---|---|---|
| Q-1 | 文档重命名是否本轮做（官方无端点） | A 不做；B 自研本地显示名映射表；C 删除后重传（产生费用与新标识） | **A** | 不影响阅读、下载、删除主诉求；B 需新增本地表与迁移（data-model §2.7.2），C 与「不产生隐性费用」冲突 |
| Q-2 | 文档移动到其他知识库是否本轮做（官方无端点） | A 不做；B 复制到目标库＋删除源文档；C 只复制不删除 | **A** | B／C 等价于重传并产生嵌入费用，须先告知；回写 US-CLI-75 界面要点 |
| Q-3 | 「重建索引」入口与端点是否删除 | A 移除入口、保留端点；B 移除入口并删除端点与实现；C 保留入口但改文案为「重新处理全部文档」 | **A** | A 保留运维与自动化能力；B 需确认无其他调用方（jobs.py 只读作业面不依赖重建）；回写 US-CLI-76、§8.12、§8.19.2 保留件 5、§8.13 |
| Q-4 | 失败文档「重试」是否本轮做 | A 做；B 不做，只提供删除与重新添加 | **A** | 官方删除会连源文件一起删，重试须先读原件；源文件不可用时返回 KB_DOC_RETRY_UNSUPPORTED；回写 §8.13、§8.19.4 |
| Q-5 | 会话挂库入口是否本轮补 | A 本轮不做，另立计划；B 本轮在详情页加「在对话中使用」入口 | **A** | 现状知识库无法用于对话，是已知缺口；B 需写官方会话配置字段并牵动聊天侧，风险与范围显著变大 |
| Q-6 | 库内全文搜索是否本轮做 | A 不做，只按名称筛选；B 接入 /v1/kb/{id}/search | **A** | B 每次查询产生嵌入费用与辅助轮，需告知与限流口径 |
| Q-7 | 预览与下载通道形态 | A 新增受限协议（流式）；B 扩展既有 uwork-preview 协议主机；C 沿用 b64 过 IPC | **A** | A 不进渲染层内存、峰值最低；B 改动既有安全口径；C 需设大小上限。回写 client-infra §11.7、§11.18.2 与 observability §12 |
| Q-8 | 列表页形制 | A 卡片网格；B 行式列表；C 网格＋列表切换 | **A** | A 信息密度接近参考产品；B 改动最小；C 留后续 |
| Q-9 | 云嵌入告知确认频次 | A 每次添加都确认；B 首次确认后本库不再重复 | **A** | B 体验更好但要改 US-CLI-75 口径与内核确认门，合规风险更高 |
| Q-10 | 单文档删除是否二次确认 | A 二次确认；B 立即删除并提供撤销 | **A** | 官方删除连源文件一并删除且不可恢复；B 需自研回收站 |

---

## 7. 分阶段实施计划

> 阶段顺序不可跳：T0 是所有实现的前置（先登记再实现）；T1–T3 为内核，T4 为主进程与桥接，T5–T8 为渲染层与清理，T9 为联调验收。每阶段独立提交，失败即回滚该阶段。

### T0 正典回写（前置，必须先完成）

- 改动文件：§4 清单列出的 specs／design 文件（按裁定结果裁剪）。
- 内容：按 §4 逐条回写接口、字段、错误码、界面规格与验收判据；登记 §5 四条术语；新增 ADR-037。
- 验收：正典与本计划 §2／§3 的接口、字段、文案一致；术语表含四条新术语；无禁用词命中。
- 验证：python3 scripts/guardrails/terms.py；python3 scripts/guardrails/doc-links.py；python3 scripts/guardrails/doc-boundary.py。
- 风险与回滚：回写面大，逐条核对；出问题即 revert 该提交。

### T1 内核投影去技术化

- 改动文件：uwork_kernel/knowledge/service.py（394 行，谨慎）、uwork_kernel/knowledge/importer.py、uwork_kernel/api/kb.py、tests/knowledge/test_kb_service.py；新增 uwork_kernel/knowledge/projection.py（用户可见投影与错误归类）。
- 内容：GET /v1/kb 与 GET /v1/kb/{id}/docs 响应改为用户可见字段集；新增 state、error_code、size、content_type、created_at、updated_at；删除模型、维度、来源、集合名、索引状态、块数与六态 status。
- 接口产出：projection 模块导出库投影与文档投影函数、错误归类函数（unreadable／scanned／timeout／quota／service／unknown）。
- 验收：两个端点响应不含任何技术字段；文档投影含大小与时间；错误归类覆盖六类。
- 验证：make kernel-test（scoped：cd uwork-client/backend && uv run pytest tests/knowledge -q）；make kernel-lint；make guardrails（内核预算门与测试映射门）。
- 风险与回滚：service.py 逼近 400 行上限，投影逻辑必须放新模块；出问题 revert 该提交。

### T2 内核文档操作端点

- 改动文件：新增 uwork_kernel/knowledge/documents.py、扩展 uwork_kernel/api/kb.py、新增 tests/knowledge/test_kb_documents.py。
- 内容：DELETE /v1/kb/{id}/docs/{doc_id}、GET .../content（原件流）、GET .../text（复用 attachment/extract.text_view_bytes）、GET /v1/kb/supported-content-types、（按 Q-4）POST .../retry。
- 验收：直调真实官方栈（tests/support/knowledge_stack.py）验证——删除后列表不再含该文档；原件字节与上传内容一致；文本视图与官方解析器输出一致；支持类型与解析器一致；重试后新标识可检索。
- 验证：make kernel-test（含 tests/test_sentinel.py）；make kernel-lint；make guardrails。
- 风险与回滚：官方删除连源文件一并删，重试须先读原件；新模块须被同域测试直接导入（测试映射门）；revert 该提交。

### T3 内核库元数据端点

- 改动文件：uwork_kernel/knowledge/service.py 或新模块、uwork_kernel/api/kb.py、tests/knowledge/test_kb_service.py。
- 内容：PATCH /v1/kb/{id}（官方 PATCH，name／description）。
- 验收：改名与简介生效并反映在列表；空名 422；库不存在 404。
- 验证：同 T2。
- 风险与回滚：库名允许重复（US-CLI-75），不做唯一性校验；revert 该提交。

### T4 主进程与 preload

- 改动文件：新增 src/main/kb-docs.ts、扩展 src/main/kb.ts、src/preload/index.ts、src/renderer/src/api.ts。
- 内容：新增 IPC 通道（§3.3）；下载保存对话框；受限预览通道（按 Q-7）；类型同步。
- 验收：渲染层零 electron 导入；下载落盘文件与原件一致；预览通道仅本机、脚本禁执行、不落正文日志。
- 验证：make client-check；make guardrails（依赖方向门）。
- 风险与回滚：新增协议须先回写 client-infra 与 observability；revert 该提交。

### T5 渲染层列表页

- 改动文件：新增 pages/knowledge/KnowledgeListPage.tsx、pages/knowledge/KbMetaDialog.tsx、copy/knowledge.ts；扩展 queries/kb.ts；改写 pages/__tests__/Knowledge.test.tsx。
- 内容：卡片网格、搜索、「···」菜单（重命名／编辑简介／删除）、空态与失败态；删除全部技术标签。
- 验收：卡片只显示名称、文档数、简介、最近更新与异常提示；测试断言模型 ID、维度、来源、块数、索引状态字样均不出现。
- 验证：make client-check。
- 风险与回滚：现有判据大量失效，需整体改写而非追加；revert 该提交。

### T6 渲染层详情页与阅读区

- 改动文件：新增 pages/knowledge/KnowledgeDetailPage.tsx、DocumentReader.tsx、AddDocumentDialog.tsx；routes.ts；queries/kb.ts（轮询）。
- 内容：左列表右阅读区、类型分派、预览／原文切换、复制、下载、删除二次确认、处理中与失败文案、状态轮询。
- 验收：六类文档分派正确；处理中与失败文案为用户语言；复制、下载、删除可用；轮询在全部终态后停止。
- 验证：make client-check。
- 风险与回滚：PDF 内嵌阅读器与内容安全策略；revert 该提交。

### T7 弹窗与文案收敛

- 改动文件：pages/knowledge/KbMetaDialog.tsx、AddDocumentDialog.tsx、copy/knowledge.ts、copy/errors.ts；删除 components/models/ModelDefaultsReadOnly.tsx 与 copy/labels.ts 的 kbStatusLabel（含其测试断言）。
- 内容：新建与编辑弹窗去模型区；告知弹窗措辞改写；错误文案改用户语言。
- 验收：全流程零技术词；被替代组件与导出删除且无残留引用。
- 验证：make client-check；make guardrails。
- 风险与回滚：删除前确认无其他消费方（已核实 ModelDefaultsReadOnly 仅知识库页消费）；revert 该提交。

### T8 清理与判据改写

- 改动文件：按 Q-3 结果处理重建索引入口与端点；tests/knowledge/* 与 pages/__tests__/*；scripts/dom-audit.js（若涉及）。
- 内容：删除被替代入口与实现；旧判据改写为新口径；不留双轨。
- 验收：全仓检索被移除标识零命中；内核与前端测试全绿。
- 验证：make guardrails；make kernel-test；make client-check。
- 风险与回滚：误删仍被消费的导出；revert 该提交。

### T9 联调与验收

- 内容：真实链路走查——建库 → 添加文档 → 阅读 → 复制 → 下载 → 删除 → 删库。
- 验收：全链路可用且界面零技术词；失败路径文案可行动。
- 验证：pnpm smoke:kernel（需用户授权）；make check。
- 风险与回滚：真机走查需授权，不以自动化门冒充；整体 revert 分支。

---

## 8. 验证命令

| 阶段 | 命令 |
|---|---|
| 本轮文档自检 | python3 scripts/guardrails/terms.py；python3 scripts/guardrails/doc-links.py；python3 scripts/guardrails/doc-boundary.py |
| 内核 | make kernel-test（scoped：cd uwork-client/backend && uv run pytest tests/knowledge -q）；make kernel-lint |
| 客户端 | make client-check |
| 护栏与生成物 | make guardrails；make paths-check |
| 联调 | pnpm smoke:kernel（需用户授权） |
| 全量 | make check |

---

## 9. 风险与回滚

| 风险 | 影响 | 处置 |
|---|---|---|
| 内核单文件预算 | service.py 已 394 行，新增逻辑会超 400 行 | 投影与文档操作放新模块（projection.py、documents.py） |
| 测试映射门 | 新模块无同域测试会红 | 每个新模块同步补 tests/knowledge 同域测试 |
| 官方删除连源文件 | 重试与下载时序错误会丢原件 | 重试先读原件再删；界面明确提示不可恢复 |
| 预览通道安全 | 新增协议可能引入越权读取或脚本执行 | 仅本机、脚本禁执行、nosniff、零正文日志，先回写 client-infra 与 observability |
| 判据失效 | 14 条前端判据与内核断言失效 | 整体改写，不做双轨兼容 |
| 范围膨胀 | 挂库入口、全文搜索、文件夹、重命名、移动 | 本轮不做（Q-1／Q-2／Q-5／Q-6），列入 §10 |
| 隐性费用 | 重传类操作产生嵌入费用 | 本轮不做重传类操作；失败重试在同库内进行且先告知 |

回滚方式：每阶段独立提交，失败即 revert 该阶段提交；不建分支、不 push（除用户授权）。

---

## 10. 不包含项与后续

- 会话挂库入口（Q-5）：知识库当前无法用于对话，建议另立计划补齐。
- 库内全文搜索（Q-6）、文档重命名（Q-1）、文档移动（Q-2）、文件夹层级。
- 回收站与撤销、跨设备同步、云端企业知识库（P2）。
- 本计划的正典回写（T0）已于 2026-12-24 执行；T1–T9 代码实现已于 2026-12-25 完成。

---

## 附：本轮声明

本次新增两份文档（[research-knowledge-base-ux-2026-12.md](../reports/research-knowledge-base-ux-2026-12.md) 与本文件）并执行 T0 正典回写（docs/specs/ 与 docs/design/ 共 11 个文件，其中 client-ui.md 随实施提交入库）；T1–T9 代码实现分 8 个提交完成，审核后修复 5 处问题，其中失败重试的顺序由「先删后传」改为「先重传成功再删除旧文档」。全程未推送、未建分支、未执行任何破坏性操作。
