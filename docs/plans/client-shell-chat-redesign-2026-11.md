# 客户端外壳与对话工作台整改计划 v1.6（2026-11）

> 状态＝**16 项裁定已全部确认（2026-11-24，见 §0.2）；v1.6 已补退役矩阵、唯一真源与零旧引用门，待用户指示开工**｜参考基准＝WorkDeck 仓 `dev@265d4dd1`（client 0.5.6；本机已装的 WorkDeck.app 为 0.5.5，比仓库旧，不采用）
> 裁定链＝2026-11-24 用户五项整改要求（①左侧导航布局参考 WorkDeck 最新版 ②主题参考 WorkDeck 方式、不再多套色系 ③会话列表样式 ④默认页改为对话窗口页 ⑤输入区支持选模型、多行文本；已选工作空间的会话不允许更改工作空间）＋同日补充「要注意使用官方能力，不要过多自研」＋新增六项问题（侧栏展开收起、无分组底部导航、计费套餐参考、残留页面报错、记住上次账号、记住登录态）＋沿用 2026-11-23 既有裁定（设置入口在左下角个人信息行；A-1 Token 重设计；A-6 Chat 模型选择按组织策略过滤；A-8 渲染层接线单列小计划）
> 代码基线＝`main@d5f45ef`；v1.5 仅修订计划，不新增代码改动
> 关联=[client-ui.md](../design/client-ui.md)、[client.md](../design/client.md)（US-CLI-01/02/16/17/22/27/29/42/43/44/45/48/51/52/53/54/59/61/70/72/73/83/84/85）、[software-design.md](../design/software-design.md)（§1.4/§3.10/§5.6/§5.9/§7.1/§8.5/§8.6/§8.13/§9.3/§11.1）、[glossary.md](../design/glossary.md) A.2.8、[implementation-plan-2026-11.md](implementation-plan-2026-11.md) §2/§5/§8、[审核报告](../reports/audit-phase1-6-full-2026-11.md) §10

## 0. 裁定与边界

### 0.1 已定事项（本计划直接执行）

| # | 内容 |
|---|---|
| 裁定-1 | 外壳、会话列表、输入区、默认页、主题机制五项按 §2 目标形态整改；WorkDeck 只借结构与机制 |
| 裁定-2 | 会话列表保留需求判据的两组结构（上组「按会话」平铺、下组「自定义空间」，均可收起，client.md:458）——WorkDeck 的单一平铺列表不照搬 |
| 裁定-3 | 色系＝纸墨（Q2）；不做「政务文书」主题化包装 |
| 裁定-4 | 凭证红线不让步：官方凭证存储已实证明文落库（§1 D6），按 software-design §1.4／§3.10 的预定口径「禁用官方明文存储、产品层转钥匙串」处置 |
| 裁定-5 | **官方能力优先**（用户 2026-11-24 补充）：官方框架与组件库已有的机制直接装配使用，不自研平行实现。落实点见 §0.1.1 |
| 边界-1 | 内核改动经 Q12 批准，范围限定为「运行时认证状态」一处系统化机制（§2.1.2），约 25～35 行；预算处置＝先在内核削减等量重复代码，不足部分上调并回写总纲。除此之外内核零新增；实施中若发现别的内核改动需求，停下上报 |
| 边界-2 | 不搬 WorkDeck 的以下要素：壁纸主题、字体大小档位、消息渠道页签、命令面板与搜索、标签页面板、悬停预览卡、「显示更多」截断、`@`／`/` 触发、自绘应用菜单。前两项 UWork 判据明确不提供，其余无对应需求 |
| 边界-3 | A-8「渲染层接线」只吸收与本计划直接相关的部分（Chat 消费内核产品事件、挂载 CreditGuard／RetrievalFailureNotice、模型选择）；专家选择器、能力启停界面等仍留 A-8 小计划 |
| 边界-4 | 会话行菜单只提前其容器部分（US-CLI-54 仍 P1）；**附件整体移交 P1**（US-CLI-59 已是完整故事：引用式落点、50 项上限、拖拽与目录绑定提示），本期输入区不放附件入口 |
| 边界-5 | **通用工具确认卡整体移出本期**。当前 `REQUIRE_USER_CONFIRM` 恢复走 `/chat/`，而计费中间件在 Agent 暂停时已把轮次封账，确认请求会被入口门 409；修复需要独立的 HITL 计费轮生命周期设计并另行批准，不能借 Q12 混入认证状态改动。本期只显示「等待确认」暂停态并保留停止入口，不提供允许／拒绝，不把确认卡列入验收 |
| 边界-6 | 侧栏只改现有导航：底部无分组平铺专家、能力市场、知识库、计费与套餐；不新增自动化、站点、Repo Wiki，也不做无页面支撑的占位入口 |
| 边界-7 | 计费套餐只借鉴图2/图3结构：个人套餐、月付／年付、现有订单与订阅链路；不新增季度付、团队套餐或照搬商业文案 |
| 边界-8 | **零双轨**：同一能力只保留一个页面、一个状态机、一个 IPC 契约；旧实现必须删除，不以隐藏、兼容分支、旧别名或双读方式保留 |

#### 0.1.1 官方能力优先的落实点

| 需求 | 用什么 | 不自研什么 |
|---|---|---|
| 会话标题 | 官方自动命名：建会话不带 `name`，首轮后由官方生成标题（`SessionNaming.auto`） | 不自拟「取首句前若干字」规则 |
| 会话列表 | AntD X `Conversations`（已装 2.10.0）：分组、折叠、在位态、悬停点击菜单与数字快捷键由组件提供 | 不自绘整列行；右键菜单与完整键盘漫游不是组件能力，只补最小可访问性包装 |
| 新会话空态 | AntD X `Welcome` 与 `Prompts` | 不自绘问候与预置问题卡；点击提示只填入输入框由产品层回调完成 |
| 输入区 | AntD X `Sender`（含发送／停止键、自动增高、组合输入处理） | 不自写按键与增高逻辑 |
| 消息流 | AntD X `Bubble.List`（已在用） | 不自建气泡 |
| 历史与流 | 官方 `GET /sessions/{id}/messages`、`/stream` | 不另建缓存层 |
| 模型目录与切换 | 内核已有 `GET /v1/models`、`PATCH /v1/sessions/{id}/model`；组织授权集取 `org.me()` | 不新增内核端点；组织策略仅过滤组织空间会话 |
| 凭证 | 官方 `/credential/` 接口 | 不另建凭证存储 |
| 密钥落盘 | Electron `safeStorage`（已在用） | 不引入新加密方案 |
| 主题 | antd `ConfigProvider` 与 AntD X 组件 token | 不引入第二套主题系统 |

官方能力覆盖不到、需要产品层补的机制包括：内核运行时认证状态（§2.1.2）、会话草稿与首轮创建状态机（§2.1.1）、组织空间模型过滤（§2.6）、`Conversations` 的最小键盘可访问性包装（§2.4）、登录恢复编排（§2.7）、用量归因（§2.8）和路由清单（§2.9）。这些补的是产品状态与接入，不另起一套组件或存储实现。登录 access token 有效期为 15 分钟，客户端在 14 分钟进入刷新窗口；网关令牌没有 TTL，只在失效时重签并吊销旧令牌。

### 0.2 裁定结果（2026-11-24，用户逐项确认）

| # | 问题 | 裁定 | 落点 |
|---|---|---|---|
| Q1 | 主题机制的落点 | 单套语义 token 加明度三选一；外观选择器＝账户菜单→外观→画廊三卡（浅色／深色／跟随系统） | §2.3、T8 |
| Q2 | 保留哪一套色系 | **纸墨；不做「政务文书」主题化包装，也不要靛蓝色系**（用户原话：不要搞政务文书那套，也不要 AI 味的靛蓝色系，可以是「纸墨」） | client-ui.md §1 艺术方向去主题化；品牌行见 D-8 |
| Q3 | 皮肤覆盖机制 | 删除实现；术语表与软件设计保留「主题包为 P2 演进位」的登记 | T0、T8 |
| Q4 | 设置页是否保留「外观」段 | 不保留，只留账户菜单画廊；US-CLI-70、US-CLI-72 措辞同步回写 | T0、T5、T8 |
| Q5 | 侧栏折叠方式 | 折叠到 0 宽；**注意展开按钮位置**（须避让 macOS 红绿灯：非全屏左侧留 116px、全屏 48px，照 WorkDeck） | §2.2、T6 |
| Q6 | 导航条目归位 | 上部：新会话、工作空间；底部：专家、能力市场、知识库、计费与套餐；「我的组织」进账户菜单 | §2.2、T6 |
| Q7 | 会话行悬停菜单范围 | 本期只做「迁移到空间…」；重命名／归档／删除不提前（US-CLI-54 为 P1） | §2.4、T7 |
| Q8 | 概览页去留与功能落位 | 整体移除。退出登录→账户菜单（二次确认）；旧数据导入引导→登录后一次性引导条加设置页常驻「导入旧能力」入口；账号与数据根→账户菜单头块；工作空间入口→上部导航 | §2.5、T5 |
| Q9 | 会话创建时机与标题 | 点「新会话」只回到默认对话窗口页，不建会话；首条消息发送时才建；标题用底层框架自带的会话命名机制（官方自动命名），不自拟规则 | §2.1、§2.5、T2、T5 |
| Q10 | 「已选工作空间的会话不允许更改」的范围 | 只锁输入区：草稿期可选，会话建立后只读；「迁移到空间」保留在会话行菜单，US-CLI-17 不变 | §2.6、T4、T7 |
| Q11 | 附件 | P1 已有完整的附件故事（US-CLI-59），**附件整体留 P1 做**，本期不做 | 边界-4、§8 |
| Q12 | **内核改动与预算处置（阻断）** | 批准内核改动，但要**系统化整改**：不重复造轮子、不打补丁设计、不过度设计。落为单一的「运行时认证状态」机制（§2.1.2），不做成两个孤立补丁；预算先在内核削减等量重复代码，不足再上调 | 边界-1、§2.1.2、T1 |
| Q13 | 侧栏展开收起与底部导航 | 折叠到 0 宽并用悬浮展开钮；底部导航不分组、锚定底部，仅保留专家、能力市场、知识库、计费与套餐；账户行增加用量入口 | 边界-6、§2.2、T6 |
| Q14 | 计费与套餐参考图2/图3 | 借鉴“我的用量”浮层与套餐升级页结构；只做个人套餐、月付／年付，复用现有 API，不照搬季度付、团队套餐和商业文案 | 边界-7、§2.8、T11 |
| Q15 | 部分页面点击报错 | 先做全量路由／按钮审计，清理概览退役死链、空实现和静默失败；具体报错页面可后续补充 | §2.9、T12 |
| Q16 | 记住账号与记住登录态 | 自动缓存上次登录账号，不做勾选；登录态沿用“登录即记住、退出清除”，修复冷启动恢复断链，不新增第二套会话策略 | §2.7、T10 |

### 0.3 计划默认项（随批准一并生效，可随时否决）

| # | 默认 |
|---|---|
| D-1 | 账户行：保留 2026-11-23 裁定的行尾设置齿轮直达设置；另加账户按钮弹菜单（账号信息、我的组织、外观、设置、退出登录） |
| D-2 | 侧栏折叠状态设备级持久化（UWork 的载体是设备级文件，账号级设置不经此文件） |
| D-3 | 通用工具确认卡移出本期（边界-5）；收到 `REQUIRE_USER_CONFIRM` 只显示暂停态与停止入口，不回传确认结果 |
| D-4 | Windows 保留系统标题栏，侧栏顶部留一行折叠钮；不照搬 WorkDeck 的 32px 自绘顶条 |
| D-5 | 新会话默认模型：设备级文件按账号保存上次选择；切账号互不串用，取值须重新通过当前目录与组织策略校验，不可用时取首个可用模型 |
| D-6 | 发送键：Enter 发送、Shift+Enter 换行、输入法组合中的回车不发送（Sender 默认行为，只加用例看守） |
| D-7 | 流式分帧使用 `eventsource-parser@4.1.3` 的 `createParser().feed()`；该版本要求 Node ≥22.12，当前 Electron/Node 环境满足 |
| D-8 | 品牌行照 WorkDeck 用中性字标「UWork」，去掉朱砂印章与「政务文档工作台」副题（随 Q2 调整）；认证页品牌面本轮不动，另行裁定 |
| D-9 | 真链路验收门在内核武装形态下经真实网关跑，且包含开轮步骤；做不出来按阻断上报，不降级为走查清单（总纲 §2「跨层链路必有集成用例」） |
| D-10 | 回复进行中硬禁发送（Sender 的 `loading` 态，只保留停止键） |
| D-11 | 上次登录账号只缓存规范化邮箱，不缓存密码或令牌；退出登录保留，后续清除本地数据功能上线时删除 |
| D-12 | 登录态默认持久化，沿用 30 天滚动 refresh；离线／内核故障不清会话，只有明确认证失效才清除 |
| D-13 | 用量浮层只展示可可靠归因的套餐内 Credits 与资源包；无法可靠区分时显示总额与订阅摘要，不伪造分项 |

## 1. 现状诊断（调研与实证）

调研方式：三个只读子代理读 WorkDeck 源码，两个读 UWork 现状与需求约束；另起真实内核加仿真上游做探针实测。行号指基线 `95eea10`，前端路径省略前缀 `uwork-client/frontend/src/`。

| # | 问题 | 证据 | 影响 |
|---|---|---|---|
| D1 | **对话页收不到真实回复** | 实测官方流式帧以 `type` 判别（`REPLY_START`、`TEXT_BLOCK_DELTA` 的 `delta`、`TOOL_CALL_*`、`MODEL_CALL_END`、`REPLY_END`；产品事件为 `CUSTOM` 加 `name/value`）；`renderer/src/pages/Chat.tsx:71-157` 读 `event.kind`／`payload`，`main/chat.ts` 原样转发无适配。那套 `reply_started/text/…` 形状只存在于测试桩（`pages/__tests__/Chat.test.tsx:82-106`）、预览桩，以及主进程自己合成的打断事件 | 真实环境助手文本不渲染、进行态不收尾 |
| D2 | **会话没有模型配置** | `main/chat.ts` 建 Agent 时写死模型名，建会话体只有 `{agent_id, name}`；主进程无网关令牌与内核凭证引导代码。内核侧完整正确流程见 `uwork-client/backend/tests/test_e2e_l1b.py`：:374 注入登录态、:363-425 网关凭证与建会话、:427-437 绑定与开轮。实测：不带配置的会话可建可触发，但状态停在 `running` | 真实环境对话跑不出结果 |
| D3 | **内核从未持有登录态** | `main/kernel.ts` 启动内核只注入密钥、数据根、云端地址，未注入 `UWORK_KERNEL_BEARER`；内核在该变量缺失时按开发形态透传计费门（`uwork-client/backend/uwork_kernel/billing_round.py:174-184`、`billing_gate.py:1-12`） | 计费门形同虚设；模型调用缺轮次标识会被云端网关拒 |
| D4 | **发送前没有开轮** | 内核持登录态时 `POST /chat/` 无预检轮直接 409（`billing_gate.py` 入口门）；主进程 `chat:send` 直调官方 `/chat/`；前端对 `/round` 零引用。标准写法见 `test_e2e_l1b.py:432-437` | 武装后对话必然被拒 |
| D5 | **登录态续期机制缺失，且读法分散** | 登录 access token 有效期为 15 分钟，客户端在 14 分钟进入刷新窗口（`main/auth.ts:47`）；内核在两处各自读环境变量（`billing_round.py:176`、`app.py:248`），无更新通道；软件设计未规定 | 武装后过期即失效 |
| D6 | **官方凭证明文落库** | 探针实测：经 `POST /credential/` 写入的密钥在账号库 `accounts/<account_id>/engine.db` 里可直接读出（`strings` 命中）。红线原文 software-design.md:90、:1387；GUARDRAIL-19 要求数据根无凭证明文 | 网关令牌若照内核测试的写法建凭证，即触红线 |
| D7 | 打开有历史的会话显示空态 | `Chat.tsx:52` 消息初值为空；无历史消息桥。官方 `GET /sessions/{id}/messages` 可用（实测 200），带游标与分页字段 | 历史会话不可回看 |
| D8 | 历史与流重放没有衔接 | 官方流接口带 `after` 游标，不带则重放当前轮整段日志；`main/chat.ts` 打流时不带游标 | 末条回复会重复渲染；长会话只有最近 50 条 |
| D9 | 工具请求确认与计费轮生命周期冲突 | 官方 `REQUIRE_USER_CONFIRM` 暂停后，计费中间件已封账；确认仍走 `/chat/`，入口门会 409。当前对话页也无承接面 | 通用确认卡不能直接纳入本期，需独立 HITL 计费轮设计（边界-5） |
| D10 | 默认页是概览页 | `renderer/src/App.tsx:120` `/` 转 `/home`；「概览」在需求判据零命中，client.md:41 早已裁定默认进新会话空态 | 与裁定相反 |
| D11 | 概览页挂着四项唯一入口 | 退出登录 `pages/Home.tsx:52-59,89-97`（全渲染层唯一）；旧数据导入引导 `:116-130`（设置页也无入口）；数据根展示 `:150-156`；工作空间页入口 `:69,110`（无自定义空间时该页不可达） | 删页前须安置 |
| D12 | 两套色系与判据不一致 | `theme/skins.ts`、`main/settings.ts:20`；US-CLI-70:1650 写明主题包「本故事不实现，仅登记」。该皮肤机制移植自 WorkDeck（注册表、白名单、覆盖层同构） | 去掉多套色系即回到判据原位 |
| D13 | 侧栏结构 | 实底大按钮「新会话」、会话树限高 40%、三个带小标题的导航组挤在下方（`components/shell.css`、`components/AppShell.tsx`） | 与 WorkDeck「动作在上、列表居中、目的在下」相反 |
| D14 | 会话列表为自绘组件，信息单薄 | `components/SessionTree.tsx` 自绘行与分组；无时间、无状态、无悬停操作；数据面只带 `session_id/agent_id/name`。官方列表项其实带 `status`、`updated_at`、当前模型（实测） | 难以辨认与定位；重复了组件库已有的能力 |
| D15 | 输入区只有输入框加发送键 | `Chat.tsx:263-269`：Sender 默认单行起步（自动增高到 8 行），无工具条、无模型选择、无空间选择；停止键在页头 | 与桌面客户端输入区差距大 |
| D16 | 开轮端点漏登记 | `POST /v1/chat/{session_id}/round` 已实现（`billing_round.py:255`），软件设计 §8.13 本地端点表无此行 | 违反「先登记再实现」 |
| D17 | 侧栏仍是分组导航与 64px 折叠 | `AppShell.tsx:39-59,125-136` 保留工作台／能力／账号分组；`shell.css:9-19` 折叠宽 64px；`AppShell.tsx:62` 状态仅存内存 | 与 Q13 无分组、0 宽、持久化目标不一致 |
| D18 | 用量与套餐形态偏离参考 | 账户行无用量入口；`Billing.tsx` 是单页余额／流水／套餐；`main/billing.ts:27-30` 固定个人套餐；当前无套餐内／资源包可靠分项口径 | 图2/图3 结构不能直接复用现有 UI |
| D19 | 概览退役与残留操作存在死链风险 | `App.tsx:120-140` 仍有 `/home` 路由与跳转；`Capabilities.tsx:203-213` “前往管理”回概览；`Knowledge.tsx:202,232` 导入固定示例文档 | 删页或点击后可能报错、空实现或形成重定向循环 |
| D20 | 上次账号未缓存 | `Login.tsx:95-137` 无 `initialValues` 或账号偏好；`authStore.ts` 仅内存 | 每次登录需重输账号 |
| D21 | 登录态冷启动恢复确定性断链 | `auth.ts:327-335` 先 `ensureAccessToken`，但 `ensureKernel` 未调用；`supervisor.request` 在引导内核未启动时抛错，恢复随后清 `auth-session.enc` | 实际效果接近每次重启都要重新登录 |
| D22 | 登录恢复错误分类与竞态未收口 | `auth.ts:73-76,97-105` 把网络／内核故障与认证失效混同；刷新落盘前未复核 generation；`saveSession` 返回值被忽略 | 离线误删会话、迟到响应复活旧账号、安全存储不可用却无提示 |

## 2. 目标形态

### 2.1 对话链路（④⑤的前置，先于一切界面）

真实可用的一条回复需要完整走通：

1. 主进程取网关令牌（云端 `POST /api/v1/gateway-tokens`，直连；`{id, token}` 经 Electron safeStorage 存 Electron userData 下的账号专属文件，按 `auth-session-store` 形制原子替换）。重签时先推送新令牌，再调 `DELETE /api/v1/gateway-tokens/{old_id}` 吊销旧令牌（404 视为已吊销）；其他吊销失败显式保留旧记录并上报，不静默双活。登出与清除本地数据时删除。
2. 登录后主进程启动**账号运行时**并注入登录令牌与网关令牌；令牌变化后经 §2.1.2 的端点推给内核。引导运行时不注册也不调用该产品端点。
3. 在内核建立或复用网关凭证：官方 `GET`／`POST /credential/`，类型 `uwork_gateway_credential`，落库的密钥字段只存占位串，真实令牌由内核运行时认证状态提供（裁定-4）。
4. 点击「新会话」只进入草稿态；首条消息发送时才调用 `ensureSession`：`POST /sessions/` 带 `chat_model_config {type, credential_id, model, parameters:{}}`，不带 `name`（官方自动命名），再绑定空间。
5. 每轮发送：`ensureSession`→无归属会话补绑定→`POST /v1/chat/{session_id}/round {model_id}` 开轮得到 `reply_id`→`POST /chat/`。开轮被拒时把原因显式呈现（US-CLI-46）；回复进行中硬禁发送（D-10）。
6. 流式帧用 `eventsource-parser@4.1.3` 分帧后由主进程归一；renderer 按 `reply_id + block_id`（文本／思考／数据）或 `reply_id + tool_call_id`（工具）归并。打流带最新历史页的 `event_cursor`，避免重放重复；`REPLY_END` 收尾并刷新列表。
7. 打开会话先加载最新历史页（官方 `GET /sessions/{id}/messages?agent_id=...`，默认 50 条），保存 `event_cursor/is_running/has_more`；加载更早页使用 `before`，返回的 `event_cursor=null` 不得覆盖流游标。
8. 断线时刷新最新历史页：若已结束则按历史结果收尾，否则显示「连接中断，请重新打开会话」；本期不承诺自动续传。产品事件按 §2.1.3 承接；`REQUIRE_USER_CONFIRM` 只显示暂停态和停止入口（边界-5）。

#### 2.1.1 会话草稿与首轮创建状态机

| 状态 | 触发 | 允许操作 | 结果 |
|---|---|---|---|
| `draft` | 点新会话／⌘N／进入 `/chat` | 编辑首条消息、选工作空间与模型；不调 `POST /sessions/` | 仍无 `session_id` |
| `creating` | 草稿首次发送 | 禁重复发送；以 `draftId` 复用同一个 `ensureSession` Promise | 创建并绑定成功后进入 `active` |
| `active` | 拿到 `session_id` | 工作空间只读；模型按 US-CLI-29 切换；正常开轮发送 | 路由切到会话页，首条消息与流不丢 |
| `create_failed` | 建会话／绑定明确失败 | 保留消息、空间、模型与 `draftId`，允许重试 | 不丢草稿、不静默吞错；已建会话但绑定失败时重试只补绑定 |
| `create_unknown` | 建会话请求超时或响应丢失 | 不自动重放；提示刷新会话列表，由用户决定是否重试 | 明确披露可能产生空会话，不假装幂等 |

进程重启不重放未确认的 `draftId`；同一进程内重复发送必须只创建一个会话。`ensureSession` 保存 `draftId → {session_id, bind_status}`，创建成功但绑定失败时复用同一 `session_id`。T0 将该状态机登记到软件设计，并在 client.md 新增 US-CLI-83「会话草稿与首轮创建」。

#### 2.1.2 内核运行时认证状态（唯一的内核改动，Q12）

现状是两处各自读环境变量、互不相干，再加一个网关令牌就会变成第三处——这是打补丁。改为单一机制：

- 新建 `runtime_auth.py`，以 `RuntimeAuthState` 作为登录令牌与网关令牌的**唯一来源**：进程启动时从 `UWORK_KERNEL_BEARER`、`UWORK_GATEWAY_TOKEN` 取初值；计费、诊断上送、网关模型三处消费都从它取，不再各自读环境变量。
- 对主进程暴露**一个**受票据门保护的 `PUT /v1/kernel/auth`，请求体 `{login_token?: string, gateway_token?: string}`：至少一个非空字段；省略表示不更新；空串／`null`／非法类型返回 422 `KERNEL_AUTH_INVALID`；双字段在锁内原子更新；响应只返回 `{revision}`，不返回令牌、不写日志。
- 主进程调用必须显式带 `x-uwork-kernel-ticket`；无票据 401，他账号票据 401。该端点只供账号运行时使用，注册在本地产品路由层，不加入免票据前缀。
- 网关凭证落库只存占位串；每次构造 `GatewayChatModel` 时从认证状态取真实令牌。已构造模型实例固定使用构造时令牌，因此网关重签只在会话空闲期执行；在途因旧令牌失败时本轮显式失败，下一轮前完成重签、吊销与状态推送。
- 主进程侧只有一个「推送认证状态」的调用点：登录、access token 刷新、网关令牌重签时调用。access token 15 分钟过期、14 分钟进入刷新窗口；网关令牌没有 TTL，不按时间续期。

#### 2.1.3 事件处理表

| 事件 | 处理 |
|---|---|
| `REPLY_START`／`REPLY_END` | 开始、收尾；`finished_reason` 四值与 `error` 分别给终态文案，`partial_round` 映射 CreditGuard 的部分轮次态 |
| `TEXT_BLOCK_*`／`THINKING_BLOCK_*`／`DATA_BLOCK_*` | 按 `reply_id + block_id` 归并增量；思考折叠，数据块按 `data` 或 `url` 渲染 |
| `TOOL_CALL_*`／`TOOL_RESULT_*` | 按 `reply_id + tool_call_id` 归并；工具结果数据块另按 `block_id` 归并 |
| `MODEL_CALL_END` | 用量信息 |
| `REQUIRE_USER_CONFIRM` | 「等待工具确认」暂停态＋停止入口；不提供允许／拒绝，不回传确认结果（边界-5） |
| `USER_INTERRUPT` | 已打断终态行；与主进程合成的打断事件去重 |
| `CUSTOM.name=chat_input_failed`／`chat_input_cancelled` | 错误行，用户消息不静默丢失 |
| `CUSTOM.name=billing_stopped` | 按 `code` 映射 CreditGuard；部分轮次终态只认 `REPLY_END.finished_reason=partial_round` |
| `CUSTOM.name=retrieval_failed`／`retrieval_fatal` | RetrievalFailureNotice；仅展示，本期不提供未接线的“重试”动作 |
| `CUSTOM.name=rerank_failed` | 独立「重排失败」错误行，不混用 RetrievalFailureNotice |
| `CUSTOM.name=context_compacted` | 「已压缩 N 条历史」提示 |
| `CUSTOM.name=context_compaction_failed` | 错误行，建议新建会话（US-CLI-27） |
| `CUSTOM.name=assistant_output_rejected` | 错误行，不当成功（US-CLI-28） |
| `CUSTOM.name=assistant_output_retry`／`param_ineffective`／`thinking_ineffective_risk` | 仅诊断，不打扰用户 |
| `HINT_BLOCK`、`CUSTOM.name=chat_queue_changed`、已废弃的超迭代事件 | 忽略；轮次是否结束只认 `REPLY_END` |

### 2.2 外壳（①）

| 区域（自上而下） | WorkDeck 做法 | UWork 目标 |
|---|---|---|
| 顶部拖拽行 | macOS 48px，右端折叠钮；Windows 另有 32px 自绘顶条 | macOS 同；Windows 保留系统标题栏，侧栏顶部留一行折叠钮（D-4） |
| 品牌行 | 字标加版本芯片，已去标志 | 中性字标「UWork」（D-8） |
| 上部导航 | 「新会话」为普通导航行带快捷键提示，另 1 个高频入口 | 新会话、工作空间；去掉实底大按钮 |
| 会话列表 | 占满中部，独立滚动 | 同；两组结构保留（裁定-2），基座用 AntD X `Conversations` |
| 底部导航 | 目的地入口，上方一条分割线，无小标题，超过 4 项进「更多」 | 专家、能力市场、知识库、计费与套餐；无分组平铺并锚定侧栏底部，不新增截图中的自动化／站点／Repo Wiki |
| 账户区 | 账户按钮弹菜单 | 账户按钮弹菜单；行尾依次保留用量速度计入口与设置齿轮（D-1），用量浮层见 §2.8 |
| 折叠 | 折到 0 宽，主卡左上角悬浮展开钮 | 同；**展开钮避让红绿灯**：macOS 非全屏左侧留 116px、全屏 48px（Q5）；折叠状态设备级持久化（D-2）；各页页头兼作窗口拖拽区 |
| 主卡 | 四边 4px 间隙、1px 描边、圆角 14、xs 影；侧栏无分隔线 | 间隙由 6px 改 4px（游客框同步），其余同 |
| 导航态 | 悬停与在位同形（导航行底色加主文字色），在位多一档字重 500；无指示条、无品牌淡染 | 同；字重即非颜色通道，满足 client-ui §4 选中双通道 |

### 2.3 主题（②）

- 一套语义 token（`tokens.css` 亮暗两块）加明度偏好三选一；去掉皮肤轴、皮肤覆盖层与白名单。
- 外观选择器：账户菜单→外观→画廊弹窗。可访问结构保持「名为外观模式的单选组，三个选项名为浅色、深色、跟随系统」，卡面文案用明亮界面／暗色界面／随系统明暗切换，卡内线框预览。
- 首帧：主进程按明度偏好设置 `nativeTheme.themeSource`，窗口 `show:false` 到就绪再显示；建窗 URL 只带明度种子。
- 看守测试：实色等值与角色对比度（已有），新增表面梯 ΔL* 断言、色值字面量棘轮（基线冻结、只减不增）、首帧种子、画廊负例（无壁纸／玻璃／自定义样式入口）。

### 2.4 会话列表（③）

- 基座＝AntD X `Conversations`：分组、折叠、在位态、悬停点击菜单与数字快捷键使用组件能力；外观经组件 token 调到 WorkDeck 的密度（行最小高 32px、标题 13px），不自绘行。组件当前不支持右键触发与完整键盘漫游，产品层只补 `tabIndex/role/onKeyDown` 与分组标题按钮语义，不重写列表。
- 分组：上组「按会话」、下组「自定义空间」，均可收起（裁定-2）。下组内空间与其会话的具体映射，在 T7 首步按组件实际 API 定稿；组件确实不支持的（如无会话的空空间行）用最小自定义项补。
- 每行附带最近更新时间（今天 HH:mm，更早 MM/DD）与状态：`running` 显示进行中标记并隐去时间；等待确认时显示「待确认」，点击进入该会话查看暂停态和停止入口，不提供确认卡。
- 菜单本期一项「迁移到空间…」（Q7、Q10）。
- 排序：按最近更新倒序。上组内不做时间分组（判据写明平铺）。
- 加载中、不可用（可重试）、空三种状态沿用现状。

### 2.5 默认页与新会话空态（④）

- `/` 与 `/chat` 落到新会话空态：AntD X `Welcome`（一句按时段的基本问候语）加 `Prompts`（预置问题，点击只填入输入框）加居中输入卡。按 client.md:41，只此一句问候，不做问候系统、氛围层或壁纸。
- 点「新会话」与 ⌘N 只回到这里，不建会话；会话在首条消息发送时创建，标题由官方自动生成（Q9）。
- 草稿态到会话态的切换不丢首条消息（单一聊天路由元素，或把消息状态提到路由之外）。
- 概览页移除，四项功能按 Q8 落位。

### 2.6 输入区（⑤）

- 底部悬浮卡：与阅读列同宽（860px）、圆角 10（面档）、无边框、sm 影、容器底，保留现有聚焦双层环；消息列从卡后滚过并在输入面上缘渐隐。
- 文本框：AntD X `Sender`，`autoSize` 3～6 行；按键规则见 D-6；回复进行中进入 `loading` 态（D-10）。
- 卡头：暂停／失败等轮内状态行，不放确认卡。工具条：左「工作空间」chip；右「模型」pill、发送／停止。无附件入口（Q11）。
- 模型 pill：目录来自 `GET /v1/models`；仅当所选空间 `owner_type=organization` 且 `owner_id=org.me().organization.id`，且摘要含 `allowed_model_ids` 时按交集过滤；字段缺失＝未配置，不额外收窄，个人空间不套组织策略。不可用置灰并给原因，行悬浮倍率卡（US-CLI-45）；草稿期按账号保存到设备级缓存，建会话时带入。
- 会话中切换模型有五个接口结果、四个用户呈现分支：`applied`→成功，pill 立即显示新模型、下一轮生效；`conflict`→「本轮不可切换，请结束后重试」，回落到实际模型且不排队；`invalid`→「参数无效」；`not_found/failed`→「切换未生效」并给原因。后三类不改本地状态；下一轮 `REPLY_START` 时 pill 一律显示实际生效值。
- 工作空间 chip：草稿期可选自定义空间或「默认空间」；会话建立后只读显示所属空间并说明不可更改（Q10）。

### 2.7 登录记忆与恢复（Q16）

- 上次账号：登录／注册成功后，主进程把规范化邮箱写入设备级 `auth.last_account_email`；登录页异步预填，密码始终为空。退出登录保留，后续清除本地数据功能上线时删除；不提供勾选框，不存密码或令牌。
- 登录态：沿用现有 `auth-session.enc`＋30 天滚动 refresh，不新增“记住登录态”开关。冷启动必须先 `ensureKernel()` 启动引导运行时，再刷新 access；成功后切账号运行时。
- 错误分类：明确 401／refresh 复用／会话撤销才清持久会话；网络、5xx、内核启动或安全存储故障保留会话并返回 `restore_status=unavailable`，渲染层给出重试／暂时无法恢复提示，不白屏、不静默删会话。
- 并发与安全：刷新开始记录 generation，响应落盘前复核账号与 generation；退出／切号使旧刷新失效。`saveSession=false` 时继续本次内存登录并明确“仅本次登录有效”，绝不降为明文。access 有效期使用服务端 `expires_in`，不再只硬编码 14 分钟。
- 认证 401：主进程统一清内存登录态并通知渲染层跳登录一次；网络错误不登出。
- 恢复编排只有一份：`App` 启动时调用 `auth.restore()`，结果写入 `authStore.restoreStatus`；邀请注册页读取同一状态，不自行刷新或重复恢复。重试复用同一 `restoreSession()` 单飞实现。

### 2.8 用量摘要与套餐升级（Q14）

- 账户区速度计图标打开“我的用量”浮层：展示套餐内 Credits、资源包、刷新日／到期日与“查看详情”；数据不可用时显示重试，不伪装 0。分项口径由 T0 依据订阅、套餐版本、积分批次与订单关联定稿；无法可靠归因时按 D-13 降级为总额＋订阅摘要。
- `/billing` 是唯一计费、套餐与升级页面；不新增独立升级页。`PlanPurchaseFlow` 是唯一下单／二维码／轮询编排，`PlansSection` 与 `MySubscriptionCard` 只展示数据并回调该编排，不再各自持有订单状态。
- 套餐区只展示个人套餐与月付／年付；卡片标题取真实套餐 `code` 或已登记展示名，权益取 `credits_included/bonus/validity/limits`，不复制截图中的 Lite／Pro／Max 商业文案。
- 状态：无订阅→立即订阅；active→按现有差价订单升级；past_due→恢复续订引导；canceled→重新下单，不把自动续费开关当恢复入口。当前套餐显示“已有权益”。
- 本期不新增季付、团队套餐、套餐展示名字段或营销文案；若现有数据无法可靠生成用量分项，T0 先补只读聚合契约，前端不做启发式猜测。

### 2.9 页面与操作完整性（Q15）

- `routes.ts` 是路由与导航清单唯一真源：`App.tsx` 只按清单映射页面元素，`AppShell` 只从同一清单派生导航；删除 App 内联路径声明与 `NAV_GROUPS/ACCOUNT_ITEMS`。每个按钮必须指向清单内路由或已注册 IPC；未知路由进入 404 页，不回 `/` 形成循环。
- 概览退役后七处跳转、`Capabilities` 管理入口、迁移向导入口、知识库导入占位逐项处置：管理／迁移入口统一进 `/capabilities?view=installed` 的真实已装列表；知识库固定示例导入动作本期删除，不保留假按钮。
- 非 200／网络异常与空态分开：套餐、订阅、流水、组织页不得把失败显示为“暂无”或空白；所有动作失败给出可重试原因。
- 用户后续提供的具体报错页面追加到 T12 执行记录；本期至少覆盖已核实的 `/home`、`/capabilities` 管理、知识库导入、套餐／订阅／流水和组织页异常。

## 3. 设计回写清单（T0 先行）

| 文档 | 回写内容 |
|---|---|
| client-ui.md | §1 艺术方向去主题化：删「政务文书」表述与朱砂印的品牌职责，改写为中性的「纸墨」（暖纸表面、墨色文字、青绿主色），取值不动；§2 外壳按 §2.2 重写（含 Q6/Q13 无分组底部导航、macOS 与 Windows 差异、拖拽区、展开钮避让量、账户区用量入口）；§3 改为单套 token 加明度，删皮肤覆盖层与白名单；§5 删「概览」，按真源用语「新会话空态」登记对话页、会话列表、输入区形制（注明 `Conversations` 能力边界、`Welcome`、`Prompts`、`Sender`），设置页删外观段；新增 §2.7 登录记忆、§2.8 用量与套餐升级、§2.9 页面完整性；§7、§9 相应改写；§8「皮肤扩展流程」整节删除，改为「主题演进位（P2）」说明 |
| software-design.md | §1.4 与 §3.10：把「实现前验证项」改写为已验证结论（官方凭证明文落库）与产品层处置，含存量网关凭证原位清成占位串；§5.6 或 §7.1 登记 `RuntimeAuthState`、`PUT /v1/kernel/auth` 的字段／校验／原子性／错误码／票据门与占位解析（含 `KERNEL_AUTH_INVALID`、`KERNEL_AUTH_UNAVAILABLE`）；§3/§11 登记账号专属网关令牌文件、原子替换、重签吊销与清理矩阵；§8.13 补登开轮端点、认证更新端点、历史与流游标语义；登记会话草稿五态与 `draftId` 边界；§8.13/§9.3 统一模型切换五结果与四呈现分支，并登记 `ROUND_MODEL_MISMATCH`；§5.3 明确组织模型策略仅作用于组织空间；§8.10 注明本期只提前迁移菜单容器；§3.11.1/§11.1 登记四个设备键：`composer.last_model_id` 为按账号键控的映射，`migration.hint_dismissed` 为本设备所有账号一次性布尔值，`sidebar.collapsed` 为设备级布尔值，`auth.last_account_email` 只存规范化邮箱；§3.2 登记登录恢复顺序、错误分类、generation 竞态与 `restore_status` 契约；§5.9 登记用量摘要只读契约与套餐内／资源包归因口径，若现有数据不足则先补聚合读模型；客户端未知路由统一 404，不回退首页 |
| client.md | :37 信息架构树按 Q6/Q13 改写为无分组底部四项导航；US-CLI-48 改为登录后一次性引导条＋设置常驻入口；US-CLI-52/61 补账户菜单、数据根与退出登录落点；US-CLI-54 增「行菜单容器提前」；US-CLI-70/72 同步外观入口与设备设置清单；US-CLI-22 补“按账号记住默认模型并重新校验”；新增 US-CLI-83「会话草稿与首轮创建」（含 §2.1.1 五态 GWT）、US-CLI-84「登录记忆与冷启动恢复」、US-CLI-85「用量摘要与个人套餐升级」；US-CLI-29 补五结果／四呈现分支，:734 交叉引用由 46 改 45；US-CLI-42/43/44/73 补用量浮层、真实套餐卡片与订阅状态文案 |
| glossary.md | A.2.8「外观」去掉皮肤轴表述；「皮肤」条改为 P2 演进位登记；新增或保留「纸墨」作为艺术方向定义；统一「账号」标准词。回写时避开术语表登记的禁用同义词 |
| implementation-plan-2026-11.md | §5 P1 表为 US-CLI-54 留「容器部分提前」痕；登记“HITL 工具确认与计费轮生命周期”后续整改及其独立设计前置；统一阶段 5 内核预算口径，消除 3500/9600 双值；Q12 若上调预算，§2 同步 |
| docs/design/README.md | :28 对 client-ui.md 的描述同步 |
| 审核报告 | §10 增补勘误：对话链路在前端半边未接通，阶段 5 相关「通过」结论对前端不成立；关联引用由 §12 改 §10 |

### 3.1 退役矩阵（零双轨契约）

本表是删除契约，不是现状声明；每行必须在对应任务完成后由 T12/T13 静态门验证。零引用扫描只覆盖 `src/main`、`src/preload`、`src/renderer/src` 生产源码；检查脚本自身与测试断言中的禁用字符串不计。

| 旧实现／禁止保留 | 唯一替代 | 删除任务 | 静态禁用规则 |
|---|---|---|---|
| `ChatMessage`／`useState<ChatMessage[]>`、`Chat.tsx` 内联 `<Sender`／`draft` 本地状态、`event.kind/payload`、`reply_started/reply_finished` | `chatStreamReducer`＋`ChatComposer` | T3/T4 | 按旧类型、旧事件与 `Chat.tsx` 内联模式扫描；新草稿态、历史 `messages` 字段与 `ChatComposer` 内 `Sender` 允许保留 |
| `chat:enter`、`enterChat()`、`useEnterChat`、旧位置参数 `chat.send`、`planEnter` 的 `create` 动作 | `prepareDraft/ensureSession`、`planChatEntry`、`useChatDraft`、对象参数 `chat:send` | T2/T3/T5 | 旧 IPC、旧 hook、旧函数与旧签名零引用 |
| `Home.tsx`、`home.css`、`/home` 路由与跳转 | 新会话空态＋账户菜单＋迁移提示 | T5/T12 | 文件、路由、跳转零引用 |
| `NAV_GROUPS`、`ACCOUNT_ITEMS`、`uw-sidebar-collapsed` 与 64px 折叠规则 | `routes.ts` 导航清单＋`data-collapsed` 的 0 宽规则 | T6/T12 | 旧常量与旧 class 零引用；导航只从清单派生 |
| `theme/skins/`、`skins.ts`、`themeStore.ts`、`settings.css`、生效键 `appearance.theme` | 明度单轴＋`AppearanceGallery` | T8 | 旧文件与生效键零引用；仅允许存量忽略说明 |
| `PlansSection`／`MySubscriptionCard` 各自订单状态；独立 `PlanUpgrade` 页面 | `/billing` 唯一页面＋`PlanPurchaseFlow` 唯一购买编排 | T11 | renderer 中 `window.uwork.billing.createOrder(` 调用点只在 `PlanPurchaseFlow`；桥接声明允许保留；不存在独立升级路由 |
| `App.tsx` 内联 `<Route path>` 与独立导航常量 | `routes.ts` 单一清单 | T12 | `routes.ts` 之外零路径声明；路由数量与清单一致 |
| `auth.restore()` 旧 `{account}` 判断与页面各自恢复 | `App` 单次恢复＋`authStore.restoreStatus`＋共享重试 | T10 | 业务页面不直接调 `auth.restore`；邀请页读取统一状态 |

## 4. 任务分解

执行方式：主会话统筹、TDD 串行。T1～T12 共同修改 `preload/index.ts`、`renderer/src/api.ts`、`App.tsx`、`main/settings.ts`，**不得并行派发**；仅 T8 中纯 `theme/` 目录内的新测试可派子代理。T13 为最终真链路与全量门。前端 Vitest 默认测试集不超过 60 秒；内核真实链路用例按 `make kernel-test` 单独计时，不混入前端时限。路径省略前缀 `uwork-client/frontend/`。

### T0 设计回写与登记

**依赖**：用户指示开工。**Files**：§3 表中七份文档。

**TDD**：
- [x] US-CLI-83/84/85、草稿五态、认证端点契约、模型切换五结果、组织策略作用域、四个设备键、登录恢复契约、用量归因口径均能在真源正文检索到
- [x] 旧口径冲突清零：`每次新建会话`、完整四项右键菜单、3500/9600 双预算值、审核报告 §12 关联均清除；`appearance.theme` 不再作为生效键域，只允许存量忽略说明
- [x] 逐条核对 Q1～Q16 与 §2 各目标有需求／设计／任务／验收落点
- [x] §3.1 每行都有唯一替代、删除任务和静态禁用规则；不存在“隐藏／兼容／双读”替代删除的表述

**验证**：`make guardrails`；另人工核对章节锚点与交叉引用（GUARDRAIL-12 只验证文件存在）。

### T1 内核：运行时认证状态（Q12，回指 US-CLI-52 凭证红线）

**Files**：新建 `uwork-client/backend/uwork_kernel/runtime_auth.py`、`uwork-client/backend/tests/test_runtime_auth.py`；修改 `uwork-client/backend/uwork_kernel/billing_round.py`（消费认证状态、构造模型时解析占位）、`uwork-client/backend/uwork_kernel/app.py`（诊断上送消费认证状态、装配本地路由）；预算削减所涉文件由 T1 首步盘点确定。`billing_round.py` 当前已触 400 行单文件门，新增行数必须由删除重复代码等量抵销。

**Interfaces**：
- `RuntimeAuthState`：启动时从 `UWORK_KERNEL_BEARER`、`UWORK_GATEWAY_TOKEN` 取初值；`snapshot()` 提供登录授权头与网关令牌；`update(login_token?, gateway_token?)` 在锁内原子更新并递增 `revision`。
- `PUT /v1/kernel/auth`：请求体 `{ login_token?: string; gateway_token?: string }`；至少一个非空字段，省略不更新，空串／`null`／非法类型返回 422 `KERNEL_AUTH_INVALID`；响应 `{revision}`；无票据或他账号票据 401；不记录令牌。
- `RoundBilling.authorization()` 与诊断上送授权回调改从同一状态取；网关模型只在构造时读取真实令牌，缺失时返回 503 `KERNEL_AUTH_UNAVAILABLE`，绝不把占位串发往网关；已建实例不热更换令牌。
- 该路由只注册到账号运行时，位于全局票据中间件之后、官方代理之前；引导运行时不可达。

**TDD**：
- [x] 首步盘点可削减的重复与样板（如 `spaces_router.py` 中绑定与迁移两处相同的异常映射），列出削减清单与行数
- [x] 无票据／他账号票据 401；空载荷、空串、`null`、非法类型 422；部分更新保留另一字段；双字段原子更新且响应不含令牌
- [x] 更新后计费与诊断两处都读到新登录令牌；日志与账号库检索不到真实登录令牌和网关令牌
- [x] 占位串建网关凭证后模型请求携带真实令牌；运行时无网关令牌时 503 `KERNEL_AUTH_UNAVAILABLE` 且请求不发出；重签后下一轮新建模型使用新令牌，在途实例不被误称为热更新
- [x] `make guardrails` 的预算与单文件行数不高于批准口径

**验证**：`make kernel-test`、`make kernel-lint`、`make guardrails`。

### T2 主进程：令牌获取、凭证引导与首轮建会话（回指 US-CLI-22/29/83）

**Files**：新建 `src/main/gateway-token.ts`、`src/main/gateway-credential.ts`、`src/main/__tests__/gateway-token.test.ts`、`src/main/__tests__/gateway-credential.test.ts`、`src/main/__tests__/chat-entry.test.ts`；修改 `src/main/kernel.ts`、`src/main/auth.ts`、`src/main/chat.ts`、`src/main/chat-sidebar.ts`、`src/preload/index.ts`、`src/renderer/src/api.ts`、`src/main/__tests__/chat-sidebar.test.ts`。删除 `chat:enter` IPC 与 `enterChat()`，不保留兼容别名。

**Interfaces**：
- 网关令牌：按账号存 Electron userData 下的 safeStorage 密文文件，内容为 `{id, token}`，原子替换，后端不可用时不落盘；登出与清除本地数据时删除。`GATEWAY_TOKEN_INVALID` 时仅空闲会话重签：签发新令牌→推送内核→`DELETE /api/v1/gateway-tokens/{old_id}`（404 视为已吊销）；其他吊销失败显式上报。
- `supervisor.start(accountId, { loginToken, gatewayToken })` 注入账号运行时环境；`pushAuthState(partial)` 显式带 `x-uwork-kernel-ticket` 调 T1 端点。access token 刷新与网关重签共用该调用点。
- `ensureGatewayCredential(): Promise<string>`——`GET /credential/` 找 `type === "uwork_gateway_credential"`；无则 `POST /credential/`，已有则直接调 `PATCH /credential/{id}` 原位替换为占位串（幂等），失败即停并上报，绝不复用明文凭证。请求体 `{data:{type, api_key:"uwork-runtime-gateway-token", base_url}}`，`base_url` 为 `{cloud}/api/v1/model-gateway/v1`，返回 `credential_id`。
- `chat.prepareDraft(options?: {spaceId?: string; modelId?: string})` 只返回草稿上下文，不创建会话；`chat.ensureSession({draftId, spaceId?, modelId})` 才取模型、建会话、绑定并返回 `session_id`。同一 `draftId` 的在途创建复用同一 Promise；维护 `draftId → {session_id, bind_status}`，绑定失败后重试只补绑定。
- `planChatEntry` 替代 `planEnter`，动作只有 `draft|reuse`，不再有 `create`；`fresh` 与“指定空间但无会话”返回 `draft`，既有会话复用与不改归属逻辑不变。去掉 Agent 创建体里写死的模型名。
- `resolveDefaultModel(catalog, lastModelId, policyContext)`：纯函数；`lastModelId` 按账号隔离，并重新校验当前目录与组织空间策略。

**TDD**：
- [x] 凭证引导决策纯逻辑先红后绿；存量真实密钥经 `PATCH /credential/{id}` 清成占位串，失败即停；密文文件不含明文，重签按“先推送后吊销”顺序，吊销失败不静默
- [x] 点新会话与 `fresh` 分支不产生 `POST /sessions/`；首次发送只创建一个会话，重复 `draftId` 复用创建 Promise；`chat:enter` 与 `planEnter/create` 零引用
- [x] 建会话带 `chat_model_config`、不带 `name`；绑定失败保留草稿且重试只补绑定；官方自动命名在首轮后生效
- [x] 切账号不串用上次模型；组织空间按 `allowed_model_ids` 交集，个人空间不过滤
- [x] 真机验证一次取令牌、建凭证、首轮建会话（2026-11-24 Electron 身份冒烟：注册→设备登记→账号运行时→网关令牌密文→占位凭证→登出删除；首轮建会话由 T3 真链路门覆盖）

**验证**：`make client-check`。

### T3 流式适配、开轮发送与历史加载（回指 US-CLI-27/28/46/53/83）

**Files**：新建 `src/main/chat-stream.ts`、`src/main/__tests__/chat-stream.test.ts`、`src/main/__tests__/fixtures/official-stream-frames.sse`、`src/renderer/src/pages/chatStreamReducer.ts`、`src/renderer/src/pages/__tests__/chatStreamReducer.test.ts`、`uwork-client/backend/tests/test_official_stream_frames.py`；修改 `src/main/chat.ts`、`src/preload/index.ts`、`src/renderer/src/api.ts`、`src/renderer/src/pages/Chat.tsx`、`src/renderer/src/pages/__tests__/Chat.test.tsx`、`package.json`、`pnpm-lock.yaml`（加入 `eventsource-parser@4.1.3`）。

**Interfaces**：
- 分帧用 `createParser({onEvent})`，对 fetch 流的每个 `Uint8Array` 调 `parser.feed()`；注释心跳不产生业务事件，`data:` JSON 解析失败归入传输错误，不静默丢帧。
- `normalizeStreamFrame(raw: unknown): StreamEvent | null`：顶层按 `type` 分发；`CUSTOM` 按 `name/value` 分发；工具事件用 `tool_call_id`，文本／思考／数据块用 `block_id`。
- `applyStreamEvent(state, event): ChatStreamState`：按 `reply_id + block_id` 或 `reply_id + tool_call_id` 归并；`REPLY_END` 是唯一正常轮次收尾。
- IPC：`chat:send({sessionId?, draftId?, text, spaceId?, modelId?})` 流程为「无会话则 `ensureSession`→补绑定→开轮→`/chat/`」；开轮失败返回结构化原因。同一会话的发送与切模型在主进程串行，开轮后不允许切模型插入；开轮返回的 `model_id` 与请求不一致时返回 `ROUND_MODEL_MISMATCH` 且不发 `/chat/`。`chat:history({sessionId, agentId, before?})` 返回 `messages/event_cursor/is_running/has_more`；`chat:open` 增 `after` 游标；`chat:setModel({sessionId, agentId, config})` 传完整 `chat_model_config`，返回 `applied|conflict|invalid|not_found|failed`。不提供 `chat:confirm`。
- 最新历史页的 `event_cursor` 单独保存为 `streamCursor`；加载更早页不得覆盖。断线刷新最新历史并显示重开提示，不自动续传。
- 删除 `chat.ts` 手写逐行分帧、`Chat.tsx` 的 `event.kind/payload` 分支与旧位置参数 `chat.send`；`chat-stream`＋reducer 是唯一事件路径，对象参数 `chat:send` 是唯一发送契约。

**TDD**：
- [x] 后端测试起真实内核加仿真上游，把原始 SSE 字节转储与入库夹具比对（不一致即红，防官方升级后形状漂移）
- [x] 适配器用例直接读入库夹具；覆盖分块、注释心跳、`CUSTOM.name`、工具 `tool_call_id` 与 §2.1.3 处理表
- [x] reducer：增量拼接、工具行、四种结束原因与错误收尾、历史已含某 `reply_id` 时重放不重复
- [x] 最新页游标用于打流；更早页 `event_cursor=null` 不覆盖；断线不自动重放
- [x] 草稿发送先建会话再开轮；未绑定空间的会话首次发送前自动补绑定；开轮与切模型串行，模型不一致时 `ROUND_MODEL_MISMATCH` 且不发消息
- [x] `Chat.test.tsx` 改用真实帧形状；旧 `ChatMessage/event.kind/payload/reply_started/reply_finished` 零引用；`REQUIRE_USER_CONFIRM` 只断言暂停态与停止，不断言确认回传

**验证**：`make client-check`、`make kernel-test`。

### T4 输入区与模型选择（回指 US-CLI-29/45/53/83）

**Files**：新建 `src/renderer/src/components/ChatComposer.tsx`、`ModelPicker.tsx`、`components/chat-composer.css`、`components/__tests__/ChatComposer.test.tsx`、`ModelPicker.test.tsx`；修改 `src/renderer/src/pages/Chat.tsx`、`pages/chat.css`、`src/renderer/src/api.ts`；复用 `components/ModelRatioHover.tsx`。删除 `Chat.tsx` 内联 `Sender` 与 `draft` 本地状态，`ChatComposer` 是唯一输入区。

**TDD**：
- [x] 多行增高与按键规则（含输入法组合回车不提交）
- [x] 回复进行中 Enter 不产生第二次 `chat:send`
- [x] 模型置灰与原因；倍率悬浮；草稿期选择按账号保存
- [x] 组织空间按 `owner_type/owner_id + allowed_model_ids` 求交集；个人空间不套组织策略
- [x] 五个切换结果映射四个呈现分支；每次用户操作只调用一次，409 不排队、不自动重试
- [x] 停止键触发打断；`REQUIRE_USER_CONFIRM` 只显示暂停态，不存在允许／拒绝按钮
- [x] 全部控件可键盘到达；`Chat.tsx` 只渲染一个 `ChatComposer`，内联 `<Sender` 与 `draft` 本地状态零引用

**验证**：`make client-check`。

### T5 默认页、新会话空态与概览页退役（回指 US-CLI-48/51/83）

**Files**：删除 `src/renderer/src/pages/Home.tsx`、`pages/home.css`、`src/renderer/src/useEnterChat.ts`；修改 `src/renderer/src/App.tsx`、`pages/Login.tsx`、`pages/Register.tsx`、`pages/MigrationWizard.tsx`、`pages/Capabilities.tsx`、`pages/Chat.tsx`、`components/AppShell.tsx`、`pages/Workspace.tsx`、`pages/Settings.tsx`（加「导入旧能力」常驻入口、删外观段）、`src/main/settings.ts`（`migration.hint_dismissed`）；新建 `useChatDraft.ts`、`components/MigrationHint.tsx`；修改 `pages/__tests__/A11yWalk.test.tsx`、`components/__tests__/AppShell.test.tsx`、`pages/__tests__/Workspace.test.tsx`。

**TDD**：
- [x] `/` 与 `/chat` 渲染新会话空态（`Welcome` 加 `Prompts`）且输入框可用
- [x] 点「新会话」与 ⌘N 不建会话
- [x] 预置问题点击只填入
- [x] 发送后建会话、切到会话路由，首条消息与进行中的回复不丢失；创建失败保留草稿，结果未知不自动重放
- [x] 七处 `/home` 跳转改向；`Home.tsx/home.css/useEnterChat/chat:enter` 零引用，新会话与工作空间统一走 `useChatDraft`
- [x] 引导条可跳过且本设备所有账号不再出现；设置页有导入入口

冷启动：用 `scripts/cold-start.sh` 实施前后各测一次（测点为进程起点到主窗口加载完成），另记录窗口显示时刻；判据为 US-CLI-51 的 ≤3 秒且不劣于基线。**验证**：`make client-check`。执行记录（2026-11-24）：基线中位数 219 ms；T5 三次 436/211/167 ms，中位数 211 ms，不劣于基线。

### T6 外壳重排（回指 US-CLI-50）

**Files**：新建 `src/renderer/src/routes.ts`、`components/AccountMenu.tsx`、`components/__tests__/AccountMenu.test.tsx`；修改 `src/renderer/src/components/AppShell.tsx`（品牌行、区域顺序、从 `routes.ts` 派生导航）、`components/shell.css`、`components/__tests__/AppShell.test.tsx`、`src/main/settings.ts`（`sidebar.collapsed`）、`src/renderer/src/App.tsx`（游客框间隙）；各页页头样式。删除 `NAV_GROUPS/ACCOUNT_ITEMS`、`uw-sidebar-collapsed` 与 64px 规则，折叠只用 `data-collapsed`＋0 宽。

**TDD**：
- [x] 区域顺序与导航条目（Q6/Q13）：底部四项无分组平铺、锚定底部；无“工作台／能力／账号”组标题；账户行有用量入口与设置齿轮
- [x] 悬停与在位同形、在位字重 500
- [x] 折叠到 0 宽；展开钮位置避让红绿灯（全屏与非全屏各一例）；设备级持久化；旧 64px class／规则零引用
- [x] 非对话页有可拖拽的页头
- [x] ⌘N／Ctrl N 回新会话空态
- [x] 账户菜单条目与退出确认；无「概览」项

### T7 会话列表（回指 US-CLI-16/17）

**Files**：重写 `src/renderer/src/components/SessionTree.tsx`（基座换成 AntD X `Conversations`）；修改 `components/shell.css`、`src/main/chat-sidebar.ts`、`src/renderer/src/api.ts`、`pages/Workspace.tsx`（迁移弹窗由手填会话 ID 改为从会话下拉选择）、`pages/__tests__/Workspace.test.tsx`、`src/main/__tests__/chat-sidebar.test.ts`；新建 `components/__tests__/SessionList.test.tsx`（从 AppShell.test 拆出）。

**Interfaces**：会话行视图增 `updated_at`、`status`、`model`；`status=awaiting_confirmation` 只映射暂停态，不映射确认卡。分组、折叠、点击菜单与数字快捷键用 `Conversations`；键盘可达性只补最小包装。

**TDD**：
- [x] 首步按 `Conversations` 实际 API 定稿两组映射与菜单配置，记入计划执行记录；不承诺右键触发
- [x] 两组均可收起；在位态随路由
- [x] 时间与两种状态标记；等待确认行点击后可见暂停态和停止入口
- [x] 会话项 Tab 可达、Enter/Space 激活；分组标题按钮语义完整；不重绘行
- [x] 菜单内选目标空间完成迁移；非空闲禁用并说明
- [x] `REPLY_START`／`REPLY_END` 后刷新列表

执行记录（2026-11-24）：`Conversations.groupable` 用 `group="按会话"／"自定义空间"` 两组，空间本身作为可激活管理项，会话使用稳定 `session_id` key；`menu` 使用点击触发与自定义“迁移”按钮，不承诺右键；数字快捷键使用官方 `Alt+number`。官方分组标题默认是 `div`，因此受控 `expandedKeys` 并在 `label` 内补 `button/aria-expanded`；官方会话项默认不可聚焦，因此补 `role=button/tabIndex/Enter/Space`。工作空间迁移弹窗改用官方会话列表下拉，非空闲项禁用。

### T8 主题收敛（回指 US-CLI-70/50）

**Files**：删除 `src/renderer/src/theme/skins/`、`theme/skins.ts`、`src/renderer/src/themeStore.ts`、`pages/settings.css`；修改 `theme/tokens.css`、`theme/solids.ts`、`src/renderer/src/theme.ts`、`main.tsx`、`App.tsx`、`api.ts`、`pages/Settings.tsx`、`pages/Chat.tsx`、`renderer/index.html`、`src/main/settings.ts`、`main/settings-ipc.ts`、`main/index.ts`、`src/preload/index.ts`、`preview/main.tsx`、`preview/index.html`、`components/shell.css`（去印章相关样式）；新建 `components/AppearanceGallery.tsx`、`components/__tests__/AppearanceGallery.test.tsx`、`theme/__tests__/surface-ramp.test.ts`、`theme/__tests__/color-literal-ratchet.test.ts`；修改 `theme/__tests__/theme-solids.test.ts`、`pages/__tests__/Appearance.test.tsx`、`pages/__tests__/A11yWalk.test.tsx`、`src/main/__tests__/settings.test.ts`。`BrandSeal.tsx` 与 `AuthLayout.tsx` 不改，认证页继续使用印章。

**TDD**：
- [x] 存量皮肤值读取不报损坏并回落
- [x] 外壳、Chat 与游客框不再使用印章；认证页仍使用 `BrandSeal`，截图与 DOM 负例守住边界
- [x] 画廊三卡即时生效并持久化、可访问名符合 §2.3；画廊负例
- [x] 表面梯相邻 ΔL*≥2、侧栏与画布≥2.5
- [x] 色值字面量棘轮：`src/renderer/src` 内 `theme/tokens.css` 之外冻结现状、只减不增
- [x] 首帧种子只带明度、明度轴与 antd 算法一致

### T10 登录记忆与冷启动恢复（回指 US-CLI-02/52/61/84）

**Files**：修改 `src/main/auth.ts`、`src/main/auth-session-store.ts`、`src/main/settings.ts`、`src/preload/index.ts`、`src/renderer/src/api.ts`、`pages/Login.tsx`、`pages/Register.tsx`、`pages/Forgot.tsx`、`pages/InvitedRegister.tsx`、`App.tsx`、`authStore.ts`；新建 `src/main/__tests__/auth-restore.test.ts`、`pages/__tests__/LoginMemory.test.tsx`、`pages/__tests__/InvitedRegisterRestore.test.tsx`。

**Interfaces**：
- `auth.restore()` 返回 `{account, restore_status:"restored"|"logged_out"|"unavailable", detail?}`；`unavailable` 不删除持久会话。`App` 是唯一启动恢复调用点，结果写入 `authStore.restoreStatus`；邀请注册页只读该状态，不自行刷新。重试复用同一单飞 `restoreSession()`。
- `auth.getLastAccount()` 只返回 `{email}`；主进程在登录／注册成功后更新 `auth.last_account_email`，退出保留，后续清除本地数据功能上线时删除。
- `restoreSession()` 先 `ensureKernel()` 再刷新；刷新前记录 generation，响应落盘前复核账号与 generation；只有明确 401／refresh 复用／撤销清会话。
- `establishSession(body, emailHint?)` 优先使用登录／注册输入的规范化邮箱，避免服务端认证响应无 email 时把 `account_id` 当邮箱持久化。
- `saveSession=false` 时返回 `session_persistence:"memory_only"`，渲染层提示“仅本次登录有效”；access 有效期采用服务端 `expires_in`。

**TDD**：
- [x] 有效 refresh＋在线冷启动无需输入账号密码直接恢复；离线／内核故障保留会话并显示重试
- [x] 明确认证失效才清 `auth-session.enc`；损坏文件按需重新登录且不泄露内容
- [x] 退出与刷新并发时旧响应不得落盘或复活账号；切号同样校验 generation
- [x] 登录后重启／退出，登录页自动回填真实邮箱且密码为空；恢复后的邮箱不退化为 `account_id`；渲染层与偏好文件不含密码和令牌
- [x] `safeStorage` 不降明文，并明确提示仅本次登录有效
- [x] 认证 401 统一跳登录一次，网络错误不登出；邀请页在 `unavailable` 时显示重试而非注册表单，业务页面零直接 `auth.restore` 调用

**验证**：`make client-check`、`pnpm smoke:identity`。

### T11 用量摘要与个人套餐升级（回指 US-CLI-42/43/44/73/85）

**Files**：新建 `billingUsage.ts`、`billingUsage.test.ts`、`components/UsagePopover.tsx`、`components/__tests__/UsagePopover.test.tsx`、`components/PlanPurchaseFlow.tsx`、`components/__tests__/PlanPurchaseFlow.test.tsx`；修改 `components/AppShell.tsx`、`pages/Billing.tsx`、`components/PlansSection.tsx`、`components/MySubscriptionCard.tsx`、`components/PaymentQrModal.tsx`、`components/LedgerTable.tsx`。不创建 `PlanUpgrade.tsx` 或独立升级路由；计费各视图共用同一查询缓存，不新增支付通道。

**Interfaces**：
- `buildUsageSummary(balance, subscription, plans, ledger)` 为纯函数；只输出可可靠归因的 `plan_credits/resource_pack/refresh_at/expires_at`，无法归因时资源包分项为 `null`，UI 按 D-13 降级。
- `/billing` 是唯一计费、套餐与升级页面；用量浮层“查看详情”只进入 `/billing`。
- `PlanPurchaseFlow` 是唯一持有 `channel/order/paymentQr` 并调用 `createOrder/getOrder` 的组件；`PlansSection` 与 `MySubscriptionCard` 只展示数据并通过 `onPurchase(versionId)` 回调，不再各自下单或渲染二维码。
- 套餐卡片只读个人 `audience=personal`，周期只接受 `monthly/yearly`；标题与权益来自真实套餐字段，不写死 Lite／Pro／Max。
- active 升级复用差价订单；canceled 重新下单；past_due 走恢复续订引导；非 200 显示错误与重试，不伪装空态。

**TDD**：
- [x] 速度计入口键盘可达，浮层展示总额、订阅额度、刷新／到期与详情入口；不可归因资源包不伪造 0
- [x] 套餐请求失败、订阅 404 与 500、流水失败分别呈现正确状态
- [x] 无订阅、active、past_due、canceled 四态按钮只调用同一 `PlanPurchaseFlow`；取消后不把自动续费开关当恢复入口
- [x] 月付／年付卡片只使用真实套餐字段；不存在季度付、团队套餐或独立升级页入口
- [x] renderer 中 `window.uwork.billing.createOrder(` 调用点只在 `PlanPurchaseFlow.tsx`；`PlansSection/MySubscriptionCard` 无订单状态与二维码实例
- [x] 支付成功后同时失效余额、订阅、套餐与流水查询
- [x] 轮次消耗按当前 `reply_id` 取流水，不取全局最近一条

**验证**：`make client-check`；涉及云端读契约时补 `make cloud-test` 对应只读用例。

### T12 页面路由与操作完整性审计（回指 Q15）

**Files**：新建 `pages/NotFound.tsx`、`pages/__tests__/RouteAudit.test.tsx`、`scripts/client-retirement-check.mjs`（仓库根 `scripts/`，不受前端路径省略前缀约束）；修改 `App.tsx`、`components/AppShell.tsx`、`pages/Capabilities.tsx`、`pages/MigrationWizard.tsx`、`pages/Knowledge.tsx`、`pages/Organization.tsx`、`components/PlansSection.tsx`、`components/MySubscriptionCard.tsx`、`components/LedgerTable.tsx` 及对应测试。`routes.ts` 已在 T6 创建，本任务只消费，不再另建路由表。

**Interfaces**：
- `App.tsx` 删除内联 `<Route path>`，只按 T6 的 `routes.ts` 映射页面元素；`AppShell` 导航也只从该清单派生。未知路径渲染 404 页，不回 `/`。
- 每个按钮必须有可达路由或已注册 IPC；未实现动作删除或改成真实页面，不留“前往管理”式假入口。
- `client-retirement-check.mjs` 按 §3.1 禁用旧类型、旧事件与限定模式，扫描范围仅限 `src/main`、`src/preload`、`src/renderer/src` 生产源码（脚本自身与测试字符串排除）；套餐检查只匹配 `window.uwork.billing.createOrder(` 调用点，不匹配桥接声明。
- 页面错误状态与空态分离；网络失败保留重试入口与原因。

**TDD**：
- [x] 路由清单逐项渲染，主导航无死链；`/home` 与未知路径不形成循环；`routes.ts` 之外零 `<Route path>`
- [x] `Capabilities` 管理入口与迁移向导入口统一进 `/capabilities?view=installed`；知识库固定示例导入动作删除且无假按钮
- [x] 套餐／订阅／流水／组织页的 404、500、网络异常不显示为空白或“暂无”
- [x] 关键按钮点击后无未处理 Promise、无控制台 error、无缺失 IPC
- [x] `node scripts/client-retirement-check.mjs` 通过：§3.1 旧符号零引用，套餐购买编排唯一
- [x] 用户补充的具体报错页面追加到执行记录并补回归用例

执行记录（2026-11-24）：`App` 只按 `routes.ts` 映射页面元素，新增 `/chat/:sessionId/:agentId` 与 `*` 清单项；未知路径渲染 404 并提供返回新会话。能力已装管理面收敛到 `/capabilities?view=installed`，支持卸载；知识库导入改为真实文件选择，上传内容经 base64 IPC 载体，固定示例空导入删除。组织页 500／网络失败显式提示并重试，不伪装为无组织。本次未新增用户补充报错页；静态门按本节规则落库。

**验证**：`make client-check`、`node scripts/client-retirement-check.mjs`；预览桩逐页走查并记录控制台。

### T13 真链路冒烟、走查与收尾

- 真链路冒烟（D-9）。前提按 `uwork-client/backend/tests/test_e2e_l1b.py` 的经网关链路：起仿真上游（:91-159）、管理端建渠道与价格（:272-322）、发布体验套餐（:176-210）；冒烟分支注册聊天相关 IPC（`src/main/index.ts` 加入 Files）。判据：点击新会话不产生官方会话→首轮发送才建会话→武装内核→凭证→开轮→发送→经真实网关收到 `REPLY_END` 且 `finished_reason=completed`、文本非空、标题由官方自动生成；access token 刷新后仍可开轮；网关重签在空闲期完成后下一轮使用新令牌；历史打开不重复；模型切换五结果映射四呈现；组织空间与个人空间策略分流正确。`REQUIRE_USER_CONFIRM` 只验证暂停态与停止，不验证放行。做不出来按阻断上报。
- 登录恢复冒烟：在线冷启动自动恢复；离线冷启动保留会话并提示；退出后邮箱回填且密码为空；退出与刷新并发不复活旧账号。
- 计费与页面走查：账户区用量浮层、个人套餐月付／年付、订阅四态、全部路由与关键按钮逐项点击；失败态有重试，控制台无未处理错误；套餐购买只经 `PlanPurchaseFlow`。
- 零双轨门：`node scripts/client-retirement-check.mjs` 通过；`routes.ts` 之外零路由声明；Chat、会话 IPC、导航、主题、登录恢复与套餐购买均无旧符号或第二入口。
- 更新预览桩 `preview/main.tsx`：补新桥成员、改用真实帧形状；`pnpm exec vite --config preview/vite.config.ts --port 5297 --strictPort`（5199 可能被占用）。
- 亮暗两档全页截图入 `docs/reports/assets/client-shell-chat-redesign-2026-11/`；DOM 对比度审计脚本入库为 `scripts/dom-audit.js`。
- 收尾门：`make check`、`node scripts/client-retirement-check.mjs`、`pnpm smoke:kernel`；收尾报告 `docs/reports/verify-client-shell-chat-redesign-2026-11.md`；`docs/README.md` 加索引。

执行记录（2026-11-24）：`make check` 通过（内核 313、客户端 252、console 132、云端无失败退出）；零双轨门与 `smoke:kernel` 通过；`test_e2e_l1b.py` 通过；身份冒烟驱动器通过；预览桩补齐新桥与真实帧形状；`scripts/dom-audit.js` 完成 9 条路由亮暗截图、对比度与控制台审计，0 违规。**Electron 真实窗口逐键聊天冒烟未执行**，不作为通过证据，已在收尾报告列为阻断待补。

## 5. 验收门

| 门 | 判据 |
|---|---|
| 凭证红线 | 账号库与数据根内搜不到登录令牌与网关令牌明文（GUARDRAIL-19 红验） |
| 真链路 | 内核武装形态下经真实网关：新会话不预建→首轮建会话→开轮→发送→收到 `REPLY_END`→助手文本完整渲染；access token 刷新与空闲期网关重签后下一轮可用；历史可见且不重复；模型五结果／四呈现正确；组织策略仅命中组织空间；确认事件仅暂停与停止 |
| 产品目标 | §2.2～§2.9 逐条对照截图与 DOM 审计；底部无分组、0 宽折叠、用量浮层、套餐升级、登录恢复与页面完整性均有验收证据，低对比清零 |
| 登录记忆 | 在线冷启动自动恢复；离线不误删；自动回填邮箱且密码为空；退出与刷新并发不复活旧账号；安全存储不可用不落明文 |
| 计费套餐 | 用量分项可溯源或明确降级；个人月付／年付与订阅四态正确；支付后余额／订阅／套餐／流水同步刷新；无季度付／团队套餐假入口 |
| 页面完整性 | 路由清单零死链；未知路由 404；关键按钮零缺失 IPC／未处理 Promise；失败不伪装空态 |
| 零双轨 | §3.1 旧类型／旧事件／限定模式零引用；`routes.ts` 之外零路由声明；Chat 只有一个状态源与输入区；会话只有一个 IPC 契约；套餐只有一个页面与一个购买调用点；登录恢复只有一个消费契约 |
| 官方能力优先 | 裁定-5 落实点逐项核对：无平行组件／存储实现；`Conversations` 只补最小键盘包装，右键菜单不冒充官方能力 |
| 回指故事 | US-CLI-01/02/16/17/22/29/42/43/44/45/48/51/52/53/54/61/70/72/73/83/84/85 的前端判据逐条核对并附用例位置；通用工具确认不计入本期闭环 |
| 自动化 | `make check` 全绿；`node scripts/client-retirement-check.mjs` 通过；新增看守测试（表面梯、字面量棘轮、帧夹具比对、路由与退役矩阵）在列；前端 Vitest 默认测试集不超过 60 秒 |
| 内核 | `make guardrails` 通过；预算以 Q12 批准的口径为准 |
| 冷启动 | 实测 ≤3 秒且不劣于基线 |

## 6. 风险与回退

| 风险 | 应对 |
|---|---|
| 内核削减凑不够等量行 | 如实上报，由用户裁定是否上调；不为凑数删有效代码 |
| 网关令牌签发或凭证引导在真实账号下失败 | T2 在真机验证一次；失败即停并上报，不绕过 |
| 网关重签后旧令牌吊销失败 | 保留旧记录并显式上报；不静默双活，不将失败当成功 |
| 草稿建会话响应丢失 | 进入 `create_unknown`，不自动重放；提示刷新列表并披露可能产生空会话 |
| 通用工具确认仍需独立内核整改 | 本期不提供放行；后续计划先完成 HITL 计费轮生命周期设计并获批准 |
| 输入法组合回车被当作发送 | T4 用例看守（现有 Sender 已在组合态拦下回车，防回归） |
| 存量无模型配置或无空间归属的会话不可用 | 打开时模型 pill 显示「未设置模型」，首次发送前写入模型配置并补绑定 |
| 官方自动命名使列表标题在首轮后才出现 | 首轮前显示官方默认名；不做客户端临时标题 |
| `Conversations` 对「自定义空间及其会话」表达力不足 | T7 首步定稿映射；确实不足处用最小自定义项补，并在执行记录写明 |
| 去皮肤后旧设置值 | 读取忽略未知皮肤值，不报损坏（T8 加用例） |
| 离线冷启动被误判为会话失效 | T10 区分认证失效与传输／内核故障；`unavailable` 保留密文会话并给重试 |
| 用量无法可靠区分套餐内与资源包 | T0 先定归因口径；T11 无法归因时明确降级，不伪造分项 |
| 残留页面动作与真实能力不一致 | T12 以路由清单和 IPC 清单逐项审计；未实现动作删除或改为真实页面 |
| 旧实现以兼容分支或死代码保留 | 按 §3.1 逐项删除，T12/T13 静态门零旧引用；发现双轨即阻断，不以降级方式收尾 |
| 改动面大引入回归 | 按 T1→T13 顺序逐任务提交；每任务先红后绿；T13 全量门 |

## 7. 执行方式与提交纪律

- 执行分支 `feat/client-shell-chat-redesign-2026-11`，自基线末端切出，独立 worktree；不合并、不推送，完成后移交用户审。
- 提交遵循 Conventional Commits、中文说明、首行 ≤100 字符；`git add` 只写显式路径；不使用 `--no-verify`。

## 8. 本期不做

附件整体（US-CLI-59，P1）；壁纸与主题包（P2）；重命名／归档／删除会话（US-CLI-54 余项）；通用工具确认卡与确认回传（需独立 HITL 计费轮整改）；流式断线自动续传；会话搜索与命令面板；标签页面板；`@`／`/` 触发；字体大小档位；Windows 自绘顶条；专家选择器与能力启停界面（A-8 余项）；自动化／站点／Repo Wiki 新页面；季度付与团队套餐；“记住账号／记住登录态”勾选框；多账号列表与完整清理本地数据；边界-1 之外的任何内核新增。

## 9. 计划评审与裁定记录（2026-11-24）

两路独立只读评审（可行性与真源合规；需求覆盖与测试方案），主会话逐条核实后修订为 v1.1、v1.2；12 项裁定经用户逐项确认后修订为 v1.3；第三轮源码级审核后修订为 v1.4；新增六项问题经范围确认后修订为 v1.5；零双轨复审后修订为 v1.6。

| 级别 | 发现 | 处置 |
|---|---|---|
| 阻断 | 真实链路缺开轮与内核武装，登录态续期机制在设计里是空白 | 实测核实；增补 D3～D5、§2.1 全流程、Q12、T1；开轮端点补登记（D16） |
| 阻断 | 官方凭证存储明文落库，网关令牌会触凭证红线 | 用探针留下的临时库实测坐实；增补 D6、裁定-4、占位方案 |
| 重要 | 主题解读的事实陈述不完整（WorkDeck 画廊含壁纸组，壁纸主题本身换色系） | Q1～Q3 拆分，事实写全 |
| 重要 | 「已选空间不可更改」留了迁移路径却列为已定 | 移入 Q10 请用户裁定 |
| 重要 | 概览页退役后导入向导无设置入口；工具确认无承接；模型切换只测文案 | Q8 补常驻入口；v1.4 将确认卡移出本期；§2.6 改为五结果／四呈现 |
| 重要 | 流式帧夹具来源未定；历史与重放未衔接；失败类事件被忽略 | 夹具入库加比对看守；游标字段；§2.1.3 处理表 |
| 重要 | 进行中再发会被判无预检轮；首条消息跨路由丢失；确认卡不得带长期允许规则 | D-10；T5 路由合并；v1.4 确认回传随确认卡移出本期 |
| 重要 | 真链路冒烟前提不清、「不可用则走查」与总纲相抵 | D-9、T13 改为阻断上报 |
| 重要 | 折叠到 0 宽后红绿灯压展开钮、非对话页无拖拽区；折叠持久化与设备级载体冲突；外观移出设置页与 US-CLI-72 相抵 | §2.2 补避让量与拖拽区；D-2 改设备级；Q4 补回写 |
| 重要 | 附件：图片内联会被网关估算误判、路径信任边界未定 | 用户裁定附件整体留 P1，本期不做，问题随 P1 处置 |
| 裁定 | 用户补充「使用官方能力，不要过多自研」 | 增补裁定-5 与 §0.1.1：会话标题、会话列表、新会话空态、分帧改用官方或成熟实现；内核两处改动合并为单一机制（§2.1.2） |
| 次要 | 引用行号漂移、用语（新会话空态）、字号与圆角单源、冷启动测点、字面量棘轮范围、复选框、测试集时限等 | 已逐项订正 |
| 阻断 | 工具确认恢复会被已封账的计费轮 409 拒绝 | v1.4 将通用确认卡移出本期（边界-5），只保留暂停态；后续独立设计 HITL 计费轮生命周期 |
| 阻断 | Q9 懒创建与 T2/T3 任务链互相冲突 | v1.4 新增 §2.1.1 五态、`prepareDraft/ensureSession` 与 `draftId` 边界；T2/T3/T5/T13 同步 |
| 阻断 | T0 未覆盖 Q6～Q10 与新增状态／接口真源 | v1.4 扩展 §3/T0，新增 US-CLI-83 登记与冲突清零检查 |
| 重要 | `Conversations` 被误称支持右键与完整键盘导航 | v1.4 降级为点击菜单＋数字快捷键，只补最小键盘包装 |
| 重要 | 组织模型策略误用于所有会话；409 被误称“待应用”；SSE 选型与游标语义不全 | v1.4 限定组织空间，五结果／四呈现，选定 `eventsource-parser@4.1.3`，补齐历史游标与断线策略 |
| 重要 | 运行时认证缺少校验、票据头、重签吊销与实例生命周期；共享 `BrandSeal` 与认证页不动冲突 | v1.4 补 T1/T2 契约；T8 保留认证页印章，只移除外壳等使用 |
| 次要 | US-CLI-14 被误作通用工具确认；审核报告关联 §12 应为 §10；设备键跨账号语义不明 | v1.4 修正引用；`composer.last_model_id` 按账号键控，`migration.hint_dismissed` 明确为本设备所有账号一次性 |
| 重要 | 侧栏仍有分组、64px 折叠且无持久化；参考图含未实现导航 | v1.5 收口为 0 宽折叠＋现有四项无分组底部导航，不新增自动化／站点／Repo Wiki |
| 重要 | 计费套餐与图2/图3存在结构差距，且资源包归因不明确 | v1.5 增加用量浮层与个人套餐升级结构，只做月付／年付；分项不可靠时明确降级 |
| 重要 | 概览退役后仍有死链与空实现，失败被伪装为空态 | v1.5 新增 T12 路由／按钮/IPC 审计与 404 页 |
| 阻断 | 登录态持久化已存在，但冷启动先刷新后启动内核，导致恢复必断并误删会话 | v1.5 新增 T10：先引导内核、错误分类、generation 竞态、安全存储反馈 |
| 裁定 | 记住账号不做独立勾选，只缓存上次登录账号 | v1.5 登录成功自动写 `auth.last_account_email`，退出保留、后续清本地数据功能上线时删除 |
| 阻断 | Chat 旧状态、旧事件分发与内联输入区未明确删除 | v1.6 在 §3.1、T3/T4 明确旧符号零引用，reducer＋Composer 为唯一路径 |
| 阻断 | `chat:enter`、旧 hook 与旧发送签名未明确退役 | v1.6 删除旧 IPC／函数／hook，统一 `prepareDraft/ensureSession`＋对象参数发送 |
| 阻断 | 路由真源在 `App.tsx` 与 `routes.ts` 之间冲突 | v1.6 由 T6 创建唯一清单，T12 删除 App 内联路径与独立导航常量 |
| 重要 | 套餐可能形成多个页面与多套下单状态机 | v1.6 取消独立升级页，`/billing`＋`PlanPurchaseFlow` 为唯一页面与编排 |
| 重要 | `auth.restore` 邀请页消费点遗漏 | v1.6 邀请页改读 `authStore.restoreStatus`，业务页面零直接恢复调用 |
| 阻断 | 缺零旧引用与单入口验收 | v1.6 新增退役矩阵、`client-retirement-check.mjs` 与 T13 零双轨门 |

遗留：内核削减的目标行数要到 T1 首步盘点后才能确认；通用工具确认待独立 HITL 计费轮计划完成。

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

## 附录 B　新增参考截图事实（用户提供，2026-11-24）

| 图 | 可确认事实 | 本期边界 |
|---|---|---|
| 图1 | 深色侧栏；自动化／扩展／知识库／站点／Repo Wiki／更多为无分组底部导航；头像行右侧有速度计与设置齿轮 | 只借鉴无分组底部布局与账户区用量入口；现有四项导航，不新增无页面支撑功能 |
| 图2 | 速度计打开“我的用量”；展示套餐内 Credits、资源包、刷新日期与查看详情 | 展示可可靠归因数据；资源包无法归因时明确降级，不伪造分项 |
| 图3 | 升级套餐页；个人／团队切换、连续包月／季／年、套餐卡片与订阅状态按钮 | 只做个人套餐、月付／年付与真实套餐字段；不照搬季度付、团队套餐和商业文案 |
