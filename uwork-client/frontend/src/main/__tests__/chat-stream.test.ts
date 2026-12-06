// 聊天窗口重设计 Task 10：官方 SSE 解析看守（夹具不动）＋StreamEnvelope 信封与投影。

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  createChatEnvelope,
  normalizeStreamEvent,
  parseEventStream,
  type StreamEvent,
} from "../chat-stream";
import { createProjectionState, projectRendererEvent } from "../chat-event-projection";

const fixture = readFileSync(path.join(__dirname, "fixtures/official-stream-frames.sse"), "utf8");

async function collect(chunks: Uint8Array[]): Promise<StreamEvent[]> {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  const events: StreamEvent[] = [];
  await parseEventStream(body, { onEvent: (event) => events.push(event) });
  return events;
}

describe("官方 SSE 适配", () => {
  it("跨任意分块边界解析且注释心跳不产生事件", async () => {
    const bytes = new TextEncoder().encode(fixture);
    const chunks: Uint8Array[] = [];
    for (let index = 0; index < bytes.length; index += 7) {
      chunks.push(bytes.slice(index, index + 7));
    }
    const events = await collect(chunks);
    expect(events.map((event) => event.type)).toEqual([
      "CUSTOM:chat_input_started", "REPLY_START", "CUSTOM:chat_dispatch_started",
      "CUSTOM:chat_monitor_updated", "HINT_BLOCK", "MODEL_CALL_START",
      "TOOL_CALL_START", "TOOL_CALL_DELTA", "TOOL_CALL_END", "MODEL_CALL_END",
      "TOOL_RESULT_START", "CUSTOM:chat_monitor_updated", "TOOL_RESULT_TEXT_DELTA",
      "TOOL_RESULT_END", "MODEL_CALL_START",
      "TEXT_BLOCK_START", "TEXT_BLOCK_DELTA", "TEXT_BLOCK_END", "MODEL_CALL_END", "REPLY_END",
    ]);
    expect(events.find((event) => event.type === "TEXT_BLOCK_DELTA"))
      .toMatchObject({ block_id: "<block-id>", delta: "fixture" });
  });

  it("非法 JSON 显式归入传输错误，不静默丢帧", async () => {
    const events = await collect([new TextEncoder().encode("data: {bad}\n\n")]);
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe("TRANSPORT_ERROR");
  });

  it("信封携带代际身份且事件不含 raw", () => {
    const event = normalizeStreamEvent({ type: "TEXT_BLOCK_DELTA", reply_id: "r1", block_id: "b1", delta: "x" })!;
    const envelope = createChatEnvelope("sess-1", "stream-1", 3, event);
    expect(envelope).toMatchObject({
      stream_id: "stream-1", seq: 3, session_id: "sess-1",
      event: { type: "TEXT_BLOCK_DELTA", reply_id: "r1", block_id: "b1", delta: "x" },
    });
    expect(envelope.event).not.toHaveProperty("raw");
    expect(envelope.event_id).toMatch(/^[0-9a-f]{64}$/);
  });

  it("信封事件过投影后原始工具载荷不出现在序列化结果", () => {
    const state = createProjectionState();
    const raw = normalizeStreamEvent({
      type: "TOOL_CALL_DELTA", reply_id: "r1", tool_call_id: "t1",
      delta: '{"file_path":"/tmp/secret.txt"}',
    })!;
    const projected = projectRendererEvent(raw, state);
    expect(projected).toEqual([]);
    expect(JSON.stringify(projected)).not.toContain("/tmp/secret.txt");
  });

  it("CUSTOM 按 name/value 归一，未知类型保留原始帧", () => {
    expect(normalizeStreamEvent({ type: "CUSTOM", name: "retrieval_failed", value: { kb: "a" } }))
      .toMatchObject({ type: "CUSTOM:retrieval_failed", name: "retrieval_failed", value: { kb: "a" } });
    expect(normalizeStreamEvent({ type: "HINT_BLOCK" })?.type).toBe("HINT_BLOCK");
    expect(normalizeStreamEvent(null)).toBeNull();
  });
});
