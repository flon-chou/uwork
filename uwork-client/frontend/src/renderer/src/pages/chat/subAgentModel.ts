/** 子 Agent 展示模型（US-CLI-100；software-design §8.18）：角色/状态/成员流视图派生。
 *  状态只由真实信号推导（AgentCreate 工具终态、团队详情成员状态、成员流消息 lifecycle），不伪造耗时。
 */

import type { MessageInfo } from "@ant-design/x-sdk";
import type {
  ChatMessage, ChatStreamState, SubAgentTaskInfo,
} from "./UWorkChatProvider";
import { subAgentTaskOf } from "./UWorkChatProvider";

export type SubAgentMemberRole = "created" | "invited" | "";

/** 官方 ReplyFinishedReason 值域；"" 表示尚无终态事实。 */
export type SubAgentFinishedReason =
  | "completed" | "interrupted" | "exceed_max_iters" | "error" | "";

export interface SubAgentTeamMember {
  agent_id: string;
  session_id: string;
  name: string;
  status: string;
  /** 官方最新助手回复 finished_reason（内核仅在成员 status=idle 时读取；无终态为 ""）。 */
  last_reply_finished_reason?: SubAgentFinishedReason;
  /** 官方 TeamRecord.data.members.role：created=AgentCreate 生成，invited=借用，""=未知（旧形状）。 */
  role: SubAgentMemberRole;
}

export interface SubAgentTeamView {
  id: string;
  leader: { agent_id: string; session_id: string; name: string };
  members: SubAgentTeamMember[];
}

export interface SubAgentMeta {
  name: string;
  role: string;
  task: string;
  toolState: string;
}

/** AgentCreate 卡片的结构化归属事实：团队代际来自 Leader 历史中成功的 TeamCreate/TeamDelete。 */
export interface SubAgentCardMeta extends SubAgentMeta {
  toolCallId: string;
  generation: number | null;
  /** 是否属于当前活跃团队代际（generation 非空且等于 activeGeneration）。 */
  current: boolean;
}

export interface SubAgentCardFacts {
  cards: Record<string, SubAgentCardMeta>;
  activeGeneration: number | null;
}

export interface SubAgentMemberStream {
  chat: ChatStreamState;
  /** 历史种子已落地（仅历史展示证据，不参与状态推导）。 */
  seeded: boolean;
  unavailable: boolean;
}

export interface SubAgentStoreState {
  leaderSessionId: string | null;
  team: SubAgentTeamView | null;
  meta: Record<string, SubAgentMeta>;
  cards: Record<string, SubAgentCardMeta>;
  activeGeneration: number | null;
  streams: Record<string, SubAgentMemberStream>;
}

export type SubAgentStatusTone = "running" | "success" | "error" | "warning" | "muted";

export interface SubAgentStatus {
  label: string;
  tone: SubAgentStatusTone;
}

export interface SubAgentMemberView {
  agent_id: string;
  session_id: string;
  name: string;
  role: string;
  roleLabel: string;
  statusLabel: string;
  statusTone: SubAgentStatusTone;
  task: string;
  messages: MessageInfo<ChatMessage>[];
  unavailable: boolean;
  report: string;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

const FINISHED_REASONS: ReadonlySet<string> = new Set([
  "completed", "interrupted", "exceed_max_iters", "error",
]);

/** 官方 finished_reason 安全投影：仅接受官方枚举值，非法/缺失为 ""。 */
export function finishedReasonOf(value: unknown): SubAgentFinishedReason {
  return typeof value === "string" && FINISHED_REASONS.has(value)
    ? value as SubAgentFinishedReason
    : "";
}

/** 团队详情安全投影（renderer 自持形状；主进程 chat:team 已做白名单）。 */
export function parseTeamView(raw: unknown): SubAgentTeamView | null {
  if (typeof raw !== "object" || raw === null) return null;
  const team = raw as Record<string, unknown>;
  const leaderRaw = team.leader;
  if (typeof leaderRaw !== "object" || leaderRaw === null) return null;
  const leader = leaderRaw as Record<string, unknown>;
  const leaderAgentId = str(leader.agent_id);
  const leaderSessionId = str(leader.session_id);
  if (leaderAgentId === "" || leaderSessionId === "") return null;
  const members: SubAgentTeamMember[] = [];
  if (Array.isArray(team.members)) {
    for (const item of team.members) {
      if (typeof item !== "object" || item === null) continue;
      const record = item as Record<string, unknown>;
      const agentId = str(record.agent_id);
      const sessionId = str(record.session_id);
      if (agentId === "" || sessionId === "") continue;
      const rawRole = str(record.role);
      members.push({
        agent_id: agentId,
        session_id: sessionId,
        name: str(record.name),
        status: str(record.status),
        last_reply_finished_reason: finishedReasonOf(record.last_reply_finished_reason),
        role: rawRole === "created" || rawRole === "invited" ? rawRole : "",
      });
    }
  }
  return {
    id: str(team.id),
    leader: { agent_id: leaderAgentId, session_id: leaderSessionId, name: str(leader.name) },
    members,
  };
}

/** AgentCreate 卡片 → 当前 Leader 同团队内同名生成成员（官方 TeamMember role=created，唯一才解析）。
 *  同名邀请成员（role=invited）或其他团队同名成员不参与解析，找不到返回 null。 */
export function createdSubAgentMember(
  team: SubAgentTeamView | null,
  name: string,
): SubAgentTeamMember | null {
  if (team === null || name === "") return null;
  const matches = team.members.filter((member) => member.role === "created" && member.name === name);
  return matches.length === 1 ? matches[0] : null;
}

/** 角色归一：缺省或 default 等同 GeneralPurpose（官方模板语义）。 */
export function normalizeSubAgentRole(role: string): string {
  const trimmed = role.trim();
  return trimmed === "" || trimmed === "default" ? "GeneralPurpose" : trimmed;
}

/** 角色展示标签：Explore＝只读调研，GeneralPurpose＝通用；未知类型原样显示。 */
export function subAgentRoleLabel(role: string): string {
  const normalized = normalizeSubAgentRole(role);
  if (normalized === "Explore") return "只读调研";
  if (normalized === "GeneralPurpose") return "通用";
  return normalized;
}

/** AgentCreate 工具块 → 子 Agent 信息（优先结构化安全字段，回落行摘要前缀）。 */
export function subAgentInfoOfBlock(block: {
  title?: unknown; summary?: unknown; subagent?: unknown;
}): SubAgentTaskInfo | null {
  const structured = subAgentTaskOf(block.subagent);
  if (structured !== null) return structured;
  if (block.title !== "子 Agent") return null;
  const summary = typeof block.summary === "string" ? block.summary : "";
  const prefix = "子 Agent · ";
  if (!summary.startsWith(prefix)) return null;
  const parts = summary.slice(prefix.length).split(" · ");
  const name = (parts[0] ?? "").trim();
  if (name === "") return null;
  return { name, role: normalizeSubAgentRole(parts[1] ?? ""), task: "" };
}

/** Leader 历史结构化事实：按官方团队工具边界（成功 TeamCreate 开代、成功 TeamDelete 关代）
 *  给每条 AgentCreate 卡片标注团队代际；官方 AgentCreate 结果只有文本、team_updated 载荷为空、
 *  TeamOrigin 不含 team id，因此没有边界/状态证据的历史卡 current=false（保守不解析）。 */
export function subAgentCardsOf(
  messages: MessageInfo<ChatMessage>[],
): SubAgentCardFacts {
  const cards: Record<string, SubAgentCardMeta> = {};
  let active: number | null = null;
  let nextGeneration = 0;
  for (const info of messages) {
    for (const block of info.message.blocks) {
      if (block.type !== "tool") continue;
      const state = typeof block.state === "string" ? block.state : "";
      if (block.team_action === "create" && state === "success") {
        nextGeneration += 1;
        active = nextGeneration;
        continue;
      }
      if (block.team_action === "delete" && state === "success") {
        active = null;
        continue;
      }
      const subagent = subAgentInfoOfBlock(block as unknown as {
        title?: unknown; summary?: unknown; subagent?: unknown;
      });
      if (subagent === null) continue;
      const toolCallId = typeof block.tool_call_id === "string" && block.tool_call_id !== ""
        ? block.tool_call_id : block.id;
      if (toolCallId === "") continue;
      cards[toolCallId] = {
        name: subagent.name,
        role: normalizeSubAgentRole(subagent.role),
        task: subagent.task,
        toolState: state,
        toolCallId,
        generation: active,
        current: false,
      };
    }
  }
  for (const card of Object.values(cards)) {
    card.current = card.generation !== null && card.generation === active;
  }
  return { cards, activeGeneration: active };
}

/** 卡片可解析证据：工具终态 success（创建成功）且属于当前活跃团队代际。 */
export function subAgentCardResolvable(
  card: SubAgentCardMeta | undefined,
): card is SubAgentCardMeta {
  return card !== undefined && card.current && card.toolState === "success";
}

/** Leader 消息中的 AgentCreate 行 → 当前团队代际成员的角色/任务/工具终态（成功卡优先）。 */
export function subAgentMetaOf(
  messages: MessageInfo<ChatMessage>[],
): Record<string, SubAgentMeta> {
  const { cards } = subAgentCardsOf(messages);
  const meta: Record<string, SubAgentMeta> = {};
  for (const card of Object.values(cards)) {
    if (!card.current) continue;
    const previous = meta[card.name];
    if (previous !== undefined && previous.toolState === "success" && card.toolState !== "success") {
      continue;
    }
    meta[card.name] = {
      name: card.name,
      role: card.role,
      task: card.task !== "" ? card.task : previous?.task ?? "",
      toolState: card.toolState,
    };
  }
  return meta;
}

function statusFromActiveMemberStatus(status: string): SubAgentStatus | null {
  if (status === "awaiting_permission") return { label: "等待确认", tone: "warning" };
  if (status === "awaiting_external_result") return { label: "等待回答", tone: "warning" };
  if (status === "running") return { label: "运行中", tone: "running" };
  return null;
}

function statusFromFinishedReason(reason: string): SubAgentStatus | null {
  if (reason === "error") return { label: "已失败", tone: "error" };
  if (reason === "completed") return { label: "已完成", tone: "success" };
  if (reason === "interrupted") return { label: "已中断", tone: "muted" };
  if (reason === "exceed_max_iters") return { label: "已停止", tone: "muted" };
  return null;
}

/** 成员状态派生（§8.18）：只直映官方显式事实——活跃/停驻取官方 SessionStatus，
 *  无运行租约（idle）时取最新助手回复的官方 finished_reason；均无终态事实时为官方空闲。 */
export function subAgentStatusOf(input: {
  toolState?: string;
  memberStatus?: string;
  lastReplyFinishedReason?: string;
  settled?: boolean;
}): SubAgentStatus {
  const toolState = input.toolState ?? "";
  if (toolState === "error") return { label: "失败", tone: "error" };
  if (toolState === "denied") return { label: "已拒绝", tone: "error" };
  if (toolState === "interrupted") return { label: "已中断", tone: "muted" };
  const memberStatus = input.memberStatus ?? "";
  const active = statusFromActiveMemberStatus(memberStatus);
  if (active !== null) return active;
  const terminal = statusFromFinishedReason(input.lastReplyFinishedReason ?? "");
  if (terminal !== null) return terminal;
  if (memberStatus === "idle") return { label: "空闲", tone: "muted" };
  if (toolState === "success") return { label: "已创建", tone: "success" };
  if (input.settled === true) return { label: "结果未确认", tone: "muted" };
  return { label: "创建中", tone: "running" };
}

/** 最新汇报一行：最后一条助手消息的正文文本（折叠空白，供列表单行省略展示）。 */
export function latestReportOf(messages: MessageInfo<ChatMessage>[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]?.message;
    if (message?.role !== "assistant") continue;
    const text = message.blocks
      .map((block) => (block.type === "text" ? block.markdown : ""))
      .join("\n")
      .replace(/\s+/g, " ")
      .trim();
    if (text !== "") return text;
  }
  return "";
}

/** 团队详情 + AgentCreate 元数据 + 成员流 → 右栏展示视图（顺序按团队详情成员表）。 */
export function subAgentMemberViews(state: SubAgentStoreState): SubAgentMemberView[] {
  if (state.team === null) return [];
  return state.team.members.map((member) => {
    // AgentCreate 元数据只属于同名生成成员；邀请成员即使同名也不借用其角色/任务原文
    const meta = member.role === "invited" ? undefined : state.meta[member.name];
    const stream = state.streams[member.session_id];
    const messages = stream?.chat.messages ?? [];
    const role = normalizeSubAgentRole(meta?.role ?? "");
    const status = subAgentStatusOf({
      ...(meta !== undefined ? { toolState: meta.toolState } : {}),
      memberStatus: member.status,
      lastReplyFinishedReason: member.last_reply_finished_reason ?? "",
    });
    return {
      agent_id: member.agent_id,
      session_id: member.session_id,
      name: member.name,
      role,
      roleLabel: subAgentRoleLabel(role),
      statusLabel: status.label,
      statusTone: status.tone,
      task: meta?.task ?? "",
      messages,
      unavailable: stream?.unavailable ?? false,
      report: latestReportOf(messages),
    };
  });
}
