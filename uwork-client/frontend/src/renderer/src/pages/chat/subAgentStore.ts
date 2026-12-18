/** 子 Agent 附属展示状态（US-CLI-100；§8.18/§11.17.12）：成员过程流按成员会话分桶，
 *  种子信封初始化、实时事件按主会话同一套归并（fromHistory / applyStreamEnvelope）；
 *  按当前 Leader 会话过滤并随切会话清空，不混入主会话消息与执行清单。
 */

import { useSyncExternalStore } from "react";
import type { MessageInfo } from "@ant-design/x-sdk";
import type { StreamEnvelope, StreamEvent } from "../../../../shared/chat-events";
import { fromHistory } from "./fromHistory";
import { applyStreamEnvelope, emptyStreamState } from "./UWorkChatProvider";
import type { ChatMessage, ChatStreamState } from "./UWorkChatProvider";
import type {
  SubAgentCardMeta, SubAgentMeta, SubAgentMemberStream, SubAgentStoreState, SubAgentTeamView,
} from "./subAgentModel";

export interface SubAgentEnvelope {
  leader_session_id: string;
  session_id: string;
  event: StreamEvent;
}

const EMPTY_STATE: SubAgentStoreState = {
  leaderSessionId: null,
  team: null,
  teamObservedSeq: null,
  meta: {},
  cards: {},
  activeGeneration: null,
  streams: {},
};

let evidenceSeq = 0;
function nextEvidenceSeq(): number {
  evidenceSeq += 1;
  return evidenceSeq;
}

let state: SubAgentStoreState = EMPTY_STATE;
const listeners = new Set<() => void>();

function emit(next: SubAgentStoreState): void {
  state = next;
  for (const listener of listeners) listener();
}

export function getSubAgentState(): SubAgentStoreState {
  return state;
}

export function subscribeSubAgentState(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSubAgentState(): SubAgentStoreState {
  return useSyncExternalStore(subscribeSubAgentState, getSubAgentState, getSubAgentState);
}

export function resetSubAgents(): void {
  if (state !== EMPTY_STATE) emit(EMPTY_STATE);
}

/** 进入/离开 Leader 会话：会话变化即清空团队、元数据与成员流，避免旧会话残留。 */
export function beginSubAgentSession(leaderSessionId: string | null): void {
  if (leaderSessionId === null) {
    resetSubAgents();
    return;
  }
  if (state.leaderSessionId === leaderSessionId) return;
  emit({
    leaderSessionId,
    team: null,
    teamObservedSeq: null,
    meta: {},
    cards: {},
    activeGeneration: null,
    streams: {},
  });
}

export function setSubAgentTeam(team: SubAgentTeamView | null): void {
  if (state.leaderSessionId === null) return;
  if (team === null) {
    emit({ ...state, team: null, teamObservedSeq: null, streams: {} });
    return;
  }
  emit({ ...state, team, teamObservedSeq: nextEvidenceSeq() });
}

export function setSubAgentMeta(meta: Record<string, SubAgentMeta>): void {
  if (state.leaderSessionId === null) return;
  emit({ ...state, meta });
}

export function setSubAgentCards(
  cards: Record<string, SubAgentCardMeta>,
  activeGeneration: number | null,
): void {
  if (state.leaderSessionId === null) return;
  emit({ ...state, cards, activeGeneration });
}

function seedMessagesOf(event: StreamEvent): MessageInfo<ChatMessage>[] {
  const messages = Array.isArray(event.messages) ? event.messages : [];
  const page = fromHistory({
    lifecycle: "completed",
    messages,
    has_more: event.has_more === true,
  });
  return page.messages;
}

function lastAssistantOf(messages: MessageInfo<ChatMessage>[]): MessageInfo<ChatMessage> | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const info = messages[index];
    if (info?.message.role === "assistant") return info;
  }
  return null;
}

function lifecycleFromEvent(event: StreamEvent): string | null {
  switch (event.type) {
    case "REPLY_START": return "running";
    case "REPLY_END": {
      const reason = typeof event.finished_reason === "string" ? event.finished_reason : "";
      if (reason === "interrupted") return "interrupted";
      if (reason === "exceed_max_iters") return "stopped";
      if (reason === "error") return "error";
      return "completed";
    }
    case "EXCEED_MAX_ITERS": return "stopped";
    case "USER_INTERRUPT": return "interrupted";
    case "error":
    case "ERROR": return "error";
    case "CUSTOM:chat_admission_rejected": return "admission_rejected";
    case "CUSTOM:chat_permission_request": return "awaiting_permission";
    case "CUSTOM:chat_awaiting_external": return "awaiting_external_result";
    default: return null;
  }
}

/** 实时 lifecycle 证据：生命周期事件、新生成的实时助手消息，或同一条助手消息的 lifecycle 变化
 *  （获准/已答后 awaiting 转回 running，官方续接不发 REPLY_START）构成证据；
 *  历史种子消息被工具结果等事件更新不算新的 lifecycle 证据（种子 lifecycle 已强制 completed）。 */
function liveLifecycleEvidenceOf(
  event: StreamEvent,
  before: ChatStreamState,
  after: ChatStreamState,
): string | null {
  const fromEvent = lifecycleFromEvent(event);
  if (fromEvent !== null) return fromEvent;
  const beforeLast = lastAssistantOf(before.messages);
  const afterLast = lastAssistantOf(after.messages);
  if (afterLast === null) return null;
  if (beforeLast === null) return afterLast.message.lifecycle;
  if (afterLast.message.message_id !== beforeLast.message.message_id
      || afterLast.message.reply_id !== beforeLast.message.reply_id
      || afterLast.message.lifecycle !== beforeLast.message.lifecycle) {
    return afterLast.message.lifecycle;
  }
  return null;
}

/** 附属订阅信封入口：只接受当前 Leader 会话的信封（stale 会话一律丢弃）。 */
export function applySubAgentEnvelope(envelope: SubAgentEnvelope): void {
  if (state.leaderSessionId === null || envelope.leader_session_id !== state.leaderSessionId) return;
  const sessionId = envelope.session_id;
  if (sessionId === "") return;
  const event = envelope.event;
  const existing = state.streams[sessionId];
  if (event.type === "CUSTOM:chat_subagent_history") {
    const chat: ChatStreamState = { ...emptyStreamState(), messages: seedMessagesOf(event) };
    const stream: SubAgentMemberStream = {
      chat, seeded: true, unavailable: false, liveLifecycle: null, liveSeq: null,
    };
    emit({ ...state, streams: { ...state.streams, [sessionId]: stream } });
    return;
  }
  if (event.type === "CUSTOM:chat_subagent_unavailable") {
    const current: SubAgentMemberStream = existing ?? {
      chat: emptyStreamState(), seeded: false, unavailable: false, liveLifecycle: null, liveSeq: null,
    };
    emit({
      ...state,
      streams: { ...state.streams, [sessionId]: { ...current, unavailable: true } },
    });
    return;
  }
  const current: SubAgentMemberStream = existing ?? {
    chat: emptyStreamState(), seeded: false, unavailable: false, liveLifecycle: null, liveSeq: null,
  };
  const wrapped: StreamEnvelope = {
    stream_id: `subagent:${sessionId}`,
    seq: 0,
    event_id: `subagent:${sessionId}`,
    session_id: sessionId,
    event,
  };
  const nextChat = applyStreamEnvelope(current.chat, wrapped);
  const evidence = liveLifecycleEvidenceOf(event, current.chat, nextChat);
  emit({
    ...state,
    streams: {
      ...state.streams,
      [sessionId]: {
        ...current,
        chat: nextChat,
        liveLifecycle: evidence ?? current.liveLifecycle,
        liveSeq: evidence !== null ? nextEvidenceSeq() : current.liveSeq,
      },
    },
  });
}
