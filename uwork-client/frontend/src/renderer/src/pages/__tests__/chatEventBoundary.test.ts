// Task 12 迁移（计划 §14 Step6）：内部边界一致性改走 applyStreamEnvelope（页面权威归并）。

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeStreamEvent } from "../../../../shared/chat-events";
import { applyStreamEnvelope, initialChatState } from "../chat/reduce";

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
    let seq = 0;
    for (const frame of officialFrames()) {
      const event = normalizeStreamEvent(frame);
      expect(event).not.toBeNull();
      expect(event).not.toHaveProperty("raw");
      seq += 1;
      state = applyStreamEnvelope(state, {
        stream_id: "st-boundary", seq, event_id: `e-${seq}`, session_id: "s-1", event: event!,
      });
    }
    expect(state.items).toHaveLength(1);
    const assistant = state.items[0];
    expect(assistant.lifecycle).toBe("completed");
    expect(assistant.blocks.some((block) => block.type === "text" && block.markdown.includes("fixture"))).toBe(true);
  });

  it("工具帧保留官方名称并生成工具块；原始输入/结果正文不进入消息模型", () => {
    const frame = officialFrames().find((item) => item.type === "TOOL_CALL_START");
    expect(frame).toBeDefined();
    const event = normalizeStreamEvent(frame);
    expect(event).toMatchObject({
      type: "TOOL_CALL_START",
      tool_call_id: expect.any(String),
      tool_call_name: "Read",
    });
    const state = applyStreamEnvelope(initialChatState, {
      stream_id: "st-tool", seq: 1, event_id: "e-1", session_id: "s-1", event: event!,
    });
    expect(state.items[0]?.blocks[0]).toMatchObject({ type: "tool", title: "Read" });
    // 原始 TOOL_CALL_DELTA/TOOL_RESULT_TEXT_DELTA 正文被丢弃
    const full = officialFrames().reduce((acc, item, index) => {
      const normalized = normalizeStreamEvent(item);
      return normalized === null
        ? acc
        : applyStreamEnvelope(acc, {
            stream_id: "st-tool", seq: index + 1, event_id: `e-${index}`, session_id: "s-1", event: normalized,
          });
    }, initialChatState);
    const rendered = JSON.stringify(full.items);
    expect(rendered).not.toContain("file_path");
    expect(rendered).not.toContain("fixture tool content");
  });
});
