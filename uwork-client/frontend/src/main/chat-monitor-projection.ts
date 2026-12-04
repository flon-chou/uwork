/** live/snapshot/history/round 共用的监控白名单；拒绝透传任意工具 metadata。 */
import type { AssembledCapability, CapabilityCall, CapabilityKind, CapabilityReference, MonitorResource, MonitorRound, TaskMonitor } from "../shared/chat-capabilities";

const obj = (value: unknown): Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown): string => typeof value === "string" ? value : "";
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const strings = (value: unknown): string[] => list(value).filter((item): item is string => typeof item === "string");
const label = (value: unknown): string => text(value).replace(/[\u0000-\u001f]/g, " ");

export function projectReference(value: unknown): CapabilityReference | null {
  const source = obj(value);
  if (!/^[a-z2-7]{12}$/.test(text(source.capability_id)) || !["skill", "plugin", "connector"].includes(text(source.kind))) return null;
  return {
    capability_id: text(source.capability_id), kind: source.kind as CapabilityKind,
    display_name: label(source.display_name), summary: label(source.summary),
    icon_key: /^[A-Za-z0-9_-]{1,64}$/.test(text(source.icon_key)) ? text(source.icon_key) : "",
    version: label(source.version), origin: label(source.origin), publisher: label(source.publisher),
    selectable: source.selectable === true,
    ...(typeof source.unavailable_code === "string" ? { unavailable_code: source.unavailable_code } : {}),
    ...(typeof source.unavailable_reason === "string" ? { unavailable_reason: label(source.unavailable_reason) } : {}),
    components: strings(source.components).filter((id) => /^[a-z2-7]{12}$/.test(id)),
  };
}
function referenceList(value: unknown): CapabilityReference[] {
  return list(value).flatMap((item) => { const ref = projectReference(item); return ref ? [ref] : []; });
}
export function safeSourceUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash
      || /(token|secret|password|api_key)/i.test(url.pathname)) return undefined;
    return url.href;
  } catch { return undefined; }
}
export function projectMonitorRound(raw: unknown): MonitorRound | null {
  const source = obj(raw);
  if (!text(source.session_id) || !text(source.reply_id) || !Number.isSafeInteger(source.local_version)) return null;
  const round: MonitorRound = {
    session_id: text(source.session_id), reply_id: text(source.reply_id), local_version: Number(source.local_version),
    run_state: text(source.run_state), finished_reason: text(source.finished_reason), monitor: null,
  };
  const input = obj(source.monitor);
  if (input.schema_version !== 1) return round;
  const capabilities: AssembledCapability[] = list(input.capabilities).flatMap((rawCapability) => {
    const item = obj(rawCapability), ref = projectReference(item);
    if (!ref || !["assembled", "loaded", "failed"].includes(text(item.assembly))) return [];
    const calls: CapabilityCall[] = list(item.calls).flatMap((value) => {
      const call = obj(value);
      if (!text(call.tool_call_id) || !["requested", "awaiting_permission", "invoked", "succeeded", "failed", "denied", "interrupted"].includes(text(call.state))) return [];
      return [{ tool_call_id: text(call.tool_call_id), name: label(call.name), state: call.state as CapabilityCall["state"], executed: call.executed === true }];
    });
    return [{ ...ref, assembly: item.assembly as AssembledCapability["assembly"], error_code: text(item.error_code), tools: strings(item.tools), calls }];
  });
  const resources: MonitorResource[] = list(input.resources).flatMap((value) => {
    const item = obj(value);
    if (!text(item.resource_id) || !["source", "output"].includes(text(item.role))
      || !["upload", "file_read", "web_fetch", "tool_output"].includes(text(item.origin))
      || !["file", "directory", "website"].includes(text(item.entry_kind))) return [];
    const url = safeSourceUrl(item.url);
    return [{ resource_id: text(item.resource_id), role: item.role as MonitorResource["role"],
      origin: item.origin as MonitorResource["origin"], entry_kind: item.entry_kind as MonitorResource["entry_kind"], title: label(item.title),
      ...(typeof item.attachment_id === "string" ? { attachment_id: item.attachment_id } : {}),
      ...(url ? { url } : {}), change: label(item.change),
      evidence: list(item.evidence).flatMap((rawFact) => {
        const fact = obj(rawFact);
        if (fact.reply_id !== round.reply_id) return [];
        return [{ reply_id: round.reply_id, tool_call_id: text(fact.tool_call_id), message_id: text(fact.message_id), fact: text(fact.fact), state: text(fact.state) }];
      }),
    }];
  });
  const summary = obj(input.summary);
  const monitor: TaskMonitor = {
    schema_version: 1, capability_references: referenceList(input.capability_references), capabilities,
    resources,
    calls: list(input.calls).flatMap((value) => {
      const call = obj(value);
      if (!text(call.tool_call_id) || !["requested", "awaiting_permission", "invoked", "succeeded", "failed", "denied", "interrupted"].includes(text(call.state))) return [];
      return [{ tool_call_id: text(call.tool_call_id), name: label(call.name), state: call.state as CapabilityCall["state"], executed: call.executed === true }];
    }),
    tasks: list(input.tasks).flatMap((value) => {
      const task = obj(value);
      if (!text(task.task_id) || !["pending", "in_progress", "completed"].includes(text(task.state))) return [];
      return [{ task_id: text(task.task_id), name: label(task.name), state: task.state as "pending" | "in_progress" | "completed", dependencies: strings(task.dependencies), reused: task.reused === true }];
    }),
    summary: summary.kind === "model_final" && text(summary.message_id)
      ? { message_id: text(summary.message_id), block_ids: strings(summary.block_ids), kind: "model_final" } : null,
    coverage: list(input.coverage).map((value) => {
      const gap = obj(value);
      return { tool_call_id: text(gap.tool_call_id), name: label(gap.name), reason: "未提供可核验的资料记录" };
    }),
  };
  round.monitor = monitor;
  return round;
}
export function projectMonitorRounds(raw: unknown): MonitorRound[] {
  return list(raw).flatMap((value) => { const round = projectMonitorRound(value); return round ? [round] : []; });
}
/** 既有轮读计费字段也走白名单，不能把 monitor_json 原文附送出去。 */
export function projectRoundRead(raw: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const key of ["reply_id", "status", "execution_state", "state_version", "version_source", "observed_credits", "accrued_credits", "settled_credits", "platform_covered_credits", "effective_balance", "effective_quota", "precision_summary", "expires_at", "next_poll_after_ms", "worked_ms", "segment_started_at"]) {
    if (["string", "number"].includes(typeof raw[key]) || raw[key] === null) result[key] = raw[key];
  }
  return { ...result, ...(projectMonitorRound(raw) ?? {}) };
}
