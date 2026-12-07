/** 会话状态推送契约（设计 §8.17.4/§11.17.9）：内核 SSE → 主进程 → renderer。 */

export type SessionPhase = "idle" | "sending" | "running" | "failed";

export type SessionTerminalState =
  | "completed" | "failed" | "interrupted" | "stopped" | "expired";

export interface SessionStatusItem {
  session_id: string;
  agent_id: string;
  phase: SessionPhase;
  waiting: boolean;
  title: string;
  updated_at: string;
  unread_position: string | null;
  status_revision: number;
  last_terminal_state: SessionTerminalState | null;
}

export type SessionStatusEvent =
  | { type: "sessions_snapshot"; sessions: SessionStatusItem[] }
  | { type: "session_status"; session: SessionStatusItem }
  | {
    type: "session_title_changed";
    session_id: string;
    title: string;
    status_revision: number;
    updated_at: string;
  }
  | { type: "session_removed"; session_id: string; status_revision: number };

/** 后台完成告知（主进程决策；只含标题与终态，无正文）。 */
export interface SessionNotice {
  session_id: string;
  agent_id: string;
  title: string;
  terminal: SessionTerminalState;
}

const PHASES = new Set<SessionPhase>(["idle", "sending", "running", "failed"]);
const TERMINALS = new Set<SessionTerminalState>([
  "completed", "failed", "interrupted", "stopped", "expired",
]);

function text(source: Record<string, unknown>, key: string): string {
  return typeof source[key] === "string" ? source[key] as string : "";
}

function revision(source: Record<string, unknown>): number | null {
  const value = source.status_revision;
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
}

export function projectSessionStatusItem(value: unknown): SessionStatusItem | null {
  if (typeof value !== "object" || value === null) return null;
  const source = value as Record<string, unknown>;
  const sessionId = text(source, "session_id");
  const agentId = text(source, "agent_id");
  const phase = source.phase;
  const statusRevision = revision(source);
  if (sessionId === "" || agentId === "" || statusRevision === null
    || typeof phase !== "string" || !PHASES.has(phase as SessionPhase)) return null;
  const terminal = source.last_terminal_state;
  const unread = source.unread_position;
  return {
    session_id: sessionId,
    agent_id: agentId,
    phase: phase as SessionPhase,
    waiting: source.waiting === true,
    title: text(source, "title"),
    updated_at: text(source, "updated_at"),
    unread_position: typeof unread === "string" && unread !== "" ? unread : null,
    status_revision: statusRevision,
    last_terminal_state: typeof terminal === "string"
      && TERMINALS.has(terminal as SessionTerminalState)
      ? terminal as SessionTerminalState : null,
  };
}

/** 主进程安全投影：未知/缺形事件丢弃，不把原始载荷透传 renderer。 */
export function projectSessionStatusEvent(value: unknown): SessionStatusEvent | null {
  if (typeof value !== "object" || value === null) return null;
  const source = value as Record<string, unknown>;
  if (source.type === "sessions_snapshot") {
    if (!Array.isArray(source.sessions)) return null;
    const sessions = source.sessions.flatMap((item) => {
      const projected = projectSessionStatusItem(item);
      return projected === null ? [] : [projected];
    });
    return { type: "sessions_snapshot", sessions };
  }
  if (source.type === "session_status") {
    const session = projectSessionStatusItem(source.session);
    return session === null ? null : { type: "session_status", session };
  }
  if (source.type === "session_title_changed") {
    const sessionId = text(source, "session_id");
    const statusRevision = revision(source);
    if (sessionId === "" || statusRevision === null) return null;
    return {
      type: "session_title_changed",
      session_id: sessionId,
      title: text(source, "title"),
      status_revision: statusRevision,
      updated_at: text(source, "updated_at"),
    };
  }
  if (source.type === "session_removed") {
    const sessionId = text(source, "session_id");
    const statusRevision = revision(source);
    if (sessionId === "" || statusRevision === null) return null;
    return { type: "session_removed", session_id: sessionId, status_revision: statusRevision };
  }
  return null;
}