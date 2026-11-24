/** 聊天流唯一状态源：按 reply/block/tool 归并，REPLY_END 唯一正常收尾。 */

export interface StreamEvent {
  type: string;
  reply_id?: string;
  block_id?: string;
  tool_call_id?: string;
  delta?: string;
  name?: string;
  value?: unknown;
  finished_reason?: string;
  error?: unknown;
  message?: string;
  raw: Record<string, unknown>;
}

export interface ChatStreamItem {
  key: string;
  role: "user" | "assistant" | "system";
  content: string;
  variant?: "thinking" | "tool" | "terminal";
}

export interface ChatStreamState {
  items: ChatStreamItem[];
  running: boolean;
  awaitingConfirmation: boolean;
  replyId: string | null;
  finishedReason: string | null;
}

export const initialChatStreamState: ChatStreamState = {
  items: [], running: false, awaitingConfirmation: false,
  replyId: null, finishedReason: null,
};

function upsert(
  state: ChatStreamState,
  key: string,
  role: ChatStreamItem["role"],
  content: string,
  variant?: ChatStreamItem["variant"],
): ChatStreamState {
  const items = [...state.items];
  const index = items.findIndex((item) => item.key === key);
  const next: ChatStreamItem = { key, role, content, variant };
  if (index === -1) items.push(next);
  else items[index] = next;
  return { ...state, items };
}

export function applyStreamEvent(
  state: ChatStreamState,
  event: StreamEvent,
): ChatStreamState {
  const replyId = event.reply_id ?? state.replyId ?? "unknown";
  if (event.type === "REPLY_START") {
    return { ...state, running: true, awaitingConfirmation: false,
      replyId, finishedReason: null };
  }
  if (event.type === "TEXT_BLOCK_DELTA" || event.type === "TEXT_BLOCK_END") {
    const key = `${replyId}:${event.block_id ?? "text"}`;
    const previous = state.items.find((item) => item.key === key)?.content ?? "";
    return upsert(state, key, "assistant", previous + (event.delta ?? ""));
  }
  if (event.type === "THINKING_BLOCK_DELTA" || event.type === "THINKING_BLOCK_END") {
    const key = `${replyId}:${event.block_id ?? "thinking"}`;
    const previous = state.items.find((item) => item.key === key)?.content ?? "";
    return upsert(state, key, "assistant", previous + (event.delta ?? ""), "thinking");
  }
  if (event.type.startsWith("TOOL_CALL_")) {
    const key = `${replyId}:${event.tool_call_id ?? "tool"}`;
    const name = String(event.raw.name ?? "工具");
    return upsert(state, key, "assistant", `工具调用：${name}`, "tool");
  }
  if (event.type === "REQUIRE_USER_CONFIRM") {
    return { ...state, awaitingConfirmation: true };
  }
  if (event.type === "REPLY_END") {
    const reason = event.finished_reason ?? "error";
    const labels: Record<string, string> = {
      completed: "", interrupted: "已打断（本轮按已产生用量结算收尾）",
      partial_round: "因积分或额度耗尽提前结束",
      error: String((event.error as { message?: string } | undefined)?.message ?? "本轮失败"),
    };
    const label = labels[reason] ?? "本轮失败";
    const next = { ...state, running: false, awaitingConfirmation: false,
      replyId, finishedReason: reason };
    return label === "" ? next : upsert(next, `${replyId}:terminal`, "system", label, "terminal");
  }
  if (event.type === "CUSTOM:chat_input_failed" || event.type === "CUSTOM:chat_input_cancelled") {
    return upsert({ ...state, running: false }, `${replyId}:input-error`, "system",
      String((event.value as { detail?: string } | undefined)?.detail ?? "输入未发送"), "terminal");
  }
  if (event.type === "CUSTOM:billing_stopped") {
    return upsert(state, `${replyId}:billing`, "system", "因积分或额度耗尽停止", "terminal");
  }
  if (event.type === "CUSTOM:retrieval_failed" || event.type === "CUSTOM:retrieval_fatal") {
    return upsert(state, `${replyId}:retrieval`, "system", "知识库检索失败", "terminal");
  }
  if (event.type === "CUSTOM:rerank_failed") {
    return upsert(state, `${replyId}:rerank`, "system", "重排失败，已保留向量检索结果", "terminal");
  }
  if (event.type === "CUSTOM:context_compacted") {
    const count = Number((event.value as { compressed_count?: number } | undefined)?.compressed_count ?? 0);
    return upsert(state, `${replyId}:compacted`, "system", `已压缩 ${count} 条历史`, "terminal");
  }
  if (event.type === "CUSTOM:context_compaction_failed") {
    return upsert(state, `${replyId}:compaction-failed`, "system", "上下文压缩失败，请新建会话", "terminal");
  }
  if (event.type === "CUSTOM:assistant_output_rejected") {
    return upsert(state, `${replyId}:rejected`, "system", "本轮未产生有效回复", "terminal");
  }
  if (event.type === "TRANSPORT_ERROR") {
    return upsert({ ...state, running: false }, `${replyId}:transport`, "system",
      event.message ?? "连接中断，请重新打开会话", "terminal");
  }
  return state;
}

export function appendUserMessage(state: ChatStreamState, content: string): ChatStreamState {
  return { ...state, items: [...state.items, {
    key: `user:${Date.now()}:${state.items.length}`, role: "user", content,
  }] };
}
