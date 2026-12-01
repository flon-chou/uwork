/** SSE 代际传输（聊天窗口重设计 Task 10；设计 §6.3/§6.4）。

- normalizeStreamEvent 保留官方字段供 main 投影，本模块不再直接发 renderer；
- StreamEnvelope 外层携带 stream_id/seq/event_id/session_id，event_id 为
  canonical JSON SHA-256（[session_id, stream_id, seq, type, payload_digest]）；
- attach 前缓冲上限 1000 条或 4 MiB，超限经 onOverflow 上报 transport error；
- 注释心跳与 [DONE] 不产生事件；非法 JSON 显式归入 TRANSPORT_ERROR。
*/

import { createHash, randomUUID } from "node:crypto";
import { createParser } from "eventsource-parser";
import { normalizeStreamEvent, type StreamEnvelope, type StreamEvent } from "../shared/chat-events";

export { normalizeStreamEvent, type StreamEnvelope, type StreamEvent } from "../shared/chat-events";

/** attach 前缓冲上限（设计 §6.3：1000 条或 4 MiB）。 */
export const ATTACH_MAX_EVENTS = 1000;
export const ATTACH_MAX_BYTES = 4 * 1024 * 1024;

/** 事件载荷摘要：canonical JSON（排序键＋紧凑分隔符）的 SHA-256。 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`);
  return `{${entries.join(",")}}`;
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** 事件载荷摘要（canonical JSON SHA-256）。 */
export function payloadDigestOf(event: StreamEvent): string {
  return sha256Hex(canonicalJson(event));
}

/** event_id＝SHA-256(canonical JSON [session_id, stream_id, seq, type, payload_digest])。 */
export function computeEventId(
  sessionId: string,
  streamId: string,
  seq: number,
  type: string,
  payloadDigest: string,
): string {
  return sha256Hex(canonicalJson([sessionId, streamId, seq, type, payloadDigest]));
}

/** 由归一事件构造信封：seq 为该代际内单调序号（自 1 起）。 */
export function createChatEnvelope(
  sessionId: string,
  streamId: string,
  seq: number,
  event: StreamEvent,
): StreamEnvelope {
  const payloadDigest = sha256Hex(canonicalJson(event));
  return {
    stream_id: streamId,
    seq,
    event_id: computeEventId(sessionId, streamId, seq, event.type, payloadDigest),
    session_id: sessionId,
    event,
  };
}

// —— attach 缓冲（代际注册表） ——

export interface AttachBufferOverflow {
  streamId: string;
  reason: "events" | "bytes";
}

interface AttachBufferEntry {
  sessionId: string;
  attached: boolean;
  queue: StreamEnvelope[];
  bytes: number;
}

export interface AttachBuffer {
  /** 登记新代际（open SSE 时）；同会话旧代际自动丢弃。 */
  open(streamId: string, sessionId: string): void;
  /** 事件入口：返回 true 表示已 attach、调用方应立即推送；false 表示旧代际拒绝或已入缓冲。 */
  accept(envelope: StreamEnvelope): boolean;
  /** attach 冲刷：返回并清空该代际当前缓冲（测试与 IPC attachReady 共用）。 */
  ready(streamId: string): StreamEnvelope[];
  /** 登记直通并冲刷（IPC attachReady）。 */
  attach(streamId: string): StreamEnvelope[];
  /** abort/close 丢弃代际。 */
  discard(streamId: string): void;
  /** 当前会话活动代际（无则 null）。 */
  currentOf(sessionId: string): string | null;
}

export function createAttachBuffer(options?: {
  maxEvents?: number;
  maxBytes?: number;
  onOverflow?: (overflow: AttachBufferOverflow) => void;
}): AttachBuffer {
  const maxEvents = options?.maxEvents ?? ATTACH_MAX_EVENTS;
  const maxBytes = options?.maxBytes ?? ATTACH_MAX_BYTES;
  const onOverflow = options?.onOverflow;
  const entries = new Map<string, AttachBufferEntry>();
  const currentBySession = new Map<string, string>();

  function discardLocked(streamId: string): void {
    const entry = entries.get(streamId);
    entries.delete(streamId);
    if (entry !== undefined && currentBySession.get(entry.sessionId) === streamId) {
      currentBySession.delete(entry.sessionId);
    }
  }

  return {
    open(streamId, sessionId) {
      const previous = currentBySession.get(sessionId);
      if (previous !== undefined && previous !== streamId) discardLocked(previous);
      entries.set(streamId, { sessionId, attached: false, queue: [], bytes: 0 });
      currentBySession.set(sessionId, streamId);
    },
    accept(envelope) {
      const entry = entries.get(envelope.stream_id);
      if (entry === undefined) return false; // 旧代际或未登记：拒绝
      if (entry.attached) return true;
      const size = Buffer.byteLength(JSON.stringify(envelope), "utf8");
      const overflow: AttachBufferOverflow | null
        = entry.queue.length + 1 > maxEvents ? { streamId: envelope.stream_id, reason: "events" }
          : entry.bytes + size > maxBytes ? { streamId: envelope.stream_id, reason: "bytes" }
            : null;
      if (overflow !== null) {
        onOverflow?.(overflow);
        return false;
      }
      entry.queue.push(envelope);
      entry.bytes += size;
      return false;
    },
    ready(streamId) {
      const entry = entries.get(streamId);
      if (entry === undefined) return [];
      const flushed = entry.queue;
      entry.queue = [];
      entry.bytes = 0;
      return flushed;
    },
    attach(streamId) {
      const entry = entries.get(streamId);
      if (entry === undefined) return [];
      entry.attached = true;
      return this.ready(streamId);
    },
    discard(streamId) {
      discardLocked(streamId);
    },
    currentOf(sessionId) {
      return currentBySession.get(sessionId) ?? null;
    },
  };
}

// —— 官方流解析 ——

export interface ParseHandlers {
  /** 归一数据事件（心跳/[DONE] 不回调）。 */
  onEvent(event: StreamEvent): void;
}

export async function parseEventStream(body: ReadableStream<Uint8Array>, handlers: ParseHandlers): Promise<void> {
  const parser = createParser({
    onEvent: (event: { data: string }) => {
      if (event.data === "[DONE]") return;
      try {
        const normalized = normalizeStreamEvent(JSON.parse(event.data));
        if (normalized !== null) handlers.onEvent(normalized);
      } catch {
        handlers.onEvent({ type: "TRANSPORT_ERROR", message: "流事件解析失败" });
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

/** 新代际 stream_id。 */
export function newStreamId(): string {
  return randomUUID();
}
