// Task 11 红测（计划 Step 1 形状保留）：占位归并 chat_dispatch_started 不建第二气泡、
// provider 不重试 unknown dispatch。实现落地于 ../UWorkChatProvider.ts 与 ../ipcSseFetch.ts。

import { XRequest } from "@ant-design/x-sdk";
import { waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { StreamEnvelope } from "../../../../../shared/chat-events";
import { ipcSseFetch } from "../ipcSseFetch";
import {
  applyMessageEnvelope, applyStreamEnvelope, emptyStreamState, localUserMessage,
  requestPlaceholder, UWorkChatProvider,
} from "../UWorkChatProvider";
import type { ChatMessage, ChatStreamState } from "../UWorkChatProvider";

const CMID = "11111111-1111-4111-8111-111111111111";

function envelope(seq: number, event: StreamEnvelope["event"]): StreamEnvelope {
  return { stream_id: "stream-1", seq, event_id: `event-${seq}`, session_id: "s-1", event };
}

function stateOf(...messages: ChatMessage[]): ChatStreamState {
  return { ...emptyStreamState(), messages: messages.map((message) => ({ id: message.message_id, message, status: "local" })) };
}

function assistantWithReply(replyId: string, lifecycle = "running"): ChatMessage {
  return {
    schema_version: 1, message_id: replyId, reply_id: replyId, role: "assistant",
    lifecycle, blocks: [], transport: "connected",
  };
}

const DISPATCH_EVENT = {
  type: "CUSTOM:chat_dispatch_started", reply_id: "r-1",
  value: { client_message_id: CMID, reply_id: "r-1" },
} as const;

describe("UWorkChatProvider 检索来源归并", () => {
  it("经 relay 信封路由：dispatch_started 建立映射后 retrieval_hits 归并到对应回复", () => {
    const input = { client_message_id: CMID, text: "hello", modelId: "m-1", attachmentIds: [] };
    let state = stateOf(localUserMessage(input), requestPlaceholder(input));
    state = applyStreamEnvelope(state, envelope(1, DISPATCH_EVENT));
    const hit = {
      kb_id: "kb-1", kb_name: "甲库", document_id: "doc-1", filename: "通知.md",
      chunk_index: 0, total_chunks: 1, score: 0.9, snippet: "命中片段",
    };
    state = applyStreamEnvelope(state, envelope(2, {
      type: "CUSTOM:retrieval_hits", reply_id: "r-1", value: { hits: [hit] },
    }));
    const assistant = state.messages.find((info) => info.message.role === "assistant")?.message;
    const sources = assistant?.blocks.filter((block) => block.type === "sources") ?? [];
    expect(sources).toHaveLength(1);
  });

  it("同一回复多次 retrieval_hits 归并为单一来源块并按库/文档/块去重", () => {
    const hit = (overrides: Record<string, unknown> = {}) => ({
      kb_id: "kb-1", kb_name: "甲库", document_id: "doc-1", filename: "通知.md",
      chunk_index: 0, total_chunks: 1, score: 0.9, snippet: "命中片段", ...overrides,
    });
    let message: ChatMessage = assistantWithReply("r-1");
    const apply = (hits: unknown[]) => {
      message = applyMessageEnvelope(message, envelope(1, {
        type: "CUSTOM:retrieval_hits", reply_id: "r-1", value: { hits },
      }));
    };
    apply([hit()]);
    apply([hit(), hit({ document_id: "doc-2", filename: "批复.md", snippet: "第二段" })]);
    const blocks = message.blocks.filter((block) => block.type === "sources");
    expect(blocks).toHaveLength(1);
    const sources = blocks[0] as { type: "sources"; hits: Array<{ document_id: string }> };
    expect(sources.hits.map((item) => item.document_id)).toEqual(["doc-1", "doc-2"]);
  });
});

describe("UWorkChatProvider", () => {
  it("工具结果按单一权威结算权限块：error/interrupted 也必结算（防幽灵卡）", () => {
    const permission = (state: string) => ({
      type: "permission" as const, id: "p1", tool_call_id: "t1", permission_request_id: "p1",
      title: "读取文件", summary: "读取", risk: "低", scope: "本次",
      request_digest: "d1", state,
    });
    const settle = (resultState: string, blockState = "submitting") => applyMessageEnvelope({
      schema_version: 1, message_id: "r-1", reply_id: "r-1", role: "assistant" as const,
      lifecycle: "awaiting_permission", blocks: [permission(blockState)],
      transport: "connected" as const,
    }, envelope(1, {
      type: "CUSTOM:chat_tool_result_summary", reply_id: "r-1", tool_call_id: "t1",
      state: resultState, summary: "工具结果",
    }));
    const stateOf = (message: ChatMessage): string => (message.blocks[0] as { state: string }).state;
    // success/error/running/finished 都是执行证据（工具已进入执行），权限块终态一律 allowed；
    // interrupted 是轮级打断，denied 是策略拒绝
    expect(stateOf(settle("success"))).toBe("allowed");
    expect(stateOf(settle("error"))).toBe("allowed");
    expect(stateOf(settle("running"))).toBe("allowed");
    expect(stateOf(settle("finished"))).toBe("allowed");
    expect(stateOf(settle("interrupted"))).toBe("interrupted");
    expect(stateOf(settle("denied", "pending"))).toBe("rejected");
    // 契约外状态不结算：卡片保持原态等待证据
    expect(stateOf(settle("unknown_state"))).toBe("submitting");
  });

  it("placeholder merges dispatch start instead of creating a second bubble", () => {
    const placeholder = requestPlaceholder({
      client_message_id: CMID, text: "hello", modelId: "m-1", attachmentIds: [],
    });
    const started = applyMessageEnvelope(placeholder, {
      stream_id: "stream-1", seq: 1, event_id: "event-1", session_id: "s-1",
      event: {
        type: "CUSTOM:chat_dispatch_started", reply_id: "r-1",
        value: { client_message_id: CMID, reply_id: "r-1" },
      },
    });

    expect(started.reply_id).toBe("r-1");
    expect(started.message_id).toBe("r-1");
    expect(started.client_message_id).toBe(CMID);
    expect(placeholder.reply_id).toBeUndefined();
  });

  it("dispatch_started 只回填 assistant 占位，不污染同 cmid 的 user 消息（P0-1）", () => {
    const input = { client_message_id: CMID, text: "hello", modelId: "m-1", attachmentIds: [] };
    const state = stateOf(localUserMessage(input), requestPlaceholder(input));
    const merged = applyStreamEnvelope(state, envelope(1, DISPATCH_EVENT));

    const user = merged.messages[0]?.message;
    expect(user?.role).toBe("user");
    expect(user?.reply_id).toBeUndefined(); // user 气泡不被回填
    expect(user?.message_id).toBe(`local_${CMID}`);
    expect(user?.blocks).toHaveLength(1); // 正文块不被复制
    const assistant = merged.messages[1]?.message;
    expect(assistant?.role).toBe("assistant");
    expect(assistant?.reply_id).toBe("r-1");

    // 后续按 reply_id 路由的块事件不再命中 user 气泡
    const delta = applyStreamEnvelope(merged, envelope(2, {
      type: "TEXT_BLOCK_START", reply_id: "r-1", block_id: "b-1",
    }));
    expect(delta.messages[0]?.message.blocks).toHaveLength(1);
    expect(delta.messages[1]?.message.blocks).toHaveLength(1);
  });

  it("官方 error 终态不覆盖 admission_rejected（守卫补测）", () => {
    const message = assistantWithReply("r-1", "admission_rejected");
    const after = applyMessageEnvelope(message, envelope(1, {
      type: "error", reply_id: "r-1", code: "OFFICIAL_ERROR", message: "boom",
    }));
    expect(after.lifecycle).toBe("admission_rejected");
    expect(after.terminal).toBeUndefined();
  });

  it("connector_degraded 不再落轮内 notice（告警改由任务监控面板承载）", () => {
    let state = stateOf(assistantWithReply("r-1"));
    state = applyStreamEnvelope(state, envelope(1, {
      type: "CUSTOM:connector_degraded",
      reply_id: "r-1",
      value: {
        session_id: "s-1", reply_id: "r-1",
        connectors: [{ capability_id: "cccccccccccc", name: "文档库", reason: "连接超时" }],
      },
    }));
    const message = state.messages[0]?.message;
    expect(message?.lifecycle).toBe("running");
    expect(message?.blocks.filter((block) => block.type === "notice")).toEqual([]);
  });

  it("applyStreamEnvelope 块归并：TEXT_BLOCK_DELTA 累积到同块（补测）", () => {
    let state = stateOf(assistantWithReply("r-1"));
    state = applyStreamEnvelope(state, envelope(1, { type: "TEXT_BLOCK_START", reply_id: "r-1", block_id: "b-1" }));
    state = applyStreamEnvelope(state, envelope(2, { type: "TEXT_BLOCK_DELTA", reply_id: "r-1", block_id: "b-1", delta: "he" }));
    state = applyStreamEnvelope(state, envelope(3, { type: "TEXT_BLOCK_DELTA", reply_id: "r-1", block_id: "b-1", delta: "llo" }));
    const blocks = state.messages[0]?.message.blocks ?? [];
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ type: "text", id: "b-1", markdown: "hello" });
  });

  it("dispatch 缺失时第二个无主事件收养到草稿占位并回放（二轮兜底）", () => {
    const placeholder = requestPlaceholder({
      client_message_id: CMID, text: "hello", modelId: "m-1", attachmentIds: [],
    });
    let state = stateOf(localUserMessage({ client_message_id: CMID, text: "hello" }), placeholder);
    state = applyStreamEnvelope(state, envelope(1, { type: "REPLY_START", reply_id: "r-9" }));
    expect(state.messages[1]?.message.reply_id).toBeUndefined(); // 首个无主事件仍暂存
    state = applyStreamEnvelope(state, envelope(2, {
      type: "TEXT_BLOCK_START", reply_id: "r-9", block_id: "b-9",
    }));
    const adopted = state.messages[1]?.message;
    expect(adopted?.reply_id).toBe("r-9");
    expect(adopted?.blocks).toHaveLength(1); // 缓冲事件回放
    expect(state.pendingByReply["r-9"]).toBeUndefined();
  });

  it("权限请求作为首个无主事件立即收养（刷新后才出现的问题兜底）", () => {
    let state = emptyStreamState();
    state = applyStreamEnvelope(state, envelope(1, {
      type: "CUSTOM:chat_permission_request", reply_id: "r-8",
      permission_request_id: "p1", tool_call_id: "t1", request_digest: "d1",
      title: "读取文件", summary: "读取文件（已脱敏）", risk: "低", scope: "本次",
    }));
    expect(state.messages).toHaveLength(1);
    const message = state.messages[0]?.message;
    expect(message?.reply_id).toBe("r-8");
    expect(message?.lifecycle).toBe("awaiting_permission");
    expect(message?.blocks.some((block) => block.type === "permission")).toBe(true);
    expect(state.pendingByReply["r-8"]).toBeUndefined();
  });

  it("无占位时无主终态直接收养为助手消息（错误终态也可显示）", () => {
    let state = emptyStreamState();
    state = applyStreamEnvelope(state, envelope(1, {
      type: "REPLY_END", reply_id: "r-7", finished_reason: "error",
    }));
    expect(state.messages).toHaveLength(1);
    expect(state.messages[0]?.message).toMatchObject({ role: "assistant", reply_id: "r-7", lifecycle: "error" });
  });

  it("pendingByReply 暂存上限 1000，超限丢最旧（P2②）", () => {
    let state = emptyStreamState();
    for (let i = 0; i < 1001; i += 1) {
      state = applyStreamEnvelope(state, envelope(i + 1, { type: "REPLY_START", reply_id: `r-${i}` }));
    }
    expect(state.pendingByReply["r-0"]).toBeUndefined(); // 最旧被丢
    const total = Object.values(state.pendingByReply).reduce((sum, list) => sum + list.length, 0);
    expect(total).toBeLessThanOrEqual(1000);
  });

  it("dispatch 缺失时首个 reply 事件绑定等待器，REPLY_END 正常解除（二轮兜底）", async () => {
    const send = vi.fn().mockResolvedValue({
      status: 200, body: { status: "accepted", session_id: "s-1", agent_id: "a-1" },
    });
    const fetch = ipcSseFetch({ send, attachSession: vi.fn().mockResolvedValue(undefined), onEvent: vi.fn() });
    const responsePromise = fetch("uwork://chat", {
      body: JSON.stringify({ client_message_id: CMID }),
    });
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    fetch.onEvent(envelope(1, {
      type: "TEXT_BLOCK_DELTA", reply_id: "r-9", block_id: "b-1", delta: "he",
    }));
    fetch.onEvent(envelope(2, { type: "REPLY_END", reply_id: "r-9", finished_reason: "completed" }));
    const response = await responsePromise;
    expect(response.status).toBe(200);
  });

  it("provider does not retry an unknown dispatch", async () => {
    const send = vi.fn().mockRejectedValue(new Error("lost"));
    const onEvent = vi.fn();
    const fetch = ipcSseFetch({ send, attachSession: vi.fn(), onEvent });
    const provider = new UWorkChatProvider({
      request: XRequest("uwork://chat", { manual: true, fetch, retryTimes: 0 }),
    });

    provider.request.run({
      client_message_id: CMID, text: "hello", modelId: "m-1", attachmentIds: [],
    });
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    // 失败直达 onError：给官方重试窗口留两拍后仍只调用一次（unknown 不重试）
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("error 终态事件解除终态等待器并返回 REQUEST_COMPLETE（P2③防御）", async () => {
    const send = vi.fn(async (input: { client_message_id: string }) => ({
      status: 200,
      body: { status: "accepted", session_id: "sess-1", agent_id: "agent-1", client_message_id: input.client_message_id },
    }));
    const attachSession = vi.fn().mockResolvedValue(undefined);
    const fetch = ipcSseFetch({ send, attachSession, onEvent: vi.fn() });
    const pending = fetch("uwork://chat", { body: JSON.stringify({ client_message_id: CMID }) });
    fetch.onEvent(envelope(1, DISPATCH_EVENT));
    fetch.onEvent(envelope(2, { type: "error", reply_id: "r-1", code: "OFFICIAL_ERROR", message: "boom" }));
    const response = await pending;
    expect(response).toBeInstanceOf(Response);
    expect(await response.text()).toContain("REQUEST_COMPLETE");
  });
});

// ---------------------------------------------------------------------------
// 五轮反馈：chat_awaiting_external 携 AskUser 载荷 → ask 待答块
// ---------------------------------------------------------------------------

describe("AskUser ask 块归并（五轮反馈）", () => {
  it("asks 载荷 → ask pending 块＋lifecycle awaiting_external_result", () => {
    let state = emptyStreamState();
    state = applyStreamEnvelope(state, envelope(1, { type: "REPLY_START", reply_id: "r-9", session_id: "s-1", name: "a1" }));
    state = applyStreamEnvelope(state, envelope(2, {
      type: "CUSTOM:chat_awaiting_external", reply_id: "r-9",
      asks: [{
        tool_call_id: "t9",
        questions: [{
          question: "选哪个方案？", header: "方案", context: null,
          options: [{ label: "A", description: "方案A" }, { label: "B", description: "方案B" }],
          multi_select: false,
        }],
      }],
    }));
    const message = state.messages[0]?.message;
    expect(message?.lifecycle).toBe("awaiting_external_result");
    const ask = message?.blocks.find((block) => block.type === "ask");
    expect(ask).toBeDefined();
    expect(ask).toMatchObject({
      type: "ask", tool_call_id: "t9", state: "pending",
      questions: [expect.objectContaining({ question: "选哪个方案？", header: "方案" })],
    });
  });

  it("success 工具结果收口 answered＋安全 answers；error 保真不标已答", () => {
    let state = emptyStreamState();
    state = applyStreamEnvelope(state, envelope(1, {
      type: "CUSTOM:chat_awaiting_external", reply_id: "r-9",
      asks: [{ tool_call_id: "t9", questions: [{
        question: "选哪个方案？", header: "方案", context: null,
        options: [{ label: "A", description: "方案A" }], multi_select: false,
      }] }],
    }));
    state = applyStreamEnvelope(state, envelope(2, {
      type: "CUSTOM:chat_tool_result_summary", reply_id: "r-9", tool_call_id: "t9",
      state: "success", summary: "ok",
      answers: [{ question: "选哪个方案？", selected: ["A"], other: null, secret: "drop" }],
    }));
    let ask = state.messages[0]?.message.blocks.find((block) => block.type === "ask");
    expect(ask).toMatchObject({
      state: "answered",
      answers: [{ question: "选哪个方案？", selected: ["A"], other: null }],
    });
    expect(JSON.stringify(ask)).not.toContain("secret");

    let failed = emptyStreamState();
    failed = applyStreamEnvelope(failed, envelope(1, {
      type: "CUSTOM:chat_awaiting_external", reply_id: "r-8",
      asks: [{ tool_call_id: "t8", questions: [{
        question: "选哪个？", header: "方案", context: null,
        options: [{ label: "A", description: "方案A" }], multi_select: false,
      }] }],
    }));
    failed = applyStreamEnvelope(failed, envelope(2, {
      type: "CUSTOM:chat_tool_result_summary", reply_id: "r-8", tool_call_id: "t8",
      state: "error", summary: "fail",
    }));
    ask = failed.messages[0]?.message.blocks.find((block) => block.type === "ask");
    expect(ask).toMatchObject({ state: "error" });
    expect(ask).not.toMatchObject({ state: "answered" });
  });

  it("EXTERNAL_EXECUTION_RESULT success 先到也收口 answered，重复工具结果幂等", () => {
    let state = emptyStreamState();
    state = applyStreamEnvelope(state, envelope(1, {
      type: "CUSTOM:chat_awaiting_external", reply_id: "r-9",
      asks: [{ tool_call_id: "t9", questions: [{
        question: "选哪个方案？", header: "方案", context: null,
        options: [{ label: "A", description: "方案A" }], multi_select: false,
      }] }],
    }));
    state = applyStreamEnvelope(state, envelope(2, {
      type: "EXTERNAL_EXECUTION_RESULT", reply_id: "r-9",
      execution_results: [{
        id: "t9", name: "AskUser", state: "success",
        answers: [{ question: "选哪个方案？", selected: ["A"], other: null }],
      }],
    }));
    state = applyStreamEnvelope(state, envelope(3, {
      type: "CUSTOM:chat_tool_result_summary", reply_id: "r-9", tool_call_id: "t9",
      state: "success", summary: "ok",
    }));
    const ask = state.messages[0]?.message.blocks.find((block) => block.type === "ask");
    expect(ask).toMatchObject({ state: "answered" });
  });

  it("已答后重复 awaiting_external 不把 ask 回退 pending", () => {
    const askEvent = {
      type: "CUSTOM:chat_awaiting_external", reply_id: "r-9",
      asks: [{ tool_call_id: "t9", questions: [{
        question: "选哪个方案？", header: "方案", context: null,
        options: [{ label: "A", description: "方案A" }], multi_select: false,
      }] }],
    } as const;
    let state = emptyStreamState();
    state = applyStreamEnvelope(state, envelope(1, askEvent));
    state = applyStreamEnvelope(state, envelope(2, {
      type: "CUSTOM:chat_tool_result_summary", reply_id: "r-9", tool_call_id: "t9",
      state: "success", summary: "ok",
    }));
    state = applyStreamEnvelope(state, envelope(3, askEvent));
    const ask = state.messages[0]?.message.blocks.find((block) => block.type === "ask");
    expect(ask).toMatchObject({ state: "answered" });
  });

  it("无 asks 的外部等待维持仅 lifecycle 迁移（兼容非 AskUser external）", () => {
    let state = emptyStreamState();
    state = applyStreamEnvelope(state, envelope(1, { type: "REPLY_START", reply_id: "r-9", session_id: "s-1", name: "a1" }));
    state = applyStreamEnvelope(state, envelope(2, {
      type: "CUSTOM:chat_awaiting_external", reply_id: "r-9",
    }));
    const message = state.messages[0]?.message;
    expect(message?.lifecycle).toBe("awaiting_external_result");
    expect(message?.blocks.some((block) => block.type === "ask")).toBe(false);
  });

  it("工具结果增量逐帧拼接，END 全量摘要幂等覆盖", () => {
    let state = applyStreamEnvelope(emptyStreamState(), envelope(1, {
      type: "TOOL_CALL_START", reply_id: "r-1", tool_call_id: "t1", tool_call_name: "Read",
    }));
    state = applyStreamEnvelope(state, envelope(2, {
      type: "CUSTOM:chat_tool_result_delta", reply_id: "r-1", tool_call_id: "t1", delta: "第一行",
    }));
    state = applyStreamEnvelope(state, envelope(3, {
      type: "CUSTOM:chat_tool_result_delta", reply_id: "r-1", tool_call_id: "t1", delta: "第二行",
    }));
    const toolOf = (value: ReturnType<typeof applyStreamEnvelope>) =>
      value.messages[0]?.message.blocks.find((block) => block.type === "tool");
    expect(toolOf(state)).toMatchObject({ result_text: "第一行第二行" });
    state = applyStreamEnvelope(state, envelope(4, {
      type: "CUSTOM:chat_tool_result_summary", reply_id: "r-1", tool_call_id: "t1",
      state: "success", summary: "完成", result_text: "第一行第二行",
    }));
    expect(toolOf(state)).toMatchObject({ state: "success", result_text: "第一行第二行" });
  });
});

// ---------------------------------------------------------------------------
// 总是允许：权限请求块透传官方建议规则安全子集（D4）
// ---------------------------------------------------------------------------

describe("权限块 suggested_rules", () => {
  function permissionRequestWith(rules: unknown): ChatStreamState {
    let state = emptyStreamState();
    state = applyStreamEnvelope(state, envelope(1, { type: "REPLY_START", reply_id: "r-9" }));
    return applyStreamEnvelope(state, envelope(2, {
      type: "CUSTOM:chat_permission_request", reply_id: "r-9",
      permission_request_id: "p1", tool_call_id: "t1", request_digest: "d1", title: "读取文件",
      suggested_rules: rules,
    }));
  }

  it("保留官方四字段 {tool_name, rule_content, behavior, source}，非法项丢弃、扩展键剥除", () => {
    const state = permissionRequestWith([
      { tool_name: "Read", rule_content: "/w/**", behavior: "allow", source: "suggested" },
      { tool_name: "Read", rule_content: null, behavior: "allow", source: "suggested" },
      { tool_name: "Read", rule_content: "/w/**", behavior: "allow" }, // 缺 source：非法
      { tool_name: "", behavior: "allow", source: "suggested" }, // 缺 tool_name：非法
      { tool_name: "Bash", rule_content: "npm", behavior: "", source: "suggested" }, // 缺 behavior：非法
      { tool_name: "Read", rule_content: "/w/**", behavior: "allow", source: "suggested", extra: "x" },
      "junk",
    ]);
    const block = state.messages[0]?.message.blocks.find((item) => item.type === "permission");
    expect(block).toMatchObject({
      suggested_rules: [
        { tool_name: "Read", rule_content: "/w/**", behavior: "allow", source: "suggested" },
        { tool_name: "Read", rule_content: null, behavior: "allow", source: "suggested" },
        { tool_name: "Read", rule_content: "/w/**", behavior: "allow", source: "suggested" },
      ],
    });
    expect(JSON.stringify(block)).not.toContain('"extra"');
  });

  it("无建议规则时块不带该字段（卡面维持两键）", () => {
    const state = permissionRequestWith(undefined);
    const block = state.messages[0]?.message.blocks.find((item) => item.type === "permission");
    expect(block).toBeDefined();
    expect(block).not.toHaveProperty("suggested_rules");
  });
});
