import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createChatEventEnvelope, normalizeStreamEvent, parseEventStream, type StreamEvent } from "../chat-stream";

const fixture = readFileSync(path.join(__dirname, "fixtures/official-stream-frames.sse"), "utf8");

async function collect(chunks: Uint8Array[]): Promise<StreamEvent[]> {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  const events: StreamEvent[] = [];
  await parseEventStream(body, (event) => events.push(event));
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
      "CUSTOM:chat_input_started", "REPLY_START", "HINT_BLOCK", "MODEL_CALL_START",
      "TOOL_CALL_START", "TOOL_CALL_DELTA", "TOOL_CALL_END", "MODEL_CALL_END",
      "TOOL_RESULT_START", "TOOL_RESULT_TEXT_DELTA", "TOOL_RESULT_END", "MODEL_CALL_START",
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

  it("IPC 信封使用扁平归一事件且不含 raw", () => {
    const event = normalizeStreamEvent({ type: "TEXT_BLOCK_DELTA", reply_id: "r1", block_id: "b1", delta: "x" });
    const envelope = createChatEventEnvelope("session-1", event!);
    expect(envelope).toEqual({ sessionKey: "session-1", event: {
      type: "TEXT_BLOCK_DELTA", reply_id: "r1", block_id: "b1", delta: "x",
    } });
    expect(envelope.event).not.toHaveProperty("raw");
  });

  it("CUSTOM 按 name/value 归一，未知类型保留原始帧", () => {
    expect(normalizeStreamEvent({ type: "CUSTOM", name: "retrieval_failed", value: { kb: "a" } }))
      .toMatchObject({ type: "CUSTOM:retrieval_failed", name: "retrieval_failed", value: { kb: "a" } });
    expect(normalizeStreamEvent({ type: "HINT_BLOCK" })?.type).toBe("HINT_BLOCK");
    expect(normalizeStreamEvent(null)).toBeNull();
  });
});
