/** live/snapshot/history/round 共用的监控白名单；拒绝透传任意工具 metadata。 */
import type { AssembledCapability, CapabilityCall, CapabilityKind, CapabilityReference, MonitorResource, MonitorRound, ProviderError, ProviderErrorType, TaskMonitor } from "../shared/chat-capabilities";

const PROVIDER_ERROR_TYPES: ReadonlySet<string> = new Set([
  "authentication", "permission", "invalid_request", "rate_limit", "upstream", "connection", "unknown",
]);

/** 供应商错误白名单投影：稳定类型＋业务码＋公开原文＋建议，正文长度封顶。 */
export function projectProviderError(value: unknown): ProviderError | null {
  const source = obj(value);
  const errorType = text(source.error_type);
  if (!PROVIDER_ERROR_TYPES.has(errorType)) return null;
  return {
    error_type: errorType as ProviderErrorType,
    provider_code: label(source.provider_code).slice(0, 64),
    detail: label(source.detail).slice(0, 300),
    suggestion: label(source.suggestion).slice(0, 64),
  };
}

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
const SENSITIVE_URL_PATTERN = /(token|secret|password|passwd|api[_-]?key|credential|signature)/i;
export function safeSourceUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return undefined;
    if (SENSITIVE_URL_PATTERN.test(`${url.pathname}${url.search}${url.hash}`)) return undefined;
    return url.href;
  } catch { return undefined; }
}
export function projectMonitorRound(raw: unknown): MonitorRound | null {
  const source = obj(raw);
  if (!text(source.session_id) || !text(source.reply_id) || !Number.isSafeInteger(source.local_version)) return null;
  const round: MonitorRound = {
    session_id: text(source.session_id), reply_id: text(source.reply_id), local_version: Number(source.local_version),
    started_at: typeof source.started_at === "string" ? source.started_at : null,
    run_state: text(source.run_state), finished_reason: text(source.finished_reason),
    stop_reason: typeof source.stop_reason === "string" ? source.stop_reason : null,
    worked_ms: Number.isSafeInteger(source.worked_ms) ? Number(source.worked_ms) : 0,
    segment_started_at: typeof source.segment_started_at === "string" ? source.segment_started_at : null,
    terminal_at: typeof source.terminal_at === "string" ? source.terminal_at : null,
    monitor: null,
  };
  const input = obj(source.monitor);
  if (input.schema_version !== 1) return round;
  const capabilities: AssembledCapability[] = list(input.capabilities).flatMap((rawCapability) => {
    const item = obj(rawCapability), ref = projectReference(item);
    if (!ref || !["assembled", "loaded", "failed", "degraded"].includes(text(item.assembly))) return [];
    const calls: CapabilityCall[] = list(item.calls).flatMap((value) => {
      const call = obj(value);
      if (!text(call.tool_call_id) || !["requested", "awaiting_permission", "invoked", "succeeded", "failed", "denied", "interrupted"].includes(text(call.state))) return [];
      return [{ tool_call_id: text(call.tool_call_id), name: label(call.name), state: call.state as CapabilityCall["state"], executed: call.executed === true }];
    });
    const errorDetail = label(item.error_detail);
    return [{ ...ref, assembly: item.assembly as AssembledCapability["assembly"], error_code: text(item.error_code),
      ...(errorDetail !== "" ? { error_detail: errorDetail } : {}), tools: strings(item.tools), calls }];
  });
  const resources: MonitorResource[] = list(input.resources).flatMap((value) => {
    const item = obj(value);
    if (!text(item.resource_id) || !["source", "output"].includes(text(item.role))
      || !["upload", "file_read", "web_fetch", "tool_output", "knowledge_base"].includes(text(item.origin))
      || !["file", "directory", "website"].includes(text(item.entry_kind))) return [];
    const kbId = /^[A-Za-z0-9_-]{1,128}$/.test(text(item.kb_id)) ? text(item.kb_id) : "";
    const documentId = /^[A-Za-z0-9_-]{1,128}$/.test(text(item.document_id)) ? text(item.document_id) : "";
    if (item.origin === "knowledge_base" && (kbId === "" || documentId === "")) return [];
    const url = safeSourceUrl(item.url);
    return [{ resource_id: text(item.resource_id), role: item.role as MonitorResource["role"],
      origin: item.origin as MonitorResource["origin"], entry_kind: item.entry_kind as MonitorResource["entry_kind"], title: label(item.title),
      ...(typeof item.attachment_id === "string" ? { attachment_id: item.attachment_id } : {}),
      ...(kbId !== "" ? { kb_id: kbId } : {}),
      ...(documentId !== "" ? { document_id: documentId } : {}),
      ...(url ? { url } : {}), change: label(item.change),
      evidence: list(item.evidence).flatMap((rawFact) => {
        const fact = obj(rawFact);
        if (fact.reply_id !== round.reply_id) return [];
        return [{ reply_id: round.reply_id, tool_call_id: text(fact.tool_call_id), message_id: text(fact.message_id), fact: text(fact.fact), state: text(fact.state) }];
      }),
    }];
  });
  const providerError = input.provider_error !== undefined ? projectProviderError(input.provider_error) : null;
  const rawAssembly = obj(input.assembly);
  const assembly = Array.isArray(rawAssembly.segments)
    ? {
      segments: list(rawAssembly.segments).flatMap((value) => {
        const segment = obj(value);
        if (!["S1", "S2", "S3", "S4", "S5", "S6"].includes(text(segment.key))
            || typeof segment.duration_ms !== "number" || !Number.isFinite(segment.duration_ms)) return [];
        return [{ step: text(segment.step), key: text(segment.key), duration_ms: segment.duration_ms }];
      }),
      total_ms: typeof rawAssembly.total_ms === "number" && Number.isFinite(rawAssembly.total_ms)
        ? rawAssembly.total_ms : 0,
    }
    : undefined;
  const monitor: TaskMonitor = {
    schema_version: 1, capability_references: referenceList(input.capability_references), capabilities,
    resources,
    ...(assembly !== undefined ? { assembly } : {}),
    ...(providerError !== null ? { provider_error: providerError } : {}),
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
  for (const key of ["reply_id", "status", "execution_state", "state_version", "version_source", "observed_credits", "accrued_credits", "settled_credits", "platform_covered_credits", "effective_balance", "effective_quota", "precision_summary", "next_poll_after_ms", "worked_ms", "segment_started_at", "terminal_at", "stop_reason"]) {
    if (["string", "number"].includes(typeof raw[key]) || raw[key] === null) result[key] = raw[key];
  }
  return { ...result, ...(projectMonitorRound(raw) ?? {}) };
}
