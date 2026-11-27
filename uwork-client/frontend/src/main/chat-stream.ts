import { createParser } from "eventsource-parser";
import { normalizeStreamEvent, type StreamEvent } from "../shared/chat-events";

export { normalizeStreamEvent, type StreamEvent } from "../shared/chat-events";

export interface ChatEventEnvelope {
  sessionKey: string;
  event: StreamEvent;
}

export function createChatEventEnvelope(sessionKey: string, event: StreamEvent): ChatEventEnvelope {
  return { sessionKey, event };
}

export async function parseEventStream(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: StreamEvent) => void,
): Promise<void> {
  const parser = createParser({
    onEvent: (event: { data: string }) => {
      if (event.data === "[DONE]") return;
      try {
        const normalized = normalizeStreamEvent(JSON.parse(event.data));
        if (normalized !== null) onEvent(normalized);
      } catch {
        onEvent({ type: "TRANSPORT_ERROR", message: "流事件解析失败" });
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
