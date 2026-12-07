/** 页面权威事件归并（聊天窗口重设计 Task 12；计划 §14 Step3；设计 §5.3/§10.2）。

与 UWorkChatProvider.applyStreamEnvelope（Task 11 活流挂接面）的职责边界见 model.ts 头注：
本归并器面向 snapshot/history→消息模型构建与权威事件二次归并（含 fromHistory 前置形状与
测试面），覆盖活流归并未承载的页面语义——seq 去重、旧 stream_id 丢弃、USER_CONFIRM_RESULT
只转 submitting、chat_permission_request 停止 hasNextChunk、admission_rejected 终态优先、
chat_admission_unknown→error＋billing syncing、awaiting_external_result、TRANSPORT_ERROR
不改领域终态、既有安全 CUSTOM 保留。原始 TOOL_CALL_DELTA/TOOL_RESULT_*_DELTA 与未知
CUSTOM 只丢弃，不解析原始载荷（renderer 红线）。

【接线说明】运行时归并在 UWorkChatProvider.mergeEnvelope（useActiveChat 调用）；本文件的
权限块结算权威 permissionStateFromToolResult 由运行时归并直接复用，其余归约语义与运行时
同口径（chat_permission_request→awaiting_permission、USER_CONFIRM_RESULT 按 tool_call_ids
只转 submitting），测试面对两实现做同态断言防漂移。
*/

import type { StreamEnvelope } from "../../../../shared/chat-events";
import { terminalUserText } from "./model";
import type { ChatBlock, ChatItem, ChatLifecycle, TerminalBlock } from "./model";
import type {
  NoticeBlock, PermissionBlock, TextBlock, ThinkingBlock, ToolBlock,
} from "./UWorkChatProvider";

export interface ChatState {
  items: ChatItem[];
  /** 已挂流代际；切换/重连由消费方重置状态后换新 stream_id，旧代际信封一律丢弃（§6.3）。 */
  streamId: string | null;
  /** 该代际内已应用的最大 seq（重复/回放信封丢弃）。 */
  lastSeq: number;
  transport: "connected" | "reconnecting" | "offline" | "closed";
  /** chat_admission_unknown 后的账本核对态：渲染「暂无法确认准入/费用」，不显示无费用（§17）。 */
  billingSyncing: boolean;
}

export const initialChatState: ChatState = {
  items: [], streamId: null, lastSeq: 0, transport: "connected", billingSyncing: false,
};

function eventValue(envelope: StreamEnvelope): Record<string, unknown> {
  return typeof envelope.event.value === "object" && envelope.event.value !== null
    ? envelope.event.value as Record<string, unknown>
    : {};
}

/** 安全字段读取：投影事件带顶层字段，权威事件可能走 value 载荷，两处都认。 */
function fieldOf(envelope: StreamEnvelope, key: string): string {
  const direct = envelope.event[key];
  if (typeof direct === "string" && direct !== "") return direct;
  const value = eventValue(envelope)[key];
  return typeof value === "string" ? value : "";
}

function indexOfBlock(blocks: ChatBlock[], predicate: (block: ChatBlock) => boolean): number {
  return blocks.findIndex(predicate);
}

function ensureItem(state: ChatState, replyId: string): ChatItem[] {
  if (state.items.some((item) => item.reply_id === replyId && item.role === "assistant")) {
    return state.items;
  }
  return [...state.items, {
    key: `reply:${replyId}`,
    role: "assistant",
    message_id: replyId,
    reply_id: replyId,
    lifecycle: "running" as ChatLifecycle,
    blocks: [],
    transport: state.transport,
  }];
}

function patchItems(items: ChatItem[], replyId: string, patch: (item: ChatItem) => ChatItem): ChatItem[] {
  return items.map((item) => (item.role === "assistant" && item.reply_id === replyId ? patch(item) : item));
}

function patchBlocks(items: ChatItem[], replyId: string, update: (blocks: ChatBlock[]) => ChatBlock[]): ChatItem[] {
  return patchItems(items, replyId, (item) => ({ ...item, blocks: update(item.blocks) }));
}

/** 停止流式指示：chat_permission_request 后 text 块 hasNextChunk=false（§10.5）。 */
function pauseStreamingText(blocks: ChatBlock[]): ChatBlock[] {
  return blocks.map((block) => (
    block.type === "text" && block.stream_state === "streaming" ? { ...block, stream_state: "done" as const } : block
  ));
}

/** 终态收口：全部流式块收尾；未决权限转 interrupted（§10.2 会话终止）。 */
function settleBlocks(blocks: ChatBlock[], failed: boolean): ChatBlock[] {
  return blocks.map((block) => {
    if (block.type === "text" && block.stream_state === "streaming") {
      return { ...block, stream_state: (failed ? "failed" : "done") as TextBlock["stream_state"] };
    }
    if (block.type === "thinking" && block.stream_state === "streaming") {
      return { ...block, stream_state: "done" as const };
    }
    if (block.type === "permission" && (block.state === "pending" || block.state === "submitting")) {
      return { ...block, state: "interrupted" };
    }
    return block;
  });
}

function terminalBlockOf(item: ChatItem): TerminalBlock | null {
  const userText = terminalUserText(item.lifecycle, item.terminal?.stop_reason);
  if (userText === "" || item.terminal === undefined) return null;
  const id = `terminal:${item.reply_id ?? item.message_id}`;
  return {
    type: "terminal", id,
    finished_reason: item.terminal.finished_reason,
    stop_reason: item.terminal.stop_reason,
    user_text: userText,
    retryable: item.lifecycle === "error",
    ...(item.terminal.provider_error !== undefined
      ? { provider_error: item.terminal.provider_error }
      : {}),
  };
}

function upsertTerminal(items: ChatItem[], replyId: string): ChatItem[] {
  return patchItems(items, replyId, (item) => {
    const terminal = terminalBlockOf(item);
    const rest = item.blocks.filter(
      (block) => !(block.type === "terminal" && block.id === `terminal:${replyId}`),
    );
    return { ...item, blocks: terminal === null ? rest : [...rest, terminal] };
  });
}

function lifecycleOfFinished(reason: string): ChatLifecycle {
  switch (reason) {
    case "interrupted": return "interrupted";
    case "exceed_max_iters": return "stopped";
    case "error": return "error";
    case "expired": return "expired";
    default: return "completed";
  }
}

function toTerminal(
  items: ChatItem[], replyId: string, lifecycle: ChatLifecycle, reason: string, stopReason?: string,
): ChatItem[] {
  const settled = patchItems(items, replyId, (item) => ({
    ...item,
    lifecycle,
    terminal: { finished_reason: reason, ...(stopReason !== undefined ? { stop_reason: stopReason } : {}) },
    blocks: settleBlocks(item.blocks, lifecycle === "error"),
  }));
  return upsertTerminal(settled, replyId);
}

function upsertNotice(blocks: ChatBlock[], replyId: string, name: string, text: string, level: NoticeBlock["level"]): ChatBlock[] {
  const id = `${replyId}:${name}`;
  const block: NoticeBlock = { type: "notice", id, level, text };
  const index = indexOfBlock(blocks, (candidate) => candidate.type === "notice" && candidate.id === id);
  if (index === -1) return [...blocks, block];
  const next = [...blocks];
  next[index] = block;
  return next;
}

/** 权限决定 applied 证据（§10.2）：工具结果状态 → 权限块终态唯一权威实现。
 *
 * 运行时归并（UWorkChatProvider）与页面归并共用本函数；error/interrupted 同样是执行证据，
 * 必须结算权限块，否则块永停 submitting 并在失败回退后以「决定已派发」幽灵卡复活。 */
export function permissionStateFromToolResult(state: string): string | null {
  if (state === "denied") return "rejected";
  if (state === "interrupted") return "interrupted";
  if (state === "success" || state === "error" || state === "running" || state === "finished") return "allowed";
  return null;
}

/** 单信封 → 消息列表归并（纯函数）。 */
export function applyStreamEnvelope(state: ChatState, envelope: StreamEnvelope): ChatState {
  // 旧代际丢弃：已挂流后其他 stream_id 一律拒绝（切换/重连由消费方重置状态换新代际）
  if (state.streamId !== null && envelope.stream_id !== state.streamId) return state;
  // seq 去重：同代际内序号回放/重复不二次归并
  if (envelope.seq <= state.lastSeq) return state;

  const type = envelope.event.type;
  const base: ChatState = { ...state, streamId: envelope.stream_id, lastSeq: envelope.seq };

  if (type === "TRANSPORT_ERROR") {
    // 只改传输态；领域终态以权威事件为准（§6.4 断线表）
    return { ...base, transport: "offline" };
  }

  if (type === "CUSTOM:chat_dispatch_started") {
    const cmid = fieldOf(envelope, "client_message_id");
    const replyId = fieldOf(envelope, "reply_id");
    if (cmid === "" || replyId === "" || base.items.some((item) => item.reply_id === replyId)) {
      return base;
    }
    // 占位绑定：同 cmid 的 assistant 条目回填官方 ID（不新建气泡，§6.1）
    const withBinding = base.items.map((item) => (
      item.role === "assistant" && item.client_message_id === cmid && item.reply_id === undefined
        ? {
            ...item,
            reply_id: replyId,
            message_id: replyId,
            key: `reply:${replyId}`,
            lifecycle: item.lifecycle === "draft" ? ("running" as ChatLifecycle) : item.lifecycle,
          }
        : item
    ));
    const hasTarget = withBinding.some((item) => item.reply_id === replyId);
    return { ...base, items: hasTarget ? withBinding : ensureItem({ ...base, items: withBinding }, replyId) };
  }

  const replyId = typeof envelope.event.reply_id === "string" ? envelope.event.reply_id : "";
  if (replyId === "") return base;
  const items = ensureItem(base, replyId);

  switch (type) {
    case "REPLY_START": {
      // 同 ID 合成 REPLY_START 不清空块（§5.3）
      return { ...base, items: patchItems(items, replyId, (item) => ({
        ...item, lifecycle: item.lifecycle === "draft" ? "running" : item.lifecycle,
      })) };
    }
    case "TEXT_BLOCK_START": {
      const blockId = fieldOf(envelope, "block_id") || "text";
      return { ...base, items: patchBlocks(items, replyId, (blocks) => (
        indexOfBlock(blocks, (block) => block.type === "text" && block.id === blockId) !== -1
          ? blocks
          : [...blocks, { type: "text", id: blockId, markdown: "", stream_state: "streaming" } satisfies TextBlock]
      )) };
    }
    case "TEXT_BLOCK_DELTA": {
      const blockId = fieldOf(envelope, "block_id") || "text";
      const delta = typeof envelope.event.delta === "string" ? envelope.event.delta : "";
      return { ...base, items: patchBlocks(items, replyId, (blocks) => {
        const index = indexOfBlock(blocks, (block) => block.type === "text" && block.id === blockId);
        if (index === -1) {
          return [...blocks, { type: "text", id: blockId, markdown: delta, stream_state: "streaming" } satisfies TextBlock];
        }
        const next = [...blocks];
        const block = next[index] as TextBlock;
        next[index] = {
          ...block,
          markdown: block.markdown + delta,
          // 权限恢复续流：DELTA 到达即块重新在流式接收，从收口态拨回流式（复审 P2-4）
          stream_state: block.stream_state === "done" ? "streaming" : block.stream_state,
        };
        return next;
      }) };
    }
    case "TEXT_BLOCK_END": {
      const blockId = fieldOf(envelope, "block_id") || "text";
      return { ...base, items: patchBlocks(items, replyId, (blocks) => blocks.map((block) => (
        block.type === "text" && block.id === blockId && block.stream_state === "streaming"
          ? { ...block, stream_state: "done" as const }
          : block
      ))) };
    }
    case "THINKING_BLOCK_START":
    case "THINKING_BLOCK_DELTA":
    case "THINKING_BLOCK_END": {
      const blockId = fieldOf(envelope, "block_id") || "thinking";
      const delta = typeof envelope.event.delta === "string" ? envelope.event.delta : "";
      const end = type === "THINKING_BLOCK_END";
      return { ...base, items: patchBlocks(items, replyId, (blocks) => {
        const index = indexOfBlock(blocks, (block) => block.type === "thinking" && block.id === blockId);
        if (index === -1) {
          return [...blocks, {
            type: "thinking", id: blockId, text: delta,
            stream_state: end ? "done" : "streaming",
          } satisfies ThinkingBlock];
        }
        const next = [...blocks];
        const block = next[index] as ThinkingBlock;
        next[index] = { ...block, text: block.text + delta, stream_state: end ? "done" : block.stream_state };
        return next;
      }) };
    }
    case "TOOL_CALL_START": {
      const toolCallId = fieldOf(envelope, "tool_call_id");
      if (toolCallId === "") return base;
      return { ...base, items: patchBlocks(items, replyId, (blocks) => (
        indexOfBlock(blocks, (block) => block.type === "tool" && block.tool_call_id === toolCallId) !== -1
          ? blocks
          : [...blocks, {
              type: "tool", id: toolCallId, tool_call_id: toolCallId,
              title: fieldOf(envelope, "tool_call_name") || toolCallId,
              summary: "", state: "running",
            } satisfies ToolBlock]
      )) };
    }
    case "CUSTOM:chat_tool_summary": {
      const toolCallId = fieldOf(envelope, "tool_call_id");
      if (toolCallId === "") return base;
      return { ...base, items: patchBlocks(items, replyId, (blocks) => blocks.map((block) => (
        block.type === "tool" && block.tool_call_id === toolCallId
          ? {
              ...block,
              title: fieldOf(envelope, "title") || block.title,
              summary: fieldOf(envelope, "summary") || block.summary,
              state: fieldOf(envelope, "state") || block.state,
            }
          : block
      ))) };
    }
    case "CUSTOM:chat_tool_result_summary": {
      const toolCallId = fieldOf(envelope, "tool_call_id");
      const resultState = fieldOf(envelope, "state");
      const summary = fieldOf(envelope, "summary");
      if (toolCallId === "") return base;
      const resolved = permissionStateFromToolResult(resultState);
      return { ...base, items: patchBlocks(items, replyId, (blocks) => {
        const permissionResolved = resolved === null ? blocks : blocks.map((block) => (
          block.type === "permission" && block.tool_call_id === toolCallId
            && (block.state === "pending" || block.state === "submitting")
            ? { ...block, state: resolved }
            : block
        ));
        return permissionResolved.map((block) => (
          block.type === "tool" && block.tool_call_id === toolCallId
            ? { ...block, state: resultState !== "" ? resultState : block.state, ...(summary !== "" ? { result_summary: summary } : {}) }
            : block
        ));
      }) };
    }
    case "CUSTOM:chat_permission_request": {
      const requestId = fieldOf(envelope, "permission_request_id");
      const toolCallId = fieldOf(envelope, "tool_call_id");
      if (requestId === "" || toolCallId === "") return base;
      const block: PermissionBlock = {
        type: "permission", id: requestId, tool_call_id: toolCallId,
        permission_request_id: requestId,
        title: fieldOf(envelope, "title"),
        summary: fieldOf(envelope, "summary"),
        risk: fieldOf(envelope, "risk"),
        scope: fieldOf(envelope, "scope"),
        request_digest: fieldOf(envelope, "request_digest"),
        state: fieldOf(envelope, "state") === "denied" ? "denied" : "pending",
        expires_at: typeof envelope.event.expires_at === "string" ? envelope.event.expires_at : null,
      };
      return { ...base, items: patchBlocks(items, replyId, (blocks) => {
        const paused = pauseStreamingText(blocks);
        const index = indexOfBlock(
          paused, (candidate) => candidate.type === "permission" && candidate.permission_request_id === requestId,
        );
        return index === -1
          ? [...paused, block]
          : paused.map((candidate, position) => (position === index ? block : candidate));
      }).map((item) => (
        item.role === "assistant" && item.reply_id === replyId && item.lifecycle !== "admission_rejected"
          ? { ...item, lifecycle: "awaiting_permission" as ChatLifecycle }
          : item
      )) };
    }
    case "USER_CONFIRM_RESULT": {
      // 广播不等于 applied：只把本次提交的 pending 块（tool_call_ids 匹配）转 submitting，等工具结果
      // 证据（§10.2）；与运行时归并同口径——同轮仍有待决块保持等待，否则轮回到运行中
      const idSet = new Set(
        (Array.isArray(envelope.event.tool_call_ids) ? envelope.event.tool_call_ids : [])
          .filter((id): id is string => typeof id === "string"),
      );
      return { ...base, items: patchItems(items, replyId, (item) => {
        const flipped = item.blocks.map((block) => (
          block.type === "permission" && block.state === "pending" && idSet.has(block.tool_call_id)
            ? { ...block, state: "submitting" }
            : block
        ));
        const stillAwaiting = flipped.some(
          (block) => block.type === "permission" && block.state === "pending",
        );
        return {
          ...item,
          blocks: flipped,
          lifecycle: item.lifecycle === "awaiting_permission" && !stillAwaiting
            ? "running" as ChatLifecycle
            : item.lifecycle,
        };
      }) };
    }
    case "CUSTOM:chat_awaiting_external": {
      return { ...base, items: patchItems(items, replyId, (item) => ({
        ...item, lifecycle: "awaiting_external_result",
      })) };
    }
    case "CUSTOM:connector_degraded": {
      const value = eventValue(envelope);
      const connectors = Array.isArray(value.connectors) ? value.connectors : [];
      const names = connectors.flatMap((item) => {
        if (typeof item !== "object" || item === null) return [];
        const name = (item as Record<string, unknown>).name;
        return typeof name === "string" && name !== "" ? [name] : [];
      });
      const text = names.length > 0
        ? `以下连接器本轮不可用：${names.join("、")}`
        : "部分连接器本轮不可用，本轮继续。";
      return { ...base, items: patchBlocks(items, replyId, (blocks) => upsertNotice(
        blocks, replyId, "connector_degraded", text, "warning",
      )) };
    }
    case "CUSTOM:chat_admission_rejected": {
      const reason = fieldOf(envelope, "code") || "ADMISSION_REJECTED";
      return { ...base, items: toTerminal(items, replyId, "admission_rejected", "admission_rejected", reason) };
    }
    case "CUSTOM:chat_admission_unknown": {
      // 预检未知：领域 error＋账本 syncing；文案不出现「无费用」（§17 准入未知）。
      // 终态携业务码供「错误码→文案→重新核对」链路消费（不变量 10）。
      const settled = toTerminal(
        items, replyId, "error", "admission_unknown", "CHAT_ADMISSION_UNKNOWN",
      );
      return {
        ...base,
        billingSyncing: true,
        items: patchBlocks(settled, replyId, (blocks) => upsertNotice(
          blocks, replyId, "chat_admission_unknown", "暂无法确认准入与费用状态，请重新核对，请勿重复发送。", "warning",
        )),
      };
    }
    case "REPLY_END":
    case "EXCEED_MAX_ITERS":
    case "USER_INTERRUPT": {
      const reason = type === "REPLY_END"
        ? (typeof envelope.event.finished_reason === "string" ? envelope.event.finished_reason : "completed")
        : type === "EXCEED_MAX_ITERS" ? "exceed_max_iters" : "interrupted";
      return { ...base, items: toTerminal(items, replyId, lifecycleOfFinished(reason), reason) };
    }
    case "error":
    case "ERROR": {
      // admission_rejected 终态优先：通用 error 不覆盖（§8.3）
      const target = items.find((item) => item.reply_id === replyId);
      if (target?.lifecycle === "admission_rejected") return { ...base, items };
      const code = typeof envelope.event.code === "string" ? envelope.event.code : undefined;
      return { ...base, items: toTerminal(items, replyId, "error", "error", code) };
    }
    default: {
      if (!type.startsWith("CUSTOM:")) return { ...base, items };
      const name = type.slice("CUSTOM:".length);
      const notices: Record<string, { text: string; level: NoticeBlock["level"] }> = {
        chat_input_failed: { text: "输入未发送。", level: "warning" },
        chat_input_cancelled: { text: "输入已取消。", level: "info" },
        billing_stopped: { text: "因积分或额度停止，本轮已收尾。", level: "warning" },
        retrieval_failed: { text: "知识库检索失败，已跳过检索继续。", level: "warning" },
        retrieval_fatal: { text: "知识库检索已停止。", level: "warning" },
        rerank_failed: { text: "重排失败，已保留向量检索结果。", level: "warning" },
        context_compacted: { text: "已压缩历史，继续对话。", level: "info" },
        context_compaction_failed: { text: "历史压缩失败，请新建会话。", level: "warning" },
        assistant_output_rejected: { text: "本轮未产生有效回复。", level: "warning" },
      };
      const notice = notices[name];
      if (notice === undefined) return { ...base, items }; // 未知 CUSTOM 丢弃，不外发原始载荷
      return { ...base, items: patchBlocks(items, replyId, (blocks) => upsertNotice(
        blocks, replyId, name, notice.text, notice.level,
      )) };
    }
  }
}
