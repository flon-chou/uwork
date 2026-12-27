/** UWork 聊天 Provider（聊天窗口重设计 Task 11；设计 §5.2/§5.3/§6.1）。

继承官方 AbstractChatProvider 装配 x-sdk 请求管线：
- transformParams 把 onRequest 参数与 owner/session 上下文合并为内核 /v1/chat/send 载荷；
- transformLocalMessage 产出带 client_message_id 的本地 user 消息（附件投影为只含
  安全元数据的 AttachmentBlock，不含路径）；requestPlaceholder 生成稳定 assistant 占位
  （message_id=placeholder_<cmid>，reply_id 留空待 CUSTOM:chat_dispatch_started 回填）；
- transformMessage 只处理合成 REQUEST_COMPLETE（业务内容由 useActiveChat 的
  applyStreamEnvelope 经持久 relay 归并，此处不重复归并块内容）。
applyMessageEnvelope / applyStreamEnvelope 是 relay 信封归并消息的纯入口：
同 reply_id+block_id 只追加一次、同 ID 合成 REPLY_START 不清空块、官方 error
终态不覆盖 admission_rejected（§5.3 不变量）；lifecycle 语义：chat_permission_request
→awaiting_permission、USER_CONFIRM_RESULT 只把 pending 转 submitting 并把
awaiting_permission 置回 running；reply 级终态不被迟到事件覆盖。
*/

import { AbstractChatProvider } from "@ant-design/x-sdk";
import type { MessageInfo, SSEOutput, TransformMessage, XRequestOptions } from "@ant-design/x-sdk";
import type { StreamEnvelope, StreamEvent } from "../../../../shared/chat-events";
import type { CapabilityReference, ContentPart, ProviderError } from "../../../../shared/chat-capabilities";
import { isChecklistToolName } from "../../../../shared/chat-checklist";
import type { AttachmentView } from "../../api";

/** 消息 schema 版本（设计 §5.2；渲染层自持，ADR-022）。 */
export const CHAT_MESSAGE_SCHEMA_VERSION = 1;

// 单活动槽（设计 §6.2）由 useActiveChat 单实例承载：hook 只经 ChatWorkspace 在路由参数层之上
// 调用一次，Provider/XRequest/持久 relay 订阅/store 随之唯一，不设跨会话缓存键（R-20 条件：
// 不留悬空常量）。

// —— 块（形状与 main 安全投影 SafeBlock 对齐，快照可直接落地）——

export type BlockStreamState = "idle" | "streaming" | "done" | "failed";

export interface TextBlock {
  type: "text";
  id: string;
  markdown: string;
  stream_state: BlockStreamState;
}

export interface ThinkingBlock {
  type: "thinking";
  id: string;
  text: string;
  stream_state: "streaming" | "done";
}

/** 子 Agent 人机回环来源标注（CUSTOM:chat_permission_request / chat_awaiting_external）。 */
export interface SubAgentSource {
  session_id: string;
  agent_id: string;
  agent_name: string;
}

/** AgentCreate 行安全投影（任务原文只用于右栏引用块，不在行摘要裸露）。 */
export interface SubAgentTaskInfo {
  name: string;
  role: string;
  task: string;
}

export interface ToolBlock {
  type: "tool";
  id: string;
  tool_call_id: string;
  title: string;
  summary: string;
  state: string;
  result_summary?: string;
  /** 结果正文（零字节截断投递，行点击展开）。 */
  result_text?: string;
  /** 子 Agent 创建行信息（仅 AgentCreate 携带）。 */
  subagent?: SubAgentTaskInfo;
  /** 官方团队工具动作（TeamCreate/TeamDelete；卡片归属代际的结构化证据，不解析自然语言）。 */
  team_action?: "create" | "delete";
}

/** 官方建议权限规则安全子集＝官方 PermissionRule 四字段（main 投影白名单；source 为规则
 * 来源标签随规则原样回传，扩展键不进 renderer；匹配与持久由官方会话级 PermissionEngine 承担）。 */
export interface SuggestedPermissionRule {
  tool_name: string;
  rule_content: string | null;
  behavior: string;
  source: string;
}

export interface PermissionBlock {
  type: "permission";
  id: string;
  tool_call_id: string;
  permission_request_id: string;
  title: string;
  summary: string;
  risk: string;
  scope: string;
  request_digest: string;
  state: string;
  /** 「总是允许」可选规则；无建议规则时缺省（快照/历史块不带）。 */
  suggested_rules?: SuggestedPermissionRule[];
  /** 子 Agent 镜像卡片的来源标注（主会话卡不带）。 */
  source_subagent?: SubAgentSource;
}

/** AskUser 问答选项（官方 AskUserParams 安全子集；preview 不进 renderer，五轮反馈 §5.4）。 */
export interface AskOption {
  label: string;
  description: string;
}

/** AskUser 问题（main 投影白名单载荷；路径/凭证/原始报文不进 renderer）。 */
export interface AskQuestion {
  question: string;
  header: string;
  context: string | null;
  options: AskOption[];
  multi_select: boolean;
}

/** 官方 AskUserMetadata.answers 的安全子集（回执可审计；原 label 保留）。 */
export interface AskAnswer {
  question: string;
  selected: string[];
  other: string | null;
}

/** AskUser 问答块：pending＝待答；success 才 answered；其余结果保真不伪装已答。 */
export interface AskBlock {
  type: "ask";
  id: string;
  tool_call_id: string;
  questions: AskQuestion[];
  state: "pending" | "answered" | "error" | "denied" | "interrupted";
  answers?: AskAnswer[];
  /** 子 Agent 镜像卡片的来源标注（主会话卡不带）。 */
  source_subagent?: SubAgentSource;
}

/** 合法来源标注：session_id 与 agent_id 非空；带标注但形状非法的卡片不进入渲染。 */
export function subAgentSourceOf(value: unknown): SubAgentSource | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const sessionId = typeof record.session_id === "string" ? record.session_id : "";
  const agentId = typeof record.agent_id === "string" ? record.agent_id : "";
  if (sessionId === "" || agentId === "") return null;
  return {
    session_id: sessionId,
    agent_id: agentId,
    agent_name: typeof record.agent_name === "string" ? record.agent_name : "",
  };
}

/** AgentCreate 工具块安全字段校验（缺省类型按 GeneralPurpose）。 */
export function subAgentTaskOf(value: unknown): SubAgentTaskInfo | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const name = typeof record.name === "string" ? record.name.trim() : "";
  if (name === "") return null;
  const rawRole = typeof record.role === "string" ? record.role.trim() : "";
  const role = rawRole === "" || rawRole === "default" ? "GeneralPurpose" : rawRole;
  return {
    name,
    role,
    task: typeof record.task === "string" ? record.task : "",
  };
}

/** ask 结果状态：success 才 answered；error/denied/interrupted 原样保留。 */
function askResultState(state: string): AskBlock["state"] | null {
  if (state === "success") return "answered";
  if (state === "error" || state === "denied" || state === "interrupted") return state;
  return null;
}

/** 安全答案子集（main 已白名单；renderer 再防缺形）。 */
function askAnswersOf(value: unknown): AskAnswer[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const answers: AskAnswer[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    if (typeof record.question !== "string" || record.question === "") continue;
    answers.push({
      question: record.question,
      selected: Array.isArray(record.selected)
        ? record.selected.filter((label): label is string => typeof label === "string") : [],
      other: typeof record.other === "string" && record.other !== "" ? record.other : null,
    });
  }
  return answers.length > 0 ? answers : undefined;
}

/** 附件块：只投影安全元数据（name/size/mime/status），路径/nonce 不进 renderer（§7.3）。 */
export interface AttachmentBlock {
  type: "attachment";
  id: string;
  attachment_id: string;
  name: string;
  size: number;
  mime: string;
  status: string;
}

/** 能力引用块：发送时展示快照（ID/类型/名称/图标键/版本），不含路径与凭据。 */
export interface CapabilityBlock {
  type: "capability";
  id: string;
  capability_id: string;
  kind: "skill" | "plugin" | "connector";
  display_name: string;
  icon_key: string;
  version: string;
}

export interface NoticeBlock {
  type: "notice";
  id: string;
  level: "info" | "warning" | "error";
  text: string;
}

export interface RetrievalHit {
  kb_id: string;
  kb_name: string;
  document_id: string;
  filename: string;
  chunk_index: number;
  total_chunks: number;
  score: number;
  snippet: string;
  page?: number;
  slide?: number;
}

export interface SourcesBlock {
  type: "sources";
  id: string;
  hits: RetrievalHit[];
}

export type ChatBlock =
  | TextBlock
  | ThinkingBlock
  | ToolBlock
  | PermissionBlock
  | AskBlock
  | AttachmentBlock
  | CapabilityBlock
  | NoticeBlock
  | SourcesBlock;

// —— 执行链分段聚合（2026-12-02 七轮反馈：参考 WorkDeck 分段折叠；设计 §5.3） ——

/** 过程组内行类型：thinking 为组内「深度思考」行，tool/permission/ask 为往返行。 */
export type RoundStepKind = "tool" | "permission" | "ask" | "thinking";

export interface RoundStep<B extends { type: string } = ChatBlock> {
  kind: RoundStepKind;
  block: B;
}

/** 过程组：连续 thinking/tool 游程＝一组（text 断组）；已决 HITL 回执不入组。 */
export interface ChatRound<B extends { type: string } = ChatBlock> {
  key: string;
  steps: RoundStep<B>[];
  /** 已结算工具往返数（success/error/interrupted 计执行；运行中与被拒不计）。 */
  executed: number;
  /** 失败往返数（error/denied 计失败；interrupted 不计失败）。 */
  failed: number;
  /** 组内末帧类型（决定组头状态词：末帧思考＝正在思考，其余＝处理中）。 */
  lastKind: RoundStepKind;
}

/** 渲染段：group＝过程组；hitl＝已决 HITL 回执；subagent＝子 Agent 卡片段（与 hitl 同级，不归组、随链级开合显隐）；text＝叙事正文；flat＝非过程块常显。 */
export type RoundSegment<B extends { type: string } = ChatBlock> =
  | { kind: "group"; round: ChatRound<B> }
  | { kind: "hitl"; block: B }
  | { kind: "subagent"; block: B }
  | { kind: "text"; block: B }
  | { kind: "flat"; block: B };

/** 已结算工具往返状态（denied 未进入执行，不计执行；其余状态＝未结算，不计执行也不计失败）。 */
const SETTLED_TOOL_STATES = new Set(["success", "error", "interrupted"]);

/** 组内已结算工具往返计数（success/error/interrupted 计执行；error/denied 另计失败；interrupted 不计失败）。 */
function settledCountsOf<B extends { type: string }>(steps: RoundStep<B>[]): {
  executed: number; failed: number;
} {
  let executed = 0;
  let failed = 0;
  for (const step of steps) {
    if (step.kind !== "tool") continue;
    const state = typeof (step.block as unknown as { state?: unknown }).state === "string"
      ? (step.block as unknown as { state: string }).state : "";
    if (!SETTLED_TOOL_STATES.has(state)) {
      // 被拒工具未进入执行：只计失败，不计执行
      if (state === "denied") failed += 1;
      continue;
    }
    executed += 1;
    if (state === "error") failed += 1;
  }
  return { executed, failed };
}

/** AgentCreate 工具块判定（主进程安全投影 subagent 或「子 Agent」标题）：卡片独立成段，不归过程组。 */
function isSubAgentToolBlock(block: { type?: unknown; title?: unknown; subagent?: unknown }): boolean {
  return block.type === "tool"
    && (subAgentTaskOf(block.subagent) !== null || block.title === "子 Agent");
}

/** HITL 块是否已决（permission allowed|rejected／ask answered）：已决＝链内原位回执行。 */
function isDecidedHitl<B extends { type: string }>(block: B): boolean {
  const state = typeof (block as unknown as { state?: unknown }).state === "string"
    ? (block as unknown as { state: string }).state : "";
  if (block.type === "permission") return state === "allowed" || state === "rejected";
  if (block.type === "ask") return state === "answered";
  return false;
}

/**
 * 分段聚合（纯函数）：连续 thinking/tool 游程合并为过程组（thinking 为组内行）、
 * text 叙事独立成段（断组）、已决 HITL 回执独立成段（不归组）、notice/terminal/附件
 * 等非过程块原位平铺。挂起的权限/问答卡不进链（交互面在发送框槽，由 Chat.tsx 承载）。
 * 过程区显隐与段级开合由视图两级状态驱动（折叠态只留链外最终回复）。
 */
export function deriveRounds<B extends { type: string; id?: string }>(blocks: B[]): RoundSegment<B>[] {
  const segments: RoundSegment<B>[] = [];
  let runBuffer: RoundStep<B>[] = [];
  const flushRun = (): void => {
    if (runBuffer.length === 0) return;
    const counts = settledCountsOf(runBuffer);
    segments.push({
      kind: "group",
      round: {
        key: `chain_${String(runBuffer[0]?.block.id ?? segments.length)}`,
        steps: runBuffer,
        executed: counts.executed,
        failed: counts.failed,
        lastKind: runBuffer[runBuffer.length - 1]!.kind,
      },
    });
    runBuffer = [];
  };
  for (const block of blocks) {
    if (block.type === "tool") {
      // 隐藏工具须在分组前过滤，才能保持计数与 lastKind 准确。
      const record = block as unknown as { title?: unknown };
      const title = typeof record.title === "string" ? record.title : "";
      if (isChecklistToolName(title)) continue;
    }
    if (block.type === "tool"
        && isSubAgentToolBlock(block as unknown as { type?: unknown; title?: unknown; subagent?: unknown })) {
      // 子 Agent 卡片段与已决回执同级：先结算当前组，不计入组「已执行 N」/末帧类型
      flushRun();
      segments.push({ kind: "subagent", block });
      continue;
    }
    if (block.type === "thinking" || block.type === "tool") {
      runBuffer.push({ kind: block.type, block });
      continue;
    }
    if (block.type === "permission" || block.type === "ask") {
      // 挂起卡在发送框槽（不进链）；已决回执原位成段（一等行，不归组，随链级开合显隐）
      if (!isDecidedHitl(block)) continue;
      flushRun();
      segments.push({ kind: "hitl", block });
      continue;
    }
    flushRun();
    segments.push(block.type === "text" ? { kind: "text", block } : { kind: "flat", block });
  }
  flushRun();
  return segments;
}

export type ChatTransport = "connected" | "reconnecting" | "offline" | "closed";

export interface ChatTerminal {
  finished_reason: string;
  stop_reason?: string;
  user_text?: string;
  retryable?: boolean;
  /** 供应商错误（§8.16.2 透传；失败终态结构化卡的数据源）。 */
  provider_error?: ProviderError;
}

/** 消息外层（设计 §5.2）；useXChat.MessageInfo.status 语义由 useActiveChat 维护。 */
export interface ChatMessage {
  schema_version: number;
  message_id: string;
  reply_id?: string;
  role: "user" | "assistant" | "system";
  lifecycle: string;
  terminal?: ChatTerminal;
  /** 错误事件可能先于 REPLY_END 抵达；终态收口时并入 terminal。 */
  provider_error?: ProviderError;
  blocks: ChatBlock[];
  client_message_id?: string;
  /** 有序正文/引用（发送与历史共用；编辑恢复据此还原词槽）。 */
  content_parts?: ContentPart[];
  capability_references?: CapabilityReference[];
  /** 官方消息创建时间（ISO 字符串；本地消息取发送时刻，操作行时间戳用）。 */
  created_at?: string;
  transport: ChatTransport;
}

// —— 发送输入与内核载荷 ——

/** 权限档（2026-12-01 整改轮；software-design §8.4 末尾）：UI 三档，explore/dont_ask 不上 UI。 */
export type PermissionMode = "default" | "accept_edits" | "bypass";

export function isPermissionMode(value: unknown): value is PermissionMode {
  return value === "default" || value === "accept_edits" || value === "bypass";
}

/** onRequest 参数（renderer 生成 client_message_id 后由 useActiveChat 传入）。 */
export interface ChatSendInput {
  client_message_id: string;
  text: string;
  content_parts?: ContentPart[];
  capabilityReferences?: CapabilityReference[];
  modelId: string;
  attachmentIds: string[];
  /** 本地投影用安全元数据（AttachmentBlock 来源；路径不出 renderer）。 */
  attachments?: AttachmentView[];
  spaceId?: string;
  /** 权限档：仅新会话生效（草稿首发送出，内核 ensure_session 后落档），缺省 accept_edits。 */
  permission_mode?: PermissionMode;
}

/** 内核 POST /v1/chat/send 载荷（main parseSendInput 同形状）。 */
export interface ChatSendPayload {
  client_message_id: string;
  owner_type: "draft" | "session";
  owner_id: string;
  payload: {
    text: string;
    content_parts?: ContentPart[];
    model_id: string;
    space_id?: string;
    attachment_ids?: string[];
    permission_mode?: PermissionMode;
  };
}

/** XRequest run 载荷＝transformParams 合成的内核形状；红测允许裸 ChatSendInput 直 run
 * （ipcSseFetch 内按载荷形态归一转发，不自行补 owner 字段）。 */
export type ChatSendBody = ChatSendPayload | ChatSendInput;

/** owner/session 上下文：useActiveChat 每次发送前写入 provider.request.options.params。 */
export interface ChatOwnerContext {
  owner_type: "draft" | "session";
  owner_id: string;
  space_id?: string;
}

// —— 占位与本地消息 ——

/** 稳定 assistant 占位（设计 §6.1）：reply_id 留空，message_id 由 cmid 派生保证稳定。 */
export function requestPlaceholder(input: ChatSendInput | Pick<ChatSendInput, "client_message_id">): ChatMessage {
  return {
    schema_version: CHAT_MESSAGE_SCHEMA_VERSION,
    message_id: `placeholder_${input.client_message_id}`,
    role: "assistant",
    lifecycle: "draft",
    blocks: [],
    client_message_id: input.client_message_id,
    transport: "connected",
  };
}

/** 本地 user 消息：正文 TextBlock＋附件 AttachmentBlock（只安全元数据）。 */
export function localUserMessage(input: Partial<ChatSendInput>): ChatMessage {
  const cmid = input.client_message_id ?? "";
  const blocks: ChatBlock[] = [];
  const refs = new Map((input.capabilityReferences ?? []).map((ref) => [ref.capability_id, ref]));
  if (input.content_parts !== undefined) {
    input.content_parts.forEach((part, index) => {
      if (part.type === "text") {
        if (part.text !== "") blocks.push({ type: "text", id: `local_text_${cmid}_${index}`, markdown: part.text, stream_state: "done" });
        return;
      }
      const ref = refs.get(part.capability_id);
      blocks.push({
        type: "capability", id: `cap_${part.capability_id}`, capability_id: part.capability_id,
        kind: part.kind, display_name: ref?.display_name ?? part.capability_id,
        icon_key: ref?.icon_key ?? "", version: ref?.version ?? "",
      });
    });
  } else if (typeof input.text === "string" && input.text !== "") {
    blocks.push({ type: "text", id: `local_text_${cmid}`, markdown: input.text, stream_state: "done" });
  }
  for (const attachment of input.attachments ?? []) {
    blocks.push({
      type: "attachment",
      id: `attref_${attachment.attachment_id}`,
      attachment_id: attachment.attachment_id,
      name: attachment.name,
      size: attachment.size,
      mime: attachment.mime,
      status: attachment.status,
    });
  }
  return {
    schema_version: CHAT_MESSAGE_SCHEMA_VERSION,
    message_id: `local_${cmid}`,
    role: "user",
    lifecycle: "completed",
    blocks,
    client_message_id: cmid,
    ...(input.content_parts !== undefined ? { content_parts: input.content_parts } : {}),
    ...(input.capabilityReferences !== undefined ? { capability_references: input.capabilityReferences } : {}),
    created_at: new Date().toISOString(),
    transport: "connected",
  };
}

// —— 信封归并 ——

function eventValue(event: StreamEvent): Record<string, unknown> {
  return typeof event.value === "object" && event.value !== null
    ? event.value as Record<string, unknown>
    : {};
}

function blockIndexOf(blocks: ChatBlock[], predicate: (block: ChatBlock) => boolean): number {
  return blocks.findIndex(predicate);
}

function hitKeyOf(hit: RetrievalHit): string {
  return `${hit.kb_id}:${hit.document_id}:${hit.chunk_index}`;
}

/** 检索命中事件载荷防御解析（main 已白名单投影；渲染侧再按类型清洗）。 */
function retrievalHitsOf(event: StreamEvent): RetrievalHit[] {
  const value = eventValue(event);
  const list = Array.isArray(value.hits) ? value.hits : [];
  return list.flatMap((item) => {
    if (typeof item !== "object" || item === null) return [];
    const record = item as Record<string, unknown>;
    const kbId = typeof record.kb_id === "string" ? record.kb_id : "";
    const documentId = typeof record.document_id === "string" ? record.document_id : "";
    const filename = typeof record.filename === "string" ? record.filename : "";
    if (kbId === "" || documentId === "" || filename === "") return [];
    return [{
      kb_id: kbId,
      kb_name: typeof record.kb_name === "string" ? record.kb_name : "",
      document_id: documentId,
      filename,
      chunk_index: typeof record.chunk_index === "number" ? record.chunk_index : 0,
      total_chunks: typeof record.total_chunks === "number" ? record.total_chunks : 0,
      score: typeof record.score === "number" ? record.score : 0,
      snippet: typeof record.snippet === "string" ? record.snippet : "",
      ...(typeof record.page === "number" ? { page: record.page } : {}),
      ...(typeof record.slide === "number" ? { slide: record.slide } : {}),
    }];
  });
}

const PROVIDER_ERROR_TYPES = new Set<ProviderError["error_type"]>([
  "authentication", "permission", "invalid_request", "rate_limit", "upstream", "connection", "unknown",
]);

/** 供应商错误事件载荷白名单（main 已投影；渲染侧仍按类型/长度防御）。 */
function providerErrorOf(event: StreamEvent): ProviderError | null {
  const value = eventValue(event);
  const errorType = typeof value.error_type === "string" ? value.error_type : "";
  if (!PROVIDER_ERROR_TYPES.has(errorType as ProviderError["error_type"])) return null;
  const text = (key: string, limit: number): string =>
    typeof value[key] === "string" ? (value[key] as string).slice(0, limit) : "";
  return {
    error_type: errorType as ProviderError["error_type"],
    provider_code: text("provider_code", 64),
    detail: text("detail", 300),
    suggestion: text("suggestion", 64),
  };
}

/** 权限块建议规则安全子集（main 已按官方四字段白名单投影；渲染侧按类型再防一道，
 * 缺 source 的项视同非法丢弃——回传必须是完整官方规则）。 */
function suggestedRulesOf(event: StreamEvent): SuggestedPermissionRule[] {
  if (!Array.isArray(event.suggested_rules)) return [];
  return event.suggested_rules.flatMap((item) => {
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

/** 终态 finished_reason → 消息 lifecycle（官方四终态；R-16 无 partial_round）。 */
function lifecycleOfFinished(reason: string | undefined): string {
  switch (reason) {
    case "interrupted": return "interrupted";
    case "exceed_max_iters": return "stopped";
    case "error": return "error";
    default: return "completed";
  }
}

/** 权限决定 applied 证据（§10.2）：工具结果状态 → 权限块终态唯一权威实现。
 *
 * error/interrupted 同样是执行证据，必须结算权限块，否则块永停 submitting
 * 并在失败回退后以「决定已派发」幽灵卡复活。 */
export function permissionStateFromToolResult(state: string): string | null {
  if (state === "denied") return "rejected";
  if (state === "interrupted") return "interrupted";
  if (state === "success" || state === "error" || state === "running" || state === "finished") return "allowed";
  return null;
}

/** 轮终态闭集（§11.17.8）；终态后不再接受进行中 lifecycle 与活动指示。 */
const TERMINAL_LIFECYCLES: ReadonlySet<string> = new Set([
  "completed", "interrupted", "stopped", "error", "admission_rejected", "expired",
]);

/** 终态收口：流式块停止（轮终态后不得再有生成中/思考中动画）。 */
function settleStreamingBlocks(blocks: ChatBlock[], failed: boolean): ChatBlock[] {
  return blocks.map((block) => {
    if (block.type === "text" && block.stream_state === "streaming") {
      return { ...block, stream_state: (failed ? "failed" : "done") as TextBlock["stream_state"] };
    }
    if (block.type === "thinking" && block.stream_state === "streaming") {
      return { ...block, stream_state: "done" as const };
    }
    return block;
  });
}

/** reply 级终态不被迟到事件覆盖（§5.2）：块仍按真实结果更新，lifecycle/terminal 保持已落定终态。 */
function keepReplyTerminal(before: ChatMessage, after: ChatMessage): ChatMessage {
  if (!TERMINAL_LIFECYCLES.has(before.lifecycle) || TERMINAL_LIFECYCLES.has(after.lifecycle)) {
    return after;
  }
  return {
    ...after,
    lifecycle: before.lifecycle,
    ...(before.terminal !== undefined ? { terminal: before.terminal } : {}),
  };
}

/** 单信封 → 单消息（纯函数；不匹配该消息的信封原样返回）。 */
export function applyMessageEnvelope(message: ChatMessage, envelope: StreamEnvelope): ChatMessage {
  return keepReplyTerminal(message, mergeMessageEnvelope(message, envelope));
}

function mergeMessageEnvelope(message: ChatMessage, envelope: StreamEnvelope): ChatMessage {
  const event = envelope.event;
  const type = event.type;

  if (type === "CUSTOM:chat_dispatch_started") {
    const value = eventValue(event);
    const cmid = typeof value.client_message_id === "string" ? value.client_message_id : "";
    const replyId = typeof value.reply_id === "string" ? value.reply_id : "";
    // 计划 Step 3：只找占位 assistant——同 cmid 的本地 user 消息不得被回填（P0-1）
    if (cmid === "" || replyId === "" || message.role !== "assistant"
        || message.client_message_id !== cmid) {
      return message;
    }
    // 占位归并：只回填 reply_id/message_id，不新建气泡（§6.1）
    return {
      ...message,
      reply_id: replyId,
      message_id: replyId,
      lifecycle: message.lifecycle === "draft" ? "running" : message.lifecycle,
    };
  }

  // 其余事件按 reply_id 归属；无 reply_id 或不匹配则原样返回
  const replyId = typeof event.reply_id === "string" ? event.reply_id : "";
  if (replyId === "" || message.reply_id !== replyId) return message;

  const blocks = [...message.blocks];
  const patchBlock = (index: number, patch: Partial<ChatBlock>): void => {
    blocks[index] = { ...blocks[index], ...patch } as ChatBlock;
  };

  switch (type) {
    case "REPLY_START":
      // 同 ID 合成 REPLY_START 不清空块（§5.3）
      return { ...message, lifecycle: message.lifecycle === "draft" ? "running" : message.lifecycle };
    case "TEXT_BLOCK_START": {
      const blockId = typeof event.block_id === "string" ? event.block_id : "";
      if (blockId === "" || blockIndexOf(blocks, (b) => b.id === blockId) !== -1) break;
      blocks.push({ type: "text", id: blockId, markdown: "", stream_state: "streaming" });
      break;
    }
    case "TEXT_BLOCK_DELTA": {
      const blockId = typeof event.block_id === "string" ? event.block_id : "";
      const index = blockIndexOf(blocks, (b) => b.id === blockId);
      if (index === -1) {
        blocks.push({
          type: "text", id: blockId,
          markdown: typeof event.delta === "string" ? event.delta : "",
          stream_state: "streaming",
        });
      } else {
        const block = blocks[index] as TextBlock;
        patchBlock(index, { markdown: block.markdown + (typeof event.delta === "string" ? event.delta : "") });
      }
      break;
    }
    case "TEXT_BLOCK_END": {
      const blockId = typeof event.block_id === "string" ? event.block_id : "";
      const index = blockIndexOf(blocks, (b) => b.id === blockId);
      if (index !== -1) patchBlock(index, { stream_state: "done" });
      break;
    }
    case "THINKING_BLOCK_START": {
      const blockId = typeof event.block_id === "string" ? event.block_id : "";
      if (blockId === "" || blockIndexOf(blocks, (b) => b.id === blockId) !== -1) break;
      blocks.push({ type: "thinking", id: blockId, text: "", stream_state: "streaming" });
      break;
    }
    case "THINKING_BLOCK_DELTA": {
      const blockId = typeof event.block_id === "string" ? event.block_id : "";
      const index = blockIndexOf(blocks, (b) => b.id === blockId);
      if (index === -1) {
        blocks.push({
          type: "thinking", id: blockId,
          text: typeof event.delta === "string" ? event.delta : "",
          stream_state: "streaming",
        });
      } else {
        const block = blocks[index] as ThinkingBlock;
        patchBlock(index, { text: block.text + (typeof event.delta === "string" ? event.delta : "") });
      }
      break;
    }
    case "THINKING_BLOCK_END": {
      const blockId = typeof event.block_id === "string" ? event.block_id : "";
      const index = blockIndexOf(blocks, (b) => b.id === blockId);
      if (index !== -1) patchBlock(index, { stream_state: "done" });
      break;
    }
    case "TOOL_CALL_START": {
      const toolCallId = typeof event.tool_call_id === "string" ? event.tool_call_id : "";
      if (toolCallId === "" || blockIndexOf(blocks, (b) => b.type === "tool" && b.tool_call_id === toolCallId) !== -1) break;
      blocks.push({
        type: "tool", id: toolCallId, tool_call_id: toolCallId,
        title: typeof event.tool_call_name === "string" ? event.tool_call_name : toolCallId,
        summary: "", state: "running",
      });
      break;
    }
    case "CUSTOM:chat_tool_summary": {
      const toolCallId = typeof event.tool_call_id === "string" ? event.tool_call_id : "";
      const index = blockIndexOf(blocks, (b) => b.type === "tool" && b.tool_call_id === toolCallId);
      if (index === -1) break;
      const subagent = subAgentTaskOf(event.subagent);
      const teamAction = event.team_action === "create" || event.team_action === "delete"
        ? event.team_action : null;
      patchBlock(index, {
        title: typeof event.title === "string" ? event.title : (blocks[index] as ToolBlock).title,
        summary: typeof event.summary === "string" ? event.summary : (blocks[index] as ToolBlock).summary,
        state: typeof event.state === "string" ? event.state : (blocks[index] as ToolBlock).state,
        ...(subagent !== null ? { subagent } : {}),
        ...(teamAction !== null ? { team_action: teamAction } : {}),
      });
      break;
    }
    case "CUSTOM:chat_tool_result_delta": {
      const toolCallId = typeof event.tool_call_id === "string" ? event.tool_call_id : "";
      const index = blockIndexOf(blocks, (b) => b.type === "tool" && b.tool_call_id === toolCallId);
      if (index === -1 || typeof event.delta !== "string") break;
      const block = blocks[index] as ToolBlock;
      patchBlock(index, { result_text: `${block.result_text ?? ""}${event.delta}` });
      break;
    }
    case "CUSTOM:chat_tool_result_summary": {
      const toolCallId = typeof event.tool_call_id === "string" ? event.tool_call_id : "";
      const index = blockIndexOf(blocks, (b) => b.type === "tool" && b.tool_call_id === toolCallId);
      if (index !== -1) {
        patchBlock(index, {
          state: typeof event.state === "string" ? event.state : (blocks[index] as ToolBlock).state,
          result_summary: typeof event.summary === "string" ? event.summary : "",
          result_text: typeof event.result_text === "string" ? event.result_text : "",
        });
      }
      const askIndex = blockIndexOf(blocks, (b) => b.type === "ask" && b.tool_call_id === toolCallId);
      if (askIndex !== -1) {
        const nextState = askResultState(typeof event.state === "string" ? event.state : "");
        if (nextState !== null) {
          const answers = askAnswersOf(event.answers);
          patchBlock(askIndex, {
            state: nextState,
            ...(answers !== undefined ? { answers } : {}),
          });
        }
      }
      // 权限块凭工具结果证据收口（§10.2 applied 必须有结果证据）：同 tool_call_id 的
      // pending/submitting 块结算为终态；映射唯一权威见本文件 permissionStateFromToolResult
      const settled = permissionStateFromToolResult(typeof event.state === "string" ? event.state : "");
      if (settled !== null) {
        for (let i = 0; i < blocks.length; i += 1) {
          const block = blocks[i];
          if (block.type === "permission" && block.tool_call_id === toolCallId
              && (block.state === "pending" || block.state === "submitting")) {
            patchBlock(i, { state: settled });
          }
        }
      }
      break;
    }
    case "EXTERNAL_EXECUTION_RESULT": {
      const results = Array.isArray(event.execution_results) ? event.execution_results : [];
      for (const item of results) {
        if (typeof item !== "object" || item === null) continue;
        const record = item as Record<string, unknown>;
        const callId = typeof record.id === "string" ? record.id : "";
        if (callId === "" || record.name !== "AskUser") continue;
        const nextState = askResultState(typeof record.state === "string" ? record.state : "");
        if (nextState === null) continue;
        const index = blockIndexOf(blocks, (b) => b.type === "ask" && b.tool_call_id === callId);
        if (index === -1) continue;
        const answers = askAnswersOf(record.answers);
        patchBlock(index, {
          state: nextState,
          ...(answers !== undefined ? { answers } : {}),
        });
      }
      break;
    }
    case "CUSTOM:chat_permission_request": {
      const requestId = typeof event.permission_request_id === "string" ? event.permission_request_id : "";
      if (requestId === "") break;
      const index = blockIndexOf(blocks, (b) => b.type === "permission" && b.permission_request_id === requestId);
      const suggestedRules = suggestedRulesOf(event);
      const source = subAgentSourceOf(event.subagent);
      const block: PermissionBlock = {
        type: "permission",
        id: requestId,
        tool_call_id: typeof event.tool_call_id === "string" ? event.tool_call_id : "",
        permission_request_id: requestId,
        title: typeof event.title === "string" ? event.title : "",
        summary: typeof event.summary === "string" ? event.summary : "",
        risk: typeof event.risk === "string" ? event.risk : "",
        scope: typeof event.scope === "string" ? event.scope : "",
        request_digest: typeof event.request_digest === "string" ? event.request_digest : "",
        state: typeof event.state === "string" ? event.state : "pending",
        ...(suggestedRules.length > 0 ? { suggested_rules: suggestedRules } : {}),
        ...(source !== null ? { source_subagent: source } : {}),
      };
      if (index === -1) blocks.push(block);
      else blocks[index] = block;
      // 权限请求即轮等待用户决定（admission_rejected 终态不覆盖）
      return {
        ...message,
        blocks,
        lifecycle: message.lifecycle === "admission_rejected" ? message.lifecycle : "awaiting_permission",
      };
    }
    case "USER_CONFIRM_RESULT": {
      // 广播≠applied：只把本次提交的权限块（tool_call_ids 匹配）由 pending 转 submitting，等工具结果证据
      // （§10.2）；同轮仍有待决块（如提交后新到达的请求）则保持 awaiting_permission，
      // 否则用户已提交、轮不再等待用户：lifecycle 置回 running（复核 P2-3）
      const idSet = new Set(
        (Array.isArray(event.tool_call_ids) ? event.tool_call_ids : [])
          .filter((id): id is string => typeof id === "string"),
      );
      const confirmed = blocks.map((block) => (
        block.type === "permission" && block.state === "pending" && idSet.has(block.tool_call_id)
          ? { ...block, state: "submitting" }
          : block
      ));
      const stillAwaiting = confirmed.some(
        (block) => block.type === "permission" && block.state === "pending",
      );
      return {
        ...message,
        blocks: confirmed,
        lifecycle: message.lifecycle === "awaiting_permission" && !stillAwaiting
          ? "running" : message.lifecycle,
      };
    }
    case "CUSTOM:chat_awaiting_external": {
      // AskUser 问答载荷（五轮反馈）：显式白名单 asks → ask pending 块（upsert 同 tool_call_id）
      const asks = Array.isArray(event.asks) ? event.asks : [];
      const source = subAgentSourceOf(event.subagent);
      const nextBlocks = [...blocks];
      for (const item of asks) {
        if (typeof item !== "object" || item === null) continue;
        const ask = item as Record<string, unknown>;
        const toolCallId = typeof ask.tool_call_id === "string" ? ask.tool_call_id : "";
        if (toolCallId === "" || !Array.isArray(ask.questions)) continue;
        const index = blockIndexOf(nextBlocks, (b) => b.type === "ask" && b.tool_call_id === toolCallId);
        const existing = index === -1 ? null : nextBlocks[index];
        if (existing?.type === "ask" && existing.state !== "pending") continue; // 已答不复活
        const block: AskBlock = {
          type: "ask", id: toolCallId, tool_call_id: toolCallId,
          questions: ask.questions as AskBlock["questions"], state: "pending",
          ...(source !== null ? { source_subagent: source } : {}),
        };
        if (index === -1) nextBlocks.push(block);
        else nextBlocks[index] = block;
      }
      return { ...message, blocks: nextBlocks, lifecycle: "awaiting_external_result" };
    }
    case "CUSTOM:chat_admission_rejected": {
      // 终态收口：流式块停止（否则思考行按 streaming 标记继续转圈）；业务码进终态供展示真实原因
      const code = typeof eventValue(event).code === "string" ? String(eventValue(event).code) : "";
      return {
        ...message, lifecycle: "admission_rejected",
        ...(code !== ""
          ? {
              terminal: {
                ...(message.terminal ?? { finished_reason: "error" }),
                finished_reason: "error",
                stop_reason: code,
              },
            }
          : {}),
        blocks: settleStreamingBlocks(blocks, true),
      };
    }
    case "CUSTOM:chat_admission_unknown": {
      // 准入未知终态：业务码进终态供「错误码→文案→重新核对」链路消费；调用方显式核对。
      const noticeId = `${replyId}:chat_admission_unknown`;
      const index = blockIndexOf(blocks, (b) => b.type === "notice" && b.id === noticeId);
      const block: NoticeBlock = {
        type: "notice", id: noticeId, level: "warning",
        text: "暂无法确认准入与费用状态，请重新核对，请勿重复发送。",
      };
      if (index === -1) blocks.push(block);
      else blocks[index] = block;
      return {
        ...message,
        lifecycle: "error",
        terminal: { finished_reason: "admission_unknown", stop_reason: "CHAT_ADMISSION_UNKNOWN" },
        blocks: settleStreamingBlocks(blocks, true),
      };
    }
    case "CUSTOM:retrieval_hits": {
      const hits = retrievalHitsOf(event);
      if (hits.length === 0) break;
      const sourceIndex = blockIndexOf(blocks, (block) => block.type === "sources");
      const existing = sourceIndex === -1 ? [] : (blocks[sourceIndex] as SourcesBlock).hits;
      const seen = new Set(existing.map(hitKeyOf));
      const merged = [...existing];
      for (const hit of hits) {
        const key = hitKeyOf(hit);
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(hit);
      }
      const block: SourcesBlock = { type: "sources", id: `${replyId}:retrieval_hits`, hits: merged };
      if (sourceIndex === -1) blocks.push(block);
      else blocks[sourceIndex] = block;
      break;
    }
    case "CUSTOM:chat_input_failed":
    case "CUSTOM:chat_input_cancelled":
    case "CUSTOM:billing_stopped":
    case "CUSTOM:retrieval_failed":
    case "CUSTOM:retrieval_fatal":
    case "CUSTOM:rerank_failed":
    case "CUSTOM:context_compacted":
    case "CUSTOM:context_compaction_failed":
    case "CUSTOM:assistant_output_rejected": {
      // 安全 CUSTOM 通知：落 notice 块（upsert 同 ID，避免重复归并放大）
      const noticeId = `${replyId}:${type.slice("CUSTOM:".length)}`;
      const index = blockIndexOf(blocks, (b) => b.type === "notice" && b.id === noticeId);
      const text = typeof event.message === "string" && event.message !== ""
        ? event.message
        : typeof event.value === "object" && event.value !== null
          ? String((event.value as Record<string, unknown>).message ?? type)
          : type;
      const block: NoticeBlock = {
        type: "notice", id: noticeId,
        level: type === "CUSTOM:chat_input_cancelled" || type === "CUSTOM:context_compacted" ? "info" : "warning",
        text,
      };
      if (index === -1) blocks.push(block);
      else blocks[index] = block;
      break;
    }
    case "CUSTOM:model_provider_error": {
      const providerError = providerErrorOf(event);
      if (providerError === null) break;
      return {
        ...message,
        provider_error: providerError,
        ...(message.terminal !== undefined
          ? { terminal: { ...message.terminal, provider_error: providerError } }
          : {}),
      };
    }
    case "REPLY_END":
    case "EXCEED_MAX_ITERS":
    case "USER_INTERRUPT": {
      const reason = type === "REPLY_END"
        ? typeof event.finished_reason === "string" ? event.finished_reason : "completed"
        : type === "EXCEED_MAX_ITERS" ? "exceed_max_iters" : "interrupted";
      return {
        ...message,
        lifecycle: lifecycleOfFinished(reason),
        terminal: {
          finished_reason: reason,
          ...(message.provider_error !== undefined ? { provider_error: message.provider_error } : {}),
        },
        blocks: settleStreamingBlocks(blocks, lifecycleOfFinished(reason) === "error"),
      };
    }
    case "error":
    case "ERROR": {
      // 官方 error 终态不得覆盖 admission_rejected（§8.3）
      if (message.lifecycle === "admission_rejected") return { ...message, blocks };
      const reason = "error";
      return {
        ...message,
        lifecycle: reason,
        terminal: {
          finished_reason: reason,
          stop_reason: typeof event.code === "string" ? event.code : undefined,
          ...(message.provider_error !== undefined ? { provider_error: message.provider_error } : {}),
        },
        blocks: settleStreamingBlocks(blocks, true),
      };
    }
    default:
      break;
  }
  return { ...message, blocks };
}

// —— 信封 → 消息列表（useActiveChat 持久 relay 归并入口）——

/** 子 Agent 人机回环待决卡（独立于 Leader 消息，不写入过程区）。 */
export interface SubAgentPermissionEntry {
  reply_id: string;
  block: PermissionBlock;
}

export interface SubAgentAskEntry {
  reply_id: string;
  block: AskBlock;
}

export interface SubAgentHitlState {
  permissions: SubAgentPermissionEntry[];
  asks: SubAgentAskEntry[];
}

export function emptySubAgentHitl(): SubAgentHitlState {
  return { permissions: [], asks: [] };
}

/** 流归并状态：messages 为 MessageInfo 形状（与 useXChat.MessageInfo 语义一致）＋
 * 未知归属事件暂存（REPLY_START 先于 dispatch_started 抵达时回放）；subagentHitl 为
 * 子 Agent 镜像待决卡（reply_id 属 worker，不按 Leader reply_id 归并）。 */
export interface ChatStreamState {
  messages: MessageInfo<ChatMessage>[];
  transport: ChatTransport;
  pendingByReply: Record<string, StreamEvent[]>;
  subagentHitl: SubAgentHitlState;
}

export function emptyStreamState(): ChatStreamState {
  return {
    messages: [], transport: "connected", pendingByReply: {}, subagentHitl: emptySubAgentHitl(),
  };
}

/** 未知归属事件暂存上限（对齐 main AttachBuffer 的 1000 条语义；超限丢最旧）。 */
const MAX_PENDING_EVENTS = 1000;

/** 暂存总量超限时从最旧 key 的队首丢弃（字符串 key 保持插入序）。 */
function trimPendingByReply(map: Record<string, StreamEvent[]>): Record<string, StreamEvent[]> {
  const keys = Object.keys(map);
  let total = keys.reduce((sum, key) => sum + map[key].length, 0);
  if (total <= MAX_PENDING_EVENTS) return map;
  const next = { ...map };
  for (const key of keys) {
    if (total <= MAX_PENDING_EVENTS) break;
    const list = next[key];
    if (total - list.length >= MAX_PENDING_EVENTS) {
      delete next[key];
      total -= list.length;
    } else {
      next[key] = list.slice(total - MAX_PENDING_EVENTS); // 丢该 reply 的最旧事件
      total = MAX_PENDING_EVENTS;
    }
  }
  return next;
}

function statusOfEvent(event: StreamEvent, lifecycle: string): MessageInfo<ChatMessage>["status"] | null {
  if (lifecycle === "admission_rejected") return "success";
  if (event.type === "error" || event.type === "ERROR") return "error";
  if (event.type === "REPLY_END" || event.type === "EXCEED_MAX_ITERS" || event.type === "USER_INTERRUPT") {
    return lifecycle === "error" ? "error" : "success";
  }
  return null;
}

function applyToInfo(info: MessageInfo<ChatMessage>, envelope: StreamEnvelope): MessageInfo<ChatMessage> {
  const message = applyMessageEnvelope(info.message, envelope);
  const status = statusOfEvent(envelope.event, message.lifecycle) ?? info.status;
  return { ...info, message, status };
}

/** 立即收养的事件集：终态与权限请求（高价值事件不等第二个事件，避免"刷新后才出现"）。 */
const ADOPT_IMMEDIATE_EVENTS = new Set([
  "REPLY_END", "EXCEED_MAX_ITERS", "USER_INTERRUPT",
  "error", "ERROR", "CUSTOM:chat_admission_rejected", "CUSTOM:chat_admission_unknown",
  "CUSTOM:chat_permission_request", "EXTERNAL_EXECUTION_RESULT",
]);

/**
 * 无主 reply 事件收养（2026-12-01 二轮反馈）：dispatch_started 缺失或占位已被快照替换时，
 * 把事件挂到草稿占位（或新建助手消息）并回放缓冲，保证实时可见；后续 dispatch 抵达幂等。
 */
function adoptReply(
  messages: MessageInfo<ChatMessage>[],
  replyId: string,
  buffered: StreamEvent[],
  current: StreamEvent,
  envelope: StreamEnvelope,
): MessageInfo<ChatMessage>[] {
  const events = [...buffered, current];
  const placeholderIndex = messages.findIndex((info) => (
    info.message.role === "assistant"
    && info.message.reply_id === undefined
    && info.message.lifecycle === "draft"
  ));
  if (placeholderIndex === -1) {
    let adopted: MessageInfo<ChatMessage> = {
      id: replyId,
      status: "updating",
      message: {
        schema_version: CHAT_MESSAGE_SCHEMA_VERSION,
        message_id: replyId,
        reply_id: replyId,
        role: "assistant",
        lifecycle: "running",
        blocks: [],
        transport: "connected",
      },
    };
    for (const event of events) adopted = applyToInfo(adopted, { ...envelope, event });
    return [...messages, adopted];
  }
  return messages.map((info, index) => {
    if (index !== placeholderIndex) return info;
    let adopted: MessageInfo<ChatMessage> = {
      ...info,
      message: {
        ...info.message,
        message_id: replyId,
        reply_id: replyId,
        lifecycle: info.message.lifecycle === "draft" ? "running" : info.message.lifecycle,
      },
    };
    for (const event of events) adopted = applyToInfo(adopted, { ...envelope, event });
    return adopted;
  });
}

/** 子 Agent 权限请求块（仅白名单字段；reply_id 由外层待决卡条目携带）。 */
function subAgentPermissionBlockOf(event: StreamEvent, source: SubAgentSource): PermissionBlock | null {
  const requestId = typeof event.permission_request_id === "string" ? event.permission_request_id : "";
  if (requestId === "") return null;
  const suggestedRules = suggestedRulesOf(event);
  return {
    type: "permission",
    id: requestId,
    tool_call_id: typeof event.tool_call_id === "string" ? event.tool_call_id : "",
    permission_request_id: requestId,
    title: typeof event.title === "string" ? event.title : "",
    summary: typeof event.summary === "string" ? event.summary : "",
    risk: typeof event.risk === "string" ? event.risk : "",
    scope: typeof event.scope === "string" ? event.scope : "",
    request_digest: typeof event.request_digest === "string" ? event.request_digest : "",
    state: typeof event.state === "string" ? event.state : "pending",
    source_subagent: source,
    ...(suggestedRules.length > 0 ? { suggested_rules: suggestedRules } : {}),
  };
}

function subAgentAskEntriesOf(
  event: StreamEvent,
  source: SubAgentSource,
  replyId: string,
): SubAgentAskEntry[] {
  const asks = Array.isArray(event.asks) ? event.asks : [];
  const entries: SubAgentAskEntry[] = [];
  for (const item of asks) {
    if (typeof item !== "object" || item === null) continue;
    const ask = item as Record<string, unknown>;
    const toolCallId = typeof ask.tool_call_id === "string" ? ask.tool_call_id : "";
    if (toolCallId === "" || !Array.isArray(ask.questions)) continue;
    entries.push({
      reply_id: replyId,
      block: {
        type: "ask",
        id: toolCallId,
        tool_call_id: toolCallId,
        questions: ask.questions as AskBlock["questions"],
        state: "pending",
        source_subagent: source,
      },
    });
  }
  return entries;
}

/**
 * 子 Agent 人机回环事件归并（返回 null＝非本类事件，交回常规 reply_id 归并）：
 * 带来源标注的权限/问答请求只入 subagentHitl（即使 reply_id 不属 Leader 消息也不收养
 * 成 Leader 气泡）；清除事件按 worker_session_id + reply_id 移除待决卡。
 */
function applySubAgentHitl(state: ChatStreamState, event: StreamEvent): ChatStreamState | null {
  if (event.type === "CUSTOM:chat_subagent_hitl_cleared") {
    const workerSessionId = typeof event.worker_session_id === "string" ? event.worker_session_id : "";
    const replyId = typeof event.reply_id === "string" ? event.reply_id : "";
    if (workerSessionId === "" || replyId === "") return state;
    const permissions = state.subagentHitl.permissions.filter((entry) => !(
      entry.reply_id === replyId && entry.block.source_subagent?.session_id === workerSessionId
    ));
    const asks = state.subagentHitl.asks.filter((entry) => !(
      entry.reply_id === replyId && entry.block.source_subagent?.session_id === workerSessionId
    ));
    if (permissions.length === state.subagentHitl.permissions.length
      && asks.length === state.subagentHitl.asks.length) return state;
    return { ...state, subagentHitl: { permissions, asks } };
  }
  const tagged = event.subagent !== undefined && event.subagent !== null;
  const isPermission = event.type === "CUSTOM:chat_permission_request";
  const isExternal = event.type === "CUSTOM:chat_awaiting_external";
  if (!isPermission && !isExternal) return null;
  if (!tagged) return null;
  const source = subAgentSourceOf(event.subagent);
  if (source === null) return state; // 带来源标注却形状非法：丢弃，不回落进 Leader 消息
  const replyId = typeof event.reply_id === "string" ? event.reply_id : "";
  if (replyId === "") return state;
  if (isPermission) {
    const block = subAgentPermissionBlockOf(event, source);
    if (block === null) return state;
    const permissions = [...state.subagentHitl.permissions];
    const index = permissions.findIndex((entry) => (
      entry.reply_id === replyId
      && entry.block.source_subagent?.session_id === source.session_id
      && entry.block.permission_request_id === block.permission_request_id
    ));
    const entry: SubAgentPermissionEntry = { reply_id: replyId, block };
    if (index === -1) permissions.push(entry);
    else permissions[index] = entry;
    return { ...state, subagentHitl: { ...state.subagentHitl, permissions } };
  }
  const incoming = subAgentAskEntriesOf(event, source, replyId);
  if (incoming.length === 0) return state;
  const asks = [...state.subagentHitl.asks];
  for (const entry of incoming) {
    const index = asks.findIndex((candidate) => (
      candidate.reply_id === replyId
      && candidate.block.source_subagent?.session_id === source.session_id
      && candidate.block.tool_call_id === entry.block.tool_call_id
    ));
    if (index === -1) asks.push(entry);
    else if (asks[index]?.block.state === "pending") asks[index] = entry; // 已答不复活
  }
  return { ...state, subagentHitl: { ...state.subagentHitl, asks } };
}

function mergeEnvelope(state: ChatStreamState, envelope: StreamEnvelope, messages: MessageInfo<ChatMessage>[]): ChatStreamState {
  const event = envelope.event;
  let next: MessageInfo<ChatMessage>[] | null = null;
  let transport = state.transport;
  let pendingByReply = state.pendingByReply;
  const subagentHitl = state.subagentHitl;

  if (event.type === "TRANSPORT_ERROR") {
    return { ...state, messages, transport: "offline", subagentHitl };
  }
  const handledSubagent = applySubAgentHitl(state, event);
  if (handledSubagent !== null) return handledSubagent;

  if (event.type === "CUSTOM:chat_dispatch_started") {
    const value = eventValue(event);
    const cmid = typeof value.client_message_id === "string" ? value.client_message_id : "";
    const replyId = typeof value.reply_id === "string" ? value.reply_id : "";
    // 只找占位 assistant（计划 Step 3/P0-1）：同 cmid 的 user 消息不回填
    next = messages.map((info) => (
      info.message.role === "assistant" && info.message.client_message_id === cmid
        ? applyToInfo(info, envelope)
        : info
    ));
    // 映射建立后回放该 reply 的暂存事件（REPLY_START 等先于映射抵达）
    const buffered = pendingByReply[replyId];
    if (buffered !== undefined) {
      for (const bufferedEvent of buffered) {
        next = next.map((info) => (
          info.message.reply_id === replyId
            ? applyToInfo(info, { ...envelope, event: bufferedEvent })
            : info
        ));
      }
      const rest = { ...pendingByReply };
      delete rest[replyId];
      pendingByReply = rest;
    }
    return { messages: next, transport, pendingByReply, subagentHitl };
  }

  const replyId = typeof event.reply_id === "string" ? event.reply_id : "";
  if (replyId === "") return { ...state, messages, transport, pendingByReply };
  const hasTarget = messages.some((info) => info.message.reply_id === replyId);
  if (!hasTarget) {
    const buffered = pendingByReply[replyId] ?? [];
    // 第二个无主事件、终态或权限请求：认定 dispatch 缺失/占位已失，收养并回放（2026-12-01 兜底）
    if (buffered.length > 0 || ADOPT_IMMEDIATE_EVENTS.has(event.type)) {
      next = adoptReply(messages, replyId, buffered, event, envelope);
      const rest = { ...pendingByReply };
      delete rest[replyId];
      return { messages: next, transport, pendingByReply: rest, subagentHitl };
    }
    // 首个无主事件：暂存等 dispatch_started 建立映射后回放（上限 1000，超限丢最旧）
    pendingByReply = trimPendingByReply({ ...pendingByReply, [replyId]: [event] });
    return { messages, transport, pendingByReply, subagentHitl };
  }
  next = messages.map((info) => (info.message.reply_id === replyId ? applyToInfo(info, envelope) : info));
  return { messages: next, transport, pendingByReply, subagentHitl };
}

/** 单个 relay 信封归并到流状态（纯函数；stream 代际门由 useActiveChat 把守）。 */
export function applyStreamEnvelope(state: ChatStreamState, envelope: StreamEnvelope): ChatStreamState {
  return mergeEnvelope(state, envelope, state.messages);
}

// —— Provider ——

/** UWork 聊天 Provider：每会话激活由 useActiveChat 创建，不缓存、不跨会话复用（§6.1）。 */
export class UWorkChatProvider extends AbstractChatProvider<ChatMessage, ChatSendBody, SSEOutput> {
  /** 当前请求参数（REQUEST_COMPLETE 首块找回占位用；单活动槽内一次一个请求）。 */
  private currentRequestParams: Partial<ChatSendInput> | null = null;

  transformParams(requestParams: Partial<ChatSendBody>, options: XRequestOptions<ChatSendBody, SSEOutput, ChatMessage>): ChatSendBody {
    const params = requestParams as Partial<ChatSendInput>;
    this.currentRequestParams = params;
    // 载荷形态直通（transformParams 结果回灌/重放场景）
    if (typeof (requestParams as Partial<ChatSendPayload>).payload === "object") {
      return requestParams as ChatSendPayload;
    }
    // owner/session 上下文由 useActiveChat 写入 options.params（草稿→会话迁移不重建实例）
    const ctx = (options?.params ?? {}) as Partial<ChatOwnerContext>;
    const cmid = params.client_message_id ?? "";
    const payload: ChatSendPayload["payload"] = {
      text: params.text ?? "",
      model_id: params.modelId ?? "",
      ...(params.content_parts !== undefined ? { content_parts: params.content_parts } : {}),
    };
    const spaceId = params.spaceId ?? ctx.space_id;
    if (spaceId !== undefined && spaceId !== "") payload.space_id = spaceId;
    if (params.attachmentIds !== undefined && params.attachmentIds.length > 0) {
      payload.attachment_ids = params.attachmentIds;
    }
    if (params.permission_mode !== undefined) payload.permission_mode = params.permission_mode;
    return {
      client_message_id: cmid,
      owner_type: ctx.owner_type ?? "draft",
      owner_id: ctx.owner_id ?? "",
      payload,
    };
  }

  transformLocalMessage(requestParams: Partial<ChatSendInput>): ChatMessage {
    return localUserMessage(requestParams);
  }

  transformMessage(info: TransformMessage<ChatMessage, SSEOutput>): ChatMessage {
    // 只处理合成 REQUEST_COMPLETE；内容归并由持久 relay 的 applyStreamEnvelope 负责
    if (info.originMessage !== undefined) return info.originMessage;
    const fallback = requestPlaceholder(
      (this.currentRequestParams ?? { client_message_id: "" }) as ChatSendInput,
    );
    // REQUEST_COMPLETE 首块（无 originMessage）：从消息列表找回当前请求的 assistant 消息，
    // 保留 relay 已归并的 reply_id/块；找不到时回退稳定占位。
    let current: ChatMessage | undefined;
    try {
      const cmid = this.currentRequestParams?.client_message_id;
      current = this.getMessages().find(
        (item) => item.role === "assistant" && (cmid === undefined || item.client_message_id === cmid),
      );
    } catch {
      current = undefined; // 未注入 getMessages（纯 Provider 实例化场景）
    }
    return current ?? fallback;
  }
}
