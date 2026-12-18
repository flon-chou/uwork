/** 附属订阅（software-design §11.17.12；§8.18）。

主进程为官方团队机制内非 Leader 会话建立的只读展示订阅：不属焦点会话、
不计入 activeGlobal、不参与 attach 缓冲/代际顶替/重连/游标与快照对账；
所有权绑定当前焦点 Leader 会话的焦点代际，代际结束即全量撤销，迟到响应
与事件一律丢弃。事件复用主会话同一套安全投影（每成员独立 ProjectionState）。
*/

import { normalizeStreamEvent, type StreamEvent } from "../shared/chat-events";
import {
  createProjectionState,
  projectRendererEvent,
  type ProjectionState,
} from "./chat-event-projection";
import { projectHistoryForRenderer } from "./chat-snapshot";
import { parseEventStream } from "./chat-stream";

export interface TeamMember {
  agent_id: string;
  session_id: string;
  name: string;
  status: string;
  /** 官方 TeamRecord.data.members.role：created=AgentCreate 生成，invited=借用，""=未知。 */
  role: "created" | "invited" | "";
}

export interface TeamDetail {
  id: string;
  leader: { agent_id: string; session_id: string; name: string };
  members: TeamMember[];
}

export interface SubagentEventEnvelope {
  leader_session_id: string;
  session_id: string;
  event: StreamEvent;
}

interface AttachedEntry {
  sessionId: string;
  leaderSessionId: string;
  owner: string;
  controller: AbortController;
  projection: ProjectionState;
}

function stringOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** 团队详情安全投影（main IPC 出口白名单：只留 id/leader/members 安全字段）。 */
export function parseTeamDetail(raw: unknown): TeamDetail | null {
  if (typeof raw !== "object" || raw === null) return null;
  const team = raw as Record<string, unknown>;
  const leaderRaw = team.leader;
  if (typeof leaderRaw !== "object" || leaderRaw === null) return null;
  const leader = leaderRaw as Record<string, unknown>;
  const leaderAgentId = stringOf(leader.agent_id);
  const leaderSessionId = stringOf(leader.session_id);
  if (leaderAgentId === "" || leaderSessionId === "") return null;
  const members = Array.isArray(team.members)
    ? team.members.flatMap((item) => {
      if (typeof item !== "object" || item === null) return [];
      const record = item as Record<string, unknown>;
      const agentId = stringOf(record.agent_id);
      const sessionId = stringOf(record.session_id);
      if (agentId === "" || sessionId === "") return [];
      const rawRole = stringOf(record.role);
      const role: TeamMember["role"] = rawRole === "created" || rawRole === "invited" ? rawRole : "";
      return [{
        agent_id: agentId,
        session_id: sessionId,
        name: stringOf(record.name),
        status: stringOf(record.status),
        role,
      }];
    })
    : [];
  return {
    id: stringOf(team.id),
    leader: {
      agent_id: leaderAgentId,
      session_id: leaderSessionId,
      name: stringOf(leader.name),
    },
    members,
  };
}

export function createAttachedSubscriptions(deps: {
  kernelFetch: (url: string, init?: { signal?: AbortSignal }) => Promise<Response>;
  send: (payload: SubagentEventEnvelope) => void;
}): {
  sync: (team: TeamDetail | null, leaderSessionId: string, owner: string) => Promise<void>;
  closeAll: () => void;
} {
  const entries = new Map<string, AttachedEntry>();
  let currentOwner: string | null = null;

  function closeAll(): void {
    currentOwner = null;
    for (const entry of entries.values()) entry.controller.abort();
    entries.clear();
  }

  function fail(entry: AttachedEntry): void {
    const current = currentOwner === entry.owner
      && entries.get(entry.sessionId) === entry
      && !entry.controller.signal.aborted;
    if (!current) return;
    // 先发该成员「详情暂不可用」再移除：行内在事件不得迟到投出，也不自动重连
    deps.send({
      leader_session_id: entry.leaderSessionId,
      session_id: entry.sessionId,
      event: { type: "CUSTOM:chat_subagent_unavailable", name: "chat_subagent_unavailable" },
    });
    entries.delete(entry.sessionId);
    entry.controller.abort();
  }

  async function consume(entry: AttachedEntry, body: ReadableStream<Uint8Array>): Promise<void> {
    const current = (): boolean =>
      currentOwner === entry.owner
      && entries.get(entry.sessionId) === entry
      && !entry.controller.signal.aborted;
    try {
      await parseEventStream(body, {
        onEvent: (event) => {
          if (!current()) return;
          if (event.type === "TRANSPORT_ERROR") {
            fail(entry);
            return;
          }
          const normalized = normalizeStreamEvent(event);
          if (normalized === null) return;
          for (const safe of projectRendererEvent(normalized, entry.projection)) {
            if (!current()) return;
            deps.send({
              leader_session_id: entry.leaderSessionId,
              session_id: entry.sessionId,
              event: safe,
            });
          }
        },
      });
    } catch {
      // 流读取中断与正常结束同口径：只发成员不可用（已撤销时 fail 内部静默）
    }
    fail(entry);
  }

  async function open(owner: string, leaderSessionId: string, member: TeamMember): Promise<void> {
    if (entries.has(member.session_id)) return;
    const entry: AttachedEntry = {
      sessionId: member.session_id,
      leaderSessionId,
      owner,
      controller: new AbortController(),
      projection: createProjectionState(),
    };
    entries.set(member.session_id, entry);
    const current = (): boolean =>
      currentOwner === owner
      && entries.get(entry.sessionId) === entry
      && !entry.controller.signal.aborted;
    // 先读官方持久化消息做种子：replay log 在 checkpoint 后裁剪，已结束轮只存在于消息里
    let historyResponse: Response;
    try {
      historyResponse = await deps.kernelFetch(
        `/sessions/${encodeURIComponent(member.session_id)}/messages`
          + `?agent_id=${encodeURIComponent(member.agent_id)}&limit=200`,
        { signal: entry.controller.signal },
      );
    } catch {
      fail(entry);
      return;
    }
    // 迟到响应：所属焦点代际已变更/已撤销则丢弃，不发种子、不建流
    if (!current()) return;
    if (!historyResponse.ok) {
      fail(entry);
      return;
    }
    let historyRaw: unknown;
    try {
      const rawText = await historyResponse.text();
      historyRaw = rawText === "" ? null : JSON.parse(rawText);
    } catch {
      fail(entry);
      return;
    }
    if (!current()) return;
    if (
      typeof historyRaw !== "object" || historyRaw === null
      || !Array.isArray((historyRaw as Record<string, unknown>).messages)
    ) {
      fail(entry);
      return;
    }
    const projected = projectHistoryForRenderer(historyRaw);
    const cursor = typeof projected.event_cursor === "string" && projected.event_cursor !== ""
      ? projected.event_cursor
      : null;
    deps.send({
      leader_session_id: entry.leaderSessionId,
      session_id: entry.sessionId,
      event: {
        type: "CUSTOM:chat_subagent_history",
        name: "chat_subagent_history",
        messages: Array.isArray(projected.messages) ? projected.messages : [],
        has_more: projected.has_more === true,
      },
    });
    if (!current()) return;
    // 与焦点订阅同思路：用种子返回的 event_cursor 作为 after 续订，避免重复/漏事件
    const query = new URLSearchParams({ agent_id: member.agent_id });
    if (cursor !== null) query.set("after", cursor);
    let response: Response;
    try {
      response = await deps.kernelFetch(
        `/sessions/${encodeURIComponent(member.session_id)}/stream?${query}`,
        { signal: entry.controller.signal },
      );
    } catch {
      fail(entry);
      return;
    }
    // 迟到响应：所属焦点代际已变更/已撤销则丢弃，不建立订阅
    if (!current()) return;
    if (!response.ok || response.body === null) {
      fail(entry);
      return;
    }
    // 流长驻：后台消费，sync 只等连接建立、不等流结束
    void consume(entry, response.body);
  }

  async function sync(
    team: TeamDetail | null,
    leaderSessionId: string,
    owner: string,
  ): Promise<void> {
    if (team === null) {
      closeAll();
      return;
    }
    if (currentOwner !== owner) {
      for (const entry of entries.values()) entry.controller.abort();
      entries.clear();
      currentOwner = owner;
    }
    const members = team.members.filter((member) => member.session_id !== leaderSessionId);
    const wanted = new Set(members.map((member) => member.session_id));
    for (const [sessionId, entry] of entries) {
      if (!wanted.has(sessionId)) {
        entry.controller.abort();
        entries.delete(sessionId);
      }
    }
    await Promise.all(members.map((member) => open(owner, leaderSessionId, member)));
  }

  return { sync, closeAll };
}
