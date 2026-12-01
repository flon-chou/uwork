/** 官方流事件归一与安全事件信封类型（main 投影与 renderer 消费共用的类型面）。 */

export interface StreamEvent {
  type: string;
  reply_id?: string;
  block_id?: string;
  tool_call_id?: string;
  tool_call_name?: string;
  state?: string;
  delta?: string;
  name?: string;
  value?: unknown;
  finished_reason?: string;
  error?: unknown;
  message?: string;
  /** USER_CONFIRM_RESULT 专用：本次被确认的 tool_call id（只含 id，不含工具快照）。 */
  tool_call_ids?: string[];
  [key: string]: unknown;
}

/** 事件信封（设计 §6.3 事件身份）：main 为每次 attach 分配 stream_id，seq 自 1 递增。 */
export interface StreamEnvelope {
  stream_id: string;
  seq: number;
  event_id: string;
  session_id: string;
  event: StreamEvent;
}

export function normalizeStreamEvent(frame: unknown): StreamEvent | null {
  if (typeof frame !== "object" || frame === null) return null;
  const source = frame as Record<string, unknown>;
  const type = typeof source.type === "string" ? source.type : "";
  if (type === "") return null;
  const event: StreamEvent = { ...source, type: type === "CUSTOM" ? `CUSTOM:${String(source.name ?? "")}` : type };
  delete event.raw;
  for (const key of ["reply_id", "block_id", "tool_call_id", "tool_call_name", "state", "delta", "name", "finished_reason", "message"] as const) {
    if (typeof source[key] === "string") event[key] = source[key] as string;
    else delete event[key];
  }
  return event;
}
