/** renderer 安全事件投影（聊天窗口重设计 Task 10；设计 §5.4）。

main IPC 出口唯一投影点：官方归一事件 → renderer 白名单安全事件。
原始工具输入只留在本模块临时状态（toolInputs），仅用于生成 request_digest
（与内核同规则）与脱敏摘要；TOOL_CALL_END 摘要发出后立即清除。
raw REQUIRE_USER_CONFIRM / TOOL_CALL_DELTA / TOOL_RESULT_DATA_DELTA / 未知
CUSTOM / error stack+cause 不进入 renderer；工具结果文本增量逐帧投影（TOOL_RESULT_TEXT_DELTA）。
*/

import { createHash } from "node:crypto";
import type { StreamEvent } from "../shared/chat-events";
import { safeChecklistItems } from "../shared/chat-checklist";
import { projectMonitorRound, projectProviderError } from "./chat-monitor-projection";
import { safeAskAnswers } from "./ask-answers";

/** 工具临时状态：tool_call_id → 名称与原始输入（main 内存态，不投影）；
 * plus 工具结果正文全量累积缓冲（显示层按限高滚动呈现，零字节截断）。 */
export interface ProjectionState {
  toolInputs: Map<string, { name: string; input: string }>;
  toolResults: Map<string, { text: string }>;
}

export function createProjectionState(): ProjectionState {
  return { toolInputs: new Map(), toolResults: new Map() };
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** 权限请求摘要（设计 §10.3-4，与内核 request_digest_of 同规则）：
 * 一律 SHA-256(UTF-8 原文) 十六进制，不重新序列化、不带原文或前缀。 */
export function requestDigestOf(rawInput: string): string {
  return sha256Hex(rawInput);
}

/** permission_request_id＝SHA-256(reply_id + tool_call_id + request_digest)。 */
function permissionRequestId(replyId: string, toolCallId: string, digest: string): string {
  return sha256Hex(`${replyId}${toolCallId}${digest}`);
}

// —— 工具标题与脱敏摘要（内置映射至少覆盖设计 §12 清单；未知工具用安全名，不拼路径） ——

const TOOL_TITLES: Record<string, string> = {
  Read: "读取文件",
  Write: "写入文件",
  Edit: "编辑文件",
  Bash: "执行命令",
  Grep: "搜索内容",
  Glob: "查找文件",
  read_attachment: "读取附件",
  WebFetch: "抓取网页",
  AgentCreate: "子 Agent",
  AgentInvite: "邀请成员",
  TeamCreate: "组建团队",
  TeamSay: "团队消息",
  TeamDelete: "解散团队",
};

export function toolTitle(name: string): string {
  return TOOL_TITLES[name] ?? name;
}

const TOOL_RISK: Record<string, string> = {
  Read: "读取本地文件内容",
  Write: "写入本地文件",
  Edit: "修改本地文件",
  Bash: "在受控工作区执行命令",
  Grep: "在工作区检索文本",
  Glob: "按模式匹配文件名",
  read_attachment: "读取已登记附件",
  WebFetch: "抓取外部网页内容",
};

const TOOL_SCOPE: Record<string, string> = {
  Read: "当前会话工作区",
  Write: "当前会话工作区",
  Edit: "当前会话工作区",
  Bash: "当前会话工作区",
  Grep: "当前会话工作区",
  Glob: "当前会话工作区",
  read_attachment: "本会话附件",
  WebFetch: "外部网页",
};

export function toolRisk(name: string): string {
  return TOOL_RISK[name] ?? "按工具默认策略执行";
}

export function toolScope(name: string): string {
  return TOOL_SCOPE[name] ?? "当前会话工作区";
}

const INPUT_KEY_HINTS = ["file_path", "path", "command", "pattern", "query", "url", "target"];
const INPUT_BODY_HINTS = ["content", "new_string", "text", "body", "prompt"];

/** 单行摘要的截断上限（字符；2026-12-01 整改轮：目标值/正文类参数截断披露）。 */
export const SUMMARY_TEXT_LIMIT = 80;

function compactLine(value: string, limit = SUMMARY_TEXT_LIMIT): string {
  const line = value.replace(/\s+/g, " ").trim();
  return line.length > limit ? `${line.slice(0, limit)}…` : line;
}

/** 权限请求摘要（红线：维持「含目标参数 N 项」脱敏口径，不披露路径/正文）。 */
export function maskedToolInputSummary(name: string, rawInput: string): string {
  const title = toolTitle(name);
  if (rawInput.trim() === "") return `${title}（无参数）`;
  try {
    const parsed = JSON.parse(rawInput) as Record<string, unknown>;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return `${title}（结构化参数）`;
    const keys = Object.keys(parsed);
    if (keys.length === 0) return `${title}（无参数）`;
    const disclosed = keys.filter((key) => INPUT_KEY_HINTS.includes(key)).length;
    return disclosed > 0 ? `${title}（含目标参数 ${disclosed} 项，已脱敏）` : `${title}（参数 ${keys.length} 项，已脱敏）`;
  } catch {
    return `${title}（参数已脱敏）`;
  }
}

/** 执行链行摘要（2026-12-01 整改轮）：目标值/正文类参数截断披露（约 80 字符）。 */
export function summarizeToolInput(name: string, rawInput: string): string {
  const title = toolTitle(name);
  if (name === "TeamCreate") {
    if (rawInput.trim() === "") return title;
  } else if (rawInput.trim() === "") {
    return `${title}（无参数）`;
  }
  try {
    const parsed = JSON.parse(rawInput);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return `${title}（结构化参数）`;
    }
    const record = parsed as Record<string, unknown>;
    if (name === "TeamCreate") {
      const teamName = typeof record.name === "string" ? record.name.trim() : "";
      return teamName === "" ? title : `${title} · ${compactLine(teamName)}`;
    }
    if (name === "AgentCreate") {
      // 任务原文只进展开详情；行摘要只给成员名与角色，不取 prompt 正文
      const memberName = typeof record.name === "string" ? record.name.trim() : "";
      const role = typeof record.subagent_type === "string" ? record.subagent_type.trim() : "";
      const parts = [memberName, role].filter((part) => part !== "");
      return parts.length === 0 ? title : `${title} · ${parts.join(" · ")}`;
    }
    for (const key of [...INPUT_KEY_HINTS, ...INPUT_BODY_HINTS]) {
      const value = record[key];
      if (typeof value === "string" && value.trim() !== "") {
        return `${title} · ${compactLine(value)}`;
      }
    }
    const keys = Object.keys(record);
    return keys.length === 0 ? `${title}（无参数）` : `${title}（参数 ${keys.length} 项）`;
  } catch {
    // 畸形参数不得回落原文：只保留工具标题与解析失败口径
    return `${title}（参数无法解析）`;
  }
}

/** 子 Agent 创建行的安全投影（任务原文供右栏引用块展示；不含其余原始输入）。 */
export interface AgentCreateInfo {
  name: string;
  role: string;
  task: string;
}

/** AgentCreate 输入白名单投影：只取 name / subagent_type / prompt；未知类型原样保留，
 * 缺省或 default 归一为 GeneralPurpose；缺成员名返回 null（回落普通工具行）。 */
export function agentCreateInfoOf(name: string, rawInput: string): AgentCreateInfo | null {
  if (name !== "AgentCreate" || rawInput.trim() === "") return null;
  try {
    const parsed = JSON.parse(rawInput) as Record<string, unknown>;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const memberName = typeof parsed.name === "string" ? parsed.name.trim() : "";
    if (memberName === "") return null;
    const rawRole = typeof parsed.subagent_type === "string" ? parsed.subagent_type.trim() : "";
    const role = rawRole === "" || rawRole === "default" ? "GeneralPurpose" : rawRole;
    return {
      name: memberName,
      role,
      task: typeof parsed.prompt === "string" ? parsed.prompt : "",
    };
  } catch {
    return null;
  }
}

/** 官方团队工具 → 结构化动作标识（TeamCreate/TeamDelete；仅按官方工具名，不解析自然语言）。 */
export function teamToolActionOf(name: string): "create" | "delete" | null {
  if (name === "TeamCreate") return "create";
  if (name === "TeamDelete") return "delete";
  return null;
}

/** 工具结果正文提取（快照/历史用）：官方 output 为字符串或 TextBlock 列表；全文返回。 */
export function toolResultTextOf(output: unknown): string {
  if (typeof output === "string") return output;
  if (!Array.isArray(output)) return "";
  return output.flatMap((item) => {
    if (typeof item !== "object" || item === null) return [];
    const record = item as Record<string, unknown>;
    return record.type === "text" && typeof record.text === "string" ? [record.text] : [];
  }).join("\n");
}

/** 工具结果摘要文案（活流投影与快照共用单一真源）。只描述结果状态，不承诺正文是否投递：
 * 正文由 result_text 独立承载，没有正文时不出现该字段。 */
export function toolResultSummary(state: string | undefined): string {
  switch (state) {
    case "success": return "工具执行成功";
    case "error": return "工具执行失败";
    case "denied": return "工具被拒绝执行";
    case "interrupted": return "工具执行被中断";
    default: return "工具已返回结果";
  }
}

// —— 事件白名单 ——

/** 文本/思考/生命周期事件的安全字段（官方字段面；文本/思考 delta 为内容正文）。 */
const PASSTHROUGH_FIELDS = [
  "reply_id", "block_id", "state", "delta", "finished_reason",
] as const;

/** 安全转发白名单：官方生命周期＋安全 CUSTOM。 */
const SAFE_TYPES = new Set([
  "REPLY_START", "REPLY_END", "HINT_BLOCK",
  "TEXT_BLOCK_START", "TEXT_BLOCK_DELTA", "TEXT_BLOCK_END",
  "THINKING_BLOCK_START", "THINKING_BLOCK_DELTA", "THINKING_BLOCK_END",
  "MODEL_CALL_START", "MODEL_CALL_END",
  "EXCEED_MAX_ITERS", "USER_INTERRUPT", "EXTERNAL_EXECUTION_RESULT",
  "TRANSPORT_ERROR",
]);

/** 安全 CUSTOM 白名单（设计 §5.4）；未知 CUSTOM 一律丢弃。 */
const SAFE_CUSTOM_NAMES = new Set([
  "chat_dispatch_started", "chat_admission_rejected", "chat_admission_unknown",
  "chat_input_failed", "chat_input_cancelled",
  "billing_stopped",
  "retrieval_failed", "retrieval_fatal",
  "rerank_failed", "retrieval_hits",
  "context_compacted", "context_compaction_failed",
  "assistant_output_rejected",
  "model_provider_error",
]);

function pickSafeFields(raw: StreamEvent): StreamEvent {
  const safe: StreamEvent = { type: raw.type };
  for (const field of PASSTHROUGH_FIELDS) {
    if (typeof raw[field] === "string") safe[field] = raw[field] as string;
  }
  return safe;
}

function toolCallOf(raw: unknown): {
  id: string; name: string; input: string; state?: string;
  suggestedRules: Array<{ tool_name: string; rule_content: string | null; behavior: string; source: string }>;
} | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  const id = typeof record.id === "string" ? record.id : "";
  if (id === "") return null;
  return {
    id,
    name: typeof record.name === "string" ? record.name : "",
    input: typeof record.input === "string" ? record.input : "",
    state: typeof record.state === "string" ? record.state : undefined,
    suggestedRules: suggestedRulesOf(record.suggested_rules),
  };
}

/** 官方 suggested_rules 安全子集（D4）：留官方 PermissionRule 四字段
 * tool_name/rule_content/behavior/source（source 为规则来源标签，安全 provenance，随规则
 * 原样回传——内核按官方边界校验、不臆造字段）；其余扩展键剥除，非法项丢弃
 * （匹配与持久语义由官方 PermissionEngine 承担）。 */
function suggestedRulesOf(raw: unknown): Array<{
  tool_name: string; rule_content: string | null; behavior: string; source: string;
}> {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    if (typeof item !== "object" || item === null) return [];
    const record = item as Record<string, unknown>;
    const toolName = typeof record.tool_name === "string" ? record.tool_name : "";
    const behavior = typeof record.behavior === "string" ? record.behavior : "";
    const source = typeof record.source === "string" ? record.source : "";
    if (toolName === "" || behavior === "" || source === "") return [];
    return [{
      tool_name: toolName,
      rule_content: typeof record.rule_content === "string" ? record.rule_content : null,
      behavior,
      source,
    }];
  });
}

function customEvent(name: string, extra: Record<string, unknown>): StreamEvent {
  return { type: `CUSTOM:${name}`, name, ...extra };
}

/** 官方 state_updated 混有权限上下文：只投影执行清单安全子集，不透传原始 value。 */
function checklistEventOf(raw: StreamEvent): StreamEvent[] {
  const value = typeof raw.value === "object" && raw.value !== null
    ? raw.value as Record<string, unknown> : null;
  const context = value !== null
    && typeof value.tasks_context === "object" && value.tasks_context !== null
    ? value.tasks_context as Record<string, unknown>
    : null;
  const tasks = safeChecklistItems(context?.tasks);
  if (tasks === null) return [];
  return [customEvent("chat_checklist_updated", { tasks })];
}

/** AskUser 问答载荷白名单（官方 AskUserParams 安全子集；五轮反馈 §5.4）。

  只留 question/header/context/options{label,description}/multi_select；
  preview 与其余键不进 renderer；非法 JSON/形状返回 null（无载荷降级）。
*/
export function askQuestionsOf(rawInput: string): Array<{
  question: string; header: string; context: string | null;
  options: Array<{ label: string; description: string }>; multi_select: boolean;
}> | null {
  try {
    const parsed = JSON.parse(rawInput) as Record<string, unknown>;
    const questions = parsed.questions;
    if (!Array.isArray(questions) || questions.length === 0) return null;
    const picked: Array<{
      question: string; header: string; context: string | null;
      options: Array<{ label: string; description: string }>; multi_select: boolean;
    }> = [];
    for (const item of questions) {
      if (typeof item !== "object" || item === null) return null;
      const record = item as Record<string, unknown>;
      const question = typeof record.question === "string" ? record.question : "";
      const header = typeof record.header === "string" ? record.header : "";
      if (question === "" || header === "") return null;
      const rawOptions = record.options;
      if (!Array.isArray(rawOptions)) return null;
      const options = rawOptions.flatMap((option) => {
        if (typeof option !== "object" || option === null) return [];
        const opt = option as Record<string, unknown>;
        const label = typeof opt.label === "string" ? opt.label : "";
        const description = typeof opt.description === "string" ? opt.description : "";
        return label !== "" ? [{ label, description }] : [];
      });
      if (options.length === 0) return null;
      picked.push({
        question,
        header,
        context: typeof record.context === "string" ? record.context : null,
        options,
        multi_select: record.multi_select === true,
      });
    }
    return picked;
  } catch {
    return null;
  }
}

/** 子 Agent 人机回环卡片的来源标注（session_id/agent_id/agent_name）。 */
interface SubagentOrigin {
  session_id: string;
  agent_id: string;
  agent_name: string;
}

/** 权限请求卡片白名单投影（主会话与子 Agent 镜像共用）。 */
function permissionRequestEvents(
  replyId: string,
  calls: unknown[],
  state: ProjectionState | null,
  subagent?: SubagentOrigin,
): StreamEvent[] {
  const events: StreamEvent[] = [];
  for (const item of calls) {
    const call = toolCallOf(item);
    if (call === null) continue;
    const digest = requestDigestOf(call.input);
    if (state !== null && replyId !== "") {
      state.toolInputs.set(call.id, { name: call.name, input: call.input });
    }
    events.push(customEvent("chat_permission_request", {
      reply_id: replyId,
      tool_call_id: call.id,
      permission_request_id: permissionRequestId(replyId, call.id, digest),
      title: toolTitle(call.name),
      // 红线：权限卡摘要维持脱敏（不得用执行链的截断披露）
      summary: maskedToolInputSummary(call.name, call.input),
      risk: toolRisk(call.name),
      scope: toolScope(call.name),
      request_digest: digest,
      // 官方 ToolCallState.asking 归一为 renderer 的 pending（与快照投影同口径；
      // 原样透传会让权限卡状态过滤永不命中，live 路径卡片不显示）
      state: "pending",
      ...(subagent !== undefined ? { subagent } : {}),
      // 「总是允许」规则通道：建议规则安全子集随卡下发；无规则不产字段（卡面维持两键）
      ...(call.suggestedRules.length > 0 ? { suggested_rules: call.suggestedRules } : {}),
    }));
  }
  return events;
}

/** 外部执行/问答卡片白名单投影（主会话与子 Agent 镜像共用）。 */
function awaitingExternalEvents(
  replyId: string,
  calls: unknown[],
  subagent?: SubagentOrigin,
): StreamEvent[] {
  // AskUser 问答载荷：显式白名单挑选 question/header/context/options{label,description}/multi_select
  // （preview 不进 renderer）；非 AskUser 的 external 维持仅来源与 reply_id，原始 tool_calls 不外发。
  const asks = calls.flatMap((item) => {
    const call = toolCallOf(item);
    if (call === null || call.name !== "AskUser") return [];
    const questions = askQuestionsOf(call.input);
    return questions === null ? [] : [{ tool_call_id: call.id, questions }];
  });
  const payload: Record<string, unknown> = { reply_id: replyId };
  if (subagent !== undefined) payload.subagent = subagent;
  if (asks.length > 0) payload.asks = asks;
  return [customEvent("chat_awaiting_external", payload)];
}

/**
 * 单条官方归一事件 → 零或多条 renderer 安全事件。
 * 这是 main → renderer 事件通道的唯一投影出口。
 */
export function projectRendererEvent(raw: StreamEvent, state: ProjectionState): StreamEvent[] {
  const type = raw.type;
  if (type === "CUSTOM:chat_monitor_updated") {
    const round = projectMonitorRound(raw.value);
    return round ? [{ type, reply_id: round.reply_id, value: round }] : [];
  }
  // state_updated 含权限上下文且没有 reply_id：只投影执行清单安全子集，不绑定可见轮。
  if (type === "CUSTOM:state_updated") return checklistEventOf(raw);

  // —— 原始工具输入路径：只入临时状态，绝不外发 ——
  if (type === "TOOL_CALL_DELTA") {
    const entry = raw.tool_call_id !== undefined ? state.toolInputs.get(raw.tool_call_id) : undefined;
    if (entry !== undefined && typeof raw.delta === "string") entry.input += raw.delta;
    return [];
  }
  if (type === "TOOL_RESULT_TEXT_DELTA") {
    const toolCallId = typeof raw.tool_call_id === "string" ? raw.tool_call_id : "";
    const delta = typeof raw.delta === "string" ? raw.delta : "";
    if (toolCallId === "" || delta === "") return [];
    // 结果正文全量累积留给结束事件的全量摘要；同时逐帧投影供显示层流式拼接
    const buffer = state.toolResults.get(toolCallId) ?? { text: "" };
    buffer.text += delta;
    state.toolResults.set(toolCallId, buffer);
    return [customEvent("chat_tool_result_delta", {
      reply_id: raw.reply_id, tool_call_id: toolCallId, delta,
    })];
  }
  if (type === "TOOL_RESULT_DATA_DELTA") {
    // 二进制 data/url 增量不投影（归一后无文本，不进显示层）
    return [];
  }

  if (type === "TOOL_CALL_START") {
    if (typeof raw.tool_call_id === "string") {
      state.toolInputs.set(raw.tool_call_id, {
        name: typeof raw.tool_call_name === "string" ? raw.tool_call_name : "",
        input: "",
      });
    }
    return [{
      type, reply_id: raw.reply_id, tool_call_id: raw.tool_call_id, tool_call_name: raw.tool_call_name,
    }];
  }
  if (type === "TOOL_CALL_END") {
    const toolCallId = typeof raw.tool_call_id === "string" ? raw.tool_call_id : "";
    const entry = toolCallId !== "" ? state.toolInputs.get(toolCallId) : undefined;
    const name = entry !== undefined && entry.name !== ""
      ? entry.name
      : typeof raw.tool_call_name === "string" ? raw.tool_call_name : "";
    const summary = entry !== undefined
      ? summarizeToolInput(name, entry.input)
      : `${toolTitle(name)}（参数已脱敏）`;
    const subagent = entry !== undefined ? agentCreateInfoOf(name, entry.input) : null;
    const teamAction = teamToolActionOf(name);
    if (toolCallId !== "") state.toolInputs.delete(toolCallId); // 立即清除临时 input
    return [customEvent("chat_tool_summary", {
      reply_id: raw.reply_id, tool_call_id: toolCallId,
      title: toolTitle(name), summary, risk: toolRisk(name), scope: toolScope(name), state: "running",
      ...(subagent !== null ? { subagent } : {}),
      ...(teamAction !== null ? { team_action: teamAction } : {}),
    })];
  }

  if (type === "REQUIRE_USER_CONFIRM") {
    const calls = Array.isArray(raw.tool_calls) ? raw.tool_calls : [];
    const replyId = typeof raw.reply_id === "string" ? raw.reply_id : "";
    return permissionRequestEvents(replyId, calls, state);
  }
  if (type === "REQUIRE_EXTERNAL_EXECUTION") {
    const calls = Array.isArray(raw.tool_calls) ? raw.tool_calls : [];
    const replyId = typeof raw.reply_id === "string" ? raw.reply_id : "";
    return awaitingExternalEvents(replyId, calls);
  }
  if (type === "USER_CONFIRM_RESULT") {
    // 只留 type/reply_id 与被确认的 tool_call id 列表（renderer 据此只翻转本次提交的权限块）；
    // confirm_results（工具快照、决定值）不进 renderer
    const results = Array.isArray(raw.confirm_results) ? raw.confirm_results : [];
    const toolCallIds = results.flatMap((item) => {
      const id = (item as { tool_call?: { id?: unknown } } | null)?.tool_call?.id;
      return typeof id === "string" ? [id] : [];
    });
    return [{ type: "USER_CONFIRM_RESULT", reply_id: raw.reply_id, tool_call_ids: toolCallIds }];
  }

  if (type === "TOOL_RESULT_START") {
    return [{
      type, reply_id: raw.reply_id, tool_call_id: raw.tool_call_id, tool_call_name: raw.tool_call_name,
    }];
  }
  if (type === "TOOL_RESULT_END") {
    const toolCallId = typeof raw.tool_call_id === "string" ? raw.tool_call_id : "";
    if (toolCallId !== "") state.toolInputs.delete(toolCallId);
    const resultText = toolCallId !== "" ? state.toolResults.get(toolCallId)?.text ?? "" : "";
    if (toolCallId !== "") state.toolResults.delete(toolCallId);
    const answers = safeAskAnswers(raw.metadata);
    return [customEvent("chat_tool_result_summary", {
      reply_id: raw.reply_id, tool_call_id: toolCallId,
      state: typeof raw.state === "string" ? raw.state : "",
      summary: toolResultSummary(typeof raw.state === "string" ? raw.state : undefined),
      result_text: resultText,
      ...(answers !== null ? { answers } : {}),
    })];
  }

  if (type === "EXTERNAL_EXECUTION_RESULT") {
    const results = Array.isArray(raw.execution_results) ? raw.execution_results : [];
    const safe = results.flatMap((item) => {
      if (typeof item !== "object" || item === null) return [];
      const record = item as Record<string, unknown>;
      const id = typeof record.id === "string" ? record.id : "";
      const resultName = typeof record.name === "string" ? record.name : "";
      const resultState = typeof record.state === "string" ? record.state : "";
      if (id === "" || resultName === "") return [];
      const answers = resultName === "AskUser" ? safeAskAnswers(record.metadata) : null;
      return [{
        id, name: resultName, state: resultState,
        ...(answers !== null ? { answers } : {}),
      }];
    });
    return [{
      type, reply_id: typeof raw.reply_id === "string" ? raw.reply_id : "",
      execution_results: safe,
    }];
  }

  // —— CUSTOM 白名单（兼容未归一的裸 CUSTOM 帧；生产入口先经 normalizeStreamEvent）——
  const customName = type.startsWith("CUSTOM:")
    ? type.slice("CUSTOM:".length)
    : type === "CUSTOM" && typeof raw.name === "string" ? raw.name : null;
  if (customName !== null) {
    const name = customName;
    // 裸 CUSTOM 帧入口与归一入口共用同一安全投影，不透传原始帧。
    if (name === "state_updated") return checklistEventOf(raw);
    if (name === "team_updated") return [customEvent("chat_team_updated", {})];
    if (name === "subagent_user_confirm_result") {
      const value = (typeof raw.value === "object" && raw.value !== null ? raw.value : {}) as Record<string, unknown>;
      const workerSessionId = typeof value.worker_session_id === "string" ? value.worker_session_id : "";
      const replyId = typeof value.reply_id === "string" ? value.reply_id : "";
      if (workerSessionId === "" || replyId === "") return [];
      return [customEvent("chat_subagent_hitl_cleared", {
        worker_session_id: workerSessionId,
        reply_id: replyId,
      })];
    }
    if (name === "subagent_require_user_confirm") {
      const value = (typeof raw.value === "object" && raw.value !== null ? raw.value : {}) as Record<string, unknown>;
      const subagent: SubagentOrigin = {
        session_id: typeof value.worker_session_id === "string" ? value.worker_session_id : "",
        agent_id: typeof value.worker_agent_id === "string" ? value.worker_agent_id : "",
        agent_name: typeof value.worker_agent_name === "string" ? value.worker_agent_name : "",
      };
      const event = (typeof value.event === "object" && value.event !== null ? value.event : {}) as Record<string, unknown>;
      const replyId = typeof event.reply_id === "string" ? event.reply_id
        : typeof value.reply_id === "string" ? value.reply_id : "";
      const calls = Array.isArray(event.tool_calls) ? event.tool_calls : [];
      if (subagent.session_id === "" || replyId === "") return [];
      if (value.event_type === "require_external_execution") {
        return awaitingExternalEvents(replyId, calls, subagent);
      }
      return permissionRequestEvents(replyId, calls, null, subagent);
    }
    if (!SAFE_CUSTOM_NAMES.has(name)) return [];
    if (name === "model_provider_error") {
      const value = (typeof raw.value === "object" && raw.value !== null ? raw.value : {}) as Record<string, unknown>;
      const error = projectProviderError(value);
      if (error === null) return [];
      const replyId = typeof value.reply_id === "string" ? value.reply_id
        : typeof raw.reply_id === "string" ? raw.reply_id : "";
      return [customEvent(name, { reply_id: replyId, value: error })];
    }
    if (name === "chat_dispatch_started") {
      const value = (typeof raw.value === "object" && raw.value !== null ? raw.value : {}) as Record<string, unknown>;
      return [customEvent(name, {
        value: {
          client_message_id: typeof value.client_message_id === "string" ? value.client_message_id : "",
          reply_id: typeof value.reply_id === "string" ? value.reply_id : "",
        },
      })];
    }
    if (name === "retrieval_hits") {
      const value = (typeof raw.value === "object" && raw.value !== null ? raw.value : {}) as Record<string, unknown>;
      const replyId = typeof value.reply_id === "string" ? value.reply_id : "";
      const rawHits = Array.isArray(value.hits) ? value.hits : [];
      const hits = rawHits.flatMap((item) => {
        if (typeof item !== "object" || item === null) return [];
        const hit = item as Record<string, unknown>;
        const kbId = typeof hit.kb_id === "string" ? hit.kb_id : "";
        const documentId = typeof hit.document_id === "string" ? hit.document_id : "";
        const filename = typeof hit.filename === "string" ? hit.filename : "";
        if (kbId === "" || documentId === "" || filename === "") return [];
        const optionalInt = (key: string): number | undefined => (
          typeof hit[key] === "number" && Number.isInteger(hit[key]) ? hit[key] as number : undefined
        );
        const page = optionalInt("page");
        const slide = optionalInt("slide");
        return [{
          kb_id: kbId,
          kb_name: typeof hit.kb_name === "string" ? hit.kb_name : "",
          document_id: documentId,
          filename,
          chunk_index: typeof hit.chunk_index === "number" ? hit.chunk_index : 0,
          total_chunks: typeof hit.total_chunks === "number" ? hit.total_chunks : 0,
          score: typeof hit.score === "number" ? hit.score : 0,
          snippet: typeof hit.snippet === "string" ? hit.snippet.slice(0, 500) : "",
          ...(page === undefined ? {} : { page }),
          ...(slide === undefined ? {} : { slide }),
        }];
      });
      if (hits.length === 0 || replyId === "") return [];
      return [customEvent(name, { reply_id: replyId, value: { hits } })];
    }
    // 其余安全 CUSTOM 由内核中间件产出，载荷本身安全；白名单原样转发
    const safe: StreamEvent = { type, name };
    if (raw.value !== undefined) safe.value = raw.value;
    if (typeof raw.reply_id === "string") safe.reply_id = raw.reply_id;
    return [safe];
  }

  // —— error：只留 type/code/message，删 stack/cause ——
  if (type === "error" || type === "ERROR") {
    const safe: StreamEvent = { type: "error" };
    if (typeof raw.code === "string") safe.code = raw.code;
    if (typeof raw.message === "string") safe.message = raw.message;
    return [safe];
  }

  // —— 文本/思考/生命周期安全转发 ——
  if (SAFE_TYPES.has(type)) return [pickSafeFields(raw)];

  return [];
}
