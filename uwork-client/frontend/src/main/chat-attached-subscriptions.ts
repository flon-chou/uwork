/** 附属订阅（software-design §11.17.12；§8.18）。

主进程为官方团队机制内非 Leader 会话建立的只读展示订阅：不属焦点会话、
不计入 activeGlobal、不参与 attach 缓冲/代际顶替/重连/游标与快照对账；
所有权绑定当前焦点 Leader 会话的焦点代际，代际结束即全量撤销，迟到响应
与事件一律丢弃。事件复用主会话同一套安全投影（每成员独立 ProjectionState）。
*/

import type { StreamEvent } from "../shared/chat-events";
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
  /** 官方最新助手回复 finished_reason（仅 idle 读取；无终态为空串）。 */
  last_reply_finished_reason?: string;
  /** 官方 TeamRecord.data.members.role：created=AgentCreate 生成，invited=借用，""=未知。 */
  role: "created" | "invited" | "";
}

const OFFICIAL_FINISHED_REASONS = new Set([
  "completed", "interrupted", "exceed_max_iters", "error",
]);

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

interface SeedResult {
  projected: Record<string, unknown>;
  cursor: string | null;
  messageIds: Set<string>;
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
      const rawReason = stringOf(record.last_reply_finished_reason);
      return [{
        agent_id: agentId,
        session_id: sessionId,
        name: stringOf(record.name),
        status: stringOf(record.status),
        last_reply_finished_reason: OFFICIAL_FINISHED_REASONS.has(rawReason) ? rawReason : "",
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

function historyUrlOf(member: TeamMember): string {
  return `/sessions/${encodeURIComponent(member.session_id)}/messages`
    + `?agent_id=${encodeURIComponent(member.agent_id)}&limit=200`;
}

function historyEventOf(projected: Record<string, unknown>): StreamEvent {
  return {
    type: "CUSTOM:chat_subagent_history",
    name: "chat_subagent_history",
    messages: Array.isArray(projected.messages) ? projected.messages : [],
    has_more: projected.has_more === true,
  };
}

/** 新种子已含回复集合：官方助手消息 id 即 reply_id，用于丢弃已缓冲的重复事件。 */
function seedMessageIdsOf(projected: Record<string, unknown>): Set<string> {
  const ids = new Set<string>();
  if (!Array.isArray(projected.messages)) return ids;
  for (const item of projected.messages) {
    if (typeof item !== "object" || item === null) continue;
    const id = (item as Record<string, unknown>).message_id;
    if (typeof id === "string" && id !== "") ids.add(id);
  }
  return ids;
}

function eventReplyIdOf(event: StreamEvent): string {
  if (typeof event.reply_id === "string") return event.reply_id;
  const value = event.value;
  if (typeof value === "object" && value !== null) {
    const replyId = (value as Record<string, unknown>).reply_id;
    if (typeof replyId === "string") return replyId;
  }
  return "";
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
    try {
      // 先发该成员「详情暂不可用」再移除：行内在事件不得迟到投出，也不自动重连
      deps.send({
        leader_session_id: entry.leaderSessionId,
        session_id: entry.sessionId,
        event: { type: "CUSTOM:chat_subagent_unavailable", name: "chat_subagent_unavailable" },
      });
    } catch {
      // 通知发送失败也必须清理条目，允许下次重建
    } finally {
      entries.delete(entry.sessionId);
      entry.controller.abort();
    }
  }

  async function readSeed(signal: AbortSignal, member: TeamMember): Promise<SeedResult | null> {
    let response: Response;
    try {
      response = await deps.kernelFetch(historyUrlOf(member), { signal });
    } catch {
      return null;
    }
    if (!response.ok) return null;
    let rawText: string;
    try {
      rawText = await response.text();
    } catch {
      return null;
    }
    let raw: unknown;
    try {
      raw = rawText === "" ? null : JSON.parse(rawText);
    } catch {
      return null;
    }
    if (
      typeof raw !== "object" || raw === null
      || !Array.isArray((raw as Record<string, unknown>).messages)
    ) {
      return null;
    }
    let projected: Record<string, unknown>;
    try {
      projected = projectHistoryForRenderer(raw);
    } catch {
      // 畸形消息（如 messages:[null]）投影抛错：作为种子失败走 fail(entry)
      return null;
    }
    const rawCursor = projected.event_cursor;
    const cursor = typeof rawCursor === "string" && rawCursor !== "" ? rawCursor : null;
    return { projected, cursor, messageIds: seedMessageIdsOf(projected) };
  }

  async function consume(
    entry: AttachedEntry,
    body: ReadableStream<Uint8Array>,
    member: TeamMember,
    seed: SeedResult,
  ): Promise<void> {
    const current = (): boolean =>
      currentOwner === entry.owner
      && entries.get(entry.sessionId) === entry
      && !entry.controller.signal.aborted;

    const sendEvent = (event: StreamEvent): void => {
      if (!current()) return;
      for (const safe of projectRendererEvent(event, entry.projection)) {
        if (!current()) return;
        deps.send({
          leader_session_id: entry.leaderSessionId,
          session_id: entry.sessionId,
          event: safe,
        });
      }
    };

    let live = false;
    let buffered: StreamEvent[] = [];
    let reconciling: Promise<void> | null = null;

    const flush = (events: StreamEvent[], dropIds: Set<string> | null): void => {
      for (const event of events) {
        if (!current()) return;
        if (dropIds !== null && dropIds.has(eventReplyIdOf(event))) continue;
        sendEvent(event);
      }
    };

    const reconcile = async (): Promise<void> => {
      // 首个流事件证官方已订阅并进入 replay/live；此后重读 messages 对 checkpoint，
      // 覆盖种子与开流之间完成并裁剪 replay log 的轮次
      const latest = await readSeed(entry.controller.signal, member);
      if (!current()) return;
      const pending = buffered;
      buffered = [];
      live = true;
      if (latest === null) {
        // 重读失败（瞬时）：不拆健康的成员订阅，按原种子降级继续，缓冲事件照常投出
        flush(pending, null);
        return;
      }
      const advanced = latest.cursor !== seed.cursor;
      let dropIds: Set<string> | null = null;
      if (advanced) {
        deps.send({
          leader_session_id: entry.leaderSessionId,
          session_id: entry.sessionId,
          event: historyEventOf(latest.projected),
        });
        dropIds = latest.messageIds;
      }
      flush(pending, dropIds);
    };

    const startReconcile = (): Promise<void> => {
      const task = reconcile();
      void task.catch(() => { fail(entry); });
      return task;
    };

    try {
      await parseEventStream(body, {
        onEvent: (event) => {
          if (!current()) return;
          if (event.type === "TRANSPORT_ERROR") {
            fail(entry);
            return;
          }
          if (live) {
            sendEvent(event);
            return;
          }
          // 订阅确认与 checkpoint 对账完成前全部缓冲：保持种子先于实时事件
          buffered.push(event);
          if (reconciling === null) reconciling = startReconcile();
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
    try {
      // 先读官方持久化消息做种子：replay log 在 checkpoint 后裁剪，已结束轮只存在于消息里
      const initial = await readSeed(entry.controller.signal, member);
      // 迟到响应：所属焦点代际已变更/已撤销则丢弃，不发种子、不建流
      if (!current()) return;
      if (initial === null) {
        fail(entry);
        return;
      }
      deps.send({
        leader_session_id: entry.leaderSessionId,
        session_id: entry.sessionId,
        event: historyEventOf(initial.projected),
      });
      if (!current()) return;
      // 与焦点订阅同思路：用种子返回的 event_cursor 作为 after 续订，避免重复/漏事件
      const query = new URLSearchParams({ agent_id: member.agent_id });
      if (initial.cursor !== null) query.set("after", initial.cursor);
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
      void consume(entry, response.body, member, initial).catch(() => fail(entry));
    } catch {
      // 种子上报/通知异常同样收敛为该成员不可用并清理，不向 sync 抛出
      fail(entry);
    }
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
