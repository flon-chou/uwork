// 内部边界一致性：真实内核帧逐帧归一后由**生产归并**（UWorkChatProvider.applyStreamEnvelope）消费。
// 影子归约器已删除，这里不再有平行实现可绿。

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeStreamEvent } from "../../../../shared/chat-events";
import { createProjectionState, projectRendererEvent } from "../../../../main/chat-event-projection";
import { applyStreamEnvelope, emptyStreamState } from "../chat/UWorkChatProvider";
import type { ChatStreamState } from "../chat/UWorkChatProvider";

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

function replay(streamId: string): ChatStreamState {
  return officialFrames().reduce((acc, item, index) => {
    const event = normalizeStreamEvent(item);
    if (event === null) return acc;
    expect(event).not.toHaveProperty("raw");
    return applyStreamEnvelope(acc, {
      stream_id: streamId, seq: index + 1, event_id: `e-${index}`, session_id: "s-1", event,
    });
  }, emptyStreamState());
}

describe("内部边界一致性", () => {
  it("真实内核帧逐帧归一后可由生产归并消费", () => {
    const state = replay("st-boundary");
    expect(state.messages).toHaveLength(1);
    const assistant = state.messages[0]?.message;
    expect(assistant?.lifecycle).toBe("completed");
    expect(assistant?.blocks.some(
      (block) => block.type === "text" && block.markdown.includes("fixture"),
    )).toBe(true);
  });

  it("渲染层归并不直接消费未投影的原始帧：工具块保留官方名称，原始输入/结果正文不进消息模型", () => {
    const frame = officialFrames().find((item) => item.type === "TOOL_CALL_START");
    expect(frame).toBeDefined();
    const event = normalizeStreamEvent(frame!);
    expect(event).toMatchObject({
      type: "TOOL_CALL_START",
      tool_call_id: expect.any(String),
      tool_call_name: "Read",
    });
    const rendered = JSON.stringify(replay("st-tool").messages);
    expect(rendered).toContain("\"title\":\"Read\"");
    expect(rendered).not.toContain("file_path");
    expect(rendered).not.toContain("fixture tool content");
  });

  it("工具结果经主进程投影逐帧进入消息模型：增量到达即可见，END 后为全文且不重复", () => {
    const projection = createProjectionState();
    const toolTextOf = (state: ChatStreamState): string | undefined => {
      const block = state.messages[0]?.message.blocks.find((item) => item.type === "tool");
      return (block as { result_text?: string } | undefined)?.result_text;
    };
    let state = emptyStreamState();
    let textAfterDelta: string | undefined;
    officialFrames().forEach((item, index) => {
      const event = normalizeStreamEvent(item);
      if (event === null) return;
      for (const safe of projectRendererEvent(event, projection)) {
        state = applyStreamEnvelope(state, {
          stream_id: "st-projected", seq: index + 1, event_id: `e-${index}`, session_id: "s-1", event: safe,
        });
      }
      if (event.type === "TOOL_RESULT_TEXT_DELTA") textAfterDelta = toolTextOf(state);
    });
    expect(textAfterDelta).toBe("     1\tfixture tool content");
    expect(toolTextOf(state)).toBe("     1\tfixture tool content");
  });
});
