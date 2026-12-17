/** 子 Agent 展示模型（US-CLI-100；software-design §8.18）：角色/状态/成员流视图派生。
 *  状态只由真实信号推导（AgentCreate 工具终态、团队详情成员状态、成员流消息 lifecycle），不伪造耗时。
 */

import type { MessageInfo } from "@ant-design/x-sdk";
import type {
  ChatMessage, ChatStreamState, SubAgentTaskInfo,
} from "./UWorkChatProvider";
import { subAgentTaskOf } from "./UWorkChatProvider";

export interface SubAgentTeamMember {
  agent_id: string;
  session_id: string;
  name: string;
  status: string;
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

export interface SubAgentMemberStream {
  chat: ChatStreamState;
  seeded: boolean;
  unavailable: boolean;
}

export interface SubAgentStoreState {
  leaderSessionId: string | null;
  team: SubAgentTeamView | null;
  meta: Record<string, SubAgentMeta>;
  streams: Record<string, SubAgentMemberStream>;
  missingName: string | null;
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
      members.push({
        agent_id: agentId,
        session_id: sessionId,
        name: str(record.name),
        status: str(record.status),
      });
    }
  }
  return {
    id: str(team.id),
    leader: { agent_id: leaderAgentId, session_id: leaderSessionId, name: str(leader.name) },
    members,
  };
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

/** Leader 消息中的 AgentCreate 行 → 按成员名索引的角色/任务/工具终态（最新一条生效）。 */
export function subAgentMetaOf(
  messages: MessageInfo<ChatMessage>[],
): Record<string, SubAgentMeta> {
  const meta: Record<string, SubAgentMeta> = {};
  for (const info of messages) {
    for (const block of info.message.blocks) {
      if (block.type !== "tool") continue;
      const subagent = subAgentInfoOfBlock(block as unknown as {
        title?: unknown; summary?: unknown; subagent?: unknown;
      });
      if (subagent === null) continue;
      const previous = meta[subagent.name];
      meta[subagent.name] = {
        name: subagent.name,
        role: normalizeSubAgentRole(subagent.role),
        task: subagent.task !== "" ? subagent.task : previous?.task ?? "",
        toolState: block.state,
      };
    }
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

/** 成员状态派生：工具终态 + 成员流 lifecycle + 团队详情成员官方状态；无信号不伪造。 */
export function subAgentStatusOf(input: {
  toolState?: string;
  memberStatus?: string;
  messages?: MessageInfo<ChatMessage>[];
  settled?: boolean;
}): SubAgentStatus {
  const toolState = input.toolState ?? "";
  if (toolState === "error") return { label: "失败", tone: "error" };
  if (toolState === "denied") return { label: "已拒绝", tone: "error" };
  if (toolState === "interrupted") return { label: "已中断", tone: "muted" };
  const status = input.memberStatus ?? "";
  if (status === "awaiting_permission") return { label: "等待确认", tone: "warning" };
  if (status === "awaiting_external_result") return { label: "等待回答", tone: "warning" };
  const lifecycle = input.messages !== undefined ? memberLifecycleOf(input.messages) : null;
  if (lifecycle === "running" || lifecycle === "draft" || lifecycle === "waiting_admission") {
    return { label: "运行中", tone: "running" };
  }
  if (lifecycle === "awaiting_permission") return { label: "等待确认", tone: "warning" };
  if (lifecycle === "awaiting_external_result") return { label: "等待回答", tone: "warning" };
  if (lifecycle === "completed") return { label: "已完成", tone: "success" };
  if (lifecycle === "error" || lifecycle === "admission_rejected") return { label: "已失败", tone: "error" };
  if (lifecycle === "interrupted") return { label: "已中断", tone: "muted" };
  if (lifecycle === "stopped" || lifecycle === "expired") return { label: "已停止", tone: "muted" };
  if (status === "running") return { label: "运行中", tone: "running" };
  if (status === "idle") return { label: "空闲", tone: "muted" };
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
    const meta = state.meta[member.name];
    const stream = state.streams[member.session_id];
    const messages = stream?.chat.messages ?? [];
    const role = normalizeSubAgentRole(meta?.role ?? "");
    const status = subAgentStatusOf({
      ...(meta !== undefined ? { toolState: meta.toolState } : {}),
      memberStatus: member.status,
      messages,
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
