# 聊天窗口整改轮计划（2026-12-01 批准 v2；T3 起为续作指令）

仓库 `/Users/flonchou/Code/GitCode/uwork`，分支 `feat/chat-window-feedback-2026-12`（基于 main=1eb354c）。文档与代码注释一律中文；Conventional Commits（首行 ≤100 字符），内核/UI/桩分批提交，不推送。

## 背景与 12 项走查问题

1. 附件图标进输入框内（左组）
2. 「选择工作空间」样式修整（留框下）；「切换成功，下一轮开始生效」提示移除
3. 用户消息「复制/编辑」改气泡下方 icon 按钮，默认隐藏（hover/焦点显现）
4. 发送后 LLM 无即时反馈、无加载动画（根因＝内核 dispatch_started 被计费武装门控）
5. HITL 确认卡改参考样式（逐请求独立卡＋「拒绝/允许一次」）
6. 发送框增「权限模式」选择器，三档，默认自动审批
7. 顶栏去模型/工作空间/状态文字；绿点换工作空间图标；状态改动画 icon
8. 模型切换成功不提示（第 2 项同源），失败走 toast
9. 发送框价格显示整块移除（含「价格未配置」）
10. 思维链/执行链按轮结构聚合成参考样式（中间回复入组、最终回复平铺）
11. 聊天窗口计费/积分展示全部移除（轮次账本轮询保留，仅回填权限到期）
12. 工具行摘要全量截断披露（目标值/正文类参数可展开看全文；权限卡维持脱敏）

## 已裁定关键口径（真源＝设计登记，冲突时先改登记再实现）

- `docs/design/chat-window-redesign-2026-11.md`：§5.3 轮结构聚合、§5.4 披露口径、§10.5 权限卡逐卡两键、§17「2026-12-01 整改轮界面登记」
- `docs/design/software-design.md`：§8.4 末尾「权限模式档位」（三档映射/切换路由/缺省档）、§8.5 L4（bypass 白名单收窄）、§4 路由表两条新端点
- `docs/design/glossary.md` A.3：文案红线——自动审批＝「工作区内自动放行，其余按规则确认」（不得写「检测到风险才询问」，官方 accept_edits 是规则式非 AI 分类器）；完全访问**不得写**「完全不再询问」（内核预置 deny/ask 规则仍生效）；dont_ask/explore 不上 UI

## T0~T2 已完成（勿重做）

| 提交 | 内容 |
|---|---|
| 34dd411 | T0 设计登记（上列三文档全部 2026-12-01 章节） |
| d6842b7 | T1 `uwork_kernel/billing_gate.py`：`chat_dispatch_started` 移到 `armed()` 之前，未武装运行时同样发射（第 4 项根因）；`test_chat_round.py` 未武装用例更新 |
| 37a6eb3 | T2 内核权限模式：`PATCH /v1/chat/{session_id}/permission-mode` 路由（chat_router）＋`permission_mode.py` 服务六态＋`permission_gate.py` 进程内密钥（bypass 唯一放行，`/schedule` 无豁免）＋`OfficialClient.update_session_permission`＋send 载荷 `permission_mode?`（新会话缺省 `accept_edits`；`model_dump_json(exclude_none=True)` 保旧 dispatch 行幂等）＋snapshot 增 `permission_mode`；测试 `tests/test_permission_mode.py` 14 项 |

## T3 桥接层

1. `src/main/chat.ts`：仿 `chat:setModel` 新增 `ipcMain.handle("chat:setPermissionMode")` → `kernelFetch PATCH /v1/chat/{session_id}/permission-mode`；409/422/404/502 结构化透传（`detail={code,message}`）。
2. `src/preload/index.ts`：`chat.setPermissionMode({sessionId, permission_mode})`。
3. `src/main/chat-snapshot.ts` `projectSnapshotForRenderer`：**快照白名单加 `permission_mode`**（不加 renderer 看不到当前档）。
4. renderer：`pages/chat/UWorkChatProvider.ts` `ChatSendPayload` 增 `permission_mode?: "default"|"accept_edits"|"bypass"`（内核 extra="forbid"，值域仅三个）；`useActiveChat.ts` send 透传；当前档从 snapshot 回显（draft 默认 `accept_edits`）；settings `last_permission_mode` 持久化（仿 `setLastModel` 全链）。

## T4 Composer 重排（项 1/2/6/8/9）

`components/ChatComposer.tsx`＋`chat-composer.css`：
- 卡内工具行左右两组：左＝附件图标＋新 `components/PermissionModePicker.tsx`；右＝ModelPicker＋发送/停止圆钮。删 `.uw-composer-below` 附件按钮、删 `ModelPriceHover`/`showModelPrice`。
- PermissionModePicker：chip 触发器＋三档下拉（图标＋标题＋官方语义描述＋勾选；完全访问红色警示＋首切二次确认）。运行中/等待确认置灰提示「轮次结束后可切换」不发请求；切档 409 同文案 toast。
- `pages/Chat.tsx changeModel()`：成功只 `rememberModel`；失败 antd `message.error`；删 `modelNotice` 状态、常驻文本行、`.uw-chat-model-notice` 样式。
- `WorkspacePicker` 留卡下不动，只修 `workspace.css` chip。

## T5 顶栏（项 7）

`Chat.tsx` 顶栏＋`chat.css`：删 `.uw-chat-head-meta`；绿点换 `components/WorkspaceIcon`（无空间回退 `FolderOutlined`）；右侧状态动画 icon（running 主色脉冲 / awaiting_permission 警示脉冲 / waiting_admission 中性脉冲；空闲不渲染；aria-label 保留语义；keyframes 进 chat.css，token 零色值字面量）。编辑锁横幅保留。

## T6 用户消息操作（项 3）

`pages/chat/blocks/Blocks.tsx` `UserMessageView`：文字按钮 → 气泡下方 icon 按钮（CopyOutlined/EditOutlined；保留 title、editLocked 置灰、复制失败 2s 提示）；默认 `opacity:0`，容器 `:hover`/`:focus-within` 显现。

## T7 HITL 权限卡（项 5）

`pages/chat/PermissionCard.tsx`：逐请求独立卡（标题＋风险/范围＋脱敏摘要＋「拒绝」「允许一次」两键，允许一次红色主按钮）；逐卡点击只写本地 decisions，**全部决定后一次 `onSubmit(全部 decisions)`**——官方 resume 协议整包原子校验，严禁逐卡部分集合发送（409）；头部保留到期＋打断；hard-deny 只读；submitting 防重；保留空闲聚焦首决策按钮（复审 P2-1）。

## T8 执行链轮聚合（项 10，最大项）

- `pages/chat/UWorkChatProvider.ts` 纯函数 `deriveRounds(blocks)`：一轮＝`[thinking…][text…][tool_call…]→[tool_result…]`，切轮＝`tool_result` 批次后首个 thinking/text 块；**含工具轮 text＝中间回复入组**；**末轮（无工具）text＝最终回复平铺**；运行中 text 先平铺、出现 tool_call 后降级入组。配 jsdom 单测。
- 新 `pages/chat/blocks/StepGroup.tsx`：组头「执行工具 N 次，其中 M 次失败」/「已思考」；行＝状态图标＋标签＋` · `＋单行截断摘要，思考行与工具行同一视觉规格；运行中组展开、收口折叠、终态全折叠；行点击展开思考/命令/输出全文（灰底代码块）。`Blocks.tsx` 移除 `Think`/`ThoughtChain`；`chat.css` 清 `.ant-think` 覆写。
- `src/main/chat-event-projection.ts`：`summarizeToolInput` 改截断披露（目标值与正文类参数截断约 80 字符）；`ProjectionState` 增 `TOOL_RESULT_TEXT/DATA_DELTA` 累积缓冲，随 `chat_tool_result_summary` 发出结果正文（字节上限）。**红线：`requestDigestOf` 不动；`chat_permission_request` 摘要维持脱敏。**

## T9 计费展示移除（项 11）

`Blocks.tsx` 删 `RoundSummaryView` 渲染；删 `pages/chat/RoundSummary.tsx`＋样式＋`onRoundRefresh` 链；`Chat.tsx applyRoundSummary` 只留 `expires_at` 回填权限块，清 billing 写入分支；`useRoundPolling` 保留。

## T10 发送即时反馈（项 4 UI 半边）

`Chat.tsx`：draft 占位纳入 composer 状态派生（发送即显「正在生成回复」）；活跃 lifecycle 且无可见块的助手消息渲染三点脉冲动画。`useActiveChat`/`ipcSseFetch` 等待器契约不动。

## T11 桩同步＋走查＋门禁

- `preview/main.tsx`：`chat.setPermissionMode` 桩、snapshot 带 `permission_mode`、聚合组种子（含中间回复与全文展开）；dispatch 桩保持 60ms。
- 走查：preview 桩（vite 只绑 IPv6，用 localhost）＋ agent-browser 无头截图逐项核对 12 项。
- 门禁：`make client-check`、`make kernel-test`、`make kernel-lint`、`pnpm smoke:chat`、`make guardrails`。

## 基线红（干净树复现，登记后继续，勿修）

- kernel-test 全量：6 failed（e2e_chat_redesign interrupt / official_skeleton / official_stream_frames / round_recovery / runtime_auth×2）＋ test_sentinel 4 ERROR（LocalSchema）＝ main 既有；T2 相关 128 项须保持全绿。
- guardrails GUARDRAIL-12 docs/reports 资产断链＝既有；GUARDRAIL-06/14/16 必须绿。

## 铁律

渲染层禁导入 electron（经 preload）；main 是事件/快照投影唯一出口；不自研权限判定（官方 PermissionEngine 语义）；修到机制层不打补丁；实现与登记冲突以登记为准或先改登记。
