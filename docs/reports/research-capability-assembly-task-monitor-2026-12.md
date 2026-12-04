# 客户端能力装配与当前任务监控调研及实现交接

> 日期：2026-12-04；阶段：需求；状态：需求基线可交接，未实施。工作区 `/Users/flonchou/Code/GitCode/uwork`，取证 HEAD `f428fd15ded7301bfe7ab4f0624baa97595afce3`。本报告保存证据与交接；当前验收真源为 [client.md](../design/client.md)，字段/状态/接口真源为 [software-design.md](../design/software-design.md) §3.19/§8.16。

## 结论与边界

- 目标是「引用 → 校验及真实装配 → 按任务需要调用 → 证据入库 → 会话与面板一致展示」，不是给输入框加几个标签。
- 沿用 Electron/TS、Python/uv、AgentScope **2.0.12**。已装 AntD **6.7.1**，AntD X/X SDK/XMarkdown **2.10.0**；不升级、换栈或引入第二个编辑器、消息 store、事件总线、鉴权和策略配置面。
- `/` 固定技能、插件、连接器三类，只对本条消息对应轮表达使用意图；不修改账号级启用清单，不隐式获取凭证，不自动安装。保留原来已启用且合格的默认工具集，引用不是排他白名单。
- 技能是指令资产，明确引用后须实际读取正文并加载到本轮；插件是组件分发组合，必须解析真实组件；连接器须在本轮 Toolkit 中有真实可用工具。装配成功不保证每项都被模型调用，更不允许为显示「已使用」强制执行无关或有副作用的工具。
- 官方计划、任务状态、MCP、权限、消息持久化均已存在。主要问题是**有机制未接通/投影丢失**，不是需要从零发明概念。
- 「复用现有右侧面板」有实施事实差异：当前 Chat.tsx 只有消息列，没有独立右侧任务面板。既有故事有工具面板、专家团任务面板概念；应在现有工作台右侧补薄展示，不宣称已有组件，也不重建工作台。
- 本轮没有必须由用户裁定的产品阻塞。目录停用仍不可用、执行仍按原审批、无证据不宣称使用/产物均可由现行规约与本次请求确定。下文技术核验条件及真实模型外部依赖不是产品选择题。

### 现行口径冲突与采用的最小默认

原 US-CLI-71 把会话面板启停定义为账号级写操作，与本次「消息引用只影响本轮」不是同一动作。现行故事已明确拆开：监控只读，账号启停留设置中心；不删除全局启用机制。停用能力先到设置显式启用，代价是多一次配置操作，但不会偷偷放宽可调用集合。

其余沿用/补齐的实现默认：纯标签不发送（维持原非空正文要求）；默认技能分类（不新增最近使用持久化）；草稿只在当前账号运行期保留（不扩展磁盘草稿系统）；无证据的第三方资料记录显式提示覆盖不足。它们是由本次请求与现行边界推导的默认，不声称用户逐项作过额外裁定。

## 取证范围与既存改动保护

已亲读根 AGENTS.md、docs/README.md、术语表、客户端能力/输入/附件/监控故事、软件设计相关能力与聊天章节、现行聊天窗口设计对应章节；代码搜索结果仅作定位，结论由下列实际源码复核。初始无暂存变更，已有 **52 个 tracked 文件修改、8 个 untracked 状态条目**，不是本阶段成果。

| 既存范围 | 初始内容 |
|---|---|
| 现行文档 | `docs/design/client-ui.md`、`console-ui.md`、`software-design.md`，主要为图标、第三方身份键与重复同步规则 |
| 客户端 | `InstalledList.tsx`、`Capabilities.tsx` 及其测试、`settings/CapabilitiesPage.tsx` 及其测试、`theme/recipes.css` |
| 管理端 | `api/catalog.ts`、CapabilityIcon 及测试、CapabilityIconPicker、能力创建/市场/详情/连接器编辑/信息编辑/第三方导入/MCP 注册/插件上传/技能编辑导入/版本向导及对应测试 |
| 服务端 | catalog 的 controller/dao/dto/service 与测试、连接器导入/技能同步 IT，属于图标与来源整改 |
| 未跟踪条目 | `docs/reports/acceptance-capability-icon-2026-12.md`、`research-capability-icon-2026-12.md`、`docs/test-evidence/`、客户端 `CapabilityDefaultIcon.tsx` 与 `theme/assets/capability-icons/`、管理端 `capability/CapabilityDefaultIcon.tsx`、服务端 `ExternalIconService.java` 与 `V16__capability_external_icon.sql` |

完整初始 diff、逐文件 SHA-256 与软件设计原稿保存在临时取证目录 `/var/folders/3w/hh4jv4nj1dg54l25zmzg396h0000gn/T/uwork-capability-research-vojmctqg/` 的 `initial.diff`、`baseline.json`、`software-design.before.md`。临时底稿不是长期交付真源。本阶段只在软件设计不相交位置追加/修订本需求，保留既有图标整改；未改上述代码、测试、配置、依赖或 AGENTS.md。

### 三张图与前端设计方向 brief

亲自读取目录 `/Users/flonchou/.qoder/tmp/-Users-flonchou-Code-GitCode-uwork/images/5194b056-67f2-8d77-bafe-50fd2c3bfbeb/` 下全部指定图片：

- `3f9f0e28-a1e5-4b2c-abf7-9278166ad426.png`：输入框上方分类浮层、候选图标/名称/简介、上下选择、左右切类、Enter/Tab 添加、Esc 关闭。
- `255e5f2b-dba3-41d9-9b97-04a6f519f975.png`：输入区域内浅色技能标签。
- `6816c340-54b3-4f80-a1d2-ad0bcae391f9.png`：技能、连接器、插件的图标标签与正文原位混排。

已使用 `forge-team:frontend-design-direction`。确认方向：主动作是输入 `/` 找到能力并插入，下一次发送完成真实装配；浮层在 Sender 上方、宽度随输入卡且不越窗口，三类固定，不搬「最近使用/模式/命令/智能体」等其他分类。标签用项目现有能力图标与语义色，完整名称可通过可聚焦说明查看；选择态与错误态不仅靠颜色。浮层保持文本焦点，提供活动候选、分类与关闭状态的可访问语义。右侧监控复用当前工作台视觉，紧凑五区；不新增 Forge、模型、权限或市场顶级入口。具体按键、输入法、草稿行为已回写 US-CLI-98；无未决视觉选择。

## 现状证据：真实调用路径与断点

下列路径省略公共前缀：F=`uwork-client/frontend/src/`；K=`uwork-client/backend/uwork_kernel/`；A=`uwork-client/backend/.venv/lib/python3.12/site-packages/agentscope/`。行号为本次代码快照，不是历史报告行号。

| 路径与符号/行号 | 已有行为 | 本次必须补通的边界 |
|---|---|---|
| F `renderer/src/components/ChatComposer.tsx:54–115`，ChatComposer | 官方 Sender、Enter/组字守卫、附件 header、3–6 行自适应 | 当前 value 纯字符串，无引用片段；键盘不能直接照搬 Sender 普通文本逻辑 |
| F `renderer/src/pages/Chat.tsx:435–462,664–749,790–841` | 发送调用 chat.send 后立即清正文与附件；编辑恢复正文；布局仅消息列 | 受理前清草稿须修；编辑必须恢复标签；新增的监控仅是现有布局右侧视图 |
| F `renderer/src/pages/chat/UWorkChatProvider.ts:258–338,737–855` | payload 仅 text/model/附件/空间/权限；本地 user/assistant 占位及唯一归并入口 | 有序 parts、历史安全引用及监控投影接入同一模型，不另建 store |
| F `renderer/src/pages/chat/useActiveChat.ts:319–359,428–486,547–605,640–665` | 快照＋cursor、活动代际、编辑屏障、草稿转会话、切换屏障 | 草稿按 owner 保存；装配引用随 send/edit，监控随快照/历史/事件恢复 |
| F `main/chat.ts:88–147,203–263,291–356`；`preload/index.ts:269–315` | send/edit 白名单会丢未知字段；官方 SSE 唯一 relay；轮读直接回 body | 必须一起扩展校验与类型；轮读新增 monitor 也须安全投影，不能只改 renderer |
| K `chat_send.py:44–62,90–122,196–260`；`chat_store.py:91–117,156–222` | extra=forbid；幂等摘要、prepared/dispatching/accepted/unknown、创建会话/附件 owner 迁移 | 引用进入相同 payload 摘要；先验证再发送，unknown 不自动重发 |
| K `official_messages.py:31–62`；`official_client.py:220–239` | 官方 Msg.metadata 只有 client_message_id；send/resume/answer 走同一 /chat，并带 AskUser | 以 metadata 携安全身份与历史排版，不新增官方请求字段或第二条开轮路径 |
| K `capability_assembly.py:88–163,190–238,278–296` | 实际只识别 skill/connector；启用缓存收敛同样只看两类 | plugin 概念/安装已存在，但该链无 plugin 解析；插件启用可能误报未安装/被缓存剔除，须统一三类识别 |
| K `installer_core.py:40,123–172`；`installer_links.py:88–154,210–245,294起`；`installer_api.py:86–109` | 三类固定目录、插件组件兼容检查、补装/链接/引用登记；已安装视图含真实身份但缺本轮可选性 | 复用安装事实；补账号级目录、显示元数据及可用性读面，不从市场名称反查工具 |
| F `main/capabilities.ts:49–60,127–139` | market 最多取 100；installed 未传 scope；setEnabled 写云端偏好 | `/` 目录不能只用市场前 100/默认 device；引用绝不调用 setEnabled |
| K `connector_directory.py:162–198,224–286`；`connector_runtime.py:99–141,167–214,307–341` | 清单→官方 MCPClient；能力 ID 命名；凭证注入；ensure_session 部分异常只日志 | 本轮装配必须得到结构化失败与真实工具 schema；不能将日志失败包装成已装配 |
| K `app.py:194–267` | extra_agent_middlewares、extra_agent_tools、官方 SQL storage、InMemoryMessageBus、LocalWorkspaceManager 均已接入 | 装配/观测薄中间件放此公开接缝；启动降级不得替代本轮显式引用硬校验；构造 AssemblyInput 时未注入 allowed 集，起轮要重验实际组织策略 |
| K `billing_gate.py:92–185,197–250`；`chat_round.py:53–158` | REPLY_START→映射→预检；统一终态与封账 | 能力装配不绕计费；新增观测不得改变终态/另开账务轮 |
| F `main/chat-event-projection.ts:180–199,277–440` | 未知 CUSTOM 丢弃，工具输入结果被摘要/截断；未放行 state_updated | 任务不是没有事件，而是未消费；不能在 renderer 从摘要猜资源 |
| K `chat_snapshot.py:62–116,149–171`；F `main/chat-snapshot.ts:249–302,327–390` | 官方历史持久化、附件引用、安全块投影；current_round 只挑非终态 | metadata 仅保留 cmid，终态监控不存在；须同时补历史与终态读面，不能只做 live 事件 |
| K `pending_reply_store.py:109–139,171–245`；`round_recovery.py:77–109,161–250` | 官方 reply_id、本地版本、恢复核对；unknown 不当 idle | 加监控快照与版本到现有轮记录，延用恢复，不靠前端内存宣称重开可恢复 |
| K `attachment_tool.py:119–190`；F `main/attachments.ts:199–230,590–622,962–1013` | 附件 account/session/身份/路径复验；一次 grant、受限预览与系统打开；外链白名单 | 复用访问边界，输出目录是当前附件类型缺口；来源/产物区别及跨轮关联尚未接入 |
| K `space_policy.py:53–84,104–201`；`permission_mode.py`、`chat_hitl.py` | 既有路径硬拒/ASK、会话权限档、HITL 续接 | 引用不授予权限；监控不提供第二套审批。凭证撤销/策略变更对新调用实时生效 |

`git ls-files` 中的 Panel 资产与 Chat/AppShell/ChatWorkspace 路径、Chat 最近历史均核对过：不能把管理端 CapabilityPanel、设置页 FolderPanel 或专家团故事当成已有客户端右侧监控组件。本次不扩大为自动任务/专家团整改。

## 官方组件、机制与不足

### 本机钉版源码（决定可实现 API）

| 官方依据 | 可复用结论与限制 |
|---|---|
| AntD X `es/sender/interface.d.ts:23–125`，`components/SlotTextArea.js:215–225,271–335,420–483,515–607,619–706,779–798` | tag/custom 词槽可混排，ref.insert/getValue/clear 存在；slot 模式不再受 value 控制。组合输入、粘贴、删除有官方机制；项目只加触发位置与引用身份映射，仍须浏览器验证删除/撤销/中文焦点。单个 skill 属性不适合多能力混排。 |
| AntD X `es/suggestion/index.js:65–138`、`useActive.js:41–84`；AntD `es/popover/index.d.ts:17–23`、`tabs/index.d.ts:52–76`、`list/index.d.ts:24–46` | 本版 Suggestion 使用 Cascader，左右是级联导航；Enter handler 只拦截，未提供截图式三类 Tab/Tab 完成。Popover.content/onOpenChange、Tabs.items、List.dataSource/renderItem/loading 在已装包存在；采用官方组件组合＋薄键盘逻辑，不 fork Suggestion，不新建编辑器。 |
| AntD X `es/file-card/FileCard.d.ts:21–46`、`sources/Sources.d.ts:3–25`、`folder/index.d.ts:10–43` | FileCard 的 name/byte/onClick、Sources 的 items/onClick 可直接使用；Folder 需树数据和加载服务，不是自动发现产物机制。目录先紧凑行与安全系统打开，不强加文件树。 |
| A `app/_router/_schema/_chat.py:19–80` | 官方 ChatRequest 有 input/client_builtin_tools/client_external_tools，没有产品 capability_references 字段。Msg.metadata＋公开中间件是接缝，不能虚构 selected_skills/load_skill 请求字段。 |
| A `app/_service/_toolkit.py:159–165,275–321` | 内置 TaskCreate/Get/List/Update 总是装配；middleware.list_tools/extra_factory 已有；skills 与 MCP 来自 workspace。无须替换官方 get_toolkit 或另造执行器。 |
| A `tool/_builtin/_skill.py:18–40,90–127`；`tool/_toolkit.py:394–429`；`tool/_tool_group.py:35–39,101–110` | Skill 是只读查看器，读取真实 Markdown；同名技能会被后者覆盖。需稳定 ID→唯一运行名映射；只把名称放系统提示不等于加载。 |
| A `app/middleware/_state_change_middleware.py:92–115,154–196`；`app/_service/_chat.py:1110–1147,1689起` | state_updated 已上官方总线且状态持久化；但事件无 reply_id，含 permission_context，不能原样出 IPC或绑定当前页面。对同一官方状态作按轮、去敏投影即可。 |
| A `agent/_agent.py:2509–2659,2776–2915` | TOOL_CALL_START 表达模型意图；拒绝/参数错误同样发 TOOL_RESULT_START。内部调用进入 on_acting 才有实际执行证据；单靠现有前端 tool.state=running 会误报。 |
| A `tool/_response.py:28–69,121–127`；`tool/_adapters.py:198–325,327–463` | ToolChunk/ToolResponse 可承载 metadata；MCP progress 是瞬时快照、默认不流式输出且不累加到最终 metadata；MCP 最终转换不完整保留上游 structured_content/_meta。不能承诺任意 MCP 自动贡献资料/百分比。 |
| A `workspace/_local_workspace.py:143–164` | 默认工具为 Bash/PowerShell、Edit、Glob、Grep、Read、Write；网页来源必须来自真实连接器/已知工具获取结果，不能臆称内置 WebFetch 已装配。 |

本地官方私有路径仅用于读源码取证；产品实现只导入公开 modules/API，禁止 monkeypatch 或私有导入。新数据面精确定义已回写软件设计，不把本文代码行号当成可复制实现骨架。

### 亲查官方文档

- [AgentScope 2.0.12 Skill](https://docs.agentscope.io/zh/versions/2.0.12/building-blocks/tool/skill)：Toolkit 来源、Skill 查看器与指令资产的边界。
- [AgentScope 2.0.12 Agent Service](https://docs.agentscope.io/zh/versions/2.0.12/deploy/agent-service)：服务/工作区/官方 WebUI 入口、extra_agent_middlewares/tools、会话流与队列；参数与状态值以本机 2.0.12 schema 为准，不混用文档中的其他示例口径。
- [AgentScope 2.0.12 Middleware](https://docs.agentscope.io/zh/versions/2.0.12/building-blocks/middleware)：on_reply/on_acting/on_system_prompt；外部执行不经过 on_acting，须从已校验结果补齐证据。
- [AgentScope 2.0.12 Planning](https://docs.agentscope.io/zh/versions/2.0.12/building-blocks/plan)：Task 工具与 tasks_context；计划依赖是建议，不是执行硬门。
- [AntD X Sender](https://x.ant.design/components/sender-cn/)：词槽非受控注意事项及 ref API；已与安装包源码逐项比对。

AgentScope 文档使用当前会话 MCP 亲读；没有访问私有文档、安装新包或升级依赖。

### AgentScope WebUI / QwenPaw：仅借相关实证

均为 2026-12-04 获取的固定 main 提交，不冒称与 UWork 锁版相同；两者前端 package.json 均标 0.0.0，**提交 SHA 是本次版本标识**。

| 项目/固定 URL | 实际源码与可借鉴点 | 不采纳/不作承诺 |
|---|---|---|
| [AgentScope WebUI @ ef370399](https://github.com/agentscope-ai/agentscope/tree/ef370399e51bf386f3cf72d2323233d04e9ea56f/examples/web_ui) | `frontend/src/components/panel/TaskPanel.tsx:86–160` 只读渲染 tasksContext 的真实状态；`components/chat/artifacts/artifacts.ts:29–62,106–121` 用成功 Write/Edit 与 call ID 关联产物，`useFileChanges.ts` 按调用去重 | artifacts.ts:64–104 还从最终文本代码围栏推断路径，这不足以证明生成，不移植。WebUI 的独立 UI/TS SDK 栈不搬到 UWork。 |
| [QwenPaw @ ed4a508f](https://github.com/agentscope-ai/QwenPaw/tree/ed4a508f71b018b7984397efee880a44f89dd873) | `console/src/pages/Chat/slashKeyboardUtils.ts:13–57` 明确浮层优先处理上下键、Tab 完成；`features/files-workspace/ResponseArtifactList.tsx:88–125,171–253` 关联调用/结果、过滤失败、对文件送达检查 DataBlock；`pages/Chat/components/ChatSenderTabsPanel.tsx:60–109` 按 session 分离后台任务与队列 | 首行 slash-only 规则不够支持正文混排；按工具名/自由结果推断不能替代我方证据校验。其多 store、window 自定义预览事件、AntD 5.29.3 栈与后台任务面板不是本需求实现方案。 |

未核证 QwenPaw 端到端能力装配与所有第三方插件协议，故不以它背书 UWork 调用闭环。GitHub 大树/部分 raw 读取遇到截断与超时；所列完整源码已通过固定 ref 的内容 API 补齐并亲读，未取得部分不当作事实。

## 交互与数据闭环

### 输入与历史

1. 半角 `/` 只在文本起点/空白后/标签后触发。三类默认技能，搜索当前类的名称/简介，切类保留查询。路径、URL 中的斜杠和粘贴文本不自动转换。
2. 浮层开启且非组字态：上下选候选，左右切类，Enter/Tab 只插入，Esc 仅关层；无可选项的 Enter 不发送，Tab 关层后正常移焦。中文 composition 全程不抢按键，确认选字不穿透发送。
3. 插入只替换 `/query` 片段，标签为原子项，正文可前后混排；删除、剪切、撤销/重做同步清理/恢复身份。标签只有能力 ID，不含路径或密钥。同 ID 不重复插入；同名展示来源/发布者区分，必要时显示 ID 尾段。
4. 不可用候选给原因与既有配置入口。选后被撤销/卸载须在发送/起轮再验；失败保留正文、引用与附件。仅标签无任务文字继续不可发送，避免隐式执行不明操作。
5. send 与 edit 共用有序 content_parts 语义并进入原幂等摘要；后端 Msg.metadata 留展示快照；首次受理后才清对应 owner 草稿，unknown 只核对。会话切换在同一活动聊天所有者内保存草稿；账号退出清内存；历史标签按发送时名称/类型/版本显示，不按今天目录改写过去。

### 装配与调用

`ChatComposer → Chat/useActiveChat → UWorkChatProvider → preload/main 校验 → /v1/chat/send → ChatStore/ChatSendService → 官方 Msg → 官方 REPLY_START 与计费预检 → 本轮装配校验/技能加载 → 官方 Agent/Toolkit/PermissionEngine → 真工具结果`。

- 安装、账号启用、组织允许、凭证可用是独立门。`/` 不改变任何门。
- 插件从真实声明展开组件，组件按固定目录与版本解析；插件与独立引用共享组件只装一次。失败必须指出父引用/缺件，不能部分成功却把整个插件标绿。
- 新增能力观测只通过公开工厂/中间件；不改官方请求协议，不调用私有方法，不把工作区全局临时增删当作 run 隔离。装配快照包含 ID→技能运行名/工具名的映射，下一轮重新建立，续接同轮保持。
- 「已选择」依据消息引用；「已装配」依据实例工具集合；「已加载」依据真实 Skill 正文及摘要；「已调用」依据内部执行入口或外部已校验执行回执；结果以持久 tool result 为准。拒绝表示未执行，失败调用不等于成功使用。
- 显式引用技能保证加载，不保证模型完全遵从；连接器/插件保证工具就绪，不保证每个工具都调用。是否需要调用由任务与模型决定，仍受用户审批。这个语义无需再请用户确认。

### 监控与资源

`官方任务/工具状态与结果 → 内核按 reply 观测 → 原 pending 行 monitor_json + local_version 事务 → 原官方总线 CustomEvent → main 白名单 → 原 chat:event/useActiveChat → ChatView 与右侧监控同源`。

- 五区只看选中轮：进展用真实计划/工具/等待状态；总结引用最终回复并标「模型总结」，无正文不造结论；文件/目录输出须可核；来源分已提供附件、实际读取文件、实际获取网页；本轮能力区分引用、装配和使用。
- 任务状态不能直接把整个 session 的 tasks_context 当本轮计划。state_updated 既缺 reply_id 又带权限内容，仅作刷新提示；安全按轮投影需要薄桥接。无总量就不展示百分比，不按经过时间推算。
- 文件输出须成功写/改或结构化交付证据并核验落盘；目录仅登记明确输出，不能扫描整个根。网页须有成功获取的实际目标，模型提到的网址/搜索候选不是已读取来源。
- 任意 Bash/stdout 或不提供可核验结果的 MCP 不可能可靠自动分类；保留执行链真实结果，同时标注资料记录覆盖不足。首发必须至少打通一种真实结构化网页连接器与目录/文件产物路径，不能用这条诚实降级把全部网站/目录需求推到另期。
- 同轮同角色同目标去重且留全部 evidence；同文件可同时是来源与产物，不同轮独立。URL 与文件路径用不同归一规则，文件名 `#/%` 不当 URL 解码。打开只走已登记安全 ID、路径/文件身份/单次授权及主进程桥；网站不自动联网预览。
- 重放靠业务版本/稳定调用与资源身份，不能靠包含 stream_id 的 event_id 跨重连去重。重连是快照＋cursor＋新代际，随后目标轮再核对以跨越不同存储提交时差。终态保留记录、允许补齐已发生事实但不复活执行；编辑截断/删除清关联不删源文件。

## 实现文件与改动边界

本节是工程交接，不是本阶段动代码授权。新薄模块的命名/拆分由实施工程师按仓库预算决定；不以此另起全套架构。

| 改动面 | 精确文件 | 范围/禁止项 |
|---|---|---|
| 输入、草稿、历史 | F `renderer/src/components/ChatComposer.tsx`、`components/chat-composer.css`；`pages/Chat.tsx`、`pages/chat.css`；`pages/chat/useActiveChat.ts`、`UWorkChatProvider.ts`、`fromHistory.ts`、`model.ts`、`blocks/Blocks.tsx`、`ChatView.tsx` | Sender 词槽、三类浮层、owner 草稿、有序引用与监控展示；不改模型/权限选择器、市场导航或另建 store |
| IPC与安全投影 | F `preload/index.ts`、`renderer/src/api.ts`、`main/chat.ts`、`chat-event-projection.ts`、`chat-snapshot.ts`、`chat-stream.ts`、`shared/chat-events.ts`、`main/capabilities.ts` | 完整透传引用、安全目录/监控白名单、SSE cursor；同一通道覆盖 live/snapshot/history/round，避免有写无读 |
| 目录与解析 | K `capability_assembly.py`、`installer_api.py`、`installer_links.py`、`capability_prefs.py`、`connector_directory.py`、`connector_runtime.py`、`app.py` | 复用三类安装事实、插件组件解析、账号/设备目录、组织重验、真实工具发现与失败回传；不碰其他图标整改 hunk、不增凭证机制 |
| 发送与恢复 | K `chat_send.py`、`chat_store.py`、`official_messages.py`、`chat_edit.py`、`chat_edit_recover.py`、`chat_snapshot.py`、`chat_round_read.py`、`chat_router.py` | parts 校验/摘要/持久化；续接从已有轮快照取值；编辑与普通发送同校验；不改 official /chat schema |
| 执行观测 | K `app.py` 的公开 middleware 接缝；`pending_reply_store.py`、`chat_round.py`、`round_recovery.py`、`round_contract.py` | 按轮装配和任务/实际执行/资源投影；保留 billing_gate、space_policy、chat_hitl 的执行闸门，勿绕 PermissionEngine |
| 文件/来源安全 | K `attachment_service.py`、`attachment_store.py`、`attachment_types.py`、`attachment_tool.py`、`attachment_router.py`、`attachment_policy.py`、`grant_store.py`；F `main/attachments.ts` | 原登记与单次 grant 补工具来源/输出目录，输入附件仍仅用户选中项；不新建文件访问授权系统、不支持任意路径打开 |
| 本地数据与清理 | K `schema/local_schema.sql`、`db.py`、`spaces_delete.py`、`chat_edit.py` | 软件设计已登记目标三列及清理规则；只增量迁移，不重建用户库；真实库升级另遵既有授权备份流程 |
| 本次不动 | `uwork-server/`、`uwork-console/`、依赖/配置、AGENTS.md | 无云端新增正文存储/审计字段，无全局开关/策略配置页，无用户服务重启 |

## 按现有 REQ/US 的独立验收清单

A＝本地自动化（优先复用现有定向测试，直调真实产品/官方接口；不另造 mock 契约层）；B＝浏览器/真实 Electron；E＝真实模型/连接器外部依赖。下列均为**待实施验收**，不是本阶段已通过测试；详细 GWT 已回写对应故事。

| 回指 | Given | When | Then（独立通过条件） | 验证 |
|---|---|---|---|---|
| US-CLI-98 触发 | 光标在可触发边界 | 输入 `/` 与关键词 | 上方三类浮层；路径/URL/粘贴负例不触发 | B |
| US-CLI-98 键盘 | 有两个可用候选 | 上下、左右、Enter/Tab/Esc | 候选/分类正确变化；插入不发送；关闭保留文本焦点 | B |
| US-CLI-98 空结果 | 当前类无匹配或只剩不可用项 | Enter、Tab | Enter 不发送，Tab 正常移焦；错误态不同于空态 | B |
| US-CLI-98 中文 | 中文输入法组字 | 候选选字并确认 | 不插标签、不切类、不发送；结束后查询正确 | 真实 Electron B |
| US-CLI-98 混排 | 两段正文中插入三类标签 | 中间插字、删标签、撤销/重做 | 文本次序与身份一致，无幽灵引用 | B＋A |
| US-CLI-98 身份 | 同名不同 ID 及重复 ID | 选中并再次检索 | 同名可区分；重复不可再插；持久值为 ID | A＋B |
| REQ-CAPABILITY-03 / US-CLI-37 | 记录发送前启用偏好 | 插入/删除标签并发送 | 账号偏好、授权不变；下一轮不继承引用 | A |
| REQ-CAPABILITY-05 / US-CLI-39 | 未安装/策略外/停用/缺授权能力 | 直调 send 绕过 UI | 对应执行前拒绝，零模型/业务工具调用，失败不影响读页面 | A |
| US-CLI-98 失效 | 已选能力随后卸载或撤销 | 发送 | 指定失败标签，正文/引用/附件保留，不静默继续 | A＋B |
| US-CLI-83/98 草稿 | 带引用与附件草稿 | 明确发送失败 | 完整保留原 owner 草稿，没有成功标签 | A＋B |
| US-CLI-83/98 幂等 | 官方受理但响应丢失 | 重开/显式 reconcile | 同 cmid 同载荷只执行一次；异引用摘要冲突 | A |
| US-CLI-98 切换 | A 草稿或迟到受理结果 | 切 B，再回 A | B 不继承；A 草稿恢复；回执不覆盖新输入 | A＋B |
| US-CLI-87/98 历史 | 三类引用已发送 | 重开、分页、重新编辑 | 保留发送时展示快照与混排；编辑重验，新轮不沿用旧授权 | A＋B |
| US-CLI-71 技能 | 已安装启用的真实技能 | 显式引用发送 | 首次模型调用可获得实际 Markdown；有加载版本/摘要，而非只有名称 | A＋E |
| REQ-CAPABILITY-07 / US-CLI-41/71 | 插件含技能与连接器且共享一个独立引用组件 | 发送与运行 | 固定目录解析成功、组件只装一次、使用归因含父插件 | A＋E |
| US-CLI-41/71 插件负例 | 组件缺失/冲突或无可装配组件 | 发送 | 引用明确失败，不误报未安装技能、不把部分成功标全成功 | A |
| US-CLI-71 连接器 | 真实 http/stdio 连接器授权齐备 | 按任务调用一个工具 | 工具存在于实例 schema，实际执行及结果可回指能力；秘密不落盘/IPC | A＋E |
| US-CLI-71 权限 | 引用了需审批的工具 | 模型请求执行，用户拒绝 | 等待与拒绝可见；on_acting 未发生，不能标已调用 | A＋B＋E |
| US-CLI-71 未使用 | 引用能力已装配但任务无需它 | 本轮结束 | 显示本轮未调用，未为展示而强制访问外部系统 | A＋E |
| US-CLI-71 进度 | 官方计划真实变更且 session 有旧计划 | 当前轮推进 | 只呈本轮关联项/沿用标识；无依据不造百分比、未完成不强改完成 | A＋B |
| US-CLI-71 总结 | 成功/失败/无最终正文三种轮 | 查看总结 | 引用本轮最终正文并标模型总结；无正文诚实空态，无隐藏模型调用 | A＋B |
| US-CLI-59/60 来源 | 本轮受理上传、Read、网站获取 | 成功读取/只读元数据/获取失败 | 分清已提供、元数据、已读取；失败/搜索候选/模型 URL 不冒充来源 | A＋E |
| US-CLI-60 产物 | 成功 Write/Edit 或结构化工具返回文件和目录 | 结果入库 | 实体核验后登记；只读文件/失败写/虚构路径不入产物 | A＋E |
| US-CLI-60 资料覆盖 | 自由 stdout/不透传资料的 MCP | 执行结束 | 显示覆盖不足，不瞎解析，不影响工具真实结果 | A＋B |
| US-CLI-60 去重 | 同文件先读后写、同 URL 多次读取 | 重放同批结果 | 来源/产物各一项、证据不丢；不跨轮合并 | A |
| REQ-WORKSPACE-04 / US-CLI-14/60 | 越界、软链接逃逸、已删除及合法资源 | 点击预览/系统打开/网址 | 既有安全边界拒绝或正常打开；无 renderer 任意路径能力 | A＋真实 Electron B |
| US-CLI-71/87 恢复 | 实际执行后断线/内核停止/重复旧事件 | 快照后挂新流并复核 | 版本单调，终态/资源/调用不丢不翻倍；旧会话事件不污染当前 | A＋B |
| US-CLI-53/60/71 终态 | 完成/失败/拒绝/打断已有部分产物 | 切换后返回、再收迟到结果 | 既有结果仍在，不复活执行、不再假进度 | A＋B |
| US-CLI-54/60 编辑删除 | 历史多轮、目标轮有资源 | 截断重发或永久删除 | 只清范围内关联/授权，其他轮保留，磁盘文件不删 | A |
| US-CLI-50/70/71/98 界面 | 浅/深/壁纸主题及窄窗口 | 全键盘使用浮层与监控 | 焦点可见，浅色标签文字清晰，确认卡/发送钮不遮挡，无新导航 | B |

真实模型验收须选无业务副作用的技能及只读连接器，并由用户提供/确认可用模型、授权与受控样本。http、带凭证 stdio、缺授权、拒绝和未调用是不同判据，不能用同一次只读成功概括。目录/网站真链与内核重启验收在实施阶段使用隔离数据根和测试服务；本阶段不操作用户运行服务。

## 最小交付与实施放行条件

| 批次 | 范围 | 依赖与可观察出口 |
|---|---|---|
| 装配闭环 | 三类引用、目录可用性、显式技能加载、插件解析、连接器就绪、草稿/历史及装配/调用证据 | 先用钉版公开 API 核实实例隔离、同名技能、续接与默认工具共存；本批出口为一轮真实调用可追溯，不是 UI 标签演示 |
| 监控闭环（与前批共同构成最小可用版本） | 五区、任务状态、文件/目录/网站来源、持久恢复/切换/终态、安全打开 | 前批身份与证据可用；按上表 A/B/E 分别验收，网站与目录至少一种真实机器结果路径通过，不能只录假数据 |
| 后续可选，不阻塞本次范围 | 更多第三方资料结果适配、目录完整树预览、专家团成员监控、自动任务报告 | 另行立项；不以此替代本期三类装配与文件/目录/网页基本闭环 |

实施前必须明确的技术落点：实例装配发生在首次推理前且不改共享持久设置；MCP 的真实工具名与资料结果能穿透 2.0.12 转换；后台卸载/外部回投不漏证据；监控持久化与官方 cursor 的跨存储重连复核。都已有公开接缝与验收条件，但**本阶段未做新代码 PoC，不能宣称运行验证通过**。若后续实证发现只能 fork/私有导入/升级才能满足，停在该技术阻塞，交宿主裁定，不自行换栈。

## 本阶段验证与风险

- 已读三张原图；核实本机版本、相关源码与两份对标固定提交源码；未把截图控件集当搬迁清单。
- 修改前 `make guardrails`：退出码 2；术语扫描通过，文档链接检查因既有报告引用缺失截图/证据目录失败，后续门未由 make 继续执行。本阶段不修历史素材。
- 首次运行既有 `test_sentinel.py`：**40 passed / 4 errors**。fixture 虽传 tmp_path，`build_app` 的账号路径仍取 `runtime_paths.account_dir`，落到默认开发根测试账号并触发 `LOCAL_SCHEMA_INCOMPATIBLE`（business_space 缺 icon/color）。`db.init_databases` 在 schema 检查之前可执行已有幂等建表/迁移，因此不能断言该次对默认测试账号库完全只读；未做主动修库、重建或回滚，也未重启服务。此测试隔离陷阱须交接，后续命令必须显式设置 UWORK_DATA_ROOT。
- 改为临时目录显式 `UWORK_DATA_ROOT=<隔离目录>`、使用现有 `.venv/bin/python`、禁 pyc 与 pytest cache 后复跑：**44 passed，1.03 秒，退出码 0**；未 uv sync/升级/安装依赖。该结果只证明既有官方符号面，不证明新需求已实现。
- 尚未运行新功能浏览器、真实模型/MCP 或资源打开验收；这是需求阶段而非实现验收。未创建分支、提交、推送或通知其他会话。
- `git diff --check`：通过；`make terms dep-direction kernel-budget client-retirement`：四项通过（退出码 0）。本次四份文档的相对链接逐条核验通过；全仓仍有 **87 条历史断链，涉及 7 份旧报告**，不属于本次新增链接，未修改这些报告。
- 已按保存的初始软件设计原稿逐 hunk 复核：新增差异仅为 §2.7.2 三个目标字段与额度口径、§3.19、§8.14 端点增补、§8.16，既有图标/第三方来源改动保留。与初始 SHA-256 比较时，另有 8 个既存文件被并行图标整改继续修改（client-ui/console-ui、客户端市场及测试/recipes、管理端图标及测试/选择器）；本阶段未写这些文件，不将其变化归入本阶段，也未回滚覆盖。

## 已回写文件与未决事项

- `docs/design/client.md`：US-CLI-37/60/71/98 的验收，及 US-CLI-34/72 相邻面板口径对齐。
- `docs/design/software-design.md`：§3.19 引用/装配，§8.16 监控/资源，§2.7.2 目标字段及 §8.14 既有端点增补；保留他人图标/来源整改。
- `docs/design/glossary.md`：只增加能力引用、任务监控、输出产物、资料来源四个必要术语；继续使用官方 reply_id。
- 本报告：取证与实现交接，不是另一份 PRD。

**需求就绪：是。未决产品事项：无。** 实施/真实外部验收尚未开始；前述技术核验条件、历史文档断链和首次哨兵隔离问题均须保留，不得写成全部验证通过。
