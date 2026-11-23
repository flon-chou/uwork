# 客户端外壳与对话工作台整改计划 v1.2（2026-11）

> 状态＝**计划待批准**（v1.2＝v1 经两路独立评审两轮修订，未实施；§0.2 待裁定项按推荐值书写，批准时逐项确认或改判）｜参考基准＝WorkDeck 仓 `dev@265d4dd1`（client 0.5.6；本机已装的 WorkDeck.app 为 0.5.5，比仓库旧，不采用）
> 裁定链＝2026-11-24 用户五项整改要求（①左侧导航布局参考 WorkDeck 最新版 ②主题参考 WorkDeck 方式、不再多套色系 ③会话列表样式 ④默认页改为对话窗口页 ⑤输入区支持选模型、多行文本、上传附件；已选工作空间的会话不允许更改工作空间）＋沿用 2026-11-23 既有裁定（设置入口在左下角个人信息行；A-1 Token 重设计；A-6 Chat 模型选择按组织策略过滤；A-8 渲染层接线单列小计划）
> 基线＝分支 `feat/phase1-6-audit-2026-11` 末端 `95eea10`（该分支本身待用户审后合并）
> 关联=[client-ui.md](../design/client-ui.md)、[client.md](../design/client.md)（US-CLI-14/16/17/22/27/29/45/48/51/53/59/70/72）、[software-design.md](../design/software-design.md)（§1.4/§3.10/§5.6/§7.1/§8.5/§8.6/§8.13/§9.3/§11.1/§11.6）、[glossary.md](../design/glossary.md) A.2.8、[implementation-plan-2026-11.md](implementation-plan-2026-11.md) §2/§5/§8、[审核报告](../reports/audit-phase1-6-full-2026-11.md) §12

## 0. 裁定与边界

### 0.1 已定事项（本计划直接执行）

| # | 内容 |
|---|---|
| 裁定-1 | 外壳、会话列表、输入区、默认页、主题机制五项按 §2 目标形态整改；WorkDeck 只借结构与机制 |
| 裁定-2 | 会话列表保留需求判据的两组结构（上组「按会话」平铺、下组「自定义空间」，均可收起，client.md:458）——WorkDeck 的单一平铺列表不照搬 |
| 裁定-3 | 色系沿用 A-1 裁定的结果（2026-11-24 用户确认颜色设计暂无问题）；保留哪一套见 Q2 |
| 裁定-4 | 凭证红线不让步：官方凭证存储已实证明文落库（§1 D15），按 software-design §1.4／§3.10 的预定口径「禁用官方明文存储、产品层转钥匙串」处置，即网关凭证落库只存占位、真实令牌由主进程注入内核环境（Q12 的内核改动之一） |
| 边界-1 | 除 Q12 列明的两处内核改动外，内核产品层零新增（GUARDRAIL-16 余量 7 行，9593/9600）。实施中若发现别的内核改动需求，停下上报 |
| 边界-2 | 不搬 WorkDeck 的以下要素：壁纸主题、字体大小档位、消息渠道页签、命令面板与搜索、标签页面板、悬停预览卡、「显示更多」截断、`@`／`/` 触发、自绘应用菜单。前两项 UWork 判据明确不提供（client.md:1647、:1650），其余无对应需求 |
| 边界-3 | A-8「渲染层接线」只吸收与本计划直接相关的部分（Chat 消费内核产品事件、挂载 CreditGuard／RetrievalFailureNotice、模型选择、最小工具确认卡）；专家选择器、能力启停界面等仍留 A-8 小计划 |
| 边界-4 | 附件以 MVP 提前交付，US-CLI-59 优先级与闭合状态不变（仍 P1，其 GWT 不在本计划标绿）；会话行菜单只提前其容器部分（US-CLI-54 仍 P1） |

### 0.2 待裁定项（计划按「推荐」书写；批准时确认或改判）

| # | 问题 | 推荐 | 依据 |
|---|---|---|---|
| Q1 | 主题机制的落点 | 单套语义 token 加明度三选一；外观选择器＝左下角账户菜单→外观→画廊三卡（浅色／深色／跟随系统，各带线框预览） | WorkDeck 基础主题即一套 token 加明度三选一（`theme/themes/defaultTheme.ts`、`features/shell/ThemeGallery.tsx:73-108`） |
| Q2 | 保留哪一套色系 | 纸墨（UWork 现默认色系，政务文书纸墨方向） | client-ui.md §1 艺术方向；A-1 重设计按纸墨做。另一套黛山的种子色其实等于 WorkDeck 默认主题的种子色 |
| Q3 | 皮肤覆盖机制（注册表、白名单、覆盖层文件、等值测试） | 删除实现；术语表与软件设计保留「主题包为 P2 演进位」的登记 | US-CLI-70:1650；WorkDeck 的壁纸主题也是同一套稀疏覆盖机制，UWork 不搬 |
| Q4 | 设置页是否保留「外观」段 | 不保留，只留账户菜单画廊；US-CLI-70 入口措辞与 US-CLI-72 设置分组清单同步回写 | 避免同一设置两处入口；US-CLI-72（client.md:1696-1712）把外观登记为设置分组，须注明新入口 |
| Q5 | 侧栏折叠方式 | 照 WorkDeck：折叠到 0 宽，主卡左上角悬浮展开钮；取消现有 64px 图标栏 | 用户要求参考 WorkDeck |
| Q6 | 导航条目归位 | 上部：新会话（⌘N／Ctrl N）、工作空间；底部：专家、能力市场、知识库、计费与套餐；「我的组织」进账户菜单 | WorkDeck：上部放动作与高频入口，底部放目的地且不超过 4 项 |
| Q7 | 会话行悬停菜单范围 | 本期只做「迁移到空间…」；重命名／归档／删除不提前（US-CLI-54 为 P1） | client.md:1287。WorkDeck 行菜单有重命名、停止执行、归档、永久删除四项（`features/shell/sessionRowMenu.ts:19-38`），本期只取一项 |
| Q8 | 概览页去留与功能落位 | 整体移除。退出登录→账户菜单（二次确认）；旧数据导入引导→登录后一次性引导条（可跳过，跳过不再提示）加设置页常驻「导入旧能力」入口；账号与数据根→账户菜单头块；工作空间入口→上部导航 | client.md:41 早已裁定默认进新会话空态、不设独立欢迎页；client.md:1168 要求导入向导有「首次启动或设置入口」 |
| Q9 | 会话创建时机与标题 | 首条消息发送时才建会话；标题取首条消息前 30 字（不触发官方自动标题，省一次模型调用）；「新会话」只回到新会话空态 | 避免空会话堆积；现状所有会话同名「工作台会话」 |
| Q10 | 「已选工作空间的会话不允许更改」的范围 | A＝输入区不提供改空间入口（草稿期可选，会话建立后只读）；「迁移到空间」保留在会话行菜单，US-CLI-17 不变。B＝彻底不允许，须改判 US-CLI-17、US-CLI-54 与 US-ENT-01 | 推荐 A。WorkDeck 的目录 chip 会话内可切换（`features/kernel/KernelWorkspaceView.tsx:2264`），用户这句是对 WorkDeck 的有意偏离 |
| Q11 | 附件 MVP 范围，及其与 2026-11-06 已裁口径的偏离 | 文本类文件先行；图片是否放开取决于 T9 首步实测（网关在途估算把请求体字节数除以 4 当输入 token，一张 1MB 图片会被估成约 34 万 token，可能误停轮）。偏离已裁口径处明示：每会话 50 项→单条消息 ≤20 个；不设单文件上限→文本 ≤1MB 内联；引用式清单与失效管理→仅做存在性探测。PDF／Office／音视频本期不支持并明确提示 | 已裁口径见 client.md:1408-1411、software-design.md §11.6；文档解析依赖阶段 7（US-CLI-77/78） |
| Q12 | **内核两处改动与预算处置（阻断）** | 做：①`POST /v1/kernel/bearer`——运行时更新内核持有的登录令牌与网关令牌；②网关凭证落库只存占位、`GatewayChatModel` 构造时从内核环境取真实令牌。合计约 25 行。预算：A＝先在内核削减等量行（如同类异常映射样板合并），不足部分上调上限并回写总纲与架构；B＝直接上调上限至 9,650；C＝不改内核——登录态靠重启内核续期、网关令牌明文落库（两项都违背既有设计口径，不推荐） | 登录令牌 14 分钟一换而内核读自身环境变量（`uwork-client/backend/uwork_kernel/billing_round.py:174-184`）；官方凭证明文落库实测见 §1 D15，红线见 software-design.md:90、:1387 |

### 0.3 计划默认项（随批准一并生效，可在批准时否决）

| # | 默认 |
|---|---|
| D-1 | 账户行：保留 2026-11-23 裁定的行尾设置齿轮直达设置；另加账户按钮弹菜单（账号信息、我的组织、外观、设置、退出登录） |
| D-2 | 侧栏折叠状态设备级持久化（WorkDeck 按账号持久化；UWork 的载体是设备级文件，账号级设置不经此文件） |
| D-3 | 最小工具确认卡纳入本期：收到官方 `REQUIRE_USER_CONFIRM` 显示卡片，「允许」「拒绝」仅本次生效，经 `POST /chat/` 回传官方确认结果事件；否则一轮会挂起（US-CLI-14） |
| D-4 | Windows 保留系统标题栏，侧栏顶部留一行折叠钮；不照搬 WorkDeck 的 32px 自绘顶条 |
| D-5 | 新会话默认模型：记住用户上次选择（设备级），无记录取目录第一个可用模型 |
| D-6 | 发送键：Enter 发送、Shift+Enter 换行、输入法组合中的回车不发送 |
| D-7 | 附件逻辑放主进程；路径规则镜像内核 `space_policy.py`，由 Python 测试比对两边一致 |
| D-8 | 品牌行照 WorkDeck 用中性字标「UWork」，去掉朱砂印章与「政务文档工作台」副题（随 Q2 裁定「不做政务文书主题化包装」调整，可在批准时否决）；认证页品牌面本轮不动，另行裁定 |
| D-9 | 真链路验收门在内核武装形态下经真实网关跑，且包含开轮步骤；做不出来按阻断上报，不降级为走查清单（总纲 §2「跨层链路必有集成用例」） |
| D-10 | 回复进行中硬禁发送（输入框进入只读等待态，只保留停止键） |

### 0.4 裁定结果（2026-11-24，逐项确认中）

| # | 裁定 | 落点 |
|---|---|---|
| Q1 | **按推荐**：单套语义 token 加明度三选一；外观选择器＝账户菜单→外观→画廊三卡 | §2.3、T8 |
| Q2 | **保留纸墨色系；不做「政务文书」主题化包装，也不要靛蓝色系**（用户原话：不要搞政务文书那套，也不要 AI 味的靛蓝色系，可以是「纸墨」） | client-ui.md §1 艺术方向去主题化表述，定义为中性的「纸墨」；品牌行见 D-8 |
| Q3 | **按推荐**：删除皮肤覆盖机制实现；术语表与软件设计保留 P2 演进位登记 | T0、T8 |
| Q4 | **按推荐**：设置页不留外观段，只留账户菜单画廊；US-CLI-70、US-CLI-72 措辞同步回写 | T0、T5、T8 |
| Q5～Q12 | 待答复（推荐值见 §0.2） | — |

## 1. 现状诊断（调研与实证）

调研方式：三个只读子代理读 WorkDeck 源码，两个读 UWork 现状与需求约束；另起真实内核加仿真上游做探针实测。行号指基线 `95eea10`，前端路径省略前缀 `uwork-client/frontend/src/`。

| # | 问题 | 证据 | 影响 |
|---|---|---|---|
| D1 | **对话页收不到真实回复** | 实测官方流式帧以 `type` 判别（`REPLY_START`、`TEXT_BLOCK_DELTA` 的 `delta`、`TOOL_CALL_*`、`MODEL_CALL_END`、`REPLY_END`；产品事件为 `CUSTOM` 加 `name/value`）；`renderer/src/pages/Chat.tsx:71-157` 读 `event.kind`／`payload`，`main/chat.ts` 原样转发无适配。那套 `reply_started/text/…` 形状只存在于测试桩（`pages/__tests__/Chat.test.tsx:82-106`）、预览桩，以及主进程自己合成的打断事件 | 真实环境助手文本不渲染、进行态不收尾 |
| D2 | **会话没有模型配置** | `main/chat.ts` 建 Agent 时写死模型名，建会话体只有 `{agent_id, name}`；主进程无网关令牌与内核凭证引导代码。内核侧完整正确流程见 `uwork-client/backend/tests/test_e2e_l1b.py`：:374 注入登录态、:363-425 网关凭证与建会话、:427-437 绑定与开轮。实测：不带配置的会话可建可触发，但状态停在 `running` | 真实环境对话跑不出结果 |
| D3 | **内核从未持有登录态** | `main/kernel.ts` 启动内核只注入密钥、数据根、云端地址，未注入 `UWORK_KERNEL_BEARER`；内核在该变量缺失时按开发形态透传计费门（`uwork-client/backend/uwork_kernel/billing_round.py:174-184`、`billing_gate.py:1-12`） | 计费门形同虚设；模型调用缺轮次标识会被云端网关拒 |
| D4 | **发送前没有开轮** | 内核持登录态时 `POST /chat/` 无预检轮直接 409（`billing_gate.py` 入口门）；主进程 `chat:send` 直调官方 `/chat/`；前端对 `/round` 零引用。标准写法见 `test_e2e_l1b.py:432-437` | 武装后对话必然被拒 |
| D5 | **登录态续期机制缺失** | 登录令牌 14 分钟一换（`main/auth.ts:47`）；内核每次调用读自身环境变量，无更新通道；软件设计未规定 | 武装后十几分钟即失效 |
| D6 | **官方凭证明文落库** | 探针实测：经 `POST /credential/` 写入的密钥在账号库 `accounts/<account_id>/engine.db` 里可直接读出（`strings` 命中）。红线原文 software-design.md:90、:1387；GUARDRAIL-19 要求数据根无凭证明文 | 网关令牌若照内核测试的写法建凭证，即触红线 |
| D7 | 打开有历史的会话显示空态 | `Chat.tsx:52` 消息初值为空；无历史消息桥。官方 `GET /sessions/{id}/messages` 可用（实测 200），带游标与分页字段 | 历史会话不可回看 |
| D8 | 历史与流重放没有衔接 | 官方流接口带 `after` 游标，不带则重放当前轮整段日志；`main/chat.ts` 打流时不带游标 | 末条回复会重复渲染；长会话只有最近 50 条 |
| D9 | 工具请求确认时无承接面 | 官方有 `REQUIRE_USER_CONFIRM` 帧；对话页无确认卡；US-CLI-14（P0）要求询问卡片 | 一轮挂起，用户只能停止 |
| D10 | 默认页是概览页 | `renderer/src/App.tsx:120` `/` 转 `/home`；「概览」在需求判据零命中，client.md:41 早已裁定默认进新会话空态 | 与裁定相反 |
| D11 | 概览页挂着四项唯一入口 | 退出登录 `pages/Home.tsx:52-59,89-97`（全渲染层唯一）；旧数据导入引导 `:116-130`（设置页也无入口）；数据根展示 `:150-156`；工作空间页入口 `:69,110`（无自定义空间时该页不可达） | 删页前须安置 |
| D12 | 两套色系与判据不一致 | `theme/skins.ts`、`main/settings.ts:20`；US-CLI-70:1650 写明主题包「本故事不实现，仅登记」。该皮肤机制移植自 WorkDeck（注册表、白名单、覆盖层同构） | 去掉多套色系即回到判据原位 |
| D13 | 侧栏结构 | 实底大按钮「新会话」、会话树限高 40%、三个带小标题的导航组挤在下方（`components/shell.css`、`components/AppShell.tsx`） | 与 WorkDeck「动作在上、列表居中、目的在下」相反 |
| D14 | 会话行只有图标加名称 | 无时间、无状态、无悬停操作；数据面只带 `session_id/agent_id/name`。官方列表项其实带 `status`、`updated_at`、当前模型（实测） | 难以辨认与定位 |
| D15 | 输入区只有输入框加发送键 | `Chat.tsx:263-269`：Sender 默认单行起步（自动增高到 8 行），无工具条、无模型选择、无附件、无空间选择；停止键在页头 | 与桌面客户端输入区差距大 |
| D16 | 开轮端点漏登记 | `POST /v1/chat/{session_id}/round` 已实现（`billing_round.py:255`），软件设计 §8.13 本地端点表无此行 | 违反「先登记再实现」 |

## 2. 目标形态

### 2.1 对话链路（④⑤的前置，先于一切界面）

真实可用的一条回复需要完整走通：

1. 主进程取网关令牌（云端 `POST /api/v1/gateway-tokens`，直连；密文经 Electron safeStorage 存 Electron userData 下的账号专属文件，按 `auth-session-store` 形制原子替换），登出与清除本地数据时删除。
2. 登录后主进程启动内核时注入三样：登录令牌、网关令牌、网关地址。令牌续期后经 `POST /v1/kernel/bearer` 推给内核（Q12）。
3. 在内核建立或复用网关凭证：官方 `GET`／`POST /credential/`，类型 `uwork_gateway_credential`，落库的密钥字段只存占位串，真实令牌由内核从环境取（Q12、裁定-4）。
4. 首条消息发送时建会话：`POST /sessions/` 带 `chat_model_config {type, credential_id, model, parameters:{}}` 与标题，再绑定空间。
5. 每轮发送：会话无归属的先补绑定，再 `POST /v1/chat/{session_id}/round {model_id}` 开轮得到 `reply_id`，再 `POST /chat/`；开轮被拒时把原因显式呈现（US-CLI-46）。回复进行中硬禁发送（D-10）。
6. 流式帧由主进程归一为内部事件，渲染层按 `reply_id`、`block_id` 归并；打流带历史游标避免重放重复；`REPLY_END` 收尾并刷新列表。
7. 打开会话先加载历史（官方 `GET /sessions/{id}/messages`，默认 50 条，可加载更早）。
8. 工具请求确认时显示确认卡（D-3）；内核产品事件按 §2.1.1 处理表承接。

#### 2.1.1 事件处理表

| 事件 | 处理 |
|---|---|
| `REPLY_START`／`REPLY_END` | 开始、收尾；`finished_reason` 四值与 `error` 分别给终态文案 |
| `TEXT_BLOCK_*`／`THINKING_BLOCK_*` | 按 `block_id` 归并增量；思考过程折叠展示 |
| `TOOL_CALL_*`／`TOOL_RESULT_*` | 过程行 |
| `DATA_BLOCK_*`（模型或工具返回的图片） | 渲染为图片 |
| `MODEL_CALL_END` | 用量信息 |
| `REQUIRE_USER_CONFIRM` | 确认卡；回传只带「是否允许」与对应工具调用，不带长期允许规则 |
| `USER_INTERRUPT` | 已打断终态行；与主进程合成的打断事件去重 |
| 官方 `chat_input_failed`／`chat_input_cancelled`（不带 `REPLY_END` 的失败通知） | 错误行，用户消息不静默丢失 |
| 产品 `billing_stopped` | CreditGuard |
| 产品 `retrieval_failed`／`rerank_failed`／`retrieval_fatal` | RetrievalFailureNotice |
| 产品 `context_compacted` | 「已压缩 N 条历史」提示 |
| 产品 `context_compaction_failed` | 错误行，建议新建会话（US-CLI-27） |
| 产品 `assistant_output_rejected` | 错误行，不当成功（US-CLI-28） |
| 产品 `assistant_output_retry`、`param_ineffective`、`thinking_ineffective_risk` | 仅诊断，不打扰用户 |
| `HINT_BLOCK`、队列变化、超迭代数 | 忽略 |

### 2.2 外壳（①）

| 区域（自上而下） | WorkDeck 做法 | UWork 目标 |
|---|---|---|
| 顶部拖拽行 | macOS 48px，右端折叠钮；Windows 另有 32px 自绘顶条 | macOS 同；Windows 保留系统标题栏，侧栏顶部留一行折叠钮（D-4） |
| 品牌行 | 字标加版本芯片，已去标志 | 中性字标「UWork」，去印章与副题（D-8） |
| 上部导航 | 「新会话」为普通导航行带快捷键提示，另 1 个高频入口 | 新会话、工作空间；去掉实底大按钮 |
| 会话列表 | 占满中部，独立滚动 | 同；两组结构保留（裁定-2） |
| 底部导航 | 目的地入口，上方一条分割线，无小标题，超过 4 项进「更多」 | 专家、能力市场、知识库、计费与套餐；去掉分组小标题 |
| 账户区 | 账户按钮弹菜单 | 账户按钮弹菜单；行尾保留设置齿轮（D-1） |
| 折叠 | 折到 0 宽，主卡左上角悬浮展开钮 | 同（Q5、D-2）；展开钮避让红绿灯（macOS 非全屏左侧留 116px，全屏 48px）；各页页头兼作窗口拖拽区 |
| 主卡 | 四边 4px 间隙、1px 描边、圆角 14、xs 影；侧栏无分隔线 | 间隙由 6px 改 4px（游客框同步），其余同 |
| 导航态 | 悬停与在位同形（导航行底色加主文字色），在位多一档字重 500；无指示条、无品牌淡染 | 同；字重即非颜色通道，满足 client-ui §4 选中双通道 |

### 2.3 主题（②）

- 一套语义 token（`tokens.css` 亮暗两块）加明度偏好三选一；去掉皮肤轴、皮肤覆盖层与白名单（Q3）。
- 外观选择器：账户菜单→外观→画廊弹窗。可访问结构保持「名为外观模式的单选组，三个选项名为浅色、深色、跟随系统」，卡面文案用明亮界面／暗色界面／随系统明暗切换，卡内线框预览。
- 首帧：主进程按明度偏好设置 `nativeTheme.themeSource`，窗口 `show:false` 到就绪再显示；建窗 URL 只带明度种子。
- 看守测试：实色等值与角色对比度（已有），新增表面梯 ΔL* 断言、色值字面量棘轮（基线冻结、只减不增）、首帧种子、画廊负例（无壁纸／玻璃／自定义样式入口）。

### 2.4 会话列表（③）

- 行：最小高 32px、内边距 7px 10px、圆角 6（控件档）、标题 13px 单行省略、行尾时间 12px（今天 HH:mm，更早 MM/DD）；无行首图标。
- 状态：`running` 显示主色呼吸点（尊重系统减弱动效）并隐去时间；`awaiting_permission`／`awaiting_external_result` 显示「待确认」徽标，点击进入该会话处理确认卡。
- 悬停：底色加行尾「···」；在位：悬停形加字重 500 加 `aria-current`。「···」与右键同一菜单，本期一项「迁移到空间…」（Q7、Q10）。
- 空间行（下组）：文件夹图标、名称、会话数；悬停浮出「管理」。
- 排序：按最近更新倒序。上组内不做时间分组（判据写明平铺）。
- 加载中、不可用（可重试）、空三种状态沿用现状。

### 2.5 默认页与新会话空态（④）

- `/` 与 `/chat` 落到新会话空态：一句按时段的基本问候语加居中输入卡加预置问题卡（点击只填入输入框）。按 client.md:41，只此一句问候，不做问候系统、氛围层或壁纸。
- 会话在首条消息发送时创建（Q9）；「新会话」与 ⌘N 只回到新会话空态。
- 草稿态到会话态的切换不丢首条消息（单一聊天路由元素，或把消息状态提到路由之外）。
- 概览页移除，四项功能按 Q8 落位。

### 2.6 输入区（⑤）

- 底部悬浮卡：与阅读列同宽（860px）、圆角 10（面档）、无边框、sm 影、容器底，保留现有聚焦双层环；消息列从卡后滚过并在输入面上缘渐隐。
- 文本框：AntD X `Sender`，`autoSize` 3～6 行；按键规则见 D-6；回复进行中进入只读等待态（D-10）。
- 卡头：附件条与确认卡。工具条：左「附件」「工作空间」chip；右「模型」pill、发送／停止（进行中变停止，走打断）。
- 模型 pill：目录来自 `GET /v1/models`，按组织策略过滤（A-6），不可用置灰并给原因，行悬浮倍率卡（US-CLI-45）；草稿期本地暂存、建会话时带入。
- 会话中切换模型的状态机（US-CLI-29）：成功→pill 立即显示新模型，下一轮生效；409→pill 回落到实际生效模型并标「待应用」，不自动重试；422／404／其他失败→「切换未生效」并给原因，不改本地状态；下一轮 `REPLY_START` 时 pill 一律显示实际生效值。
- 工作空间 chip：草稿期可选自定义空间或「默认空间」；会话建立后只读显示所属空间并说明不可更改（Q10）。

## 3. 设计回写清单（T0 先行；涉需求判据的以 §0.2 裁定为准）

| 文档 | 回写内容 |
|---|---|
| client-ui.md | §1 艺术方向去主题化：删「政务文书」表述与朱砂印的品牌职责，改写为中性的「纸墨」（暖纸表面、墨色文字、青绿主色），取值不动（Q2）；§2 外壳按 §2.2 重写（含 macOS 与 Windows 差异、拖拽区、避让量）；§3 改为单套 token 加明度，删皮肤覆盖层与白名单；§5 删「概览」，按真源用语「新会话空态」登记对话页、会话列表、输入区形制，设置页删外观段；§7、§9 相应改写；§8「皮肤扩展流程」整节删除，改为「主题演进位（P2）」说明 |
| software-design.md | §1.4 与 §3.10：把「实现前验证项」改写为已验证结论（官方凭证明文落库）与产品层处置（占位加环境注入）；§5.6 或 §7.1 登记内核登录态与网关令牌的注入、续期机制；§8.13 补登 `POST /v1/chat/{session_id}/round`（D16）与 `POST /v1/kernel/bearer`，并注明客户端消费官方 `/credential/`、`/sessions/{id}/messages`；§8.13 模型切换行「整对象替换」措辞与 §9.3 统一；§11.1 键域去 `appearance.theme`（存量值忽略、不报损坏），增 `composer.last_model_id`、`migration.hint_dismissed`、`sidebar.collapsed`（均设备级）；§11.6 增「MVP 提前交付范围与实现位置」 |
| client.md | US-CLI-70 入口措辞（Q4：:37 信息架构树、:1641 故事句、:1657 分场景表）；US-CLI-72 外观行注明新入口（:1696-1712）；US-CLI-59 增「MVP 部分提前，判据待 P1 收口」注记；US-CLI-54 增「行菜单容器提前」注记；US-CLI-29:734 交叉引用由 46 改 45 |
| glossary.md | A.2.8「外观」去掉皮肤轴表述；「皮肤」条改为 P2 演进位登记。回写时避开术语表登记的禁用同义词 |
| implementation-plan-2026-11.md | §5 P1 表为 US-CLI-59 与 US-CLI-54 留「部分提前」痕；Q12 若上调预算，§2 内核预算行同步 |
| docs/design/README.md | :28 对 client-ui.md 的描述同步 |
| 审核报告 | §10 增补勘误：对话链路在前端半边未接通，阶段 5 相关「通过」结论对前端不成立 |

## 4. 任务分解

执行方式：主会话统筹、TDD 串行。T1～T8 共同修改 `preload/index.ts`、`renderer/src/api.ts`、`App.tsx`、`main/settings.ts`，**不得并行派发**；仅 T8 中纯 `theme/` 目录内的新测试可派子代理。新增用例须保持默认测试集不超过 60 秒。路径省略前缀 `uwork-client/frontend/`。

### T0 设计回写与登记

**依赖**：用户批准 §0.2。**Files**：§3 表中七份文档。**验证**：`make guardrails`。

### T1 内核：登录态与网关令牌的注入、续期（Q12，回指 US-CLI-52 凭证红线）

**Files**：修改 `uwork-client/backend/uwork_kernel/billing_round.py`（新增 `POST /v1/kernel/bearer`，注册在转发云端的代理路由之前；网关凭证占位解析）、`uwork-client/backend/uwork_kernel/app.py`（路由装配）；新建 `uwork-client/backend/tests/test_kernel_bearer.py`；预算削减所涉文件由 T1 首步盘点确定。

**Interfaces**：
- `POST /v1/kernel/bearer`，请求体 `{ login_token?: string; gateway_token?: string }`，票据门内，无票据 401；写入内核进程环境 `UWORK_KERNEL_BEARER`、`UWORK_GATEWAY_TOKEN`。
- 网关凭证落库的密钥字段存占位串 `env:UWORK_GATEWAY_TOKEN`；`GatewayChatModel` 构造时解析占位并取环境里的真实令牌。

**TDD**：
- [ ] 首步盘点可削减的重复与样板（如 `spaces_router.py` 中绑定与迁移两处相同的异常映射），列出削减清单与行数
- [ ] 无票据调用新端点返回 401；带票据更新后 `RoundBilling.authorization()` 读到新令牌
- [ ] 用占位串建网关凭证后，账号库文件中搜不到真实令牌（红验）
- [ ] `make guardrails` 的预算计数不高于批准的口径

**验证**：`make kernel-test`、`make kernel-lint`、`make guardrails`。

### T2 主进程：令牌获取与凭证引导（回指 US-CLI-22/29）

**Files**：新建 `src/main/gateway-token.ts`、`src/main/gateway-credential.ts`、`src/main/__tests__/gateway-credential.test.ts`；修改 `src/main/kernel.ts`、`src/main/auth.ts`、`src/main/chat.ts`、`src/main/chat-sidebar.ts`、`src/preload/index.ts`、`src/renderer/src/api.ts`、`src/main/__tests__/chat-sidebar.test.ts`。

**Interfaces**：
- 网关令牌：按账号存 Electron userData 下的 safeStorage 密文文件（文件名带账号标识，原子替换，后端不可用时不落盘）；登出与清除本地数据时删除；云端返回 `GATEWAY_TOKEN_INVALID` 时重签并推给内核。
- `supervisor.start(accountId, { loginToken, gatewayToken })` 注入内核环境；登录令牌续期成功后调用 T1 的端点。
- `ensureGatewayCredential(): Promise<string>`——`GET /credential/` 找 `type === "uwork_gateway_credential"`，无则 `POST /credential/`（请求体 `{data:{type, api_key:"env:UWORK_GATEWAY_TOKEN", base_url}}`，`base_url` 为 `{cloud}/api/v1/model-gateway/v1`）→ 返回 `credential_id`。
- `chat.enter(options?: { fresh?: boolean; spaceId?: string; modelId?: string; title?: string })`：fresh 分支保证凭证、取模型（D-5）、建会话带 `chat_model_config` 与 `name`、绑定。去掉 Agent 创建体里写死的模型名。
- `resolveDefaultModel(catalog, lastModelId)`：纯函数。

**TDD**：
- [ ] 凭证引导决策纯逻辑先红后绿
- [ ] `planEnter` 增 `modelId` 透传
- [ ] 真机验证一次取令牌、建凭证

**验证**：`make client-check`。

### T3 流式适配、开轮发送与历史加载（回指 US-CLI-27/28/46/53）

**Files**：新建 `src/main/chat-stream.ts`、`src/main/__tests__/chat-stream.test.ts`、`src/main/__tests__/fixtures/official-stream-frames.sse`、`src/renderer/src/pages/chatStreamReducer.ts`、`src/renderer/src/pages/__tests__/chatStreamReducer.test.ts`、`uwork-client/backend/tests/test_official_stream_frames.py`；修改 `src/main/chat.ts`、`src/preload/index.ts`、`src/renderer/src/api.ts`、`src/renderer/src/pages/Chat.tsx`、`src/renderer/src/pages/__tests__/Chat.test.tsx`。

**Interfaces**：
- `parseSseFrames(buffer): { events: string[]; rest: string }`（纯函数，覆盖跨块截断与多行 `data:`）。
- `normalizeStreamFrame(raw: unknown): StreamEvent | null`，事件集合按 §2.1.1 处理表。
- `applyStreamEvent(state, event): ChatStreamState`。
- IPC：`chat:send` 流程改为「补绑定→开轮→`/chat/`」，开轮失败返回结构化原因；`chat:history` 返回 `messages`、`event_cursor`、`is_running`、`has_more`；`chat:open` 增 `after` 游标；`chat:confirm`、`chat:setModel`（结果 `applied|conflict|invalid|not_found|failed`）。

**TDD**：
- [ ] 后端测试起真实内核加仿真上游，把原始 SSE 字节转储与入库夹具比对（不一致即红，防官方升级后形状漂移）
- [ ] 适配器与分帧用例直接读入库夹具；§2.1.1 处理表逐行有例
- [ ] reducer：增量拼接、工具行、四种结束原因与错误收尾、历史已含某 `reply_id` 时重放不重复
- [ ] 未绑定空间的会话首次发送前自动补绑定
- [ ] `Chat.test.tsx` 改用真实帧形状

**验证**：`make client-check`、`make kernel-test`。

### T4 输入区（回指 US-CLI-14/29/45/53）

**Files**：新建 `src/renderer/src/components/ChatComposer.tsx`、`ModelPicker.tsx`、`ConfirmCard.tsx`、`components/chat-composer.css`、`components/__tests__/ChatComposer.test.tsx`、`ModelPicker.test.tsx`、`ConfirmCard.test.tsx`；修改 `src/renderer/src/pages/Chat.tsx`、`pages/chat.css`、`src/renderer/src/api.ts`；复用 `components/ModelRatioHover.tsx`。

**TDD**：
- [ ] 多行增高与按键规则（含输入法组合回车不提交）
- [ ] 回复进行中 Enter 不产生第二次 `chat:send`
- [ ] 模型置灰与原因；倍率悬浮；草稿期选择只存本地
- [ ] 切换状态机四态与「切换调用次数恒为 1」
- [ ] 停止键触发打断
- [ ] 确认卡允许与拒绝各回传一次，且载荷不含长期允许规则（负例）
- [ ] 全部控件可键盘到达

**验证**：`make client-check`。

### T5 默认页、新会话空态与概览页退役（回指 US-CLI-48/51）

**Files**：删除 `src/renderer/src/pages/Home.tsx`、`pages/home.css`；修改 `src/renderer/src/App.tsx`、`pages/Login.tsx`、`pages/Register.tsx`、`pages/MigrationWizard.tsx`、`pages/Capabilities.tsx`、`pages/Chat.tsx`、`useEnterChat.ts`、`components/AppShell.tsx`、`pages/Settings.tsx`（加「导入旧能力」常驻入口）、`src/main/settings.ts`（`migration.hint_dismissed`）；新建 `components/MigrationHint.tsx`；修改 `pages/__tests__/A11yWalk.test.tsx`、`components/__tests__/AppShell.test.tsx`。

**TDD**：
- [ ] `/` 与 `/chat` 渲染新会话空态且输入框可用
- [ ] 预置问题点击只填入
- [ ] 发送后建会话、切到会话路由，首条消息与进行中的回复不丢失
- [ ] 七处 `/home` 跳转改向
- [ ] 引导条可跳过且不再出现；设置页有导入入口

冷启动：用 `scripts/cold-start.sh` 实施前后各测一次（测点为进程起点到主窗口加载完成），另记录窗口显示时刻；判据为 US-CLI-51 的 ≤3 秒且不劣于基线。**验证**：`make client-check`。

### T6 外壳重排（回指 US-CLI-50）

**Files**：修改 `src/renderer/src/components/AppShell.tsx`（品牌行去印章与副题）、`components/shell.css`、`components/__tests__/AppShell.test.tsx`、`src/main/settings.ts`（`sidebar.collapsed`）、`src/renderer/src/App.tsx`（游客框间隙）；各页页头样式；新建 `components/AccountMenu.tsx`、`components/__tests__/AccountMenu.test.tsx`。

**TDD**：
- [ ] 区域顺序与导航条目（Q6）
- [ ] 悬停与在位同形、在位字重 500
- [ ] 折叠到 0 宽、悬浮展开钮、避让红绿灯、设备级持久化
- [ ] 非对话页有可拖拽的页头
- [ ] ⌘N／Ctrl N 回新会话空态
- [ ] 账户菜单条目与退出确认；无「概览」项

### T7 会话列表样式（回指 US-CLI-16/17）

**Files**：修改 `src/renderer/src/components/SessionTree.tsx`、`components/shell.css`、`src/main/chat-sidebar.ts`、`src/renderer/src/api.ts`、`pages/Workspace.tsx`（迁移弹窗由手填会话 ID 改为从会话下拉选择）、`pages/__tests__/Workspace.test.tsx`、`src/main/__tests__/chat-sidebar.test.ts`；新建 `components/SessionRowMenu.tsx`、`components/__tests__/SessionTree.test.tsx`（从 AppShell.test 拆出）、`components/__tests__/SessionRowMenu.test.tsx`。

**Interfaces**：会话行视图增 `updated_at`、`status`、`model`。

**TDD**：
- [ ] 行结构、时间格式、两种状态标记、减弱动效
- [ ] 悬停「···」与右键同菜单
- [ ] 迁移菜单内选目标空间完成迁移；非空闲禁用并说明
- [ ] `REPLY_START`／`REPLY_END` 后刷新列表

### T8 主题收敛（回指 US-CLI-70/50）

**Files**：删除 `src/renderer/src/theme/skins/`、`theme/skins.ts`、`src/renderer/src/themeStore.ts`、`pages/settings.css`；修改 `theme/tokens.css`、`theme/solids.ts`、`src/renderer/src/theme.ts`、`main.tsx`、`App.tsx`、`api.ts`、`pages/Settings.tsx`、`renderer/index.html`、`src/main/settings.ts`、`main/settings-ipc.ts`、`main/index.ts`、`src/preload/index.ts`、`preview/main.tsx`、`preview/index.html`、`components/BrandSeal.tsx`（注释）、`components/shell.css`（注释）；新建 `components/AppearanceGallery.tsx`、`components/__tests__/AppearanceGallery.test.tsx`、`theme/__tests__/surface-ramp.test.ts`、`theme/__tests__/color-literal-ratchet.test.ts`；修改 `theme/__tests__/theme-solids.test.ts`、`pages/__tests__/Appearance.test.tsx`、`pages/__tests__/A11yWalk.test.tsx`、`src/main/__tests__/settings.test.ts`。

**TDD**：
- [ ] 存量皮肤值读取不报损坏并回落
- [ ] 画廊三卡即时生效并持久化、可访问名符合 §2.3；画廊负例
- [ ] 表面梯相邻 ΔL*≥2、侧栏与画布≥2.5
- [ ] 色值字面量棘轮：`src/renderer/src` 内 `theme/tokens.css` 之外冻结现状、只减不增
- [ ] 首帧种子只带明度、明度轴与 antd 算法一致

### T9 附件 MVP（回指 US-CLI-59，不闭合）

**Files**：新建 `src/main/chat-attachments.ts`、`src/main/__tests__/chat-attachments.test.ts`、`uwork-client/backend/tests/test_attachment_rules_parity.py`；修改 `src/main/chat.ts`、`src/preload/index.ts`（增 `getPathForFile`）、`src/renderer/src/api.ts`、`components/ChatComposer.tsx`。

**Interfaces**：
- `classifyAttachmentPath(realPath)`→`deny|ask|ok`；规则镜像 `uwork-client/backend/uwork_kernel/space_policy.py` 的静态硬拒表与数据根派生禁区，匹配前归一真实路径并统一分隔符（Windows 不区分大小写）；文件路径层面的「需确认」规则在内核不存在，本期为空集。
- `validateAttachments`；`buildAttachmentBlocks`——文本类读入拼文本块（单文件 ≤1MB）。
- 信任边界：主进程只接受系统对话框与 preload `getPathForFile` 两个来源的路径，并登记已授权清单；读取前复校真实路径。

**TDD**：
- [ ] 首步实测：一张 1MB 以上图片经真实网关的在途估算表现（决定图片是否放开，Q11）
- [ ] Python 测试导入内核规则表并解析 TS 规则表逐条比对
- [ ] 数量与体积提示；硬拒不可由确认覆盖
- [ ] 发送前失效探测；目录拖入提示绑定到当前空间
- [ ] 不支持的类型给明确提示

### T10 真链路冒烟、走查与收尾

- 真链路冒烟（D-9）。前提按 `uwork-client/backend/tests/test_e2e_l1b.py` 的经网关链路：起仿真上游（:91-159）、管理端建渠道与价格（:272-322）、发布体验套餐（:176-210）；冒烟分支注册聊天相关 IPC（`src/main/index.ts` 加入 Files）。判据：内核武装→凭证→建会话→开轮→发送→经真实网关收到 `REPLY_END` 且 `finished_reason=completed`、文本非空。做不出来按阻断上报。
- 更新预览桩 `preview/main.tsx`：补新桥成员、改用真实帧形状；`pnpm exec vite --config preview/vite.config.ts --port 5297 --strictPort`（5199 可能被占用）。
- 亮暗两档全页截图入 `docs/reports/assets/client-shell-chat-redesign-2026-11/`；DOM 对比度审计脚本入库为 `scripts/dom-audit.js`。
- 收尾门：`make guardrails`、`make client-check`、`make kernel-test`、`make kernel-lint`、`pnpm smoke:kernel`；收尾报告 `docs/reports/verify-client-shell-chat-redesign-2026-11.md`；`docs/README.md` 加索引。

## 5. 验收门

| 门 | 判据 |
|---|---|
| 凭证红线 | 账号库与数据根内搜不到登录令牌与网关令牌明文（GUARDRAIL-19 红验） |
| 真链路 | 内核武装形态下经真实网关：登录→建会话→开轮→发送→收到 `REPLY_END`→助手文本完整渲染；令牌续期后仍可开轮；历史会话打开可见消息且不重复；切换模型四态正确；工具确认卡可放行（D-9） |
| 五项目标 | §2.2～§2.6 逐条对照截图与 DOM 审计，低对比清零 |
| 回指故事 | US-CLI-14/16/17/22/29/45/48/53/70 的前端判据逐条核对并附用例位置；US-CLI-59 仅登记 MVP 交付物 |
| 自动化 | `make client-check` 全绿；新增看守测试（表面梯、字面量棘轮、帧夹具比对、附件规则比对）在列；默认测试集不超过 60 秒 |
| 内核 | `make guardrails` 通过；预算以 Q12 批准的口径为准 |
| 冷启动 | 实测 ≤3 秒且不劣于基线 |

## 6. 风险与回退

| 风险 | 应对 |
|---|---|
| 内核改动与预算未定（Q12） | 阻断项，未裁定不开工 T1、T2 |
| 网关令牌签发或凭证引导在真实账号下失败 | T2 在真机验证一次；失败即停并上报，不绕过 |
| 内联图片让网关在途估算误判积分耗尽 | T9 首步实测；不稳则图片不放开，等引用式方案 |
| 输入法组合回车被当作发送 | T4 用例覆盖（现有 Sender 已在组合态拦下回车，防回归） |
| 存量无模型配置或无空间归属的会话不可用 | 打开时模型 pill 显示「未设置模型」，首次发送前写入模型配置并补绑定 |
| 去皮肤后旧设置值 | 读取忽略未知皮肤值，不报损坏（T8 加用例） |
| 改动面大引入回归 | 按 T1→T10 顺序逐任务提交；每任务先红后绿；T10 全量门 |

## 7. 执行方式与提交纪律

- 执行分支 `feat/client-shell-chat-redesign-2026-11`，自基线末端切出，独立 worktree；不合并、不推送，完成后移交用户审。
- 提交遵循 Conventional Commits、中文说明、首行 ≤100 字符；`git add` 只写显式路径；不使用 `--no-verify`。

## 8. 本期不做

壁纸与主题包（P2）；重命名／归档／删除会话（US-CLI-54 余项）；PDF／Office／音视频附件与引用式附件清单（US-CLI-59 正式轮）；会话搜索与命令面板；标签页面板；`@`／`/` 触发；字体大小档位；Windows 自绘顶条；专家选择器与能力启停界面（A-8 余项）；Q12 之外的任何内核新增。

## 9. 计划评审记录（2026-11-24）

两路独立只读评审（可行性与真源合规；需求覆盖与测试方案），主会话逐条核实后修订为 v1.1、v1.2。

| 级别 | 发现 | 处置 |
|---|---|---|
| 阻断 | 真实链路缺开轮与内核武装，登录态续期机制在设计里是空白 | 实测核实；增补 D3～D5、§2.1 全流程、Q12、T1；开轮端点补登记（D16） |
| 阻断 | 官方凭证存储明文落库，网关令牌会触凭证红线 | 用探针留下的临时库实测坐实；增补 D6、裁定-4、Q12 第②项、T1 占位方案 |
| 重要 | 主题解读的事实陈述不完整（WorkDeck 画廊含壁纸组，壁纸主题本身换色系） | Q1～Q3 拆分，事实写全 |
| 重要 | 「已选空间不可更改」留了迁移路径却列为已定 | 移入 Q10 请用户裁定 |
| 重要 | 概览页退役后导入向导无设置入口；工具确认无承接；模型切换只测文案 | Q8 补常驻入口；D-3 确认卡；§2.6 状态机四态 |
| 重要 | 流式帧夹具来源未定、分帧不可测；历史与重放未衔接；失败类事件被忽略 | 夹具入库加比对看守；分帧纯函数；游标字段；§2.1.1 处理表 |
| 重要 | 进行中再发会被判无预检轮；首条消息跨路由丢失；确认卡不得带长期允许规则 | D-10；T5 路由合并；T4 负例 |
| 重要 | 附件：路径规则真源在内核表而非文档散文；图片内联会被网关估算误判；信任边界未定 | D-7、T9 重写；Q11 图片改为实测后放开 |
| 重要 | 真链路冒烟前提不清、「不可用则走查」与总纲相抵 | D-9、T10 改为阻断上报 |
| 重要 | 折叠到 0 宽后红绿灯压展开钮、非对话页无拖拽区；折叠持久化与设备级载体冲突；外观移出设置页与 US-CLI-72 相抵 | §2.2 补避让量与拖拽区；D-2 改设备级；Q4 补回写 |
| 次要 | 引用行号漂移、用语（新会话空态）、字号与圆角单源、冷启动测点、字面量棘轮范围、复选框、测试集时限等 | 已逐项订正 |

遗留：Q12 的削减目标行数要到 T1 首步盘点后才能确认；网关在途估算对图片的影响为源码推断，待 T9 实测。

## 附录 A　WorkDeck 参考事实摘录（路径相对 WorkDeck 仓 `client/src/`）

| 主题 | 事实 | 位置 |
|---|---|---|
| 侧栏 | 232px，折叠到 0；主卡四边 4px、1px 描边、圆角 14；侧栏无右边线 | `features/shell/ClientShell.module.css:125,140-142,966-978` |
| Windows 顶条 | 32px 自绘顶条，含折叠钮与应用菜单 | `features/shell/ClientShell.tsx:1727-1757` |
| 折叠避让 | 展开钮避让量：macOS 非全屏 116px，全屏 48px | `features/shell/ClientShell.module.css:14-29` |
| 导航行 | 间距 8px、内边距 7px 12px、圆角 6、13px；悬停＝在位形加在位字重 500 | `features/shell/ClientShell.module.css:276-284`、`shared/components/WdListItem.module.css:82-93` |
| 会话行 | 最小高 32px、内边距 7px 10px；标题 13px；行尾时间（今天 HH:mm，更早 MM/DD）；悬停浮出「···」 | `features/shell/ClientShell.tsx:309-316,1456-1518`、`features/shell/ClientShell.module.css:465-579` |
| 行菜单 | 重命名、停止执行、归档、永久删除 | `features/shell/sessionRowMenu.ts:19-38` |
| 账户菜单 | 身份头块、设置、外观、退出登录；行高 32px | `features/shell/ClientShell.tsx:1195-1260` |
| 默认落点 | 新会话页：问候加居中输入卡加开场问题卡（点击只填入） | `features/kernel/KernelChatPanel.tsx:2553-2610` |
| 输入卡 | 860px 列同宽、圆角 12、无边框、容器底、sm 影；3～6 行自动增高；Enter 发送、Shift+Enter 换行、组合输入不发送 | `features/kernel/KernelChatPanel.module.css:280-287`、`features/kernel/KernelChatPanel.tsx:2402-2428` |
| 工具条 | 左：附件、工作目录 chip；右：模型 pill、发送／停止 | `features/kernel/KernelChatPanel.tsx:2432-2478`、`features/kernel/composer/ComposerToolbar.tsx:26-82` |
| 模型选择 | 草稿期本地暂存、建会话带入；会话中走 PATCH，冲突时提示等待本轮结束 | `features/kernel/KernelWorkspaceView.tsx:2021-2045`、`features/kernel/kernelClient.ts:1207-1208` |
| 主题 | 一套 token 亮暗两块加明度三选一；画廊分基础三卡与壁纸两组；壁纸主题为稀疏覆盖并更换主色族 | `theme/tokens.css`、`features/shell/ThemeGallery.tsx:15-26,73-135`、`theme/themes/chunye.css:8-69` |
| 看守测试 | 对比度棘轮、表面梯、字面量棘轮、首帧种子 | `theme/contrastRatchet.test.ts`、`theme/surfaceRamp.test.ts:97-143`、`theme/colorLiteralRatchet.test.ts:67-90`、`theme/firstFrameSeed.test.ts:23-63` |
