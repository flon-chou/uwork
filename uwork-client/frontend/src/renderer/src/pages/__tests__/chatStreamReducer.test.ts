import { describe, expect, it } from "vitest";
import {
  appendUserMessage, applyStreamEvent, initialChatStreamState,
} from "../chatStreamReducer";
import type { StreamEvent } from "../chatStreamReducer";

const event = (type: string, extra: Partial<StreamEvent> = {}): StreamEvent => ({
  type, reply_id: "r1", raw: {}, ...extra,
});

describe("chatStreamReducer", () => {
  it("文本增量按 reply/block 归并，不产生重复气泡", () => {
    let state = applyStreamEvent(initialChatStreamState, event("REPLY_START"));
    state = applyStreamEvent(state, event("TEXT_BLOCK_DELTA", { block_id: "b1", delta: "你" }));
    state = applyStreamEvent(state, event("TEXT_BLOCK_DELTA", { block_id: "b1", delta: "好" }));
    expect(state.items).toHaveLength(1);
    expect(state.items[0].content).toBe("你好");
  });

  it("工具按 tool_call_id 归并，思考独立折叠", () => {
    let state = applyStreamEvent(initialChatStreamState, event("TOOL_CALL_START", {
      tool_call_id: "t1", raw: { name: "read_file" },
    }));
    state = applyStreamEvent(state, event("TOOL_CALL_END", { tool_call_id: "t1" }));
    state = applyStreamEvent(state, event("THINKING_BLOCK_DELTA", { block_id: "th1", delta: "想" }));
    expect(state.items).toHaveLength(2);
    expect(state.items[0]).toMatchObject({ key: "r1:t1", variant: "tool" });
    expect(state.items[1]).toMatchObject({ key: "r1:th1", variant: "thinking" });
  });

  it.each([
    ["completed", ""], ["interrupted", "已打断"],
    ["partial_round", "提前结束"], ["error", "失败"],
  ])("REPLY_END %s 是唯一正常收尾", (reason, label) => {
    let state = appendUserMessage(initialChatStreamState, "问题");
    state = applyStreamEvent(state, event("REPLY_START"));
    state = applyStreamEvent(state, event("TEXT_BLOCK_DELTA", { delta: "回复" }));
    state = applyStreamEvent(state, event("REPLY_END", { finished_reason: reason }));
    expect(state.running).toBe(false);
    expect(state.finishedReason).toBe(reason);
    if (label !== "") expect(state.items.at(-1)?.content).toContain(label);
  });

  it("历史已有 reply 时重放增量更新原项而不重复", () => {
    const history = { ...initialChatStreamState, items: [{
      key: "r1:b1", role: "assistant" as const, content: "已有",
    }] };
    const state = applyStreamEvent(history, event("TEXT_BLOCK_DELTA", { block_id: "b1", delta: "增量" }));
    expect(state.items).toHaveLength(1);
    expect(state.items[0].content).toBe("已有增量");
  });

  it("REQUIRE_USER_CONFIRM 只进入暂停态，不生成允许/拒绝动作", () => {
    const state = applyStreamEvent(initialChatStreamState, event("REQUIRE_USER_CONFIRM"));
    expect(state.awaitingConfirmation).toBe(true);
    expect(state.items).toHaveLength(0);
  });

  it("检索、重排、压缩和输入失败有显式提示", () => {
    let state = applyStreamEvent(initialChatStreamState, event("CUSTOM:retrieval_failed"));
    state = applyStreamEvent(state, event("CUSTOM:rerank_failed"));
    state = applyStreamEvent(state, event("CUSTOM:context_compacted", { value: { compressed_count: 3 } }));
    state = applyStreamEvent(state, event("CUSTOM:chat_input_failed", { value: { detail: "未发送" } }));
    expect(state.items.map((item) => item.content)).toEqual([
      "知识库检索失败", "重排失败，已保留向量检索结果", "已压缩 3 条历史", "未发送",
    ]);
  });
});
