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
  [key: string]: unknown;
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
