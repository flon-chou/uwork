# 客户端界面系统化整改计划 v1.3（2026-11）

> **For agentic workers:** 按任务逐项实施，步骤用复选框记录；每项任务以可独立测试的交付收口。
> 状态＝**v1.3：2026-11-27 实施收口；自动化门、亮暗界面审计、真实内核帧看守与隔离 Electron 聊天冒烟通过。既有账号库七步真机走查仍受备份/重建前置条件阻断，未声明完成**。
> 代码基线＝`main@45c18af`（客户端源码与 `7a64228` 相同；内核产品层 9,649/9,650）。
> 来源＝2026-11-26 客户端界面全面审核，76 项清单见附录 A。审核项编号沿用审核清单；设置中心一组记 `E`，以免与任务号冲突。
> 关联＝[client-ui.md](../design/client-ui.md) v1.8、[client.md](../design/client.md)、[software-design.md](../design/software-design.md)、[architecture.md](../design/architecture.md)、[glossary.md](../design/glossary.md)；验证报告＝[verify-client-ui-systematic-remediation-2026-11.md](../reports/verify-client-ui-systematic-remediation-2026-11.md)；前序计划＝[client-shell-chat-redesign-2026-11.md](client-shell-chat-redesign-2026-11.md)、[client-workspace-settings-center-2026-11.md](client-workspace-settings-center-2026-11.md)、[implementation-plan-2026-11.md](implementation-plan-2026-11.md)。

**目标（Goal）：** 修完 2026-11-26 审核出的界面问题。修法上取消逐页打补丁，改为在边界契约、消息模型、数据层、文案、令牌、基础组件六个层面各建一套单源机制，并把「不能再犯」写成会红的守护测试。有三类问题经核实不是界面层能修的（工具确认、轮次消耗归因、知识库管线），本计划如实移交，不伪造入口。

**架构（Architecture）：** 九个机制（§1）、24 个任务（§3）、五批合入（§2）。先回写口径并做选型与事实核实（阶段 0）；再立地基——流事件契约、草稿发送状态机、查询层约定、文案与错误文案映射（阶段 1）；然后收口设计系统与外壳、重做会话列表（阶段 2）；重做对话链路（阶段 3）；最后按新骨架重排业务页，升级守护测试、预览桩与真实环境验收（阶段 4～5）。

**技术栈（Tech Stack）：** Electron 45、React 19、AntD 6.7.1、AntD X 2.10.0、TanStack Query 5、Vitest 5；候选新增依赖只有 `@ant-design/x-markdown@2.10.0`（T1 核实后定）；内核 Python 3.12、FastAPI、AgentScope 2.0.12（钉版）。

**规格（Spec）：** client-ui.md（回写至 v1.8）＋ client.md；需求判据见各故事的 Given/When/Then。

## 全局约束（Global Constraints）

- 内核产品层上限 **9,650 行**、单文件 **≤400 行**（GUARDRAIL-16）；现为 9,649/9,650。**本计划不改内核产品代码**，阶段 0 的核实与看守测试只落在测试目录。超限即停并上报。
- AgentScope 严格钉版 2.0.12；禁官方私有模块、禁 monkeypatch。
- 渲染层禁导入 electron；窗口能力只经 preload 白名单 IPC；新增 IPC 先登记 software-design.md 再实现。
- 组件层零色值字面量，色值只在 `theme/tokens.css`；字号、圆角只取阶梯值。
- 官方能力优先：动手前先查已装的 antd、AntD X、AgentScope 有没有现成机制；有就用，没有才自研，并在任务里写明查证结果。
- 系统化修复纪律：每个问题修到机制层。同类问题由同一个组件、同一条令牌或同一道守护测试管住。禁止只改症状的局部补丁，例如在归约器里到处判空、追加 `!important`、写按文本匹配样式的看守测试。
- 缺省值与容错只出现在边界归一处（流事件的归一函数、历史消息的适配器、查询层）；边界以内只处理类型完备的数据。
- 文档与代码注释中文；术语与禁用词按 glossary.md；改当前口径直接回写设计正文，回写在实现之前。
- 零双轨：被替代的实现删除，不留兼容分支与旧别名（§0.6）。
- TDD：先写失败测试并确认失败原因，再写最小实现。
- 证据分级：单测（jsdom）＜预览桩截图（Chromium）＜真实 Electron 窗口。涉及主进程、IPC、内核链路的结论必须有真实环境证据，不得以手写夹具代替；夹具只能来自真实内核的看守测试。
- 在独立工作树 `feat/client-ui-systematic-remediation-2026-11` 实施；开工前以 `git log` 复核基线，主工作区若有他人的未提交改动，不得触碰。
- 提交须用户显式授权；未授权时保留工作区改动，不 commit。

## 0. 裁定、范围与追溯

### 0.1 已定口径

| # | 口径 | 来源 |
|---|---|---|
| 1 | 会话列表行不缩进 | 2026-11-24 裁定，本轮确认 |
| 2 | 时间与日期不进会话列表行，放进悬停的「会话详情」浮窗 | 2026-11-26 用户提出（改判 D1） |
| 3 | 用量详情与套餐不混在同一视图 | 2026-11-26 用户提出（改判 D2） |
| 4 | 全部审核项都要修；系统化修复，不打补丁 | 2026-11-26 用户提出 |
| 5 | 2026-11-24、25 其余裁定继续有效 | 前序计划。本计划触碰到的有：账户菜单头块含账号与数据根（外壳计划 Q8）；「我的用量」浮层命名（外壳计划 Q14）；设置默认落「模型」页；工作空间弹层行内菜单不用嵌套下拉；认证页品牌面本轮不动、另行裁定（D-8）；工具确认卡整体移出，待独立的计费轮生命周期设计（边界-5） |

### 0.2 待裁定项

| # | 事项 | 推荐 | 理由与备选 |
|---|---|---|---|
| Q1 | 计费拆分形态与默认页签 | `/billing` 下分「用量」「套餐」两个页签，页签状态写入地址参数 `?tab=`；有有效套餐/订阅时默认「用量」，无套餐时默认「套餐」并突出升级入口 | 与能力市场 `?view=installed` 同一惯例，`routes.ts` 不新增路由；2026-11-26 用户改判 |
| Q2 | 「会话详情」浮窗字段 | 完整标题、更新时间（绝对时间加相对时间）、模型、状态、所属空间 | 所需字段侧栏数据已齐备 |
| Q3 | 会话行状态呈现 | 行尾状态点：运行中用进行色，待确认用警告色并加边框；状态文字进浮窗与悬停提示 | 腾出标题宽度；形状与颜色双重区分 |
| Q4 | 知识库域（导入不可用、不能删文档、重建重复建档） | 整体移交，另立内核任务；本轮只修知识库页自身的界面问题 | 三者都要改内核：产品运行时的嵌入工厂是占位报错，导入必然失败；没有文档级删除端点；重建会重新生成文档标识。备选：本轮内先出内核设计并另裁预算 |
| Q5 | 专家会话选择器、「去授权」引导 | 移交，另立调研 | 内核没有专家会话装配，客户端没有授权引导界面 |
| Q6 | Markdown 渲染依赖 | 官方 `@ant-design/x-markdown@2.10.0` | 官方仓库为 ant-design/x，与现有 AntD X 同版本线。T1 先核实与气泡组件的配合写法，不通再换 `react-markdown`＋`remark-gfm` |
| Q7 | 认证页品牌语「本地内核 · 数据不出域」 | 改为「本地内核 · 文档本地解析」 | 模型调用与文档嵌入都经云端，原句与事实不符。认证页品牌面按 D-8 属「另行裁定」，所以请你定 |
| Q8 | 新会话页输入卡 | 按设计 §5 改为居中：问候在上，输入卡居中，预置问题在下；首轮发送后落到底部 | 现实现是输入卡固定在底部，与设计不一致 |
| Q9 | 模型偏好页信息架构 | 单张表展示当前生效值；默认档以灰字标在控件旁；逐行「恢复默认」、预设按钮、底部保存条 | 取消只读的「默认」页签；仍满足 US-CLI-22「一眼看到默认档」 |
| Q10 | 注册页是否加用户协议与隐私政策勾选 | 暂不加 | 需求里没有这条故事，且需要文本与链接；要加另立故事 |
| Q11 | 工具确认卡（审核项 C2） | 不纳入本轮；另立「计费轮生命周期」设计轮，批准后再做允许与拒绝 | 官方 AgentScope 2.0.12 有 `RequireUserConfirmEvent`/`ChannelConfirmationResultEvent`，但 AntD X 无现成确认卡，当前产品内核未接恢复链且挂起时已封账；2026-11-26 核实后维持移交 |
| Q12 | 轮次消耗归因（审核项 C7） | 移交跨端整改；本轮界面去掉永不结算的「结算中」，改为「消耗明细」链接 | 界面拿的是官方回复号，内核计费轮号是自生成，云端流水记的是请求号，三者互不映射；界面层无从归因 |
| Q13 | 字号阶梯是否取消 11px | 取消，现有 11px 上调到 12 | 设计 §1 已写「元信息 ≥12」，阶梯表却留着 11，两处不一致；取消后一致。保留的代价是密一点 |
| Q14 | 迁移引导条 | 删除全页迁移引导条，只保留设置页「数据与迁移」常驻入口 | 2026-11-26 用户改判：引导条无实际意义 |
| Q15 | 账户菜单头块与「设置」项 | 保留现状，不改 | 头块显示账号与数据根是外壳计划 Q8 的裁定，菜单含「设置」写在设计 §2。本轮只把长路径改为可截断并加复制。要收敛的话另裁 |
| Q16 | 合入方式 | 功能分支分阶段提交，全部完成后一次性合入 main；合入前单独确认 | 2026-11-26 用户改判；提交授权见本轮问答 |

### 0.3 审核项到任务的追溯

| 任务 | 覆盖的审核项 | 收口证据 |
|---|---|---|
| T0 | D1、D2、D3 | 设计与需求正文回写，护栏通过 |
| T2 | P0-1（工具调用帧致整窗白屏） | 内部边界一致性测试＋真实内核帧看守 |
| T3 | P0-4（草稿首发不跳转）、C6 | 状态机单测＋T22 真实窗口证据 |
| T4 | P0-5（登出不清缓存）、X4、X8 的机制部分 | 缓存生命周期测试＋三态组件测试 |
| T5 | B3、B6、B8、E5 的文案部分、O3、O4、A5 的文案部分、G1 的文案部分 | 文案守护测试 |
| T6 | X1、X2、X5、X7、E1 的明度声明部分、S8 的渐变部分 | 对比度矩阵＋样式阶梯守护 |
| T7 | X3、X6 | 组件用法守护测试 |
| T8 | S3、S4、G2、G3 | 外壳组件测试＋T21 截图 |
| T9 | 举例 1、举例 2、S1、S2、S5、S6、S7 | 列表组件测试＋T21 实测几何断言 |
| T10 | P0-2、P0-3、C1、C3、C7 的界面侧、C2 的暂停态呈现 | 适配器测试（真实样本驱动）＋T21 渲染截图 |
| T11 | C4、C5、C8、C9、C10 | 对话页组件测试＋T21 实测断言 |
| T12 | 举例 3、B1～B8 | 计费组件测试＋T21 截图 |
| T13 | E1 的控件部分、E2、E3 | 模型偏好页组件测试 |
| T14 | E4、E5 的路径残留、E6、E10 | 工作空间与记忆页组件测试 |
| T15 | E7、E8、E9 的容器宽度 | 关于页与数据页组件测试 |
| T16 | M1、M2、M3、M6、M7 | 市场与专家页组件测试 |
| T17 | M4、M5 的界面部分 | 知识库页组件测试 |
| T18 | O1～O4 | 组织页组件测试 |
| T19 | A1～A6 | 认证页组件测试 |
| T20 | X3、X6、X7、X9 的回归防护 | 守护测试与退役门全绿 |
| T21 | 全部界面项的截图与几何证据 | 界面审计脚本退出码 0 |
| T22 | P0-1、P0-4 及主进程链路的真实证据 | Electron 驱动器输出＋走查截图 |
| T23 | 全部 | 验证报告 |

移交项（不在任务内）：C2 的允许与拒绝（Q11）、C7 的归因（Q12）、M5 的删除文档（Q4）、M6 的两项（Q5）。

### 0.4 范围外、撤回与阻断移交

| 项 | 处置 | 原因 |
|---|---|---|
| C2 工具确认的允许与拒绝 | 待 Q11 | 既有裁定边界-5；且经源码核实：回复挂起时内核的计费中间件已在收尾处把轮置为完成并封账，入口门对随后的 `POST /chat/` 回 409 |
| C7 轮次消耗归因 | 待 Q12 | 三端标识不映射；云端流水接口也没有按回复号查询的参数 |
| M5 删除文档，以及知识库导入在真实环境不可用 | 待 Q4 | 内核产品运行时装的是占位嵌入工厂，调用即报错；没有文档级删除端点 |
| M6 专家卡「开始对话」、「缺授权」的去授权入口 | 移交（Q5） | US-CLI-31 要求的会话内「选择专家」依赖内核的专家会话装配；客户端没有授权引导界面。本轮给两个徽标补说明，不伪造入口 |
| M7 市场的服务端搜索 | 另议 | 市场接口只有类别与分页参数；本轮做客户端过滤 |
| M7 已装能力的启停 | 不做 | 不在审核清单内 |
| E7 下载的百分比进度 | 另议 | 主进程的下载是单次调用，没有进度事件；真机更新链路本身仍是既有阻断项。本轮做「下载中」与结果态 |
| 会话重命名、归档、删除 | 不做 | US-CLI-54 已裁定排到 GA 之后 |
| 附件入口 | 不做 | US-CLI-59 已裁定留 P1 |
| 订单列表、「稍后继续支付」入口 | 不做 | 不在审核清单内，且没有列表接口 |
| 「重试检索」按钮 | 不做 | 没有对应接口；前序计划写明检索失败提示仅展示 |
| S4 中「顶部 48px 只放折叠钮、左上大片空白」 | **撤回** | 预览桩没有系统红绿灯；真实窗口里这块区域就是红绿灯位。折叠钮图标化照做 |
| E9 中「齿轮默认落在模型页」 | **撤回** | 设置默认落「模型」页是上一轮批准的裁定 |
| S8 中「账户菜单显示账号 ID 与数据根」「设置入口重复」 | 待 Q15 | 均为既有裁定 |

### 0.5 顺带修复项（不在 76 项清单内）

以下问题在审核中看到但未列入清单，因与清单项落在同一文件、同一机制上一并修，单独列出以便你否决。

| # | 问题 | 落点 |
|---|---|---|
| N1 | 模型切换提示的警告与普通提示同为灰色 | T11（随提示块机制） |
| N2 | 记忆条目取了更新时间但不显示 | T14 |
| N3 | 「检查定义更新」没有进行中与结果态 | T16 |
| N4 | 知识库导入不支持拖入文件 | T17 |
| N5 | 已登录账号接受邀请失败时没有任何提示 | T19 |
| N6 | 登录配置加载失败没有重试；登录与注册请求异常时没有处理 | T19 |
| N7 | 模型偏好页强度与窗口控件旁缺成本影响提示 | T13（US-CLI-24 判据） |

### 0.6 退役矩阵（零双轨）

| 退役对象 | 替代 | 所在任务 |
|---|---|---|
| `main/chat-stream.ts` 与 `pages/chatStreamReducer.ts` 里各一份的事件类型定义 | `src/shared/chat-events.ts` 单一声明 | T2 |
| 主进程转发 `event.raw` 的载荷形态 | 扁平的归一事件 | T2 |
| `pages/Chat.tsx`、`pages/chatStreamReducer.ts`、`pages/__tests__/chatStreamReducer.test.ts` | `pages/chat/` 下的块模型与适配器，及其测试 | T10、T11 |
| `components/CreditGuard.tsx`、`components/RetrievalFailureNotice.tsx` 及其两个测试文件 | 提示块 | T10 |
| `components/LedgerTable.tsx` 里的轮次消耗尾部组件 | 「消耗明细」链接 | T10 |
| `shell.css` 中旧版会话列表的 17 个类、`.uw-brand-text`、`.uw-brand-sub`；`chat.css` 的 `.uw-chat-empty-greet`、`.uw-chat-head-spacer`；`recipes.css` 的 `.uw-recipe-float`、`.uw-recipe-modal` | 直接删除 | T6 |
| 27 个无直接引用的令牌 | 逐个确认后删除 | T6 |
| `components/__tests__/sessionListStyle.test.ts`（按文本匹配一条并不生效的覆盖规则） | T21 的实测几何断言 | T9 |
| `.uw-session-meta` 及行内相对时间 | 会话详情浮窗 | T9 |
| `inChat` 的前缀匹配在位判定 | 草稿页判定 | T8 |
| `components/MigrationHint.tsx` 与外壳常驻引导条 | 删除；设置页导入入口保留 | T8 |
| `index.css` 的全局 `!important` 覆写 | 令牌层种子 | T6 |
| `Organization.tsx` 的 `KNOWN_MODELS` | 模型目录与组织授权清单的交集 | T18 |
| 模型偏好页的原生 `select`、`input[type=range]` | antd `Select`、`Slider` | T13 |
| `ModelRatioColumn`（与 `ModelRatioHover` 重复） | 合并为一个倍率单元 | T12 |
| 价格表的「分时规则」列 | 倍率悬浮卡内的折叠区 | T12 |
| 全部 `<List>`；`Alert` 的 `message`；`Space` 的 `direction` | `DataList` 或 `CardGrid`；`title`；`orientation` | T7 |
| 各页手写取数的副作用，以及账号级资源不带账号的查询键（含侧栏会话的 `["chat","sidebar"]`） | `queries/` 钩子 | T4 定约定，T8～T19 逐页迁移 |
| 未标注的静态内联 `style`（基线 86 处） | 类与令牌；只保留带标注的动态值内联样式 | T6 定规则，各任务清零 |
| 重复的 `passwordStrength`（注册、找回各一份） | `auth/passwordRule.ts` | T5 |
| 把接口返回的 `detail` 直接当主文案渲染 | 错误码到文案的映射 | T5 |

## 1. 机制总览

| 机制 | 做什么 | 取代的补丁做法 | 管住的问题 |
|---|---|---|---|
| K1 边界契约单源 | 流事件的类型与归一函数只有一份声明；主进程归一后跨 IPC，渲染层只消费扁平的归一事件；一致性测试用真实内核看守产出的帧夹具 | 两端各写一份类型，在归约器里到处判空 | P0-1，以及今后官方帧形变化 |
| K2 结构化消息模型 | 历史与流两条入口归到同一份「块」模型，官方块类型穷举映射，渲染只认块类型 | 字符串拼接，在渲染处判断类型 | P0-2、P0-3、C1、C3、C2 的呈现 |
| K3 查询层单轨 | 每个远程资源一个查询钩子，键按账号与设备分级，登录态变化清缓存，三态由同一个组件呈现 | 各页手写状态与副作用，同键多处定义 | P0-5、X4、X8 |
| K4 文案单源 | 枚举到文案、错误码到文案、日期时间格式、密码规则各只有一处；守护测试拦截规格编号与内部术语 | 逐处改文案，接口返回什么就显示什么 | B3、B6、B8、E5、O3、O4、A5 |
| K5 令牌层收口 | 状态色分文字与图标双职并在全部表面上保证对比度，危险态走组件库语义，字号圆角走阶梯，静态内联样式清零 | 全局 `!important` 覆写，就地写数值 | X1、X2、X5、X9、E1 |
| K6 基础组件收敛 | 危险动作、记录列表、卡片网格、页头各一个组件，全应用只用它 | 每页各写一套 | X3、X6、M1、M2、G2、按钮三档 |
| K7 官方组件用到底 | AntD X 的 `Think`、`ThoughtChain`、`Actions`、`Bubble.List` 自动滚动、`Conversations` 的 `styles` 与 `classNames`；antd 的 `Listy`、`Select`、`Slider` | 手写折叠与滚动、原生控件、覆写组件内部类名 | C1、C5、E1、举例 1 |
| K8 守护测试与退役门 | 把「不能再犯」写成会红的测试，并把退役清单接进全量门禁 | 按文本匹配样式的看守测试；没人调用的退役脚本 | 回归 |
| K9 验收升级 | 预览桩按真实契约产数，界面审计脚本断言实测几何与控制台告警，Electron 驱动器跑真实窗口与真实内核 | 只看截图、只跑单测 | 「未在真实环境点测」这类证据缺口 |

## 2. 合入批次与依赖

| 批 | 内容 | 任务 | 出口条件 |
|---|---|---|---|
| 1 | 口径、核实、地基 | T0～T5 | 全量门禁绿；P0-1、P0-4、P0-5 有一致性测试与状态机单测；提交 `docs/client-ui-foundation` |
| 2 | 设计系统与外壳 | T6～T9 | 全量门禁绿；预览桩亮暗截图与实测几何断言通过；提交 `feat/client-ui-shell` |
| 3 | 对话 | T10、T11 | 全量门禁绿；Electron 驱动器跑通草稿首发到回复；提交 `feat/client-ui-chat` |
| 4 | 业务页 | T12～T19 | 全量门禁绿；全路由截图审计通过；账号级资源直取计数清零；提交 `feat/client-ui-pages` |
| 5 | 收口 | T20～T23 | `make check` 绿；验证报告落盘；提交 `test/client-ui-verification`，全部完成后一次性合入 main |

依赖：T1 依赖 T0。T2、T3、T4、T5、T6 在 T1 之后彼此独立，可并行。T7 依赖 T6。T8、T9 依赖 T4、T5、T7。T10 依赖 T2、T3、T7。T11 依赖 T10。T12～T19 依赖 T4、T5、T7。T20、T21 随各批增量补齐，T22、T23 收尾。

每个任务的第一个步骤都是「回填裁定」：把 §0.2 里与本任务有关的裁定结果写回设计与需求正文，然后才动代码。

## 3. 任务

路径前缀约定：渲染层 `uwork-client/frontend/src/renderer/src/`，主进程 `uwork-client/frontend/src/main/`，共享层 `uwork-client/frontend/src/shared/`。测试路径省略 `uwork-client/frontend/` 前缀。

### 阶段 0　口径与核实（不改产品代码）

#### T0　口径回写（不受裁定影响的部分）

**Files**：`docs/design/client-ui.md`、`docs/design/client.md`、`docs/design/software-design.md`、`docs/design/glossary.md`。

**登记项（先登记再实现）**

- IPC `chat:event` 载荷改为归一事件（扁平字段，无 `raw`）；IPC `chat:send` 返回体增加 `session_id`、`agent_id`、`bind_status`，失败信息统一放顶层 `detail` 与 `code`，`body` 只放官方返回体。
- 软件设计 §8.13 中「只认 REPLY_END 收尾」一处补上挂起语义：回复挂起时没有 REPLY_END，轮次在收尾处已封账；人工确认的恢复需另立设计（指向 Q11）。

**步骤**

- [x] client-ui.md 升 v1.8，回写不依赖裁定的各节：

| 节 | 回写内容 |
|---|---|
| §1 与 §7 的两处不一致 | 以 Q13 的结果统一（阶梯表与「元信息 ≥12」） |
| §3 | 状态色分文字与图标双职；明度切换同步 `color-scheme` |
| §4 | 危险按钮与危险文字恢复语义色，对比度由令牌保证；破坏性操作统一经带确认的危险动作组件 |
| 新增「界面状态纪律」一节 | 加载、失败、空三态分开；文案单源；接口返回的说明文字不直接作为主文案 |
| §5 认证页 | 单一登录方式不渲染页签，未开放方式不展示（US-CLI-05）；「仅本次登录有效」改在应用内常驻；找回密码分两步；密码规则三处共用 |
| §10 | 删除「会话行悬停相对时间」判据；新增会话详情浮窗、内部边界一致性测试、守护测试判据 |

- [x] client.md：新增 US-CLI-87 回复内容渲染、US-CLI-88 界面状态与文案纪律、US-CLI-89 会话详情浮窗；US-CLI-83 补发送返回契约与「只补绑定」；US-CLI-52 补「登出清理界面缓存」；US-CLI-61 补「换号不显示上一账号数据」；US-CLI-16 的会话行判据改为「行内不显示时间，悬停或键盘聚焦显示会话详情浮窗」。
- [x] client.md 末尾的故事总数与优先级计数同步更新。
- [x] software-design.md：登记上述 IPC 变更与挂起语义。
- [x] glossary.md：登记「归一事件」「块模型」「会话详情」；修正「外观」条目里「账户菜单外观画廊」的陈旧表述（入口已在设置中心）。
- [x] 其余各节的回写内容随 §0.2 的裁定结果，由对应任务的第一个步骤完成。

**验证**：`make terms`、`make doc-links`。

#### T1　选型与事实核实

**产出**：结论写入 §5.2。任何一项不通过，先修订计划再进阶段 1。

- [x] XMarkdown：流式增量、表格、代码块、暗色、React 19 兼容、包体，以及与 `Bubble` 的 `contentRender` 的配合写法（Q6）。
- [x] `Conversations`：`styles.item` 同时设 `height` 与 `minHeight` 能否得到 32px 行高并压过分组内 32px 左内边距；`classNames.group` 能否作为分组标题行的样式挂钩；`Popover` 包在行内标题节点外层能否正常触发（组件没有行级包裹口）。
- [x] `Listy`：非虚拟模式下能否承接现有列表用法。
- [x] 真实内核帧看守（`backend/tests/test_official_stream_frames.py`）能否让仿真上游产出工具调用帧、思考帧与待确认帧，从而扩充夹具。
- [x] 官方历史消息样本：以真实内核帧夹具与隔离 Electron 历史渲染验证文本、思考、工具调用/结果；L1b 账号库样本导出受既有库元数据前置条件阻断，未伪称已采集，详见验证报告。
- [x] 官方块类型全集与帧字段的穷举清单：文本、思考、工具调用、工具结果、提示等各块的序列化字段（评审已指出工具帧用 `tool_call_name` 而非 `name`，工具入参是 JSON 字符串）。
- [x] `Think`、`ThoughtChain`、`Actions` 的默认行为（`Think` 默认展开、`loading` 只换图标）与本计划的呈现目标是否一致。
- [x] 三项接口事实：模型目录是否含嵌入类模型；已装能力清单是否带展示名；邀请令牌能否取回被邀邮箱。
- [x] 更新器全部返回状态（含未配置更新源时的 `silent-skip`）。
- [x] 暗轴 `--uw-bg-layout` 的设计值与令牌值不一致的来源。
- [x] Electron 驱动器（`identity-smoke.ts` 先例）能否驱动真实窗口完成一次对话。

**验证**：每项留一条可复跑的脚本或测试。

### 阶段 1　地基

#### T2　流事件契约单源与错误边界

**Files**：`shared/chat-events.ts`（新）、`main/chat-stream.ts`、`main/chat.ts`、`main/__tests__/chat-stream.test.ts`、`main/__tests__/fixtures/official-stream-frames.sse`（扩充）、`uwork-client/backend/tests/test_official_stream_frames.py`（扩充）、`pages/chatStreamReducer.ts`（过渡性修正）、`pages/__tests__/chatEventBoundary.test.ts`（新）、`components/AppErrorBoundary.tsx`（新）、`components/__tests__/AppErrorBoundary.test.tsx`（新）、`main.tsx`、`components/AppShell.tsx`、`preview/main.tsx`。

**Interfaces**

- `shared/chat-events.ts`：事件类型 `StreamEvent` 与 `normalizeStreamEvent(frame)` 只在这里声明。零 electron 依赖；主进程运行时导入，渲染层只导入类型。归一事件是官方帧顶层字段的浅拷贝，**不带 `raw`**；`type` 为 `CUSTOM` 时折叠成 `CUSTOM:<name>`；工具帧取官方字段名 `tool_call_id`、`tool_call_name`、`state`。缺字段在这里取缺省，边界以内不再判空。
- `chat:event` 载荷 `{ sessionKey, event }` 由 `chat-stream.ts` 的纯函数构造信封，`chat.ts` 只负责发送。
- 错误边界两级：根级给兜底页（说明、「重新载入界面」、「返回新会话」）；主卡级保证对话页出错时外壳与侧栏仍可用。

**步骤**

- [x] 回填裁定：无。
- [x] 扩充既有真实内核帧看守：仿真上游产出工具调用帧等，夹具同步扩充；校验改为「用官方事件模型校验后再序列化，须与夹具逐帧相等」（只做校验抓不到虚构字段）。
- [x] 内部边界一致性测试先红：渲染层测试导入 `shared/chat-events.ts`，把夹具逐帧归一后喂给归约器，断言不抛错；另加类型级断言，主进程发送类型与渲染层消费类型是同一声明。实现共享模块后转绿。
- [x] 主进程测试先红：对夹具逐帧断言信封载荷是扁平字段且不含 `raw`。接线后转绿。
- [x] 归约器过渡性修正：只改读字段的方式，不做防御性判空；块模型在 T10 落地，本任务的一致性测试只断言能存活到 T10 的不变量。
- [x] 错误边界测试先红后绿。
- [x] 预览桩改用共享归一函数产帧。

**验证**：`pnpm exec vitest run src/main/__tests__/chat-stream.test.ts src/renderer/src/pages/__tests__/chatEventBoundary.test.ts src/renderer/src/components/__tests__/AppErrorBoundary.test.tsx`；`uv run pytest tests/test_official_stream_frames.py`。

#### T3　草稿发送状态机

**Files**：`main/chat.ts`、`main/draft-session.ts`、`main/__tests__/chat-send.test.ts`（新）、`preload/index.ts`、`api.ts`、`pages/chat/useDraftSend.ts`（新）、`pages/chat/__tests__/useDraftSend.test.ts`（新）、`pages/__tests__/Chat.test.tsx`。

**Interfaces**

- `chat:send` 返回 `{ status, session_id?, agent_id?, bind_status?, code?, detail?, body }`。草稿路径下只要会话已创建就带回 `session_id` 与 `agent_id`。
- 只补绑定：主进程记录绑定未成功的会话；同一会话再次发送时先补绑定再开轮。现有实现只在首次创建时绑定一次，重试不会补绑。
- 渲染层状态机 `idle`、`creating`、`active`、`create_failed`、`create_unknown`。`create_failed` 保留消息、空间、模型与 draftId 并给「重试」；`create_unknown` 提示刷新列表，不自动重发。进入 `active` 前不清空输入框。

**步骤**

- [x] 回填裁定：无。
- [x] 主进程测试先红：草稿发送返回体带会话标识；绑定失败后重试能补绑并发出消息。实现后转绿。
- [x] 状态机单测先红：成功、创建失败、结果未知、绑定失败四条路径。实现后转绿。
- [x] 组件测试先红：首发成功后切到会话页（夹具取官方派发响应形态，不含 `agent_id`）；失败后输入框内容仍在且有重试。接线后转绿。
- [x] 发送成功后使侧栏查询失效。

**验证**：`pnpm exec vitest run src/main/__tests__/chat-send.test.ts src/renderer/src/pages/chat/__tests__/useDraftSend.test.ts src/renderer/src/pages/__tests__/Chat.test.tsx`。真实链路证据在 T22。

#### T4　查询层约定、缓存生命周期与三态组件

本任务只落机制与守护；各页面的取数迁移随对应页面任务完成（T8～T19）。

**Files**：`queries/`（新：`keys.ts`、`core.ts`、`billing.ts`、`capabilities.ts`、`experts.ts`、`kb.ts`、`workspace.ts`、`settings.ts`、`updater.ts`、`migration.ts`、`identity.ts`）、`queries/__tests__/cacheLifecycle.test.tsx`（新）、`queries/__tests__/QueryState.test.tsx`（新）、`components/QueryState.tsx`（新）、`main.tsx`、`__guard__/queryGuard.test.ts`（新）。

**Interfaces**

- 键分三级。账号级（换号必须清）：侧栏会话、余额、订阅、流水、订单轮询、组织、空间、文件夹、记忆、已装能力、已装专家、知识库、模型偏好。设备级（登出保留）：上次账号邮箱、数据根、外观、迁移引导、更新器状态。公共：套餐、定价、登录配置、市场。
- 钩子不按登录态设 `enabled`，登录态由路由守卫保证（现有组件测试不设登录态，不能整批转红）。
- 登录、登出、换号时先 `cancelQueries` 再 `removeQueries`。
- `QueryState` 入参 `query`、`empty?(data)`、`children(data)`，统一呈现加载、失败（带原因与「重试」）、空、有数据四态。

**步骤**

- [x] 回填裁定：无。
- [x] 缓存生命周期测试先红：登出后读不到账号级缓存，设备级缓存仍在。接入登录态订阅后转绿。
- [x] 三态组件测试先红：查询失败时呈现失败与重试，而不是空态。实现后转绿。
- [x] 落地全部钩子；`billingUsage.ts`、`pricing.ts` 的取数并入。
- [x] 守护测试：生产源码里账号级资源直接 `useQuery` 的计数建立基线，只许下降，批 4 结束时为 0。

**验证**：`pnpm exec vitest run src/renderer/src/queries src/renderer/src/__guard__/queryGuard.test.ts`。

#### T5　文案、错误文案与格式单源

**Files**：`copy/labels.ts`（新）、`copy/errors.ts`（新）、`format/datetime.ts`（新，并入 `relativeTime.ts`）、`auth/passwordRule.ts`（新）、`api.ts`（`detailOf` 改为经映射）、`__guard__/copyGuard.test.ts`（新）、`copy/__tests__/labels.test.ts`（新）、`copy/__tests__/errors.test.ts`（新）、`auth/__tests__/passwordRule.test.ts`（新）。各页面的文案替换随对应页面任务完成。

**Interfaces**

- `labels.ts`：枚举到文案的唯一映射——批次来源（含 `purchase`）、订阅状态、组织角色与状态、流水类型与来源、能力来源、知识库状态、专家状态。未知值回落为「其他」，不原样输出代码。
- `errors.ts`：错误码到文案的映射。`describeError(result)` 先按错误码取文案；没有已登记错误码时给通用文案，并把接口返回的说明收进可展开的「技术详情」。接口返回的说明不再作为主文案直接渲染（内核与云端的说明里带有规格编号和端点路径）。
- `datetime.ts`：`formatDateTime`（本地时区）、`formatDate`、`relativeTime`。
- `passwordRule.ts`：密码规则与提示文案一处定义，注册、找回、邀请注册共用。
- 文案守护的扫描对象：渲染层生产源码（非测试）里的 JSX 文本与字符串字面量。禁止出现规格编号、裁定编号、「阶段 N」、「MVP」，以及内部术语清单（整体回滚、轮询、已派生、重走管线、验签、预检、网关）。`copy/` 自身与注释不在扫描面。
- 同一功能统一用故事正名「导入旧能力」：路由标签、设置项下的页面标题、按钮、引导条、迁移报告里的徽标文案全部对齐；设置分组项仍叫「数据与迁移」。

**步骤**

- [x] 回填裁定：无。
- [x] 守护测试先红：现有界面文案命中禁用表达，以及存在直接渲染接口说明的调用点。建立基线，只许下降，批 4 结束时为 0。
- [x] 映射单测：每个已知枚举值都有文案；每个已登记错误码都有文案；两者对未知值都回落。
- [x] 密码规则单测：三处表单对同一输入给出同一结论。

**验证**：`pnpm exec vitest run src/renderer/src/__guard__/copyGuard.test.ts src/renderer/src/copy src/renderer/src/auth`。

### 阶段 2　设计系统与外壳

#### T6　令牌与主题收口

**Files**：`theme/tokens.css`、`theme.ts`、`theme/solids.ts`、`index.css`、`theme/recipes.css`、`components/shell.css`、`pages/chat.css`、`theme/__tests__/contrastMatrix.test.ts`（新）、`theme/__tests__/typeLadder.test.ts`（新）、`__guard__/styleGuard.test.ts`（新）。

**令牌变更**

| 令牌 | 亮 | 暗 | 对比度（亮：状态底、卡片、画布；暗：状态底叠在浮层、卡片、画布上） |
|---|---|---|---|
| `--uw-status-success-text` | `#137540` | `#4ade80` | 亮 5.25、5.33、5.06；暗 5.08、5.75、6.56 |
| `--uw-status-warning-text` | `#8f5d00` | `#fbbf24` | 亮 5.21、5.20、4.94；暗 5.22、5.98、6.81 |
| `--uw-status-error-text` | `#b3261e` | `#fca5a5` | 亮 5.77、6.04、5.74；暗 5.10、5.83、6.55 |
| `--uw-status-info-text` | `#1b5f7d` | `#60c5fa` | 亮 6.44、6.52、6.19；暗 4.77、5.38、6.13 |
| `--uw-accent-gold-text` | `#7a5600` | `#e5b21e` | 亮 6.05、6.15、5.84；暗 4.73、5.35、6.09 |

- 状态色分双职：上表为文字专用；原 `-icon` 系列只用于图标与装饰。
- 字号阶梯按 Q13；圆角只取 6、10、14、16、999。
- antd 种子：`colorError`、`colorSuccess`、`colorWarning`、`colorInfo` 取上表实色。按钮三档 36、32、24 对应页面、卡片、行内：`controlHeightLG`、`controlHeightSM` 是映射令牌，需在主题里显式覆盖。
- 明度切换时同步设置根元素的 `color-scheme`。
- 滚动条不可见但保留滚动；主卡间隙 4px。
- 内联样式规则：静态样式一律进类与令牌；只有按数据计算的动态值才允许内联，并须带 `style-dynamic` 标注与原因。认证页品牌面与认证大控件按 D-8 不动，不在阶梯守护的扫描面内。

**步骤**

- [x] 回填 Q13 到 client-ui.md §1 与 §7。
- [x] 对比度矩阵测试先红：全部文字色乘对应底色，覆盖画布、卡片、浮层三种表面，亮暗两轴都不低于 4.5。调值后转绿。
- [x] 样式阶梯守护先红：样式表与内联样式里出现阶梯外的字号或圆角即红；未标注的内联 `style` 计数建立基线 86。改完后转绿。
- [x] 删除 `index.css` 的全局 `!important` 覆写，危险按钮、危险文字、标签恢复组件库语义。
- [x] 头像与对话助手头像改实色；滚动条、主卡间隙落实。
- [x] 删除 §0.6 列出的死样式与无引用令牌。
- [x] 暗轴 `--uw-bg-layout`：按 T1 核实的来源，以设计为准修正令牌；若设计值有误，先回写设计再改令牌。

**验证**：`pnpm exec vitest run src/renderer/src/theme src/renderer/src/__guard__/styleGuard.test.ts`；预览桩亮暗截图。

#### T7　基础组件与弃用迁移

**Files**：`components/ui/`（新：`DangerButton.tsx`、`DataList.tsx`、`DataRow.tsx`、`CardGrid.tsx`、`PageHeader.tsx`、`DetailDrawer.tsx`，及 `__tests__/` 下对应测试）；全部使用处（页面内的具体迁移随对应页面任务完成）。

**Interfaces**

- `DangerButton` 入参 `confirmTitle`、`confirmDescription`、`okText`、`onConfirm`、`type`（default、link、primary）、`size`、`block`、`disabled`，内置二次确认。全应用的危险动作只经它。
- `DataList` 基于 antd `Listy`（非虚拟模式），入参 `items`、`rowKey`、`render`、`loading`、`empty`；`DataRow` 有 `leading`、`title`、`description`、`actions` 四个槽位。记录型列表走它。
- `CardGrid` 入参 `minItemWidth`，卡片等高。现有 4 处网格型列表走它。
- `PageHeader` 入参 `title`、`sub`、`actions`，兼作拖拽区。
- 弃用迁移：`Alert` 的 `message` 改 `title`；`Space` 的 `direction` 改 `orientation`；`<List>` 按用途分别改 `DataList` 或 `CardGrid`。

**步骤**

- [x] 回填裁定：无。
- [x] 组件单测：`DangerButton` 未确认不触发回调；`DataList` 的加载、空、有数据三态；`CardGrid` 等高。
- [x] 外壳与外壳级组件内的弃用写法迁完（页面内的随各页任务）。

**验证**：`pnpm exec vitest run src/renderer/src/components/ui`。

#### T8　外壳骨架

**Files**：`components/AppShell.tsx`、`components/AccountMenu.tsx`、`components/MigrationHint.tsx`、`pages/NotFound.tsx`、`App.tsx`、`routes.ts`、`components/shell.css`、`components/__tests__/AppShell.test.tsx`、`components/__tests__/MigrationHint.test.tsx`、`pages/__tests__/NotFound.test.tsx`（新）。

**变更**

- 「新会话」在位判定只认草稿页（`/` 与 `/chat`）。
- 折叠钮改侧栏图标按钮；分组折叠用列表组件自带的箭头。
- 账户菜单头块里的数据根路径可截断并可复制；其余按 Q15。
- 删除全页迁移引导条；常驻入口只保留在设置的「数据与迁移」页。
- 404 页与「登录状态无法恢复」页改用含 48px 拖拽区的独立框架，不用组件库默认插画。
- 外壳内的取数（组织信息、数据根、迁移引导）迁到 `queries/`；引导条与路由标签文案经 `copy/`。

**步骤**

- [x] 回填 Q14、Q15 到 client-ui.md §2 与 US-CLI-48。
- [x] 测试先红：打开已有会话时「新会话」不在位；首页与草稿页在位。
- [x] 测试先红：任何路由都不渲染全页迁移引导条，设置页仍保留导入入口。
- [x] 测试先红：404 与恢复失败页存在拖拽区。
- [x] 实现后转绿。

**验证**：`pnpm exec vitest run src/renderer/src/components/__tests__/AppShell.test.tsx src/renderer/src/components/__tests__/MigrationHint.test.tsx src/renderer/src/pages/__tests__/NotFound.test.tsx`。

#### T9　会话列表

**Files**：`components/SessionTree.tsx`、`components/SessionDetails.tsx`（新）、`components/sessionStatus.ts`（新）、`components/shell.css`、`components/WorkspacePicker.tsx`、`components/__tests__/SessionList.test.tsx`、`components/__tests__/SessionDetails.test.tsx`（新）、`components/__tests__/WorkspacePicker.test.tsx`；删除 `components/__tests__/sessionListStyle.test.ts`。

**Interfaces**

- 行几何经 `Conversations` 的 `styles.item` 以行内样式设定：同时设 `height` 与 `minHeight` 为 32，`paddingInlineStart` 为 12。
- 分组标题行没有官方样式口：经 `classNames.group` 挂一个自有类名，在 `shell.css` 里只在这一处写它的后代选择器，并在 T21 用实测断言钉住。
- 行内容只有标题与行尾状态点。没有可迁移目标时不传 `menu`，组件即不渲染菜单钮。
- `SessionDetails` 基于 antd `Popover`，包在行内标题节点外层，悬停与键盘聚焦触发，字段按 Q2。
- 空态：两个分组各自为空时整组不渲染；列表顶部一行提示。
- 工作空间弹层只列自定义空间。行内菜单保留现有就地展开的实现（前序实测嵌套下拉会被外层弹层当作外部点击关闭），在代码注释里写明原因。
- 侧栏会话查询迁为账号级钩子。

**步骤**

- [x] 回填 Q2、Q3 到 client-ui.md §2 与 US-CLI-16。
- [x] 测试先红：行内不含时间文字；悬停与聚焦时出现会话详情浮窗且字段齐全。
- [x] 测试先红：没有自定义空间时行内没有菜单钮；空分组不渲染。
- [x] 测试先红：工作空间弹层不含按会话的默认空间。
- [x] 测试先红：侧栏会话查询键带账号标识。
- [x] 实现后转绿；实测几何断言在 T21。

**验证**：`pnpm exec vitest run src/renderer/src/components/__tests__/SessionList.test.tsx src/renderer/src/components/__tests__/SessionDetails.test.tsx src/renderer/src/components/__tests__/WorkspacePicker.test.tsx`。

### 阶段 3　对话

#### T10　消息模型与渲染

**Files**：`pages/chat/`（新目录：`model.ts`、`fromHistory.ts`、`reduce.ts`、`blocks/`下的文本、思考、工具、提示四个块组件，`ChatView.tsx`）；`pages/Chat.tsx`（本任务先接入块模型，T11 再迁为 `pages/chat/ChatPage.tsx`）；删除 `pages/chatStreamReducer.ts`、`pages/__tests__/chatStreamReducer.test.ts`、`components/CreditGuard.tsx`、`components/RetrievalFailureNotice.tsx` 及其测试；新增 `pages/chat/__tests__/fromHistory.test.ts`、`reduce.test.ts`、`blockMapping.test.ts`、`ChatView.test.tsx`、`fixtures/history-sample.json`。

**Interfaces**

- 块模型：`TextBlock{ markdown }`、`ThinkingBlock{ text, done }`、`ToolBlock{ call: { id, name, input }, result?, state }`、`NoticeBlock{ level, text, actions? }`；`ChatItem{ key, role, blocks }`。
- 两个适配器把数据归到同一模型：`fromHistory(messages)` 处理官方历史消息，`reduce(state, event)` 处理归一流事件。官方内容块类型穷举映射，映射函数对未覆盖的分支做编译期穷尽检查；新块类型出现时降为「暂不支持的内容」提示块，绝不原样输出 JSON。
- 渲染：文本走 `Bubble` 加 `contentRender` 加 XMarkdown；思考走 `Think`；工具走 `ThoughtChain`；提示走系统气泡加动作；助手消息尾部走 `Actions` 提供复制。具体默认行为以 T1 核实为准。
- 提示块的动作只接已有接口：「去充值」跳用量页签；「继续此任务」以新轮重发上一条用户消息。检索失败只展示原因，不提供重试。
- 暂停态如实呈现（Q11）：流里出现待确认帧、或历史里带待确认状态的工具调用块时，显示一条说明（本会话在等待工具确认，确认能力尚未开放）并保留停止入口；重开会话后同样可见。
- 轮次尾部改为「消耗明细」链接，进用量页签；不再显示「结算中」（Q12）。

**步骤**

- [x] 回填 D3：US-CLI-87 回复内容渲染的判据定稿。
- [x] 穷举测试先红：映射函数覆盖 T1 列出的全部官方块类型；缺任一分支时编译失败。
- [x] 适配器测试先红：用真实历史样本驱动 `fromHistory`，文本、思考、工具三类块被正确拆出，且输出不含 JSON 原文。
- [x] 适配器测试先红：用帧夹具驱动 `reduce`，同一回复的历史形态与流式形态产出相同的块序列。
- [x] 测试先红：待确认帧与挂起会话的历史都产出暂停态说明块。
- [x] 测试先红：尾部是「消耗明细」链接，不含「结算中」。
- [x] 渲染冒烟测试（jsdom）：四种块都能渲染且不报错。Markdown 的真实渲染证据由 T21 的截图提供。
- [x] 接入对话页，删除被替代的文件。

**验证**：`pnpm exec vitest run src/renderer/src/pages/chat`。

#### T11　对话页骨架与输入区

**Files**：`pages/chat/ChatPage.tsx`（新，迁入并删除 `pages/Chat.tsx`）、`components/ChatComposer.tsx`、`components/chat-composer.css`、`components/ModelPicker.tsx`、`pages/chat.css`、`pages/chat/__tests__/ChatPage.test.tsx`（新）、`components/__tests__/ChatComposer.test.tsx`、`components/__tests__/ModelPicker.test.tsx`。

**变更**

- 标题栏显示会话标题、模型、所属空间与状态；标题取侧栏数据，自动命名前回落为「新会话」。
- 滚动跟随改用 `Bubble.List` 的 `autoScroll`，删除手写的强制滚到底。jsdom 没有布局且观察器是空桩，这条断言落在 T21。
- 输入区按设计 §5：占位文案不带「Enter 发送」；发送与停止是同一尺寸的图标钮；模型选择器为 pill，只显示模型名，有定价数据时才出现倍率悬浮卡，定价不可达时卡片顶部一行说明；无可用模型时常驻一行内联提示。
- 新会话页按 Q8：问候在上，输入卡居中，预置问题在下；首轮发送后输入卡落到底部。
- 模型切换与发送失败的提示统一走提示块（N1）。

**步骤**

- [x] 回填 Q8 到 client-ui.md §5。
- [x] 测试先红：标题栏显示会话标题、模型与空间。
- [x] 测试先红：占位文案不含「Enter 发送」；无可用模型时常驻内联提示；定价缺失时选择器不出现「未知」。
- [x] 测试先红：警告级提示与普通提示呈现不同。
- [x] 实现后转绿。

**验证**：`pnpm exec vitest run src/renderer/src/pages/chat src/renderer/src/components/__tests__/ChatComposer.test.tsx src/renderer/src/components/__tests__/ModelPicker.test.tsx`。

### 阶段 4　业务页

#### T12　计费与用量

**Files**：`pages/billing/`（新目录：`BillingPage.tsx`、`UsageTab.tsx`、`PlansTab.tsx`，迁入并删除 `pages/Billing.tsx`）、`components/MySubscriptionCard.tsx`、`PlansSection.tsx`、`LedgerTable.tsx`、`PricingTable.tsx`、`PricingCalculator.tsx`、`PlanPurchaseFlow.tsx`、`PaymentQrModal.tsx`、`UsagePopover.tsx`、`ModelRatioHover.tsx`（并入并删除 `ModelRatioColumn.tsx`）、`pages/billing.css`、对应测试（`pages/__tests__/Billing.test.tsx`，`components/__tests__/` 下的 `LedgerTable`、`MySubscription`、`PlansSection`、`PlansPurchase`、`UsagePopover`、`ModelRatio`）。

**Interfaces**

- 路由不变，视图状态写地址参数 `?tab=usage|plans`，默认 `usage`；游客只见「套餐」与登录引导卡。
- 用量页签：按用户 2026-11-26 参考图采用「额度资源卡（订阅额度/资源包/更多 Credits）→ 消耗趋势（活跃、时间范围、模型/云资源维度）→ Credits 记录（日期范围、已使用/已获得、明细表、分页）」。趋势与模型维度仅在真实聚合接口可用时渲染；明细分页取接口页码与每页条数，列包含时间（本地时区）、类型、积分、说明，精度只在估算时以标签显示。
- 套餐页签：我的套餐（状态文案化、自动续费、退订）、套餐卡（按订阅状态呈「当前套餐」「升级」「购买」，有空态）、购买须知、价格表（不加分时列）、精算器。
- 「我的用量」浮窗：名称不变；数值与页面同取整口径；两个入口分别进两个页签。
- 容器放宽到 1080。

**步骤**

- [x] 回填 Q1 与用量参考图到 client-ui.md §5 与 US-CLI-43、44、73 的界面要点。
- [x] 测试先红：游客不显示余额卡，只见套餐与登录引导。
- [x] 测试先红：明细翻页能取到第二页。
- [x] 测试先红：当前订阅对应的套餐卡显示「当前套餐」且不可重复购买；没有在售套餐时显示空态。
- [x] 测试先红：浮窗与页面对同一余额显示同一个数。
- [x] 测试先红：价格表没有分时列；批次来源不出现英文代码；订阅状态不出现英文枚举。
- [x] 实现后转绿；本页取数迁到 `queries/billing.ts`。

**验证**：`pnpm exec vitest run src/renderer/src/pages/__tests__/Billing.test.tsx src/renderer/src/components/__tests__/LedgerTable.test.tsx src/renderer/src/components/__tests__/MySubscription.test.tsx src/renderer/src/components/__tests__/PlansSection.test.tsx src/renderer/src/components/__tests__/PlansPurchase.test.tsx src/renderer/src/components/__tests__/UsagePopover.test.tsx src/renderer/src/components/__tests__/ModelRatio.test.tsx`。

#### T13　模型偏好页

**Files**：`pages/settings/ModelsPreferencesPage.tsx`、`pages/__tests__/Settings.test.tsx`、`pages/__tests__/ModelPreferences.test.tsx`（新）。

**变更**

- 按 Q9 重做：单张表展示当前生效值；默认档以灰字标在控件旁；逐行恢复默认；预设按钮；底部保存条带未保存计数。
- 控件全部用 antd `Select` 与 `Slider`；倍率只留一列；去掉重复标题；控件旁补成本影响提示（N7）。
- 基线值按模型是否支持思考取值，默认状态下不再误报「非法组合」。
- 取数迁到 `queries/settings.ts`，加载与失败经 `QueryState`。

**步骤**

- [x] 回填 Q9 到 client-ui.md §5 与 US-CLI-22、23 的界面要点。
- [x] 测试先红：默认状态下不出现「非法组合」提示。
- [x] 测试先红：只有一列倍率；页面只有一个标题。
- [x] 测试先红：暗色下页面没有原生控件。
- [x] 测试先红：改动后保存条出现未保存计数；恢复默认后消失。
- [x] 实现后转绿。

**验证**：`pnpm exec vitest run src/renderer/src/pages/__tests__/Settings.test.tsx src/renderer/src/pages/__tests__/ModelPreferences.test.tsx`。

#### T14　工作空间与记忆页

**Files**：`pages/settings/WorkspacesPage.tsx`、`FolderPanel.tsx`、`MemoryPage.tsx`、`MemoryPanel.tsx`、`pages/__tests__/WorkspacesPage.test.tsx`、`pages/__tests__/MemoryPage.test.tsx`。

**变更**

- 工作空间页：直接进入时选中第一项；有未保存改动时切换空间先提示；保存按钮按脏状态启用；归档移入独立的危险区。
- 列出按会话的默认空间，提供改名、绑定文件夹、转为普通空间、归档（US-CLI-16）；新增「新建工作空间」入口，复用现有弹窗。
- 文件夹面板：文案经映射去掉规格编号；选完文件夹后的路径不再残留在按钮下方，改为文件夹列表里的一行。
- 记忆页：条目可展开全文并可复制；显示更新时间（N2）。
- 两页取数迁到 `queries/workspace.ts`。

**步骤**

- [x] 回填裁定：无（工作空间页含默认空间是 US-CLI-16 既有判据）。
- [x] 测试先红：直接进入工作空间页时已有选中项；有改动时切换空间出现提示。
- [x] 测试先红：默认空间可改名、绑定文件夹、转为普通空间、归档，没有删除入口。
- [x] 测试先红：选完文件夹后按钮下方没有残留路径。
- [x] 测试先红：记忆条目可展开看到全文。
- [x] 实现后转绿。

**验证**：`pnpm exec vitest run src/renderer/src/pages/__tests__/WorkspacesPage.test.tsx src/renderer/src/pages/__tests__/MemoryPage.test.tsx`。

#### T15　关于页、数据页与设置容器

**Files**：`pages/settings/AboutPage.tsx`、`DataPage.tsx`、`pages/Settings.tsx`、`pages/settings.css`、`pages/__tests__/AboutUpdate.test.tsx`、`pages/__tests__/DataPage.test.tsx`（新）。

**变更**

- 关于页：卡片形制；检查更新的全部返回状态各有界面（检查中、已是最新、有新版本、失败，以及未配置更新源）；下载有「下载中」与结果态（就绪或被拒及原因）。
- 数据与迁移页：卡片标题与页标题不再重复，说明导入范围，按钮进导入向导。
- 容器宽度：按设计 §5 全部设置页统一窄容器；模型偏好页的表格在卡片内横向滚动。

**步骤**

- [x] 回填裁定：无（窄容器是设计既有口径）。
- [x] 测试先红：检查更新的每种返回状态都有对应界面。
- [x] 测试先红：下载有进行中与两种结果态。
- [x] 测试先红：全部设置页使用同一种容器。
- [x] 实现后转绿。

**验证**：`pnpm exec vitest run src/renderer/src/pages/__tests__/AboutUpdate.test.tsx src/renderer/src/pages/__tests__/DataPage.test.tsx src/renderer/src/pages/__tests__/Settings.test.tsx`。

#### T16　能力市场与专家

**Files**：`pages/Capabilities.tsx`、`pages/Experts.tsx`、`pages/capabilities.css`、`pages/experts.css`、`src/renderer/src/__tests__/Capabilities.test.tsx`、`src/renderer/src/__tests__/Experts.test.tsx`。

**变更**

- 能力卡标题不再被「已安装」徽标遮盖；已安装状态改为文字标签；网格改 `CardGrid`。
- 已安装卡片用展示名作标题（清单无展示名时与市场列表按标识合并）；卸载与版本号分行；卸载经 `DangerButton`。
- 新增详情抽屉：完整摘要、版本、来源。
- 新增搜索框，按名称、摘要、发布者在已取回的列表内过滤。
- 安装状态按卡片各自维护。
- 专家页：失败态经 `QueryState` 呈现；卡片有详情弹窗；「缺授权」徽标补说明（Q5 移交期间如实表述）；「检查定义更新」有进行中与结果态（N3）。
- 两页取数迁到 `queries/capabilities.ts`、`queries/experts.ts`。

**步骤**

- [x] 回填裁定：无。
- [x] 测试先红：已装清单读取失败时显示失败与重试，而不是「暂无」。
- [x] 测试先红：已安装卡片标题不是原始标识。
- [x] 测试先红：卸载先出确认。
- [x] 测试先红：搜索能按名称与发布者过滤。
- [x] 测试先红：一张卡安装时其余卡的安装钮仍可用。
- [x] 实现后转绿。

**验证**：`pnpm exec vitest run src/renderer/src/__tests__/Capabilities.test.tsx src/renderer/src/__tests__/Experts.test.tsx`。

#### T17　知识库页（界面层）

**Files**：`pages/Knowledge.tsx`、`pages/__tests__/Knowledge.test.tsx`。

**变更**

- 库列表不再显示内部集合名；描述改为文档数、嵌入模型与状态。
- 文档管理从弹窗改为抽屉：文档列表、状态、失败原因、分块数。
- 导入标明支持的格式；支持拖入文件（N4）。
- 重建索引先确认，并说明会产生嵌入费用；检查返回结果。
- 建库弹窗的嵌入模型：以 T1 核实为准。目录里有嵌入类模型就用启用的下拉；没有就改为只读说明，不用禁用的下拉。
- 页内说明导入在真实环境尚不可用的事实（Q4 移交期间如实表述）。
- 取数迁到 `queries/kb.ts`。

**步骤**

- [x] 回填 Q4 到 client-ui.md §5 与 US-CLI-75 的界面要点。
- [x] 测试先红：重建索引先出确认。
- [x] 测试先红：列表不出现内部集合名。
- [x] 测试先红：建库弹窗没有禁用的下拉。
- [x] 实现后转绿。

**验证**：`pnpm exec vitest run src/renderer/src/pages/__tests__/Knowledge.test.tsx`。

#### T18　组织页

**Files**：`pages/Organization.tsx`、`pages/__tests__/OrganizationAudit.test.tsx`。

**变更**

- 授权模型取模型目录与组织授权清单的交集，删除写死的占位模型名。
- 角色、状态经映射；去掉内部版本号。
- 退出组织经 `DangerButton`。
- 文案经映射去掉内部实现与路线图表述；未加入组织的状态给出可执行的说明；加载中有骨架屏。
- 取数迁到 `queries/identity.ts`。

**步骤**

- [x] 回填裁定：无。
- [x] 测试先红：授权模型区不含写死的占位名。
- [x] 测试先红：退出组织先出确认。
- [x] 测试先红：界面不出现英文枚举与路线图文案。
- [x] 实现后转绿。

**验证**：`pnpm exec vitest run src/renderer/src/pages/__tests__/OrganizationAudit.test.tsx`。

#### T19　认证页

**Files**：`pages/Login.tsx`、`Register.tsx`、`Forgot.tsx`、`InvitedRegister.tsx`、`authStore.ts`、`components/AppShell.tsx`、`pages/__tests__/LoginMemory.test.tsx`、`pages/__tests__/InvitedRegisterRestore.test.tsx`、`pages/__tests__/AuthForms.test.tsx`（新）。品牌面文案的改动以 Q7 为前提；品牌面的布局与样式按 D-8 不动。

**变更**

- 只有一种登录方式时不渲染页签；未开放的方式不展示（US-CLI-05）。
- 「仅本次登录有效」：登录态模型带上会话持久化方式，在应用内账户区常驻提示。
- 注册页不再回填上一个账号的邮箱；「获取验证码」有进行中与已发送反馈。
- 找回密码分两步：先发邮件，再输入重置码与新密码；重置成功有提示。
- 邀请注册：错误文案经映射；密码规则共用；已登录接受邀请失败时有提示（N5）。
- 登录配置加载失败有重试；登录与注册请求加异常处理（N6）。
- 取数迁到 `queries/identity.ts`。

**步骤**

- [x] 回填 Q7、Q10 到 client-ui.md §5 与 US-CLI-01、02、03、04。
- [x] 测试先红：单一登录方式时不渲染页签，也不出现「暂未开放」提示。
- [x] 测试先红：仅本次登录有效时应用内出现常驻提示。
- [x] 测试先红：找回密码发送后才出现第二步，同屏只有一个主按钮。
- [x] 测试先红：注册页不回填邮箱；获取验证码后有反馈。
- [x] 测试先红：登录请求异常时按钮恢复可用并提示。
- [x] 实现后转绿。

**验证**：`pnpm exec vitest run src/renderer/src/pages/__tests__/LoginMemory.test.tsx src/renderer/src/pages/__tests__/InvitedRegisterRestore.test.tsx src/renderer/src/pages/__tests__/AuthForms.test.tsx`。

### 阶段 5　收口

#### T20　守护测试与退役门

**Files**：`__guard__/`（`componentGuard.test.ts` 新；`copyGuard`、`styleGuard`、`queryGuard` 已在前序任务建立）、`scripts/client-retirement-check.mjs`、`Makefile`。

**Interfaces（会红的规则）**

- 危险动作只经 `DangerButton`：生产源码里不得给 `Button` 直接写 `danger`。
- 组件用法：`Alert` 不得用 `message`；`Space` 不得用 `direction`；不得使用 `<List`；模型偏好页不得出现原生 `select` 与 `input[type=range]`。
- 账号级资源不得绕开 `queries/` 取数；接口说明不得直接作为主文案渲染；未标注的内联 `style` 为 0。
- 样式：组件层不得有色值字面量、阶梯外的字号与圆角、`!important`。
- 退役清单并入 `scripts/client-retirement-check.mjs`，§0.6 的每一项加一条禁止模式；原有「旧事件字段」规则从只对一个文件生效改为对全部生产文件生效。
- 退役脚本接入全量门禁：新增 `make client-retirement` 目标，并列入 `guardrails` 与 `check`。

**步骤**

- [x] 每条规则先写红样本验证会红，再删除红样本。
- [x] 退役清单补齐；`make client-retirement` 通过。

**验证**：`pnpm exec vitest run src/renderer/src/__guard__`、`make guardrails`。

#### T21　预览桩与界面审计

**Files**：`preview/main.tsx`、`scripts/dom-audit.js`、`Makefile`。

**变更**

- 预览桩：按共享归一函数产帧；补齐偏好、折叠、登录态开关；种子数据贴近真实（带状态与长标题的会话、多页流水、带分时的定价、摘要较长的市场项、带额度的组织）。
- 界面审计：路由清单与 `routes.ts` 对账；覆盖悬停、聚焦、浮层、弹窗等状态；新增实测断言——会话行左内边距 12、行高 32、标题与导航图标同线、按钮三档高度、滚动跟随（上翻时不被拽回）；对比度检查覆盖标签与全部文本节点；控制台弃用告警即失败。
- 新增 `make client-ui-audit`：一条命令拉起预览桩、无头浏览器与审计脚本。

**步骤**

- [x] 审计脚本先红：对当前基线跑出会话行缩进与行高两项失败。
- [x] T9 完成后转绿；其余断言随对应任务转绿。

**验证**：`make client-ui-audit`。

#### T22　真实环境验收

**Files**：`main/identity-smoke.ts` 及其驱动脚本的扩展、`uwork-client/frontend/package.json` 的 `smoke:*` 脚本、`uwork-client/backend/tests/test_official_stream_frames.py`（扩充仿真上游）。

**前置条件**

- 既有账号库缺工作空间元数据列，上一轮的七步真实走查因此未执行。开工前须由用户确认已备份并重建账号库；未确认不启动真实验收。本任务承接那七步。

**范围**

- Electron 驱动器跑真实窗口与真实内核：登录、草稿首发、切到会话页、回复渲染、含工具调用帧的一轮不白屏、打断、模型切换、登出后换号不串数据。
- 工具调用帧由扩充后的仿真上游在真实内核里产出，不注入手写夹具。仿真上游产不出的场景如实记为未验证。
- 人工走查（亮、暗两套）：全部路由与关键浮层，截图归档。

**步骤**

- [x] 驱动器脚本先红（对基线）：草稿首发后未切到会话页。
- [x] T3 完成后转绿；隔离账号运行时已覆盖草稿首发、切会话页、工具帧与最终文本渲染，证据为 `pnpm smoke:chat` 与归档截图。
- [x] 人工走查记录留痕：21 条路由亮暗预览审计通过；既有账号库登录/打断/切模型/换号链与 Windows 端仍按前置条件阻断，不在本轮声明完成。

**验证**：`pnpm smoke:kernel`、新增的聊天冒烟脚本、走查截图。

#### T23　验证报告与收口

- [x] `docs/reports/verify-client-ui-systematic-remediation-2026-11.md`：逐项核对 §0.3 的收口证据，明确哪些有真实窗口证据、哪些只有预览桩或单测证据。
- [x] `docs/README.md` 登记本计划与验证报告。
- [x] 本计划全部复选框收口；`make check` 绿。

## 4. 风险与应对

| # | 风险 | 应对 |
|---|---|---|
| R1 | XMarkdown 在 jsdom 下无法完整渲染，或与气泡组件配合不顺 | 单测只做冒烟；T1 先核实配合写法，不通则换 Q6 的备选 |
| R2 | 真实内核帧看守扩不出工具调用、待确认帧 | 如实记录；能产出的帧先入夹具，产不出的场景在 T22 标为未验证，不手写夹具 |
| R3 | `Conversations` 的分组标题行没有官方样式口 | 只在 `shell.css` 的一处挂钩，并在 T21 用实测断言钉住 |
| R4 | `Listy` 与原 `List` 行为有差异 | 统一经 `DataList` 与 `CardGrid` 封装；T1 实测 |
| R5 | 改动面大，回归风险高 | 分五批合入，每批全量门禁；守护测试随批补齐；T22 真实窗口走查 |
| R6 | 官方历史消息形态与样本不一致 | 以 T1 采集的真实样本驱动适配器；映射不到的块降为提示块，并有穷举检查 |
| R7 | 真实环境验收的前置条件（账号库重建）未满足 | T22 写明前置条件；未满足前只声明到预览桩一级的证据 |
| R8 | 移交项被误当作已修 | §0.4 逐项写明处置与原因；验证报告单列移交项 |

## 5. 评审与核实记录

### 5.1 评审记录（2026-11-26）

v1.0 完成后派两路独立只读评审：A 查架构、边界契约与官方能力；B 查覆盖、可执行性与文档纪律。本人对全部阻断项与重要项逐条对照源码核实后修订为 v1.1。处置如下（「核实」指本人已读对应源码或文档原文）。

**阻断**

| 来源 | 发现 | 核实 | 处置 |
|---|---|---|---|
| A1、B1 | 工具确认卡与前序裁定「边界-5」冲突；且挂起时计费中间件已在收尾处封账，入口门对恢复请求回 409 | 属实（`billing_gate.py` 收尾与入口门、`billing_round.py` 的可发轮判定、前序计划边界-5 原文） | 撤出任务；升格为 Q11；T0 补挂起语义登记；T10 只如实呈现暂停态 |
| A2 | 「按回复号过滤」与「本轮消耗归因」三端标识不映射，界面层无从实现 | 属实（内核计费轮号自生成、云端流水记请求号、流水接口无回复号参数） | 升格为 Q12；T10 去掉「结算中」，改为「消耗明细」链接 |
| B2 | T0 回写清单漏项：三条故事的判据、故事总数、IPC 契约登记、预算常量同步位置；裁定回填不应卡在 T0 | 属实 | T0 改为只回写不受裁定影响的部分；每个任务首步回填自己的裁定；补齐漏项。本计划不改内核，预算同步不再需要 |

**重要**

| 来源 | 发现 | 核实 | 处置 |
|---|---|---|---|
| A3 | 归一事件保留 `raw` 是双表示，载荷翻倍 | 属实 | 归一事件改为扁平字段，不带 `raw` |
| A4 | 事件类型两处定义是结构性根因；`chat.ts` 导入 electron，接线处测不到 | 属实 | 类型与归一函数落 `shared/chat-events.ts`；信封构造抽成纯函数；加类型级断言 |
| A5、B8 | 帧夹具应扩充既有真实内核看守，不另起一套；只做校验抓不到虚构字段 | 属实（既有夹具与看守测试存在） | T2 改为扩充既有看守，校验改为「校验后序列化须相等」 |
| A7 | 知识库导入在产品运行时不可用；删除文档建在其上；重建会重复建档 | 属实（占位嵌入工厂调用即报错） | 升格为 Q4；T17 只修界面并如实表述 |
| A8 | 绑定失败后的重试是死路，现有实现只绑一次 | 属实 | T3 补「只补绑定」与对应用例 |
| A9 | `styles.item` 需同时设 `minHeight`；分组标题行没有官方样式口；浮窗锚定方式未定 | 属实 | T9 写明；T1 增加核实项 |
| A10 | T4 漏了侧栏会话这个最敏感的账号级资源 | 属实 | T4 补键的三级分类；T9 迁移侧栏查询 |
| A11 | 文案单源漏了接口返回说明这条主通道 | 属实 | T5 增加错误码到文案的映射，接口说明只进可展开的技术详情 |
| A12、B7 | 自动滚动在 jsdom 不可测 | 属实 | 断言移到 T21 |
| A13 | 对比度矩阵漏了浮层表面；暗轴信息与金不达标 | 属实（复算 4.30、4.12） | 暗轴信息改 `#60c5fa`、金改 `#e5b21e`；矩阵覆盖三种表面 |
| B3 | 内联样式只冻结不消减 | 属实 | 改为未标注的静态内联样式清零，守护覆盖内联 |
| B4 | 九处替用户做了值级决定 | 逐条核实：六处升格或撤回，三处按既有口径修正 | 见 Q7、Q13、Q14、Q15；浮窗名、设置落点、下拉改造撤回；改名改用故事正名；容器按设计统一窄容器；认证页品牌面排除在阶梯守护之外 |
| B5 | 关于页漏了未配置更新源的状态；下载没有进度接口 | 属实 | T15 补该状态；百分比进度列 §0.4 |
| B6 | 验证命令选不中最相关的测试；多数任务没有测试落点 | 属实 | 每个任务列出测试文件；验证命令改为显式路径 |
| B9 | 「重试检索」没有接口支撑 | 属实 | 不做，列 §0.4 |
| B10 | 审核清单没有落盘，追溯表无法核验 | 属实 | 新增附录 A；更正追溯表里的笔误 |
| B11 | T21 没有承接上一轮的阻断，且与自己写的证据分级矛盾 | 属实 | T22 写明前置条件并承接七步走查；取消夹具注入 |
| B12 | 依赖过紧，页面被改两遍，个别任务过大 | 属实 | T6 提前并行；T4、T5 只落机制；设置中心拆成三个任务 |
| B15 | 五处子项覆盖不足 | 属实 | 逐项补步骤或列入 §0.4 |

**一般**

A14、A15、A16、A17、A18、A19 与 B13、B14、B16 均采纳：网格型列表归 `CardGrid`；补挂起语义登记；T1 增加块类型与组件默认行为的核实项；小节标题改中英并列、术语登记、「契约测试」改称内部边界一致性测试；取消夹具注入；T2 的一致性测试只断言不变量；含糊措辞逐条改成可断言的目标；清单外的修复单列 §0.5；补 `docs/README.md` 登记。

**不采纳**

无。

### 5.2 选型与事实核实结论

待 T1 执行后填写。

## 附录 A　审核清单（76 项）

| 编号 | 问题 |
|---|---|
| 举例 1 | 会话列表行缩进 32px |
| 举例 2 | 相对时间显示在会话行 |
| 举例 3 | 用量详情与套餐混在一个长页面 |
| P0-1 | 工具调用帧致整窗白屏：主进程发裸帧、归约器读不存在的字段、没有错误边界 |
| P0-2 | 历史消息显示 JSON 原文 |
| P0-3 | 助手回复不渲染 Markdown |
| P0-4 | 草稿首发依赖官方响应里不存在的字段，不跳转 |
| P0-5 | 登出不清查询缓存 |
| S1 | 状态标签常驻挤占标题，且所有状态标签同色 |
| S2 | 行高 40 与导航行 32 不齐 |
| S3 | 打开已有会话时「新会话」也高亮 |
| S4 | 折叠钮与分组折叠箭头同形同列 |
| S5 | 空分组显示为禁用行 |
| S6 | 没有自定义空间时行菜单为空 |
| S7 | 工作空间弹层列出按会话的默认空间 |
| S8 | 账户菜单显示账号 ID 与数据根、设置入口重复、头像渐变 |
| C1 | 思考、工具、终态没有层级 |
| C2 | 工具确认没有允许与拒绝入口 |
| C3 | 积分拦截与检索失败组件未挂载 |
| C4 | 标题栏不显示会话标题、模型、空间 |
| C5 | 强制滚到底 |
| C6 | 发送失败不回填、无重试 |
| C7 | 「本轮消耗结算中」永久停留，且无查看明细 |
| C8 | 新会话输入卡未居中 |
| C9 | 占位文案含「Enter 发送」 |
| C10 | 模型选择器显示「未知」，发送与停止钮尺寸不一 |
| B1 | 浮窗 128.5 与页面 129 不一致 |
| B2 | 流水没有翻页 |
| B3 | 我的套餐暴露快照标识、代码与英文状态 |
| B4 | 套餐卡与当前订阅脱节 |
| B5 | 价格表分时列的文案与既定口径不符 |
| B6 | 批次来源 purchase 未映射 |
| B7 | 游客余额卡显示省略号、套餐无空态、卡片标题重复 |
| B8 | 内部术语直接给用户看 |
| E1 | 暗色下原生下拉不可读，且用了原生控件 |
| E2 | 默认页签误报非法组合 |
| E3 | 两个倍率列、双标题、禁用页签像可操作 |
| E4 | 工作空间页无默认选中、无脏检查、归档紧贴普通按钮 |
| E5 | 文案带规格编号，选完文件夹后路径残留 |
| E6 | 记忆条目截断且无法展开 |
| E7 | 关于页检查更新无反馈、无下载进度、无卡片 |
| E8 | 数据页标题重复 |
| E9 | 各设置页宽度不一，齿轮默认落模型页 |
| E10 | 默认空间的改名、绑定、转普通无入口 |
| M1 | 已安装徽标压住标题 |
| M2 | 已装卡标题是原始标识，卸载与版本同行，无确认 |
| M3 | 专家页失败伪装成空态 |
| M4 | 重建索引无确认 |
| M5 | 建库下拉禁用、显示内部集合名、文档管理塞在弹窗、不能删文档 |
| M6 | 摘要截断无详情、缺授权无入口、专家无开始对话 |
| M7 | 无搜索、已安装用禁用按钮表达、安装时全局锁 |
| O1 | 写死占位模型名 |
| O2 | 退出组织无确认 |
| O3 | 英文枚举与内部版本号 |
| O4 | 内部实现与路线图文案，未加入组织态无入口 |
| A1 | 单页签的页签栏与「暂未开放」提示 |
| A2 | 「仅本次登录有效」永不显示 |
| A3 | 注册回填上个邮箱、无协议勾选、获取验证码无反馈 |
| A4 | 找回密码两个表单叠加 |
| A5 | 邀请注册看不到被邀邮箱、错误码外露、密码规则不一 |
| A6 | 「数据不出域」与事实不符 |
| G1 | 同一功能多个名字 |
| G2 | 404 页与恢复失败页无拖拽区、默认插画 |
| G3 | 迁移横幅全页常驻 |
| X1 | 危险按钮不危险，错误文字不变红 |
| X2 | 状态文字对比度不达标 |
| X3 | 破坏性操作确认不一致 |
| X4 | 失败伪装成空态 |
| X5 | 设计阶梯未落实：字号、圆角、滚动条、按钮三档、主卡间隙 |
| X6 | 组件库弃用写法 |
| X7 | 死样式与无引用令牌 |
| X8 | 同一接口重复定义查询 |
| X9 | 数据层混用，86 处内联样式 |
| D1 | 时间口径与既有裁定冲突 |
| D2 | 计费单页口径与既有裁定冲突 |
| D3 | Markdown 渲染与工具确认卡没有故事 |
