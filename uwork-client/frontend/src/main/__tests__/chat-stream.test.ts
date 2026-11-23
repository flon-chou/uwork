import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeStreamFrame, parseEventStream, type StreamEvent } from "../chat-stream";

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
      "TEXT_BLOCK_START", "TEXT_BLOCK_DELTA", "TEXT_BLOCK_END", "MODEL_CALL_END", "REPLY_END",
    ]);
    expect(events[5]).toMatchObject({ block_id: "<block-id>", delta: "fixture" });
  });

  it("非法 JSON 显式归入传输错误，不静默丢帧", async () => {
    const events = await collect([new TextEncoder().encode("data: {bad}\n\n")]);
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe("TRANSPORT_ERROR");
  });

  it("CUSTOM 按 name/value 归一，未知类型保留原始帧", () => {
    expect(normalizeStreamFrame({ type: "CUSTOM", name: "retrieval_failed", value: { kb: "a" } }))
      .toMatchObject({ type: "CUSTOM:retrieval_failed", name: "retrieval_failed", value: { kb: "a" } });
    expect(normalizeStreamFrame({ type: "HINT_BLOCK" })?.type).toBe("HINT_BLOCK");
    expect(normalizeStreamFrame(null)).toBeNull();
  });
});
