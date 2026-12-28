/** 有序消息引用与轮监控的安全展示类型；不携路径、工具参数或凭据。 */
export type CapabilityKind = "skill" | "plugin" | "connector";
export type ContentPart = { type: "text"; text: string }
  | { type: "capability"; capability_id: string; kind: CapabilityKind };
/** 插件命令（com.uwork/commands/*.md）下发目录行：仅展示与权限元数据，不含命令正文。 */
export interface SlashCommand {
  key: string;
  plugin: string;
  name: string;
  description: string;
  argument_hint: string;
  allowed_tools: string[];
}
export interface CapabilityReference {
  capability_id: string;
  kind: CapabilityKind;
  display_name: string;
  summary: string;
  icon_key: string;
  version: string;
  origin: string;
  publisher?: string;
  selectable: boolean;
  unavailable_code?: string;
  unavailable_reason?: string;
  components?: string[];
}
export interface CapabilityCall {
  tool_call_id: string;
  name: string;
  state: "requested" | "awaiting_permission" | "invoked" | "succeeded" | "failed" | "denied" | "interrupted";
  executed: boolean;
}
export interface AssembledCapability extends CapabilityReference {
  assembly: "assembled" | "loaded" | "failed" | "degraded";
  error_code?: string;
  /** 装配降级/失败原因（用户语言；监控面板告警悬停展示）。 */
  error_detail?: string;
  tools: string[];
  calls: CapabilityCall[];
}
export interface MonitorResource {
  resource_id: string;
  role: "source" | "output";
  origin: "upload" | "file_read" | "web_fetch" | "tool_output" | "knowledge_base";
  entry_kind: "file" | "directory" | "website";
  title: string;
  attachment_id?: string;
  kb_id?: string;
  document_id?: string;
  url?: string;
  change?: string;
  evidence: Array<{ reply_id: string; tool_call_id?: string; message_id?: string; fact: string; state: string }>;
}
/** 供应商错误透传（software-design §8.16.2；零凭据/正文）：稳定类型＋业务码＋公开原文＋建议。 */
export type ProviderErrorType =
  | "authentication" | "permission" | "invalid_request" | "rate_limit"
  | "upstream" | "connection" | "unknown";
export interface ProviderError {
  error_type: ProviderErrorType;
  provider_code: string;
  detail: string;
  suggestion: string;
}
export interface AssemblySegment {
  step: string;
  key: string;
  duration_ms: number;
}
export interface AssemblyTrace {
  segments: AssemblySegment[];
  total_ms: number;
}
export interface TaskMonitor {
  schema_version: 1;
  capability_references: CapabilityReference[];
  capabilities: AssembledCapability[];
  resources: MonitorResource[];
  coverage: Array<{ tool_call_id: string; name: string; reason: string }>;
  /** 官方装配 1–6 步可观测分段（阶段 4；§8.17.8）。 */
  assembly?: AssemblyTrace;
  provider_error?: ProviderError;
}
export interface MonitorRound {
  session_id: string;
  reply_id: string;
  local_version: number;
  /** 轮次开始时刻（带时区 ISO8601；监控面板聚合按此判最新轮，缺失时回落数组顺序）。 */
  started_at?: string | null;
  run_state: string;
  finished_reason?: string;
  /** 停止原因（§8.17.1；终态/拒绝轮与 finished_reason 同源）。 */
  stop_reason?: string | null;
  /** 净执行时长累计毫秒（轮次记录单一计时来源）。 */
  worked_ms: number;
  /** 当前执行段起点；段外/终态为 null。running 段内供 live tick。 */
  segment_started_at: string | null;
  /** 终态落定时刻（带时区 ISO8601）；非终态为 null。结束时间唯一来源（§8.17.1）。 */
  terminal_at: string | null;
  monitor: TaskMonitor | null;
}
export function contentText(parts: ContentPart[]): string {
  return parts.map((part) => part.type === "text" ? part.text : "").join("");
}
export function parseContentParts(raw: unknown): ContentPart[] | null {
  if (!Array.isArray(raw)) return null;
  const parts: ContentPart[] = [];
  const ids = new Set<string>();
  for (const value of raw) {
    if (typeof value !== "object" || value === null) return null;
    const item = value as Record<string, unknown>;
    if (item.type === "text" && typeof item.text === "string" && Object.keys(item).every((key) => ["type", "text"].includes(key))) {
      parts.push({ type: "text", text: item.text });
    } else if (item.type === "capability" && typeof item.capability_id === "string"
      && /^[a-z2-7]{12}$/.test(item.capability_id) && !ids.has(item.capability_id)
      && ["skill", "plugin", "connector"].includes(String(item.kind))
      && Object.keys(item).every((key) => ["type", "capability_id", "kind"].includes(key))) {
      ids.add(item.capability_id);
      parts.push({ type: "capability", capability_id: item.capability_id, kind: item.kind as CapabilityKind });
    } else return null;
  }
  return parts;
}

/** 首尾空白归一：仅裁首个文本项前导与末个文本项尾随空白，保证 contentText 与 payload.text 同源（B-1）。 */
export function trimContentParts(parts: ContentPart[]): ContentPart[] {
  const textIdx = parts.map((part, index) => part.type === "text" ? index : -1).filter((i) => i >= 0);
  if (textIdx.length === 0) return parts;
  const first = textIdx[0];
  const last = textIdx[textIdx.length - 1];
  return parts.map((part, index) => {
    if (part.type !== "text") return part;
    let text = part.text;
    if (index === first) text = text.replace(/^\s+/, "");
    if (index === last) text = text.replace(/\s+$/, "");
    return { type: "text", text };
  });
}
