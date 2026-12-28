/** 安全快照/历史 → 消息模型（聊天窗口重设计 Task 12；计划 §14 Step3；设计 §5.4）。

输入已是 main 安全投影（chat-snapshot.ts SafeSnapshot/SafeMessage；工具正文、绝对路径、
凭据在 main 已剥离），本模块只做形状映射与 lifecycle 合并：官方 message_id/reply_id 保留、
ASKING 权限块保持 pending、附件块按投影结果关联、active_edit 安全元数据保留、editing 视图
不渲染部分历史。不接收也不解析原始工具输入/结果（renderer 红线）。
*/

import type { MessageInfo } from "@ant-design/x-sdk";
import { CHAT_MESSAGE_SCHEMA_VERSION, subAgentTaskOf } from "./UWorkChatProvider";
import type { AskQuestion, ChatBlock, ChatMessage, NoticeBlock } from "./UWorkChatProvider";
import type { ChatLifecycle } from "./model";
import { parseContentParts, type CapabilityReference } from "../../../../shared/chat-capabilities";

/** main 安全块形状（消费方自持，ADR-022）。 */
export interface SafeHistoryBlock {
  type?: unknown;
  id?: unknown;
  [key: string]: unknown;
}

export interface SafeHistoryMessage {
  message_id?: unknown;
  role?: unknown;
  blocks?: unknown;
  client_message_id?: unknown;
  content_parts?: unknown;
  capability_references?: unknown;
  lifecycle?: unknown;
  created_at?: unknown;
  finished_reason?: unknown;
}

/** main SafeSnapshot 的 renderer 自持切片。 */
export interface SafeHistorySnapshot {
  session_id?: unknown;
  agent_id?: unknown;
  editing?: unknown;
  active_edit?: unknown;
  event_cursor?: unknown;
  model_id?: unknown;
  /** 当前标题（临时/自动/手动；§8.17.5）。 */
  title?: unknown;
  title_source?: unknown;
  /** 官方会话权限档回显（2026-12-01 整改轮）：字符串三档，renderer 用守卫归一。 */
  permission_mode?: unknown;
  /** 分支来源回链（US-CLI-215）：仅分支会话携带。 */
  branch_origin?: unknown;
  lifecycle?: unknown;
  status?: unknown;
  current_round?: unknown;
  messages?: unknown;
  has_more?: unknown;
}

export interface BranchOriginView {
  source_session_id: string;
  source_agent_id: string;
  source_message_id: string;
  source_title: string;
}

/** 分支来源守卫（main 已白名单投影，renderer 再做一次形状校验）。 */
export function branchOriginOf(value: unknown): BranchOriginView | null {
  if (typeof value !== "object" || value === null) return null;
  const source = value as Record<string, unknown>;
  if (
    typeof source.source_session_id !== "string"
    || typeof source.source_agent_id !== "string"
    || typeof source.source_message_id !== "string"
    || typeof source.source_title !== "string"
  ) return null;
  return {
    source_session_id: source.source_session_id,
    source_agent_id: source.source_agent_id,
    source_message_id: source.source_message_id,
    source_title: source.source_title,
  };
}

export interface SafeActiveEdit {
  client_message_id: string;
  target_message_id: string;
  status: string;
}

export interface HistoryPage {
  messages: MessageInfo<ChatMessage>[];
  hasMore: boolean;
  cursor: string | null;
  editing: boolean;
  activeEdit: SafeActiveEdit | null;
  modelId: string | null;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

const LIFECYCLE_VALUES: ReadonlySet<string> = new Set([
  "draft", "running", "awaiting_permission", "awaiting_external_result", "waiting_admission",
  "resumed", "admission_rejected", "completed", "interrupted", "expired", "stopped", "error",
]);

/** 官方 status＋pending/current_round.state 合并映射 lifecycle（设计 §5.2；与 main 同规则）。
 * 快照顶层 lifecycle 已是合并值时直取；分页响应缺 lifecycle 时按 status＋current_round 合并。 */
export function snapshotLifecycleOf(safe: SafeHistorySnapshot): ChatLifecycle {
  const merged = str(safe.lifecycle);
  if (LIFECYCLE_VALUES.has(merged)) return merged as ChatLifecycle;
  const round = typeof safe.current_round === "object" && safe.current_round !== null
    ? safe.current_round as Record<string, unknown>
    : null;
  const state = round === null ? "" : str(round.state);
  if (state === "waiting_admission" || state === "admission_rejected") return state;
  if (state === "syncing") return "running";
  const status = str(safe.status);
  if (status === "awaiting_permission") return "awaiting_permission";
  if (status === "awaiting_external_result") return "awaiting_external_result";
  if (status === "running") return "running";
  return "completed";
}

function safeActiveEdit(value: unknown): SafeActiveEdit | null {
  if (typeof value !== "object" || value === null) return null;
  const source = value as Record<string, unknown>;
  const clientMessageId = str(source.client_message_id);
  const targetMessageId = str(source.target_message_id);
  if (clientMessageId === "" || targetMessageId === "") return null;
  return { client_message_id: clientMessageId, target_message_id: targetMessageId, status: str(source.status) || "dispatching" };
}

/** 安全块 → 页面块；未知类型降为弱提示且不携带原始字段。 */
function toBlock(raw: SafeHistoryBlock): ChatBlock {
  const id = str(raw.id);
  switch (raw.type) {
    case "text":
      return {
        type: "text", id,
        markdown: str(raw.markdown),
        stream_state: "done", // 历史块恒已收口（复审 P2-3：删除死三元）
      };
    case "thinking":
      return { type: "thinking", id, text: str(raw.text), stream_state: "done" };
    case "tool": {
      const subagent = subAgentTaskOf(raw.subagent);
      const teamAction = raw.team_action === "create" || raw.team_action === "delete"
        ? raw.team_action : null;
      return {
        type: "tool", id,
        tool_call_id: str(raw.tool_call_id) || id,
        title: str(raw.title),
        summary: str(raw.summary),
        state: str(raw.state) || "pending",
        ...(str(raw.result_summary) !== "" ? { result_summary: str(raw.result_summary) } : {}),
        ...(str(raw.result_text) !== "" ? { result_text: str(raw.result_text) } : {}),
        ...(subagent !== null ? { subagent } : {}),
        ...(teamAction !== null ? { team_action: teamAction } : {}),
      };
    }
    case "permission":
      return {
        type: "permission", id,
        tool_call_id: str(raw.tool_call_id) || id,
        permission_request_id: str(raw.permission_request_id),
        title: str(raw.title),
        summary: str(raw.summary),
        risk: str(raw.risk),
        scope: str(raw.scope),
        request_digest: str(raw.request_digest),
        state: str(raw.state) === "denied" ? "denied" : "pending",
      };
    case "ask": {
      // AskUser 问答块（五轮反馈）：questions 为 main 白名单子集，renderer 自持形状
      const questions = Array.isArray(raw.questions)
        ? (raw.questions as AskQuestion[])
        : [];
      const rawState = str(raw.state);
      const state = rawState === "answered" ? "answered"
        : rawState === "error" || rawState === "denied" || rawState === "interrupted"
          ? rawState : "pending";
      const answers = Array.isArray(raw.answers)
        ? raw.answers.flatMap((item) => {
          if (typeof item !== "object" || item === null) return [];
          const record = item as Record<string, unknown>;
          if (typeof record.question !== "string" || record.question === "") return [];
          return [{
            question: record.question,
            selected: Array.isArray(record.selected)
              ? record.selected.filter((label): label is string => typeof label === "string") : [],
            other: typeof record.other === "string" && record.other !== "" ? record.other : null,
          }];
        })
        : [];
      return {
        type: "ask", id,
        tool_call_id: str(raw.tool_call_id) || id,
        questions,
        state,
        ...(answers.length > 0 ? { answers } : {}),
      };
    }
    case "capability":
      return {
        type: "capability", id,
        capability_id: str(raw.capability_id),
        kind: raw.kind === "plugin" ? "plugin" : raw.kind === "connector" ? "connector" : "skill",
        display_name: str(raw.display_name) || str(raw.capability_id),
        icon_key: str(raw.icon_key),
        version: str(raw.version),
      };
    case "attachment":
      return {
        type: "attachment", id,
        attachment_id: str(raw.attachment_id),
        name: str(raw.name),
        size: typeof raw.size === "number" ? raw.size : 0,
        mime: str(raw.mime),
        status: str(raw.status) || "attached",
      };
    default: {
      // 未知块不输出原始报文/路径/凭证（§5.3）；落 notice（provider 联合内）
      const notice: NoticeBlock = { type: "notice", id: id !== "" ? id : "unknown", level: "warning", text: "暂不支持的内容" };
      return notice;
    }
  }
}

function statusOf(lifecycle: ChatLifecycle): MessageInfo<ChatMessage>["status"] {
  return lifecycle === "running" || lifecycle === "awaiting_permission"
    || lifecycle === "awaiting_external_result" || lifecycle === "waiting_admission"
    ? "updating"
    : "success";
}

/** 安全快照/分页 → 消息列表（纯函数）。 */
export function fromHistory(safe: SafeHistorySnapshot): HistoryPage {
  const editing = safe.editing === true;
  const activeEdit = safeActiveEdit(safe.active_edit);
  const rows = editing || !Array.isArray(safe.messages) ? [] : safe.messages as SafeHistoryMessage[];
  const lifecycle = snapshotLifecycleOf(safe);
  const rendered = rows.map((row, index) => {
    const messageId = str(row.message_id);
    const role = str(row.role) === "user" ? "user" : str(row.role) === "system" ? "system" : "assistant";
    // 官方 status 与 run_state 合并值只落在最新 assistant 消息上（更早消息均为终态）；
    // 官方消息终态原因（error/interrupted/exceed_max_iters）优先，并附终态弱化文字（二轮反馈）
    const isLastAssistant = role === "assistant"
      && rows.slice(index + 1).every((later) => str(later.role) !== "assistant");
    const finishedReason = str(row.finished_reason);
    const terminalLifecycle: ChatLifecycle | null = finishedReason === "error" ? "error"
      : finishedReason === "interrupted" ? "interrupted"
      : finishedReason === "exceed_max_iters" ? "stopped"
      : null;
    const itemLifecycle: ChatLifecycle = terminalLifecycle
      ?? (isLastAssistant ? lifecycle : "completed");
    const blocks = Array.isArray(row.blocks) ? (row.blocks as SafeHistoryBlock[]).map(toBlock) : [];
    const message: ChatMessage = {
      schema_version: CHAT_MESSAGE_SCHEMA_VERSION,
      message_id: messageId,
      ...(role === "assistant" ? { reply_id: messageId } : {}),
      role,
      lifecycle: itemLifecycle,
      blocks,
      ...(str(row.client_message_id) !== "" ? { client_message_id: str(row.client_message_id) } : {}),
      ...(parseContentParts(row.content_parts) !== null ? { content_parts: parseContentParts(row.content_parts)! } : {}),
      ...(Array.isArray(row.capability_references) ? { capability_references: row.capability_references as CapabilityReference[] } : {}),
      ...(str(row.created_at) !== "" ? { created_at: str(row.created_at) } : {}),
      ...(terminalLifecycle !== null ? { terminal: { finished_reason: finishedReason } } : {}),
      transport: "connected",
    };
    return {
      id: messageId,
      message,
      status: statusOf(itemLifecycle),
    } satisfies MessageInfo<ChatMessage>;
  });
  return {
    messages: rendered,
    hasMore: safe.has_more === true,
    cursor: typeof safe.event_cursor === "string" ? safe.event_cursor : null,
    editing,
    activeEdit,
    modelId: str(safe.model_id) !== "" ? str(safe.model_id) : null,
  };
}
