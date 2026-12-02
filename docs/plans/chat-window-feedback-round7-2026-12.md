# 聊天窗口第七轮反馈整改计划（2026-12-02）

> 状态＝**已实施并合入 main（2026-12-02：3af3472／8a0db07／b1500f3／66011c7）**｜四泳道 r7-a/b/c/d（Qoder 新会话＋worktree 隔离；A 收尾因会话运行时失败由主会话接手）｜合并后 main 门绿：前端 115 文件/882 用例、tsc、kernel-lint、内核定向 102、预算/禁用词/依赖方向/退役门；内核全量 e2e/哨兵红＝dev 账号库 schema 滞后的既有环境红（main 基线同用例复跑归因），待获批迁移/重建｜参考基准＝WorkDeck 旧仓 `/Users/flonchou/Code/GitCode/lthink/workdeck`（只读取证，不搬其能力）｜真机走查待用户（Cmd+Q 完全重启）。

## 0. 反馈七项与截图对应

| # | 反馈 | 截图 | 归因域 |
|---|---|---|---|
| 1 | 折叠效果仍不满意（图1全局收起/图2展开/图3某组展开 三态） | 图1~3 | 执行链分段与折叠 |
| 2 | 外观设置应参考图4（子菜单：语言/主题/字体大小） | 图4 | 账户菜单外观入口 |
| 3 | 新建任务页顶部不要标题行；开场语不应与输入卡分离悬在上方 | 图5 | 空态布局 |
| 4 | 用户气泡文字仍未垂直居中、底部空白多 | 图6 | 用户气泡渲染 |
| 5 | 上传文档不显示；应参考图8（附件条在气泡外上方） | 图6/图8 | 附件投影与槽位 |
| 6 | 执行失败的轮无法收起，应与成功交互一致 | 图7 | 链级折叠状态机 |
| 7 | 失败轮看不到 LLM 最终回复 | 图7 | 最终回复口径 |
| 8 | 上传附件内置工具（read_attachment）第一次仍读不到 | 口述＋DB 直证 | 附件服务可见性 |

## 1. WorkDeck 源码事实摘录（路径相对 `client/src/`）

- **F1 链级折叠头仅终态在位**：忙态（streaming／挂起等待／在途成员）不渲染链级头、链体恒展开；运行中语义由消息流末位状态行「正在思考…」单独承载。`features/workspace/messageRender.tsx:2637-2716、2853-2865`。
- **F2 折叠头形制**：状态点（色调与收尾词同源）＋「已完成/已中断/已失败/已收尾 · 耗时 X」＋细箭头；**收起态箭头隐藏**（`cotToggleHidden`）；收起态头与正文之间以**分割线**分界（`cotWrapDivider`）。`messageRender.tsx:2754-2770`。
- **F3 最终答复在链外**：`answerText`/`replyParagraphs`＝**无工具轮**的正文 concat，折叠态仍可见；有工具轮的正文＝`round_summary` 入链、随链折叠。`features/kernel/assistantChain.ts:95-110、153-180、263-268`。
- **F4 段结构**：连续链轮跨迭代合并、**叙述处断段**；段内＝思考行＋工具行（同 `roundId` 归组，同轮多思考不裂组）；段头＝状态词六档闭集（正在思考/处理中/已处理/已失败/已中断/已结束）＋计数副串「已执行 N · 失败 M」（**仅已结算往返计数**；canceled 计执行不计失败）；单行段无段头平铺；**HITL 卡＝一等独立行，不归组不折叠**（挂起交互卡与已决回执同位翻态）。`messageRender.tsx:504-531、852-1032、2453-2618、2510-2521`。
- **F5 段级默认开合**：忙态/在途且**含尾行**的段展开、历史段收起；用户显式开合优先、不被后续帧覆盖。`messageRender.tsx:2700-2716、2797-2798`。
- **F6 用户消息**：附件条在 **Bubble header 槽（气泡背景之外）**贴右对齐；用户正文＝纯文本 mention 渲染（**不走 markdown**）。`features/kernel/KernelChatPanel.tsx:521-528`。
- **F7 空态**：问候＋时段问句双行 hero 与居中发送框**同簇**（`globalWelcome`），无会话标题行。`KernelChatPanel.tsx:1019-1035、2553-2559`。
- **F8 外观子菜单三行**：语言（置灰占位＋Tooltip「即将上线」）／主题（右显当前主题名，点击开画廊）／字体大小（右显当前档，三级子菜单：档名＋px 提示＋勾选）。`features/shell/ClientShell.tsx:1217-1245`。WorkDeck 字号 12–16 经 `zoomFactor=fontSize/14` **整体缩放**（`stores/settingsStore.ts:36-48`）——我方维持六轮裁定「仅对话区」，不搬整体缩放。
- **F9 无轮账本回落**：`roundId` 缺席（云端 harness 数据）时回落「thinking 开组」既有行为。`messageRender.tsx:854-856`。

## 2. 我方根因（对照当前树代码）

- **R1（项1）**：第六轮把 thinking 独立成段，与工具组交替碎列（图7 的「深度思考/已执行1」交替）；WorkDeck 思考行在**组内**。落点 `pages/chat/UWorkChatProvider.ts deriveRounds`、`blocks/ProcessBlocks.tsx`。
- **R2（项1）**：组头缺状态词与失败计数（WorkDeck「已处理 · 已执行 4 · 失败 1」）；链级头收起态箭头常显、无分割线。落点 `ProcessBlocks.tsx TurnHeader/ToolGroup`、`chat.css`。
- **R3（项6）**：`Blocks.tsx AssistantMessageView` 的 `showProcess = processOpen || !hasTail` 兜底在「无尾部内容」时**强制展开**，失败轮恰无尾部 text → 箭头点击无效。终态弱文字在 segments 之外、不计入 tail。
- **R4（项7）**：最终回复口径＝「最后过程段之后的 text 游程」；失败轮若正文在中段（其后仍有 thinking/tool）即被折叠吞掉。WorkDeck 口径＝无工具轮正文恒链外。我方块投影**无轮界标识**，需 T1 取证内核信封是否携 invocation/round 标识再定真轮界或近似口径。
- **R5（项4）**：用户正文走 XMarkdown，段落/空行机制撑高气泡（第六轮仅归零 p margin 未除根）；WorkDeck 用户正文纯文本。落点 `blocks/Blocks.tsx UserMessageView`、`chat.css`。
- **R6（项5）**：附件卡当前在气泡**内**且图6 完全不显示——投影 `main/chat-snapshot.ts:254-261` 依赖 refs 映射关联 attref；本地发送块状态/`MessageAttachmentList` 状态门亦可能拦截，需 T1 取证。槽位改 header 槽外置贴右（F6）。
- **R7（项3）**：`uw-chat-head` 空态仍渲染「新会话」标题行；hero 在 `body flex:1` 内单独居中，与输入卡/网格分离成大空隙。落点 `pages/Chat.tsx`、`chat.css`。
- **R8（项2）**：第六轮删子菜单改直开弹窗，与参考图4 不符；字号段在画廊内而非菜单。落点 `components/AccountMenu.tsx`、`AppearanceGallery.tsx`。
- **R9（项8＋项5 同根，DB 只读直证 2026-12-02）**：会话 `1dcf961d…`（图6/8 同会话，12-01 19:17 UTC＝12-02 03:17 本地）用户消息含 `[附件] …（attachment_id=c9f7299da4b3e3fd74ea1083，text/markdown，6183 字节）` 文本行但**无 attachment 块**；03:17 四次 `read_attachment`：首调 `range` 传数组被官方 schema 拒（模型入参形态），其后三次裸 ID 均回「附件不存在或对当前账号不可见」＝`AttachmentService.get` 返回 None（`attachment_tool.py:140-142`）。跨全部账号 `platform.db business_chat_attachment` **无该 ID 登记行**（最近登记停在 12-02 02:35 本地，早于本次上传）——登记曾成功（否则无 ID/字节数进附件行），行事后丢失。怀疑草稿→会话绑定链：`chat_store.py:303 migrate_owner`（同事务迁 dispatch 与 draft 附件）未命中该行的 draft owner，或绑定后 draft 清理误删；UI 附件卡不显示同根（`list_owner(session)` 空）。T1 核 migrate_owner/清理路径与 pick 时 owner 解析（`main/attachments.ts resolveOwner`）定案。历史会话（12-01）另见模型传 `attref_` 前缀被拒（五轮已立裸 id 契约＋指引，属模型行为不另修）。

## 3. 任务拆分（串行）

- **T1 取证（只读）**：① engine.db/platform.db 只读核对图6/图7 会话的块序、附件 ref/状态与 `business_chat_attachment` 登记归属，定 R6 不显示与 R9 首读失败根因（服务快照 vs 草稿迁移重键）；② 核 `shared/chat-events.ts` 信封与内核投影是否携轮/invocation 标识（定真轮界可行性）；③ DOM/样式量测气泡撑高来源确认 R5。结论回写本计划 §2 后再动代码。
- **T2 分段重排**：`deriveRounds` 改「连续 thinking/tool/permission/ask 游程＝一个组（思考为组内行）、text 断段」；最终回复口径按 T1 裁定（真轮界：投影补 round 标识先登记 software-design；无标识近似：尾部游程＋失败轮错误原因卡兜底）；组头＝状态词＋「已执行 N · 失败 M」（已结算计数）；单行组无段头平铺；**已决 HITL 回执 inline 卡**（图2 形态＝已确认/回答后回执；挂起交互卡维持发送框上方槽，用户裁定不翻案）。
- **T3 链级折叠状态机**：链级头仅终态在位；收起态箭头隐藏＋头/正文分割线；忙态无头、链体恒展开、末位「正在思考…」状态行；**删除 `!hasTail` 强制展开兜底**（失败轮可收起，终态弱文字/notice 常显）；段级默认开合＝忙态且含尾行段展开、用户显式优先。
- **T4 用户消息**：正文改纯文本 `pre-wrap`（限高详情弹窗保留 markdown）；附件条移 Bubble header 槽外置贴右；按 T1 根因修投影/状态门。
- **T4b 附件首读＋卡不显示（项8/项5 同根）**：按 T1 定案修草稿→会话附件归属迁移/清理链（`chat_store.migrate_owner`／绑定后清理／pick owner 解析），修后端须跑 `make kernel-test`＋哨兵；投影补 attachment 块以登记行为准（登记缺失时附件行不得注入模型上下文，fail-closed 于执行边界）；`range` 数组形态属模型入参偏差，工具描述补「range 为对象非数组」一句指引（不改 schema 兼容层）。
- **T5 空态**：空态不渲染会话标题行（拖拽区改挂空态顶部条，保留 `uw-drag`）；hero＋输入卡＋预置网格同簇垂直居中（hero 紧贴输入卡上方）。
- **T6 外观入口**：恢复外观子菜单三行＝语言（**置灰占位＋Tooltip「即将上线」，用户裁定加**）／主题（右显当前名→开弹窗）／字体大小（右显当前档→三级子菜单：小/标准/大＋px 提示＋勾选）；画廊删字号段（设置外观页同步）；字号存储/IPC/仅对话区缩放链路沿用第六轮。
- **T7 收尾**：既有测试同步新契约（rounds/ChatView/askuser/AccountMenu/AppearanceGallery/Chat）；`make client-check`＋前端测试＋guardrails（doc-links 既有红单独归因不捆修）；设计回写 client-ui.md／chat-window-redesign-2026-11.md／software-design.md（链口径、空态、外观入口、字号入口）；真机走查清单交用户（Cmd+Q 完全重启）。

## 4. 裁定记录（2026-12-02 AskUserQuestion）

- **Q1 HITL 卡位置**：图2 的 inline 卡＝**已确认/回答后的回执**，非挂起卡。裁定＝已决回执链内 inline；挂起权限/问答卡维持发送框上方槽（不翻案）。
- **Q2 语言置灰占位行**：加（沿参考图4 与「更新日志」置灰先例）。
- **Q3 计划批准**：用户先自行审核本计划；另报项8（附件首读失败）已入 §0/§2 R9/T1/T4b。**开工待用户显式批准**。

## 5. 验收与风险

- 验收回指：图1 三态折叠（收起＝头＋分割线＋链外最终回复；展开＝叙述夹间＋组头计数；组展开＝思考/工具行）；失败轮可收起且原因可见；附件条气泡外贴右；气泡单行贴内容垂直居中；空态无标题行、hero 贴输入卡；外观子菜单三行与字号勾选。
- 风险：我方无轮账本时「连续游程归组」与 WorkDeck 真轮界（同轮多 thinking 不裂组）存在形态差异——以 F9 回落行为为据登记差异，不伪造轮界；失败轮最终回复若数据内确无正文，则以错误原因卡如实承载，不虚构答复。