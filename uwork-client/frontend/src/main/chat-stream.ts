/** 官方 SSE 分帧与归一：唯一流事件路径。 */

import { createParser } from "eventsource-parser";

export interface StreamEvent {
  type: string;
  reply_id?: string;
  block_id?: string;
  tool_call_id?: string;
  delta?: string;
  name?: string;
  value?: unknown;
  finished_reason?: string;
  error?: unknown;
  message?: string;
  raw: Record<string, unknown>;
}

export function normalizeStreamFrame(raw: unknown): StreamEvent | null {
  if (typeof raw !== "object" || raw === null) return null;
  const frame = raw as Record<string, unknown>;
  const type = typeof frame.type === "string" ? frame.type : "";
  if (type === "") return null;
  if (type === "CUSTOM") {
    return {
      type: `CUSTOM:${String(frame.name ?? "")}`,
      name: typeof frame.name === "string" ? frame.name : undefined,
      value: frame.value,
      raw: frame,
    };
  }
  const text = (key: string): string | undefined =>
    typeof frame[key] === "string" ? frame[key] as string : undefined;
  return {
    type,
    reply_id: text("reply_id"),
    block_id: text("block_id"),
    tool_call_id: text("tool_call_id"),
    delta: text("delta"),
    finished_reason: text("finished_reason"),
    message: text("message"),
    error: frame.error,
    raw: frame,
  };
}

export async function parseEventStream(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: StreamEvent) => void,
): Promise<void> {
  const parser = createParser({
    onEvent: (event: { data: string }) => {
      if (event.data === "[DONE]") return;
      try {
        const normalized = normalizeStreamFrame(JSON.parse(event.data));
        if (normalized !== null) onEvent(normalized);
      } catch {
        onEvent({ type: "TRANSPORT_ERROR", message: "流事件解析失败", raw: {} });
      }
    },
  });

  const decoder = new TextDecoder("utf-8", { fatal: true });
  const reader = body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parser.feed(decoder.decode(value, { stream: true }));
  }
  parser.feed(decoder.decode());
}
