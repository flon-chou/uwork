/** 待处理终态判定（2026-12-15 提示条整改）：发送框上方提示条与气泡 footer 动作面共用的单一归类点。 */

import type { MessageInfo } from "@ant-design/x-sdk";
import type { ChatItem } from "./model";
import type { ChatMessage } from "./UWorkChatProvider";
import { isTerminalLifecycle } from "./blocks/chatGate";

export type PendingKind = "result_unknown" | "admission_unknown" | "failed";

/** 最新待处理终态事实：仅最后一条助手消息可成为待处理（进行中与无动作终态均不产生）。 */
export interface PendingTerminal {
  /** 助手消息条目 key（与 Bubble.List item key 同源）。 */
  key: string;
  item: ChatItem;
  /** 该轮之前的用户消息（重试/编辑后重发的对象）；缺失时为 null。 */
  userItem: ChatItem | null;
  kind: PendingKind;
}

/** 消息条目到页面侧 ChatItem 的投影（与 ChatView 内容/动作共用同一形状）。 */
export function toChatItem(info: MessageInfo<ChatMessage>): ChatItem {
  const message = info.message;
  return {
    key: String(info.id),
    role: message.role,
    message_id: message.message_id,
    ...(message.reply_id !== undefined ? { reply_id: message.reply_id } : {}),
    lifecycle: message.lifecycle as ChatItem["lifecycle"],
    ...(message.terminal !== undefined ? { terminal: message.terminal } : {}),
    blocks: message.blocks,
    ...(message.client_message_id !== undefined ? { client_message_id: message.client_message_id } : {}),
    ...(message.content_parts !== undefined ? { content_parts: message.content_parts } : {}),
    ...(message.capability_references !== undefined ? { capability_references: message.capability_references } : {}),
    ...(message.created_at !== undefined ? { created_at: message.created_at } : {}),
    transport: message.transport,
  };
}

/** 未开轮助手占位：requestPlaceholder 生成的 placeholder_<client_message_id> 且尚无 reply_id。 */
export function isUnstartedPlaceholder(message: {
  role: string;
  message_id: string;
  reply_id?: string;
}): boolean {
  return message.role === "assistant"
    && message.message_id.startsWith("placeholder_")
    && (message.reply_id === undefined || message.reply_id === "");
}

function precedingUserOf(messages: MessageInfo<ChatMessage>[], index: number): ChatItem | null {
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const candidate = messages[cursor];
    if (candidate?.message.role === "user") return toChatItem(candidate);
  }
  return null;
}

/**
 * 最后一条助手消息为待处理终态时给出；进行中、成功/打断/截断/过期均为 null。
 * 归类与终态动作面口径一致（§11.17.8）：unknown 走核对、准入未知走重新核对，其余失败可重发。
 */
export function pendingTerminalOf(messages: MessageInfo<ChatMessage>[]): PendingTerminal | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const entry = messages[index];
    if (entry === undefined || entry.message.role !== "assistant") continue;
    const item = toChatItem(entry);
    if (!isTerminalLifecycle(item.lifecycle)) return null;
    const key = String(entry.id);
    const userItem = precedingUserOf(messages, index);
    const resultUnknown = item.terminal?.stop_reason === "CHAT_RESULT_UNKNOWN";
    const admissionUnknown = item.terminal?.finished_reason === "admission_unknown"
      || item.terminal?.stop_reason === "CHAT_ADMISSION_UNKNOWN";
    if (resultUnknown) {
      return userItem === null ? null : { key, item, userItem, kind: "result_unknown" };
    }
    if (admissionUnknown) {
      return item.reply_id === undefined ? null : { key, item, userItem, kind: "admission_unknown" };
    }
    const failed = item.lifecycle === "error" || item.lifecycle === "admission_rejected";
    if (!failed || userItem === null) return null;
    return { key, item, userItem, kind: "failed" };
  }
  return null;
}
