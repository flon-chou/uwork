/** 子 Agent 展示模型（US-CLI-100；software-design §8.18）：角色/状态/成员流视图派生。
 *  状态只由真实信号推导（AgentCreate 工具终态、团队详情成员状态、成员流消息 lifecycle），不伪造耗时。
 */

import type { MessageInfo } from "@ant-design/x-sdk";
import type {
  ChatMessage, ChatStreamState, SubAgentTaskInfo,
} from "./UWorkChatProvider";
import { subAgentTaskOf } from "./UWorkChatProvider";

export type SubAgentMemberRole = "created" | "invited" | "";

export interface SubAgentTeamMember {
  agent_id: string;
  session_id: string;
  name: string;
  status: string;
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
  /** 历史种子已落地（仅历史展示证据，其 lifecycle 不冒充实时状态）。 */
  seeded: boolean;
  unavailable: boolean;
  /** 实时 lifecycle 证据（仅实时信封产生；历史种子不写入）。 */
  liveLifecycle: string | null;
  /** 实时 lifecycle 证据到达序（与团队快照观测序比较新近性）。 */
  liveSeq: number | null;
}

export interface SubAgentStoreState {
  leaderSessionId: string | null;
  team: SubAgentTeamView | null;
  /** 团队详情快照的观测序；与成员流实时证据按新近性比较（新者胜出）。 */
  teamObservedSeq: number | null;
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

/** 成员流最新助手消息的 lifecycle（无则 null）。 */
export function memberLifecycleOf(messages: MessageInfo<ChatMessage>[]): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]?.message;
    if (message?.role === "assistant") return message.lifecycle;
  }
  return null;
}

function statusFromLifecycle(lifecycle: string): SubAgentStatus | null {
  if (lifecycle === "running" || lifecycle === "draft" || lifecycle === "waiting_admission") {
    return { label: "运行中", tone: "running" };
  }
  if (lifecycle === "awaiting_permission") return { label: "等待确认", tone: "warning" };
  if (lifecycle === "awaiting_external_result") return { label: "等待回答", tone: "warning" };
  if (lifecycle === "completed") return { label: "已完成", tone: "success" };
  if (lifecycle === "error" || lifecycle === "admission_rejected") return { label: "已失败", tone: "error" };
  if (lifecycle === "interrupted") return { label: "已中断", tone: "muted" };
  if (lifecycle === "stopped" || lifecycle === "expired") return { label: "已停止", tone: "muted" };
  return null;
}

function statusFromMemberStatus(status: string): SubAgentStatus | null {
  if (status === "awaiting_permission") return { label: "等待确认", tone: "warning" };
  if (status === "awaiting_external_result") return { label: "等待回答", tone: "warning" };
  if (status === "running") return { label: "运行中", tone: "running" };
  if (status === "idle") return { label: "空闲", tone: "muted" };
  return null;
}

/** 成员状态派生：工具终态优先，其后按证据新近性取团队快照与成员流实时 lifecycle 的最新者；
 *  历史种子 lifecycle 仅作最旧兜底，不冒充实时状态；无信号不伪造。 */
export function subAgentStatusOf(input: {
  toolState?: string;
  memberStatus?: string;
  messages?: MessageInfo<ChatMessage>[];
  /** 历史种子标记：种子 lifecycle 仅历史展示证据。 */
  seeded?: boolean;
  /** 实时 lifecycle 证据（实时信封产生）；与 liveSeq 配对。 */
  liveLifecycle?: string | null;
  liveSeq?: number | null;
  /** 团队详情快照观测序。 */
  teamSeq?: number | null;
  settled?: boolean;
}): SubAgentStatus {
  const toolState = input.toolState ?? "";
  if (toolState === "error") return { label: "失败", tone: "error" };
  if (toolState === "denied") return { label: "已拒绝", tone: "error" };
  if (toolState === "interrupted") return { label: "已中断", tone: "muted" };
  let liveLifecycle: string | null = null;
  let liveSeq: number | null = null;
  let seedLifecycle: string | null = null;
  if (input.liveLifecycle !== undefined) {
    liveLifecycle = input.liveLifecycle;
    liveSeq = input.liveSeq ?? (liveLifecycle !== null ? 1 : null);
    if (input.seeded === true && input.messages !== undefined) {
      seedLifecycle = memberLifecycleOf(input.messages);
    }
  } else if (input.seeded === true) {
    seedLifecycle = input.messages !== undefined ? memberLifecycleOf(input.messages) : null;
  } else if (input.messages !== undefined) {
    liveLifecycle = memberLifecycleOf(input.messages);
    liveSeq = liveLifecycle !== null ? input.liveSeq ?? 1 : null;
  }
  const evidence: Array<{ seq: number; status: SubAgentStatus }> = [];
  if (liveLifecycle !== null && liveSeq !== null) {
    const status = statusFromLifecycle(liveLifecycle);
    if (status !== null) evidence.push({ seq: liveSeq, status });
  }
  const memberStatus = input.memberStatus ?? "";
  if (memberStatus !== "") {
    const status = statusFromMemberStatus(memberStatus);
    if (status !== null) evidence.push({ seq: input.teamSeq ?? 0, status });
  }
  if (seedLifecycle !== null) {
    const status = statusFromLifecycle(seedLifecycle);
    if (status !== null) evidence.push({ seq: Number.NEGATIVE_INFINITY, status });
  }
  let newest: { seq: number; status: SubAgentStatus } | null = null;
  for (const candidate of evidence) {
    if (newest === null || candidate.seq > newest.seq) newest = candidate;
  }
  if (newest !== null) return newest.status;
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
      teamSeq: state.teamObservedSeq,
      messages,
      seeded: stream?.seeded ?? false,
      liveLifecycle: stream?.liveLifecycle ?? null,
      liveSeq: stream?.liveSeq ?? null,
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
