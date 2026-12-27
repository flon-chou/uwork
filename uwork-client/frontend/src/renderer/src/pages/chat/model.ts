/** 页面消息模型（聊天窗口重设计 Task 12；计划 §2.3＋设计 §5）。

块形状与 Task 11 运行时归并面（UWorkChatProvider，白名单外不改动）共用一份定义，从该
文件取用，避免双源漂移；本文件只补页面视图侧类型（UnsupportedBlock）、ChatItem
（归约视图条目）、RoundSummary 与权限决定输入。职责边界：UWorkChatProvider 的
applyMessageEnvelope / applyStreamEnvelope 是唯一消息归并实现，Chat.tsx 只消费
useActiveChat 的 store，不再有平行归约器。
*/

import type {
  AskBlock, AskQuestion, AttachmentBlock, CapabilityBlock, ChatTerminal, ChatTransport, NoticeBlock,
  PermissionBlock, RetrievalHit, SourcesBlock, TextBlock, ThinkingBlock, ToolBlock,
} from "./UWorkChatProvider";
import type { CapabilityReference, ContentPart, ProviderError, TaskMonitor } from "../../../../shared/chat-capabilities";
import { MODEL_UNAVAILABLE_MESSAGE, chatSendMessage, errorCodeMessage, modelUnavailableKindOf } from "../../copy/errors";

export type { AskBlock, AskQuestion, AttachmentBlock, CapabilityBlock, ChatTerminal, ChatTransport, NoticeBlock, PermissionBlock, RetrievalHit, SourcesBlock, TextBlock, ThinkingBlock, ToolBlock };

/** 消息领域生命周期（设计 §5.2）。 */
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

/** 未知块防御呈现：不输出原始报文/路径/凭证（设计 §5.3）。 */
export interface UnsupportedBlock {
  type: "unsupported";
  id: string;
  hint: string;
}

export type ChatBlock =
  | TextBlock
  | ThinkingBlock
  | ToolBlock
  | PermissionBlock
  | AskBlock
  | AttachmentBlock
  | CapabilityBlock
  | NoticeBlock
  | SourcesBlock
  | UnsupportedBlock;

/** 归约视图条目（生产归并产物；官方 ID 保留）。 */
export interface ChatItem {
  key: string;
  role: "user" | "assistant" | "system";
  message_id: string;
  reply_id?: string;
  lifecycle: ChatLifecycle;
  terminal?: ChatTerminal;
  blocks: ChatBlock[];
  client_message_id?: string;
  content_parts?: ContentPart[];
  capability_references?: CapabilityReference[];
  /** 官方/本地消息时间（操作行时间戳展示）。 */
  created_at?: string;
  transport: ChatTransport;
}

/** 轮次账本视图（计划 §2.3；state_version 对 billable 轮来自云端、nonbillable 来自本地）。 */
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
  next_poll_after_ms: number | null;
  /** 净执行时长（五轮反馈，术语表 A.2.4）：挂起等待不计；running 段内附段起点供本地 tick。 */
  worked_ms?: number;
  segment_started_at?: string | null;
  /** 终态落定时刻（§8.17.1）：非终态为 null；结束时间唯一来源。 */
  terminal_at?: string | null;
  /** 轮记录本地版本（归并 monitors 的去重轴；与云端 state_version 不同轴）。 */
  local_version?: number;
  /** 本地轮状态与停止原因/监控投影（轮读响应已由 main 安全投影）。 */
  run_state?: string;
  finished_reason?: string;
  stop_reason?: string | null;
  monitor?: TaskMonitor | null;
}

/** HITL resume 决定（设计 §10.3-3：只含 tool_call_id/request_digest/confirmed）。 */
export interface PermissionDecisionInput {
  tool_call_id: string;
  request_digest: string;
  confirmed: boolean;
}

/** 用户消息操作面（设计 §17：仅复制/重新编辑）。 */
export type UserMessageAction = "copy" | "edit";

/** 供应商错误类型 → 本地化标题（模型不可用四类统一主文案；未知 type 回落通用失败）。 */
export function providerErrorTitle(error: Pick<ProviderError, "error_type" | "provider_code">): string {
  if (modelUnavailableKindOf({ providerError: error }) !== null) return MODEL_UNAVAILABLE_MESSAGE;
  switch (error.error_type) {
    case "invalid_request": return "模型请求被供应商拒绝";
    case "upstream": return "模型服务异常";
    case "connection": return "无法连接模型服务";
    default: return "本轮失败";
  }
}

/** 供应商错误建议键 → 可操作建议（与内核 suggestion 白名单一一对应）。 */
export function providerErrorSuggestion(suggestion: string): string {
  switch (suggestion) {
    case "check_credential": return "请检查当前模型的密钥与权限后重试。";
    case "check_request": return "请检查模型配置与请求参数；若为供应商套餐或额度限制，请调整套餐或更换模型。";
    case "check_network": return "请检查网络连接后重试。";
    default: return "请稍后重试。";
  }
}

/** 终态弱化文案（气泡内；不产生操作按钮）。 */
export function terminalUserText(lifecycle: ChatLifecycle, stopReason?: string): string {
  switch (lifecycle) {
    case "interrupted": return "已打断，本轮按已产生用量结算。";
    case "stopped": return "已达迭代上限，本轮到此结束。";
    case "expired": return "本轮已过期，请发起新任务。";
    case "admission_rejected": {
      if (stopReason !== undefined && modelUnavailableKindOf({ code: stopReason }) !== null) {
        return MODEL_UNAVAILABLE_MESSAGE;
      }
      const known = stopReason !== undefined && stopReason !== "" ? errorCodeMessage(stopReason) : undefined;
      if (known !== undefined) return `本轮未获准入：${known}`;
      return stopReason !== undefined && stopReason !== ""
        ? `本轮未获准入（${stopReason}），修正后可重新发送。`
        : "本轮未获准入，修正后可重新发送。";
    }
    case "error": return stopReason !== undefined && stopReason !== ""
      ? chatSendMessage({ code: stopReason })
      : "本轮失败，可安全重试。";
    default: return "";
  }
}
