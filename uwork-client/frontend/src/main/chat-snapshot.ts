/** 快照/历史安全投影（聊天窗口重设计 Task 10；设计 §5.4/§7.3）。

内核 snapshot/history 保持官方原始结构，本模块是它们进 renderer 前的唯一投影：
- 工具输入摘要为截断披露（目标值/正文类参数截断）；权限请求摘要维持脱敏口径；
  历史 tool_result 正文随块全文回传（零字节截断，界面行点击展开）；绝对路径不进附件字段；
- ASKING 工具 → permission pending 块；tool_call/tool_result 按 id 合并成 tool 块；
- 附件块以登记行为准（attref_<attachment_id> 块 ID 取 attachment_id，元数据取
  business_chat_attachment 白名单字段；引用行映射只作兜底）；
- 附件元数据只留安全字段（real_path/device_id/file_identity 不出 main）；
- 官方 status＋pending.run_state 合并映射 lifecycle；editing 视图不渲染部分历史；
- 历史错误不回落空数组（失败形状原样透传）。
*/

import { createHash } from "node:crypto";
import { parseContentParts, type ContentPart, type CapabilityReference, type MonitorRound } from "../shared/chat-capabilities";
import { safeChecklistItems, type ChecklistItem } from "../shared/chat-checklist";
import { projectMonitorRound, projectMonitorRounds, projectReference } from "./chat-monitor-projection";
import { safeAskAnswers } from "./ask-answers";
import {
  agentCreateInfoOf,
  teamToolActionOf,
  askQuestionsOf,
  maskedToolInputSummary,
  requestDigestOf,
  toolResultSummary,
  toolResultTextOf,
  toolRisk,
  toolScope,
  toolTitle,
  summarizeToolInput,
} from "./chat-event-projection";

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** renderer 安全块形状（Task 12 reducer 消费；ADR-022 消费方自持类型）。 */
export interface SafeBlock {
  type: "text" | "thinking" | "tool" | "permission" | "attachment" | "ask" | "capability";
  id: string;
  [key: string]: unknown;
}

export interface SafeMessage {
  message_id: string;
  role: string;
  blocks: SafeBlock[];
  client_message_id?: string;
  content_parts?: ContentPart[];
  capability_references?: CapabilityReference[];
  lifecycle?: string;
  /** 官方消息时间（操作行时间戳展示用）。 */
  created_at?: string;
  /** 官方消息终态原因（error/interrupted/exceed_max_iters）：renderer 据此显示终态弱化文字。 */
  finished_reason?: string;
}

export interface BranchOrigin {
  source_session_id: string;
  source_agent_id: string;
  source_message_id: string;
  source_title: string;
}

export interface SafeSnapshot {
  session_id: string;
  agent_id: string;
  editing: boolean;
  active_edit: Record<string, unknown> | null;
  event_cursor?: unknown;
  /** 分支来源回链（§8.14.1；仅分支会话携带，非分支缺省）。 */
  branch_origin?: BranchOrigin;
  /** 进行中轮起点游标（内核 §8.17.2；无进行中轮为 null）。 */
  round_start_cursor?: unknown;
  /** 主进程记录的最后已知事件游标（本次快照写入前值，§11.17.5）。 */
  last_known_cursor?: unknown;
  /** 该会话最近一轮（含终态，§8.17.1）；终态耗时/停止原因唯一快照来源。 */
  latest_round?: unknown;
  model_id?: string | null;
  /** 当前标题（临时/自动/手动；§8.17.5）；侧栏与顶栏同源。 */
  title?: string | null;
  title_source?: string | null;
  /** 官方会话权限档回显（2026-12-01 整改轮）：值域三档；官方缺形时 null。 */
  permission_mode?: string | null;
  reply_id?: string | null;
  lifecycle: string;
  status?: unknown;
  current_round?: unknown;
  rounds?: MonitorRound[];
  messages?: SafeMessage[];
  attachments?: Array<Record<string, unknown>>;
  attachment_refs?: Array<Record<string, unknown>>;
  /** 官方执行清单安全子集（§8.18；缺失为空数组）。 */
  checklist?: ChecklistItem[];
  [key: string]: unknown;
}

/** 附件安全元数据白名单（§7.3：real_path/device_id/file_identity 不出 main）。 */
const ATTACHMENT_SAFE_FIELDS = [
  "attachment_id", "name", "size", "mime", "status", "added_at", "availability", "preview_kind",
  "registration_origin", "entry_kind",
] as const;

function safeAttachment(record: unknown): Record<string, unknown> | null {
  if (typeof record !== "object" || record === null) return null;
  const source = record as Record<string, unknown>;
  const safe: Record<string, unknown> = {};
  for (const field of ATTACHMENT_SAFE_FIELDS) {
    if (source[field] !== undefined && source[field] !== null) safe[field] = source[field];
  }
  return typeof safe.attachment_id === "string" ? safe : null;
}

function safeActiveEdit(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null) return null;
  const source = value as Record<string, unknown>;
  const safe: Record<string, unknown> = {};
  for (const key of ["client_message_id", "target_message_id", "status"] as const) {
    if (typeof source[key] === "string") safe[key] = source[key];
  }
  return safe;
}

/** 分支来源白名单投影：只放行四个字符串字段，其余字段不外发。 */
export function safeBranchOrigin(value: unknown): BranchOrigin | null {
  if (typeof value !== "object" || value === null) return null;
  const source = value as Record<string, unknown>;
  const fields = ["source_session_id", "source_agent_id", "source_message_id", "source_title"] as const;
  if (!fields.every((key) => typeof source[key] === "string")) return null;
  return {
    source_session_id: source.source_session_id as string,
    source_agent_id: source.source_agent_id as string,
    source_message_id: source.source_message_id as string,
    source_title: source.source_title as string,
  };
}

/** 官方 status＋pending.run_state 合并映射 lifecycle（设计 §5.2）。 */
function lifecycleOf(status: unknown, currentRound: unknown): string {
  if (typeof currentRound === "object" && currentRound !== null) {
    const state = (currentRound as Record<string, unknown>).state;
    if (state === "waiting_admission" || state === "admission_rejected") return state;
    if (state === "syncing") return "running";
  }
  if (status === "awaiting_permission") return "awaiting_permission";
  if (status === "awaiting_external_result") return "awaiting_external_result";
  if (status === "running") return "running";
  return "completed";
}

function textBlock(block: Record<string, unknown>): SafeBlock {
  return {
    type: "text",
    id: typeof block.id === "string" ? block.id : "",
    markdown: typeof block.text === "string" ? block.text : "",
    stream_state: "done",
  };
}

function thinkingBlock(block: Record<string, unknown>): SafeBlock {
  return {
    type: "thinking",
    id: typeof block.id === "string" ? block.id : "",
    text: typeof block.thinking === "string" ? block.thinking : "",
    stream_state: "done",
  };
}

function permissionBlock(call: Record<string, unknown>, replyId: string): SafeBlock {
  const input = typeof call.input === "string" ? call.input : "";
  const name = typeof call.name === "string" ? call.name : "";
  const digest = requestDigestOf(input);
  return {
    type: "permission",
    id: typeof call.id === "string" ? call.id : "",
    tool_call_id: call.id,
    permission_request_id: sha256Hex(`${replyId}${String(call.id ?? "")}${digest}`),
    title: toolTitle(name),
    // 红线：权限卡摘要维持脱敏（执行链摘要才走截断披露）
    summary: maskedToolInputSummary(name, input),
    risk: toolRisk(name),
    scope: toolScope(name),
    request_digest: digest,
    state: "pending",
  };
}

/** AskUser parked/已答块（五轮反馈）：questions 白名单；已答凭终态 tool_result 收口。 */
function askBlockOf(
  call: Record<string, unknown>,
  result: Record<string, unknown> | null,
): SafeBlock {
  const id = typeof call.id === "string" ? call.id : "";
  const questions = askQuestionsOf(typeof call.input === "string" ? call.input : "");
  const resultState = result !== null && typeof result.state === "string"
    ? result.state : "";
  const state = resultState === "success" ? "answered"
    : ["error", "denied", "interrupted"].includes(resultState) ? resultState
      : "pending";
  const block: SafeBlock = {
    type: "ask",
    id,
    tool_call_id: id,
    questions: questions ?? [],
    state,
  };
  if (result !== null) {
    const text = toolResultTextOf(result.output);
    if (text !== "") block.result_text = text;
    const answers = safeAskAnswers(result.metadata);
    if (answers !== null) block.answers = answers;
  }
  return block;
}

/** 附件块 ID 前缀：attref_<attachment_id>（内核消息投影契约）。 */
const ATTACHMENT_BLOCK_PREFIX = "attref_";

/** 附件引用块 → 安全附件块（以登记行为准：元数据取 business_chat_attachment 白名单字段）。
 *  块 ID 自带 attachment_id，引用行映射只作兜底——引用行缺失时登记行仍在即照常
 *  投影；登记行缺失＝无登记依据，不投影空壳附件块。 */
function attachmentBlockOf(
  id: string,
  refs: Map<string, string>,
  attachmentsById: Map<string, Record<string, unknown>>,
): SafeBlock | null {
  const fromBlockId = id.startsWith(ATTACHMENT_BLOCK_PREFIX)
    ? id.slice(ATTACHMENT_BLOCK_PREFIX.length)
    : "";
  const attachmentId = fromBlockId !== "" ? fromBlockId : (refs.get(id) ?? "");
  if (attachmentId === "") return null;
  const meta = attachmentsById.get(attachmentId);
  if (meta === undefined) return null;
  return { type: "attachment", id, attachment_id: attachmentId, ...meta };
}

/** 工具调用态 → 工具块运行态（终态由 tool_result 覆盖）。 */
function callStateOf(state: unknown): string {
  if (state === "pending") return "pending";
  if (state === "asking") return "pending";
  if (state === "allowed" || state === "submitted" || state === "finished") return "running";
  return "pending";
}

// tool_call/tool_result 合并逻辑内联于 projectMessage（按 id 归并）。

function toolBlockOf(
  call: Record<string, unknown>,
  result: Record<string, unknown> | null,
  replyId: string,
): SafeBlock | null {
  const id = typeof call.id === "string" ? call.id : "";
  if (id === "") return null;
  if (call.state === "asking") return permissionBlock(call, replyId);
  const name = typeof call.name === "string" ? call.name : "";
  if (name === "AskUser" && (call.state === "submitted" || result !== null)) {
    // AskUser parked/已答（五轮反馈）：questions 白名单子集；已答凭 tool_result 证据收口
    return askBlockOf(call, result);
  }
  const block: SafeBlock = {
    type: "tool",
    id,
    tool_call_id: id,
    title: toolTitle(name),
    summary: summarizeToolInput(name, typeof call.input === "string" ? call.input : ""),
    state: callStateOf(call.state),
  };
  const subagent = agentCreateInfoOf(name, typeof call.input === "string" ? call.input : "");
  if (subagent !== null) block.subagent = subagent;
  const teamAction = teamToolActionOf(name);
  if (teamAction !== null) block.team_action = teamAction;
  if (result !== null) {
    // 结果状态＋正文（零字节截断；历史展开与活流同一展示口径）
    block.state = typeof result.state === "string" ? result.state : block.state;
    block.result_summary = toolResultSummary(typeof result.state === "string" ? result.state : undefined);
    const resultText = toolResultTextOf(result.output);
    if (resultText !== "") block.result_text = resultText;
  }
  return block;
}

interface RawMessage {
  id?: unknown;
  role?: unknown;
  content?: unknown;
  metadata?: unknown;
  created_at?: unknown;
  finished_reason?: unknown;
}

/** 单条官方消息 → 安全消息（工具正文剥离；attref 块按 refs 关联附件安全元数据）。
 * 工具块按 tool_call 原位输出（四轮反馈：统一追加到消息尾会让重开后的执行链
 * 全部轮聚进一个组、最终回复被吞进链）。 */
function projectMessage(
  message: RawMessage,
  refs: Map<string, string>,
  attachmentsById: Map<string, Record<string, unknown>>,
): SafeMessage | null {
  if (typeof message.id !== "string" || !Array.isArray(message.content)) return null;
  const role = typeof message.role === "string" ? message.role : "user";
  const replyId = typeof message.id === "string" ? message.id : "";
  const metadata = (typeof message.metadata === "object" && message.metadata !== null
    ? message.metadata : {}) as Record<string, unknown>;
  const parts = role === "user" ? parseContentParts(metadata.content_parts) : null;
  const references = Array.isArray(metadata.capability_references)
    ? metadata.capability_references.map(projectReference).filter((ref): ref is CapabilityReference => ref !== null)
    : [];
  const blocks: SafeBlock[] = [];
  const calls = new Map<string, Record<string, unknown>>();
  const results = new Map<string, Record<string, unknown>>();
  const slots: Array<{ kind: "block"; block: SafeBlock } | { kind: "call"; id: string }> = [];
  if (parts !== null) {
    const refById = new Map(references.map((ref) => [ref.capability_id, ref]));
    parts.forEach((part, index) => {
      if (part.type === "text") {
        if (part.text !== "") slots.push({ kind: "block", block: { type: "text", id: `part_${index}`, markdown: part.text, stream_state: "done" } });
        return;
      }
      const ref = refById.get(part.capability_id);
      slots.push({ kind: "block", block: {
        type: "capability", id: `cap_${part.capability_id}`, capability_id: part.capability_id,
        kind: part.kind, display_name: ref?.display_name ?? part.capability_id,
        icon_key: ref?.icon_key ?? "", version: ref?.version ?? "",
      } });
    });
  }
  for (const item of message.content) {
    if (typeof item !== "object" || item === null) continue;
    const block = item as Record<string, unknown>;
    const id = typeof block.id === "string" ? block.id : "";
    if (block.type === "tool_call") {
      calls.set(id, block);
      slots.push({ kind: "call", id });
      continue;
    }
    if (block.type === "tool_result") {
      results.set(id, block);
      continue;
    }
    // 附件引用块：attref_<attachment_id> TextBlock → 以登记行为准投影附件块
    if (id.startsWith(ATTACHMENT_BLOCK_PREFIX) || refs.has(id)) {
      const attachmentBlock = attachmentBlockOf(id, refs, attachmentsById);
      if (attachmentBlock !== null) slots.push({ kind: "block", block: attachmentBlock });
      continue; // 附件块不按普通文本块投递
    }
    if (block.type === "text") {
      if (parts === null) slots.push({ kind: "block", block: textBlock(block) });
    }
    else if (block.type === "thinking") slots.push({ kind: "block", block: thinkingBlock(block) });
    // 其余未知块类型不外发原始报文
  }
  for (const slot of slots) {
    if (slot.kind === "call") {
      const merged = toolBlockOf(calls.get(slot.id)!, results.get(slot.id) ?? null, replyId);
      if (merged !== null) blocks.push(merged);
      continue;
    }
    blocks.push(slot.block);
  }
  const safe: SafeMessage = { message_id: message.id, role, blocks };
  if (parts !== null) {
    safe.content_parts = parts;
    safe.capability_references = references;
  }
  if (typeof metadata.client_message_id === "string") safe.client_message_id = metadata.client_message_id;
  if (typeof message.created_at === "string" && message.created_at !== "") {
    safe.created_at = message.created_at;
  }
  if (typeof message.finished_reason === "string" && message.finished_reason !== "") {
    safe.finished_reason = message.finished_reason;
  }
  return safe;
}

function refIndex(attachmentRefs: unknown): Map<string, string> {
  const index = new Map<string, string>();
  if (!Array.isArray(attachmentRefs)) return index;
  for (const item of attachmentRefs) {
    if (typeof item !== "object" || item === null) continue;
    const ref = item as Record<string, unknown>;
    if (typeof ref.source_block_id !== "string" || typeof ref.attachment_id !== "string") continue;
    index.set(ref.source_block_id, ref.attachment_id);
  }
  return index;
}

function attachmentsIndex(attachments: Array<Record<string, unknown>>): Map<string, Record<string, unknown>> {
  const index = new Map<string, Record<string, unknown>>();
  for (const attachment of attachments) {
    const id = attachment.attachment_id;
    if (typeof id === "string") index.set(id, attachment);
  }
  return index;
}

/** 快照安全投影：editing 视图与失败形状不产消息；正常视图按规则剥离。 */
export function projectSnapshotForRenderer(raw: unknown): SafeSnapshot {
  if (typeof raw !== "object" || raw === null) return { editing: false, active_edit: null, lifecycle: "error" } as SafeSnapshot;
  const source = raw as Record<string, unknown>;
  // 失败形状（无 session_id/messages/editing）：原样透传，不回落空数组
  if (typeof source.session_id !== "string" && source.messages === undefined && source.editing === undefined) {
    return source as SafeSnapshot;
  }
  const sessionId = typeof source.session_id === "string" ? source.session_id : "";
  const agentId = typeof source.agent_id === "string" ? source.agent_id : "";
  const activeEdit = safeActiveEdit(source.active_edit);
  const branchOrigin = safeBranchOrigin(source.branch_origin);
  if (source.editing === true) {
    return {
      session_id: sessionId,
      agent_id: agentId,
      editing: true,
      active_edit: activeEdit,
      lifecycle: "editing",
      ...(branchOrigin !== null ? { branch_origin: branchOrigin } : {}),
    };
  }
  const refs = refIndex(source.attachment_refs);
  const attachments = Array.isArray(source.attachments)
    ? source.attachments.map(safeAttachment).filter((item): item is Record<string, unknown> => item !== null)
    : [];
  const attachmentsById = attachmentsIndex(attachments);
  const messages = Array.isArray(source.messages)
    ? source.messages
      .map((message) => projectMessage(message as RawMessage, refs, attachmentsById))
      .filter((message): message is SafeMessage => message !== null)
    : [];
  const safe: SafeSnapshot = {
    session_id: sessionId,
    agent_id: agentId,
    editing: false,
    active_edit: null,
    lifecycle: lifecycleOf(source.status, source.current_round),
    messages,
    attachments,
  };
  if (source.event_cursor !== undefined) safe.event_cursor = source.event_cursor;
  if (branchOrigin !== null) safe.branch_origin = branchOrigin;
  if (source.round_start_cursor !== undefined) safe.round_start_cursor = source.round_start_cursor;
  if (source.last_known_cursor !== undefined) safe.last_known_cursor = source.last_known_cursor;
  if (typeof source.model_id === "string" || source.model_id === null) safe.model_id = source.model_id;
  if (typeof source.title === "string" || source.title === null) safe.title = source.title;
  if (typeof source.title_source === "string" || source.title_source === null) {
    safe.title_source = source.title_source;
  }
  if (typeof source.permission_mode === "string" || source.permission_mode === null) safe.permission_mode = source.permission_mode;
  if (typeof source.reply_id === "string" || source.reply_id === null) safe.reply_id = source.reply_id;
  if (source.status !== undefined) safe.status = source.status;
  // current_round 与 latest_round/rounds 同口径走白名单投影，不原样透传任意工具 metadata
  if (source.current_round !== undefined) {
    safe.current_round = projectMonitorRound(source.current_round);
  }
  if (source.latest_round !== undefined) {
    safe.latest_round = projectMonitorRound(source.latest_round) ?? null;
  }
  safe.rounds = projectMonitorRounds(source.rounds);
  safe.checklist = safeChecklistItems(source.checklist) ?? [];
  if (Array.isArray(source.attachment_refs)) safe.attachment_refs = source.attachment_refs;
  return safe;
}

/** 历史分页安全投影（同快照消息规则）。 */
export function projectHistoryForRenderer(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "object" || raw === null) return {};
  const source = raw as Record<string, unknown>;
  if (!Array.isArray(source.messages)) return source;
  const refs = refIndex(source.attachment_refs);
  const attachments = Array.isArray(source.attachments)
    ? source.attachments.map(safeAttachment).filter((item): item is Record<string, unknown> => item !== null)
    : [];
  return {
    messages: source.messages
      .map((message) => projectMessage(message as RawMessage, refs, attachmentsIndex(attachments)))
      .filter((message): message is SafeMessage => message !== null),
    event_cursor: source.event_cursor,
    has_more: source.has_more === true,
    rounds: projectMonitorRounds(source.rounds),
  };
}
