# 客户端聊天窗口重设计实施计划（2026-11）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
>
> 用户偏好覆盖：实施使用 Qoder 新会话与隔离工作树，不调用 Agent 子代理；每个任务完成后执行真实验证与代码复核。本计划当前只授权编写文档，不授权改代码、改测试、建分支、提交或运行构建/测试。

**Goal:** 按定稿设计替换客户端聊天发送、流式渲染、HITL、计费轮、附件与安全渲染链路，使官方 `reply_id` 贯穿执行到封账，并实现用户消息截断重发、任务/空间永久删除，删除旧开轮端点、双 ID、双 close、内存判重、30 天回收站和无界聊天 store。

**Architecture:** 内核成为官方 `/chat/`、云端计费和本地业务库的唯一调用方，并提供单次幂等 send、snapshot、history、model switch、resume、interrupt、round read、编辑恢复与附件产品面；main 只代理产品面、relay 官方 SSE，并在 IPC 出口做 renderer 安全投影。官方原始事件完整持久化，HITL 只依据官方持久状态判重；本地 dispatch/pending reply、启动恢复和现有 settle outbox 构成唯一执行/封账恢复链，永久删除只清平台关联且保留 settle outbox 与用户磁盘文件。

**Tech Stack:** Python 3.12、AgentScope 2.0.12、FastAPI、SQLite、httpx；Electron 45、React 19、TypeScript 7、Vite、Ant Design 6.7.1、Ant Design X 2.10.0、`@ant-design/x-sdk@2.10.0`、`@ant-design/x-markdown@2.10.0`；Java 25、Spring Boot 4.1.2、MySQL、Flyway、Hutool。

**Spec:** [聊天窗口重设计](../design/chat-window-redesign-2026-11.md)

## Global Constraints

- AgentScope 严格钉版 `2.0.12`；只使用官方公开 API，禁止导入 `agentscope.*._*` 私有模块，禁止 monkeypatch。
- Ant Design X、x-sdk、x-markdown 均使用 `2.10.0`；`@ant-design/x-card@2.10.0` 只允许隔离探针。
- 全链路唯一执行轮标识是官方 `reply_id`；`client_message_id` 只是 renderer 生成、main 校验、内核持久化的发送幂等键。
- 取消 dispatch 前开轮端点、自生成计费 ID、双 ID 映射、prepare/dispatch 两阶段发送和双轨兼容。
- 预检发生在官方 `REPLY_START` 之后、首次模型/工具调用之前；请求必须含 `reply_id/session_id/space_id/model_id`。
- 内核唯一调用官方 `/chat/`、云端计费和本地业务库；main 不直读 `platform.db`、不直调云端计费、不直读官方历史/状态。
- 官方原始事件完整进入官方持久化链路；agent middleware 不丢弃/替换官方事件。renderer 安全投影只在 main IPC 出口进行。
- 官方历史/状态是 HITL 真源；不建权限决策表，不读内存 replay log 判重。
- 所有终态只经 `RoundCloseCoordinator` 和现有 `business_settle_outbox`；启动时由 `RoundRecoveryService` 核对非终态 pending。
- 会话正文、HITL、附件和路径只留在本地；云端不承诺跨设备会话续跑，`execution_state` 只是可延迟容量提示。
- renderer 聊天消息/事件不接收凭据、内核票据、原始工具输入/结果、绝对附件路径、提示词、文件正文或 error stack；专用 preview sandbox 显示文件内容为例外。
- 附件按 draft/session owner 登记，首轮原子迁移；每 owner 最多 50 个活跃引用，selected/validating 也计数；不设固定 1GB 警告。
- `read_attachment` 单次输出暂定 1 MiB，实施前必须用真实模型/工具限制校准；action 仅 metadata/text/data，不预留 OCR 空实现。
- 权限允许仅本次，官方 `rules=[]`；hard deny 不能被附件选择、预览、系统打开或用户确认覆盖。
- 编辑采用“截断后续并重发”：产品 edit lock 与 snapshot/history 共用，官方 run lock TTL 600 秒；新发送 accepted 前 renderer 保留稳定旧视图，unknown 不自动重发。
- 只保留归档和永久删除；组织空间只归档，在途/编辑中/未结清会话拒绝删除，永久删除不删除用户磁盘文件、不调用 `Workspace.reset()`。
- 文档与代码注释一律中文；新术语先登记 `docs/design/glossary.md`；接口/表/状态先回写 `docs/design/software-design.md` 再实现。
- 内核单文件不超过 400 行；超过时按职责拆文件。
- 禁止未经授权的数据库重建/清库；Maven scoped 命令带 `-am`，IT 过滤同时带 `-Dtest`，以真实退出码和 surefire XML 为证据。
- 提交只在用户明确授权后执行；未授权时任务停在“验证通过、待提交”。不得 `--no-verify`、不得强推、不得跳过签名或钩子。

---

## 0. 基线、任务依赖与完成定义

### 0.1 已核实的当前基线

| 事实 | 证据 | 计划处置 |
|---|---|---|
| main 先调 `/v1/chat/{session_id}/round`，再直调官方 `/chat/` | `uwork-client/frontend/src/main/chat.ts` | 删除，改单次内核 `/v1/chat/send` |
| 本地 outbox 只有表与 interrupt 写入，无投递器 | `local_schema.sql`、全仓检索 | 保留表，补唯一投递器与恢复服务 |
| 旧 pending 表含 `status/billed_msg_ids` | `local_schema.sql` | 一次性迁移到 run_state/local_version |
| x-sdk 尚未安装 | `uwork-client/frontend/package.json` | 引入 `2.10.0` |
| 官方 SSE 帧不带 cursor | AgentScope `_router/_session.py` | 历史 cursor 做屏障，活动流用 stream_id+seq |
| 官方 `/chat/` 返回 queued/queue_item_id | AgentScope `_router/_chat.py` | send 响应不伪造 reply_id |
| 当前 `chat:open` 等待整条 SSE 结束 | `main/chat.ts:openStream` | 后台 relay，attach 前缓冲 |
| 官方 `UserConfirmResultEvent` 先广播后校验 | AgentScope `_service/_chat.py` | 只以重新读取的官方持久状态判重 |
| 当前 GuardService 不读 execution_state | `GuardService.java` | 新字段必须进入 admit/checkpoint |
| 附件链路尚无实现 | frontend/kernel 均无附件模块 | 新增引用、grant、preview、tool 与 cleanup |

### 0.2 任务依赖

```text
T1 契约/依赖/1MiB 校准
 ├─ T2 本地 schema/store
 │   ├─ T4 轮生命周期/恢复/outbox
 │   │   ├─ T5 单次 send/snapshot/history/model
 │   │   │   └─ T6 HITL/interrupt/round read
 │   │   └─ T7 附件 store/service/grant/cleanup
 │   │       └─ T8 read_attachment 官方工具
 │   └─ T9 Electron 附件 IPC/preview
 └─ T3 云端轮契约/Guard/轮读/账本
     ├─ T4
     ├─ T6
     └─ T20 全链验收

T5 + T6 + T9 → T10 main IPC/SSE/安全投影
T10 → T11 x-sdk Provider/单活动槽
T11 → T12 renderer 状态与组件
T12 → T13 XMarkdown/主题/无障碍
T2 + T3 + T4 + T5 + T6 + T7 + T8 + T9 + T10 + T11 + T12 + T13 → T14 XCard 探针
T5 + T7 + T11 + T12 → T15 编辑后端 → T16 编辑前端
T5 + T6 + T7 + T11 + T12 → T17 删除后端 → T18 删除前端
T14 + T15 + T16 + T17 + T18 → T19 旧测试迁移与清零门 → T20 总验收
```

### 0.3 每个任务的完成定义

- 红测先失败，且失败原因指向本任务缺失能力。
- 实现后 scoped 测试全绿，真实退出码为 0；不得用管道掩盖退出码。
- 相关 lint/typecheck 通过；Java scoped 命令带 `-am`。
- 旧机制及其测试同步删除或迁移，不以兼容分支保留。
- 复核 diff 只含本任务文件；并行会话写入按 hunk 归因。
- 用户未授权提交时，不执行 commit。

---

## 1. 目标文件地图

| 文件 | 责任 |
|---|---|
| `uwork-client/backend/uwork_kernel/schema/local_schema.sql` | dispatch、pending、attachment、grant 表 |
| `uwork-client/backend/uwork_kernel/db.py` | schema 幂等补齐与旧 pending 迁移 |
| `uwork-client/backend/uwork_kernel/chat_store.py` | dispatch/pending 持久化与事务不变量 |
| `uwork-client/backend/uwork_kernel/billing_round.py` | 云端 precheck/checkpoint/execution/close/read 客户端 |
| `uwork-client/backend/uwork_kernel/billing_gate.py` | REPLY_START 预检、HITL 暂停、终态感知中间件 |
| `uwork-client/backend/uwork_kernel/chat_round.py` | context resolver、terminal mapping、close coordinator |
| `uwork-client/backend/uwork_kernel/round_recovery.py` | 启动/定时核对 pending、官方、云端 |
| `uwork-client/backend/uwork_kernel/settle_outbox.py` | 现有 settle outbox 的唯一投递器 |
| `uwork-client/backend/uwork_kernel/official_client.py` | ASGITransport 调用同进程官方非流式路由 |
| `uwork-client/backend/uwork_kernel/model_config.py` | platform/BYOK 模型配置唯一解析 |
| `uwork-client/backend/uwork_kernel/model_switch.py` | 既有 `/v1/sessions/{session_id}/model` 改造为 model_id 产品面 |
| `uwork-client/backend/uwork_kernel/chat_send.py` | 单次幂等 send、草稿恢复、reconcile |
| `uwork-client/backend/uwork_kernel/chat_edit.py` | 用户消息截断重发、官方 storage/state 编排 |
| `uwork-client/backend/uwork_kernel/chat_locks.py` | 编辑与快照共享的会话级串行锁 |
| `uwork-client/backend/uwork_kernel/spaces_delete.py` | 任务/工作空间永久删除、前置校验与级联 |
| `uwork-client/backend/uwork_kernel/audit.py` | 端侧元数据审计唯一写入器 |
| `uwork-client/backend/uwork_kernel/chat_snapshot.py` | 官方历史/status/round/附件/model 快照 |
| `uwork-client/backend/uwork_kernel/chat_sidebar.py` | 官方会话列表与空间/绑定/归档聚合 |
| `uwork-client/backend/uwork_kernel/chat_hitl.py` | 多工具原子校验、resume、持久状态判重 |
| `uwork-client/backend/uwork_kernel/chat_router.py` | 聊天产品路由薄层 |
| `uwork-client/backend/uwork_kernel/interrupt.py` | 官方 interrupt + 统一 coordinator |
| `uwork-client/backend/uwork_kernel/path_policy.py` | 附件/空间共用 canonical path、hard deny、ask |
| `uwork-client/backend/uwork_kernel/attachment_store.py` | 附件行、消息引用、grant、nonce、owner cleanup |
| `uwork-client/backend/uwork_kernel/memory_registry.py` | 空间记忆实例与删除前强制关闭 |
| `uwork-client/backend/uwork_kernel/attachment_service.py` | 登记、重验、授权、预览/系统打开解析、审计 |
| `uwork-client/backend/uwork_kernel/attachment_tool.py` | 官方 `read_attachment` ToolBase |
| `uwork-client/backend/uwork_kernel/attachment_policy.py` | 每轮官方 PermissionEngine 规则注入 |
| `uwork-client/backend/uwork_kernel/attachment_router.py` | 附件产品 API |
| `uwork-client/frontend/src/main/chat.ts` | 产品 IPC 代理、单流生命周期 |
| `uwork-client/frontend/src/main/chat-stream.ts` | 官方 SSE 解析、stream envelope、attach buffer |
| `uwork-client/frontend/src/main/chat-event-projection.ts` | 原始官方事件到 renderer 的安全投影 |
| `uwork-client/frontend/src/main/chat-snapshot.ts` | 内核快照到 renderer 的安全投影 |
| `uwork-client/frontend/src/main/attachments.ts` | 文件选择、限定区 drop/paste、grant、preview、shell |
| `uwork-client/frontend/src/preload/index.ts` | 白名单 IPC；限定区 webUtils 转路径 |
| `uwork-client/frontend/src/shared/chat-events.ts` | renderer 安全事件类型 |
| `uwork-client/frontend/src/renderer/src/api.ts` | renderer 自持 IPC 类型 |
| `uwork-client/frontend/src/renderer/src/pages/chat/ChatWorkspace.tsx` | 跨草稿/会话路由持有唯一 store/Provider |
| `uwork-client/frontend/src/renderer/src/pages/chat/model.ts` | 消息/块/生命周期/轮次/附件类型 |
| `uwork-client/frontend/src/renderer/src/pages/chat/reduce.ts` | envelope 归约、终态与旧 CUSTOM 保留 |
| `uwork-client/frontend/src/renderer/src/pages/chat/fromHistory.ts` | 安全历史到唯一消息模型 |
| `uwork-client/frontend/src/renderer/src/pages/chat/UWorkChatProvider.ts` | x-sdk 自定义 Provider |
| `uwork-client/frontend/src/renderer/src/pages/chat/ipcSseFetch.ts` | send + IPC 事件回调 + 合成 REQUEST_COMPLETE |
| `uwork-client/frontend/src/renderer/src/pages/chat/useActiveChat.ts` | 单活动槽、草稿迁移、snapshot/attach、重连 |
| `uwork-client/frontend/src/renderer/src/pages/chat/useRoundPolling.ts` | 当前可见轮次轮询 |
| `uwork-client/frontend/src/renderer/src/pages/chat/blocks/Blocks.tsx` | Bubble 块编排、Think/ThoughtChain 折叠、用户消息 Actions |
| `uwork-client/frontend/src/renderer/src/pages/chat/PermissionCard.tsx` | HITL 权限卡 |
| `uwork-client/frontend/src/renderer/src/pages/chat/RoundSummary.tsx` | open/closing/closed/mixed/error/nonbillable |
| `uwork-client/frontend/src/renderer/src/pages/chat/AttachmentList.tsx` | Attachments/FileCard 与安全动作 |
| `uwork-client/frontend/src/renderer/src/components/SessionTree.tsx` | 任务/空间菜单、删除入口与置灰原因 |
| `uwork-client/frontend/src/renderer/src/pages/settings/ArchivePage.tsx` | 已归档任务/空间永久删除入口 |
| `uwork-client/frontend/src/renderer/src/pages/chat/markdownConfig.tsx` | 稳定 Markdown 映射与链接门 |
| `uwork-client/frontend/src/renderer/src/pages/Chat.tsx` | 页面编排，不自持第二 store |
| `uwork-client/frontend/src/renderer/src/components/ChatComposer.tsx` | Sender、附件、模型、空间、发送/停止 |
| `uwork-client/frontend/src/renderer/src/main.tsx` | 根唯一 XProvider |
| `uwork-server/src/main/resources/db/migration/V9__chat_round_contract.sql` | session/execution/state_version/closing_since |
| `uwork-server/src/main/java/com/uwork/server/billing/*` | 云端预检、容量、Guard、close、轮读、账本 |
| `docs/design/{software-design,client-ui,client,glossary}.md` | 契约、判据、故事、术语回写 |

---

## 2. 共享契约

### 2.1 内核 Python

```python
from __future__ import annotations

DispatchOwner = tuple[Literal["draft", "session"], str]
AttachmentOperation = Literal[
    "attachment_add", "preview", "system_open", "preview_network",
]

class BatchState(StrEnum):
    YES = "yes"
    NO = "no"
    UNKNOWN = "unknown"

class RunState(StrEnum):
    RUNNING = "running"
    AWAITING_PERMISSION = "awaiting_permission"
    RESUMED = "resumed"
    WAITING_ADMISSION = "waiting_admission"
    ADMISSION_REJECTED = "admission_rejected"
    TERMINAL = "terminal"

class ChatSendPayload(BaseModel):
    text: str
    space_id: str | None = None
    model_id: str
    attachment_ids: list[str] = Field(default_factory=list)

class SendCommand(BaseModel):
    client_message_id: str
    owner_type: Literal["draft", "session"]
    owner_id: str
    payload: ChatSendPayload

class DispatchRecord(BaseModel):
    client_message_id: str
    account_id: str
    owner_type: Literal["draft", "session"]
    owner_id: str
    payload_json: str
    payload_digest: str
    operation: Literal["send", "edit_resend"]
    target_message_id: str | None = None
    target_created_at: str | None = None
    anchor_message_id: str | None = None
    status: Literal["prepared", "dispatching", "accepted", "unknown"]
    session_id: str | None = None
    agent_id: str | None = None
    bind_status: int | None = None
    queue_item_id: str | None = None
    reply_id: str | None = None
    error_code: str | None = None
    created_at: str
    updated_at: str

class EditResendCommand(BaseModel):
    client_message_id: str
    session_id: str
    target_message_id: str
    payload: ChatSendPayload

class DeleteSessionCommand(BaseModel):
    session_id: str
    agent_id: str | None = None

class DeleteSpaceCommand(BaseModel):
    space_id: str
    confirm: bool

class OfficialResponse(BaseModel):
    status_code: int
    body: dict

class DispatchView(BaseModel):
    client_message_id: str
    owner_type: Literal["draft", "session"]
    owner_id: str
    operation: Literal["send", "edit_resend"]
    target_message_id: str | None = None
    target_created_at: str | None = None
    anchor_message_id: str | None = None
    status: Literal["prepared", "dispatching", "accepted", "unknown"]
    session_id: str | None = None
    agent_id: str | None = None
    bind_status: int | None = None
    queue_item_id: str | None = None
    reply_id: str | None = None
    error_code: str | None = None

class ActiveEditView(BaseModel):
    client_message_id: str
    target_message_id: str
    status: Literal["dispatching", "unknown"]

# snapshot.active_edit 使用 ActiveEditView；无活动编辑时为 null。
class SessionSidebarView(BaseModel):
    session_id: str
    space_id: str | None
    archived: bool
    delete_block_reason: Literal["in_flight", "editing", "settling"] | None

class SpaceSidebarView(BaseModel):
    space_id: str
    name: str
    owner_type: Literal["account", "organization"]
    session_count: int
    archived: bool

class PendingReplyView(BaseModel):
    reply_id: str
    session_id: str
    run_state: str
    stop_reason: str | None
    local_version: int
    batch_state: Literal["yes", "no", "unknown"]

class PermissionDecisionInput(BaseModel):
    tool_call_id: str
    request_digest: str
    confirmed: bool

class HitlResumeResult(BaseModel):
    status: Literal[
        "dispatched",
        "dispatched_pending_validation",
        "waiting_admission",
        "already_applied",
        "conflict",
        "interrupted",
    ]
    reply_id: str
    cloud_state_version: int | None = None
    code: str | None = None

class AttachmentView(BaseModel):
    attachment_id: str
    owner_type: Literal["draft", "session"]
    owner_id: str
    name: str
    size: int
    mime: str
    status: str

class AttachmentRefView(BaseModel):
    attachment_id: str
    source_message_id: str
    source_block_id: str
    client_message_id: str | None = None

class GrantIssueResult(BaseModel):
    grant_id: str
    operation: AttachmentOperation
    expires_at: str
    policy_version: int
    error_code: str | None = None

class GrantConsumeResult(BaseModel):
    ok: bool
    code: str | None = None
    real_path: str | None = None
    mime: str | None = None
    preview_kind: str | None = None
    preview_session_id: str | None = None

class ChatSendService:
    async def send(self, command: SendCommand) -> DispatchView: ...
    async def reconcile(self, client_message_id: str) -> DispatchView: ...
    async def pending(self, owner: DispatchOwner) -> list[DispatchView]: ...

class OfficialSessionLocks(Protocol):
    async def acquire_session_run_lock(
        self, session_id: str, ttl_seconds: int = 600,
    ) -> bool: ...

class ChatEditService:
    async def edit_and_resend(self, command: EditResendCommand) -> DispatchView: ...
    async def reconcile(self, client_message_id: str) -> DispatchView: ...

class SessionDeleteService:
    async def delete_session(self, command: DeleteSessionCommand) -> None: ...

class SpaceDeleteService:
    async def delete_space(self, command: DeleteSpaceCommand) -> None: ...

class AuditWriter:
    def append(
        self,
        conn: sqlite3.Connection,
        event_type: str,
        payload: dict[str, object],
    ) -> None: ...

class RoundCloseCoordinator:
    async def mark_terminal(
        self,
        reply_id: str,
        *,
        product_state: Literal[
            "completed", "interrupted", "expired", "stopped", "error",
            "admission_rejected",
        ],
        finished_reason: str | None,
        stop_reason: str | None,
    ) -> PendingReplyView: ...

class ChatHitlService:
    async def resume(
        self,
        session_id: str,
        agent_id: str,
        reply_id: str,
        decisions: list[PermissionDecisionInput],
    ) -> HitlResumeResult: ...

class AttachmentService:
    async def register(
        self,
        owner: DispatchOwner,
        real_path: str,
        device_id: str,
    ) -> AttachmentView: ...

    async def validate(self, attachment_id: str) -> AttachmentView: ...

    async def get(self, attachment_id: str) -> AttachmentView: ...

    async def classify_read(self, attachment_id: str) -> PermissionDecision: ...

    async def issue_grant(
        self,
        attachment_id: str,
        operation: AttachmentOperation,
        nonce: str,
        *,
        preview_session_id: str | None = None,
        parent_grant_id: str | None = None,
        target_url: str | None = None,
    ) -> GrantIssueResult: ...

    async def consume_grant(
        self,
        grant_id: str,
        nonce: str,
        *,
        target_url: str | None = None,
    ) -> GrantConsumeResult: ...

    async def cleanup_owner(self, owner: DispatchOwner) -> None: ...
```

`GrantIssueResult` 不含 nonce 明文；nonce 由 main 生成并只保留在本次操作内存中。

### 2.2 云端 Java

```java
public record PrecheckRequest(
        String reply_id,
        String session_id,
        String space_id,
        String model_id) {}

public record ExecutionStateRequest(
        String execution_state,
        Long expected_state_version) {}

public record CloseRequest(
        String finished_reason,
        String stop_reason) {}

public record RoundReadResponse(
        String reply_id,
        String session_id,
        String status,
        String execution_state,
        long state_version,
        String stop_reason,
        String finished_reason,
        Instant expires_at,
        Instant closing_since,
        Instant settled_at,
        BigDecimal observed_credits,
        BigDecimal accrued_credits,
        BigDecimal settled_credits,
        BigDecimal platform_covered_credits,
        BigDecimal effective_balance,
        BigDecimal effective_quota,
        String precision_summary,
        int rate_version,
        int rules_version,
        Instant updated_at,
        Long next_poll_after_ms) {}

public record RoundLedgerView(
        String reply_id,
        String scope,
        List<RoundLedgerItem> items,
        BigDecimal platform_covered_credits) {}

public record RoundLedgerItem(
        String request_id,
        String model_id,
        String precision,
        BigDecimal charged_credits,
        String type) {}
```

`RoundService` 方法：

```java
BatchRow precheck(SessionPrincipal principal, PrecheckRequest request);
BatchRow transitionExecution(
        SessionPrincipal principal,
        String replyId,
        ExecutionStateRequest request);
BatchRow round(SessionPrincipal principal, String replyId);
BatchRow close(
        SessionPrincipal principal,
        String replyId,
        CloseRequest request);
RoundLedgerView ledger(
        SessionPrincipal principal,
        String replyId);
```

### 2.3 renderer TypeScript

```ts
export type ChatLifecycle =
  | "draft"
  | "running"
  | "awaiting_permission"
  | "awaiting_external_result"
  | "waiting_admission"
  | "resumed"
  | "admission_rejected"
  | "completed"
  | "interrupted"
  | "expired"
  | "stopped"
  | "error";

export interface ChatMessage {
  schema_version: 1;
  message_id: string;
  reply_id?: string;
  role: "user" | "assistant" | "system";
  lifecycle: ChatLifecycle;
  terminal?: {
    finished_reason: string;
    stop_reason?: string;
    user_text: string;
    retryable: boolean;
  };
  blocks: ChatBlock[];
  client_message_id?: string;
  transport: "connected" | "reconnecting" | "offline" | "closed";
  billing?: RoundSummary;
}

export interface StreamEnvelope {
  stream_id: string;
  seq: number;
  event_id: string;
  session_id: string;
  event: StreamEvent;
}

export interface ChatSendInput {
  client_message_id: string;
  sessionId?: string;
  draftId?: string;
  text: string;
  spaceId?: string;
  modelId: string;
  attachmentIds: string[];
}

export interface ChatEditInput {
  client_message_id: string;
  sessionId: string;
  targetMessageId: string;
  text: string;
  modelId: string;
  attachmentIds: string[];
}

export interface ActiveEdit {
  client_message_id: string;
  target_message_id: string;
  status: "dispatching" | "unknown";
}

export type DeleteBlockReason = "in_flight" | "editing" | "settling" | null;

export interface SessionSidebarItem {
  session_id: string;
  space_id: string | null;
  archived: boolean;
  delete_block_reason: DeleteBlockReason;
}

export interface SpaceSidebarItem {
  space_id: string;
  name: string;
  owner_type: "account" | "organization";
  session_count: number;
  archived: boolean;
}

export type UserMessageAction = "copy" | "edit";

export interface RequestComplete {
  type: "REQUEST_COMPLETE";
  client_message_id: string;
  reply_id: string;
  ok: boolean;
}

export interface PermissionDecisionInput {
  tool_call_id: string;
  request_digest: string;
  confirmed: boolean;
}

export interface RoundSummary {
  reply_id: string;
  status: "syncing" | "open" | "closing" | "closed" | "nonbillable" | "admission_rejected" | "error";
  execution_state?: "running" | "awaiting_permission" | "waiting_admission" | "terminal";
  state_version: number;
  version_source: "cloud" | "local";
  observed_credits: string | number;
  accrued_credits: string | number;
  settled_credits: string | number;
  platform_covered_credits: string | number;
  effective_balance: string | number;
  effective_quota: string | number | null;
  precision_summary: "final" | "estimated" | "mixed" | "unknown";
  expires_at: string | null;
  next_poll_after_ms: number | null;
}
```

### 2.4 测试替身

```python
class RecordingOfficialClient:
    def __init__(
        self,
        session_id: str = "s-1",
        queue_item_id: str = "q-1",
        workspace_id: str = "w-1",
        *,
        missing: bool = False,
        delete_status: int = 204,
        missing_after_delete: bool = False,
        management_kind: str = "session",
        fail_once_session: str | None = None,
        queue_items: list[dict] | None = None,
    ) -> None:
        self.session_id = session_id
        self.queue_item_id = queue_item_id
        self.workspace_id = workspace_id
        self.missing = missing
        self.delete_status = delete_status
        self.missing_after_delete = missing_after_delete
        self.management_kind = management_kind
        self.fail_once_session = fail_once_session
        self.queue_items = queue_items or []
        self.requests: list[dict] = []
        self.deleted: list[tuple[str, str]] = []
        self.delete_attempts = 0

    async def delete_session(self, agent_id: str, session_id: str) -> bool:
        self.delete_attempts += 1
        self.deleted.append((agent_id, session_id))
        if session_id == self.fail_once_session:
            self.fail_once_session = None
            raise OfficialDeleteUnavailable(session_id)
        if self.delete_status >= 500:
            self.missing = self.missing_after_delete
            raise OfficialDeleteUnavailable(session_id)
        if self.missing or self.delete_status == 404:
            return False
        self.missing = True
        return True

    async def request(
        self,
        method: str,
        path: str,
        json: dict,
        headers: dict | None = None,
    ) -> OfficialResponse:
        self.requests.append({"method": method, "path": path, "json": json})
        if path == "/agent/" and method == "GET":
            return OfficialResponse(status_code=200, body={"agents": [{"agent_id": "agent-1"}]})
        if path == "/agent/" and method == "POST":
            return OfficialResponse(status_code=201, body={"agent_id": "agent-1"})
        if path == "/credential/" and method == "GET":
            return OfficialResponse(status_code=200, body={"credentials": [{
                "credential_id": "cred-1", "type": "uwork_gateway_credential",
            }]})
        if path == "/sessions/?" or path.startswith("/sessions/?"):
            return OfficialResponse(status_code=200, body={"sessions": []})
        if path == "/sessions/" and method == "POST":
            return OfficialResponse(status_code=201, body={"session_id": self.session_id})
        if path.startswith("/v1/sessions/") and path.endswith("/bind"):
            return OfficialResponse(status_code=200, body={})
        if path == "/chat/queue" and method == "GET":
            return OfficialResponse(status_code=200, body={"queue_items": self.queue_items})
        if path.startswith("/sessions/") and method == "GET":
            if self.missing:
                return OfficialResponse(status_code=404, body={})
            return OfficialResponse(status_code=200, body={
                "id": self.session_id, "status": "idle",
                "management_kind": self.management_kind,
            })
        if path == "/chat/" and method == "POST":
            item = {"input": {"metadata": dict(json.get("metadata") or {})}}
            self.queue_items.append(item)
            return OfficialResponse(status_code=200, body={
                "status": "queued", "queue_item_id": self.queue_item_id,
            })
        return OfficialResponse(status_code=200, body={})

class RecordingSpaceManager:
    def __init__(self, statuses: list[int]) -> None:
        self.statuses = statuses
        self.calls: list[dict] = []

    def bind_session(self, session_id: str, space_id: str | None) -> dict:
        self.calls.append({"session_id": session_id, "space_id": space_id})
        status = self.statuses.pop(0) if len(self.statuses) > 1 else self.statuses[0]
        if status != 200:
            raise RuntimeError("bind failed")
        return {"session_id": session_id, "space_id": space_id or "default-space"}

class RecordingModelConfig:
    def resolve(self, model_id: str) -> dict:
        return {"type": "uwork_gateway_credential", "model": model_id, "parameters": {}}

class RecordingCloud:
    def __init__(self, status: str = "open", finished_reason: str = "interrupted") -> None:
        self.status = status
        self.finished_reason = finished_reason
        self.calls: list[dict] = []

    async def get_round(self, reply_id: str) -> dict:
        return {
            "reply_id": reply_id,
            "status": self.status,
            "finished_reason": self.finished_reason,
            "state_version": 1,
        }

    async def transition_execution(
        self,
        state: str,
        expected_state_version: int,
    ) -> dict:
        self.calls.append({
            "state": state,
            "expected_state_version": expected_state_version,
        })
        return {"execution_state": state, "state_version": expected_state_version + 1}

class RecordingClose:
    def __init__(self) -> None:
        self.calls: list[dict] = []

    async def mark_terminal(self, **kwargs: object) -> dict:
        self.calls.append(kwargs)
        return kwargs

class OfficialHistoryStub:
    def __init__(
        self,
        status: str,
        asking: dict[str, str],
        finished: dict[str, str] | None = None,
    ) -> None:
        self.status = status
        self.asking = asking
        self.finished = finished or {}
        self.chat_calls: list[dict] = []

class RecordingPolicy:
    def __init__(self, behavior: PermissionBehavior) -> None:
        self.behavior = behavior

def msg(message_id: str, role: Literal["user", "assistant"], text: str, metadata: dict | None = None) -> Msg:
    return Msg(id=message_id, name=role, role=role, content=[TextBlock(text=text)], metadata=metadata or {})

class RecordingStorage:
    def __init__(self, messages: list[Msg]) -> None:
        self.messages = messages
        self.state = AgentState(context=list(messages))
        self.deleted: list[str] = []
        self.state_context_ids: list[str] = []

    async def get_session(self, user_id: str, agent_id: str, session_id: str) -> object:
        return SimpleNamespace(id=session_id, state=self.state)

    async def list_messages(self, user_id: str, session_id: str, limit: int = 50, before: str | None = None) -> tuple[list[Msg], bool]:
        return self.messages, False

    async def delete_message(self, user_id: str, session_id: str, message_id: str) -> bool:
        self.deleted.append(message_id)
        self.messages = [msg for msg in self.messages if msg.id != message_id]
        return True

    async def update_session_state(self, user_id: str, agent_id: str, session_id: str, state: object) -> None:
        self.state = state
        self.state_context_ids = [msg.id for msg in state.context]

class RecordingOfficialLocks:
    def __init__(self, acquired: bool = True) -> None:
        self.acquired = acquired
        self.ttls: list[int] = []

    async def acquire_session_run_lock(
        self, session_id: str, ttl_seconds: int = 600,
    ) -> bool:
        self.ttls.append(ttl_seconds)
        return self.acquired


class RecordingMessageBus:
    def __init__(self) -> None:
        self.trimmed: list[tuple[str, str | None]] = []
        self.dropped: list[str] = []

    async def log_trim(self, key: str, before_id: str | None = None) -> None:
        self.trimmed.append((key, before_id))

    async def registry_drop(self, namespace: str) -> None:
        self.dropped.append(namespace)


class RecordingAttachmentCleanup:
    def __init__(self, fail_first: bool = False) -> None:
        self.cleaned: list[tuple[str, str]] = []
        self.fail_first = fail_first

    async def cleanup_owner(self, owner: DispatchOwner) -> None:
        if self.fail_first:
            self.fail_first = False
            raise LocalCleanupError(owner)
        self.cleaned.append(owner)

class RecordingMemoryCleanup:
    def __init__(self, fail: bool = False) -> None:
        self.fail = fail
        self.closed: list[str] = []

    async def close_space(self, space_id: str) -> None:
        self.closed.append(space_id)
        if self.fail:
            raise MemoryCleanupError(space_id)

class RecordingAudit:
    def __init__(self) -> None:
        self.entries: list[tuple[str, dict]] = []

    def has_warning(self, event_type: str, code: str) -> bool:
        return any(
            kind == event_type and payload.get("cleanup_warning") == code
            for kind, payload in self.entries
        )

class OfficialDeleteUnavailable(Exception):
    pass

class LocalCleanupError(Exception):
    pass

class MemoryCleanupError(Exception):
    pass

class ChatEditRejected(Exception):
    pass

class SessionDeleteBlocked(Exception):
    pass

class SpaceDeleteBlocked(Exception):
    pass

class RecordingDeleteGuard:
    def __init__(self, blocked: set[str]) -> None:
        self.blocked = blocked

    async def check(self, session_id: str) -> None:
        if session_id in self.blocked:
            raise SpaceDeleteBlocked(session_id)

class CalibrationModel(Protocol):
    model_id: str

    async def measure_max_safe_tool_output_bytes(self) -> int:
        raise NotImplementedError
```

```ts
function envelope(streamId: string, seq: number, type: string): StreamEnvelope;

function createProjectionState(): {
  toolInputs: Map<string, string>;
};

class AttachBuffer {
  accept(envelope: StreamEnvelope): boolean;
  ready(streamId: string): StreamEnvelope[];
}

function renderProbe(input: {
  catalogUrl?: string;
  commands: unknown[];
}): { error?: string; surfaceCount: number; state: unknown };

const probeInitialState: unknown;
const createSurface: () => unknown;
```

测试替身必须在各测试文件中定义具体行为；生产代码不得依赖它们。

---

## 3. Task 1：登记契约、术语、依赖与 1 MiB 校准门

**Files:**
- Modify: `docs/design/software-design.md`
- Modify: `docs/design/client-ui.md`
- Modify: `docs/design/client.md`
- Modify: `docs/design/glossary.md`
- Modify: `uwork-client/frontend/package.json`
- Modify: `uwork-client/frontend/pnpm-lock.yaml`
- Create: `uwork-client/backend/tests/test_attachment_output_calibration.py`
- Create: `uwork-client/backend/uwork_kernel/attachment_tool.py`（本任务仅定义校准后的输出常量，Task 8 再实现工具）

**Interfaces:**
- Consumes: 设计 §4/§7/§8/§10/§11/§12 契约。
- Produces: 后续任务可引用的端点、表、版本轴、错误码与界面判据；校准后的附件输出常量。

- [ ] **Step 1: 回写软件设计**

在 `software-design.md` 写入：
- `business_chat_dispatch/business_pending_reply/business_chat_attachment/business_attachment_grant` 完整字段。
- 本地 `local_version` 与云端 `state_version` 的区别。
- §4 全部产品端点，包括单次 send、reconcile、snapshot、history、model、edit-and-resend、session/space delete。
- dispatch 表增加 operation/target_message_id/anchor_message_id。
- 永久删除裁定：回收站作废、空间级联、默认空间随任务删除、组织空间只归档、在途/未结清拒绝、统一普通确认、侧栏＋归档页入口、端侧审计。
- 用户消息复制/重新编辑；编辑后截断后续并重发；LLM 回复无操作按钮；聊天窗口无“消耗明细”链接。
- 云端 execution-state、round read、RoundLedgerView、Guard 读取 execution_state。
- 错误码：`CHAT_DISPATCH_CONFLICT`、`CHAT_RESULT_UNKNOWN`、`CHAT_BIND_FAILED`、`CHAT_EDIT_CONFLICT`、`CHAT_PERMISSION_CONFLICT`、`CHAT_ADMISSION_WAIT`、`SPACE_DELETE_BLOCKED`、`SPACE_DELETE_CONFIRM_REQUIRED`、`ATTACHMENT_STALE`、`ATTACHMENT_DENIED`、`ATTACHMENT_LIMIT`、`ATTACHMENT_GRANT_REPLAY`、`ATTACHMENT_GRANT_TARGET_MISMATCH`、`ATTACHMENT_NETWORK_DENIED`。
- 删除旧 `/v1/chat/{session_id}/round` 与旧 pending 字段定义。

- [ ] **Step 2: 回写界面与故事**

`client-ui.md`：附件入口、权限卡、awaiting_external_result、轮次归因、closing/mixed/error/nonbillable、单 XProvider。

`client.md`：
- US-CLI-59 删除 1GB 提示，改 50 项（含 selected/validating）、范围读取、校准后输出上限。
- US-CLI-14/53/83 补充同轮 HITL、持久判重、启动恢复、统一封账。
- 删除“确认能力尚未开放”。

- [ ] **Step 3: 登记术语**

`glossary.md` 增加：
- 发送幂等键：renderer 生成、main 校验、内核持久化的 client_message_id，不是执行轮。
- 执行容量：云端 max_concurrent_runs 计数，不是锁或财务预占。
- 本地执行版本：business_pending_reply.local_version，与云端 state_version 分离。
- 附件授权：绑定 attachment/operation/file identity/policy version，preview_network 额外绑定 URL 的单次 grant。
- 活动流代际：一次 attach 的 stream_id。
- 编辑截断重发：截断目标用户消息及后续上下文后，以新 client_message_id 重新发送。
- 永久删除：官方会话/消息与产品关联不可恢复清理；不删除用户磁盘文件。

- [ ] **Step 4: 安装依赖**

```bash
cd uwork-client/frontend
pnpm add @ant-design/x-sdk@2.10.0
pnpm add -D @ant-design/x-card@2.10.0
```

- [ ] **Step 5: 写并运行 1 MiB 校准红测**

```python
async def test_attachment_output_limit_matches_real_model_tool_limits(
    calibration_model: CalibrationModel,
) -> None:
    measured = await calibration_model.measure_max_safe_tool_output_bytes()
    assert measured >= 1024 * 1024
    assert ATTACHMENT_OUTPUT_LIMIT_BYTES <= measured
```

`calibration_model` fixture 必须复用 `tests/test_e2e_l1b.py` 的真实内核/仿真上游装配，通过 `UWORK_CALIBRATION_MODEL_ID` 选择模型，经既有网关执行；缺少模型/凭证时测试失败，不得 skip，也不得使用 Recording/Stub。若实测安全上限低于 1 MiB，先回写设计常量与 `attachment_tool.ATTACHMENT_OUTPUT_LIMIT_BYTES`，再继续后续任务。

```bash
cd uwork-client/backend
uv run pytest tests/test_attachment_output_calibration.py -q
```

Expected: 真实校准通过；否则任务阻断。

- [ ] **Step 6: 验证文档与依赖**

```bash
make terms
make doc-links
make dep-direction
cd uwork-client/frontend && pnpm typecheck
```

- [ ] **Step 7: 获得提交授权后提交**

```bash
git add docs/design/software-design.md docs/design/client-ui.md docs/design/client.md docs/design/glossary.md uwork-client/frontend/package.json uwork-client/frontend/pnpm-lock.yaml uwork-client/backend/tests/test_attachment_output_calibration.py uwork-client/backend/uwork_kernel/attachment_tool.py
git commit -m "docs: register chat contracts and calibrate attachment output"
```

---

## 4. Task 2：本地 schema 迁移与业务 store

**Files:**
- Modify: `uwork-client/backend/uwork_kernel/schema/local_schema.sql`
- Modify: `uwork-client/backend/uwork_kernel/db.py`
- Create: `uwork-client/backend/uwork_kernel/chat_store.py`、`attachment_store.py`、`audit.py`
- Modify: `uwork-client/backend/tests/test_local_schema.py`
- Create: `uwork-client/backend/tests/test_chat_store.py`、`test_attachment_store.py`、`test_audit_writer.py`

**Interfaces:**
- Produces:
  - `ensure_chat_schema(db_path: Path) -> None`
  - `ChatStore.put_prepared/get/mark_dispatching/mark_accepted/mark_unknown/persist_session/migrate_owner`
  - `PendingReplyStore.upsert_started/get/transition/list_nonterminal`（排除 terminal 与 admission_rejected）
  - `AttachmentStore.register/list/validate/remove/count_active/cleanup_owner/add_ref/delete_refs_for_messages`
  - `GrantStore.issue/consume/revoke`
  - `AuditWriter.append(conn,event_type,payload)`

- [ ] **Step 1: 写 schema 迁移红测**

```python
def test_chat_schema_migrates_legacy_pending_without_dual_read(tmp_path: Path) -> None:
    db = tmp_path / "platform.db"
    with sqlite3.connect(db) as conn:
        conn.executescript(
            "CREATE TABLE business_pending_reply ("
            "reply_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, space_id TEXT,"
            "started_at TEXT NOT NULL, committed_at TEXT, status TEXT NOT NULL,"
            "billed_msg_ids TEXT NOT NULL DEFAULT '[]');"
            "INSERT INTO business_pending_reply VALUES "
            "('r-pending','s-1',NULL,'2026-11-01T00:00:00Z',NULL,'pending','[]');"
            "INSERT INTO business_pending_reply VALUES "
            "('r-interrupted','s-2',NULL,'2026-11-01T00:00:00Z',"
            "'2026-11-01T01:00:00Z','interrupted','[]');"
        )

    ensure_chat_schema(db)

    with sqlite3.connect(db) as conn:
        columns = {row[1] for row in conn.execute("PRAGMA table_info(business_pending_reply)")}
        rows = conn.execute(
            "SELECT reply_id, run_state, batch_state, admission_status, billable,"
            " close_finished_reason, stop_reason, terminal_at, local_version"
            " FROM business_pending_reply ORDER BY reply_id",
        ).fetchall()

    assert "status" not in columns
    assert "billed_msg_ids" not in columns
    assert rows == [
        ("r-interrupted", "terminal", "unknown", "accepted", 1,
         "interrupted", None, "2026-11-01T01:00:00Z", 1),
        ("r-pending", "running", "unknown", "accepted", 1,
         None, None, None, 1),
    ]
```

```python
def test_audit_writer_keeps_chain_unique_under_concurrent_accounts(
    tmp_path: Path,
) -> None:
    db = tmp_path / "platform.db"
    ensure_chat_schema(db)

    def append_one(index: int) -> None:
        with sqlite3.connect(db) as conn:
            conn.execute("BEGIN IMMEDIATE")
            AuditWriter().append(conn, "session.deleted", {
                "account_id": f"account-{index % 2}",
                "session_id": f"session-{index}",
                "result": "deleted",
            })
            conn.commit()

    with ThreadPoolExecutor(max_workers=8) as pool:
        list(pool.map(append_one, range(40)))

    with sqlite3.connect(db) as conn:
        rows = conn.execute(
            "SELECT chain_index, prev_hash, entry_hash FROM business_audit_outbox "
            "ORDER BY chain_index",
        ).fetchall()
    assert [row[0] for row in rows] == list(range(1, 41))
    assert rows[0][1] == "0" * 64
    assert all(rows[i][1] == rows[i - 1][2] for i in range(1, len(rows)))
```

- [ ] **Step 2: 运行红测**

```bash
cd uwork-client/backend
uv run pytest tests/test_local_schema.py::test_chat_schema_migrates_legacy_pending_without_dual_read tests/test_audit_writer.py::test_audit_writer_keeps_chain_unique_under_concurrent_accounts -q
```

Expected: FAIL，`ensure_chat_schema` 或 `AuditWriter` 尚不存在。

- [ ] **Step 3: 实现新表**

`business_chat_dispatch` 关键列：

```sql
CREATE TABLE business_chat_dispatch (
  client_message_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  owner_type TEXT NOT NULL CHECK (owner_type IN ('draft','session')),
  owner_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  payload_digest TEXT NOT NULL,
  operation TEXT NOT NULL DEFAULT 'send' CHECK (operation IN ('send','edit_resend')),
  target_message_id TEXT,
  target_created_at TEXT,
  anchor_message_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('prepared','dispatching','accepted','unknown')),
  session_id TEXT,
  agent_id TEXT,
  bind_status INTEGER,
  queue_item_id TEXT,
  reply_id TEXT,
  error_code TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX ix_chat_dispatch_owner
  ON business_chat_dispatch (account_id, owner_type, owner_id, status, created_at);
```

`business_pending_reply` 使用 `local_version`，不含旧 status/billed_msg_ids。附件与 grant 表按设计 §7.3；grant 增加 `target_url_hash TEXT`。附件消息引用单独建表：

```sql
CREATE TABLE business_chat_attachment_ref (
  attachment_id TEXT NOT NULL REFERENCES business_chat_attachment(attachment_id) ON DELETE CASCADE,
  source_message_id TEXT NOT NULL,
  source_block_id TEXT NOT NULL,
  client_message_id TEXT,
  PRIMARY KEY (attachment_id, source_message_id, source_block_id)
);
CREATE INDEX ix_attachment_ref_message
  ON business_chat_attachment_ref (source_message_id, source_block_id);
```

- [ ] **Step 4: 实现一次性迁移**

`db.py`：
- `PRAGMA user_version >= 1` 返回。
- 单事务 `CREATE TABLE IF NOT EXISTS`。
- 旧 pending 重命名、建新表、按终态映射复制，保留 started_at/committed_at→terminal_at。
- 旧 committed 映射 completed，旧 interrupted 映射 interrupted，旧 pending 映射 running。
- 旧空间墓碑 `deleted_at IS NOT NULL` 迁移为 `status='archived'` 并清空 `deleted_at/purge_after`，避免隐形软删行。
- 删除旧表，`PRAGMA user_version=1`。
- 既有账号库不重放整段 schema。

- [ ] **Step 5: 实现 store 不变量**

`ChatStore`：
- 同 client_message_id+digest 返回既有行；不同 digest 409；send digest 绑定 owner+operation+payload，edit digest 绑定 session+operation+target/anchor/target_created_at+payload。
- accepted 历史行不参与新 send 冲突判断；仅 dispatching/unknown edit_resend 属于活动编辑。
- edit_resend 必须持久化 operation/target/anchor/target_created_at；reconcile 可按 cutoff 恢复截断进度，包括首条消息。
- `persist_session` 在官方 session 创建后立即写 session/agent。
- `migrate_owner` 同事务更新 dispatch 与 draft 附件行。

`AttachmentStore`：
- 活跃计数包含 selected/validating/ask_required/ready/attached/checking/stale。
- 相同 device+real_path 去重。
- 消息引用写入 business_chat_attachment_ref；删除消息只删对应引用，不误删共享附件元数据。
- cleanup_owner 只删引用/grant，不删源文件。

`GrantStore`：
- nonce hash 账号内唯一。
- consume 条件更新 issued+未过期，重算 target_hash/target_url_hash。
- 重复 nonce、文件替换、URL 替换分别返回明确错误。

`AuditWriter`：
- 进程内模块级全局 `threading.Lock` 串行追加（chain_index 是全局唯一轴，不能只按账号或按实例加锁）；调用方必须处于同一 SQLite 写事务。
- 读取最新 chain_index/entry_hash 后插入；锁冲突重试，payload 仅元数据。内核按单进程部署，不新增跨进程审计协调机制。
- grant/edit/delete 审计共用此写入器，不各写一套。

- [ ] **Step 6: 运行测试**

```bash
cd uwork-client/backend
uv run pytest tests/test_local_schema.py tests/test_chat_store.py tests/test_attachment_store.py tests/test_audit_writer.py -q
uv run ruff check uwork_kernel/db.py uwork_kernel/chat_store.py uwork_kernel/attachment_store.py uwork_kernel/audit.py
uv run mypy
```

- [ ] **Step 7: 获得提交授权后提交**

```bash
git add uwork-client/backend/uwork_kernel/schema/local_schema.sql uwork-client/backend/uwork_kernel/db.py uwork-client/backend/uwork_kernel/chat_store.py uwork-client/backend/uwork_kernel/attachment_store.py uwork-client/backend/uwork_kernel/audit.py uwork-client/backend/tests/test_local_schema.py uwork-client/backend/tests/test_chat_store.py uwork-client/backend/tests/test_attachment_store.py uwork-client/backend/tests/test_audit_writer.py
git commit -m "feat: add durable chat dispatch and attachment stores"
```

---

## 5. Task 3：云端轮契约、Guard、轮读与账本

**Files:**
- Create: `uwork-server/src/main/resources/db/migration/V9__chat_round_contract.sql`
- Modify: `uwork-server/src/main/java/com/uwork/server/billing/dto/PrecheckRequest.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/billing/dto/CloseRequest.java`
- Create: `ExecutionStateRequest.java`、`RoundReadResponse.java`、`RoundLedgerView.java`、`RoundLedgerItem.java`
- Modify: `RoundController.java`、`RoundService.java`、`SettleBatchRepository.java`、`GuardService.java`、`MeBillingController.java`
- Modify: `RoundIT.java`、`LedgerIT.java`、`GuardIT.java`、`ConcurrencyIT.java`、`BillingAcceptanceIT.java`
- Modify: `it/support/GatewayProvision.java` 及所有 precheck 调用方

**Interfaces:**
- Produces: §2.2 云端契约；Task 4/6 可调用的 precheck、transition、close、round、ledger。

- [ ] **Step 1: 写云端红测**

```java
@Test
void 已关闭轮重复预检拒绝且不重开() throws Exception {
    registerDevice();
    precheck("reply-closed", "sess-closed", "spc000000002", "deepseek-chat")
            .andExpect(status().isOk());
    close("reply-closed", "completed", null);
    recover();

    precheck("reply-closed", "sess-closed", "spc000000002", "deepseek-chat")
            .andExpect(status().isConflict());
}
```

```java
@Test
void executionStateTerminal立即使Guard拒绝新调用() {
    registerDevice();
    precheck("reply-terminal", "sess-terminal", "spc000000002", "deepseek-chat");
    transition("reply-terminal", "terminal", 1L);

    assertThatThrownBy(() -> guard.admitCall("reply-terminal", "req-after-terminal"))
            .isInstanceOf(ApiException.class);
}
```

```java
@Test
void closed轮读nextPoll为空() throws Exception {
    registerDevice();
    precheck("reply-read", "sess-read", "spc000000002", "deepseek-chat");
    close("reply-read", "completed", null);
    recover();

    mvc.perform(get("/api/v1/me/billing/rounds/reply-read")
                    .header("Authorization", "Bearer " + accessToken))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.next_poll_after_ms").value(org.hamcrest.Matchers.nullValue()));
}
```

- [ ] **Step 2: 运行红测**

```bash
cd uwork-server
mvn -am -q -Dtest=RoundIT,GuardIT -Dgroups=it -Dsurefire.exclude.it= -Dsurefire.failIfNoSpecifiedTests=false test
```

Expected: FAIL，新字段/端点/Guard 规则不存在。

- [ ] **Step 3: 添加 V9**

```sql
ALTER TABLE business_settle_batch
  ADD COLUMN session_id VARCHAR(64) NULL,
  ADD COLUMN execution_state VARCHAR(24) NOT NULL DEFAULT 'running'
    CHECK (execution_state IN ('running','awaiting_permission','waiting_admission','terminal')),
  ADD COLUMN state_version BIGINT NOT NULL DEFAULT 1,
  ADD COLUMN closing_since TIMESTAMP(6) NULL;

UPDATE business_settle_batch
SET execution_state = CASE
  WHEN status IN ('closed','closing') OR stop_reason IS NOT NULL OR expires_at < NOW(6)
  THEN 'terminal' ELSE 'running' END;

CREATE INDEX ix_settle_execution
  ON business_settle_batch (owner_type, owner_id, execution_state, expires_at);
```

历史 session_id 可空；新 precheck 强制非空。

- [ ] **Step 4: 改造 precheck 与鉴权**

- controller 校验 reply_id/session_id/space_id/model_id 非空。
- 已有批次先校验 account/device/session/space；closing/closed/stopped/expired 拒绝。
- 已有 open 直接返回冻结快照，不查可变目录/价格，不延长 expires_at。
- 新轮才解析主体、成员、模型许可、价格、规则、容量。
- 主体锁内二次查重；新轮 execution_state=running/state_version=1。
- transition/close/round/ledger 均校验 account/device；组织轮校验当前成员资格。

- [ ] **Step 5: 实现容量转换与 Guard 消费**

- transition 先判断同 reply 已是目标 running 并幂等返回；其余情况使用必填 expected_state_version CAS。
- awaiting/waiting→running 容量不足时同事务置 waiting_admission，返回 429+当前版本。
- close 同事务写 finished/stop/terminal/closing/closing_since/state_version+1。
- sweepExpired 原子写 expired/interrupted/terminal/closing。
- `SettleBatchRepository.BatchRow` 增加 session_id/execution_state/state_version/closing_since。
- `GuardService.requireUsableRound` 要求 status=open、execution_state=running、stop_reason=null、未过期。
- checkpoint 使用同一判断；awaiting/waiting/terminal 拒绝新调用。
- countOccupied 只计 execution_state=running 且未过期。

- [ ] **Step 6: 实现轮读与账本**

- RoundReadResponse.next_poll_after_ms 为 `Long`，closed 返回 null。
- observed 汇总 gateway call observed；precision 按 measured/estimated/unknown 映射 final/estimated/mixed/unknown。
- open/closing 返回 next_poll；初版 open 2s、closing 5s，不开放配置面。
- RoundLedgerView：仅当 `reply_id` 存在时返回；未提供 reply_id 保留现有分页账本响应，不破坏计费页。
  - 个人按 account+reply 过滤现有账本。
  - member join gateway call account_id=me，只看本人 usage，不摊平台尾差。
  - owner/admin 看组织全部 usage + platform_covered 尾差行。
  - 角色取 business_membership.role，非成员 404。

- [ ] **Step 7: 更新所有旧调用方**

`GatewayProvision.precheck` 改为 `(mvc, access, replyId, sessionId, spaceId)`；所有 IT 调用补 session_id。所有 close 测试补 `stop_reason`（完成/打断为 null，停止/过期给对应值）。RoundIT 内新增私有辅助方法：`precheck(replyId, sessionId, spaceId, modelId)`、`close(replyId, finishedReason, stopReason)`、`transition(replyId, state, expectedVersion)`、`recover()`；四个方法只封装真实 MockMvc/JdbcTemplate/ReconcileJob 调用，不复制生产状态机。不得保留可选兼容分支。

- [ ] **Step 8: 运行测试**

```bash
cd uwork-server
mvn -am -q -Dtest=RoundIT,LedgerIT,GuardIT,ConcurrencyIT,BillingAcceptanceIT -Dgroups=it -Dsurefire.exclude.it= -Dsurefire.failIfNoSpecifiedTests=false test
mvn -am -q -DskipTests package
```

- [ ] **Step 9: 获得提交授权后提交**

```bash
git add uwork-server/src/main/resources/db/migration/V9__chat_round_contract.sql uwork-server/src/main/java/com/uwork/server/billing uwork-server/src/test/java/com/uwork/server/it
git commit -m "feat: enforce cloud execution state in round admission"
```

---

## 6. Task 4：内核轮生命周期、统一封账、启动恢复与 outbox

**Files:**
- Modify: `billing_round.py`、`billing_gate.py`、`app.py`
- Create: `chat_round.py`、`round_recovery.py`、`settle_outbox.py`
- Create: `tests/test_chat_round.py`、`tests/test_round_recovery.py`

**Interfaces:**
- Produces:
  - `RoundBilling.precheck/checkpoint/transition_execution/get_round/close`
  - `RoundContextResolver.resolve`
  - `terminal_mapping(product_state, finished_reason, stop_reason)`
  - `RoundCloseCoordinator.mark_terminal`
  - `RoundRecoveryService.recover_once`
  - `SettleOutboxWorker.start/stop/run_once`

- [ ] **Step 1: 写统一封账红测**

```python
async def test_terminal_paths_share_one_outbox_row(tmp_path: Path) -> None:
    db = tmp_path / "platform.db"
    ensure_chat_schema(db)
    store = PendingReplyStore(db)
    store.upsert_started(
        reply_id="reply-1",
        session_id="session-1",
        space_id="space-1",
        model_id="model-1",
        billable=True,
        batch_state=BatchState.YES,
        expires_at="2026-11-29T12:00:00Z",
    )
    cloud = RecordingCloud()
    coordinator = RoundCloseCoordinator(store, db_path=db, cloud=cloud)

    await coordinator.mark_terminal(
        "reply-1", product_state="interrupted",
        finished_reason="interrupted", stop_reason=None,
    )
    await coordinator.mark_terminal(
        "reply-1", product_state="error",
        finished_reason="error", stop_reason="error",
    )

    with sqlite3.connect(db) as conn:
        rows = conn.execute(
            "SELECT reply_id, payload_json FROM business_settle_outbox",
        ).fetchall()
        pending = conn.execute(
            "SELECT run_state, close_finished_reason, stop_reason, local_version"
            " FROM business_pending_reply WHERE reply_id='reply-1'",
        ).fetchone()

    assert len(rows) == 1
    assert json.loads(rows[0][1])["finished_reason"] == "interrupted"
    assert pending == ("terminal", "interrupted", None, 2)
    assert cloud.calls[-1]["state"] == "terminal"
```

- [ ] **Step 2: 写启动恢复红测**

```python
async def test_recovery_closes_cloud_terminal_without_reopening(tmp_path: Path) -> None:
    db = tmp_path / "platform.db"
    ensure_chat_schema(db)
    store = PendingReplyStore(db)
    store.upsert_started(
        reply_id="reply-recover", session_id="s-1", space_id="sp-1",
        model_id="m-1", billable=True, batch_state=BatchState.YES,
        expires_at="2026-11-29T12:00:00Z",
    )
    recovery = RoundRecoveryService(
        store=store,
        official=OfficialHistoryStub(status="idle", asking={}),
        cloud=RecordingCloud(status="closed"),
        close=RecordingClose(),
    )

    await recovery.recover_once()

    assert store.get("reply-recover").run_state == "terminal"
    assert close.calls[0]["finished_reason"] == "interrupted"
```

- [ ] **Step 3: 运行红测**

```bash
cd uwork-client/backend
uv run pytest tests/test_chat_round.py tests/test_round_recovery.py -q
```

Expected: FAIL，coordinator/recovery 不存在。

- [ ] **Step 4: 改造云端客户端**

`billing_round.py` 删除 RoundRef/RoundRegistry/open_round/build_billing_router 与 kr ID，保留 GatewayChatModel/GatewayCredential 和云端客户端方法。precheck 带 session_id；close 带 stop_reason。

- [ ] **Step 5: 实现 pending、context 与终态映射**

`chat_round.py`：
- upsert_started 在 REPLY_START 首次写入，同 reply 读既有。
- RoundContextResolver 从空间绑定、agent.model、preference_key 解析实际 model_id；BYOK billable=false。
- `terminal_mapping` 实现设计 §10.4 全表；云端 `partial_due_to_credit` 映射 stopped，stop_reason 取 billing_stopped；admission_rejected 优先且不被后续 error 覆盖。
- 所有本地状态更新递增 local_version；terminal 不可逆。

- [ ] **Step 6: 实现统一 coordinator**

- batch unknown 先核对云端；不可达保留 unknown/close_intent。
- run_state 为 terminal/admission_rejected 时幂等返回；其余单事务更新 pending + outbox。
- billable/batch yes 先尽力云端 terminal，再 INSERT OR IGNORE outbox。
- admission_rejected/BYOK 不创建财务 close；admission_rejected 由 list_nonterminal 排除，不重复恢复。

- [ ] **Step 7: 重写计费中间件**

`RoundLifecycleMiddleware.on_reply`：
- REPLY_START 先 yield；随后中间件发 `CUSTOM:chat_dispatch_started`，只含 client_message_id/reply_id，用于占位消息归并。
- 新 reply 建 pending/resolve/precheck；明确拒绝先 coordinator admission_rejected，再发 `CUSTOM:chat_admission_rejected` 并抛 BillingStopError；网络/5xx 未知发 `CUSTOM:chat_admission_unknown`，保持 batch/admission unknown 并停止模型调用，由恢复/outbox 核对。
- 预检通过前不继续模型/工具事件。
- on_model_call checkpoint；TOOL_CALL_START 前再 checkpoint。
- REQUIRE_USER_CONFIRM 本地 awaiting，云端 best-effort awaiting；官方事件原样 yield，不在 middleware 投影。
- REPLY_END 先 yield，再按映射调 coordinator；不在 finally 无条件 close。
- 删除 ChatEntryBillingGate。

- [ ] **Step 8: 实现恢复与 outbox**

`RoundRecoveryService`：
- 启动时扫描非 terminal pending，之后每 30 秒补扫，按设计 §10.5 核对官方/云端。
- 云端 closed/stopped/expired：若官方仍 running，先调官方 interrupt，再 coordinator 收尾；不重开。
- admission in_progress/batch unknown 且官方无在途调用时补 precheck。
- 官方 idle 无终态证据标 error；BYOK/expires_at 为空不虚构 expired。
- 全部幂等。

`SettleOutboxWorker`：
- 启动扫描 pending outbox 与 terminal/unknown pending。
- 2xx acked；409 重查终态后 acked；404 存在性不可判定，保留 unknown 退避；401/403/5xx/网络退避保留。
- app shutdown 取消并等待当前请求。
- `app.py` 在账号运行时 startup 启动 `RoundRecoveryService` 与 `SettleOutboxWorker`，shutdown 按相反顺序停止；引导运行时不注册。

- [ ] **Step 9: 运行测试**

```bash
cd uwork-client/backend
uv run pytest tests/test_chat_round.py tests/test_round_recovery.py tests/test_runtime_auth.py tests/test_billing_free_round.py -q
uv run ruff check uwork_kernel/billing_round.py uwork_kernel/billing_gate.py uwork_kernel/chat_round.py uwork_kernel/round_recovery.py uwork_kernel/settle_outbox.py uwork_kernel/app.py
uv run mypy
```

Expected: 无 RoundRegistry/ChatEntryBillingGate/旧 `/round` 实现残留。

- [ ] **Step 10: 获得提交授权后提交**

```bash
git add uwork-client/backend/uwork_kernel/billing_round.py uwork-client/backend/uwork_kernel/billing_gate.py uwork-client/backend/uwork_kernel/chat_round.py uwork-client/backend/uwork_kernel/round_recovery.py uwork-client/backend/uwork_kernel/settle_outbox.py uwork-client/backend/uwork_kernel/app.py uwork-client/backend/tests/test_chat_round.py uwork-client/backend/tests/test_round_recovery.py
git commit -m "feat: recover and settle official chat rounds durably"
```

---

## 7. Task 5：单次幂等 send、snapshot、history 与 model switch

**Files:**
- Create: `official_client.py`、`model_config.py`、`chat_send.py`、`chat_snapshot.py`、`chat_sidebar.py`、`chat_locks.py`、`chat_router.py`
- Modify: `model_switch.py`、`app.py`
- Create: `tests/test_chat_send.py`、`tests/test_chat_snapshot.py`
- Modify: `tests/test_e2e_l1b.py`、`tests/test_e2e_l5_client.py`、`tests/test_custom_models.py`

**Interfaces:**
- Produces:
  - `POST /v1/chat/send`
  - `GET /v1/chat/dispatches/{client_message_id}`
  - `POST /v1/chat/dispatches/{client_message_id}/reconcile`
  - `GET /v1/chat/owners/{owner_type}/{owner_id}/dispatches/pending`
  - `GET /v1/chat/{session_id}/snapshot`
  - `GET /v1/chat/sessions`
  - `GET /v1/chat/{session_id}/history`
  - `PATCH /v1/sessions/{session_id}/model`
  - `SessionEditLocks.for_session(session_id) -> asyncio.Lock`

- [ ] **Step 1: 写 send 红测**

```python
async def test_send_is_idempotent_and_accepted_history_does_not_block_new_send(
    tmp_path: Path,
) -> None:
    db = tmp_path / "platform.db"
    ensure_chat_schema(db)
    official = RecordingOfficialClient(
        session_id="session-1", queue_item_id="queue-1", workspace_id="uwdraft_a",
    )
    service = ChatSendService(
        account_id=ACCOUNT, db_path=db, official=official,
        spaces=RecordingSpaceManager([200]),
        model_config=RecordingModelConfig(),
    )
    first = SendCommand(
        client_message_id="11111111-1111-4111-8111-111111111111", owner_type="session", owner_id="session-1",
        payload=ChatSendPayload(text="第一条", model_id="model-1"),
    )
    second = first.model_copy(update={"client_message_id": "22222222-2222-4222-8222-222222222222"})

    assert (await service.send(first)).status == "accepted"
    assert (await service.send(first)).queue_item_id == "queue-1"
    assert (await service.send(second)).status == "accepted"
    assert len([r for r in official.requests if r["path"] == "/chat/"]) == 2
```

```python
async def test_draft_bind_failure_reuses_persisted_session(tmp_path: Path) -> None:
    db = tmp_path / "platform.db"
    ensure_chat_schema(db)
    official = RecordingOfficialClient(
        session_id="session-1", queue_item_id="queue-1", workspace_id="uwdraft_a",
    )
    spaces = RecordingSpaceManager([500, 200])
    service = ChatSendService(
        account_id=ACCOUNT, db_path=db, official=official,
        spaces=spaces,
        model_config=RecordingModelConfig(),
    )
    command = SendCommand(
        client_message_id="33333333-3333-4333-8333-333333333333", owner_type="draft", owner_id="draft-1",
        payload=ChatSendPayload(text="首条", model_id="model-1", space_id="space-1"),
    )

    failed = await service.send(command)
    retried = await service.send(command)

    assert failed.error_code == "CHAT_BIND_FAILED"
    assert failed.session_id == "session-1"
    assert retried.status == "accepted"
    assert len([r for r in official.requests if r["path"] == "/sessions/"]) == 1
```

- [ ] **Step 2: 运行红测**

```bash
cd uwork-client/backend
uv run pytest tests/test_chat_send.py -q
```

Expected: FAIL，单次 send 不存在。

- [ ] **Step 3: 实现官方客户端与模型配置**

`official_client.py`：
- 仅使用 `httpx.ASGITransport` 调用 `/agent/`、`/sessions/`、`/credential/`、`/chat/`、`/chat/queue`、`/sessions/{id}/messages`、`/sessions/{id}/status`、`/sessions/{id}` PATCH/DELETE。
- 不调用 SSE stream；SSE 由 main 直连官方 relay。
- 内部带 account 的 x-user-id 与有效 kernel ticket。

`model_config.py`：
- platform 模型确保 GatewayCredential 占位凭证。
- BYOK 从 CustomModelStore/SecretStore 解析。
- send 与 model switch 共用，renderer 不接收 credential config。

- [ ] **Step 4: 实现单次 send**

`ChatSendService.send`：
1. 校验 client_message_id UUID、account/owner/payload digest；send digest 绑定 owner+operation=send+payload。
2. 同 ID 同 digest 返回既有；不同 digest 409。
3. draft 先校验附件；确定性 workspace_id=`uwdraft_<sha256(account:draft_id)[:32]>`。
4. 确保 agent（按固定名称 list/create，unknown 后按名称找回）、credential config、官方 session；立即持久化 session/agent。
5. 调用 `SpaceWorkspaceManager.bind_session` 补空间绑定；失败保留 draft owner+session，重试只补绑定。
6. 绑定成功同事务迁移 dispatch/附件 owner。
7. 重验附件，构造显式 `attref_<attachment_id>` TextBlock，metadata.client_message_id。
8. source_block_id 在构造时写入 business_chat_attachment_ref；官方 accepted 后回填 source_message_id。
9. 写 queue_item_id/accepted；超时 unknown，不自动重发。

- [ ] **Step 5: 实现 reconcile**

- 已有 session：查官方 queue/status/history，按 metadata.client_message_id 补 queue/reply。
- draft 无 session：按确定性 workspace_id 找官方 session，补 session/agent 后继续。
- 无法确认保持 unknown；不再次 POST `/chat/`。

- [ ] **Step 6: 实现 snapshot/history/model**

`chat_snapshot.py`：
- `chat_locks.py` 创建单进程 `SessionEditLocks` 注册表；snapshot/history 与后续编辑共用 `for_session(session_id)`，不把产品锁当作跨进程锁。
- snapshot/history 与编辑共用 session edit lock；检测到 dispatching/unknown edit_resend 时返回 `editing` 与 `active_edit`，不返回部分历史。Task 15 接入 reconcile 后才升级为“恢复成功返回稳定快照”。
- snapshot 并行官方 history/status + 当前 pending/round + session 附件与引用 + model_id + active_edit；对 source_message_id 为空的引用按 metadata.client_message_id+显式 block_id 补填。
- 当前 reply_id 取最新 assistant message id；无则 null。
- history 支持 before/limit，不把 offset 当游标。
- 历史失败显式错误，不回落空数组。

`model_switch.py`：
- 保留 `/v1/sessions/{session_id}/model`，请求体改为 `{model_id}`。
- 用 `model_config.resolve` 生成配置，内部从官方会话归属解析 agent_id，再调官方 session PATCH；删除 `{agent_id,config}` 旧输入与 renderer credential config 往返。

`chat_sidebar.py`：
- 调官方 `/agent/` 与 `/sessions/?agent_id=`，合并内核 spaces/bindings/archived，返回给 main 现有 `composeSidebar` 的原始聚合形状。
- 每个 session 增加本地 `delete_block_reason`（in_flight/editing/settling/null），空间项增加 `session_count`；使用本地批量聚合，不做 N+1 云端查询，最终删除资格由端点裁决。
- main 不再直调官方会话列表。

`chat_router.py`：
- send/dispatch/snapshot/history/model/resume/interrupt/round 薄路由。
- 不注册 `/v1/chat/{session_id}` 删除；会话永久删除统一由 Task 17 的 `/v1/sessions/{session_id}` 提供。
- 删除旧 build_billing_router/round_registry。

- [ ] **Step 7: 迁移旧后端测试**

- `test_e2e_l1b.py` 删除 `/round`，改单次 send。
- `test_e2e_l5_client.py` 删除三处 `/round`，改 send。
- `test_custom_models.py` BYOK 旧开轮测试改为 send + REPLY_START 后 nonbillable pending。

- [ ] **Step 8: 运行测试**

```bash
cd uwork-client/backend
uv run pytest tests/test_chat_send.py tests/test_chat_snapshot.py tests/test_e2e_l1b.py tests/test_e2e_l5_client.py tests/test_custom_models.py -q
uv run ruff check uwork_kernel/official_client.py uwork_kernel/model_config.py uwork_kernel/model_switch.py uwork_kernel/chat_send.py uwork_kernel/chat_snapshot.py uwork_kernel/chat_sidebar.py uwork_kernel/chat_locks.py uwork_kernel/chat_router.py uwork_kernel/app.py
uv run mypy
```

- [ ] **Step 9: 获得提交授权后提交**

```bash
git add uwork-client/backend/uwork_kernel/official_client.py uwork-client/backend/uwork_kernel/model_config.py uwork-client/backend/uwork_kernel/model_switch.py uwork-client/backend/uwork_kernel/chat_send.py uwork-client/backend/uwork_kernel/chat_snapshot.py uwork-client/backend/uwork_kernel/chat_sidebar.py uwork-client/backend/uwork_kernel/chat_locks.py uwork-client/backend/uwork_kernel/chat_router.py uwork-client/backend/uwork_kernel/app.py uwork-client/backend/tests/test_chat_send.py uwork-client/backend/tests/test_chat_snapshot.py uwork-client/backend/tests/test_e2e_l1b.py uwork-client/backend/tests/test_e2e_l5_client.py uwork-client/backend/tests/test_custom_models.py
git commit -m "feat: add idempotent single-command chat product API"
```

---

## 8. Task 6：HITL 原子 resume、interrupt 与轮读

**Files:**
- Create: `chat_hitl.py`
- Rewrite: `interrupt.py`
- Modify: `chat_router.py`、`app.py`
- Create: `tests/test_chat_hitl.py`
- Modify: `tests/test_interrupt.py`

**Interfaces:**
- Produces:
  - `POST /v1/chat/{session_id}/resume`
  - `POST /v1/chat/{session_id}/interrupt`
  - `GET /v1/chat/{session_id}/rounds/{reply_id}`
  - `HitlResumeResult`

- [ ] **Step 1: 写多工具与持久判重红测**

```python
async def test_resume_rejects_partial_tool_set_before_cloud_or_chat() -> None:
    service = ChatHitlService(
        official=OfficialHistoryStub(
            status="awaiting_permission",
            asking={"call-1": "digest-1", "call-2": "digest-2"},
        ),
        cloud=RecordingCloud(),
        close=RecordingClose(),
    )
    decisions = [PermissionDecisionInput(
        tool_call_id="call-1", request_digest="digest-1", confirmed=True,
    )]

    result = await service.resume("s-1", "a-1", "r-1", decisions)

    assert result.status == "conflict"
    assert service.official.chat_calls == []
    assert service.cloud.calls == []
```

```python
async def test_resume_after_applied_returns_existing_state_without_repost() -> None:
    service = ChatHitlService(
        official=OfficialHistoryStub(
            status="idle", asking={},
            finished={"call-1": "denied"},
        ),
        cloud=RecordingCloud(),
        close=RecordingClose(),
    )
    decisions = [PermissionDecisionInput(
        tool_call_id="call-1", request_digest="digest-1", confirmed=False,
    )]

    result = await service.resume("s-1", "a-1", "r-1", decisions)

    assert result.status == "already_applied"
    assert service.official.chat_calls == []
```

- [ ] **Step 2: 运行红测**

```bash
cd uwork-client/backend
uv run pytest tests/test_chat_hitl.py -q
```

Expected: FAIL，HITL 服务不存在。

- [ ] **Step 3: 实现官方持久状态判重**

- 先读 status/history，不读 MessageBus replay log。
- awaiting_permission：收集尾部 assistant ASKING calls。
- 非 awaiting：只有每个决定都有对应 ALLOWED/FINISHED + result/denied 证据才 already_applied；中断/过期返回 interrupted；其余 conflict。
- 校验 ID 集合完全一致；官方 input 先校验合法 JSON，`request_digest=SHA-256(UTF8(raw input))`，非法输入哈希 `"raw:"+input`，不重新序列化。
- renderer 只回传 tool_call_id/request_digest/confirmed。

- [ ] **Step 4: 实现先准入后 resume**

- 读云端当前 state_version，transition running；unknown 重查最新状态。
- 名额不足本地 waiting_admission，权限 submitting。
- 成功后从官方历史构造 UserConfirmResultEvent，rules=[]。
- 官方 409/unknown 重读持久状态：applied→already_applied；仍 ASKING→dispatched_pending_validation；其余 coordinator error。
- 按 session 串行，使用进程内 async lock。

- [ ] **Step 5: 统一 interrupt 与轮读**

`interrupt.py` 删除 `_settle_interrupted` 直写 outbox，改官方 interrupt + coordinator。

轮读：
- 校验 session 归属。
- nonbillable/admission_rejected 直接返回；batch yes 调云端；unknown syncing。
- `version_source` billable=cloud，nonbillable=local。

- [ ] **Step 6: 迁移旧 interrupt 测试**

`test_interrupt.py` 删除 round_registry.open 与旧 pending insert，改 send/REPLY_START 产生 pending；断言改 run_state/local_version/outbox payload。

- [ ] **Step 7: 运行测试**

```bash
cd uwork-client/backend
uv run pytest tests/test_chat_hitl.py tests/test_interrupt.py tests/test_chat_round.py tests/test_round_recovery.py -q
uv run ruff check uwork_kernel/chat_hitl.py uwork_kernel/interrupt.py uwork_kernel/chat_router.py
uv run mypy
```

- [ ] **Step 8: 获得提交授权后提交**

```bash
git add uwork-client/backend/uwork_kernel/chat_hitl.py uwork-client/backend/uwork_kernel/interrupt.py uwork-client/backend/uwork_kernel/chat_router.py uwork-client/backend/uwork_kernel/app.py uwork-client/backend/tests/test_chat_hitl.py uwork-client/backend/tests/test_interrupt.py
git commit -m "feat: resume HITL from durable official state"
```

---

## 9. Task 7：附件登记、单次 grant、清理与审计

**Files:**
- Create: `path_policy.py`、`attachment_service.py`、`attachment_router.py`
- Modify: `space_policy.py`、`app.py`、`chat_router.py`
- Create: `tests/test_attachment_api.py`
- Modify: `tests/test_space_policy.py`、`tests/test_chat_send.py`

**Interfaces:**
- Produces: 设计 §4 附件端点、attachment_add/preview/system_open/preview_network grant、owner cleanup、审计。

- [ ] **Step 1: 写附件红测**

```python
async def test_attachment_add_ask_requires_one_time_grant(tmp_path: Path) -> None:
    db = tmp_path / "platform.db"
    ensure_chat_schema(db)
    outside = tmp_path / "outside.txt"
    outside.write_text("hello", encoding="utf-8")
    service = AttachmentService(
        db_path=db, account_id=ACCOUNT,
        execution_root=tmp_path / "space",
        policy=RecordingPolicy(behavior=PermissionBehavior.ASK),
    )

    added = await service.register(("draft", "draft-1"), str(outside), "device-1")
    assert added.status == "ask_required"
    assert (await service.classify_read(added.attachment_id)).behavior == PermissionBehavior.ASK

    nonce = secrets.token_urlsafe(32)
    grant = await service.issue_grant(added.attachment_id, "attachment_add", nonce)
    consumed = await service.consume_grant(grant.grant_id, nonce)
    assert consumed.ok is True
    assert service.get(added.attachment_id).status == "ready"
    assert (await service.classify_read(added.attachment_id)).behavior == PermissionBehavior.ASK
```

```python
async def test_preview_network_grant_is_bound_to_url_and_rejects_private_target(
    tmp_path: Path,
) -> None:
    db = tmp_path / "platform.db"
    ensure_chat_schema(db)
    path = tmp_path / "page.html"
    path.write_text("<html></html>", encoding="utf-8")
    service = AttachmentService(db_path=db, account_id=ACCOUNT)
    attachment = await service.register(("session", "s-1"), str(path), "device")

    nonce = secrets.token_urlsafe(32)
    grant = await service.issue_grant(
        attachment.attachment_id, "preview_network", nonce,
        preview_session_id="preview-1",
        target_url="https://example.com/resource.js",
    )
    changed = await service.consume_grant(
        grant.grant_id, nonce, target_url="http://127.0.0.1/secret",
    )
    assert changed.code == "ATTACHMENT_GRANT_TARGET_MISMATCH"

    nonce2 = secrets.token_urlsafe(32)
    grant2 = await service.issue_grant(
        attachment.attachment_id, "preview_network", nonce2,
        preview_session_id="preview-1",
        target_url="http://127.0.0.1/secret",
    )
    assert grant2.error_code == "ATTACHMENT_NETWORK_DENIED"
```

- [ ] **Step 2: 运行红测**

```bash
cd uwork-client/backend
uv run pytest tests/test_attachment_api.py -q
```

Expected: FAIL，附件服务不存在。

- [ ] **Step 3: 抽离单源路径策略**

`path_policy.py`：
- canonical_file：realpath+lstat，目录/symlink 到目录 directory_detected。
- hard_deny：迁移 space_policy 敏感路径/数据根/.pem，保持八样本。
- ask_outside_roots、policy_version。
- `space_policy.py` 改为消费 path_policy，删除重复常量。

- [ ] **Step 4: 实现附件 service**

- account+owner 隔离，file_identity 含 canonical path/device/file id/inode/size/mtime_ns。
- 消息引用写 business_chat_attachment_ref；同一附件可被多条消息引用，清理按消息引用粒度。
- 50 项计数含 selected/validating，按 distinct file_identity 计算。
- 状态机按设计 §12.2；权限变化 ask/denied。
- 发送前/预览/系统打开/重开重验；不高频轮询。
- attachment_add grant consume 后 ready，但模型读仍 ask。

- [ ] **Step 5: 实现 grant、预览解析与审计**

- target_hash 含 file identity；preview_network 增加 target_url_hash。
- 初版 TTL：attachment_add 60 秒，preview/system_open/preview_network 5 分钟；不开放配置面。
- preview_network 只允许 http/https，规范化 URL，DNS 后拒绝 loopback/private/link-local，实际连接固定使用已校验 IP 或连接前再次校验，重定向逐跳重验。
- preview consume 后写 preview_session_id；resolve 校验行/身份/策略/有效期。
- system_open consume 后返回 exact path 给 main。
- grant 审计通过 Task 2 的 `AuditWriter` 写 `business_audit_outbox`，只含 grant_id/nonce_hash/operation/result/target_url_hash。
- cleanup_owner 不删源文件；会话删除产品端点与草稿放弃调用同一 cleanup。

- [ ] **Step 6: 注册路由并运行测试**

```bash
cd uwork-client/backend
uv run pytest tests/test_attachment_api.py tests/test_space_policy.py tests/test_chat_send.py tests/test_attachment_store.py -q
uv run ruff check uwork_kernel/path_policy.py uwork_kernel/space_policy.py uwork_kernel/attachment_service.py uwork_kernel/attachment_router.py uwork_kernel/chat_router.py
uv run mypy
```

Expected: 50 项、owner 隔离、stale、ask/deny、nonce 重放、文件/URL 替换、SSRF、cleanup、审计全部通过。

- [ ] **Step 7: 获得提交授权后提交**

```bash
git add uwork-client/backend/uwork_kernel/path_policy.py uwork-client/backend/uwork_kernel/space_policy.py uwork-client/backend/uwork_kernel/attachment_service.py uwork-client/backend/uwork_kernel/attachment_router.py uwork-client/backend/uwork_kernel/chat_router.py uwork-client/backend/uwork_kernel/app.py uwork-client/backend/tests/test_attachment_api.py uwork-client/backend/tests/test_space_policy.py uwork-client/backend/tests/test_chat_send.py
git commit -m "feat: add one-time attachment grants and owner cleanup"
```

---

## 10. Task 8：官方 Toolkit `read_attachment` 与权限注入

**Files:**
- Modify: `attachment_tool.py`
- Create: `attachment_policy.py`
- Modify: `app.py`
- Create: `tests/test_attachment_tool.py`
- Modify: `tests/test_sentinel.py`

**Interfaces:**
- Produces:
  - `ReadAttachmentTool(ToolBase)`
  - `build_attachment_tool_factory(service)`
  - `AttachmentPolicyMiddleware`

- [ ] **Step 1: 写工具红测**

```python
async def test_read_attachment_caps_output_and_requires_range(tmp_path: Path) -> None:
    root = tmp_path / "space"
    root.mkdir()
    path = root / "large.txt"
    path.write_bytes(b"a" * (1024 * 1024 + 1))
    db = tmp_path / "platform.db"
    ensure_chat_schema(db)
    service = AttachmentService(
        db_path=db, account_id=ACCOUNT, execution_root=root,
    )
    attachment = await service.register(("session", "s-1"), str(path), "device")
    tool = ReadAttachmentTool(service=service)
    state = SimpleNamespace(session_id="s-1")

    too_large = await tool.call(
        attachment_id=attachment.attachment_id, action="text",
        range=None, encoding="utf-8", _agent_state=state,
    )
    assert too_large.state == ToolResultState.ERROR
    assert "range" in too_large.content[0].text

    page = await tool.call(
        attachment_id=attachment.attachment_id, action="text",
        range={"start": 0, "end": 1024 * 1024},
        encoding="utf-8", _agent_state=state,
    )
    assert page.state == ToolResultState.SUCCESS
    assert len(page.content[0].text.encode("utf-8")) <= 1024 * 1024
```

- [ ] **Step 2: 运行红测**

```bash
cd uwork-client/backend
uv run pytest tests/test_attachment_tool.py -q
```

Expected: FAIL，工具不存在。

- [ ] **Step 3: 实现官方 ToolBase**

- name=read_attachment，is_read_only=True，is_state_injected=True。
- action 仅 metadata/text/data；range 为字节 `[start,end)`；encoding 仅 utf-8；不定义 ocr。
- 每轮向官方 PermissionEngine 注入 tool-specific deny/ask；每次调用重验 account、session owner、文件身份、当前路径策略，hard deny 优先。
- metadata 不含路径；text UTF-8；data 返回官方 DataBlock。
- 单次输出使用 T1 校准常量；超出明确要求 range，不静默截断。
- 返回官方 ToolChunk。

- [ ] **Step 4: 注入官方权限规则**

`AttachmentPolicyMiddleware.on_reply`：
- 从 store 查当前 session 活跃附件。
- hard deny → DENY；根外 → ASK。
- 使用官方 PermissionEngine.add_rule。
- 用户允许 rules=[]。
- 中间件顺序 billing → attachment policy → space policy → preference → guard → RAG。

- [ ] **Step 5: 运行测试与哨兵**

```bash
cd uwork-client/backend
uv run pytest tests/test_attachment_tool.py tests/test_space_policy.py tests/test_sentinel.py tests/test_attachment_output_calibration.py -q
uv run ruff check uwork_kernel/attachment_tool.py uwork_kernel/attachment_policy.py uwork_kernel/app.py
uv run mypy
```

- [ ] **Step 6: 获得提交授权后提交**

```bash
git add uwork-client/backend/uwork_kernel/attachment_tool.py uwork-client/backend/uwork_kernel/attachment_policy.py uwork-client/backend/uwork_kernel/app.py uwork-client/backend/tests/test_attachment_tool.py uwork-client/backend/tests/test_sentinel.py
git commit -m "feat: expose attachments through official toolkit permissions"
```

---

## 11. Task 9：Electron 附件 IPC、限定区 drop/paste、预览与系统打开

**Files:**
- Create: `main/attachments.ts`
- Modify: `main/index.ts`、`preload/index.ts`、`renderer/src/api.ts`
- Create: `main/__tests__/attachments.test.ts`

**Interfaces:**
- Renderer 桥：
  - `attachments.setOwner/clearOwner`
  - `pick/list/validate/remove/cleanupOwner`
  - `confirmAdd/preview/confirmPreview/openSystem/confirmSystemOpen`
  - `grantPreviewNetwork`
  - `onChanged`

- [ ] **Step 1: 写主进程红测**

```ts
it("renderer only receives attachment id and safe metadata", async () => {
  mocks.request.mockResolvedValue(response(200, {
    attachments: [{
      attachment_id: "att-1", name: "brief.md", size: 12,
      mime: "text/markdown", status: "ready",
    }],
  }));

  registerAttachmentIpc();
  const result = await invoke("attachments:list");

  expect(result.body.attachments[0]).toEqual({
    attachment_id: "att-1", name: "brief.md", size: 12,
    mime: "text/markdown", status: "ready",
  });
  expect(JSON.stringify(result)).not.toContain("/tmp/");
  expect(JSON.stringify(result)).not.toContain("real_path");
  expect(JSON.stringify(result)).not.toContain("nonce");
});
```

- [ ] **Step 2: 运行红测**

```bash
cd uwork-client/frontend
pnpm test -- src/main/__tests__/attachments.test.ts
```

Expected: FAIL，附件 IPC 不存在。

- [ ] **Step 3: 实现选择与限定区 drop/paste**

- pick 用 dialog multiSelections。
- main realpath+lstat，目录提示绑定空间；空路径拒绝。
- preload 只处理 target/closest 为 `[data-chat-dropzone]` 或 `[data-chat-composer]` 的 drop/paste。
- 其他区域直接返回，不 preventDefault、不注册附件。
- setOwner 在会话切换先 clear 再设；切账号/退出 clear。
- 只发送路径数组+owner，不做路径策略判定。

- [ ] **Step 4: 实现 grant 与预览**

- confirmAdd：main 生成 nonce，issue+consume attachment_add，再刷新列表。
- preview/confirmPreview：ask_required 先返回确认意图；main 用 `crypto.randomUUID()` 生成 preview_session_id，确认后 issue+consume preview 并写入同一行。
- `uwork-preview` app ready 前注册为 privileged scheme（`standard/secure/supportFetchAPI/stream`）；protocol.handle 调内核 preview/resolve，校验 grant/身份。
- 图片/文本/Markdown/PDF 内置；HTML 独立 sandbox 窗口，CSP 默认禁网。
- grantPreviewNetwork：main 校验 URL、DNS/重定向，单次抓取 ≤ 校准后上限，不直连 renderer。
- system open：consume 后 shell.openPath exact path；路径不过 renderer。
- 预览窗关闭撤销 grant；owner cleanup 调内核 cleanup。
- 外链仅 http/https/mailto，显式点击经统一 `chat:openExternal`。

- [ ] **Step 5: 注册 IPC 并运行测试**

```bash
cd uwork-client/frontend
pnpm test -- src/main/__tests__/attachments.test.ts
pnpm typecheck
```

Expected: 路径/凭据/nonce 不出 renderer；限定区外 drop/paste 无请求；preview grant 重放/过期/文件替换/跨账号/URL 替换均拒绝。

- [ ] **Step 6: 获得提交授权后提交**

```bash
git add uwork-client/frontend/src/main/attachments.ts uwork-client/frontend/src/main/index.ts uwork-client/frontend/src/preload/index.ts uwork-client/frontend/src/renderer/src/api.ts uwork-client/frontend/src/main/__tests__/attachments.test.ts
git commit -m "feat: add scoped attachment IPC and secure preview"
```

---

## 12. Task 10：main 产品代理、SSE 代际与 renderer 安全投影

**Files:**
- Rewrite: `main/chat.ts`
- Modify: `main/chat-stream.ts`
- Create: `main/chat-event-projection.ts`、`main/chat-snapshot.ts`
- Delete: `main/draft-session.ts`、`main/__tests__/draft-session.test.ts`
- Modify: `preload/index.ts`、`shared/chat-events.ts`、`renderer/src/api.ts`
- Create: `main/__tests__/chat-transport.test.ts`、`main/__tests__/chat-event-projection.test.ts`、`main/__tests__/chat-snapshot.test.ts`
- Rewrite: `main/__tests__/chat-send.test.ts`、`chat-custom-model.test.ts`、`chat-stream.test.ts`

**Interfaces:**
- Produces:
  - `chat.send/snapshot/history/getRound/resume/interrupt/reconcile/pendingDispatches/setModel`
  - `chat.open/attachReady/close/openExternal`
  - `StreamEnvelope`
  - `projectRendererEvent(raw, state)`
  - `projectSnapshotForRenderer(rawSnapshot)`

- [ ] **Step 1: 写 transport 红测**

```ts
it("buffers events until attach ready and rejects stale generation", () => {
  const old = envelope("stream-old", 1, "TEXT_BLOCK_DELTA");
  const current = envelope("stream-new", 1, "TEXT_BLOCK_DELTA");

  expect(attachBuffer.accept(old)).toBe(false);
  expect(attachBuffer.ready("stream-new")).toEqual([]);
  expect(attachBuffer.accept(current)).toBe(false);
  expect(attachBuffer.ready("stream-new")).toEqual([current]);
});
```

```ts
it("raw tool input never crosses the renderer IPC boundary", () => {
  const state = createProjectionState();
  const projected = projectRendererEvent({
    type: "TOOL_CALL_DELTA", reply_id: "r1", tool_call_id: "t1",
    tool_call_name: "Read", delta: '{"file_path":"/tmp/secret.txt"}',
  }, state);

  expect(projected).toEqual([]);
  expect(JSON.stringify(projected)).not.toContain("/tmp/secret.txt");
});
```

```ts
it("snapshot strips historical tool input and result bodies", () => {
  const safe = projectSnapshotForRenderer({
    messages: [{
      id: "r1", role: "assistant", content: [
        { type: "tool_call", id: "t1", name: "Read", input: '{"file_path":"/tmp/a"}' },
        { type: "tool_result", id: "t1", name: "Read", output: "SECRET BODY", state: "success" },
      ],
    }],
  });

  expect(JSON.stringify(safe)).not.toContain("/tmp/a");
  expect(JSON.stringify(safe)).not.toContain("SECRET BODY");
  expect(safe.messages[0].blocks).toContainEqual(expect.objectContaining({
    type: "tool", state: "success",
  }));
});
```

- [ ] **Step 2: 运行红测**

```bash
cd uwork-client/frontend
pnpm test -- src/main/__tests__/chat-transport.test.ts src/main/__tests__/chat-event-projection.test.ts src/main/__tests__/chat-snapshot.test.ts
```

Expected: FAIL，投影/transport 不存在。

- [ ] **Step 3: 重写 main chat IPC**

删除 openRound/ensureSession/createSession/sessionAgentId/sessionModelConfig/gatewayConfig/DraftSessionRegistry，以及 `/round`、`/chat/` 直调。

新增：
- send：校验 renderer 传入的 client_message_id UUID，调内核单次 `/v1/chat/send`。
- snapshot/history：只代理内核产品端点，再调用安全投影。
- listSessions：只代理内核 `/v1/chat/sessions`，保留现有 `composeSidebar` 纯组合与 `delete_block_reason`/`session_count`；不再直调官方 `/agent/`、`/sessions/`。
- getRound/resume/interrupt/reconcile/pendingDispatches：只代理内核。
- setModel：body `{model_id}`，不传 credential config。
- open：后台官方 SSE，响应头后返回 `{ok,stream_id}`。
- attachReady：flush 缓冲；abort/close 丢弃旧代际。
- openExternal：白名单协议。

- [ ] **Step 4: 实现 SSE envelope**

`chat-stream.ts`：
- 原始 normalize 保留官方字段供 main 投影，但不直接发 renderer。
- StreamEnvelope 外层携带 stream_id/seq/event_id/session_id。
- event_id 使用 canonical JSON SHA-256。
- attach 缓冲 1000 条/4 MiB，超限 transport error。
- 心跳 comment 不产生事件。
- 非主动断线/流结束且未见 REPLY_END 时发送安全 `TRANSPORT_ERROR`；主动 abort 静默。

`chat-event-projection.ts`：
- 文本/思考/生命周期安全转发；USER_CONFIRM_RESULT 只保留 type/reply_id，丢弃 confirm_results。
- REQUIRE_USER_CONFIRM → chat_permission_request；request_digest 使用与内核相同的原始 input SHA-256 规则，原始 tool input 只留在 main 临时状态用于生成脱敏摘要。
- REQUIRE_EXTERNAL_EXECUTION → chat_awaiting_external，只含 reply_id，不转发 tool_calls。
- TOOL_CALL_DELTA 不转发；TOOL_CALL_END → chat_tool_summary，并立即清除 main 临时 input。内置标题映射至少包含 Read/Write/Edit/Bash/Grep/Glob/read_attachment 的中文名；未知工具使用安全工具名，不拼路径。
- TOOL_RESULT_*_DELTA 不转发；END → chat_tool_result_summary。
- chat_dispatch_started/chat_admission_rejected/chat_admission_unknown 白名单转发。
- 既有安全 CUSTOM 白名单保留；未知 CUSTOM 丢弃。
- error 只留安全 type/code/message，删 stack/cause。

`chat-snapshot.ts`：
- 复用同一投影规则，剥离历史 tool input/result body/path。
- ASKING → permission pending；官方 status 与 pending.run_state 合并映射 lifecycle（awaiting_external_result/waiting_admission/admission_rejected）；附件按 business_chat_attachment_ref 的 source block 关联。
- 保留 `active_edit` 安全元数据；editing 时不渲染部分历史。
- 历史错误不回落空数组。

- [ ] **Step 5: 迁移旧前端测试**

- chat-send 改单次 send，断言无 `/round`、无 `/chat/`。
- chat-custom-model 改内核 send/model endpoint，断言 renderer 不接触 credential config。
- chat-stream 保留官方解析测试，新增 envelope/投影测试。
- 删除 draft-session 测试。

- [ ] **Step 6: 运行测试**

```bash
cd uwork-client/frontend
pnpm test -- src/main/__tests__/chat-send.test.ts src/main/__tests__/chat-custom-model.test.ts src/main/__tests__/chat-stream.test.ts src/main/__tests__/chat-transport.test.ts src/main/__tests__/chat-event-projection.test.ts src/main/__tests__/chat-snapshot.test.ts
pnpm typecheck
```

Expected: main 无旧端点/官方历史直读；renderer 投影零路径/原始工具载荷/stack。

- [ ] **Step 7: 获得提交授权后提交**

```bash
git add uwork-client/frontend/src/main/chat.ts uwork-client/frontend/src/main/chat-stream.ts uwork-client/frontend/src/main/chat-event-projection.ts uwork-client/frontend/src/main/chat-snapshot.ts uwork-client/frontend/src/main/draft-session.ts uwork-client/frontend/src/main/__tests__/draft-session.test.ts uwork-client/frontend/src/preload/index.ts uwork-client/frontend/src/shared/chat-events.ts uwork-client/frontend/src/renderer/src/api.ts uwork-client/frontend/src/main/__tests__
git commit -m "feat: proxy kernel chat and project safe renderer events"
```

---

## 13. Task 11：x-sdk Provider、合成完成流与单活动槽

**Files:**
- Create: `UWorkChatProvider.ts`、`ipcSseFetch.ts`、`useActiveChat.ts`、`ChatWorkspace.tsx`
- Create: `__tests__/provider.test.ts`、`__tests__/activeChat.test.tsx`
- Modify: `renderer/src/api.ts`

**Interfaces:**
- Produces:
  - `UWorkChatProvider`
  - `requestPlaceholder(input: ChatSendInput) -> ChatMessage`
  - `ipcSseFetch({send, attachSession, onEvent})`，其中 `attachSession(sessionId, agentId) -> Promise<void>`、`onEvent(envelope: StreamEnvelope) -> void`
  - `applyMessageEnvelope(message, envelope)`
  - `applyStreamEnvelope(state, envelope)`
  - `useActiveChat()`：messages/setMessages/send/resume/stop/activeOwner/activeSession/isRequesting
  - `ChatWorkspace`

- [ ] **Step 1: 写 Provider 红测**

```ts
it("placeholder merges dispatch start instead of creating a second bubble", () => {
  const placeholder = requestPlaceholder({
    client_message_id: "11111111-1111-4111-8111-111111111111", text: "hello", modelId: "m-1", attachmentIds: [],
  });
  const started = applyMessageEnvelope(placeholder, {
    stream_id: "stream-1", seq: 1, event_id: "event-1", session_id: "s-1",
    event: {
      type: "CUSTOM:chat_dispatch_started", reply_id: "r-1",
      value: { client_message_id: "11111111-1111-4111-8111-111111111111", reply_id: "r-1" },
    },
  });

  expect(started.reply_id).toBe("r-1");
  expect(started.message_id).toBe("r-1");
  expect(started.client_message_id).toBe("11111111-1111-4111-8111-111111111111");
  expect(placeholder.reply_id).toBeUndefined();
});
```

```ts
it("provider does not retry an unknown dispatch", async () => {
  const send = vi.fn().mockRejectedValue(new Error("lost"));
  const onEvent = vi.fn();
  const fetch = ipcSseFetch({ send, attachSession: vi.fn(), onEvent });
  const provider = new UWorkChatProvider({
    request: XRequest("uwork://chat", { manual: true, fetch, retryTimes: 0 }),
  });

  provider.request.run({
    client_message_id: "11111111-1111-4111-8111-111111111111", text: "hello", modelId: "m-1", attachmentIds: [],
  });
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  expect(send).toHaveBeenCalledTimes(1);
});
```

- [ ] **Step 2: 运行红测**

```bash
cd uwork-client/frontend
pnpm test -- src/renderer/src/pages/chat/__tests__/provider.test.ts
```

Expected: FAIL，Provider/placeholder 不存在。

- [ ] **Step 3: 实现 Provider**

- 继承 AbstractChatProvider<ChatMessage, ChatSendInput, SSEOutput>。
- transformParams 合并 owner/session/draft/model/space/attachments。
- transformLocalMessage 生成带 client_message_id 的 user ChatMessage，并把已选附件投影为 AttachmentBlock（只含安全元数据，不含路径）。
- requestPlaceholder 生成稳定本地 assistant 占位。
- transformMessage 只处理合成 REQUEST_COMPLETE，不重复归并业务内容。
- applyStreamEnvelope 处理 chat_dispatch_started、REPLY_START、块事件、终态；chat_dispatch_started 先按 client_message_id 找占位 assistant，再回填 reply_id/message_id。

- [ ] **Step 4: 实现 ipcSseFetch**

- send 前由 useActiveChat 生成 client_message_id 并写入本地 user/assistant 占位消息，再确认 active owner/model/附件。
- 调内核 send；unknown 直接抛错，不重试。
- 草稿首次返回 session_id/agent_id 时调用 `attachSession`，由 `useActiveChat` 建立唯一持久 relay；已有会话不重复 open。
- 通过 `onEvent` 等待匹配 reply 的 REPLY_END/admission_rejected，只编码 `REQUEST_COMPLETE` SSE 并关闭响应。
- AbortSignal 取消等待并关闭当前 XRequest；relay 生命周期仍由 `useActiveChat` 管理，停止另调 interrupt。

- [ ] **Step 5: 实现单活动槽与草稿迁移**

`useActiveChat`：
- conversationKey 固定，且拥有唯一持久官方 relay 订阅；XRequest 不打开第二条 SSE。
- useActiveChat 维护按 client_message_id 分组的终态等待器；持久 relay 的每个 envelope 先归并 store，再解析匹配等待器，ipcSseFetch 只消费 RequestComplete。
- 外部切换 abort→等 isRequesting=false→clear→snapshot→安全 setMessages→open/attachReady。
- snapshot attach 使用直接 IPC 订阅，事件经 applyStreamEnvelope/setMessages。
- 草稿首轮 send 返回 session_id/agent_id 后更新 activeOwner/session，replace 导航；不 clear、不重建 Provider。
- 新建草稿/放弃草稿前查询 pending dispatch；无 dispatching/accepted/unknown 时才调用 cleanupOwner，避免删掉待核对发送的附件。
- 重连按 1s/2s/5s、最大 30s；每次新 stream_id。
- 切账号/退出 clear。
- stop 只调用一次 abort+interrupt+close；随后用 snapshot 重新 attach，确保收到权威终态。

`ChatWorkspace`：
- 位于路由参数层之上，跨 `/chat` 与 `/chat/:sessionId/:agentId` 持有唯一 store/Provider。
- Chat.tsx 只消费 hook，不自持 store。

- [ ] **Step 6: 运行测试**

```bash
cd uwork-client/frontend
pnpm test -- src/renderer/src/pages/chat/__tests__/provider.test.ts src/renderer/src/pages/chat/__tests__/activeChat.test.tsx
pnpm typecheck
```

Expected: 占位归并、unknown 不重试、草稿迁移不清 store、外部切换屏障、重连与停止全部通过。

- [ ] **Step 7: 获得提交授权后提交**

```bash
git add uwork-client/frontend/src/renderer/src/pages/chat/UWorkChatProvider.ts uwork-client/frontend/src/renderer/src/pages/chat/ipcSseFetch.ts uwork-client/frontend/src/renderer/src/pages/chat/useActiveChat.ts uwork-client/frontend/src/renderer/src/pages/chat/ChatWorkspace.tsx uwork-client/frontend/src/renderer/src/pages/chat/__tests__/provider.test.ts uwork-client/frontend/src/renderer/src/pages/chat/__tests__/activeChat.test.tsx uwork-client/frontend/src/renderer/src/api.ts
git commit -m "feat: adopt single-slot x-sdk chat lifecycle"
```

---

## 14. Task 12：renderer 消息模型、HITL、轮次、附件与模型切换 UI

**Files:**
- Rewrite: `chat/model.ts`、`reduce.ts`、`fromHistory.ts`、`blocks/Blocks.tsx`、`pages/Chat.tsx`
- Modify: `renderer/src/App.tsx`、`renderer/src/routes.ts`、`ChatView.tsx`、`components/ChatComposer.tsx`、`chat.css`、`chat-composer.css`
- Create: `PermissionCard.tsx`、`RoundSummary.tsx`、`AttachmentList.tsx`、`useRoundPolling.ts`
- Delete: `chat/useDraftSend.ts`、`chat/__tests__/useDraftSend.test.ts`、`renderer/src/useChatDraft.ts`
- Modify: `chat/__tests__/reduce.test.ts`、`fromHistory.test.ts`、`ChatView.test.tsx`、`pages/__tests__/Chat.test.tsx`、`pages/chat/__tests__/ChatPage.test.tsx`、`pages/__tests__/chatEventBoundary.test.ts`、`App.test.tsx`、`__tests__/AppRouter.test.tsx`
- Create: `permission.test.tsx`、`roundSummary.test.tsx`、`attachments.test.tsx`

**Interfaces:**
- Consumes: Task 10 安全事件/快照，Task 11 hook。
- Produces: 设计 §5/§17/§18 全部消息块与界面状态。

- [ ] **Step 1: 写 reducer 红测**

```ts
it("same reply start does not clear accumulated blocks", () => {
  const started = applyStreamEnvelope(initialChatState, {
    ...envelope("s1", 1, "REPLY_START"),
    event: { type: "REPLY_START", reply_id: "r1" },
  });
  const delta = applyStreamEnvelope(started, {
    ...envelope("s1", 2, "TEXT_BLOCK_DELTA"),
    event: { type: "TEXT_BLOCK_DELTA", reply_id: "r1", block_id: "b1", delta: "hello" },
  });
  const resumed = applyStreamEnvelope(delta, {
    ...envelope("s1", 3, "REPLY_START"),
    event: { type: "REPLY_START", reply_id: "r1" },
  });

  expect(resumed.items[0].blocks).toEqual([
    { type: "text", id: "b1", markdown: "hello", stream_state: "streaming" },
  ]);
});
```

```ts
it("decision broadcast stays submitting until tool result proves applied", () => {
  const pending = applyStreamEnvelope(initialChatState, {
    ...envelope("s1", 1, "CUSTOM:chat_permission_request"),
    event: {
      type: "CUSTOM:chat_permission_request", reply_id: "r1",
      value: {
        permission_request_id: "p1", tool_call_id: "t1", request_digest: "d1",
        title: "读取文件", summary: "读取附件", risk: "低", scope: "本次",
      },
    },
  });
  const broadcast = applyStreamEnvelope(pending, {
    ...envelope("s1", 2, "USER_CONFIRM_RESULT"),
    event: { type: "USER_CONFIRM_RESULT", reply_id: "r1" },
  });
  const applied = applyStreamEnvelope(broadcast, {
    ...envelope("s1", 3, "CUSTOM:chat_tool_result_summary"),
    event: {
      type: "CUSTOM:chat_tool_result_summary", reply_id: "r1",
      value: { tool_call_id: "t1", state: "success", summary: "已完成" },
    },
  });

  expect(broadcast.items[0].blocks.find((b) => b.type === "permission")?.state).toBe("submitting");
  expect(applied.items[0].blocks.find((b) => b.type === "permission")?.state).toBe("allowed");
});
```

- [ ] **Step 2: 运行红测**

```bash
cd uwork-client/frontend
pnpm test -- src/renderer/src/pages/chat/__tests__/reduce.test.ts
```

Expected: FAIL，旧 reducer 无 envelope/permission/块级状态。

- [ ] **Step 3: 实现模型与归约**

- model.ts 使用 §2.3 类型，补 PermissionBlock/AttachmentBlock/TerminalBlock/UnsupportedBlock。
- reduce.ts 使用 `applyStreamEnvelope(state, envelope)`；seq 去重、旧 stream_id 丢弃。
- USER_CONFIRM_RESULT 只转 submitting；工具结果才 resolved。
- chat_permission_request 使当前 text block hasNextChunk=false。
- admission_rejected 终态优先，后续通用 error 不覆盖；chat_admission_unknown 映射 error+billing syncing，不显示“无费用”。
- awaiting_external_result 映射官方状态与 `CUSTOM:chat_awaiting_external`。
- transport error 不改领域终态。
- 保留既有安全 CUSTOM 通知。

`fromHistory.ts`：
- 输入已是 main 安全快照；保留官方 ID。
- ASKING → permission pending；官方 status 与 pending.run_state 合并映射 lifecycle（awaiting_external_result/waiting_admission/admission_rejected）；附件按 business_chat_attachment_ref 的 source block 关联。
- 保留 `active_edit` 安全元数据；editing 时不渲染部分历史。
- 不接收也不解析原始工具输入/结果。

- [ ] **Step 4: 实现权限卡、轮次与附件**

PermissionCard：
- 接收同一 reply 的 `PermissionBlock[]`，逐工具展示安全标题/脱敏摘要/风险/范围，本地收集决定后一次提交；hard deny 无允许；rules 不出 renderer。
- 仅权威 expires_at 存在时显示到期；输入中不抢焦点，空闲时聚焦首个决策按钮，提交后回原消息或输入框。
- 防重复、焦点规则；waiting_admission 重试复用 useActiveChat 保存的同一组 decisions，applied/interrupted/expired 后清除。

RoundSummary：
- status 含 error；version_source 明示。
- open/closing/closed/mixed/nonbillable/admission_rejected/syncing/error 全状态。
- closing 可刷新；closed 不轮询。

useRoundPolling：
- 仅当前可见轮；旧 state_version 丢弃；离线不推断；权威 expires_at 回填同 reply 的 PermissionBlock。

AttachmentList：
- 输入区 AntD X Attachments，消息区 FileCard。
- ask_required 提供 confirmAdd/confirmPreview/confirmSystemOpen。
- stale/denied/limit 对应动作；不传路径。

- [ ] **Step 5: 实现 ChatComposer/Chat/ChatWorkspace**

ChatComposer：
- Sender `submitType="enter"`，onKeyDown 只 canSend。
- header/footer 附件按钮与列表。
- running/awaiting/waiting_admission 停止；stop 走 hook。
- 模型选择调 `chat.setModel({sessionId,modelId})`，不取 credential config。
- drop/paste 数据属性只标在聊天输入区。

Chat.tsx：
- 使用 ChatWorkspace/useActiveChat/useRoundPolling。
- Bubble.List/contentRender；Think/ThoughtChain 展示思考与工具链，运行中当前步骤可展开，终态默认折叠、最终正文保持展开。
- 用户消息 Actions 仅复制/重新编辑；LLM 回复不渲染 Actions；不渲染“消耗明细”链接。
- Welcome/Prompts 仅新会话。
- 历史加载/失败/空分明；active_edit 存在时显示“正在恢复编辑”，禁用发送/删除，不渲染部分历史。
- 草稿首轮不清 store，active owner 切 session。
- 删除页内 XProvider（Task 13）。

ChatWorkspace：
- 路由参数变化不重建唯一 store；外部会话切换才执行 clear/snapshot/attach。
- `App.tsx` 将登录态 `/` 重定向到 `/chat`，只保留 `/chat/*` 一个聊天路由元素渲染 ChatWorkspace；删除独立 `/chat/:sessionId/:agentId` 元素与 `ChatRouteWithParams`，ChatWorkspace 从 `location.pathname` 解析 session/agent 段，避免草稿首轮导航导致 remount。
- `routes.ts` 同步归一聊天路由，侧栏选中判断按 `/chat` 前缀，不依赖独立参数路由。

- [ ] **Step 6: 迁移旧 renderer 测试**

- Chat.test 改 snapshot/send/setModel 新桥，删除 prepareDraft/ensureSession。
- ChatPage.test 改安全事件 envelope。
- chatEventBoundary 改 applyStreamEnvelope。
- 删除 useDraftSend/useChatDraft 及测试。
- ChatView 删除全局 running 驱动 streaming，改块状态。

- [ ] **Step 7: 运行测试**

```bash
cd uwork-client/frontend
pnpm test -- src/renderer/src/pages/chat/__tests__ src/renderer/src/pages/__tests__/Chat.test.tsx src/renderer/src/pages/__tests__/chatEventBoundary.test.ts src/renderer/src/App.test.tsx src/renderer/src/__tests__/AppRouter.test.tsx
pnpm typecheck
```

Expected: 生命周期、块归并、HITL、轮次、附件、模型切换、草稿迁移、焦点全部通过。

- [ ] **Step 8: 获得提交授权后提交**

```bash
git add uwork-client/frontend/src/renderer/src/pages/chat uwork-client/frontend/src/renderer/src/pages/Chat.tsx uwork-client/frontend/src/renderer/src/App.tsx uwork-client/frontend/src/renderer/src/routes.ts uwork-client/frontend/src/renderer/src/components/ChatComposer.tsx uwork-client/frontend/src/renderer/src/App.test.tsx uwork-client/frontend/src/renderer/src/__tests__/AppRouter.test.tsx uwork-client/frontend/src/renderer/src/useChatDraft.ts uwork-client/frontend/src/renderer/src/pages/__tests__/Chat.test.tsx uwork-client/frontend/src/renderer/src/pages/__tests__/chatEventBoundary.test.ts
git commit -m "feat: render durable chat lifecycle and safe attachments"
```

---

## 15. Task 13：XMarkdown 安全、单 XProvider、响应式与无障碍

**Files:**
- Create: `chat/markdownConfig.tsx`
- Modify: `blocks/Blocks.tsx`、`renderer/src/main.tsx`、`chat.css`
- Create: `chat/__tests__/markdown.test.tsx`
- Modify: `pages/__tests__/Appearance.test.tsx`

**Interfaces:**
- Produces: 稳定 markdownConfig、根唯一 XProvider、链接门与无障碍状态。

- [ ] **Step 1: 写安全红测**

```tsx
it("escapes raw html and blocks unsafe link protocols", () => {
  render(<XMarkdown {...markdownConfig} content={
    '<img src=x onerror="window.pwned=1"> [bad](javascript:alert(1))',
  } />);

  expect(document.querySelector("img")).toBeNull();
  expect(screen.getByText(/onerror/)).toBeInTheDocument();
  expect(screen.getByText("bad").closest("a")).toBeNull();
});
```

```tsx
it("uses no tail cursor and final chunk is complete", () => {
  const { container, rerender } = render(
    <XMarkdown {...markdownConfig} content="hello" streaming={{
      hasNextChunk: true, typewriter: true, tail: false,
    }} />,
  );
  expect(container.querySelector(".x-markdown-tail")).toBeNull();

  rerender(<XMarkdown {...markdownConfig} content="hello world" streaming={{
    hasNextChunk: false, typewriter: true, tail: false,
  }} />);
  expect(screen.getByText("hello world")).toBeInTheDocument();
});
```

- [ ] **Step 2: 运行红测**

```bash
cd uwork-client/frontend
pnpm test -- src/renderer/src/pages/chat/__tests__/markdown.test.tsx
```

Expected: FAIL，当前 Blocks 未统一安全配置。

- [ ] **Step 3: 实现 Markdown 配置**

- escapeRawHtml=true，无关闭入口。
- config gfm；components/componentsProps 模块级常量。
- openLinksInNewTab=true；自定义 a 仅 https/http/mailto，经 chat:openExternal。
- 远程图片默认不渲染；本地附件 FileCard。
- CodeHighlighter 稳定映射；未知语言纯文本；代码/表格内部滚动。
- GFM th scope=col。
- hasNextChunk 由块状态驱动；permission/终态 false；tail=false；reduced-motion 关打字机。

- [ ] **Step 4: 收敛主题与布局**

`main.tsx`：
- 删除 antd ConfigProvider，改根唯一 `XProvider`。
- 传 `theme={themeForAppearance(appearance)}`。
- X locale 使用 `import zhCN from "@ant-design/x/es/locale/zh_CN"`，不使用 antd zhCN 代替。
- QueryClient/ErrorBoundary 保持在内层。

CSS：
- 零色值字面量、零 isDark。
- 输入卡 1px 描边、聚焦主色+ring、删除渐变。
- 阅读列/输入卡同宽 860；容器查询；200% 缩放。
- 主要动作 ≥32×32；焦点环；状态双通道。
- 单一 polite live region；关键错误 assertive；aria-busy/progress。

- [ ] **Step 5: 运行测试与浏览器检查**

```bash
cd uwork-client/frontend
pnpm test -- src/renderer/src/pages/chat/__tests__/markdown.test.tsx src/renderer/src/pages/__tests__/Appearance.test.tsx
pnpm typecheck
pnpm dev
```

BrowserAgent 检查浅色/深色、200%、键盘、Markdown、raw HTML、长文本、reduced-motion。

- [ ] **Step 6: 获得提交授权后提交**

```bash
git add uwork-client/frontend/src/renderer/src/pages/chat/markdownConfig.tsx uwork-client/frontend/src/renderer/src/pages/chat/blocks/Blocks.tsx uwork-client/frontend/src/renderer/src/main.tsx uwork-client/frontend/src/renderer/src/pages/chat.css uwork-client/frontend/src/renderer/src/pages/chat/__tests__/markdown.test.tsx uwork-client/frontend/src/renderer/src/pages/__tests__/Appearance.test.tsx
git commit -m "fix: harden chat markdown theme and accessibility"
```

---

## 16. Task 14：XCard A2UI v0.9 隔离探针

**Files:**
- Create: `chat/__probe__/XCardProbe.tsx`、`chat/__probe__/catalog.ts`、`chat/__tests__/xcard-probe.test.tsx`
- Modify: `vitest.config.ts`

**Interfaces:**
- Consumes: `@ant-design/x-card@2.10.0` devDependency。
- Produces: 可测量探针证据；不导出生产消息组件。

- [ ] **Step 1: 写探针红测**

```tsx
it("rejects remote catalog and isolates replayed commands", () => {
  const remote = renderProbe({ catalogUrl: "https://example.invalid/catalog.json" });
  expect(remote.error).toMatch(/remote catalog/i);

  const local = renderProbe({ commands: [createSurface(), createSurface()] });
  expect(local.surfaceCount).toBe(1);
  expect(local.state).toEqual(probeInitialState);
});
```

- [ ] **Step 2: 运行红测**

```bash
cd uwork-client/frontend
pnpm test -- src/renderer/src/pages/chat/__tests__/xcard-probe.test.tsx
```

Expected: FAIL，探针不存在。

- [ ] **Step 3: 实现隔离探针**

- 本地 catalog、固定命令、假数据；禁止远程 catalog。
- 必测 create/update/data/delete、root/邻接表、模板/双向绑定、action、渐进渲染、重复/乱序/重放、非法版本/组件/catalog/surface、超深/超大/异常 JSON Pointer、主题/键盘/焦点/读屏。
- 不挂生产路由、不进 Blocks、不读会话、不发网络请求。
- 性能断言：1000 命令重放 ≤5s；单次交互 p95 ≤100ms；无崩溃/卡死。
- 失败则保持 XCard 仅探针，不增加命令门。

- [ ] **Step 4: 运行探针与类型检查**

```bash
cd uwork-client/frontend
pnpm test -- src/renderer/src/pages/chat/__tests__/xcard-probe.test.tsx
pnpm typecheck
```

- [ ] **Step 5: 获得提交授权后提交**

```bash
git add uwork-client/frontend/src/renderer/src/pages/chat/__probe__ uwork-client/frontend/src/renderer/src/pages/chat/__tests__/xcard-probe.test.tsx uwork-client/frontend/vitest.config.ts
git commit -m "test: probe XCard A2UI in isolation"
```

---

## 17. Task 15：编辑截断重发后端与恢复

**Files:**
- Create: `uwork-client/backend/uwork_kernel/chat_edit.py`
- Modify: `uwork-client/backend/uwork_kernel/chat_locks.py`、`chat_store.py`、`chat_snapshot.py`、`chat_router.py`、`app.py`
- Create: `uwork-client/backend/tests/test_chat_edit.py`

**Interfaces:**
- Consumes: Task 2 的 dispatch/attachment_ref/AuditWriter，Task 5 的 `SessionEditLocks` 与 snapshot/history。
- Produces:
  - `POST /v1/chat/{session_id}/messages/{message_id}/edit-and-resend`
  - `ChatEditService.edit_and_resend(command: EditResendCommand) -> DispatchView`
  - `ChatEditService.reconcile(client_message_id: str) -> DispatchView`

- [ ] **Step 1: 写后端红测**

```python
async def test_edit_resend_truncates_after_target_and_sends_once(tmp_path: Path) -> None:
    ensure_chat_schema(tmp_path / "platform.db")
    storage = RecordingStorage(messages=[
        msg("u1", "user", "问题一"),
        msg("a1", "assistant", "回答一"),
        msg("u2", "user", "问题二"),
        msg("a2", "assistant", "回答二"),
    ])
    official = RecordingOfficialClient(
        session_id="s-1", queue_item_id="q-new", workspace_id="uwdraft_x",
    )
    bus = RecordingMessageBus()
    service = ChatEditService(
        account_id=ACCOUNT,
        db_path=tmp_path / "platform.db",
        storage=storage,
        official=official,
        bus=bus,
    )

    result = await service.edit_and_resend(EditResendCommand(
        client_message_id="11111111-1111-4111-8111-111111111111",
        session_id="s-1",
        target_message_id="u2",
        payload=ChatSendPayload(text="改写后的问题", model_id="m-1"),
    ))

    assert result.status == "accepted"
    assert storage.deleted == ["a2", "u2"]
    assert storage.state_context_ids == ["u1", "a1"]
    assert storage.state.summary == ""
    assert storage.state.reply_context.cur_iter == 0
    assert storage.state.tool_context.read_file_cache == []
    assert storage.state.tasks_context.tasks == []
    assert storage.state.middle_context == {}
    assert bus.trimmed == [("s-1", None)]
    assert bus.dropped == ["s-1"]
    assert len([r for r in official.requests if r["method"] == "POST" and r["path"] == "/chat/"]) == 1
```

```python
async def test_edit_reconcile_finishes_partial_truncate_without_resend(tmp_path: Path) -> None:
    ensure_chat_schema(tmp_path / "platform.db")
    storage = RecordingStorage(messages=[
        msg("u1", "user", "问题一"),
        msg("a1", "assistant", "回答一"),
        msg("u2", "user", "问题二"),
        msg("a2", "assistant", "回答二"),
    ])
    official = RecordingOfficialClient(
        session_id="s-1", queue_item_id="q-new", workspace_id="uwdraft_x",
    )
    service = ChatEditService(
        account_id=ACCOUNT,
        db_path=tmp_path / "platform.db",
        storage=storage,
        official=official,
    )
    command = EditResendCommand(
        client_message_id="11111111-1111-4111-8111-111111111111",
        session_id="s-1",
        target_message_id="u2",
        payload=ChatSendPayload(text="改写后的问题", model_id="m-1"),
    )
    seed_partial_dispatch(tmp_path / "platform.db", command)

    first = await service.reconcile(command.client_message_id)
    second = await service.reconcile(command.client_message_id)

    assert first.status == "accepted"
    assert second.status == "accepted"
    assert len([r for r in official.requests if r["method"] == "POST" and r["path"] == "/chat/"]) == 1
```

`seed_partial_dispatch(db_path, command, target_created_at=None, anchor_message_id=None, status="dispatching")` 是测试文件内 helper，使用 `ChatStore` 写入 edit_resend 与 target/target_created_at/anchor，不调用生产编辑服务。

```python
async def test_first_message_edit_recovers_after_target_deleted(tmp_path: Path) -> None:
    ensure_chat_schema(tmp_path / "platform.db")
    target = msg("u1", "user", "首条")
    storage = RecordingStorage(messages=[msg("a1", "assistant", "旧回答")])
    official = RecordingOfficialClient(
        session_id="s-1", queue_item_id="q-new", workspace_id="uwdraft_x",
    )
    service = ChatEditService(
        account_id=ACCOUNT, db_path=tmp_path / "platform.db",
        storage=storage, official=official,
    )
    command = EditResendCommand(
        client_message_id="11111111-1111-4111-8111-111111111111",
        session_id="s-1", target_message_id="u1",
        payload=ChatSendPayload(text="改写首条", model_id="m-1"),
    )
    seed_partial_dispatch(
        tmp_path / "platform.db", command,
        target_created_at=target.created_at, anchor_message_id=None,
    )

    result = await service.reconcile(command.client_message_id)

    assert result.status == "accepted"
    assert storage.deleted == ["a1"]
    assert len([r for r in official.requests if r["method"] == "POST" and r["path"] == "/chat/"]) == 1
```

```python
async def test_edit_reconcile_checks_queue_before_resend(tmp_path: Path) -> None:
    ensure_chat_schema(tmp_path / "platform.db")
    storage = RecordingStorage(messages=[])
    official = RecordingOfficialClient(
        session_id="s-1", queue_item_id="q-new", workspace_id="uwdraft_x",
        queue_items=[{"input": {"metadata": {"client_message_id": "cm-queued"}}}],
    )
    service = ChatEditService(
        account_id=ACCOUNT, db_path=tmp_path / "platform.db",
        storage=storage, official=official,
    )
    command = EditResendCommand(
        client_message_id="cm-queued", session_id="s-1", target_message_id="u1",
        payload=ChatSendPayload(text="改写", model_id="m-1"),
    )
    seed_partial_dispatch(tmp_path / "platform.db", command)

    result = await service.reconcile(command.client_message_id)

    assert result.status == "accepted"
    assert not [r for r in official.requests if r["method"] == "POST" and r["path"] == "/chat/"]
```

```python
async def test_edit_rejects_non_user_target_before_truncate(tmp_path: Path) -> None:
    ensure_chat_schema(tmp_path / "platform.db")
    storage = RecordingStorage(messages=[msg("a1", "assistant", "不能编辑")])
    official = RecordingOfficialClient(session_id="s-1", workspace_id="uwdraft_x")
    service = ChatEditService(
        account_id=ACCOUNT, db_path=tmp_path / "platform.db",
        storage=storage, official=official,
    )

    with pytest.raises(ChatEditRejected):
        await service.edit_and_resend(EditResendCommand(
            client_message_id="cm-invalid", session_id="s-1", target_message_id="a1",
            payload=ChatSendPayload(text="改写", model_id="m-1"),
        ))

    assert storage.deleted == []
    assert not [r for r in official.requests if r["method"] == "POST" and r["path"] == "/chat/"]
```

```python
async def test_edit_rejects_queued_message_before_truncate(tmp_path: Path) -> None:
    ensure_chat_schema(tmp_path / "platform.db")
    storage = RecordingStorage(messages=[msg("u1", "user", "旧问题")])
    official = RecordingOfficialClient(
        session_id="s-1", workspace_id="uwdraft_x",
        queue_items=[{"input": {"metadata": {"client_message_id": "cm-old"}}}],
    )
    service = ChatEditService(
        account_id=ACCOUNT, db_path=tmp_path / "platform.db",
        storage=storage, official=official,
    )

    with pytest.raises(ChatEditRejected):
        await service.edit_and_resend(EditResendCommand(
            client_message_id="cm-new", session_id="s-1", target_message_id="u1",
            payload=ChatSendPayload(text="改写", model_id="m-1"),
        ))

    assert storage.deleted == []
    assert not [r for r in official.requests if r["method"] == "POST" and r["path"] == "/chat/"]
```

```python
async def test_edit_digest_binds_target_and_rejects_reuse(tmp_path: Path) -> None:
    ensure_chat_schema(tmp_path / "platform.db")
    storage = RecordingStorage(messages=[
        msg("u1", "user", "问题一"), msg("u2", "user", "问题二"),
    ])
    official = RecordingOfficialClient(session_id="s-1", workspace_id="uwdraft_x")
    service = ChatEditService(
        account_id=ACCOUNT, db_path=tmp_path / "platform.db",
        storage=storage, official=official,
    )
    original = EditResendCommand(
        client_message_id="cm-reused", session_id="s-1", target_message_id="u1",
        payload=ChatSendPayload(text="相同内容", model_id="m-1"),
    )
    seed_partial_dispatch(tmp_path / "platform.db", original, status="accepted")

    with pytest.raises(ChatEditRejected):
        await service.edit_and_resend(original.model_copy(update={"target_message_id": "u2"}))

    assert storage.deleted == []
    assert not [r for r in official.requests if r["method"] == "POST" and r["path"] == "/chat/"]
```

```python
async def test_edit_run_lock_timeout_keeps_history_and_marks_unknown(
    tmp_path: Path,
) -> None:
    ensure_chat_schema(tmp_path / "platform.db")
    storage = RecordingStorage(messages=[msg("u1", "user", "旧问题")])
    official = RecordingOfficialClient(session_id="s-1", workspace_id="uwdraft_x")
    locks = RecordingOfficialLocks(acquired=False)
    service = ChatEditService(
        account_id=ACCOUNT, db_path=tmp_path / "platform.db",
        storage=storage, official=official, run_locks=locks,
    )

    result = await service.edit_and_resend(EditResendCommand(
        client_message_id="cm-lock-timeout", session_id="s-1", target_message_id="u1",
        payload=ChatSendPayload(text="改写", model_id="m-1"),
    ))

    assert result.status == "unknown"
    assert locks.ttls == [600]
    assert storage.deleted == []
    assert not [r for r in official.requests if r["method"] == "POST" and r["path"] == "/chat/"]
```

- [ ] **Step 2: 运行红测**

```bash
cd uwork-client/backend
uv run pytest tests/test_chat_edit.py -q
```

Expected: FAIL，编辑服务不存在。

- [ ] **Step 3: 实现锁、命令校验与截断**

```python
class ChatEditService:
    def __init__(
        self,
        account_id: str,
        db_path: Path,
        storage: StorageBase,
        official: OfficialSessionClient,
        locks: SessionEditLocks | None = None,
        run_locks: OfficialSessionLocks | None = None,
        bus: MessageBus | None = None,
    ) -> None: ...

    async def edit_and_resend(self, command: EditResendCommand) -> DispatchView: ...
    async def reconcile(self, client_message_id: str) -> DispatchView: ...
```

`chat_locks.py` 只提供单进程 `asyncio.Lock` 注册表；snapshot、history 与编辑共用 `SessionEditLocks.for_session(session_id)`。不把产品锁写成跨进程锁，也不使用云端 `execution_state` 代替本地互斥。

```python
class SessionEditLocks:
    def __init__(self) -> None:
        self._locks: dict[str, asyncio.Lock] = {}

    def for_session(self, session_id: str) -> asyncio.Lock:
        return self._locks.setdefault(session_id, asyncio.Lock())
```

`edit_and_resend` 在锁内依次执行，任一前置检查失败都在写 dispatch 前返回既有错误码：

1. 校验 account、session、目标消息及 payload；校验目标是当前账号可见的 user 消息。同 client_message_id 已存在时按完整 edit digest 比对，同 digest 返回既有状态，不同 digest 409，不得复用发送命令字段。
2. 通过官方 session service 检查空闲与 `/chat/queue` 空；非空闲返回 `SESSION_NOT_IDLE`，队列非空返回 `QUEUE_NOT_EMPTY`，均不得先截断历史。
3. 检查本地 dispatch：目标有 dispatching/unknown 的 edit_resend 时返回 `EDIT_IN_PROGRESS`，不启动第二次编辑。
4. 拒绝专家团/标准作业流程/消息渠道外部托管会话。
5. 获取官方 session run lock，TTL 600 秒并记录本地租约截止时间。超时前不删除任何历史；每次删除前检查尚未到达截止时间，锁未取得或已到期即停止并置 unknown，交由 reconcile 重新获取锁继续。
6. 分页读取完整官方历史，按消息 ID 找目标，记录 `target_created_at` 与它前面的 `anchor_message_id`；没有目标消息时返回 `MESSAGE_NOT_FOUND`。
7. 先写 prepared/edit_resend dispatch；digest 按共享契约绑定 session、operation、target/anchor/target_created_at 与 payload，再置 dispatching。写库失败不调用官方存储。
8. 获取 cutoff：`(target_created_at, target_message_id)`。按 created_at 降序、同时间 message_id 降序删除 cutoff 之后及目标本身；不得用列表下标作为删除边界。首条消息的 anchor 为 null，恢复时按 `created_at < target_created_at` 保留更早历史。
9. 每次官方删除后检查返回结果；任何失败保留 dispatching/unknown 与已写 anchor，不继续发新消息。

- [ ] **Step 4: 实现完整状态与派生数据清理**

截断成功后，在官方 session run lock 仍持有时：

1. 读取 session state，构造新的 `AgentState`，`session_id` 保持目标 session，其余 summary/context/reply_context/permission_context/tool_context/tasks_context/middle_context 全部使用默认空值；通过公开 `update_session_state` 写回。session/config 不是 `AgentState` 字段，不得借此扩展或保存业务配置。
2. 调官方 `MessageBus.log_trim(session_id, before_id=None)` 清空该 session replay log，`registry_drop(session_id)` 清 active reply registry；事件 checkpoint、cursor 与本地 active reply 投影同步删除。
3. 删除 cutoff 之后及目标消息的 `business_chat_attachment_ref`；只删引用，不删 `business_chat_attachment` 元数据或磁盘文件；本次显式复用的附件按新 client_message_id 重建引用。
4. 调官方 `/chat/` 发新消息，metadata 只带 `client_message_id`、`operation=edit_resend`、`target_message_id`（reply_id 由官方 REPLY_START 生成，不在请求中伪造），不得携带正文或路径；响应 queue item 写入 dispatch，状态置 accepted，并按 metadata.client_message_id+block_id 回填新引用的 source_message_id。
5. 任一步失败都不把状态伪装为 accepted；保留 dispatch 供恢复，向 renderer 返回可识别的失败/unknown。

`MessageBus` 清理只针对目标 session 的公开接口，不访问 replay 内部字典，不 monkeypatch 官方对象。

- [ ] **Step 5: 实现 reconcile**

`reconcile` 在同一个 session edit lock 内执行：

1. 读取本地 dispatching/unknown dispatch；没有则返回当前 accepted/prepared 状态。
2. 先查官方 `/chat/queue`，再查官方历史。若 queue 或历史已存在相同 `client_message_id` 的新消息，说明官方已接收：写回 queue/reply 标识并置 accepted，不再次调用 `/chat/`。
3. 若队列与历史都没有该消息，检查截断是否完成、AgentState 是否已清空、replay/checkpoint 是否已清；任一未完成则继续按 anchor/cutoff 幂等补齐，不提前重发。
4. 全部就绪且确认未接收后，才调用一次 `/chat/`；仍无法确认时保持 unknown，不无限重试、不自动发第二份。
5. 修改 `chat_snapshot.py`：snapshot/history 在取得同一 edit lock 后调用 `ChatEditService.reconcile`；成功返回稳定快照，失败返回 `editing+active_edit`，不返回部分历史。

- [ ] **Step 6: 运行编辑后端测试与相关内核测试**

```bash
cd uwork-client/backend
uv run pytest tests/test_chat_edit.py tests/test_chat_send.py tests/test_sentinel.py -q
uv run ruff check uwork_kernel/chat_edit.py uwork_kernel/chat_locks.py uwork_kernel/chat_store.py uwork_kernel/chat_router.py
uv run mypy
```

Expected: 编辑、发送、官方哨兵测试通过；类型与 lint 通过。

- [ ] **Step 7: 获得提交授权后提交后端**

```bash
git add uwork-client/backend/uwork_kernel/chat_edit.py uwork-client/backend/uwork_kernel/chat_locks.py uwork-client/backend/uwork_kernel/chat_store.py uwork-client/backend/uwork_kernel/chat_snapshot.py uwork-client/backend/uwork_kernel/chat_router.py uwork-client/backend/uwork_kernel/app.py uwork-client/backend/tests/test_chat_edit.py
git commit -m "feat: persist edit-resend truncation and recovery"
```

---

## 18. Task 16：编辑截断重发前端

**Files:**
- Modify: `uwork-client/frontend/src/main/chat.ts`
- Modify: `uwork-client/frontend/src/preload/index.ts`
- Modify: `uwork-client/frontend/src/renderer/src/api.ts`
- Modify: `uwork-client/frontend/src/renderer/src/pages/chat/ChatWorkspace.tsx`、`useActiveChat.ts`、`useChatStream.ts`、`MessageItem.tsx`
- Create: `uwork-client/frontend/src/renderer/src/pages/chat/__tests__/editResend.test.tsx`

**Interfaces:**
- Consumes: Task 10 的 IPC/SSE，Task 11 的单活动 Provider，Task 15 的编辑端点与 `ActiveEdit`。
- Produces: `chat.editAndResend(command)`；用户消息仅“复制、重新编辑”；编辑期间稳定旧视图与恢复态。

- [ ] **Step 1: 写前端红测**

```tsx
it("保留稳定旧视图，accepted 后才附着新回复", async () => {
  renderChatWithHistory([user("u1", "旧问题"), assistant("a1", "旧回答")]);
  await userEvent.click(screen.getByRole("button", { name: "重新编辑" }));
  await userEvent.clear(screen.getByRole("textbox", { name: "消息输入框" }));
  await userEvent.type(screen.getByRole("textbox", { name: "消息输入框" }), "新问题");
  await userEvent.click(screen.getByRole("button", { name: "重新发送" }));

  expect(screen.getByText("旧回答")).toBeInTheDocument();
  expect(screen.getByText("正在恢复编辑")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "发送" })).toBeDisabled();

  resolveEdit({ status: "accepted", client_message_id: "cm-new" });
  resolveSnapshot(snapshotWith("新问题"));
  await waitFor(() => expect(screen.queryByText("旧回答")).not.toBeInTheDocument());
  expect(screen.getByText("新问题")).toBeInTheDocument();
});
```

第二个用例断言 unknown 时仅显示“正在核对”，不截断旧消息、不自动再次调用 editAndResend；删除/发送/再次编辑入口均禁用。

- [ ] **Step 2: 运行红测**

```bash
cd uwork-client/frontend
pnpm test -- src/renderer/src/pages/chat/__tests__/editResend.test.tsx
```

Expected: FAIL，编辑交互与恢复态不存在。

- [ ] **Step 3: 接通独立编辑 IPC 与命令**

`main/chat.ts` 只新增 edit-and-resend handler，代理到内核独立端点；preload 暴露 `chat.editAndResend`，renderer API 使用共享 `EditResendCommand`。不扩展 `SendCommand`，不把 target/anchor 塞进普通 send。

- [ ] **Step 4: 实现编辑态与稳定视图**

1. 用户消息 Actions 仅“复制、重新编辑”；LLM 回复不渲染 Actions。复制失败只显示短暂错误提示，不改变消息内容。
2. 点重新编辑后关闭当前 relay、abort 传输，保留当前 store 与滚动位置；将目标文字和仍可用附件载入 Sender，进入 edit 模式，显示“重新发送将覆盖此消息之后的回复”。
3. 取消恢复原消息与旧视图，不调用后端。
4. 确认时生成新 `client_message_id`，调独立 editAndResend；请求期间不乐观截断 items，不关闭当前稳定视图。
5. `active_edit` 非空时显示“正在恢复编辑”，禁用发送、删除、再次编辑；snapshot/history 等待编辑锁，不渲染部分历史。
6. accepted 后请求 snapshot 并附着新回复；unknown 显示“正在核对”，保留旧视图，等待 snapshot/显式 reconcile，不自动重发。
7. 删除当前会话时先执行同一套 relay/abort/store/owner 清理，再导航 `/chat`，不依赖 reducer 删除事件。

- [ ] **Step 5: 运行前端验证**

```bash
cd uwork-client/frontend
pnpm test -- src/renderer/src/pages/chat/__tests__/editResend.test.tsx src/renderer/src/pages/chat/__tests__/reduce.test.ts
pnpm typecheck
```

Expected: 编辑、reducer 与类型检查通过；LLM 消息没有操作按钮。

- [ ] **Step 6: 获得提交授权后提交前端**

```bash
git add uwork-client/frontend/src/main/chat.ts uwork-client/frontend/src/preload/index.ts uwork-client/frontend/src/renderer/src/api.ts uwork-client/frontend/src/renderer/src/pages/chat
git commit -m "feat: add safe edit-and-resend chat interaction"
```

---

## 19. Task 17：任务与工作空间永久删除后端

**Files:**
- Create: `uwork-client/backend/uwork_kernel/spaces_delete.py`
- Modify: `uwork-client/backend/uwork_kernel/spaces_crud.py`、`spaces.py`、`spaces_router.py`、`app.py`、`memory_registry.py`
- Create: `uwork-client/backend/tests/test_spaces_delete.py`

**Interfaces:**
- Consumes: Task 2 的 `AuditWriter`、schema、attachment_ref；Task 4 的 outbox/恢复；Task 5 的删除资格投影；Task 15 的 edit lock。
- Produces:
  - `DELETE /v1/sessions/{session_id}` → 204
  - `DELETE /v1/spaces/{space_id}` body `{confirm:true}` → 204
  - `SessionDeleteService.delete_session(command: DeleteSessionCommand)`
  - `SpaceDeleteService.delete_space(command: DeleteSpaceCommand)`

- [ ] **Step 1: 写后端红测**

```python
def local_rows_remaining(db_path: Path, session_id: str) -> int:
    with sqlite3.connect(db_path) as conn:
        return conn.execute(
            "SELECT COUNT(*) FROM business_space_session WHERE session_id = ?",
            (session_id,),
        ).fetchone()[0]


def space_exists(db_path: Path, space_id: str) -> bool:
    with sqlite3.connect(db_path) as conn:
        return conn.execute(
            "SELECT 1 FROM business_space WHERE id = ?", (space_id,),
        ).fetchone() is not None


def seed_space(
    db_path: Path,
    space_id: str,
    session_ids: list[str],
    *,
    kind: str = "normal",
    owner_type: str = "account",
) -> None:
    with sqlite3.connect(db_path) as conn:
        conn.execute(
            "INSERT INTO business_space "
            "(id, owner_type, owner_id, name, kind, default_session_id, status, "
            " cloud_version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, "
            " 'active', ?, '2026-11-29T00:00:00Z', '2026-11-29T00:00:00Z')",
            (
                space_id, owner_type, ACCOUNT, space_id, kind,
                session_ids[0] if kind == "default" and session_ids else None,
                1 if owner_type == "organization" else None,
            ),
        )
        for session_id in session_ids:
            conn.execute(
                "INSERT INTO business_space_session "
                "(session_id, space_id, execution_root, device_id, created_at) "
                "VALUES (?, ?, ?, 'device-1', '2026-11-29T00:00:00Z')",
                (session_id, space_id, f"/official/{session_id}"),
            )


def remaining_session_ids(db_path: Path, space_id: str) -> list[str]:
    with sqlite3.connect(db_path) as conn:
        return [row[0] for row in conn.execute(
            "SELECT session_id FROM business_space_session WHERE space_id = ? "
            "ORDER BY session_id", (space_id,),
        )]


def outbox_statuses(db_path: Path, reply_prefix: str) -> list[str]:
    with sqlite3.connect(db_path) as conn:
        return [row[0] for row in conn.execute(
            "SELECT status FROM business_settle_outbox WHERE reply_id LIKE ? "
            "ORDER BY reply_id", (f"{reply_prefix}%",),
        )]


async def test_delete_session_cleans_local_rows_but_keeps_disk_files(tmp_path: Path) -> None:
    user_file = tmp_path / "brief.md"
    user_file.write_text("保留", encoding="utf-8")
    ensure_chat_schema(tmp_path / "platform.db")
    seed_space(tmp_path / "platform.db", "sp-1", ["s-1"], kind="default")
    seed_settle_outbox(
        tmp_path / "platform.db", reply_prefix="s-1:",
        statuses=["pending", "sent", "acked", "dead"],
    )
    service = SessionDeleteService(
        account_id=ACCOUNT, db_path=tmp_path / "platform.db",
        official=RecordingOfficialClient(session_id="s-1", queue_item_id="q", workspace_id="w"),
        attachments=RecordingAttachmentCleanup(), audit=AuditWriter(),
        memory=RecordingMemoryCleanup(),
    )

    await service.delete_session(DeleteSessionCommand(session_id="s-1", agent_id="a-1"))

    assert user_file.exists()
    assert service.official.deleted == [("a-1", "s-1")]
    assert service.attachments.cleaned == [("session", "s-1")]
    assert outbox_statuses(tmp_path / "platform.db", "s-1:") == ["pending", "sent", "acked", "dead"]
    await service.delete_session(DeleteSessionCommand(session_id="s-1", agent_id="a-1"))
    assert local_rows_remaining(tmp_path / "platform.db", "s-1") == 0
```

```python
async def test_delete_space_preflights_all_sessions_before_any_delete(tmp_path: Path) -> None:
    ensure_chat_schema(tmp_path / "platform.db")
    seed_space(tmp_path / "platform.db", "sp-1", ["s-1", "s-busy"])
    official = RecordingOfficialClient(session_id="s-1", queue_item_id="q", workspace_id="w")
    service = SpaceDeleteService(
        account_id=ACCOUNT, db_path=tmp_path / "platform.db",
        official=official, sessions=RecordingDeleteGuard(blocked={"s-busy"}),
    )

    with pytest.raises(SpaceDeleteBlocked):
        await service.delete_space(DeleteSpaceCommand(space_id="sp-1", confirm=True))

    assert official.deleted == []
```

```python
async def test_missing_official_session_is_already_deleted(tmp_path: Path) -> None:
    ensure_chat_schema(tmp_path / "platform.db")
    seed_space(tmp_path / "platform.db", "sp-1", ["gone"])
    official = RecordingOfficialClient(missing=True)
    service = SessionDeleteService(
        account_id=ACCOUNT, db_path=tmp_path / "platform.db",
        official=official, attachments=RecordingAttachmentCleanup(), audit=AuditWriter(),
    )

    await service.delete_session(DeleteSessionCommand(session_id="gone", agent_id="a-1"))

    assert local_rows_remaining(tmp_path / "platform.db", "gone") == 0
    assert official.delete_attempts == 1
```

```python
async def test_delete_5xx_then_missing_is_already_deleted(tmp_path: Path) -> None:
    ensure_chat_schema(tmp_path / "platform.db")
    seed_space(tmp_path / "platform.db", "sp-1", ["s-1"])
    official = RecordingOfficialClient(delete_status=503, missing_after_delete=True)
    service = SessionDeleteService(
        account_id=ACCOUNT, db_path=tmp_path / "platform.db",
        official=official, attachments=RecordingAttachmentCleanup(), audit=AuditWriter(),
    )

    await service.delete_session(DeleteSessionCommand(session_id="s-1", agent_id="a-1"))

    assert local_rows_remaining(tmp_path / "platform.db", "s-1") == 0
    assert any(r["path"].startswith("/sessions/") for r in official.requests)
```

```python
async def test_external_managed_session_delete_is_rejected(tmp_path: Path) -> None:
    ensure_chat_schema(tmp_path / "platform.db")
    seed_space(tmp_path / "platform.db", "sp-1", ["s-team"])
    official = RecordingOfficialClient(management_kind="team")
    service = SessionDeleteService(
        account_id=ACCOUNT, db_path=tmp_path / "platform.db",
        official=official, attachments=RecordingAttachmentCleanup(), audit=AuditWriter(),
    )

    with pytest.raises(SessionDeleteBlocked):
        await service.delete_session(DeleteSessionCommand(session_id="s-team", agent_id="a-1"))

    assert official.deleted == []
```

```python
async def test_space_delete_failure_keeps_rows_for_retry(tmp_path: Path) -> None:
    ensure_chat_schema(tmp_path / "platform.db")
    seed_space(tmp_path / "platform.db", "sp-1", ["s-1", "s-2"])
    official = RecordingOfficialClient(fail_once_session="s-2")
    service = SpaceDeleteService(
        account_id=ACCOUNT, db_path=tmp_path / "platform.db", official=official,
    )

    with pytest.raises(OfficialDeleteUnavailable):
        await service.delete_space(DeleteSpaceCommand(space_id="sp-1", confirm=True))
    assert space_exists(tmp_path / "platform.db", "sp-1")
    assert remaining_session_ids(tmp_path / "platform.db", "sp-1") == ["s-2"]
    await service.delete_space(DeleteSpaceCommand(space_id="sp-1", confirm=True))
    assert not space_exists(tmp_path / "platform.db", "sp-1")
```

```python
async def test_local_cleanup_failure_keeps_rows_for_retry(tmp_path: Path) -> None:
    ensure_chat_schema(tmp_path / "platform.db")
    seed_space(tmp_path / "platform.db", "sp-1", ["s-1"])
    service = SessionDeleteService(
        account_id=ACCOUNT, db_path=tmp_path / "platform.db",
        official=RecordingOfficialClient(session_id="s-1", workspace_id="w"),
        attachments=RecordingAttachmentCleanup(fail_first=True), audit=AuditWriter(),
    )

    with pytest.raises(LocalCleanupError):
        await service.delete_session(DeleteSessionCommand(session_id="s-1", agent_id="a-1"))
    assert local_rows_remaining(tmp_path / "platform.db", "s-1") > 0

    retry = SessionDeleteService(
        account_id=ACCOUNT, db_path=tmp_path / "platform.db",
        official=RecordingOfficialClient(missing=True),
        attachments=RecordingAttachmentCleanup(), audit=AuditWriter(),
    )
    await retry.delete_session(DeleteSessionCommand(session_id="s-1", agent_id="a-1"))
    assert local_rows_remaining(tmp_path / "platform.db", "s-1") == 0
```

```python
async def test_memory_cleanup_failure_is_audited_without_deleting_user_file(
    tmp_path: Path,
) -> None:
    user_file = tmp_path / "keep.md"
    user_file.write_text("保留", encoding="utf-8")
    ensure_chat_schema(tmp_path / "platform.db")
    seed_space(tmp_path / "platform.db", "sp-1", ["s-1"])
    audit = RecordingAudit()
    service = SpaceDeleteService(
        account_id=ACCOUNT, db_path=tmp_path / "platform.db",
        official=RecordingOfficialClient(session_id="s-1", workspace_id="w"),
        memory=RecordingMemoryCleanup(fail=True), audit=audit,
    )

    with pytest.raises(MemoryCleanupError):
        await service.delete_space(DeleteSpaceCommand(space_id="sp-1", confirm=True))

    assert user_file.exists()
    assert space_exists(tmp_path / "platform.db", "sp-1")
    assert audit.has_warning("space.deleted", "memory_cleanup")
```

`seed_settle_outbox(db_path, reply_prefix, statuses)` 是测试 helper：按状态各插一行 `business_settle_outbox`，`reply_id=f"{reply_prefix}{status}"`，其余列使用最小合法值；`outbox_statuses` 只按该前缀查询，不通过业务清理接口删除。

- [ ] **Step 2: 运行红测**

```bash
cd uwork-client/backend
uv run pytest tests/test_spaces_delete.py -q
```

Expected: FAIL，删除服务不存在。

- [ ] **Step 3: 实现删除资格与本地清理原语**

```python
class SessionDeleteService:
    def __init__(
        self, account_id: str, db_path: Path, official: OfficialSessionClient,
        attachments: AttachmentCleanup, audit: AuditWriter,
        memory: MemoryCleanup | None = None,
    ) -> None: ...


class SpaceDeleteService:
    def __init__(
        self, account_id: str, db_path: Path, official: OfficialSessionClient,
        attachments: AttachmentCleanup | None = None,
        audit: AuditWriter | None = None,
        memory: MemoryCleanup | None = None,
        sessions: DeleteGuard | None = None,
    ) -> None: ...
```

1. `spaces_delete.py` 实现 `DeleteSessionCommand/DeleteSpaceCommand`、`SessionDeleteBlocked/SpaceDeleteBlocked`、本地删除原语；拒绝原因统一映射为 `in_flight`、`editing`、`settling`，消息不暴露内部路径。
2. 删除前解析官方 session 与 agent；官方状态必须 idle，`/chat/queue` 必须空，本地无 dispatching/unknown dispatch、无非终态 pending、无 dispatching/unknown edit_resend。billable 轮云端必须 closed；nonbillable/admission_rejected 放行。云端查询失败不删除。
3. 专家团/标准作业流程/消息渠道外部托管会话返回 `MANAGED_SESSION_DELETE_FORBIDDEN`，不调用官方 delete，避免递归删除不可见成员会话。
4. 本地单会话清理在一个 SQLite 事务中删除 `business_space_session`、`business_chat_attachment_ref`、grant、preview 授权、dispatch、terminal pending；保留 settle outbox 的全部 pending/sent/acked/dead 状态、账本与审计。
5. 删除已归档项走同一端点；30 天回收站不再作为产品生命周期。

- [ ] **Step 4: 实现任务删除与默认空间级联**

1. 调官方 `SessionService.delete_session(agent_id, session_id)`。官方返回不存在，或官方 5xx 后复查仍不存在，都按 already_deleted 继续本地清理；其他失败保留本地行并返回可重试错误。
2. 官方成功后，若所属空间是该会话的专属默认空间、仍未转普通且无其他会话，先调 `MemoryRegistry.close_space(space_id)`；失败保留会话/空间行，不进入本地删除。
3. 执行本地会话清理；重复删除仍返回 204。
4. 对上述默认空间，在本地会话清理后清记忆目录；成功后才删除空间文件夹绑定与空间行。已转换为普通空间或组织空间的任务不触发空间删除；目录清理失败保留空间行供重试。
5. `close_space` 必须实际关闭该空间持有的记忆实例，不把普通对话未释放的 acquire refcount 当作唯一判据；记忆目录清理失败写 warning 元数据审计，不回滚已完成的会话平台数据删除，不删除用户磁盘文件。

- [ ] **Step 5: 实现空间删除与可重试清理**

1. `confirm=true` 必填；组织归属空间只允许归档，永久删除端点拒绝。
2. 全量读取空间任务数与会话，解析 agent_id 并逐项预检；任一在途、编辑中或未结清则整体拒绝且零删除。任务数返回给前端确认弹窗使用。
3. 逐会话执行官方删除＋本地清理；某个会话失败时保留空间行、文件夹绑定和剩余会话本地行，已成功删除的会话不恢复，重试从剩余集合继续。
4. 全部会话完成后，关闭空间记忆实例并清记忆目录；成功后才在同一本地事务删除空间文件夹绑定和空间行。失败保留空间行、文件夹绑定和审计 warning，供重试。
5. 不调用 `Workspace.reset()`，不承诺删除共享 `data/` blob；官方 offload 的 best-effort warning 只写审计，不改变 204 成功语义；本地记忆清理失败则返回可重试错误。
6. 写 `session.deleted`/`space.deleted` 元数据审计；payload 只含标识、任务数、结果与 cleanup warning，不含正文、路径或凭据。

- [ ] **Step 6: 退役旧软删并运行后端验证**

删除 `spaces_crud.py` 的 30 天 `deleted_at/purge_after` 写入与定时清理路径；归档使用 `status='archived'`。Task 2 的迁移把旧墓碑转 archived 后，新代码不再读取这两个字段。

```bash
cd uwork-client/backend
uv run pytest tests/test_spaces_delete.py tests/test_spaces.py tests/test_local_schema.py tests/test_audit_writer.py -q
uv run ruff check uwork_kernel/spaces_delete.py uwork_kernel/spaces_crud.py uwork_kernel/spaces_router.py uwork_kernel/memory_registry.py
uv run mypy
```

Expected: 删除、归档、迁移、审计测试与静态检查通过。

- [ ] **Step 7: 获得提交授权后提交后端**

```bash
git add uwork-client/backend/uwork_kernel/spaces_delete.py uwork-client/backend/uwork_kernel/spaces_crud.py uwork-client/backend/uwork_kernel/spaces.py uwork-client/backend/uwork_kernel/spaces_router.py uwork-client/backend/uwork_kernel/memory_registry.py uwork-client/backend/uwork_kernel/app.py uwork-client/backend/tests/test_spaces_delete.py
git commit -m "feat: permanently delete sessions and workspaces safely"
```

---

## 20. Task 18：任务与工作空间永久删除前端

**Files:**
- Modify: `uwork-client/frontend/src/main/workspace.ts`、`src/preload/index.ts`、`src/renderer/src/api.ts`、`copy/errors.ts`
- Modify: `uwork-client/frontend/src/renderer/src/components/SessionTree.tsx`、`pages/settings/ArchivePage.tsx`、`pages/chat/ChatWorkspace.tsx`、`useActiveChat.ts`
- Create: `uwork-client/frontend/src/renderer/src/components/__tests__/SessionDelete.test.tsx`、`pages/settings/__tests__/ArchivePageDelete.test.tsx`

**Interfaces:**
- Consumes: Task 5 的 `delete_block_reason` 与空间任务数；Task 10 IPC；Task 17 的 204 删除端点。
- Produces: `workspace.deleteSession(sessionId)`、`workspace.deleteSpace(spaceId)`；侧栏与归档页删除入口；当前会话删除后的 store/owner 善后。

- [ ] **Step 1: 写前端红测**

```tsx
it("空间确认弹窗显示任务数且不要求输入名称", async () => {
  renderSessionTree(space({ space_id: "sp-1", name: "项目空间", session_count: 3 }));
  await userEvent.click(screen.getByRole("button", { name: "项目空间更多操作" }));
  await userEvent.click(screen.getByRole("menuitem", { name: "删除" }));

  expect(screen.getByText("将永久删除该空间及其中 3 个任务")).toBeInTheDocument();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "永久删除" })).toBeEnabled();
});
```

第二个用例覆盖当前任务删除成功后 relay 关闭、store 清空、owner 释放并回 `/chat`；第三个用例断言 `delete_block_reason` 非空时入口禁用并显示对应原因。

- [ ] **Step 2: 运行红测**

```bash
cd uwork-client/frontend
pnpm test -- src/renderer/src/components/__tests__/SessionDelete.test.tsx src/renderer/src/pages/settings/__tests__/ArchivePageDelete.test.tsx
```

Expected: FAIL，删除入口或确认弹窗不存在。

- [ ] **Step 3: 接通删除 IPC**

main 只代理 `DELETE /v1/sessions/{session_id}` 与 `DELETE /v1/spaces/{space_id}`；preload/renderer API 暴露两个方法。成功按 204 处理，不构造前端 `DeleteResult`，cleanup warning 不向 renderer 返回内部明细。

- [ ] **Step 4: 实现侧栏与归档页入口**

1. SessionTree 任务和空间菜单增加红色“删除”，排在“归档”后；组织空间不显示永久删除。
2. 使用 Task 5 的本地 `delete_block_reason` 禁用入口并显示“会话进行中”“正在编辑”“正在结算”；最终裁决仍在删除端点，前端投影不替代云端结算校验。
3. ArchivePage 已归档项增加“永久删除”；普通未归档项仍只显示归档。
4. 统一使用普通危险确认 Modal，不输入空间/任务名称；空间弹窗显示任务数、记忆目录会清理、用户磁盘文件不会删除。
5. 删除当前任务时，ChatWorkspace 关闭 relay、abort 传输、清 store、释放 draft/session owner，再导航 `/chat`。
6. 删除草稿所在空间时清草稿 owner 与附件；删除非当前项时刷新侧栏、归档页与空间列表。

- [ ] **Step 5: 运行前端验证**

```bash
cd uwork-client/frontend
pnpm test -- src/renderer/src/components/__tests__/SessionDelete.test.tsx src/renderer/src/pages/settings/__tests__/ArchivePageDelete.test.tsx src/renderer/src/pages/chat/__tests__/editResend.test.tsx
pnpm typecheck
```

Expected: 删除、归档、当前会话善后与编辑交互测试通过。

- [ ] **Step 6: 获得提交授权后提交前端**

```bash
git add uwork-client/frontend/src/main/workspace.ts uwork-client/frontend/src/preload/index.ts uwork-client/frontend/src/renderer/src/api.ts uwork-client/frontend/src/renderer/src/copy/errors.ts uwork-client/frontend/src/renderer/src/components/SessionTree.tsx uwork-client/frontend/src/renderer/src/pages/settings/ArchivePage.tsx uwork-client/frontend/src/renderer/src/pages/chat/ChatWorkspace.tsx uwork-client/frontend/src/renderer/src/pages/chat/useActiveChat.ts uwork-client/frontend/src/renderer/src/components/__tests__/SessionDelete.test.tsx uwork-client/frontend/src/renderer/src/pages/settings/__tests__/ArchivePageDelete.test.tsx
git commit -m "feat: add permanent delete entries and chat cleanup"
```

---

## 21. Task 19：旧测试迁移、旧机制清零与全量静态门

**Files:**
- Modify: 所有仍引用旧 `/round`、round_registry、旧 pending 列、旧 precheck body、旧 IPC 的活跃测试与夹具。
- Verify absent: `docs/plans/workspace-session-permanent-delete-2026-11.md`（裁定与任务已并入本计划）。
- Delete: `main/draft-session.ts`、`main/__tests__/draft-session.test.ts`、`chat/useDraftSend.ts`、`chat/__tests__/useDraftSend.test.ts`、`renderer/src/useChatDraft.ts`。
- Modify: `docs/design/software-design.md`、`client-ui.md`、`client.md`。

**Interfaces:**
- Consumes: T1～T18。
- Produces: 旧机制零实现命中、活跃测试全部迁移。

- [ ] **Step 1: 更新后端旧测试**

至少修改：
- `test_interrupt.py`：run_state/local_version/coordinator。
- `test_e2e_l1b.py`、`test_e2e_l5_client.py`、`test_custom_models.py`：单次 send。
- `test_billing_free_round.py`、`test_runtime_auth.py`、`test_db_compat.py`：新云端客户端/schema。
- 全仓检索 `/v1/chat/{session_id}/round`、`round_registry`、`billed_msg_ids`、旧 `status='pending'`，逐项归零。

- [ ] **Step 2: 更新前端旧测试**

至少修改：
- `chat-send.test.ts`、`chat-custom-model.test.ts`、`chat-stream.test.ts`。
- `Chat.test.tsx`、`ChatPage.test.tsx`、`chatEventBoundary.test.ts`、`ChatView.test.tsx`、`reduce.test.ts`、`fromHistory.test.ts`。
- `ChatComposer.test.tsx` 增附件/模型新 props。
- 删除 DraftSessionRegistry/useDraftSend/useChatDraft 及测试。

- [ ] **Step 3: 更新云端旧测试**

- `GatewayProvision.precheck` 与所有调用方补 session_id。
- 所有 close 调用补 stop_reason。
- 更新 RoundIT 旧“closing 占容量”断言为“terminal/closing 不占执行容量，但财务未 closed”。
- 运行全量 IT，不只看 RoundIT。

- [ ] **Step 4: 旧机制清零检索**

```bash
make guardrails
make client-check
make kernel-test
make kernel-lint
make cloud-test
```

实现代码零命中：
- `kr`、`RoundRegistry`、`ChatEntryBillingGate`、`/v1/chat/{session_id}/round`。
- `sync_state`、`business_permission_decision`、`execution_outbox`、`RoundWatchService`、`chat:roundStatus`。
- `large_file_warned`、固定 1GB 警告、文本前缀附件解析。
- main `/chat/` 直调、main 云端计费直调、main `platform.db` 直读、main 官方历史/status/会话列表直读。
- renderer `electron` 导入、绝对路径/凭据/raw 工具输入/结果/stack。
- 全局无范围 drop/paste、OCR 空 action、prepare/dispatch 两阶段 API、旧 `{agent_id,config}` 模型切换输入、`chat:modelConfig`。
- `DELETE /v1/chat/{session_id}` 重复端点、旧永久删除计划链接、30 天回收站产品生命周期。
- 聊天窗口“消耗明细”链接、LLM 回复 Actions、用户消息缺少复制/编辑。

- [ ] **Step 5: 核验被取代的旧永久删除计划已删除**

确认 `docs/plans/workspace-session-permanent-delete-2026-11.md` 已不存在，且 D1～D11、端点、清理与验收全部映射到本计划；全仓检索不再存在指向该文件的链接。不得删除其他历史计划。

- [ ] **Step 6: 回写设计状态**

将四份设计文档状态从“候选/待实施”更新为“已实施并验收”，记录真实提交号与日期；删除旧口径，不叠加修订稿。

- [ ] **Step 7: 获得提交授权后提交**

```bash
git add docs/design/software-design.md docs/design/client-ui.md docs/design/client.md
git add uwork-client/backend/tests uwork-client/frontend/src/main/__tests__ uwork-client/frontend/src/renderer/src/pages/chat/__tests__ uwork-client/frontend/src/renderer/src/pages/__tests__ uwork-server/src/test/java/com/uwork/server/it
git commit -m "test: retire legacy chat contracts and verify gates"
```

---

## 22. Task 20：全链验收、浏览器矩阵与交付

**Files:**
- Create: `uwork-client/backend/tests/test_e2e_chat_redesign.py`
- Modify: `uwork-client/frontend/src/main/chat-smoke.ts`、`uwork-client/frontend/src/renderer/chat-smoke.tsx`
- Modify: `docs/design/chat-window-redesign-2026-11.md`

**Interfaces:**
- Consumes: T1～T19。
- Produces: 真实内核/云端/客户端证据与最终验收输入。

- [ ] **Step 1: 写全链红测**

`test_e2e_chat_redesign.py` 至少覆盖：
1. 草稿首轮：单次 send、确定性 session、绑定失败重试、owner 原子迁移、显式附件块 ID、REPLY_START 后 precheck 带 session_id。
2. 幂等：同 client_message_id 重放、不同 digest 冲突、accepted 后新 send、unknown reconcile 不重发。
3. HITL：多工具整包、重复 resume 持久判重、rules=[]、广播不等于 applied、awaiting_external_result。
4. 容量：awaiting 释放、resume 获取、崩溃残留租期到期、迟到 ack 不复活。
5. 封账/恢复：完成/打断/过期/停止/错误/admission_rejected/admission_unknown、启动恢复、outbox、closing→closed。
6. 附件：50 项含 selected/validating、stale、hard deny、add ask、preview/system open、preview_network URL/SSRF、grant 重放、文件替换、cleanup 不删源文件、read_attachment 范围/上限。
7. 轮读/账本：observed/accrued/settled/platform-covered/balance/quota/precision/version_source/next_poll、组织成员/管理员/跨账号。
8. 安全：官方历史保留原始工具状态；main 投影零路径/原始工具输入/结果/stack。
9. 编辑重发：目标/后续截断、首条恢复、queue 非空拒绝、queue/history 判重、完整 AgentState 重置、replay/cursor 清理、snapshot 屏障、新 reply 计费、旧账本/outbox 保留、删除/state/send 中间崩溃 reconcile 不重发。
10. 永久删除：任务/空间级联、默认空间、组织空间拒绝、专家团/标准作业流程/消息渠道拒绝、在途/未结清拒绝、官方 missing/5xx 后复查、本地清理失败重试、记忆 warning、全部 outbox 状态保留、磁盘文件保留、审计。

- [ ] **Step 2: 运行真实全链测试**

```bash
cd uwork-client/backend
uv run pytest tests/test_e2e_chat_redesign.py tests/test_e2e_foundation.py -q
cd uwork-server
mvn -am -q -Dtest='RoundIT,LedgerIT,GuardIT,ConcurrencyIT,BillingAcceptanceIT' -Dgroups=it -Dsurefire.exclude.it= -Dsurefire.failIfNoSpecifiedTests=false test
```

Expected: 真实退出码 0；surefire XML 用例数大于 0。

- [ ] **Step 3: 更新客户端冒烟**

`chat-smoke.ts/chat-smoke.tsx` 改为单次 send + snapshot/attach + 安全投影，不再 `/round`。

```bash
cd uwork-client/frontend
pnpm smoke:chat
```

Expected: `SMOKE_PASS chat`。

- [ ] **Step 4: BrowserAgent 验收矩阵**

- 新会话首条、草稿附件、session 切换、历史加载/失败/更早分页。
- 流式文本/思考/工具、代码/表格/链接、raw HTML、无尾光标。
- 权限允许/拒绝/打断、多工具、恢复中、waiting_admission、applied 证据、awaiting_external_result。
- 完成/打断/过期/积分/额度/权限撤销/领域错误/admission_rejected。
- open/closing/closed/mixed/error/nonbillable/syncing。
- 附件按钮、限定区拖拽/粘贴、目录提示、失效、被拒、超限、预览、系统打开、preview_network。
- 断线重连、发送 unknown/reconcile、切账号清空、旧 stream 丢弃、停止只 interrupt 一次。
- 模型切换不泄露 credential config。
- 用户消息复制/重新编辑、覆盖提示、取消、unknown 不提前截断；LLM 回复无操作按钮；无“消耗明细”链接。
- 思考/工具链运行中展开、终态默认折叠、手动展开安全摘要。
- 任务/空间删除入口、普通危险确认、在途/未结清置灰、删除当前任务回草稿、归档页永久删除。
- 浅色/深色、200%、键盘、焦点、live region、reduced-motion。

- [ ] **Step 5: 最终门**

```bash
make check
cd uwork-server && mvn -am -q -Dtest='*IT' -Dgroups=it -Dsurefire.exclude.it= -Dsurefire.failIfNoSpecifiedTests=false test
```

数据库重建不在默认命令中；如需重建另行授权。

- [ ] **Step 6: 回写最终设计状态**

记录真实提交号、验收日期、校准后的附件输出常量与 XCard 探针结果。

- [ ] **Step 7: 获得提交授权后提交**

```bash
git add uwork-client/backend/tests/test_e2e_chat_redesign.py uwork-client/frontend/src/main/chat-smoke.ts uwork-client/frontend/src/renderer/chat-smoke.tsx docs/design/chat-window-redesign-2026-11.md
git commit -m "test: verify end-to-end chat window redesign"
```

---

## 23. 规格覆盖矩阵

| 设计章节 | 实施任务 |
|---|---|
| §1 核心决策/明确删除 | T1、T4、T5、T10、T15、T16、T17、T18、T19 |
| §2 证据/根因 | T1、T3、T4、T10、T15、T16、T17 |
| §3 边界/所有权 | T5、T7、T10、T15、T16、T17、T18 |
| §4 产品端点 | T5、T6、T7、T15、T16、T17、T18 |
| §5 消息/块/安全事件 | T10、T11、T12、T15、T16 |
| §6 x-sdk/IPC/重连 | T10、T11、T12 |
| §7 本地契约 | T2、T4、T7、T15、T17 |
| §8 send/草稿/预检 | T4、T5 |
| §9 编辑截断重发 | T15、T16 |
| §10 HITL | T4、T6、T12 |
| §11 计费/容量/恢复 | T3、T4、T6 |
| §12 轮读/账本 | T3、T6、T12 |
| §13 附件 | T2、T7、T8、T9、T12、T15、T17 |
| §14 永久删除 | T17、T18、T19 |
| §15 XMarkdown | T13 |
| §16 XCard | T14 |
| §17 界面状态/消息操作 | T12、T16、T18、T20 |
| §18 键盘/主题/a11y | T13、T20 |
| §19 验收 | T19、T20 |
| §20 实施边界 | T1、T19 |
| §21 风险验证 | T4、T6、T7、T10、T14、T15、T16、T17、T18、T20 |

---

## 24. 34 项问题闭环矩阵

| # | 问题 | 设计闭环 | 计划闭环 |
|---|---|---|---|
| 1 | 安全投影破坏官方历史 | §1.5/§1.6/§5.4 | T10 只做 main 出口投影；T4 不丢官方事件 |
| 2 | execution_state 有写无读 | §11.2/§11.3 | T3 修改 GuardService/checkpoint/admission |
| 3 | HITL 依赖内存 replay | §1.8/§10.3 | T6 只读官方持久状态/结果 |
| 4 | resume 状态检查顺序 | §10.3 | T6 非 awaiting 时按持久证据返回 already_applied |
| 5 | 缺启动恢复 | §11.5 | T4 RoundRecoveryService |
| 6 | 草稿建会话失败映射丢失 | §7.1/§8.1 | T2 dispatch 持久 session/agent/bind；T5 确定性 workspace_id |
| 7 | renderer 草稿迁移缺失 | §6.2 | T11 ChatWorkspace/useActiveChat 内部迁移 |
| 8 | prepare 阻止后续发送 | §7.1/§8.1 | T5 单次 send，新 client_message_id 不受历史 accepted 影响 |
| 9 | prepare 响应丢失幂等 | §5.1/§8.1 | renderer 生成 UUID，T5 同 ID+digest 幂等 |
| 10 | unknown 无核对 | §8.2 | T5 reconcile |
| 11 | main 快照越界/历史泄漏 | §3/§4/§5.4 | T5 内核 snapshot/history；T10 main 安全投影 |
| 12 | 附件来源块不可识别 | §5.1/§8.1 | T5 显式 attref_<attachment_id> |
| 13 | add grant/cleanup/audit 缺失 | §13.4/§13.6 | T7 完整 grant、audit、cleanup；T9 UI |
| 14 | preview_network 未绑 URL | §7.3/§13.4 | T7 target_url_hash、公网/重定向校验 |
| 15 | admission_rejected/终态映射缺失 | §8.3/§11.4 | T4 terminal_mapping 与优先终态 |
| 16 | precheck 终态轮处理不完整 | §11.2 | T3 先查已有批次并拒绝终态 |
| 17 | 断线/停止缺失 | §6.4 | T10/T11 重连、停止组合 |
| 18 | 模型切换回归 | §4 | T5 model_config + PATCH model；T12 UI |
| 19 | 既有 CUSTOM 丢失 | §5.4 | T10 白名单；T12 reducer 保留 |
| 20 | 前端旧代码/测试残留 | §1/§20 | T10/T12/T19 删除与迁移 |
| 21 | 后端/云端旧测试残留 | §20 | T3/T5/T6/T19 全量迁移 |
| 22 | XProvider 主题/locale 错误 | §15 | T13 单 XProvider + theme + X zhCN |
| 23 | 类型/版本轴矛盾 | §5.2/§7.2/§11.1 | §2.3 补 error/version_source；Long；local_version |
| 24 | renderer 文件正文冲突 | §13.6 | 明确聊天事件禁止、preview sandbox 例外 |
| 25 | OCR/1MiB 未定义 | §13.5 | T1 校准门；T8 移除 OCR action |
| 26 | 未登记契约扩张/过度设计 | §1/§4 | 取消两阶段 send/内核安全投影；ASGITransport 仅非流式官方路由 |
| 27 | 红测示例不可执行 | — | T4/T5/T7/T8/T11/T15/T16/T17 修正 fixture、schema、cloud、变量与路径 |
| 28 | drop/paste 范围过大 | §13.1 | T9 限定数据属性；clearOwner |
| 29 | awaiting_external_result 缺失 | §10.1/§17 | §2.3 lifecycle + T12 UI |
| 30 | 50 项可绕过 | §13.2 | selected/validating 计入活跃数 |
| 31 | x-sdk 占位归并不完整 | §6.1 | T11 requestPlaceholder + dispatch_started |
| 32 | envelope 与 reducer 形状不一致 | §5.1/§6.3 | §2.3 StreamEnvelope + applyStreamEnvelope |
| 33 | 文档自检不一致 | §1/§5/§15/§17 | 本计划覆盖矩阵与 T19 文档回写 |
| 34 | 验收判据不可测量 | §12.3/§13.5/§16 | T1 校准、T3 RoundLedgerView、T14 性能阈值 |

### 新增裁定与 UI 改动闭环

| 项 | 设计闭环 | 计划闭环 |
|---|---|---|
| D1 回收站作废 | §14.1 | T1 契约回写；T17 删除软删生命周期 |
| D2 空间级联删除 | §14.1/§14.4 | T17/T18 |
| D3 默认空间随任务删除 | §14.1/§14.3 | T17 |
| D4 组织空间只归档 | §14.1/§14.2 | T17/T18 |
| D5 在途拒绝删除 | §14.2 | T17/T18 |
| D6 未结清拒绝删除 | §14.2 | T17/T18 |
| D7 侧栏＋归档页入口 | §14.6 | T18 |
| D8 统一普通确认 | §14.6 | T18 |
| D9 同批交付 | §1/§20 | T15～T18 并入主计划 |
| D10 端侧审计 | §14.3/§14.4 | T2 AuditWriter；T17 写入 |
| D11 合并一份主计划 | §20 | T19 核验旧永久删除计划已删除 |
| 聊天窗口无“消耗明细”链接 | §12.2/§17 | T12 |
| LLM 回复无操作按钮 | §17 | T12/T16 |
| 用户消息复制/重新编辑 | §9/§17 | T15/T16 |
| 思考/工具链终态默认折叠 | §5.3 | T12 |

---

## 25. 25 项问题闭环矩阵

| # | 问题 | 设计闭环 | 计划闭环 |
|---|---|---|---|
| 1 | 编辑截断非原子，快照读中间态 | §1.15/§4/§9：产品 edit lock 串行 snapshot/history，编辑期间稳定旧视图 | T5 共用 edit lock；T15 编排；T16 恢复态 |
| 2 | 60 秒锁无续期 | §9：官方 run lock TTL 600 秒，超时置 unknown，不继续删除/发送 | T15 锁超时边界与 reconcile |
| 3 | 首条消息崩溃无法恢复 | §7.1/§9：dispatch 保存 target_created_at，anchor 可空 | T2 列；T15 首条恢复测试 |
| 4 | reconcile 未查 queue 会重复发送 | §9：先 queue 后 history，再决定是否重发 | T15 queue 判重测试 |
| 5 | 旧队列项在截断后继续执行 | §9：编辑前要求官方 queue 为空 | T5 暴露 queue；T15 前置检查 |
| 6 | replay/cursor 重放旧分支 | §2/§9：log_trim、registry_drop、checkpoint/cursor 失效 | T15 派生数据清理 |
| 7 | AgentState 截断不完整 | §9：summary/context/reply/permission/tool/task/middle 全量重置 | T15 新 AgentState 写回 |
| 8 | 附件单来源无法支持截断 | §7.3：attachment 元数据与 message/block 引用分离 | T2/T7 引用表；T15 引用清理/重建 |
| 9 | “接受后删除”与执行顺序矛盾 | §1.15/§9：官方先截断，renderer 在 accepted 前保留稳定旧视图 | T15 后端顺序；T16 不乐观截断 |
| 10 | 官方已删时预检 404 阻断重试 | §14：missing=already_deleted，继续本地清理 | T17 missing/5xx 后复查测试 |
| 11 | 官方清理失败无重试锚点 | §14：本地业务/记忆行保留到清理成功；官方 offload 为 best-effort，只记 warning，不新增 cleanup 表 | T17 部分失败保留空间/会话行并可重试 |
| 12 | MemoryRegistry refcount 不归零 | §14：删除前显式 close_space，不依赖 refcount | T17/T4 记忆关闭 |
| 13 | accepted 编辑历史永久阻止删除 | §7.1/§14：只有 dispatching/unknown 的 edit_resend 阻止删除 | T2/T5/T17 状态判定 |
| 14 | AuditWriter 依赖顺序错误 | §7/§14：审计写入器先于 grant/编辑/删除 | T2 创建 audit.py；T7/T15/T17 消费 |
| 15 | 侧栏置灰无数据契约 | §4/§14：本地 delete_block_reason 投影，端点最终裁决 | T5 sidebar；T18 入口 |
| 16 | 专家团级联留下孤儿本地行 | §14：拒绝专家团/标准作业流程/消息渠道外部托管会话删除 | T17 外部托管会话拒绝测试 |
| 17 | 30 天软删未退役 | §14：墓碑迁移 archived，删除 deleted_at/purge_after 路径 | T2 迁移；T17 清零 |
| 18 | settle outbox 删除范围不清 | §14：pending/sent/acked/dead 全部保留 | T17 清理原语与断言 |
| 19 | send/edit 命令重叠、digest 不足 | §7.1/§9：SendCommand 不含编辑字段，编辑 digest 绑定 target/anchor/time/payload | §2.1；T2/T5/T15 |
| 20 | snapshot 缺编辑恢复意图 | §4/§17：active_edit + 稳定快照 + 禁用操作 | T5 快照；T10/T12/T16 UI |
| 21 | 编辑测试替身不足以验证语义 | §9/§21：真实 Msg、AgentState、queue、404/5xx | §2.4；T15 用户目标/队列/首条测试 |
| 22 | 删除测试只覆盖 happy path | §14/§21：missing、5xx、team、部分失败、记忆 warning、outbox、重复删除 | T17 后端安全测试 |
| 23 | DeleteResult.cleanup 与 204 脱节 | §4/§14：端点 204，warning 仅进审计 | §2.1 删除 DeleteResult；T17/T18 |
| 24 | 编辑/删除任务粒度过大 | §20：后端、前端、旧测试迁移、总验收分开 | T15/T16、T17/T18、T19/T20 |
| 25 | AuditWriter 并发未定义 | §14：进程内全局串行且调用方处于同一 SQLite 写事务 | T2 threading.Lock 与跨账号并发测试 |

---

## 26. 计划自检

- [x] 规格覆盖：§23 每一行均有实施任务。
- [x] 34 项闭环：§24 每项有设计与计划落点；新增裁定与 UI 改动同表闭环。
- [x] 25 项闭环：§25 每项有明确设计处置与任务落点，不依赖新增并行机制。
- [x] 官方历史不被旁路：middleware 不做 renderer 投影，main 出口才投影。
- [x] 幂等闭环：renderer 生成 client_message_id，main 校验，单次 send，reconcile 不重发。
- [x] 恢复闭环：pending + RoundRecoveryService + settle outbox。
- [x] 版本轴：local_version 与 cloud state_version 分离。
- [x] 附件闭环：owner、显式块 ID、单次 grant、URL 绑定、cleanup、audit。
- [x] 旧机制清零：两阶段 send、replay 判重、RoundRegistry、RoundWatch、产品轮事件、1GB 警告均删除。
- [x] 测试闭环：旧后端/前端/云端测试在 T19 统一迁移，不只改新测试。
- [x] 编辑闭环：dispatch operation/target/target_created_at/anchor + 官方公开 storage/state/bus + queue 判重 + reconcile。
- [x] 删除闭环：官方 session delete + 本地关联/附件/记忆清理；全部 settle outbox、账本/审计与用户磁盘保留。
- [x] 任务粒度：编辑后端/前端、删除后端/前端、旧测试迁移、总验收分别独立验收。
- [x] UI 收敛：无消耗明细链接、LLM 回复无 Actions、用户消息复制/编辑、思考/工具链终态折叠。
- [x] 提交边界：commit 均以用户授权为前提；数据库重建不在默认命令中。
