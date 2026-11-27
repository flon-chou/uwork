import type { StreamEvent } from "../../../../shared/chat-events";
import type { ChatBlock, ChatItem } from "./model";

export interface ChatState {
  items: ChatItem[];
  running: boolean;
  awaitingConfirmation: boolean;
  replyId: string | null;
  finishedReason: string | null;
}

export const initialChatState: ChatState = { items: [], running: false, awaitingConfirmation: false, replyId: null, finishedReason: null };

function upsertBlock(state: ChatState, replyId: string, blockId: string, update: (blocks: ChatBlock[]) => ChatBlock[]): ChatState {
  const key = `${replyId}:assistant`;
  const items = [...state.items];
  const index = items.findIndex((item) => item.key === key);
  const current = index === -1 ? { key, role: "assistant" as const, blocks: [] } : items[index];
  const blocks = update(current.blocks);
  const next = { ...current, blocks };
  if (index === -1) items.push(next); else items[index] = next;
  return { ...state, items };
}

export function reduce(state: ChatState, event: StreamEvent): ChatState {
  const replyId = event.reply_id ?? state.replyId ?? "unknown";
  if (event.type === "REPLY_START") return { ...state, running: true, awaitingConfirmation: false, replyId, finishedReason: null };
  if (event.type === "TEXT_BLOCK_DELTA" || event.type === "TEXT_BLOCK_END") {
    const blockId = event.block_id ?? "text";
    return upsertBlock(state, replyId, blockId, (blocks) => {
      const index = blocks.findIndex((block) => block.type === "text" && (block as ChatBlock & { id?: string }).id === blockId);
      const previous = index === -1 ? "" : (blocks[index] as Extract<ChatBlock, { type: "text" }>).markdown;
      const next = { type: "text" as const, markdown: previous + (event.delta ?? ""), id: blockId };
      return index === -1 ? [...blocks, next] : blocks.map((block, position) => position === index ? next : block);
    });
  }
  if (event.type === "THINKING_BLOCK_DELTA" || event.type === "THINKING_BLOCK_END") {
    const blockId = event.block_id ?? "thinking";
    return upsertBlock(state, replyId, blockId, (blocks) => {
      const index = blocks.findIndex((block) => block.type === "thinking" && (block as ChatBlock & { id?: string }).id === blockId);
      const previous = index === -1 ? "" : (blocks[index] as Extract<ChatBlock, { type: "thinking" }>).text;
      const next = { type: "thinking" as const, text: previous + (event.delta ?? ""), done: event.type === "THINKING_BLOCK_END", id: blockId };
      return index === -1 ? [...blocks, next] : blocks.map((block, position) => position === index ? next : block);
    });
  }
  if (event.type.startsWith("TOOL_CALL_")) {
    const id = event.tool_call_id ?? "tool";
    return upsertBlock(state, replyId, id, (blocks) => {
      const index = blocks.findIndex((block) => block.type === "tool" && block.call.id === id);
      const existing = index === -1 ? undefined : blocks[index];
      const previous: Extract<ChatBlock, { type: "tool" }> = existing?.type === "tool" ? existing : { type: "tool", call: { id, name: event.tool_call_name ?? "工具", input: "" }, state: "running" };
      const next: Extract<ChatBlock, { type: "tool" }> = { ...previous, call: { ...previous.call, name: event.tool_call_name ?? previous.call.name, input: previous.call.input + (event.delta ?? "") }, state: event.type === "TOOL_CALL_END" ? "pending" : previous.state };
      return index === -1 ? [...blocks, next] : blocks.map((block, position) => position === index ? next : block);
    });
  }
  if (event.type.startsWith("TOOL_RESULT_")) {
    const id = event.tool_call_id ?? "tool";
    return upsertBlock(state, replyId, id, (blocks) => {
      const index = blocks.findIndex((block) => block.type === "tool" && block.call.id === id);
      const existing = index === -1 ? undefined : blocks[index];
      const previous: Extract<ChatBlock, { type: "tool" }> = existing?.type === "tool" ? existing : { type: "tool", call: { id, name: event.tool_call_name ?? "工具", input: "" }, result: "", state: "running" };
      const next: Extract<ChatBlock, { type: "tool" }> = { ...previous, result: (previous.result ?? "") + (event.delta ?? ""), state: event.type === "TOOL_RESULT_END" ? event.state ?? "success" : previous.state };
      return index === -1 ? [...blocks, next] : blocks.map((block, position) => position === index ? next : block);
    });
  }
  if (event.type === "REQUIRE_USER_CONFIRM") {
    return { ...upsertBlock(state, replyId, "confirm", (blocks) => [...blocks, { type: "notice", level: "warning", text: "本会话正在等待工具确认，确认能力尚未开放。" }]), awaitingConfirmation: true };
  }
  if (event.type === "REPLY_END") {
    const reason = event.finished_reason ?? "error";
    const labels: Record<string, string> = { completed: "", interrupted: "已打断，本轮按已产生用量结算。", partial_round: "因积分或额度耗尽提前结束。", error: "本轮失败。" };
    const label = labels[reason] ?? "本轮失败。";
    const next = { ...state, running: false, awaitingConfirmation: false, replyId, finishedReason: reason };
    return label === "" ? next : upsertBlock(next, replyId, "terminal", (blocks) => [...blocks, { type: "notice", level: reason === "completed" ? "info" : "warning", text: label, ...(reason === "partial_round" ? { action: "continue" as const } : {}) }]);
  }
  if (event.type.startsWith("CUSTOM:")) {
    const name = event.type.slice(7);
    const texts: Record<string, string> = {
      chat_input_failed: "输入未发送。", chat_input_cancelled: "输入已取消。", billing_stopped: "因积分或额度耗尽停止。",
      retrieval_failed: "知识库检索失败。", retrieval_fatal: "知识库检索已停止。", rerank_failed: "重排失败，已保留向量检索结果。",
      context_compaction_failed: "历史压缩失败，请新建会话。", assistant_output_rejected: "本轮未产生有效回复。",
    };
    if (name === "context_compacted") return upsertBlock(state, replyId, "compacted", (blocks) => [...blocks, { type: "notice", level: "info", text: `已压缩 ${Number((event.value as { compressed_count?: number })?.compressed_count ?? 0)} 条历史。` }]);
    if (texts[name] !== undefined) return upsertBlock({ ...state, running: false }, replyId, name, (blocks) => [...blocks, { type: "notice", level: "warning", text: texts[name] }]);
  }
  if (event.type === "TRANSPORT_ERROR") return upsertBlock({ ...state, running: false }, replyId, "transport", (blocks) => [...blocks, { type: "notice", level: "error", text: event.message ?? "连接中断，请重新打开会话。" }]);
  return state;
}

export function appendUserMessage(state: ChatState, content: string): ChatState {
  return { ...state, items: [...state.items, { key: `user:${crypto.randomUUID()}`, role: "user", blocks: [{ type: "text", markdown: content }] }] };
}
