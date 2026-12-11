# 九项真机问题：架构基线与系统整改计划

## 0. 范围、状态与准入

本文件整体替换上一轮未验收草案，是本轮唯一新计划；不保留平行补丁计划。需求以用户原九项及最新补充为准，不把旧草案中的技术推断升级为用户裁定。

当前阶段只做架构取证与文档登记。下一阶段为独立 **architecture_review**；未通过不得实施。本轮不改产品代码、测试、配置，不提交、不 push，不重启客户端、不操作等待回答的真实会话、不清库。执行成员与模型由宿主阶段卡管理，不写入产品架构。

开始基线 main=`35dbdab`，工作区已有上一轮未验收的 9 份文档修改及本计划；本轮另补 data-model 与 software-design 索引的能力偏好目标登记、以及 specs/client/infra 权限卡一致性修正，合计 12 份文档修改（不含本计划）。期间新增并行提交 `be5c70d`（任务监控精简），已核差集并保留，不归入本任务。过程审计在 `tmp/chat-walkthrough-architecture/audit.md`；这里只记录可实施的边界与证据摘要，不复制私有正文。

沿用 AgentScope 2.0.12、Python/uv、Electron/React/TypeScript、AntD/Ant Design X；遵循会话运行时整改裁定13：官方机制优先，不兼容不合理旧代码，不新增框架、别名工具、双状态真源或自动重试掩盖错误。

## 1. 九项与补充追踪

下表证据前缀：K=`uwork-client/backend/uwork_kernel/`；F=`uwork-client/frontend/src/`；O=`uwork-client/backend/.venv/lib/python3.12/site-packages/agentscope/`。源代码行号为审计快照，详细对照在过程审计。

| 编号 | 用户要求（逐项保留） | 现状与根因状态 | 需求/设计承接 | 实施阶段 |
|---|---|---|---|---|
| W1 | 首页发送后进入对应会话，不留落地页 | **已证结构缺陷**：先写活动会话后等待snapshot/attach再导航，旧/chat effect反向reset；pending SQL不返回accepted。**未证**精确现场调度与9.3s归因 | US-CLI-83；§11.17.11 | interaction_rebuild |
| W2 | 选项可选且可见；按题型单/多选；每题一个LLM推荐项 | **已证**未定义选中token、真实题型多/单/多/单。**未证**真实点击命中/单选中间题不前进的具体触发。推荐只能来自LLM，不能首项假标 | US-CLI-83 W2；§8.14、client-ui §5 | interaction_rebuild |
| W3 | 提交后卡片不残留、失败可恢复 | **已证**live缺ask结算、HTTP状态折叠；waiting_admission未下发。快照把error也标answered同样错误 | US-CLI-83 W3；§8.14/§8.17.6 | interaction_rebuild |
| W4 | 能力自述反映真实Skill、插件、连接器 | **已证**官方已有技能/工具发现；**未证**现场默认Toolkit完整内容。撤回monitor空=无装配推断 | US-CLI-37；§3.19.3/§4.12 | capability_permission_rebuild：能力域 |
| W5 | 三类安装默认启用；停用不在应用列表、不被LLM加载使用 | **2026-12-08 裁定**：启停真源改为**客户端本地（每设备独立）**，云端能力偏好端点/表退役；**已证缺口**安装未初始化、停用候选仍返回、撤销只覆盖管理实例。默认启用与隐藏不再问用户 | US-CLI-37/39/41；§3.2.1/§3.3.1/§3.11.1/§3.19、§2.7.1/§2.7.2 | capability_permission_rebuild：能力域 |
| W6 | 自动审批mkdir仍弹卡，解释并修真实链路 | **已证**样本accept_edits；纯求值原命令ASK，brace解析与混合子命令两原因独立；回显层级/落档吞错另有缺陷 | US-CLI-83 W6；§8.4/§8.14 | capability_permission_rebuild：权限域 |
| W7 | 报错有最终回复或结束说明；所有LLM消息下有快捷操作和最终结束时间；Write终态不转圈 | **已证**错名已恢复、后续Write不完整；我方重复严格解析可抛错、终态仅改轮不改工具显示。**已定位**不完整来源＝网关流式响应被容器默认异步超时半途正常收尾，四个流式出口已修；本次异常栈不可追回；不定截断错误码 | US-CLI-83 W7a/b/c；§8.17.1/§8.17.6/§11.17.8 | terminal_presentation_rebuild |
| W8 | 自动展开工具执行，不只展开思考 | **已证现状**工具详情缺省关闭；属于交互变更，不伪称阶段4/5删除了既有能力 | US-CLI-83 W8；client-ui §5 | terminal_presentation_rebuild |
| W9 | 思考指示在内容外，有间距、优化样式、文字随状态变化 | **已证现状**链内固定文案且等待混作running。位置已明确，不能计时轮换伪阶段 | US-CLI-83 W9；client-ui §5 | terminal_presentation_rebuild |
| W2a | 每次AskUser先失败；查提示源、工具定义、真实请求，不先怪模型 | 保存样本一次AskUserQuestions→错误→AskUser成功；技能正文与已查提示无错名。**未定位**最终请求层来源与跨样本规律 | §4.12/§8.14；源头证据门 | interaction_rebuild |
| W2b | 选了没自动下一题 | 单选中间题须自动前进；多选允许继续勾选，末题待提交。点击、状态、样式、题型四层分别验证 | W2同源，不另建题型/生命周期 | interaction_rebuild |

### 必须撤回的旧结论

- “不能选择只是没有radio/checkbox”证据不足；已找到失效token，但实际点击与自动翻页仍要取证。
- “AskUserQuestions是模型自造，补禁词即可”撤回：当前加载技能未含该名，实际出网messages/tools未取得，来源未定位。
- “waiting_admission是答案已提交”错误：内核在官方send之前返回；不能靠隐藏卡伪造成功。
- “官方强制全部问答整包”错误：官方外部结果只拒额外call ID，合法子集可恢复；当前卡整包是产品UX。
- “含ls所以一律询问”过强：样本还有brace解析限制，后续allow规则亦影响结果；以实际引擎求值为准。
- “Write必为供应商输出截断”撤回：仅证JSON不完整，我方二次严格解析与网关异常传播都有待关联路径；不登记输出截断码。
- “能力隔离已实现完备”“监控空所以模型只能讲文件代码”均撤回；默认面/运行工作区/插件子项须核证。
- “只给失败消息footer”“定时轮换思考同义词”“加迁移标记挡竞态”不是目标设计。

### 历史归属

W1双向驱动来自 `87f889e`，阶段1 `2803e8e` 新增snapshot等待/纪元早退，放大了旧竞态；阶段6 `acbd481` 仅派生布局。没有受控前后对比，不能指定单一提交为整体现象唯一回归源。

问答选中token/ask块引入 `7d8d990`；一次一题 `5553743`；权限档回显缺陷 `37a6eb3`；能力引用与 `on_acting` 二次解析 `f31dec6`；管理工作区增量机制 `e01f10f/c5e0ef7` 与会话工作区隔离 `8c50485` 存在组合错位；轮终态保留blocks `87f889e`、转圈默认 `5c43d7f`；失败操作 `6a670ab` 是增加而非删除。保留这些定位线索，未证现场因果不硬标回归。

## 2. 现状链路与官方边界

### 2.1 架构职责与单一权威

| 对象 | 唯一权威 | 我方必要职责 | 不应存在 |
|---|---|---|---|
| AskUser定义、schema、名字 | 官方AskUser/AskUserParams | 三入口声明client_builtin_tools；每题推荐产品指令单源 | 别名、第二工具、禁词补丁、手写schema副本 |
| 调用/权限/挂起/恢复 | 官方Toolkit/PermissionEngine/消息状态 | 账号归属、云端准入、构造公开事件 | 自建问答执行器或替官方修复参数 |
| 问题与已答事实 | 官方tool_call_id及匹配tool_result | 安全投影、历史回执 | 跨调用题干全局映射、HTTP成功冒充已答 |
| 答案草稿与提交在途 | 现有会话store的调用级事务元数据 | 防重、恢复、显示未送达/待核对 | 第二问答store、独立问答任务表 |
| 导航/消息/订阅 | 用户路由意图／既有hook消息store／main订阅注册表，各司其职 | 受理身份转移、代际校验、异步挂流 | URL与active互相清空、迁移布尔锁补洞 |
| 启停 | 本机账号库状态表（每设备独立，无云端同步） | 初装幂等初始化、策略与安装校验、显式停用持久化 | 安装表冒充启用、启动合并全安装集、云端偏好双写 |
| 能力发现与执行 | 实际官方技能发现/Toolkit、插件组件关系 | 有效集过滤、名称归属与如实自述 | 新发现服务、仅依据引用monitor推定能力全集 |
| 轮/工具终态 | 官方结果＋本地业务终态（商业停止原因） | 安全原因、结束时间、未确认结果显示 | 看最后一行猜根因、未终态工具永远转圈 |
| 消息呈现 | 单一事实归并落既有store | UI控件、footer、真实活动指示 | 测试影子归约器取代生产验证、系统说明冒充模型正文 |

### 2.2 AskUser调用前到官方挂起

安装技能/专家/系统提示 → 官方 `_get_system_prompt` 合成skill发现与workspace → 产品贡献者 → `get_tool_schemas` → 模型/网关 → 模型call名与arguments → 官方 `check_tool_available` → 参数修复/schema/权限 → 外部call=SUBMITTED＋REQUIRE_EXTERNAL_EXECUTION → main白名单 → renderer卡。

证据：K/transport/client.py:26–29/232–251，O/app/_service/_toolkit.py:292–293，O/tool/_builtin/_ask_user.py:17–226，O/agent/_agent.py:2510–2664/3330–3391。网关静态tools透传不等于该次真实请求已经取证。

当前skill-creator已实读并与保存Skill结果核对一致（摘要见过程审计）；全资产无AskUserQuestions，L0/L1/工具纪律与持久agent提示也无该名。缺该次最终请求及压缩上下文、出网schema与输出名的完整关联，不能选择提示词污染/注册过滤/模型越过清单中任何一个作为已证根因。查到唯一源头后修源头，不叠加指令层；不为错名加兼容工具。

### 2.3 作答到恢复：成功与失败时序

现状：卡片分call收集 → Chat.tsx flatMap丢ID → /answer读官方快照 → 本端全question并集校验 → 云端准入 → 按题干反猜call → ExternalExecutionResult → 官方恢复 → TOOL_RESULT_END → main summary → Provider只结算tool/permission，ask仍pending。

官方真实流程：O/agent/_agent.py:1934–1949只拒多余call ID；:2028–2057验证metadata、保存结果、发工具结果结束、call=FINISHED。O/tool/_base.py:273–296只做成功metadata schema校验。官方负责挂起恢复，本端不需要第二套问答执行状态机。

**目标成功序列**：
1. 当前卡按call保留原question/label/multi_select与草稿；renderer一次提交该卡答案包。
2. main代理；内核校验账号/会话/轮/官方待答ID和答案合法性，复用公开类型。
3. 原轮云端准入成功后才构造并下发官方ExternalExecutionResult；HTTP接受投递返回dispatched。
4. UI提交时暂收编辑卡，dispatched显示已提交；官方同call成功结果收口为已答回执。广播与工具结果乱序/重复幂等合并；旧snapshot不能使已答倒退。

**目标失败序列**：
- 名额不足/准入未知/失效认证：没有下发，保留答案，分别等待/核对/登录；名额等待不显示已提交。
- 官方明确未接受：恢复卡面原答案，显示卡内原因。
- 已尝试投递但回执未知：返回delivery_unknown，先核对官方结果，不自动重发、不封死官方轮。
- 参数/schema不合格或内容变更：仍待答时刷新官方问题并恢复可交互；没有证据不能清已答历史。
- 轮已终态：不再交答案，关闭交互，保留真实已答或未完成回执。

### 2.4 边界载荷目标（登记在正典，审核后实施）

| 边界 | 载荷/不变量 |
|---|---|
| 官方提问→卡 | 沿用question/header/context/multi_select/options{label,description}；推荐由LLM原label显式后缀呈现，无recommended协议字段 |
| 卡→/answer | `{agent_id,reply_id,results:[{tool_call_id,answers:[{question,selected[],other?}]}]}`；替换扁平answers，不留双读 |
| 内核→官方/chat | `ExternalExecutionResultEvent {reply_id,execution_results:[ToolResultBlock]}`；id为官方call，name=AskUser，metadata用公开AskUserMetadata |
| /answer→卡 | 复用准入域；dispatched=投递受理；already_applied=结果在案；waiting_admission/admission_unknown=未送达；delivery_unknown=下发尝试无法确认；不再把dispatched_pending_validation消费为成功 |
| live→消息store | 既有工具结果summary携reply/call/state、安全答案元数据；ExternalExecutionResult仅白名单安全子集；与snapshot同规则，不透传任意metadata |
| 轮读→footer | `terminal_at` 取同reply本地终态事实，ISO8601含时区，非终态null；覆盖snapshot/history/round/monitor，不新增DB时间列 |

### 2.5 选择、视觉与翻页的分层审查

保存载荷：题型依次多选/单选/多选/单选，已答selected计数3/1/1/1；第1/3题无推荐标记。这能证明该轮部分选择确实送达，但不能排除当时某点击无效。

四层逐个验证：命中元素（遮挡、disabled、no-drag）→ onClick/键盘回调 → draft/currentIndex变化 → CSS/可见选中。AskUserCard.tsx:59–76已有单选自动前进，多选不自动；首题多选和末题不能自动提交均属正确边界。chat-composer.css:344/357/360–361依赖未定义变量，需替换为项目真实token，但这不代替事件取证。

**设计方向 brief**见 client-ui §5：现有AntD控件语义、可见勾选/单选标记、真实theme token、一次一题、单选确认自动前进、多选下一题、末题显式提交、IME安全、原label回投、无偏好整包空答、历史可审计。没有“换控件就算定位”的验收方式。

### 2.6 导航：单向命令，不造迁移锁

已证冲突：F/renderer/src/pages/chat/useActiveChat.ts:925–959先applySession后等待snapshot，ChatWorkspace.tsx:74–92因active变化在/chat触发resetToDraft；reset:1236–1263查询的K/session/store.py:238–251只含prepared/dispatching/unknown，accepted保护条件无效，随后epoch变化使原attach早退。

目标：发送受理且用户仍在原草稿时，同一逻辑转换提交owner/会话/路由并保留store，之后异步快照/订阅。reset只属于明确用户新建/删除/账号切换，不把活动会话变化解释成新建意图。保留现有焦点纪元、代际和游标，删逆向effect责任，不加迁移锁/布尔标记。用户主动切走时迟到受理不得抢焦点；快照/订阅失败只改连接态，不退回草稿。

## 3. 能力域架构（独立于问答）

### 3.1 默认启用与明确停用的单源

已确认安装默认启用、停用隐藏/不可装配，不再列用户待定。三轴仍分离：安装实体、本机启停、凭证/组织授权。

**2026-12-08 用户裁定：启停真源＝客户端本地（每设备独立），删除云端偏好依赖。** 目标：在账号库新增唯一启停状态表 `business_capability_state(capability_id PK, enabled, source, updated_at)`（§2.7.2/§3.11.1），不引入第二启停表/清单；云端 `GET/PUT /api/v1/me/capability-preferences`、`CapabilityPreferenceController`、`business_capability_preference` 表与 `PreferenceIT` 退役（消费方穷举见 §6，仅本客户端内核、其测试与冒烟桩消费；uwork-console 与云端内部无其他消费方），云端表由**新增前向迁移**删除（已应用迁移不修改，破坏性处置须单独授权）。组织策略仍读云端 `/api/v1/me/organization`，策略外启用拒绝不变。

语义：无行＝未初始化＝已安装即启用；安装成功或首次发现已安装时幂等插入 `enabled=1`；显式停用写 `enabled=0` 并持久化；重复安装、升级、重启、换账号、初始化重放都不改已有行；卸载不删状态行。单写者＝内核能力域在既有账号级变更锁内单事务写入，不做「读全集合→改→写全集合」。

市场/导入/新补装组件成功后初始化；安装失败不初始化；组织策略拒绝时保留安装实体并如实标启用未完成。启动、重复安装、升级只读既有状态，不把已安装集合当默认启用。无云端同步＝无跨设备一致（已知边界，非缺陷）；旧云端偏好**不导入**（意图不可推断），旧显式停用在本设备不自动继承，实施前须确认披露口径。R3「缺键＝隐式启用」否决理由针对旧云端数组存量，新表不导入存量后该歧义不成立。

插件：父与子各自本机状态行；父开启不强开已停子项，父停用不关闭独立使用的共享组件。新增子项首次初始化，重复复用保留；插件被显式引用时本体和所需组件各过版本/启停/策略/凭证门。安装路径须统一PluginInstaller组件处理，不能市场和custom分叉。

### 3.2 候选、装配与自述闭环

同一有效事实贯通：安装实体/本机启停/组织策略 → 候选 → 发送前重验 → 新轮固定输入 → 插件子项 → 官方Toolkit与技能发现 → 模型自述。

- 停用项在**内核响应层隐藏**（候选响应不含该项），禁止前端 filter 或「隐藏/置灰二选一」。启用但缺授权/冲突仍可置灰解释；策略外不暴露。已引用后停用拒该发送并保留草稿。
- 默认能力和显式引用都按本机状态表过滤。当前K/capability/round.py:148–172无引用早退不证明默认集已安全；不得只修引用集合。
- 运行工作区撤销必须覆盖真实会话实例、已装备分区与MCP缓存，管理实例成功不作证明。撤销范围以 §3.2.1 `.seed` 探针判定：停用后旧副本**不可发现/不可调用（残留不可达）**→按现有公开面 `remove_skill`/`remove_mcp` 实施；**残留可达**（含 `.seed` 无公开移除面导致复活）→停设计门并向上游反馈，不私删官方目录，且不得宣称「停用即不可装配/不可调用」。
- 官方技能发现与Toolkit schemas已存在（O/tool/_toolkit.py:431、O/agent/_agent.py:3335/3384）；产品只补能力ID/显示名与插件关系，不新造独立发现服务。自述区分安装/启用/发现/加载/调用；monitor显式引用为空不推定默认能力为空。

## 4. 权限域架构（与能力域分章）

实际链：草稿偏好 → ensure_session后的官方PATCH → 会话state.permission_context → 官方工作区目录＋我方PermissionRule → 官方PermissionEngine → REQUIRE_USER_CONFIRM → main白名单 → 卡片；反向确认走既有resume与官方建议规则。

只读纯求值已执行：实际命令语法`mkdir -p <执行根>/daily-report/{scripts,references} && ls -R <执行根>`，本会话mode=accept_edits、一个可写根。原命令ASK；去ls保留brace仍ASK；brace展开普通路径ALLOW；展开后加ls ASK；独立ls ALLOW。原因分别为官方parser只提取word路径与fs组合集合不含ls，未触发动态展开安全询问，最后Mode兜底ASK。样本副本不是触发瞬时全部规则，不能按字串概括所有会话结果。

必须修链而非只改文案：
- K/hitl/mode.py:48–62新会话落档失败不再吞掉；确认官方落档成功后再以该档派发，失败用已有错误面。
- K/session/snapshot.py:307–312改读state.permission_context.mode；UI未知不回落accept_edits假装实际档位。
- UI只展示官方真实ALLOW/ASK/DENY对应结果；没有精确reason不猜原因。
- 不加全局allow、不切bypass、不自写shell解释器。不改官方源码；普通可识别mkdir应通过真实引擎不弹卡，复杂语法限制如实表达，必要时给官方反馈而非旁路权限。

## 5. 失败、工具终态与呈现架构

### 5.1 执行错误归因

错名工具失败与后续Write轮终止分别按reply/tool_call_id追踪：前者已由正确AskUser成功结果证明恢复；后者两次保存input均JSON不完整。它只证明事实，不证明provider截断。

发现我方结构缺陷：官方已用修复后的输入校验/权限，通过后在`on_acting`仍携原始tool_call；K/capability/round.py:310无保护严格json.loads再次裁决，观测层可阻断真正执行。删除这份重复参数裁决，安全策略仍在原执行边界；非安全观测失败不得全局抛错，不能简单吞掉权限异常。公开规范化数据能否取得须钉版探针锁定，不调用私有修复器。

另有网关流IO异常传播缺口（GatewayController.java:295–303），但缺本次栈/访问outcome与provider终帧；本计划不把它写成已证现场原因、不扩改计费规则。先关联两端帧长度/摘要、EOF/[DONE]/finish_reason和异常类，再确定源头修复；未定位不登记截断新码、不自动补齐JSON/重试。

源头已定位并修复：两份保存样本的流都在网关受理后约 31 秒收尾，对应的网关调用记录为 `ended` 且无用量帧；网关流式响应未设置异步超时，沿用容器默认 30 秒，到期把已提交的响应正常收尾，内核读到无异常的 EOF，半截入参经官方修复器补全后进入执行。四个流式出口（平台与 BYOK 各两个协议）已改为不套用容器异步超时，下游响应的存活只由上游读写超时、体流空闲看守与下游断开约束；行为测试见 `GatewayControllerStreamingLifetimeTest`。上游自行结束且无用量帧的情形另有 1 路记录未解释，仍不登记截断码。

### 5.2 工具结果与消息终态

- 工具终态保留真实success/error/denied/interrupted。轮结束但工具没结果的项静态“结果未确认”，禁转圈、禁造success/interrupted；等待回答/权限/容量是等待，不算工具失败。
- live和snapshot/history共用结果归并；reply级终态不能被迟到pending覆盖。main安全投影仍必要，不透传任意error/metadata；保留可解释的已登记错误信息，正文与凭据不进入诊断日志。
- 结束说明是产品系统文字，不是模型最终回复。保留已有模型输出，失败没有最终正文也要有系统原因说明（推荐默认；是否追加一次模型总结见 §10，未确认前不得宣称已满足「LLM 最终回复」）；不自动发补话模型调用，不改变计费归属。
- 每条LLM消息（成功/失败/取消/历史）均有内容外footer：正文复制、最新终态的适用重试/编辑操作、真实结束时间；等待无结束时间，不以渲染时刻/净耗时反算。

### 5.3 展开与活动反馈

当前工具开始时展开当前组和当前行，后续结果更新不抢用户显式折叠；历史组保持历史策略。全文320px限高可滚，不截数据。

活动指示置Bubble内容外下方，与正文间距`--uw-space-3`（12px）；次要色、纯圆点/图标，使用既有语义token。排队、准备、thinking、text、工具、等待、断线依真实事实切换；无事实为中性处理中，不定时轮换“整理思路”等假活动。等待静态、终态消失、reduced-motion关闭动画。细节验收见client-ui §5 brief。

## 6. 删除清单（非保留旧机制上补丁）

| 文件/符号 | 删除或替换内容 | 唯一替代路径 | 验收 |
|---|---|---|---|
| ChatWorkspace effect / useActiveChat.attachSessionImpl | active变化触发/chat reset、导航等待snapshot/attach | 用户路由命令＋受理身份转换；现有epoch/订阅 | 延迟快照仍进入会话；不清所发；不增迁移锁 |
| Chat.tsx.submitAnswers / hitl.rules._ask_answer_event | flatMap丢call ID、question全局反查 | results按官方call ID至公开ExternalExecutionResult | 同题干不同call不串答 |
| hitl.confirm._classify_after_answer_failure / resumeOutcomeOf（**作用域：仅删除 answer 路径对 `resumeOutcomeOf` 的复用分支与 answer 失败强封账**） | answer待答或读失败冒充成功、无证据强封账 | `delivery_unknown`＋权威结果核对；resume 自身 `dispatched_pending_validation` 分类保留 | 名额/准入/投递未知均不伪成功，不杀轮；resume 既有域不误删 |
| chat-event-projection / UWorkChatProvider / fromHistory | 丢外部结果身份、ask只pending、结果错误一律answered | 同一调用级结果归并与安全答案投影 | live/快照/重载一致、已答不复活 |
| chat-composer.css / AskUserCard | 未定义主题令牌、仅边框不可辨选中 | 已有AntD语义与真实token | 四层交互及明暗/键盘验收 |
| capability/round.py:on_acting | 观测对全工具raw input无保护严格解析 | 官方参数裁决；公开观测证据，失败不阻断非所属安全域 | 官方可执行输入不被观测层否决 |
| capability/prefs.py（pref_defaults 的 GET/PUT、enabled_of、drop_cached_enabled、write_preference_cache、converge_enabled、PrefGet/PrefPut 类型） | 云端能力偏好读写与本地缓存收敛；`OrgFetch` 保留 | 本机 `business_capability_state` 幂等初始化＋显式启停；组织策略仍读云端 | 无云端偏好调用；重启/重装/换账号不覆盖停用 |
| capability/assembly.py（sync_enabled、apply_enable_disable 云端字段、enabled_ids 读缓存）、capability/references.py（read 的 pref_get、build_reference_directory）、api/capabilities.py、api/installer.py（uninstall 的 converge_enabled、enabled_ids）、assembly/app.py＋wiring.py 接线 | 云端单源读写与缓存；候选把停用项作为 selectable=false 返回 | 本机状态表读/写；候选响应层隐藏停用项 | 停用项候选零出现；下一轮不可发现/调用 |
| uwork-server：CapabilityPreferenceController、`/api/v1/me/capability-preferences`、`business_capability_preference`（新增前向迁移 `V18__drop_capability_preference.sql` 删表，迁移目录当前最大 V17，实施前顺延）、PreferenceIT、DualProductLineIT 端点清单两行 | 云端能力偏好端点与表（仅本客户端消费） | 无（客户端本地真源）；组织策略端点保留 | 云端不再暴露该端点；IT 与迁移链一致；删表经单独授权 |
| main/chat-smoke.ts 能力偏好桩、tests/capability/* 的云端偏好桩、local_schema.sql `system_preference_cache` 的 capability 域 | 冒烟/测试桩与缓存域 | 本机状态表夹具；缓存仅保留模型域 | 门禁与测试不依赖云端偏好 |
| RuntimeAssembly.workspaces / 插件安装分流 | 仅管理实例撤销、市场与custom安装分叉 | 真实会话工作区撤销（按 `.seed` 探针分支）；统一 `PluginInstaller` | 停用后真实工作区不可用；插件父子不误开误关 |
| reduce.ts平行归约器 | 仅测试使用的完整影子事件归约器（保留生产复用纯函数） | 测试真实生产归并/真实接口 | 不再让影子分支绿冒充live正确 |
| ProcessBlocks.stateTone / Blocks固定状态行 / ChatView | 工具默认永远spin、内容内固定思考、仅失败操作 | 真实结果＋父轮终态显示规则；全消息footer | 全终态零转圈、所有消息有适用操作/结束时间 |
| 旧草案 | 截断错误码、迁移标记、waiting=送达、自定义问答备选、重复请示 | 本计划与修订正典 | 残留生效冲突清零 |

保留官方自动命名、AskUser及schema、参数修复、PermissionEngine、外部结果恢复、官方异常终结；保留main安全投影、当前焦点唯一订阅/代际/游标、云端原轮准入与计费边界。删除错误职责，不删必要安全边界。

## 7. 三实施阶段（必须先通过独立设计审核）

### interaction_rebuild

范围W1/W2/W2a/W2b/W3。类型：既有链路缺陷重建＋明确交互增强。

- **首个证据门（错名）**：在隔离的官方公开模型边界按 request/reply/call 关联工具名与 schema 摘要、提示贡献来源；只记类型/名称/摘要/关联，不保存提示正文与凭据。唯一源头定位后才修该源头；未定位只执行取证任务，禁止以通用禁词提示、别名或重试替代。
- 同时闭合四层交互证据（命中/回调/状态/样式）与导航同一时钟时序；证据不足的具体根因修复不先动。
- 收敛导航命令、按call回投、准入/送达分流、live/历史问答收口；不新造问答引擎。
- 交付：受理导航正确；单选自动前进/多选可继续/末题显式提交；LLM推荐保真；卡片按真实状态收起与恢复，回执可重载。

### capability_permission_rebuild

范围W4/W5与W6，两独立域，不把能力启用当问答修复前置。

- 能力域：先执行 `.seed` 撤销探针（真实会话工作区/已装备分区/MCP 缓存/重启后旧副本可发现性与可调用性）并按两分支处置；落地本机启停真源（初始化不覆盖停用）、候选响应层隐藏、统一 PluginInstaller、默认/引用装配与运行缓存撤销、据实际发现自述；云端能力偏好端点/表/IT 退役与前向迁移须单独授权后执行。
- 权限域：落档、回显、官方求值、卡来源闭环；保留官方安全限制，无全局放行。
- 交付：重启/重复安装/升级/跨设备不覆停用；真实运行工作区不能使用停用能力；纯mkdir、复合语法、根外/安全ASK各结果与官方一致。

### terminal_presentation_rebuild

范围W7/W8/W9。

- 先核Write源头与我方重复解析、失败传播，再做权威终态投影；不靠超时/重试止血。
- 所有LLM消息footer、结束时间与系统说明；工具当前步骤展开、终态零spin、内容外真实活动指示。
- 交付：普通成功/工具失败后恢复/轮失败/取消/等待/断线/重载矩阵通过；任何显示都不伪造结果。

## 8. 独立 architecture_review 门

审核者不能只看关键词或采信本报告结论，必须逐条核对真实源码/载荷与正典。门禁项：

1. 九项＋补充均有对应故事、设计与阶段；所有LLM消息footer未漏，能力独立域已明确。
2. 官方/我方边界、状态权威、成功/失败时序闭合；特别waiting未发、delivery未知、外部结果call ID子集、恢复同reply。
3. 新载荷/结果值/投影/偏好字段与接口已登记（§8.14/§8.17、§3.11.1、§2.7）；不留旧字段双读。偏好初始化不得覆盖明确停用；数据处理没有越权清库。
4. 删除清单有真实消费方与替代路径，不能以新布尔或新消息store保留旧双向机制；旧“LLM无操作按钮/导入不启用”等矛盾已经消除。
5. 首次错名、导航与点击缺证被明确阻塞（Write 来源其后已定位并修复，见 §5.1）；审核只批准已证根因的修复，未证项只批准证据任务；不得以静态推断宣称红测已跑/根因已闭环。
6. 任何拟新增观测都按隐私边界：只保留call/reply/request关联、事件类型/序号/长度/摘要/错误类型，正文/凭据不落常规日志；前端收敛同时补受控DEBUG。

审核输出：通过或逐条阻塞清单。未通过回本设计修订，不进入implementation。涉及官方公开面不足的方案先证缝，不私有导入或修改依赖。

## 9. 红测与真机验收矩阵（本阶段未执行实施红测）

| 项 | 实施阶段先红后绿的证据 | 真机观察 |
|---|---|---|
| W1 | 真实send/快照/主进程IPC链；控制快照晚返回、用户主动切走、内部草稿升级，观察真正生产路由/store | 受理即选中目标任务；消息不丢、订阅失败仍在会话 |
| W2/W2b | 脱敏真实AskUser载荷，隔离UI记录target/回调/draft/index/computed style；键盘/IME/明暗组合 | 单选中间题自动进、多选首点不跳、末题不误提交、选中可辨 |
| W2a | 隔离官方运行时公开模型边界采tools/schema及提示来源摘要，首问与续接分别取证；不执行真实等待卡 | 首次提问即正确官方工具；无首次失败被隐藏或重试掩盖 |
| W3 | 真实/answer＋官方挂起/恢复；覆盖容量429、准入未知、投递回执丢失、metadata失败、同题跨call、重复结果与快照 | 提交反馈及时、等待不伪送达、失败原答可恢复、已答卡不复活 |
| W4 | 用真实官方技能发现/Toolkit schemas核对启用默认集与引用集，插件/MCP分别检查 | 问能力能说清已具备/缺凭证/不可用，不编造 |
| W5 | 真实本机状态表与安装API：初装/重复/升级/重启/换账号/并发disable；真实每会话workspace停用后新轮及重载探针（含 §3.2.1 旧副本可发现/可调用复测）；云端端点已删的负例 | 停用候选零出现、不能加载使用；父子互不误开误关；无云端偏好调用 |
| W6 | 官方公开PermissionEngine纯求值＋真实创建/PATCH/snapshot；原样本语法、普通路径、复合命令、根外、显式ASK/DENY | 真实ALLOW不弹、ASK如实确认、落档/读取失败不假显示自动审批 |
| W7 | 真实事件/库：JSON不完整事实与官方修复接受路径、观测失败、网关IO中断；成功/error/cancel/wait同一生产归并 | 已结束零转圈；所有消息有真实时间/适用动作；系统说明与模型正文不混 |
| W8 | 实际工具start/delta/end、并行工具、用户收起后新帧、历史回看 | 当前工具自动展开、用户折叠不被抢 |
| W9 | 实际thinking/text/tool/wait/断线状态与reduced-motion | 指示在内容外、间距12px、文案有事实、等待静态、终态移除 |

遵守ADR-022：真实接口/真实库，官方探针可用可控底层模型/服务，但不手搓平行消费契约；前端仅定向交互验证，不擅加全页测试铺量。实施时先保留真实失败产物再转绿，不能以“旧代码应失败”冒充红测。

文档门：make guardrails、git diff --check。实施代码门按改动栈运行kernel/client/cloud相应门，末尾真机九项重走；文档绿不等于产品修复。

## 10. 真正未决与证据阻塞

### 产品取舍

基线不额外调用模型补话，用明确系统结束说明。仅当用户坚持异常后也必须得到一次新的模型总结，才另行裁定调用/费用/失败边界；本轮不实现也不把它作为现方案常规备选。该项在 terminal_presentation_rebuild 实施前由队长确认；未确认前按推荐默认执行，且不得宣称已满足「LLM 最终回复」。默认启用、停用隐藏、推荐由LLM给出、指示在内容外均已明确，不再询问。

### 技术证据门（不是请用户重决需求）

- 首次错名：缺最终messages/tools与网关出入关联；唯一污染源未定位。阻塞未经证明的提示修改。复查（2026-12-11）：错名在一路完整的供应商响应流中到达，可核验的请求侧各层均无该字符串；仍缺该次最终请求原文与原始响应帧。
- 点击/翻页：缺现场事件与样式计算/遮挡轨迹；隔离重现后才能宣称交互根因修复。
- 导航：结构冲突明确，缺同一时钟route/epoch trace，不能宣称9.3s原因或唯一回归提交。
- Write：缺异常栈、provider finish_reason/[DONE]与两端完整性摘要；重复严格解析缺陷可独立重建，但不得据此宣布所有不完整来源已解决。两份保存样本的来源已定位并修复（见 §5.1）；上游自行结束且无用量帧的情形尚有 1 路记录未解释。
- 能力：`.seed` 撤销探针（§3.2.1 方法与两分支）待实施阶段执行——残留不可达→按现有公开面实施；残留可达→停设计门并向上游反馈、不私删官方目录。云端删表（`V18__drop_capability_preference.sql`）为破坏性迁移须单独授权；旧云端停用意图不导入，披露口径待确认。

这些未决不以临时补丁绕过。审核未通过或公开面不可满足时停在设计门，保留已完成证据与需求，不提前提交实现。
