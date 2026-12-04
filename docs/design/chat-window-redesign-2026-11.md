# 客户端聊天窗口重设计（2026-11）

> 文档角色：客户端聊天窗口目标交互、消息模型、传输、HITL、计费轮、附件、编辑重发与永久删除设计｜状态：已实施并验收（2026-12-01，分支 feat/chat-window-redesign-2026-11）｜日期：2026-11-29
> 上游：[client-ui.md](client-ui.md)、[client.md](client.md)、[software-design.md](software-design.md)、[architecture.md](architecture.md)
> 范围：客户端聊天窗口及必要的内核、云端契约。本文不含实施任务、代码、测试夹具或迁移步骤。
> 契约纪律：新增接口、表和状态在实施前先回写 `software-design.md`；官方接口以官方实现为真源。

---

## 1. 核心决策

1. **唯一执行标识**：AgentScope 官方 `reply_id` 贯穿执行、HITL、计费、审计和 UI；`client_message_id` 只是发送/编辑重发的幂等键。
2. **单次发送命令**：renderer 生成 `client_message_id`，main 校验并透传，调用内核 `POST /v1/chat/send`；内核在同一命令内完成幂等检查、草稿建会话、附件迁移、官方 dispatch 和状态落库。
3. **官方起点预检**：官方 `/chat/` 创建回复并发出 `REPLY_START` 后，计费中间件用官方 ID 预检；通过后才允许模型/工具调用。
4. **内核产品边界**：renderer 只经 preload/main IPC 访问内核产品面。send、snapshot、history、model switch、edit-and-resend、resume、interrupt、round read、attachment、session/space delete 均由内核产品端点提供；main 不直读本地库、不直调云端计费、不直读官方历史/状态。
5. **官方原始链路不被旁路**：agent middleware 只做计费与生命周期，不丢弃或替换官方事件。官方 `engine.db` 收到的工具输入、结果、ASKING/ALLOWED/FINISHED 状态保持完整。
6. **main 是安全投影边界**：main 直接 relay 官方 SSE，但在 IPC 出口把原始工具输入/结果、权限请求和未知字段投影为 renderer 安全事件；历史快照也在 main 投影后才进入 renderer。
7. **本地执行、云端准入**：会话正文、HITL、附件和路径只留在本地；云端只保存计费/准入/轮次元数据，不提供跨设备会话续跑。
8. **官方持久状态是 HITL 真源**：权限决定只依据官方 session status、消息历史中的工具状态/结果判定；不读内存 replay log，不建权限决策表。
9. **先校验、再准入、后恢复**：resume 先原子校验全部决定，再获取云端执行容量，最后调用官方 `/chat/`；决定广播不等于 applied。
10. **同轮续跑**：挂起保持财务 open、释放执行容量；恢复复用官方 `reply_id` 和冻结快照。
11. **统一封账与启动恢复**：所有终态只经 `RoundCloseCoordinator` 和现有 `business_settle_outbox`；启动时 `RoundRecoveryService` 核对非终态 pending。
12. **一个有界活动聊天槽**：renderer 同时只持有一个自持有界 MessageInfo store（沿用 useXChat.MessageInfo 语义）和一个官方 AbstractChatProvider/XRequest 装配的 Provider；外部切换会话先 abort、清空、加载安全快照，再挂流。（R-20，2026-11-30 审查裁定：官方 useXChat 首块销毁重建 loading 占位＋过滤 loading 的实现与「relay 先归并占位再合成完成」不可调和，故 store 由 renderer 自持有界持有，Provider/XRequest 仍官方复用。）
13. **附件引用表为唯一真源**：UI 按官方消息块 ID 关联附件，不信任文本前缀；模型通过官方 Toolkit 工具 `read_attachment` 按需读取。
14. **一次操作一张 grant**：附件添加、预览、系统打开、预览联网共用一张 grant 表；nonce 唯一、原子消费、绑定文件身份，preview_network 还绑定目标 URL。
15. **编辑后截断重发**：用户消息可复制、重新编辑；确认后在内核串行锁内截断该消息及后续上下文，以新 `client_message_id` 重新发送。官方存储先截断，renderer 在新发送被接受前保留稳定旧视图；编辑期间关闭 relay，快照必须等待编辑锁并完成恢复后才能返回。
16. **永久删除不可恢复**：任务和工作空间支持永久删除；回收站作废，只保留归档与永久删除。空间删除级联删除其下任务；默认空间随归属任务删除；组织空间只归档。
17. **官方 UI 能力优先**：Ant Design X、x-sdk、x-markdown 直接复用；XCard 仅做隔离探针。
18. **聊天页操作收敛**：聊天窗口不显示“消耗明细”链接；LLM 回复消息下方不显示操作按钮；用户消息只显示复制与重新编辑。

### 明确删除

- dispatch 前开轮端点、自生成计费 ID、双 ID 映射、prepare/dispatch 两阶段发送。
- 独立权限决策表、独立执行状态 outbox、内存 replay log 判重。
- 内核 agent middleware 中的 renderer 安全投影器。
- 主进程轮询服务、产品 `chat:roundStatus` 事件、main 直读官方历史/状态。
- 中间件/interrupt 各自直接 close。
- 附件 manifest 独立读写、文本前缀解析、长期 grant、未绑定 URL 的 preview_network。
- 多 Provider 缓存、后台 renderer 聊天流、无界 chat store 缓存、全局无范围 drop/paste。
- 30 天回收站、空间软删作为产品生命周期；旧字段可保留但不再使用。
- `DELETE /v1/chat/{session_id}` 重复端点；会话删除统一走 `/v1/sessions/{session_id}`。
- LLM 回复消息操作按钮、聊天窗口“消耗明细”链接。

---

## 2. 证据基线与当前根因

| 来源 | 已验证能力 | 限制 |
|---|---|---|
| AgentScope 2.0.12 | 官方 `reply_id`、status、HITL、`/chat/` resume、interrupt、Toolkit/PermissionEngine、消息状态持久化 | 不管 UWork 计费、附件、IPC；内存 replay log 不是持久决定真源 |
| AgentScope 删除 | `DELETE /sessions/{session_id}` 永久删除 session/message，清总线与会话 offload；Leader 专家团级联 | 无产品工作空间概念；`purge_session` best-effort；共享 `data/` 不按会话删除 |
| AgentScope 编辑 | 公开 `StorageBase.delete_message/update_session_state` 可逐消息删除、更新 AgentState；公开 `MessageBus.log_trim/registry_drop` 可清 replay/cursor | 无 HTTP 截断端点、无原子 truncate-after；产品需在官方会话锁内串行编排、锁定快照并持久化 dispatch intent |
| Ant Design X 2.10.0 | Bubble.List、Sender、Think、ThoughtChain、Actions、Attachments、FileCard、Welcome、Prompts、XProvider | 不提供业务状态/权限/计费 |
| x-sdk 2.10.0 | `AbstractChatProvider`、`XRequest.fetch`、`MessageInfo` 类型与 `setMessage/setMessages` 工具 | 无公开 chat store destroy；store 由 renderer 自持有界持有（R-20 单活动槽） |
| x-markdown 2.10.0 | DOMPurify、`escapeRawHtml`、`hasNextChunk`、稳定组件映射 | 原始 HTML 转义与自定义原始标签扩展互斥 |
| x-card 2.10.0 | A2UI v0.9、catalog、数据绑定、action | 仅探针 |
| Electron | dialog、webUtils、shell、protocol.handle | 不替代路径策略/引用登记 |

### 2.1 官方与竞品依据

- AgentScope `POST /sessions/` 可在首次回复前创建并返回服务端 `session_id`；同一 `(user_id, agent_id, workspace_id)` 重复创建会复用 session。UWork 草稿使用确定性官方 `workspace_id` 解决创建响应丢失后的恢复。
- `reply_id` 在 `ReplyStartEvent` 才生成；普通 `/chat/` 返回 `queued/queue_item_id`，不返回 reply_id。
- `AgentState` 与回复消息持久化工具状态；`awaiting_permission` 由持久化 ASKING 工具调用推导。官方没有额外 `sync_state`。
- `UserConfirmResultEvent` 在 agent 校验前广播；崩溃窗口只能以重新读取后的官方持久状态决定“重放”还是“已应用”。
- 官方 SSE 数据帧不带 replay cursor；cursor 仅由历史快照返回。活动流使用 `stream_id+seq`，历史 cursor 只做重连屏障。
- 官方 `SessionService.delete_session` 会取消在途、删 session/message、清总线、best-effort 清会话 offload；SQL storage 的 session 与 message 删除在同一事务。
- 官方 `LocalWorkspaceManager` 默认 `PER_AGENT`，UWork 未覆盖该策略；`Workspace.reset()` 会清整个 agent 工作区，不能用于单个产品空间/任务删除。
- 官方 `purge_session` 只删 `sessions/{session_id}`，不删共享 `data/` 内容寻址文件；共享 blob 回收须另立引用计数 GC。
- 竞品文件限制不统一：ChatGPT 文档上限 512MB、文本 2M tokens；Claude 文件代码执行上传/下载上限 30MB；Open WebUI 默认不限制文件数量，管理员可配置大小与附件数。引用式本地附件没有上传复制成本，固定 1GB 提示不是安全边界。
- 允许延迟显示：官方消息、HITL 权限卡、附件状态立即展示；云端金额、closing、容量状态可延迟，但不推断执行终态。

### 2.2 当前根因

| 根因 | 表现 | 目标对策 |
|---|---|---|
| main 直调官方 `/chat/` 与旧开轮端点 | 两套 ID、预检时机错误 | 单次内核 send，REPLY_START 后预检 |
| 本地轮恢复靠内存 | 重启丢失 open 轮 | pending reply + RoundRecoveryService |
| HITL 载荷只剩 notice | 无法同轮恢复 | permission 块 + 官方持久状态判重 |
| 官方事件与 renderer 安全边界混淆 | 原始路径/工具输入可能泄漏 | main 出口投影，官方原始链路不动 |
| 流连接无状态协议 | 无游标、代际、去重 | 历史 cursor + stream_id/seq |
| 全局布尔代替块状态 | running 决定最后块 streaming | 块级 stream_state |
| 计费轮与挂起错位 | 生成器退出即 close | 事件感知生命周期 + 统一 coordinator |
| 附件能力空缺 | 无登记/失效/预览/清理 | 附件表 + 官方工具 + 单次 grant |
| 用户消息不可编辑 | 只能复制或重发整段 | dispatch intent + 官方公开 storage 截断重发 |
| 永久删除未实现 | 空间软删无路由、会话无产品 cleanup | 官方 session delete + UWork 关联/附件/记忆级联 |
| Markdown 安全不足 | HTML/链接/代码/表格无统一策略 | 默认转义、白名单 |
| Provider 重叠 | ConfigProvider 内嵌 XProvider | 根 XProvider |
| 错误伪装空/成功 | 历史异常回落空数组 | 外层查询错误 |
| 重试危险 | unknown 后自动重发 | 幂等 send/edit + 显式 reconcile |

---

## 3. 系统边界与数据所有权

```text
renderer
  → preload
  → main IPC proxy / official SSE relay / renderer 安全投影
  → 内核产品面
      ├─ 官方 /chat/、/sessions/*、/agent/、/credential/*
      ├─ 官方公开 StorageBase（edit-and-resend 截断/state 更新）
      ├─ 云端计费/准入/轮读
      ├─ platform.db
      └─ 官方 engine.db（经官方服务/storage）
```

| 数据 | 唯一真源 | 说明 |
|---|---|---|
| 官方消息、会话、HITL、工具状态 | AgentScope `engine.db` | 原始事件完整持久化 |
| 发送/编辑幂等与草稿映射 | `business_chat_dispatch` | client_message_id、operation、anchor/target、session/agent/bind、queue/reply |
| 产品执行轮 | `business_pending_reply` | 官方 reply_id、准入、run_state、local_version、close intent |
| 财务关闭 | 现有 `business_settle_outbox` | finished_reason+stop_reason |
| 财务批次 | 云端 `business_settle_batch` | open/closing/closed、金额、快照、execution_state、state_version |
| 附件元数据与消息引用 | `business_chat_attachment` + `business_chat_attachment_ref` | 元数据按 owner 管理；消息/块引用支持多对多与安全截断 |
| 一次性授权 | `business_attachment_grant` | nonce、operation、target hash、preview session |
| 删除审计 | `business_audit_outbox` | session.deleted/space.deleted，元数据级 |

不建第二份可写真源；缓存、manifest、导出物均为投影。

---

## 4. 内核产品端点

| 方法 | 路径 | 责任 |
|---|---|---|
| POST | `/v1/chat/send` | 单次幂等发送；含 client_message_id、owner、text、model、space、attachment_ids、permission_mode?（新会话落档，缺省 accept_edits） |
| GET | `/v1/chat/dispatches/{client_message_id}` | 查询发送/编辑状态 |
| POST | `/v1/chat/dispatches/{client_message_id}/reconcile` | 核对官方 queue/history 与截断进度；确认未接收后才恢复，不盲目重发 |
| GET | `/v1/chat/owners/{owner_type}/{owner_id}/dispatches/pending` | 重启后核对未完成发送/编辑 |
| POST | `/v1/chat/{session_id}/messages/{message_id}/edit-and-resend` | 截断目标消息及后续上下文并重新发送 |
| GET | `/v1/chat/{session_id}/snapshot` | 官方历史+cursor+status+当前 round+附件+model_id+permission_mode+编辑恢复状态；编辑锁内返回稳定快照 |
| GET | `/v1/chat/sessions` | 官方会话列表与内核空间/绑定/归档/本地删除阻塞原因的聚合输入 |
| GET | `/v1/chat/{session_id}/history` | 官方历史分页；参数 before/limit |
| PATCH | `/v1/sessions/{session_id}/model` | 按 model_id 解析配置并切官方会话模型 |
| PATCH | `/v1/chat/{session_id}/permission-mode` | 切换交互会话权限档（2026-12-01 整改轮登记）；bypass 唯一放行通道，`/schedule` 与官方直连入口维持 403（software-design §8.5 L4） |
| POST | `/v1/chat/{session_id}/resume` | 多工具原子 resume |
| POST | `/v1/chat/{session_id}/answer` | AskUser 问答原子回投（2026-12-01 五轮反馈登记；编排见 §10.6；体态六态同 resume，HTTP 恒 200） |
| POST | `/v1/chat/{session_id}/interrupt` | 官方 interrupt + 统一封账 |
| GET | `/v1/chat/{session_id}/rounds/{reply_id}` | 内核聚合轮读 |
| POST/DELETE | `/v1/chat/attachments`、`/v1/chat/attachments/{id}` | 附件登记/移除 |
| POST | `/v1/chat/attachments/space-file` | 工作区文件转附件登记（2026-12-04 登记）：`{owner_type,owner_id,space_id,rel_path}` 内核解绑定空间根后复用 register 编排，路径不出内核/main |
| GET | `/v1/chat/owners/{owner_type}/{owner_id}/attachments` | owner 附件列表 |
| POST | `/v1/chat/attachments/{id}/validate` | 重验存在性/身份/策略 |
| POST | `/v1/chat/attachments/{id}/grants` | 签发单次 grant |
| POST | `/v1/chat/attachments/{id}/grants/consume` | 原子消费 grant |
| POST | `/v1/chat/attachments/{id}/preview/resolve` | 校验 preview grant，返回 main 专用路径/MIME |
| POST | `/v1/chat/attachments/{id}/system-open/resolve` | 校验 system_open grant，返回 main 专用 exact path |
| GET/PUT | `/v1/chat/attachments/{id}/content` | 编辑内容通道（2026-12-04 登记）：GET 携 grant_id/nonce 读全文，PUT 写回（校验 edit grant＋身份＋hard deny＋base_identity 冲突） |
| DELETE | `/v1/chat/owners/{owner_type}/{owner_id}/attachments` | 清理 owner 引用与 grant，不删源文件 |
| DELETE | `/v1/sessions/{session_id}` | 永久删除任务；官方删除 + 本地关联/附件/dispatch/pending 清理；账单保留 |
| DELETE | `/v1/spaces/{space_id}` | 永久删除空间及全部任务/绑定/记忆；请求体 `{confirm:true}` |

main 对应 IPC 只代理上述产品端点；唯一例外是官方 `/sessions/{session_id}/stream` SSE relay。

`GET /v1/chat/{session_id}/snapshot` 的 `active_edit` 为 `{client_message_id,target_message_id,status=dispatching|unknown}` 或 null。`GET /v1/chat/sessions` 的会话项带本地 `delete_block_reason=in_flight|editing|settling|null`，空间项带 `session_count`，供侧栏置灰与删除确认展示；两者都不是删除资格的最终裁决。

---

## 5. 消息、块与事件模型

### 5.1 标识

| 标识 | 来源 | 用途 |
|---|---|---|
| `client_message_id` | renderer 生成 UUID，main 校验，内核持久化 | 发送/编辑幂等、unknown 核对；不是轮 ID |
| `message_id` | 官方消息 ID；本地占位临时 ID | renderer store 消息键 |
| `reply_id` | AgentScope 官方 | 执行、HITL、计费、审计 |
| `block_id` | 官方块 ID；附件引用块显式 `attref_<attachment_id>` | 增量归并、附件关联 |
| `attachment_block_ids` | 内核发送期构造（attachment_id→block_id 显式映射） | `business_chat_attachment_ref.source_block_id` 关联真源（2026-12-01 五轮反馈登记，废文本键查找） |
| `tool_call_id` | 官方 | 工具/权限关联 |
| `permission_request_id` | SHA-256(reply_id + tool_call_id + request_digest) | UI key |
| `attachment_id` | 内核附件表 | renderer 安全引用 |
| `event_cursor` | 官方历史快照 | 重连/补放屏障 |
| `stream_id/seq/event_id` | main 活动流代际+单调序号+稳定哈希 | 活动流去重与旧代际隔离 |

### 5.2 消息外层

```text
ChatMessage
├─ schema_version / message_id / reply_id?
├─ role: user | assistant | system
├─ lifecycle: draft | running | awaiting_permission | awaiting_external_result |
│             waiting_admission | resumed | admission_rejected | completed |
│             interrupted | expired | stopped | error
├─ terminal?: { finished_reason, stop_reason?, user_text, retryable? }
├─ blocks: ChatBlock[]
├─ client_message_id?
├─ transport: connected | reconnecting | offline | closed
└─ billing?: RoundSummary
```

自持 store 的 `MessageInfo.status` 只使用 `local/loading/updating/success/error/abort`；领域 lifecycle 在消息体内。`RoundSummary.state_version` 对 billable 轮来自云端，对 nonbillable 轮来自本地，并用 `version_source` 明示。

### 5.3 块

| 块 | 状态 |
|---|---|
| `text` | `idle/streaming/done/failed` |
| `thinking` | `streaming/done` |
| `tool` | `running/pending/success/error/denied/interrupted` |
| `permission` | `pending/submitting/allowed/rejected/expired/interrupted` |
| `attachment` | `selected/validating/ready/attached/checking/stale/denied/removed` |
| `notice/terminal/unsupported` | 静态/终态 |

归并不变量：同 `reply_id+block_id` 只追加一次；同 tool call/result 合并；同 ID 合成 `REPLY_START` 不清空块；终态所有 `hasNextChunk=false`；未知块不输出原始报文、路径、凭证。

思考与工具执行链展示规则（2026-12-02 七轮反馈改版，参考 WorkDeck 源码 messageRender/assistantChain；不再使用 `Think`/`ThoughtChain`）：渲染层按**过程组**聚合（`deriveRounds`）——连续 thinking/tool/permission/ask 游程＝一个过程组（thinking 为组内「深度思考」行，行尾共享细箭头二级展开弱色 prose）；text 叙事独立成段断组，过程展开时夹在组间**常显**；notice/terminal/附件等非过程块原位平铺常显；**已决 HITL 回执（ask answered／permission allowed|rejected）＝链内原位一等只读卡，不归组不折叠**，挂起交互卡仍在发送框上方槽。组头＝状态词六档（正在思考/处理中/已处理/已失败/已中断/已结束；非完成档只施含尾行的组）＋计数副串「已执行 N · 失败 M」（仅已结算工具计数：success/error/interrupted 计执行、error 计失败；运行中不计）。链级头＝头像＋名称常显＋状态行**仅终态在位**（dot＋「已完成/已失败/已中断/已停止 · 耗时 M分S秒」，净执行口径沿用 worked_ms）；**收起态箭头隐藏**、收起态头与链外正文间分割线；忙态（running/awaiting_*）不渲染链级头、链体恒展开、消息末位出「正在思考…」弱状态行。折叠态只留链级头＋链外最终回复（最后过程组之后的 text 游程）＋终态弱文字/notice；**失败轮无正文时以终态弱文字如实承载，不强制展开、不虚构答复**。段级默认开合＝忙态且含尾行的组展开、历史组收起；用户显式开合优先、不被后续帧覆盖。组内工具行＝状态图标＋标签＋` · `＋单行截断摘要，行点击二级展开全文（灰底代码块）。工具行摘要为截断披露（§5.4），权限请求摘要维持脱敏。

用户消息与附件条（2026-12-02 七轮反馈，参考 WorkDeck KernelChatPanel）：用户正文＝纯文本 `white-space: pre-wrap`（不走 markdown，除根段落/空行撑高气泡），气泡高度贴内容、文字垂直居中；限高截断＋查看详情弹窗保留 markdown 安全配置。附件卡行挂 **Bubble header 槽（气泡背景之外）**贴右对齐，不在气泡内；附件块投影以登记行为准（`attref_<attachment_id>` 块 ID 取 attachment_id、元数据取登记行白名单字段，引用行映射只作兜底；登记行缺失不投影空壳块）。

执行链行区限高与回合头计时（2026-12-01 五轮反馈登记；2026-12-02 六轮反馈计时移回合头状态行）：工具组**组头常驻**，组内行区限高 320px（常量登记 §17；与围栏代码同档）、超出纵向滚动（全局滚动条隐藏规则已覆盖）；限高为校准值，实施走查后可调。回合头状态行追加净执行时长段——运行中「 · 已工作 N 分钟」（`<60s` 显示「已工作不足 1 分钟」，`≥60s` 向下取整分钟），终态「 · 耗时 M分S秒」（`<60s` 按秒）；N 为**净执行时长**（术语表「净执行时长」：挂起等待不计）；运行中＝本地 1s tick 按「内核基线 worked_ms＋当前段已耗」合成，终态定格为快照/轮读权威值。问答行（AskUser）同入工具组（§17）。

### 5.4 renderer 安全事件

main 只发送以下安全事件：

- 官方文本/思考/生命周期事件的安全字段；`USER_CONFIRM_RESULT` 只保留 type/reply_id 与本次被确认的 `tool_call_ids`（仅 id，renderer 据此只把本次提交的权限块转 submitting；2026-12-01 审核修复轮补登记），不转发 confirm_results（工具快照、决定值）。
- `CUSTOM:chat_permission_request`：permission_request_id、tool_call_id、title、summary、risk、scope、request_digest；expires_at 初值可空，后续由权威轮读补齐。
- `CUSTOM:chat_awaiting_external`：reply_id；由官方 RequireExternalExecution 投影，不转发 tool_calls。**AskUser 载荷（2026-12-01 五轮反馈登记）**：当事件含 `name=="AskUser"` 的 tool_call 时，额外携带显式白名单挑选的问答载荷——`{tool_call_id, questions:[{question, header, context?, options:[{label, description}], multi_select}]}`（官方 `AskUserParams` 结构的安全子集，不含 preview 之外也无路径/凭证/原始报文；preview 不进 renderer）；非 AskUser 的 external 维持仅 reply_id。
- `CUSTOM:chat_tool_summary`：tool_call_id、中文标题、操作摘要、风险、范围、状态；操作摘要自 2026-12-01 起为**截断披露**（目标值/正文类参数截断后进 renderer，执行链行内单行展示、行点击展开全文），仅权限请求（`chat_permission_request`）摘要维持「含目标参数 N 项」脱敏口径。
- `CUSTOM:chat_tool_result_summary`：tool_call_id、状态、结果正文——main 全量累积官方 `TOOL_RESULT_TEXT/DATA_DELTA` 后随本事件一次性发出（全文回传、零字节截断；视觉边界见本节末显示披露），供执行链行展开查看。
- `CUSTOM:chat_dispatch_started`：client_message_id、reply_id；用于占位消息归并与传输完成。
- `CUSTOM:chat_admission_unknown`：reply_id、安全原因；预检网络/5xx 未知时使用。
- `CUSTOM:chat_admission_rejected`：reply_id、code、安全原因。
- 既有安全 CUSTOM：chat_input_failed/cancelled、billing_stopped、retrieval_failed/fatal、rerank_failed、context_compacted/failed、assistant_output_rejected。

原始 `REQUIRE_USER_CONFIRM`、`TOOL_CALL_DELTA`、`TOOL_RESULT_*_DELTA`（delta 原文不直接进 renderer，main 全量累积后的正文随 `chat_tool_result_summary` 进）、未知 CUSTOM、error stack/cause 不进入 renderer。

**显示披露（术语表 A.2.4；2026-12-04 附件整改登记）**：工具结果与文件正文全文可达、零字节截断——main 不做字节上限截断，展示边界一律视觉化：执行链工具行单行截断（行点击展开）、展开全文限高滚动（320px，§17 同档常量）、用户消息正文 160px 限高＋「查看详情」弹窗（已存在）、附件正文进窗口级预览停靠区（§13.7）。任何位置删除字节截断逻辑与常量登记。

---

## 6. x-sdk、IPC 与活动会话

### 6.1 Provider 与 XRequest

- 每个会话激活创建一个 `UWorkChatProvider`，不缓存、不跨会话复用。
- `requestPlaceholder` 创建稳定本地 assistant 占位消息；`CUSTOM:chat_dispatch_started` 只回填 reply_id/message_id，不新建气泡。
- `useActiveChat` 拥有唯一持久官方 relay 订阅与 `applyStreamEnvelope`；`ipcSseFetch` 不另开 SSE，只发送命令、在草稿建会话后触发 attachSession、等待该 relay 的终态，并向 XRequest 合成 `REQUEST_COMPLETE`。
- `abort()` 只取消 renderer 传输；停止同时调用内核 interrupt。

### 6.2 单活动槽

- `conversationKey="uwork-active-chat"` 固定。
- 外部切换顺序：abort → 等 `isRequesting=false` → `setMessages([])` → 内核 snapshot → main 安全投影 → `setMessages(snapshot)` → 从 cursor 挂流 → attach ready → 应用。
- 草稿首轮发送是内部状态迁移，不执行清空：main 返回 session_id/agent_id 后，`useActiveChat` 更新 active owner/session，以 `replace` 导航；store 与 Provider 归聊天工作台所有，不因路由参数变化重建。
- 切账号/退出重复清空；同一时刻只挂一个 renderer SSE。

### 6.3 事件身份

- 官方历史 `event_cursor` 是重连屏障；官方 SSE 帧不带 cursor。
- main 为每次 attach 分配 `stream_id`，事件序号从 1 递增；`event_id=SHA-256(canonical JSON [session_id,stream_id,seq,type,payload_digest])`。
- 切换、重连或 abort 后旧 stream_id 全部丢弃。
- 重连固定为「snapshot+cursor → 新 stream_id 挂官方流 → 按 seq 应用」。
- attach 前缓冲上限 1000 条或 4 MiB；超限报 transport error 并重连。

### 6.4 断线与停止

| 断线 | 处理 |
|---|---|
| renderer IPC/合成流 | 1s、2s、5s 退避，最大 30s；snapshot 对账后新代际重连 |
| 内核官方 SSE | main 报 transport error；renderer 拉 snapshot+status 后重连 |
| 上游模型/网关流 | 以官方终态/错误为准，禁止新调用，进入 closing；不自动重发 |

停止动作只调用一次：abort renderer 传输 + 内核 interrupt + 关闭当前 relay；随后拉 snapshot 重新 attach，确保收到权威终态。重复停止返回既有终态。

---

## 7. 本地数据契约

### 7.1 `business_chat_dispatch`

- 主键 `client_message_id`，renderer 生成，main 校验，内核持久化。
- `account_id/owner_type/owner_id/payload_json/payload_digest`。
- `operation=send|edit_resend`。
- `target_message_id?/target_created_at?/anchor_message_id?` 仅 edit_resend 使用；anchor 是目标之前最后一条消息 ID，目标为首条时为空，target_created_at 用于目标已删除后的恢复定位。
- `status=prepared/dispatching/accepted/unknown`。
- `session_id/agent_id/bind_status` 持久化草稿建会话进度。
- `queue_item_id/reply_id?/error_code?`、时间。
- 同 ID 同 digest 返回既有状态；不同 digest 冲突。send digest 绑定 owner+operation+payload；edit digest 绑定 session+operation+target/target_created_at/anchor+payload。
- accepted 历史行不阻止新 client_message_id；仅 dispatching/unknown 的 edit_resend 阻止删除。
- unknown 只能显式 reconcile，不自动重发。

### 7.2 `business_pending_reply`

- `reply_id` 官方主键、`session_id/space_id?/model_id?`。
- `billable`、`batch_state=yes/no/unknown`。
- `admission_status=in_progress/accepted/rejected/unknown`、`rejection_code?`。
- `run_state/stop_reason?/expires_at?/local_version`。
- `worked_ms`（净执行时长累计毫秒，NOT NULL DEFAULT 0）与 `segment_started_at?`（当前段起点墙钟，供 live 投影；2026-12-01 五轮反馈登记，`user_version=2` 迁移段两列 `ALTER TABLE ADD COLUMN`，见 software-design §2.7）。
- `close_intent?/close_finished_reason?`、时间。
- 删除旧 `status/billed_msg_ids`；interrupt 同样使用 run_state。
- 本地 `local_version` 与云端 `state_version` 是不同版本轴，不互相充当 CAS 值。

### 7.3 附件与 grant

`business_chat_attachment` 字段：

- `account_id/owner_type/owner_id/attachment_id`；owner 为 draft/session，同一时刻只属于一个 owner。
- `real_path/device_id/file_identity`。
- `name/size/mime/added_at/availability/preview_kind/status/removed_at`。
- `registration_origin=upload|tool`（缺省 upload；upload＝用户上传、tool＝工具产物来源，上传即同意按该值判定）。
- `file_identity = canonical path + device + platform file id/inode + size/mtime_ns`。

消息与附件的多对多引用落在 `business_chat_attachment_ref(attachment_id, source_message_id, source_block_id, client_message_id)`；同一文件被多条消息引用时只删对应引用，不删文件元数据或其他消息引用。

`business_attachment_grant` 字段：

- `grant_id/account_id/attachment_id/operation`。
- `target_hash/policy_version/nonce_hash`。
- `status=issued/consumed/expired/revoked`。
- `expires_at/consumed_at/audit_id`。
- `preview_session_id?/parent_grant_id?`。
- `target_hash` 必含 file identity；preview_network 还含规范化目标 URL 的 SHA-256。

---

## 8. 发送、草稿恢复与预检

### 8.1 单次发送

1. renderer 生成 `client_message_id`，main 校验 UUID 并透传；本地用户消息先带该 ID。
2. 内核校验 account/owner/payload digest；同 ID 同 digest 返回既有结果。
3. draft owner 先校验附件；确定性 workspace_id=`uwdraft_<sha256(account:draft_id)[:32]>`。
4. 确保 agent（按固定名称 list/create，unknown 后按名称找回）、credential config、官方 session；立即持久化 session/agent。
5. 调用 `SpaceWorkspaceManager.bind_session` 补空间绑定；失败保留 draft owner+session，重试只补绑定。
6. 绑定成功同事务迁移 dispatch 与 draft 附件 owner。
7. 重验附件，构造结构化附件文本行＋metadata.client_message_id。**附件投影契约（2026-12-01 五轮反馈裁定）**：模型侧文本行＝`[附件] {name}（attachment_id={裸id}，{mime}，{size} 字节）`（裸 id，无前缀）；块 ID 保留 `attref_<attachment_id>`（UI 真源＝ref 表按块 ID 关联，不受文本变化影响）；`read_attachment` 工具**不做前缀剥离兼容**——带 `attref_` 前缀入参＝边界错误并返回「传消息附件行给出的裸 ID」指引。
8. `source_block_id` 经构造期返回的 `attachment_id→block_id` 显式映射写入（不再按文本键反查 blocks）；官方 `/chat/` accepted 后立即拉历史，按 `metadata.client_message_id + block_id` 回填 `source_message_id`；尚未落库时留空，snapshot 时补填，不解析文本。
9. 写 queue_item_id/accepted；超时 unknown，不自动重发。

### 8.2 发送 unknown reconcile

`POST /v1/chat/dispatches/{client_message_id}/reconcile`：

- accepted 且已有 queue_item_id：原样返回。
- dispatching/unknown 且已有 session_id：查官方 queue/status/history，按 metadata.client_message_id 补 queue/reply。
- 草稿尚无 session_id：按确定性 workspace_id 找官方 session，补 session/agent 后继续。
- 无法确认保持 unknown；不再次 POST `/chat/`。

### 8.3 REPLY_START 预检

```text
官方 /chat/ → 官方 reply_id → REPLY_START
→ 创建 business_pending_reply(in_progress)
→ RoundContextResolver(session/space/actual model)
→ 成功云端 precheck / 明确拒绝 admission_rejected / 网络或5xx未知 admission_status=unknown
→ 更新 batch_state/admission_status/model.reply_hint
→ 首次模型/工具调用
```

- `REPLY_START` 先 yield，建立官方消息；随后中间件发 `CUSTOM:chat_dispatch_started`，只含 client_message_id/reply_id。2026-12-01 修正：该事件是唯一 cmid↔reply_id 映射载体，**未武装运行时同样发射**（不再受 `armed()` 门控）；武装分支的预检/收尾逻辑不变。
- 预检完成前不继续生成器。
- 明确拒绝时先调 coordinator 标记 admission_rejected，再发 `CUSTOM:chat_admission_rejected`；随后官方 error 终态不得覆盖 admission_rejected。
- 网络/5xx 未知时发 `CUSTOM:chat_admission_unknown`，保持 batch_state/admission_status=unknown 并停止本次模型调用；官方 error 经 coordinator 保留 close_intent，由恢复/outbox 核对同 reply 云端批次，不伪称无费用。
- BYOK 用同官方 ID，billable=false，不调云端。
- 未武装开发运行时写 billable=false/batch_state=no 后透传。

---

## 9. 用户消息编辑：截断后续并重发

### 9.1 交互

- 用户消息显示两个操作：复制、重新编辑。
- 重新编辑把原消息文字与可用附件载入输入框，进入 edit 模式。
- 输入区显示“重新发送将覆盖此消息之后的回复”；取消不改变历史。
- 确认后先关闭当前 relay 并 abort renderer 传输，再生成新 `client_message_id` 调用 edit-and-resend；不自动重试。
- 官方存储截断期间 renderer 保留旧视图；新发送 accepted 后重新 snapshot+attach，用编辑后的用户消息替换目标消息、移除后续旧消息并展示新 assistant 占位。
- unknown 时显示“正在核对编辑”，保持旧视图、禁用发送/删除，不自动重发。

### 9.2 内核串行编排

`POST /v1/chat/{session_id}/messages/{message_id}/edit-and-resend`：

1. 校验 client_message_id UUID、session 归属、目标是用户消息、官方 status=idle、官方待发送队列为空、无活动 dispatch/pending/unknown、非专家团/标准作业流程/消息渠道外部托管会话。
2. 获取产品级 session edit lock；snapshot/history 使用同一把锁，编辑期间不返回半截断快照。再获取官方 session run lock，TTL 使用官方运行租约 600 秒；内核是该会话的唯一调用方，产品锁阻止本进程并发。每次删除前依据本地记录的租约截止时间确认锁仍有效，超时或无法确认剩余租期时停止操作、保留 dispatch unknown，不无限续租；reconcile 重新获取锁后继续。
3. 分页读取完整官方历史，记录 target ID、target_created_at、anchor；cutoff 使用 `(target_created_at,target_message_id)`，支持首条消息恢复。
4. dispatch 写 operation=edit_resend、target/anchor/target_created_at、完整 digest、status=dispatching。
5. 从最新到最旧调用公开 `storage.delete_message` 删除 cutoff 之后及目标本身；每条删除前确认属于当前 session。
6. 构造截断后的 `AgentState`：`session_id` 保持目标 session，`context` 仅保留目标之前消息；清空 `summary`、`reply_context`、`permission_context`、`tool_context`、`tasks_context`、`middle_context`。session/config 不属于 `AgentState`，不借此扩展或保存业务配置；调用公开 `storage.update_session_state`。
7. 用公开 `MessageBus.log_trim` 清空该 session replay log，删除 event checkpoint/active reply registry，防止旧 cursor 重放已删除分支。
8. 按 `business_chat_attachment_ref` 清理被截断消息引用，保留本次显式复用附件；新发送后为新消息块建立新引用。
9. 构造新官方用户 Msg，metadata.client_message_id，调用官方 `/chat/`；accepted 后写 queue_item_id。
10. 后续 `REPLY_START` 建立新 reply_id，precheck/计费按普通新轮执行。

该流程是“官方会话锁内的串行编排＋持久恢复”，不声称跨多次 storage 提交的数据库原子事务；快照屏障保证 renderer 不观察中间态。

### 9.3 崩溃恢复

snapshot/history 在返回前检查 active edit dispatch；存在 dispatching/unknown edit_resend 时先获取同一 edit lock 并执行 reconcile，成功后才返回稳定快照；无法恢复则返回 `editing` 状态，不返回部分历史。

`reconcile` 对 edit_resend：

- 新编辑消息已存在于官方 queue 或 history（metadata.client_message_id）→ 标 accepted，不重复发送。
- 目标仍存在 → 重新计算 cutoff 并继续 newest-first 删除。
- 目标已不存在 → 用持久化 `(target_created_at,target_message_id)` 删除其后消息；首条消息 anchor 为空也可恢复。
- 消息已删但 AgentState.context 仍含旧上下文 → 重建完整重置后的 AgentState。
- replay/checkpoint 仍含旧事件 → 再次清空。
- 截断、state、replay 处理完成 → 才调用一次官方 `/chat/`。
- target 与新消息均不存在，且无法用 target_created_at 定位 → conflict。
- 任一步网络未知 → 保持 unknown，等待显式 reconcile。

### 9.4 计费与审计

- 被截断的旧回复不撤销已发生计费；云端批次、账本、settle outbox 保留。
- 新发送使用新官方 reply_id 与新冻结快照。
- 审计记录 `message.edit_resend` 元数据：session_id、target_message_id、anchor_message_id、新 client_message_id、结果；不含正文。
- 仅 dispatching/unknown 的 edit_resend 阻止永久删除；accepted 历史不阻止。

---

## 10. HITL

### 10.1 官方状态

| 官方 status | UI |
|---|---|
| running | 运行中/恢复准入中 |
| awaiting_permission | 等待权限 |
| awaiting_external_result | 等待客户端结果；本期无普通确认按钮，只保留停止 |
| idle | 空闲/终态，结合 REPLY_END |

### 10.2 权限请求状态

```mermaid
stateDiagram-v2
    [*] --> pending: RequireUserConfirmEvent
    pending --> submitting: 用户提交决定
    submitting --> allowed: 工具状态离开 ASKING 且允许/开始执行
    submitting --> rejected: 工具结果 denied
    submitting --> expired: 权威租期失效
    submitting --> interrupted: 用户打断
    pending --> expired: 权威租期失效
    pending --> interrupted: 用户打断/会话终止
```

- `UserConfirmResultEvent` 广播不等于 applied。
- applied 证据：工具状态离开 ASKING、ToolResultStart/End、RequireExternalExecution 或官方持久化状态更新。
- 若广播后校验失败，权限保持 submitting，轮次进入 error/conflict。

### 10.3 resume 原子顺序

内核 `chat:resume` 按 session 串行：

1. 读官方 status/history；若 awaiting_permission，收集全部 ASKING tool_call_id。
2. 若已非 awaiting_permission，检查同一 reply 的持久工具状态/结果：全部决定已有对应允许/拒绝证据才返回 already_applied，否则 conflict/interrupted。
3. 对本次所有决定原子校验 ID 集合、request digest、工具快照；决定只含 `tool_call_id/request_digest/confirmed`，工具快照从官方历史读取。
4. `request_digest=SHA-256(UTF8(raw tool_call.input))`；input 先校验是否为合法 JSON，非法时哈希 `"raw:"+input`，不重新序列化，确保 main 与内核对同一官方快照得到相同 digest；任一冲突整包拒绝。
5. 读云端当前轮快照，以其 `state_version` 同步 transition running；unknown 时重查同 reply 最新状态，不新建轮。
6. 名额不足写本地 waiting_admission，权限保持 submitting，不调官方 `/chat/`。
7. 成功后从官方历史取 `ToolCallBlock`，构造 `UserConfirmResultEvent/ConfirmResult`，`rules=[]`，调官方 `/chat/`。
8. 官方 409/unknown 时重读官方持久状态：已有 applied 证据返回 already_applied；仍 ASKING 且无终态则返回 dispatched_pending_validation；其余由 coordinator 以 error 收尾并释放容量。
9. 后续以工具状态/结果确认 applied。

不读内存 replay log，不建权限决策表。

### 10.4 挂起与并发

- 中间件收到 RequireUserConfirmEvent 后尝试同步云端 awaiting_permission 释放容量；失败不阻断官方 ASKING 状态。
- resume 先读取云端实际状态：已 running 视为幂等已获取；仍 running 不需要先释放再获取。
- waiting_admission 尚未调用官方 resume；打断只打断官方挂起轮，本地 local_version 递增，云端 terminal 拒绝迟到 running ack。
- 同一 reply_id 不重复占容量。

### 10.5 权限卡

- 展示工具中文标题、能力来源、脱敏操作摘要（权限卡维持脱敏口径，与执行链行的截断披露不同）、风险原因、范围。
- 原始工具名/脱敏后的长输入进技术详情。
- 形态（2026-12-01 整改轮改版）：同一 reply 的多个 ASKING 请求渲染为**逐请求独立卡**，每卡底部「拒绝 / 允许一次」两个动作（hard deny 卡不显示允许，只读展示「策略已拒绝」）；逐卡点击只记本地决定，**全部卡决定完成后 renderer 一次 resume 整包提交**（官方协议要求整包原子校验，不得逐卡发送部分集合），提交中防重复；面板头部保留到期（权威 expires_at 存在时）与「打断」入口。
- 位置（2026-12-01 三轮反馈登记）：待决权限卡渲染在**发送框上方**（发送框保留可用）；AskUserQuestion 类选择卡（如启用）才占据发送框位置。决定提交受理后该请求立即从卡片消失，失败/冲突时恢复可交互。live 权限事件的官方 `asking` 态由 main 投影归一为 renderer 的 `pending`（与快照投影同口径，2026-12-01 四轮反馈修复：原样透传会使卡片状态过滤永不命中）；已决块凭工具结果证据收口为 `allowed/rejected`（§11.1 值域）并呈现进执行链，resume 失败时 `submitting` 回退 `pending`（四轮反馈）。**轮终态（completed/interrupted/stopped/error/admission_rejected）后待决卡一律立即失效**——不依赖结果事件送达，滞留 submitting 块视为无效投影（四轮反馈真机实测：轮完成时卡滞留「决定已派发」，后端 11 个工具调用全部 finished）。
- 默认仅本次，official rules 恒空。
- 输入中不抢焦点；空闲时聚焦首个决策按钮；提交后回原消息或输入框。
- waiting_admission 的“重试”复用当前会话已保存的同一组决定与 request digest；applied/interrupted/expired 后清除。
- 官方 `RequireUserConfirmEvent` 由 main 投影为安全 `CUSTOM:chat_permission_request`，原始工具输入与绝对路径不进入 renderer。

### 10.6 AskUser answer 回投（2026-12-01 五轮反馈登记）

官方内置 `AskUser`（external tool，`check_permissions` 恒 ALLOW）问答闭环的产品编排；装配开关＝官方 `ChatRequest.client_builtin_tools=["AskUser"]`（max_length=1），产品 send/resume/answer 三入口统一携带。

- 内核端点 `POST /v1/chat/{session_id}/answer`（唯一登记＝software-design §8.14）；请求体 `{agent_id, reply_id, answers:[{question, selected:[label...], other?}]}`（extra=forbid）。
- 原子顺序复用 §10.3 resume 形制：per-session 锁→官方 status/history 全量→收集尾部 `state=submitted` 且 `name=="AskUser"` 的 tool_calls→整包校验（ID 集合＋question 集合与官方 `AskUserParams` 一致）→云端准入（`_acquire_running` 同源）→构造 `ExternalExecutionResultEvent`（`execution_results=[ToolResultBlock(id, name="AskUser", output=答案文本, state=SUCCESS, metadata={"answers":[…满足官方 AskUserMetadata]})]`）→官方 `/chat/`（同带 `client_builtin_tools`）→`transition(RESUMED)`。
- 校验失败＝整包 conflict（ID 集合不符／question 文本与官方 input 错位／非 AskUser 的 submitted 混入）；官方 409/unknown 后重读持久状态分类，applied 证据＝call finished＋同 id 终态 result（复用 `_classify_after_failure` 形制）。
- 结果体态与 resume 同六态、HTTP 恒 200（§8.14 体态登记通用）。
- renderer 形态（§17）：待答卡面占发送框位置（同权限卡形制），整包一次提交；已答问答凭 tool_result 证据收口为执行链「问答 · 首问 header · 已回答」行。

---

## 11. 计费、容量、封账与恢复

### 11.1 状态分层

| 层 | 真源 | 状态 |
|---|---|---|
| 官方会话 | AgentScope | running/idle/awaiting_permission/awaiting_external_result |
| 权限请求 | 官方工具状态+UI | pending/submitting/allowed/rejected/expired/interrupted |
| 产品执行 | business_pending_reply | running/awaiting_permission/resumed/waiting_admission/admission_rejected/terminal |
| 本地版本 | business_pending_reply.local_version | 产品状态 CAS |
| 云端财务/准入 | business_settle_batch | open/closing/closed + execution_state + state_version |

### 11.2 云端契约

- `PrecheckRequest(reply_id, session_id, space_id, model_id)`。
- `POST /api/v1/billing/rounds/{reply_id}/execution-state` 使用 `ExecutionStateRequest(execution_state, expected_state_version)`。
- `CloseRequest(finished_reason, stop_reason)`，stop_reason 可空。
- `RoundReadResponse.next_poll_after_ms` 使用可空 `Long`。
- precheck 已有 closing/closed/stopped/expired 轮直接拒绝，不重开。
- 已有 open 轮只校验 account/device/session/space，返回冻结快照；不查可变目录/价格，不延长 expires_at。
- `GuardService.requireUsableRound` 与 checkpoint 必须同时要求 `status=open AND execution_state=running AND stop_reason IS NULL AND expires_at>now`。

### 11.3 容量转换

- 新轮 precheck 插入 `execution_state=running/state_version=1`。
- running → awaiting_permission/waiting_admission 只改执行状态与版本，财务仍 open。
- awaiting/waiting → running 在主体锁内重算 running 数；不足时同事务置 waiting_admission 并返回 429+当前版本。
- terminal 禁止转回；close 同事务写 terminal/closing/stop/finished/closing_since。
- 容量不是分布式锁、不是财务预占；崩溃残留随 expires_at 过期释放。

### 11.4 统一关闭

`RoundCloseCoordinator.mark_terminal`：

1. 读 pending；run_state 为 terminal 或 admission_rejected 时直接返回。
2. batch_state=unknown 时先核对云端；不可达则保留 unknown/close_intent，由 outbox worker 再核对。
3. 单事务更新 pending 与现有 settle outbox。
4. billable/batch yes 时尽力用云端最新 state_version 先置 terminal，立即拒绝新调用；失败由 close outbox 再置 terminal。
5. close payload 含 finished_reason/stop_reason。
6. admission_rejected 不创建财务 close；BYOK 不创建云端轮。
7. admission_rejected 虽保留独立 run_state，但恢复扫描将其视为终态，不重复预检或封账。

终态映射（云端 `partial_due_to_credit` 的具体 stop_reason 取 `billing_stopped` 安全值；AgentScope 2.0.12 官方终态只有 completed/interrupted/exceed_max_iters/error）：

> 2026-11-30 审查登记：官方 `exceed_max_iters` 为受控收尾，按「完成」行映射 completed/null，不虚构 error 财务事件。

| 原因 | 产品 | finished_reason | stop_reason | 批次 |
|---|---|---|---|---|
| 完成 | completed | completed | null | 是 |
| 用户打断 | interrupted | interrupted | null | 是 |
| 积分耗尽 | stopped | partial_due_to_credit | credit_exhausted | 是 |
| 组织额度耗尽 | stopped | error | quota_exhausted | 是 |
| 权限撤销 | stopped | error | permission_revoked | 是 |
| 租期过期 | expired | interrupted | expired | 是 |
| 致命错误 | error | error | error | 是 |
| 预检拒绝 | admission_rejected | 不适用 | rejection_code | 否/未知 |
| BYOK | 正常执行状态 | 不适用 | null | 否 |

### 11.5 启动恢复

`RoundRecoveryService` 在账号运行时启动时执行一次，之后每 30 秒补扫（初版产品常量，不开放配置面）：

- 扫描所有非 terminal pending。
- 官方已终态 → coordinator 按官方原因收尾。
- 官方 awaiting_permission → 本地 awaiting_permission，云端 best-effort awaiting。
- 云端 closed/stopped/expired：若官方仍 running，先调官方 interrupt，再 coordinator 收尾；不重开。
- pending admission=in_progress/batch=unknown 且官方无在途调用 → 用同 reply_id 补 precheck；已有批次直接幂等回读。
- 官方 idle 无终态证据 → 标记 error，不无限挂起。
- BYOK/expires_at 为空的轮不虚构 expired，只按官方终态恢复。
- 所有恢复动作幂等，不重复建轮、不重复 close。

### 11.6 outbox

- 唯一投递器扫描 pending outbox 与 terminal/unknown pending。
- 2xx 标 acked；409 重查权威终态后 acked；401/403/5xx/网络退避保留。
- 轮读 404 同时可能表示不存在、跨账号、设备不符或组织非成员，不能作为“无轮”证据；保留 unknown 并退避，不改判 nonbillable、不写 committed_at（2026-11-30 审查登记）。
- reply_id 唯一，只 close 一次；云端租期扫描兜底。

---

## 12. 轮次读与账本

### 12.1 内核聚合读

`GET /v1/chat/{session_id}/rounds/{reply_id}`：

- 校验 session 归属。
- nonbillable/admission_rejected 直接返回；batch yes 调云端；unknown 返回 syncing。
- 本地 batch yes 但云端 404：syncing/error，不改判 nonbillable。

云端 `GET /api/v1/me/billing/rounds/{reply_id}` 返回：

```text
reply_id, session_id, status, execution_state, state_version,
stop_reason?, finished_reason?, expires_at?, closing_since?, settled_at?,
observed_credits, accrued_credits, settled_credits, platform_covered_credits,
effective_balance, effective_quota?, precision_summary,
rate_version, rules_version, updated_at, next_poll_after_ms?
```

鉴权：account/device；session/space 取批次快照；组织轮额外校验当前有效成员资格；跨账号 404。

### 12.2 精度与轮询

- final：所有可记账明细 measured 且无 unknown。
- estimated：全部 estimated。
- mixed：measured 与 estimated/unknown 并存。
- unknown：无明细或 syncing。
- 严格口径（2026-11-30 审查登记）：estimated 与 unknown 并存同样判 mixed——凡含 unknown 即不得判 final/estimated，unknown 单独存在（无可记账明细）仍为 unknown。
- open/closing 返回 next_poll_after_ms；closed 为 null。
- 仅当前可见聊天轮轮询；旧 state_version 响应忽略。
- 不设主进程 RoundWatch，不发产品轮状态事件。
- 聊天窗口不显示“消耗明细”链接；用户可从计费页查看账本。

### 12.3 账本范围

`GET /api/v1/me/ledger?reply_id=` 在提供 reply_id 时返回 `RoundLedgerView`；未提供 reply_id 时保留现有分页账本响应：

- 个人按 account+reply 过滤现有账本。
- 组织 member join gateway call account_id=me，只看本人 usage，不摊平台尾差。
- 组织 owner/admin 看组织全部 usage + platform_covered 尾差行。
- 角色取 business_membership.role，非成员 404。
- 每项保留 precision，estimated 不当 final。

### 12.4 UI 与延迟

- open：观测/估算、余额、额度或等待权限。
- closing：“正在收尾”，可刷新。
- closed：最终金额、precision_summary、尾差。
- mixed：部分明细仍估算。
- nonbillable/admission_rejected/syncing/error 各自文案。
- 官方消息、权限卡、附件状态立即展示；云端金额、closing、容量可延迟。
- 不因本地超时或轮询失败推断 completed/expired。

---

## 13. 附件

### 13.1 入口与路径

- 附件按钮 → main dialog 多选。
- drop/paste 只监听聊天输入区 `[data-chat-dropzone]` 与 `[data-chat-composer]`；其他区域不注册附件。
- preload 用 webUtils 短暂解析 File 路径，立即丢弃 File；main `realpath+lstat` 归一。
- 目录/symlink 到目录返回 directory_detected，引导绑定空间；网络盘走既有确认。
- renderer 只接收 attachment_id 与安全元数据；preload/main/kernel 持有路径。
- 无磁盘 File（空路径）拒绝。

### 13.2 状态与上限

```mermaid
stateDiagram-v2
    [*] --> selected --> validating
    validating --> ready: 存在/可读/非 hard deny
    validating --> denied: hard deny
    validating --> stale: 不存在/身份变化
    ready --> attached: 随消息发送
    attached --> checking: 使用/预览/重开
    checking --> ready: 仍有效
    checking --> stale: 存在/身份变化
    checking --> denied: hard deny
    ready --> denied: 重验硬拒
    denied --> validating: 策略版本变化
    stale --> validating: 重验/重选
    stale --> removed: 移除
    ready --> removed: 发送前移除
    attached --> removed: 移除
```

- 上传即同意（术语表 A.2.4）：登记与重验结论只有三种——hard deny→denied、身份/存在失败→stale、其余→ready；无询问中间态，hard deny 不可覆盖（2026-12-04 附件整改）。
- 每 owner 最多 50 个活跃引用：selected/validating/ready/attached/checking/stale；denied/removed 不计。
- 重复真实路径不重复计数。
- 不设固定 1GB 警告。
- stale 只表示存在/身份问题；hard deny 进入 denied。

### 13.3 单源路径策略

| Profile | 规则 |
|---|---|
| agent 工具 | 官方 PermissionEngine，保留工具差异 |
| read_attachment | 身份门＋官方只读快路径，无规则注入：只接受当前 account+session owner 可见 ID；工具内每次重验 account/owner/身份/hard deny |
| 账号 DB | **hard deny**（2026-12-01 五轮反馈安全项登记，allow 规则不可覆盖）：`accounts/*/platform.db*` 与 `accounts/*/engine.db*`（含 `-wal`/`-shm`）入 `data_root_deny_patterns`；Bash 工具子串 deny `platform.db`/`engine.db`（防 sqlite3 直连旁路附件可见性门）；`policy_version` 变化使既有 grant 失效属设计内 |
| preview | 上传来源：hard deny＋询问全免；tool 来源：两类根＋hard deny（根外拒绝）；两种来源均经单次 grant 机械闭环 |
| system_open | 上传来源：hard deny＋精确文件；tool 来源同样校验两类根；询问全免，单次 grant 机械闭环 |
| preview_network | 绑定 parent preview session + 规范化目标 URL，单次 |

### 13.4 grant 流程

- main 生成高熵 nonce；内核落库仅 nonce hash。
- 初版 grant TTL：preview/system_open/preview_network/edit 5 分钟（edit 为经验值）；不开放配置面，实施时按真实交互校准。
- `target_hash` 包含 attachment/operation/file_identity/policy_version；preview_network 增加 target_url_hash。
- 条件更新原子消费；重复 nonce 返回 `ATTACHMENT_GRANT_REPLAY`，文件身份变化返回 `ATTACHMENT_STALE`，目标 URL 变化返回 `ATTACHMENT_GRANT_TARGET_MISMATCH`。
- edit：编辑正文前由 main issue+consume（无询问）；内容读写端点校验已消费 edit grant＋身份＋hard deny，写回以 `base_identity` 与当前 `file_identity` 比对防外部改动（§13.8）。
- preview：main 用 `crypto.randomUUID()` 生成 preview_session_id，issue+consume 后同一行写入；协议处理器校验该行、文件身份、策略，不重复消费。
- system_open：shell.openPath 前消费 exact path grant。
- preview_network：只允许 http/https，规范化 URL，DNS 解析后拒绝 loopback/private/link-local，实际连接固定使用已校验 IP 或连接前再次校验，重定向逐跳重验；单次抓取复用 1 MiB 上限，不直连 renderer。
- 预览关闭、会话删除、owner 清理或到期 revoked/expired；URL 未打开也随 expires_at 失效。
- 审计只记 grant_id/nonce_hash/operation/result/目标 URL hash，不记 nonce 明文/正文。

### 13.5 `read_attachment`

- 官方 Toolkit 产品工具，输入 `attachment_id/action/range/encoding`；range 为字节区间 `[start,end)`，end 不超过 start+输出上限；encoding 本期仅 `utf-8`。
- action 仅 `metadata|text|data`；OCR 不在本期聊天工具内，待栈内 OCR 服务落地后另立设计。
- **文本视图（2026-12-01 五轮反馈裁定）**：`action=text` 对可解析 mime 桥接官方 `agentscope.rag` 解析器（Text/PDF/Word/Excel/PPT 全量；Word 路径 `include_image=False`），range 作用于**文本视图**的 UTF-8 字节（office＝解析后拼接文本，纯文本＝原文）；纯文本 mime 维持原文 UTF-8；其余二进制维持 UTF-8 解码报错并指引 `action=data`。解析每次调用执行、不建缓存（小文件成本，校准项）。`metadata` 增 `text_size`（文本视图字节数）；`action=data` range 仍作用于原始文件字节。
- 只接受当前 account+session owner 可见 ID（**裸 id 契约**：入参＝消息附件行给出的 `attachment_id` 裸值；带 `attref_` 前缀＝边界错误＋「传消息附件行给出的裸 ID」指引，不做前缀剥离兼容）。
- 附件域不注入规则：`AttachmentPolicyMiddleware` 仅保留 `on_system_prompt` 附件用法段；读取作为只读工具由官方 PermissionEngine 只读快路径全档放行，HITL 确认卡只服务工具执行确认。
- hard deny 在工具内重验（每次调用校验 account/owner/身份/hard deny/removed/denied），命中返回 `ATTACHMENT_DENIED`；无 ask 分支、无 round-scoped allow。
- 单次输出上限 1 MiB 已经校准锁定（2026-11-30，≥4 MiB 实测，见 `uwork-client/backend/tests/test_attachment_output_calibration.py`），不开放配置面；上限对文本视图同样生效（range 分页按文本视图字节切）。
- **工具说明与系统提示 bridging（2026-12-01 五轮反馈登记）**：工具 description/schema 写明裸 id 契约、text 视图语义、先 metadata 后分页；`AttachmentPolicyMiddleware` 经官方 `on_system_prompt` transformer 追加指令式附件用法段（附件行形态/裸 id/先 metadata 后 text 分页/office 直接给解析文本/仅在必要时向用户提问）。

### 13.6 清理

- 发送前、预览、系统打开、会话重开重验；不做高频轮询。
- `uwork-preview` URL 只含 attachment_id+preview_session_id。
- 图片/PDF 原始字节、文本/代码高亮、Markdown 渲染、HTML 原文统一在窗口级预览停靠区的沙箱 iframe 呈现（§13.7）；HTML 默认禁网，外联经 preview_network 单次授权。
- 输入区附件清单只呈现未发送态（draft owner 的 selected/validating/ready/checking/stale/denied）；attached（已随消息发送）行不再进入输入区，只经消息附件条呈现（§17）。
- 聊天消息/事件不得包含文件正文；文件正文进 renderer 仅两个受控开口——预览经 `uwork-preview` 协议、编辑经 edit 内容通道（§13.8，须持已消费 edit grant）。
- 删除会话、放弃草稿、退出当前草稿只清 owner 附件行、grant、预览授权，不删源文件；存在 dispatching/accepted/unknown dispatch 的草稿先 reconcile，不得直接清理；归档保留；导出仅元数据。
- 会话删除产品端点必须调用同一 cleanup；草稿清理 IPC 在新建草稿、切账号、退出时调用。
- 编辑重发截断消息时，只删除被截断消息的 `business_chat_attachment_ref`；不删仍被保留消息引用的附件元数据，也不因单条消息截断撤销仍属该 owner 的附件/grant。本次显式复用的附件为新消息块建立新引用。

### 13.7 dock 三态与面板形态（2026-12-04 附件整改登记；真机走查裁定窗口级停靠）

- 形态（2026-12-04 真机走查裁定）：dock 为**窗口级独立停靠区**（参照 Qoder「工作区文件」面板），不是聊天页内嵌右栏——占 App 布局右槽，**圆角卡面**：与窗口上/右/下留与聊天列同档边距，卡间以 gap 分隔（代替贴边 1px 分隔线），与聊天区同表面色；打开时挤压聊天列宽度（非覆盖浮层），可拖宽，最小 420px；不与聊天列混排、不共用聊天头。
- 同表面口径（2026-12-04 验收裁定）：聊天区与右 dock 同表面色，视觉一个整体、实际两面板；**禁整面板灰白对比**（不以底色差分区）；dock 内部卡片/输入框/树行仅在 hover 时提亮砖。
- dock 三态（2026-12-04 裁决简化，内容仅三态）：launcher（未展开）＝右槽占位显示启动卡列表（两卡：打开工作区文件 §13.9／打开内置浏览器 §13.10；卡形制参照 Qoder 工作区文件入口——图标砖＋标题，快捷键副串可无）；workspace＝工作区面板（两来源文件树＋文档 tab 承载的预览/编辑，§13.9）；browser＝内置浏览器（§13.10，经启动卡换 dock 内容进入，非面板种类 tab）。展开态挤压聊天列宽度；全屏＝内容占满窗口宽、聊天列隐藏。顶栏与面板头图标组控制三态切换；收起后再开恢复上次内容。
- 样式规格（2026-12-04 真机走查裁定，严格参照 Qoder 工作区文件面板）：
  - 头部——头行1＝**文档 tab 栏**：workspace 为已打开文件的文件 tab（每个打开文件一 tab，可关、可切换、切换保留各自状态）＋右端图标组（全屏/dock 收起）；browser 为网页 tab 栏＋新建页（可关、可切换、切换保留各自状态）＋右端图标组。头行2＝当前 tab 视图工具行——预览附件时为面包屑「本会话附件 > 文件名」＋视图切换（源码/预览）＋编辑＋`···` 溢出菜单（复制文件名/刷新预览）＋树 toggle＋系统打开下拉；浏览器网页 tab 时为地址栏＋前进/后退/刷新。**删除的是面板种类 tab**（把工作区/浏览器/附件预览当作 tab 切换）与独立附件面板；文件/网页的文档 tab 保留。
  - 系统打开下拉项＝系统默认应用／在访达中显示；后者经 main `attachments:showInFolder` 桥复用 system_open 单次 grant（software-design §8.14）调 `shell.showItemInFolder`。
  - 文件树（两来源）：面板内右侧、可收起；顶部「筛选文件…」搜索框；来源一＝绑定空间文件夹树（§13.9 数据源），来源二＝本会话附件清单；点击任一文件在当前面板内预览/编辑。
  - 全屏切换占满窗口宽度；同表面口径、卡间留边、细线图标与间距参照 Qoder 工作区文件面板。
- 打开链：点击消息附件卡或在树内点文件 → main 校验身份与 hard deny 后 issue+consume preview grant（无询问）→ 打开为该文件的文档 tab，面板预览区以沙箱 iframe（`sandbox=""`）加载 `uwork-preview://attachment/{id}?session=…`；关闭该 tab 即 revoke（切换 tab 保留各 tab 预览状态）。
- main 侧预渲染（静态 HTML，CSP `script-src 'none'` 不变）：text/* 经 highlight.js 高亮；Markdown 经 markdown-it 渲染＋sanitize 后输出静态 HTML；HTML 原文直出；图片/PDF 返回原始字节；主窗 `plugins:true` 供 PDF 内置查看器。
- 导航守卫：主窗 `will-frame-navigate` 仅放行 `uwork-preview:`，其余一律 preventDefault；删除 HTML 独立沙箱窗（原 `openHtmlPreviewWindow`），HTML 一律在面板 iframe 内呈现。

### 13.8 编辑（2026-12-04 附件整改登记）

- 范围：仅 text/*（含 Markdown）可编辑；图片/PDF/office 只读，不提供编辑入口。
- 编辑链：停靠区头部第二行「编辑」入口 → main issue+consume `edit` grant → 内核 `GET /v1/chat/attachments/{id}/content` 校验已消费 edit grant＋身份＋hard deny 后返回全文＋`file_identity` → renderer 以 Monaco 渲染（`@monaco-editor/react` 懒加载，语言按 mime/扩展名推断）。
- 正文进 renderer 的唯一受控开口：除 `uwork-preview` 协议外，仅此 edit 内容通道把文件正文送入 renderer，且必须持有已消费 edit grant（§19.7 验收同口径）。
- 写回：保存调内核 `PUT /v1/chat/attachments/{id}/content`（body `{grant_id,nonce,content,base_identity}`）；内核校验已消费 edit grant＋hard deny＋`base_identity` 与当前 `file_identity` 一致（外部改动返回 `ATTACHMENT_EDIT_CONFLICT`，不静默覆盖）→ tmp 文件＋`os.replace` 原子写回→重算 `file_identity` 返回；冲突时保留用户编辑内容供复制/重试。
- Markdown 增源码/预览切换（预览复用停靠区 iframe）；未保存内容不写盘；外部改动检测止于保存时点，不做文件监听轮询。

### 13.9 工作区面板（2026-12-04 附件整改登记）

- dock 三态之一（workspace）；单面板承载两来源文件树＋文档 tab 承载的预览/编辑——每个打开文件一 tab（可关、可切换、切换保留各自状态）；头行1 文件 tab 栏/右图标组与头行2 工具行（筛选）同 §13.7 口径；无面板种类 tab、无独立附件面板。
- 文件树两来源：① 绑定空间文件夹树（目录/文件元数据；hard deny 路径与条目不出现在树中）；② 本会话附件清单。顶部「筛选文件…」搜索框；点击任一文件在当前面板内打开为该文件的文档 tab 预览/编辑。
- 空间文件数据源：内核 `GET /v1/spaces/{space_id}/files?path=<相对路径>` → `{entries:[{name,rel_path,is_dir,size,mime}]}`（software-design §8.14；读取收窄口径同 software-design §8.5）：相对路径限绑定根内（越界 403，不允许绝对路径与 `..`）；仅元数据，不下发正文。
- 点击空间文件＝经 `POST /v1/chat/attachments/space-file`（`{owner_type,owner_id,space_id,rel_path}`）由内核解绑定空间根并复用附件登记编排转为已登记附件（路径不出内核/main），随后走 §13.7 预览链（复用 preview grant 与 `uwork-preview` 协议，不另造预览协议）。
- 消息附件卡点击定位：点击消息附件卡＝打开 dock 至 workspace 态，文件树定位到「本会话附件」来源并选中该附件、打开为文档 tab 直接预览（无需先展开启动卡）；重复点击同一附件复用既有 tab，不重复签发。

### 13.10 内置浏览器面板（2026-12-04 附件整改登记）

- dock 三态之一（browser）；经启动卡「打开内置浏览器」换 dock 内容进入（非面板种类 tab）；头行1 网页 tab 栏＋新建页（可关、可切换、切换保留各自状态），头行2 工具行＝地址栏＋前进/后退/刷新。renderer 以 `<webview>` 承载（主窗 `webviewTag:true`），独立 session partition（`uwork-browser` 前缀，与主应用登录态、凭证、本地文件协议面隔离）；仅允许 http/https。
- main 挂 `will-attach-webview` 守卫：强制 `sandbox:true` 与 `contextIsolation:true`、禁 `nodeIntegration`、禁 preload、partition 名必须以 `uwork-browser` 前缀校验；不向 webview 注入 `window.uwork`；新窗口弹出拦截、证书错误不放行、下载须确认、网站权限默认拒绝（与 software-design §11.10 内嵌浏览器同口径）。
- 两硬约束沿用 software-design §11.10：不提供 Agent 以浏览器读取网页的工具面，浏览器渲染结果不自动进入模型上下文。

---

## 14. 永久删除

### 14.1 已确认裁定

- 30 天回收站作废，只保留归档和永久删除；旧软删方法/常量删除，已有墓碑行迁移为归档，不保留隐形生命周期。
- 删除工作空间级联永久删除其下全部任务，确认弹窗显示任务数。
- 删除任务时，其专属默认空间一并永久删除；已转为普通空间保留。
- 组织空间只归档，不永久删除；其下任务可单独删除。
- 在途会话拒绝删除。
- 未结清计费拒绝删除。
- 入口：侧栏任务/空间菜单 + 设置“归档”页。
- 任务和空间统一使用普通危险确认弹窗，不输入名称。
- 与聊天重设计同批交付。
- 写端侧元数据审计。
- 合并为一份主实施计划。

### 14.2 删除前置检查

任务删除 `DELETE /v1/sessions/{session_id}`：

- 解析官方 agent_id；新 dispatch 已持久化 agent_id，旧会话经官方列表反查。
- 官方 session 不存在视为 `already_deleted`，继续本地清理；官方 5xx 后复查不存在同样处理。
- 官方 status 必须 idle；running/awaiting_permission/awaiting_external_result 拒绝。
- pending run_state 为 running/awaiting_permission/resumed/waiting_admission，或 dispatch 为 dispatching/unknown，或 edit_resend 为 dispatching/unknown 时拒绝；accepted 历史不阻止。
- billable 轮云端须达终态 closed/stopped/expired（与 §11.5 域内终态同口径；2026-12-01 与 software-design §8.15 同步回写）；open/closing/unknown 拒绝。nonbillable/admission_rejected 放行。
- 专家团/标准作业流程/消息渠道外部托管会话拒绝，避免官方级联超出产品清理范围。
- 默认空间将随任务删除且无其他会话时，先关闭该空间记忆实例；不使用进程内 refcount 作为唯一门禁。
- 组织空间本身不可删除，但其下任务可删。

空间删除 `DELETE /v1/spaces/{space_id}`：

- 请求体必须 `{confirm:true}`，否则 422。
- 组织归属拒绝。
- 先对该空间全部会话执行上述前置检查并解析 agent_id；官方已不存在的会话标记 `already_deleted`，不阻塞；任一在途/未结清则整体拒绝且零改动。
- 同一真实路径可被多个空间绑定；只删除本空间绑定行，不碰其他空间绑定或磁盘文件。

### 14.3 任务删除流程

1. 调官方 `SessionService.delete_session`。
2. 官方 404，或官方 5xx 但复查 session 已不存在，按已删处理；session 仍存在则失败。
3. 关闭该空间记忆实例（仅默认空间将随任务删除时）。
4. 本地事务：
   - 删 `business_space_session`。
   - 清理附件引用、grant、预览授权。
   - 删该 session 的 dispatch 与 terminal pending reply。
   - 保留全部 settle outbox 行（pending/sent/acked/dead）、云端批次、账本和审计；pending 由 outbox worker 继续幂等关闭。
   - 写 `session.deleted` 元数据审计。
5. 若所属空间是该会话的默认空间、仍未转普通且无其他会话：先关闭记忆实例并清记忆目录，成功后才删该空间文件夹绑定与空间行；失败保留空间行供重试。
6. 普通空间与组织空间不随任务删除。
7. 重复删除返回 204。

### 14.4 空间删除流程

1. 逐会话执行官方删除与本地清理；官方已不存在的会话直接进入本地清理。
2. 每完成一个会话即可续跑；任一会话清理失败则保留空间行与剩余本地行，返回失败供重试。
3. 全部会话删除后，关闭空间记忆实例并删除记忆目录；删除成功后才删空间行。
4. 删该空间文件夹绑定行；`business_space_session` 外键级联作为兜底。
5. 写 `space.deleted` 元数据审计，含会话数量、附件数量、绑定数量，不含正文/路径。
6. 重复删除返回 204。

### 14.5 官方能力边界与清理语义

- “永久删除”指官方 session/message 记录与产品关联不可恢复；官方总线/workspace purge 为 best-effort，产品在记录已不存在时按删除成功处理，但审计记录 cleanup complete/warning。
- 官方 `purge_session` 不删共享 `data/` blob；本期不调用 `reset()`，不承诺安全擦除共享 blob。后续如需回收，另立引用计数 GC。
- 记忆目录必须在删除对应空间行前清理；预览授权、附件引用等本地业务行随会话清理。本地清理失败时保留尚未完成的空间/会话行作为重试锚点，已成功的官方删除不恢复。
- 官方专家团 Leader 删除会递归删成员会话；本期直接拒绝专家团/标准作业流程/消息渠道外部托管会话，避免不可见的额外级联。
- 用户绑定文件夹永远不删；只删平台引用、记忆和官方账号目录内的会话 offload。
- 端侧审计由唯一 `AuditWriter` 追加：进程内模块级全局串行，读取 chain_index/entry_hash 与插入必须处于同一 SQLite 写事务；不新增跨进程审计协调机制。

### 14.6 界面善后

- 删除当前打开任务：关闭 relay、abort transport、清空 store、清理 owner、回到 `/chat` 草稿。
- 删除草稿所在空间：清空草稿 owner 与附件，刷新空间/侧栏。
- 删除非当前任务/空间：刷新侧栏、归档页、空间列表和相关查询。
- 侧栏删除置灰使用本地投影 `delete_block_reason`：in_flight/editing/settling；云端最终裁决仍由删除端点返回。
- 危险确认弹窗统一普通样式；空间弹窗显示任务数、记忆清理和“磁盘文件不会删除”。

---

## 15. XMarkdown

- 仅 text 块；`escapeRawHtml=true`，无关闭入口。
- `config:{gfm:true}`；components/componentsProps 模块级稳定常量。
- 根唯一 XProvider 传入 `themeForAppearance` 与 X 的 zhCN locale；不再嵌套第二个 ConfigProvider。
- `openLinksInNewTab=true`；自定义 a 仅允许 https/http/mailto，显式点击经 main。
- 远程图片默认不加载；本地附件走 FileCard。
- TEXT_BLOCK_START/DELTA → hasNextChunk=true；END/chat_permission_request/REPLY_END/终态 → false。
- 同 ID 合成 REPLY_START 不清空块。
- 无尾部光标；reduced-motion 关闭打字机。
- CodeHighlighter 稳定映射；未知语言纯文本；代码/表格内部滚动。
- GFM 表格保留 `th scope="col"`。

---

## 16. A2UI / XCard 探针

- 只验证 A2UI v0.9 未来动态 surface；不进入生产消息链。
- 本地 catalog、固定命令、假数据；禁止远程 catalog。
- 必测 create/update/data/delete、root/邻接表、模板/双向绑定、action、渐进渲染、重复/乱序/重放、非法版本/组件/catalog/surface、超深/超大/异常 JSON Pointer、主题/键盘/焦点/读屏。
- 通过：全部确定、无漂移、远程 catalog 阻断、非法输入隔离、键盘可用；1000 条命令重放 ≤5s，单次交互 p95 ≤100ms，无崩溃/卡死。
- 失败：需改协议、重复命令破坏状态、必须允许任意远程 catalog、非法输入崩溃/原型异常、无法避免动态代码执行、成本不可接受。
- 通过后才考虑薄命令门；XCard 仍是唯一 surface renderer。

---

## 17. 界面状态与消息操作

| 状态 | 展示 | 动作 |
|---|---|---|
| 新会话空态 | 无标题行＋双行 hero/输入卡/预置网格同簇居中 | 填入、附件、发送 |
| 历史加载/失败/空 | 骨架/明确错误/空态；更早历史为滚动触顶自动分页（无按钮，前插按 message_id 幂等去重、视口锚定） | 重试、输入 |
| 运行中 | 流式块、停止钮 | 打断 |
| 等待权限 | 逐请求权限卡、停止钮 | 允许一次、拒绝、打断 |
| 等待客户端结果 | 状态文字、停止钮 | 停止；无普通确认按钮 |
| 恢复中 | 决定已派发、待 applied | 防重复 |
| 等待名额 | waiting_admission | 重试、打断 |
| 准入未知 | 暂无法确认准入/费用 | 重连核对，不自动重发 |
| 准入拒绝 | 原因，无费用 | 修正后新发送 |
| 已完成 | 内容（无计费/积分展示） | 新轮；LLM 回复无操作按钮 |
| 已打断 | 内容（无计费展示） | 新轮 |
| 已过期 | 请发起新任务 | 新轮 |
| 积分/额度停止 | 对应原因 | 充值/申请额度/新轮 |
| 权限撤销 | 消费资格暂停 | 查看原因 |
| 领域错误 | 错误摘要 | 安全重试 |
| 传输离线/重连 | 弱化状态 | 自动/手动重连 |
| 发送/编辑未知 | 正在核对 | reconcile，不自动重发 |
| 编辑用户消息 | 输入区 edit 模式 + 覆盖提示 | 取消、重新发送 |
| 附件失效/被拒/超限 | 对应原因 | 移除、重选 |
| 删除在途/未结清 | 菜单置灰 + 原因 | 停止/等待封账后重试 |

用户消息操作只有复制、重新编辑；LLM 回复消息不显示操作按钮；聊天窗口不显示“消耗明细”链接。终态提示用气泡内弱化文字，不用 Alert/顶部横幅。

**2026-12-01 整改轮界面登记**：

- 用户消息操作＝气泡**外**下方 icon 按钮（复制/重新编辑），默认隐藏，hover 或键盘焦点显现；复制失败短暂提示保留（2026-12-01 二轮反馈：不得嵌在气泡内）；操作行同时展示消息时间（YYYY-MM-DD HH:mm），且仅**最新一条用户消息**提供「重新编辑」，历史用户消息仅复制（三轮反馈）。操作行右缘对齐气泡右缘，气泡宽度自适应正文、不被操作行宽度撑开（四轮反馈）。
- 执行链＝**分段折叠**（2026-12-02 六轮反馈，参考 WorkDeck）：思考游程＝「深度思考」折叠行、工具/权限/问答游程＝「已处理 · 已执行 N」折叠组、叙事正文夹间常显；回合头状态行（进行中/已完成 · 耗时）共享细箭头控制过程区显隐——运行中展开、终态折叠只留回合头＋尾部最终回复，两级均可手动切换；行点击二级展开全文（灰底代码块）；已决权限凭工具结果证据收口为 allowed/rejected 后作为组内「权限确认 · 标题 · 已允许/已拒绝」行展示。快照/历史投影的工具块按 tool_call **原位**输出，保证历史回放顺序与实时输出一致（2026-12-01 二批）。AskUserQuestion 类交互卡入链形态待该能力落地时一并登记。
- 消息列表排布：内容不足一屏时自顶部向下排列；**溢出后必须回退官方默认 packing**（column-reverse 容器在 flex-end 下溢出落到不可滚动侧，整列表不可滚且不定位最新），由 ChatView 按 ResizeObserver 实测切换条件类（四轮反馈修正二轮口径）。
- 工作空间未选择时 chip 文案为「不指定工作空间」（2026-12-01 二轮反馈）。
- 发送框布局：输入卡内底部工具行**左组**＝附件图标＋权限模式选择器，**右组**＝模型选择器＋发送/停止圆钮；卡外不再有附件等悬浮控件。「选择工作空间」选择器保留在输入卡下方独立行并修整样式。发送框不显示价格（含「价格未配置」，价格展示收敛到模型偏好页）。发送框**不再承载运行/等待状态文字**（四轮反馈：状态语义全部由顶栏 icon 承载）。
- 模型切换：成功不提示（选择器即时回显新模型），失败走全局 toast；不再有常驻提示文本行。
- 权限模式选择器（详见 software-design §8.4 末尾档位登记）：三档下拉（图标＋标题＋官方语义描述＋勾选），完全访问红色警示并二次确认；轮次运行中或等待确认时置灰提示「轮次结束后可切换」。
- 聊天窗口不渲染计费/积分信息（含轮次账本行与「本轮观测 N 积分」类文案）；轮次账本轮询仅用于权限到期回填。
- 顶栏＝工作空间图标＋会话标题＋紧随标题的运行状态动画图标（运行主色脉冲/等待确认警示脉冲/等待名额中性脉冲；空闲隐藏；aria-label 保留语义；等待名额且已有保存决定时标题旁提供「重试」入口），不再显示模型名/工作空间名/状态文字，绿点移除；编辑锁横幅保留（图标位置与重试入口＝四轮反馈，状态文字移除同批）；右端 dock 三态图标组（展开/收起/全屏，2026-12-04 登记，§13.7）。

**2026-12-01 五轮反馈界面登记**：

- 执行链行区限高常量＝**320px**（`.uw-step-rows` max-height，超出纵向滚动，组头常驻）；用户消息正文限高常量＝**160px**（超出隐藏）。两值为校准值，实施走查后可调，调整须回写本节。
- 回合头状态行追加净执行时长段（运行中「 · 已工作 N 分钟」、终态「 · 耗时 M分S秒」；口径与显示规则见 §5.3；运行中本地 1s tick＝内核基线＋当前段起点，终态定格）。
- 用户气泡附件卡行：用户消息的附件以官方 FileCard 卡行渲染在**正文上方**（attached/ready/checking 态纯卡）；卡点击开窗口级预览停靠区（§13.7）；AI 消息 flat 附件块同口径可达。
- 用户消息正文限高＋弹窗：正文容器 160px 限高＋弱化「查看详情」入口，点击开受控 Modal 查看全文（全文走 markdownConfig 安全配置＋附件卡行；footer 仅关闭）。
- 发送框附件 header 化：文件卡经官方 `Sender.header` 槽渲染（root 内 textarea 上方），`FileCard.List`（`size="small"`、`overflow="scrollX"`、`removable=!busy`、卡内右上角移除 icon），stale/denied 警示走 FileCard `description`；外置「移除」文字按钮行与 `.uw-attachment-composer-actions` 废除。
- 问答卡（AskUser，四轮预留登记位兑现）：官方 AskUser 问答以卡面渲染在**发送框位置**（同权限卡形制）；每问显示 header chip＋题干＋选项按钮组（multi_select 为勾选）＋「Other」自由文本输入；**整包一次提交**（官方协议要求原子校验，不得逐问发送），提交中防重复、失败回退可交互；已答问答凭 tool_result 证据收口为执行链「问答 · 首问 header · 已回答」行。

**2026-12-04 附件整改界面登记**：附件卡点击打开窗口级预览停靠区（§13.7），其双行头部、系统打开下拉、两来源文件树与全屏样式一律按 §13.7 样式规格执行；dock 未展开态启动卡两入口（打开工作区文件 §13.9／打开内置浏览器 §13.10）与三态切换同见 §13.7。

---

## 18. 键盘、焦点、主题、响应式与无障碍

- Sender 官方 `submitType="enter"`；onKeyDown 只做 canSend 守卫。
- 权限卡输入中不抢焦点；空闲时聚焦首个决策按钮；提交后回原消息或输入框。
- 编辑模式聚焦输入框，覆盖提示可被读屏访问；取消恢复原消息。
- 应用根唯一 XProvider，主题来自 themeForAppearance。
- 组件零色值字面量、零 isDark 分支。
- 输入卡未聚焦 1px 描边；聚焦主色+ring；删除输入区渐变。
- 阅读列/输入卡同宽，最大 860；容器查询；表格/代码内部滚动。
- 助手气泡内消息块（text/thinking/thoughtchain/tool/permission）统一容器节奏：每块包 `div.uw-chat-block[data-block-type]`，统一间距/弱描边/圆角 token，宽度约束 max-width:100%（2026-12-01 UI 修正轮口径）。
- 200% 缩放可用，状态不依赖纯颜色。
- 单一 polite live region；关键错误才 assertive；不逐 token 播报。
- 加载用 aria-busy/progress；焦点环统一；主要动作 ≥32×32。
- 危险确认弹窗焦点圈定，默认焦点在“取消”，确认按钮需二次明确动作。

---

## 19. 验收标准

### 19.1 标识、边界与顺序

- 全链路只有官方 reply_id；dispatch 前不建计费轮。
- renderer 生成 client_message_id，main 校验，内核持久化；单次 send 同 ID 同 digest 幂等，不同 digest 冲突。
- accepted 历史 dispatch 不阻止新发送。
- 草稿确定性 workspace_id 可恢复建会话；绑定失败重试只补绑定。
- 内核唯一调用官方 `/chat/`、云端计费和本地库；main 只代理/relay/安全投影。
- 预检请求含 session_id；先查已有批次，终态轮不重开。
- 单活动自持 MessageInfo store（R-20）＋唯一 Provider；外部切换有 abort→clear→snapshot→attach 屏障。
- 活动流使用 stream_id+seq；重连以官方历史 event_cursor 为屏障。

### 19.2 HITL

- resume 先原子校验全部决定，再获取容量，最后调官方 `/chat/`。
- 多工具决定整包成功或整包拒绝。
- 判重只依据官方持久状态/结果，不读内存 replay log。
- 权限 resolved 以工具状态/结果为证据，不以事件广播为依据。
- official rules 恒空，允许仅本次。
- waiting_admission 可打断，迟到 ack 不复活。
- 所有活跃执行态都有 interrupted/expired/stopped/error 出口。

### 19.3 计费与恢复

- 所有终态经 RoundCloseCoordinator + 现有 settle outbox。
- close 带 finished_reason/stop_reason；过期扫描原子置 expired/closing。
- pending reply 删除旧 status/billed_msg_ids，使用 local_version。
- 启动恢复核对 pending+官方+云端，closed/stopped/expired 不重开。
- GuardService/checkpoint 读取 execution_state，terminal/awaiting/waiting 拒绝新调用。
- 轮次读含观测/应计/实扣/尾差/余额/额度/精度/next_poll。
- 组织/跨账号鉴权与账本范围明确。
- 聊天窗口无“消耗明细”链接。

### 19.4 附件

- 页面无真实路径；目录拖拽 main realpath+lstat 判定。
- drop/paste 只作用于聊天输入区。
- 附件表支持 draft/session owner，首轮原子迁移；显式附件块 ID，不解析文本。
- 上传即同意：上传来源附件无询问中间态（hard deny→denied、身份/存在失败→stale、否则 ready）；preview/system_open/preview_network/edit 均有单次 grant 闭环。
- preview_network 绑定 URL、校验公网地址与重定向。
- read_attachment 走官方 Toolkit 与官方只读快路径（附件域不注入规则），单次输出 1 MiB，hard deny 工具内重验。
- 50 项计入 selected/validating；不设固定 1GB 警告。
- 删除 owner 不删源文件；会话删除/草稿放弃实际调用 cleanup。

### 19.5 编辑重发

- 用户消息有复制、重新编辑；LLM 回复无操作按钮。
- 编辑确认后截断目标消息及后续上下文，新发送复用普通 precheck/计费链。
- 截断使用官方公开 storage API 与官方会话锁，不直写 engine.db。
- 删除/state/send 任一步崩溃均可由同一 dispatch reconcile 恢复；首条消息使用 target_created_at 恢复，先查官方 queue/history，不重复发送。
- AgentState 全量重置并清理 replay/checkpoint/active reply registry；snapshot/history 等待同一 edit lock，不返回部分历史。
- 旧回复计费不撤销，云端账本与 settle outbox 保留。
- 编辑 unknown 不提前改变 UI，不自动重发。

### 19.6 永久删除

- 回收站作废；归档仍可恢复。
- 空间删除级联删除全部任务；默认空间随任务删除；组织空间只归档。
- 在途、awaiting、waiting_admission、edit unknown、未结清计费均拒绝且零改动。
- 官方 session/message 删除，本地关联、附件、grant、dispatch、terminal pending 清理。
- 账单、账本、审计保留；用户磁盘文件永不删除。
- 重复删除返回 204；官方 5xx 但 session 已不存在时按已删处理。
- 本地业务或记忆目录清理失败时保留尚未完成的空间/会话行供重试；官方 offload 的 best-effort warning 只记审计。
- 侧栏与归档页均有入口；统一普通危险确认；空间弹窗显示任务数。
- 不调用 Workspace.reset，不承诺删除共享 data blob。

### 19.7 UI 与安全

- 官方原始事件完整持久化；main 投影后 renderer 无路径/stack/未知字段；工具结果全文回传（视觉限高，零字节截断，§5.4 显示披露）；附件块仅元数据。
- 聊天消息/事件不含文件正文；文件正文仅经预览协议与 edit 内容通道两个受控开口（§13.7/§13.8）。
- 原始 HTML 转义；代码/表格/链接稳定映射。
- 无尾部光标；减弱动效关闭打字机。
- awaiting_external_result 有明确状态。
- 根唯一 XProvider 且主题/locale 不重置。
- XCard 未过探针不进入生产。
- 键盘、焦点、明暗、响应式、对比度有证据。

---

## 20. 实施边界

1. 先回写 software-design/client-ui/client/glossary，再实现。
2. 引入 x-sdk 2.10.0；XCard 只允许探针环境。
3. 删除旧开轮、自生成计费 ID、双 close、权限决策表、执行 outbox、RoundWatch、产品轮事件、双轨兼容。
4. 保持官方会话、HITL、Toolkit、PermissionEngine、队列、事件、Markdown、Electron 直接复用。
5. 编辑重发只使用官方公开 StorageBase、MessageBus 清理接口与官方 session run lock；不导入私有 SQL/AgentScope 模块。
6. 永久删除只调用官方 session delete；不调用 Workspace.reset，不直删用户文件夹。
7. 不引入第二聊天 store、第二 SSE parser、第二权限引擎、第二主题系统、通用卡片渲染器。
8. 所有旧测试/夹具随契约同步迁移或删除，不以兼容分支保留。
9. 永久删除计划不再作为独立执行计划；其裁定与任务并入本设计对应实施阶段。

---

## 21. 风险与验证

| 项目 | 风险 | 验证方式 |
|---|---|---|
| 单次 send 幂等 | session 创建响应丢失 | 同 client_message_id 重放、deterministic workspace_id |
| REPLY_START 预检 | 拒绝终态、响应丢失 | 真实内核/云端红例 |
| resume 原子顺序 | 官方状态竞争、多工具冲突 | 并发/重复恢复、崩溃窗口 |
| 启动恢复 | pending 与官方/云端不一致 | 重启矩阵、故障注入 |
| close coordinator | outbox 重试、closing 卡住 | 扫描/故障注入 |
| 单活动聊天槽 | 切换竞态、占位消息归并 | 真实导航矩阵 |
| 编辑截断 | 删除/state/send 中间崩溃、部分截断 | dispatch reconcile 故障注入 |
| 永久删除 | 官方删除后本地失败、team 级联、offload 清理失败 | 重试/5xx/级联/磁盘保留矩阵 |
| 轮次读 | 组织鉴权、mixed 精度、轮询 | 真实账单数据 |
| 附件工具 | 大文件、权限、输出上限 | 类型/大小/路径矩阵、1 MiB 校准 |
| grant | nonce 重放、文件替换、URL 替换 | 并发/TOCTOU/SSRF 红验 |
| XCard | 重放、远程 catalog、性能 | 隔离探针 |

---

## 22. 官方参考

- [AgentScope 创建会话](https://docs.agentscope.io/api-reference/sessions/create-a-new-session)
- [AgentScope 删除会话](https://docs.agentscope.io/api-reference/sessions/delete-a-session)
- [AgentScope 状态持久化](https://docs.agentscope.io/en/versions/2.0.12/building-blocks/agent/run-agent#state-persistence)
- [AgentScope HITL](https://docs.agentscope.io/en/versions/2.0.12/building-blocks/agent/human-in-the-loop)
- [AgentScope 编辑待发送队列项](https://docs.agentscope.io/api-reference/chat/edit-one-pending-user-turn)
- [AgentScope 工作区资源生命周期](https://docs.agentscope.io/en/versions/2.0.12/building-blocks/workspace/manage-resources)
- [AgentScope Context Offload](https://docs.agentscope.io/en/versions/2.0.12/building-blocks/context/offload-context)
- [ChatGPT 文件上传限制](https://help.openai.com/en/articles/8555545-uploading-files-and-audio-to-chatgpt)
- [Claude 文件创建与限制](https://support.claude.com/en/articles/12111783-create-and-edit-files-with-claude)
- [Open WebUI 文件管理](https://docs.openwebui.com/features/chat-conversations/data-controls/files/)
- [Ant Design X Bubble](https://x.ant.design/components/bubble-cn/)
- [Ant Design X Sender](https://x.ant.design/components/sender-cn/)
- [Ant Design X ThoughtChain](https://x.ant.design/components/thought-chain-cn/)
- [Ant Design X Attachments](https://x.ant.design/components/attachments-cn/)
- [Ant Design X FileCard](https://x.ant.design/components/file-card-cn/)
- [Ant Design X XProvider](https://x.ant.design/components/x-provider-cn/)
- [自定义 Chat Provider](https://x.ant.design/x-sdks/chat-provider-custom-cn/)
- [XRequest](https://x.ant.design/x-sdks/x-request-cn/)
- [XMarkdown 流式渲染](https://x.ant.design/x-markdowns/streaming-cn/)
- [XMarkdown API 与安全](https://x.ant.design/x-markdowns/examples-cn/)
- [XCard A2UI v0.9](https://x.ant.design/x-cards/a2ui-v-0-9/)
- [Electron webUtils](https://www.electronjs.org/docs/latest/api/web-utils)
- [Electron dialog](https://www.electronjs.org/docs/latest/api/dialog)
- [Electron shell](https://www.electronjs.org/docs/latest/api/shell)
- [Electron protocol](https://www.electronjs.org/docs/latest/api/protocol)

---

## 23. 全链验收记录（Task 20，2026-12-01）

### 23.1 校准常量（已锁定）

- read_attachment 单次输出上限：1 MiB（校准门实测 ≥4 MiB 不截断后收敛到 1 MiB
  登记值，见 `uwork-client/backend/tests/test_attachment_output_calibration.py`）；
  preview_network 单次抓取同上限，均不开放配置面。
- grant TTL：preview·system_open·preview_network·edit 300 秒（初版；edit 为经验值，
  不开放配置面，按真实交互再校准）。

### 23.2 XCard 探针结论（Task 14，仅探针）

- A2UI v0.9 协议在隔离探针环境可用（命令构造、自绘组件、surface 登记簿、远程
  catalog 拒绝、性能余量大），但存在字面量/路径歧义、catalog 建议性校验、未知
  版本静默丢弃等怪癖——**XCard 不进入生产消息链，薄命令门兜底后另行评估**。
- 证据：`ledger/task14-report.md`（探针性能实测与怪癖清单）。

### 23.3 真实验证证据（2026-12-01）

| 验证项 | 命令／来源 | 结果 |
|---|---|---|
| 全链 E2E（十类场景 11 用例） | `UWORK_DATA_ROOT=$(mktemp -d) uv run pytest tests/test_e2e_chat_redesign.py tests/test_e2e_foundation.py -q` | 红测先行（首轮 EXIT=1 记录在案）后转绿：最终 12 passed（redesign 11＋foundation 1），EXIT=0（2026-12-01） |
| 云端全量 IT | `./mvnw -am -q -Dtest='*IT' -Dgroups=it -Dsurefire.exclude.it= test` | 首跑 544 用例 3 失败（迁移链演进后期望滞后＋上游种子收敛）；移交修复轮更新期望（CloudSchemaIT/OpsConsoleFlowIT 改 Flyway 动态断言、PricingPublicIT 改现役契约）后复跑 **EXIT=0，544 用例 0 失败 0 错误**（t20-handoff-fix-report.md） |
| 客户端冒烟 | `pnpm smoke:chat` | `SMOKE_PASS chat`（契约驱动重写：单次 send＋快照/附件＋安全投影） |
| 前端全量静态/测试 | `make client-check`、vitest | T19 收口 716 用例绿；T20 移交修复后 **719 用例**（108 文件）0 回归；授权合入前审核修复轮后 **752 用例**（111 文件）0 回归，tsc 0 |
| 内核全量 | `UWORK_DATA_ROOT=$(mktemp -d) make kernel-test` | 649 passed；授权合入前审核修复轮后 **663 passed**（0 失败；ruff 0、mypy 0、单文件≤400） |
| 授权合入前全面审核（2026-12-01） | 六泳道独立审核＋修复轮＋独立复核（账本 audit-*-2026-12.md、audit-final-2026-12.md） | 新发现 P1×12（resume 体态分支、快照 lifecycle、同轮二次权限卡、会话复核守卫、恢复补预检门控序、主窗导航/开窗守卫、真源回写六处）全部修复并复核；复验门＝上两行最终数字＋护栏（terms/dep-direction/kernel-budget/退役门 0，doc-links 仅既有 docs/reports 资产断链）；云端未改动沿用 544 IT 在案 |
| 浏览器验收矩阵 | agent-browser 预览桩逐项截图与控制台检查（t20-m1~m8，ledger/artifacts/） | 2026-12-01 统筹轮逐项走查：新会话首条/流式块/权限卡四动作（允许·拒绝·提交·打断）/终态弱化文字/附件入口（底部工具行）/模型切换/编辑入口/删除菜单（归档→删除序）/浅色/深色/200%/键盘焦点 12 项通过；断线重连（桩无场景，jsdom 传输三分支测试在案）与 reduced-motion（工具无媒体模拟能力，jsdom 断言在案）2 项受限如实登记；草稿流渲染 preview 正常（chat-smoke Electron 观察项为环境特有，登记归真实 Electron 走查）；桩种子 id 撞名已修（全新会话 console 0 错误） |
