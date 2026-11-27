import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeStreamEvent } from "../../../../shared/chat-events";
import { initialChatState, reduce } from "../chat/reduce";

const fixture = readFileSync(
  path.join(__dirname, "../../../../main/__tests__/fixtures/official-stream-frames.sse"),
  "utf8",
);

function officialFrames(): Record<string, unknown>[] {
  return fixture.split("\n\n").flatMap((block) => {
    const data = block.split("\n").find((line) => line.startsWith("data:"))?.slice(5).trim();
    return data && data !== "[DONE]" ? [JSON.parse(data) as Record<string, unknown>] : [];
  });
}

describe("内部边界一致性", () => {
  it("真实内核帧逐帧归一后可由渲染归约器消费", () => {
    let state = initialChatState;
    for (const frame of officialFrames()) {
      const event = normalizeStreamEvent(frame);
      expect(event).not.toBeNull();
      expect(event).not.toHaveProperty("raw");
      state = reduce(state, event!);
    }
    expect(state.running).toBe(false);
    expect(state.items.some((item) => item.blocks.some((block) => block.type === "text" && block.markdown.includes("fixture")))).toBe(true);
  });

  it("工具帧保留官方名称并生成工具块", () => {
    const frame = officialFrames().find((item) => item.type === "TOOL_CALL_START");
    expect(frame).toBeDefined();
    const event = normalizeStreamEvent(frame);
    expect(event).toMatchObject({
      type: "TOOL_CALL_START",
      tool_call_id: expect.any(String),
      tool_call_name: "Read",
    });
    const state = reduce(initialChatState, event!);
    expect(state.items[0]?.blocks[0]).toMatchObject({ type: "tool", call: { name: "Read" } });
  });
});
