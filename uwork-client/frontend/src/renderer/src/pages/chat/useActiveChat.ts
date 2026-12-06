/** 单活动槽（聊天窗口重设计 Task 11；设计 §6.1~§6.4）。

useActiveChat 拥有唯一 UWorkChatProvider＋官方 XRequest（manual＋自定义 ipcSseFetch）
与唯一持久 relay 订阅（onStream→代际门→applyStreamEnvelope 归并→终态等待器解析）。
- conversationKey 固定（uwork-active-chat），跨路由参数不重建（ChatWorkspace 持有）；
- 外部切换屏障：abort → 等 isRequesting=false → 关旧会话 relay → clear → snapshot → setMessages →
  open/attachReady；transport 单一状态源＝stream.transport（offline 为断线等待态，P2④）；
- 草稿首轮 send 返回 session 后迁移 owner/session 并 replace 导航，不 clear、不重建 Provider；
- 重连 1s/2s/5s 封顶 30s，每次新 stream_id；切账号/退出 clear（含 attachments.clearOwner）；
- stop 一次收口：abort＋interrupt＋close 后 snapshot 重新 attach，重复停止返回既有终态。
*/

import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { XRequest } from "@ant-design/x-sdk";
import type { MessageInfo, SSEOutput } from "@ant-design/x-sdk";
import type { StreamEnvelope } from "../../../../shared/chat-events";
import type { MonitorRound, ProviderError } from "../../../../shared/chat-capabilities";
import type { AuthCallResult, EditResendCommand, PendingDispatchView } from "../../api";
import { useAuthStore } from "../../authStore";
import { snapshotLifecycleOf } from "./fromHistory";
import { ipcSseFetch } from "./ipcSseFetch";
/** chat 域新面取用（Task 10 起可选形；T12 收敛必选后移除）。缺桥即运行期显式失败，不回落。 */
type ChatBridge = typeof window.uwork["chat"];
type ChatFace = {
  snapshot: NonNullable<ChatBridge["snapshot"]>;
  resume: NonNullable<ChatBridge["resume"]>;
  answer: NonNullable<ChatBridge["answer"]>;
  pendingDispatches: NonNullable<ChatBridge["pendingDispatches"]>;
  getRound: NonNullable<ChatBridge["getRound"]>;
  attachReady: NonNullable<ChatBridge["attachReady"]>;
  open: ChatBridge["open"];
  close: ChatBridge["close"];
  interrupt: ChatBridge["interrupt"];
  onStream: NonNullable<ChatBridge["onStream"]>;
};
function chatFace(): ChatFace {
  return window.uwork.chat as unknown as ChatFace;
}

import type { ChatSendResultLike } from "./ipcSseFetch";
import {
  applyStreamEnvelope, emptyStreamState, localUserMessage, requestPlaceholder, UWorkChatProvider,
} from "./UWorkChatProvider";
import type {
  ChatBlock, ChatMessage, ChatSendBody, ChatSendInput, ChatStreamState, ChatTransport,
} from "./UWorkChatProvider";

/** 会话活动引用（agent_id 供 interrupt/resume 使用）。 */
export interface ActiveSessionRef {
  session_id: string;
  agent_id: string;
}

/** 快照/重连补读：轮 monitor 已落供应商错误时回填失败终态卡（§8.16.2 快照重读）。 */
function attachMonitorProviderErrors(
  messages: MessageInfo<ChatMessage>[],
  rounds: MonitorRound[],
): MessageInfo<ChatMessage>[] {
  const errors = new Map<string, ProviderError>();
  for (const round of rounds) {
    const error = round.monitor?.provider_error;
    if (error !== undefined) errors.set(round.reply_id, error);
  }
  if (errors.size === 0) return messages;
  let changed = false;
  const next = messages.map((info) => {
    const message = info.message;
    const error = message.reply_id !== undefined ? errors.get(message.reply_id) : undefined;
    if (error === undefined || message.lifecycle !== "error"
        || message.terminal === undefined || message.terminal.provider_error !== undefined) return info;
    changed = true;
    return {
      ...info,
      message: {
        ...message,
        provider_error: error,
        terminal: { ...message.terminal, provider_error: error },
      },
    };
  });
  return changed ? next : messages;
}

/** owner 引用：draft（草稿发送直达）或 session（既有会话）。 */
export interface ActiveOwnerRef {
  owner_type: "draft" | "session";
  owner_id: string;
}

export interface ResumeInput {
  session_id: string;
  agent_id: string;
  reply_id: string;
  decisions: Array<{ tool_call_id: string; request_digest: string; confirmed: boolean }>;
}

/** 快照恢复的净执行时长基线（五轮反馈 §17：快照 current_round 提取，快照恢复同消费）。 */
export interface RoundTimingBaseline {
  replyId: string;
  workedMs: number;
  segmentStartedAt: string | null;
}

/** AskUser 回答回投入参（renderer 自持形状，ADR-022）。 */
export interface AnswerInput {
  session_id: string;
  agent_id: string;
  reply_id: string;
  answers: Array<{ question: string; selected: string[]; other?: string | null }>;
}

/** 编辑重发入参（renderer 自持；发送幂等键由 hook 确认时新生成，§9.1）。 */
export interface EditResendInput {
  sessionId: string;
  targetMessageId: string;
  text: string;
  content_parts?: import("../../../../shared/chat-capabilities").ContentPart[];
  capabilityReferences?: import("../../../../shared/chat-capabilities").CapabilityReference[];
  modelId: string;
  attachmentIds: string[];
  /** 本地用户行投影用安全元数据（附件块来源；路径不出 renderer）。 */
  attachments?: import("../../api").AttachmentView[];
}

/** 编辑恢复态：active＝编辑流/恢复在途；status 来自 active_edit（unknown 显示「正在核对」）。 */
export interface EditRecoveryState {
  active: boolean;
  status: string | null;
}

export interface UseActiveChatApi {
  /** 消息列表（MessageInfo 形状；lifecycle 在消息体内，§5.2）。 */
  messages: MessageInfo<ChatMessage>[];
  setMessages: (
    next: MessageInfo<ChatMessage>[] | ((prev: MessageInfo<ChatMessage>[]) => MessageInfo<ChatMessage>[]),
  ) => void;
  send: (input: Omit<ChatSendInput, "client_message_id">) => string;
  /** 最近一次 send 的官方受理回执（dispatch status=accepted，含 client_message_id）：
   * 输入草稿以它清理，不等 dispatch_started——轮 start 可能被装配（连接器凭证刷新等）
   * 拖到分钟级，期间保留草稿会误显「已发送仍留稿」。 */
  acceptedSend: { cmid: string } | null;
  resume: (input: ResumeInput) => Promise<AuthCallResult>;
  /** AskUser 问答原子回投（五轮反馈 §10.6）。 */
  answer: (input: AnswerInput) => Promise<AuthCallResult>;
  /** 快照恢复的净执行时长基线（无轮/非当轮为 null；快照恢复同消费）。 */
  roundTiming: RoundTimingBaseline | null;
  stop: () => Promise<void>;
  /** 外部会话切换（ChatWorkspace 路由参数效果调用；含切换屏障）。 */
  switchTo: (sessionId: string, agentId: string) => Promise<void>;
  /** 新建/放弃草稿：有待核对发送（dispatching/accepted/unknown）时不清理 owner，返回 false。 */
  resetToDraft: () => Promise<boolean>;
  /** 删除当前任务后的清场（T18 §14.6）：abort→等传输收口→关 relay→清 store→释放 owner→回草稿。
   * 与 resetToDraft 同一套收尾但不查在途派发（端点 204 后该会话无派发残留；资格裁决在删除端点）。 */
  releaseAfterDelete: (sessionId: string) => Promise<void>;
  /** 编辑截断重发（Task 15 端点）：确认时关 relay＋abort 并乐观截断目标及其后消息、补本地用户行
   * 与助手占位（失败不回退）；accepted→快照收口；unknown→保持截断视图进入恢复态周期重读
   * snapshot（P2-4），不自动重发。 */
  editAndResend: (input: EditResendInput) => Promise<"accepted" | "pending" | "error">;
  /** 编辑恢复态（非 null＝禁发送/删除/再编辑并显示恢复横幅）。 */
  editRecovery: EditRecoveryState | null;
  activeOwner: ActiveOwnerRef | null;
  activeSession: ActiveSessionRef | null;
  isRequesting: boolean;
  transport: ChatTransport;
  /** 本轮监控投影（live/snapshot/history/round 同源；按 local_version 单调归并）。 */
  monitors: MonitorRound[];
  mergeMonitor: (round: MonitorRound) => void;
  mergeMonitors: (rounds: MonitorRound[]) => void;
}

/** 重连退避（§6.4）：1s/2s/5s，封顶 30s。 */
const RECONNECT_DELAYS_MS = [1000, 2000, 5000, 30000];
/** 外部切换等待 isRequesting=false 的屏障上限。 */
const SWITCH_BARRIER_MS = 5000;
/** 编辑恢复重读周期（§9.1/§9.3）：unknown 收口只能靠持续重读 snapshot（T15 P2-4）。 */
export const EDIT_POLL_INTERVAL_MS = 2000;

interface StreamGeneration {
  streamId: string;
  sessionId: string;
}

interface SnapshotApply {
  cursor: string | null;
  agentId: string;
  editing: boolean;
}

/** 内核快照安全投影（main chat-snapshot.ts SafeMessage/SafeSnapshot；renderer 自持形状，ADR-022）。 */
interface SafeSnapshotLike {
  session_id?: string;
  agent_id?: string;
  editing?: boolean;
  active_edit?: { status?: unknown } | null;
  event_cursor?: unknown;
  lifecycle?: string;
  status?: unknown;
  current_round?: unknown;
  rounds?: MonitorRound[];
  messages?: Array<{
    message_id: string;
    role: string;
    blocks: Array<{ type: string; id: string; [key: string]: unknown }>;
    client_message_id?: string;
    content_parts?: import("../../../../shared/chat-capabilities").ContentPart[];
    capability_references?: import("../../../../shared/chat-capabilities").CapabilityReference[];
    lifecycle?: string;
    created_at?: string;
    finished_reason?: string;
  }>;
}

function snapshotMessagesOf(body: SafeSnapshotLike): MessageInfo<ChatMessage>[] {
  if (!Array.isArray(body.messages)) return [];
  // 快照顶层 lifecycle（main projectSnapshotForRenderer 正常视图恒写入；缺省时由
  // status/current_round 推导）只落最后一条 assistant 消息，其余消息终态
  // （与 fromHistory.ts 同规则；F1：切走再切回/重连后不再恒 completed）。
  const snapshotLifecycle = snapshotLifecycleOf(body);
  const lastAssistantId = [...body.messages].reverse()
    .find((item) => item.role === "assistant")?.message_id ?? null;
  return body.messages.map((item) => {
    const isAssistant = item.role === "assistant";
    const isLastAssistant = isAssistant && item.message_id === lastAssistantId;
    // 官方消息终态原因（如模型拒绝 invalid_request）：优先于轮级 lifecycle，附弱化文字（二轮反馈）
    const finishedReason = typeof item.finished_reason === "string" ? item.finished_reason : "";
    const terminalLifecycle = finishedReason === "error" ? "error"
      : finishedReason === "interrupted" ? "interrupted"
      : finishedReason === "exceed_max_iters" ? "stopped"
      : null;
    const lifecycle = terminalLifecycle ?? (isLastAssistant ? snapshotLifecycle : (item.lifecycle ?? "completed"));
    const message: ChatMessage = {
      schema_version: 1,
      message_id: item.message_id,
      ...(isAssistant ? { reply_id: item.message_id } : {}),
      role: isAssistant ? "assistant" : item.role === "system" ? "system" : "user",
      lifecycle,
      // SafeBlock 形由 main 投影保证（chat-snapshot.ts），renderer 自持类型
      blocks: (item.blocks ?? []) as unknown as ChatBlock[],
      ...(item.client_message_id !== undefined ? { client_message_id: item.client_message_id } : {}),
      ...(item.content_parts !== undefined ? { content_parts: item.content_parts } : {}),
      ...(item.capability_references !== undefined ? { capability_references: item.capability_references } : {}),
      ...(typeof item.created_at === "string" && item.created_at !== "" ? { created_at: item.created_at } : {}),
      ...(terminalLifecycle !== null ? { terminal: { finished_reason: finishedReason } } : {}),
      transport: "connected",
    };
    return {
      id: item.message_id,
      message,
      status: lifecycle === "running" || lifecycle === "awaiting_permission" ? "updating" : "success",
    } satisfies MessageInfo<ChatMessage>;
  });
}

/** 快照落地归一：官方消息在前，仍未落库的本地乐观行（local_/placeholder_）保留在后。
 * 截断重发后官方历史可能合法为空、或新用户消息尚未落库，整体替换会让会话变空列表；
 * 官方已落库同轮用户消息时，本地用户行与助手占位一并由官方接管。 */
function mergeSnapshotMessages(
  prev: MessageInfo<ChatMessage>[],
  official: MessageInfo<ChatMessage>[],
): MessageInfo<ChatMessage>[] {
  const officialKeys = new Set(
    official
      .filter((info) => info.message.client_message_id !== undefined)
      .map((info) => `${info.message.role}:${info.message.client_message_id}`),
  );
  const pending = prev.filter((info) => {
    const id = info.message.message_id;
    if (!id.startsWith("local_") && !id.startsWith("placeholder_")) return false;
    const cmid = info.message.client_message_id;
    if (cmid === undefined) return true;
    return !officialKeys.has(`user:${cmid}`) && !officialKeys.has(`${info.message.role}:${cmid}`);
  });
  return pending.length === 0 ? official : [...official, ...pending];
}

export function useActiveChat(): UseActiveChatApi {
  const navigate = useNavigate();
  const [isRequesting, setIsRequesting] = useState(false);
  // transport 单一状态源＝stream.transport（P2④：offline 在断线等待重连期间可达）
  const [stream, setStream] = useState<ChatStreamState>(emptyStreamState);
  // 工作台初始即持有一个草稿 owner（draft 发送直达，§8.1）
  const [activeOwner, setActiveOwnerState] = useState<ActiveOwnerRef>(
    () => ({ owner_type: "draft", owner_id: crypto.randomUUID() }),
  );
  const [activeSession, setActiveSessionState] = useState<ActiveSessionRef | null>(null);
  // 最近一次 send 的受理回执（US-CLI-98）：accepted 即官方队列受理（dispatch 落库、
  // 轮必然执行），作为输入草稿清理信号；unknown/非 200 不回执，草稿保留。
  const [acceptedSend, setAcceptedSend] = useState<{ cmid: string } | null>(null);

  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const stateRef = useRef(stream);
  const requestingRef = useRef(false);
  const stoppingRef = useRef(false);
  const generationRef = useRef<StreamGeneration | null>(null);
  const backoffRef = useRef(0);
  const reconnectTimerRef = useRef<number | null>(null);
  const currentCmidRef = useRef<string | null>(null);
  const ownerRef = useRef(activeOwner);
  const sessionRef = useRef<ActiveSessionRef | null>(null);
  const lifecycleRef = useRef<string | null>(null);
  const disposedRef = useRef(false);
  const scheduleReconnectRef = useRef<(sessionId: string) => void>(() => {});
  // 编辑恢复态（编辑流在途/重启恢复）：重读定时器与状态单一真源在 hook 内
  const [editRecovery, setEditRecoveryState] = useState<EditRecoveryState | null>(null);
  // 净执行时长基线（五轮反馈）：快照恢复提取；轮读权威值在 Chat.tsx 侧按 reply 覆盖
  const [roundTiming, setRoundTiming] = useState<RoundTimingBaseline | null>(null);
  const [monitors, setMonitors] = useState<MonitorRound[]>([]);
  const monitorsRef = useRef<MonitorRound[]>([]);
  const mergeMonitors = useCallback((rounds: MonitorRound[]): void => {
    const byId = new Map(monitorsRef.current.map((item) => [item.reply_id, item]));
    for (const round of rounds) {
      const old = byId.get(round.reply_id);
      if (old === undefined || round.local_version >= old.local_version) byId.set(round.reply_id, round);
    }
    const next = [...byId.values()];
    monitorsRef.current = next;
    setMonitors(next);
    const messages = attachMonitorProviderErrors(stateRef.current.messages, next);
    if (messages !== stateRef.current.messages) {
      const value = { ...stateRef.current, messages };
      stateRef.current = value;
      setStream(value);
    }
  }, []);
  const mergeMonitor = useCallback((round: MonitorRound): void => {
    mergeMonitors([round]);
  }, [mergeMonitors]);
  const editRecoveryRef = useRef<EditRecoveryState | null>(null);
  const editPollTimerRef = useRef<number | null>(null);
  const setEditRecovery = useCallback((next: EditRecoveryState | null): void => {
    editRecoveryRef.current = next;
    setEditRecoveryState(next);
  }, []);

  const applyOwner = useCallback((next: ActiveOwnerRef): void => {
    ownerRef.current = next;
    setActiveOwnerState(next);
  }, []);
  const applySession = useCallback((next: ActiveSessionRef | null): void => {
    sessionRef.current = next;
    setActiveSessionState(next);
  }, []);
  const commitState = useCallback((next: ChatStreamState): void => {
    const messages = attachMonitorProviderErrors(next.messages, monitorsRef.current);
    const value = messages === next.messages ? next : { ...next, messages };
    stateRef.current = value;
    setStream(value);
  }, []);

  /** 当前会话复核（修复域 B2）：卸载或已切换后，在途 IPC 的收尾一律作废。 */
  const isCurrentSession = useCallback((sessionId: string): boolean => {
    return !disposedRef.current && sessionRef.current?.session_id === sessionId;
  }, []);

  const setMessages = useCallback((
    next: MessageInfo<ChatMessage>[] | ((prev: MessageInfo<ChatMessage>[]) => MessageInfo<ChatMessage>[]),
  ): void => {
    const resolved = typeof next === "function" ? next(stateRef.current.messages) : next;
    commitState({ ...stateRef.current, messages: resolved });
  }, [commitState]);

  const settleCurrent = useCallback((status: MessageInfo<ChatMessage>["status"]): void => {
    const cmid = currentCmidRef.current;
    if (cmid === null) return;
    setMessages((prev) => prev.map((info) => (
      info.message.client_message_id === cmid && info.status === "loading"
        ? {
          ...info,
          status,
          // S-1 附带最小修复：失败/中止占位落终态生命周期，解除输入区阻塞供重试。
          message: {
            ...info.message,
            lifecycle: status === "error" ? "error" : status === "abort" ? "interrupted" : info.message.lifecycle,
          },
        }
        : info
    )));
  }, [setMessages]);

  // —— Provider＋XRequest（单实例；草稿→会话迁移不重建，§6.2）——
  const feedRef = useRef<((envelope: StreamEnvelope) => void) | null>(null);
  const sendBridgeRef = useRef<(input: ChatSendBody) => Promise<ChatSendResultLike>>(async () => ({
    status: 503, body: {},
  }));
  const attachSessionRef = useRef<(sessionId: string, agentId: string) => Promise<void>>(async () => {});
  const onEventRef = useRef<(envelope: StreamEnvelope) => void>(() => {});

  const [provider] = useState(() => {
    const fetchFn = ipcSseFetch({
      send: (input) => sendBridgeRef.current(input),
      attachSession: (sessionId, agentId) => attachSessionRef.current(sessionId, agentId),
      onEvent: (envelope) => onEventRef.current(envelope),
    });
    feedRef.current = (envelope) => fetchFn.onEvent(envelope);
    const instance = new UWorkChatProvider({
      request: XRequest<ChatSendBody, SSEOutput, ChatMessage>("uwork://chat", {
        manual: true,
        retryTimes: 0, // unknown/失败不重试（错误直达 onError）
        fetch: fetchFn,
      }),
    });
    // 官方 injectRequest 装配回调面：内容归并由持久 relay 负责（onUpdate 不重复归并）
    instance.injectRequest({
      onUpdate: () => {},
      onSuccess: () => {
        requestingRef.current = false;
        setIsRequesting(false);
        settleCurrent("success");
      },
      onError: (error: Error) => {
        requestingRef.current = false;
        setIsRequesting(false);
        settleCurrent(error.name === "AbortError" ? "abort" : "error");
      },
    });
    return instance;
  });

  const abortIfRequesting = useCallback((): void => {
    // 官方 XRequest.abort() 对未发起请求的实例会因 abortController 未初始化而抛错
    if (provider.request.isRequesting) provider.request.abort();
  }, [provider]);

  // —— relay attach / snapshot 对账 ——
  const attachRelay = useCallback(async (
    sessionId: string, agentId: string, after: string | null,
  ): Promise<boolean> => {
    const open = await chatFace().open({ session_id: sessionId, agent_id: agentId, after });
    if (!open.ok || typeof open.stream_id !== "string") return false;
    if (!isCurrentSession(sessionId)) {
      // open 在途期间已切换/卸载（修复域 B2）：不写 generationRef、不 attachReady，
      // 关掉刚开的陈旧流（否则该流无人关闭、持续推送）
      const bridge = (window as { uwork?: typeof window.uwork }).uwork;
      if (bridge !== undefined) await bridge.chat.close({ sessionId });
      return false;
    }
    generationRef.current = { streamId: open.stream_id, sessionId };
    await chatFace().attachReady(open.stream_id); // 冲刷 open~attachReady 缓冲
    return true;
  }, [isCurrentSession]);

  const snapshotApply = useCallback(async (sessionId: string): Promise<SnapshotApply | null> => {
    const result = await chatFace().snapshot(sessionId);
    if (result.status !== 200) return null; // 失败形状不回落空数组
    if (!isCurrentSession(sessionId)) return null; // 快照在途已切换/卸载：陈旧快照不落地（修复域 B2）
    const body = result.body as SafeSnapshotLike;
    // 编辑锁内视图不含 messages：不落地、不清空当前视图，交给恢复态轮询收口（§9.3）
    if (body.editing === true) {
      return {
        cursor: null,
        agentId: typeof body.agent_id === "string" ? body.agent_id : "",
        editing: true,
      };
    }
    lifecycleRef.current = typeof body.lifecycle === "string" ? body.lifecycle : null;
    commitState({
      messages: mergeSnapshotMessages(stateRef.current.messages, snapshotMessagesOf(body)),
      transport: stateRef.current.transport,
      pendingByReply: {},
    });
    mergeMonitors(Array.isArray(body.rounds) ? body.rounds : []);
    // 净执行时长基线（五轮反馈）：快照 current_round 提取（终态轮不再轮询，快照是其唯一来源）
    const round = (body.current_round ?? null) as Record<string, unknown> | null;
    if (round !== null && typeof round.reply_id === "string") {
      setRoundTiming({
        replyId: round.reply_id,
        workedMs: typeof round.worked_ms === "number" ? round.worked_ms : 0,
        segmentStartedAt: typeof round.segment_started_at === "string" ? round.segment_started_at : null,
      });
    } else {
      setRoundTiming(null);
    }
    return {
      cursor: typeof body.event_cursor === "string" ? body.event_cursor : null,
      agentId: typeof body.agent_id === "string" ? body.agent_id : "",
      editing: false,
    };
  }, [commitState, isCurrentSession, mergeMonitors]);

  /** 既有终态（重复停止返回既有终态，§6.4；admission_rejected 视为终态）。 */
  const isTerminalLifecycle = (lifecycle: string | null): boolean => {
    return lifecycle !== null
      && ["completed", "interrupted", "stopped", "error", "admission_rejected"].includes(lifecycle);
  };

  // —— 编辑截断重发与恢复态（设计 §9.1/§9.3；T15 P2-4：unknown 只能靠持续重读 snapshot 收口）——

  const cancelEditPoll = useCallback((): void => {
    if (editPollTimerRef.current !== null) {
      clearTimeout(editPollTimerRef.current);
      editPollTimerRef.current = null;
    }
  }, []);

  const pollEditRecoveryRef = useRef<(sessionId: string) => Promise<void>>(async () => {});

  const scheduleEditPoll = useCallback((sessionId: string): void => {
    if (disposedRef.current) return;
    if (editPollTimerRef.current !== null) clearTimeout(editPollTimerRef.current);
    editPollTimerRef.current = window.setTimeout(() => {
      void pollEditRecoveryRef.current(sessionId);
    }, EDIT_POLL_INTERVAL_MS);
  }, []);

  /** 快照稳定后应用视图并重挂 relay（accepted/unknown 收口共用）；编辑锁内或快照不可达返回 unstable。 */
  const applyStableAfterEdit = useCallback(async (sessionId: string): Promise<"applied" | "unstable"> => {
    if (!isCurrentSession(sessionId)) return "unstable"; // 进入复核（修复域 B2）
    const snap = await snapshotApply(sessionId);
    if (snap === null || snap.editing) return "unstable"; // 不可达/编辑锁内：调用方继续恢复重读
    if (!isCurrentSession(sessionId)) return "unstable"; // 快照在途已切换/卸载：静默作废（修复域 B2）
    const currentAgent = sessionRef.current?.agent_id ?? "";
    const agentId = currentAgent !== "" ? currentAgent : snap.agentId;
    const ok = await attachRelay(sessionId, agentId, snap.cursor);
    if (!isCurrentSession(sessionId)) return "unstable"; // relay 在途已切换：陈旧收尾不再动 store（修复域 B2）
    commitState({ ...stateRef.current, transport: ok ? "connected" : "offline" });
    if (!ok) scheduleReconnectRef.current(sessionId);
    return "applied";
  }, [attachRelay, commitState, isCurrentSession, snapshotApply]);

  const pollEditRecovery = useCallback(async (sessionId: string): Promise<void> => {
    if (!isCurrentSession(sessionId)) return; // 卸载/切换：作废
    const result = await chatFace().snapshot(sessionId);
    if (!isCurrentSession(sessionId)) return;
    if (result.status !== 200) { scheduleEditPoll(sessionId); return; } // 暂时失败：继续重读
    const body = result.body as SafeSnapshotLike;
    if (body.editing === true) {
      // 仍在编辑锁内：只刷新恢复态（unknown→「正在核对」），不动 store（稳定旧视图）
      const edit = (typeof body.active_edit === "object" && body.active_edit !== null
        ? body.active_edit : {}) as { status?: unknown };
      setEditRecovery({
        active: true,
        status: typeof edit.status === "string" && edit.status !== "" ? edit.status : null,
      });
      scheduleEditPoll(sessionId);
      return;
    }
    // 编辑锁已释放：应用稳定快照（旧消息已消失、新回复附着）并重挂 relay
    if (await applyStableAfterEdit(sessionId) !== "applied") {
      if (!isCurrentSession(sessionId)) return; // 陈旧返回不再重读（修复域 B2）
      scheduleEditPoll(sessionId);
      return;
    }
    setEditRecovery(null);
  }, [applyStableAfterEdit, isCurrentSession, scheduleEditPoll, setEditRecovery]);
  pollEditRecoveryRef.current = pollEditRecovery;

  /** 编辑截断重发：确认时先关 relay＋abort（§9.1），随后乐观截断目标及其后消息并补本地
   * 用户行与助手占位（失败不回退，错误落在新消息）。 */
  const editAndResend = useCallback(async (input: EditResendInput): Promise<"accepted" | "pending" | "error"> => {
    const session = sessionRef.current;
    if (session === null || session.session_id !== input.sessionId) return "error";
    if (editRecoveryRef.current !== null) return "error"; // 已有编辑流在途：不并发重发
    abortIfRequesting();
    cancelEditPoll();
    await chatFace().close({ sessionId: session.session_id }); // 关闭当前 relay（静默 abort）
    if (!isCurrentSession(session.session_id)) return "error"; // close 在途已切换/卸载：陈旧续体作废（复核 P2-2）
    generationRef.current = null;
    if (reconnectTimerRef.current !== null) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    const cmid = crypto.randomUUID(); // 确认时新生成发送幂等键（同 digest 幂等窗口一次）
    const command: EditResendCommand = {
      client_message_id: cmid,
      session_id: input.sessionId,
      target_message_id: input.targetMessageId,
      payload: {
        text: input.text,
        model_id: input.modelId,
        ...(input.content_parts !== undefined ? { content_parts: input.content_parts } : {}),
        ...(input.attachmentIds.length > 0 ? { attachment_ids: input.attachmentIds } : {}),
      },
    };
    // 乐观截断：目标及其后消息连同其轮次监控一并移除，追加本地用户行与助手占位。
    // 官方历史此刻可能尚未落库（截断后为空），本地行覆盖该窗口，避免会话变空列表。
    const cut = stateRef.current.messages.findIndex(
      (info) => info.message.message_id === input.targetMessageId,
    );
    const dropped = cut === -1 ? [] : stateRef.current.messages.slice(cut);
    const droppedReplyIds = new Set(
      dropped.map((info) => info.message.reply_id).filter((id): id is string => id !== undefined),
    );
    const local = localUserMessage({
      client_message_id: cmid,
      text: input.text,
      ...(input.content_parts !== undefined ? { content_parts: input.content_parts } : {}),
      ...(input.capabilityReferences !== undefined ? { capabilityReferences: input.capabilityReferences } : {}),
      ...(input.attachments !== undefined ? { attachments: input.attachments } : {}),
    });
    const placeholder = requestPlaceholder({ client_message_id: cmid });
    commitState({
      messages: [
        ...(cut === -1 ? stateRef.current.messages : stateRef.current.messages.slice(0, cut)),
        { id: local.message_id, message: local, status: "local" },
        { id: placeholder.message_id, message: placeholder, status: "loading" },
      ],
      transport: stateRef.current.transport,
      pendingByReply: {},
    });
    const keptMonitors = monitorsRef.current.filter((round) => !droppedReplyIds.has(round.reply_id));
    monitorsRef.current = keptMonitors;
    setMonitors(keptMonitors);
    setRoundTiming(null);
    setEditRecovery({ active: true, status: null }); // 受理期横幅「正在恢复编辑」
    // 内核明确拒绝（前置校验失败、历史未被截断）：对账一次权威快照显示真实历史；
    // 编辑锁仍在或快照不可达则保持恢复态轮询。
    const recoverAfterEditFailure = async (): Promise<void> => {
      if (!isCurrentSession(session.session_id)) return; // IPC 在途已切换：陈旧收尾静默（复核 P2-2）
      if (await applyStableAfterEdit(session.session_id) === "applied") {
        if (!isCurrentSession(session.session_id)) return; // IPC 在途已切换：陈旧返回不再重读（修复域 B2）
        setEditRecovery(null);
        return;
      }
      if (!isCurrentSession(session.session_id)) return;
      scheduleEditPoll(session.session_id);
    };
    let result: Awaited<ReturnType<typeof window.uwork.chat.editAndResend>>;
    try {
      result = await window.uwork.chat.editAndResend(command);
    } catch {
      await recoverAfterEditFailure();
      return "error";
    }
    if (result.status !== 200) { await recoverAfterEditFailure(); return "error"; }
    const status = typeof result.body.status === "string" ? result.body.status : "";
    if (status === "accepted") {
      if (!isCurrentSession(session.session_id)) return "accepted"; // IPC 在途已切换：陈旧收尾静默（修复域 B2）
      if (await applyStableAfterEdit(session.session_id) === "applied") {
        setEditRecovery(null);
        return "accepted";
      }
      // 编辑锁仍在/快照暂不可达：进入恢复重读兜底（服务端屏障会先 reconcile 再返回稳定快照）
      if (!isCurrentSession(session.session_id)) return "accepted"; // 陈旧返回不再重读（修复域 B2）
      scheduleEditPoll(session.session_id);
      return "pending";
    }
    // dispatching/unknown：保持截断视图进入恢复态（unknown 显示「正在核对」），等待快照屏障收口
    if (!isCurrentSession(session.session_id)) return "pending"; // IPC 在途已切换：不把恢复态挂到新会话（修复域 B2）
    setEditRecovery({ active: true, status: status === "" ? null : status });
    scheduleEditPoll(session.session_id);
    return "pending";
  }, [abortIfRequesting, applyStableAfterEdit, cancelEditPoll, commitState, isCurrentSession, scheduleEditPoll, setEditRecovery]);

  const runReconnect = useCallback(async (sessionId: string): Promise<void> => {
    if (!isCurrentSession(sessionId)) return; // 卸载/已切换：作废
    commitState({ ...stateRef.current, transport: "reconnecting" }); // 本次对账+重连尝试进行中
    const snap = await snapshotApply(sessionId); // snapshot+cursor 对账屏障
    if (!isCurrentSession(sessionId)) return; // 对账在途已切换/卸载：陈旧收尾静默（修复域 B2）
    if (snap !== null && snap.editing) { // 编辑锁内：不挂 relay，交给恢复态重读收口
      setEditRecovery({ active: true, status: null });
      scheduleEditPoll(sessionId);
      return;
    }
    const agentId = sessionRef.current?.agent_id ?? snap?.agentId ?? "";
    const ok = snap !== null && await attachRelay(sessionId, agentId, snap.cursor); // 新 stream_id
    if (!isCurrentSession(sessionId)) return; // relay 在途已切换：陈旧收尾静默（修复域 B2）
    if (!ok) {
      commitState({ ...stateRef.current, transport: "offline" }); // 尝试失败：回到断线等待
      scheduleReconnectRef.current(sessionId);
      return;
    }
    backoffRef.current = 0;
    commitState({ ...stateRef.current, transport: "connected" });
  }, [attachRelay, commitState, isCurrentSession, scheduleEditPoll, setEditRecovery, snapshotApply]);

  const scheduleReconnect = useCallback((sessionId: string): void => {
    // 只挂定时器；transport 已由 TRANSPORT_ERROR 归并为 offline（断线等待期），尝试发起时转 reconnecting
    if (disposedRef.current) return;
    if (generationRef.current?.sessionId !== sessionId && sessionRef.current?.session_id !== sessionId) return;
    const delay = RECONNECT_DELAYS_MS[Math.min(backoffRef.current, RECONNECT_DELAYS_MS.length - 1)];
    backoffRef.current += 1;
    if (reconnectTimerRef.current !== null) clearTimeout(reconnectTimerRef.current);
    reconnectTimerRef.current = window.setTimeout(() => { void runReconnect(sessionId); }, delay);
  }, [runReconnect]);
  scheduleReconnectRef.current = scheduleReconnect;

  // —— 草稿建会话迁移（ipcSseFetch attachSession 依赖）——
  const attachSessionImpl = useCallback(async (sessionId: string, agentId: string): Promise<void> => {
    const prev = sessionRef.current;
    if (prev?.session_id === sessionId && generationRef.current !== null) return; // 已有会话不重复 open
    applyOwner({ owner_type: "session", owner_id: sessionId });
    applySession({ session_id: sessionId, agent_id: agentId });
    const ok = await attachRelay(sessionId, agentId, null);
    if (!ok) scheduleReconnect(sessionId);
    // replace 导航（内部状态迁移，不 clear、不重建 Provider，§6.2）
    navigateRef.current(`/chat/${sessionId}/${agentId}`, { replace: true });
  }, [applyOwner, applySession, attachRelay, scheduleReconnect]);
  attachSessionRef.current = (sessionId, agentId) => attachSessionImpl(sessionId, agentId);
  // T12 api 收敛后 chat.send 只留内核载荷形；ipcSseFetch 入参运行期即 transformParams 产物
  sendBridgeRef.current = async (input) => {
    const result = await window.uwork.chat.send(input as Parameters<typeof window.uwork.chat.send>[0]);
    const body = (result.body ?? {}) as { status?: unknown; error_code?: unknown };
    const cmid = typeof (input as { client_message_id?: unknown }).client_message_id === "string"
      ? (input as { client_message_id: string }).client_message_id : "";
    if (result.status === 200 && body.status === "accepted"
        && body.error_code !== "CHAT_RESULT_UNKNOWN" && cmid !== "") {
      setAcceptedSend({ cmid });
    }
    return result;
  };

  // —— 持久 relay 订阅（唯一；代际门→归并 store→终态等待器）——
  useEffect(() => {
    const off = chatFace().onStream((envelope: StreamEnvelope) => {
      const generation = generationRef.current;
      // 旧代际（切换/重连/abort 后）全部丢弃（§6.3）
      if (generation === null || envelope.stream_id !== generation.streamId
          || envelope.session_id !== generation.sessionId) return;
      if (envelope.event.type === "CUSTOM:chat_monitor_updated") {
        const round = envelope.event.value as MonitorRound | undefined;
        if (round !== undefined && typeof round.reply_id === "string") mergeMonitor(round);
      }
      if (envelope.event.type === "REPLY_END" && typeof envelope.event.reply_id === "string") {
        // 终态补读目标轮：跨越监控事务与官方游标的提交时差（§8.16-6）。
        const replyId = envelope.event.reply_id;
        void chatFace().getRound(envelope.session_id, replyId).then((result) => {
          if (result.status !== 200 || !isCurrentSession(envelope.session_id)) return;
          const round = result.body as unknown as MonitorRound;
          if (typeof round.reply_id === "string" && typeof round.local_version === "number") mergeMonitor(round);
        }).catch(() => {});
      }
      const next = applyStreamEnvelope(stateRef.current, envelope);
      commitState(next); // 先归并 store
      feedRef.current?.(envelope); // 再解析 ipcSseFetch 终态等待器（只消费 REQUEST_COMPLETE）
      if (envelope.event.type === "TRANSPORT_ERROR") scheduleReconnect(envelope.session_id);
    });
    return off;
  }, [commitState, isCurrentSession, mergeMonitor, scheduleReconnect]);

  // —— 发送（单活动槽：一次一个在途发送）——
  const send = useCallback((input: Omit<ChatSendInput, "client_message_id">): string => {
    if (requestingRef.current) return "";
    const cmid = crypto.randomUUID(); // renderer 生成，main 校验（§5.1）
    currentCmidRef.current = cmid;
    const params: ChatSendInput = { ...input, client_message_id: cmid };
    // owner/session 上下文借 options.params 通道传递（transformParams 读取后合成内核载荷）
    provider.request.options.params = ownerRef.current as unknown as Partial<ChatSendBody>;
    const local = provider.transformLocalMessage(params);
    const placeholder = requestPlaceholder(params);
    commitState({
      ...stateRef.current,
      messages: [
        ...stateRef.current.messages,
        { id: local.message_id, message: local, status: "local" },
        { id: placeholder.message_id, message: placeholder, status: "loading" },
      ],
    });
    requestingRef.current = true;
    setIsRequesting(true);
    provider.request.run(provider.transformParams(params, provider.request.options));
    return cmid;
  }, [commitState, provider]);

  const switchTo = useCallback(async (sessionId: string, agentId: string): Promise<void> => {
    // 外部切换屏障（§6.2）：abort → 等 isRequesting=false → 关旧 relay → clear → snapshot → setMessages → open/attachReady
    abortIfRequesting();
    cancelEditPoll();
    setEditRecovery(null); // 切走即丢弃旧会话编辑恢复态（重读只服务当前会话）
    const previous = sessionRef.current;
    const deadline = Date.now() + SWITCH_BARRIER_MS;
    while (provider.request.isRequesting && Date.now() < deadline) {
      if (disposedRef.current) return; // 卸载即退出屏障（修复域 B2）
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    if (disposedRef.current) return; // 屏障出口复核：卸载后不再 snapshot/attach（修复域 B2）
    requestingRef.current = false;
    setIsRequesting(false);
    // P1-2：跨会话切换先关旧会话 relay（main 的 chat:open 只关同会话旧代际）
    if (previous !== null && previous.session_id !== sessionId) {
      await chatFace().close({ sessionId: previous.session_id });
    }
    generationRef.current = null; // 旧代际全丢
    backoffRef.current = 0;
    if (reconnectTimerRef.current !== null) { clearTimeout(reconnectTimerRef.current); reconnectTimerRef.current = null; }
    commitState(emptyStreamState()); // setMessages([])
    monitorsRef.current = [];
    setMonitors([]);
    applyOwner({ owner_type: "session", owner_id: sessionId });
    applySession({ session_id: sessionId, agent_id: agentId });
    const snap = await snapshotApply(sessionId);
    if (!isCurrentSession(sessionId)) return; // 快照在途已卸载或被更晚的切换取代：不再 attach、不改 transport（复核 P2-8）
    // 切入的会话正处于编辑锁内（重启恢复）：不落地快照、不挂 relay，进入恢复重读（§9.3）
    if (snap !== null && snap.editing) {
      setEditRecovery({ active: true, status: null });
      scheduleEditPoll(sessionId);
      return;
    }
    const effectiveAgent = agentId !== "" ? agentId : snap?.agentId ?? "";
    const ok = snap !== null && await attachRelay(sessionId, effectiveAgent, snap.cursor);
    if (!isCurrentSession(sessionId)) return; // attach 在途被更晚的切换取代（复核 P2-8）
    commitState({ ...stateRef.current, transport: ok ? "connected" : "offline" });
    if (!ok) scheduleReconnect(sessionId);
  }, [abortIfRequesting, applyOwner, applySession, attachRelay, cancelEditPoll, commitState, isCurrentSession, provider, scheduleEditPoll, scheduleReconnect, setEditRecovery, snapshotApply]);

  const stop = useCallback(async (): Promise<void> => {
    if (stoppingRef.current) return; // 并发去重
    if (requestingRef.current === false && isTerminalLifecycle(lifecycleRef.current)) return; // 重复停止返回既有终态
    stoppingRef.current = true;
    try {
      abortIfRequesting(); // renderer 传输（只一次）
      const session = sessionRef.current;
      if (session !== null) {
        if (!isCurrentSession(session.session_id)) return; // 进入复核：卸载/已切换不作收尾（修复域 B2）
        await chatFace().interrupt(session.session_id, session.agent_id); // 内核 interrupt
        if (!isCurrentSession(session.session_id)) return; // interrupt 在途已切换：陈旧收尾静默（修复域 B2）
        await chatFace().close({ sessionId: session.session_id }); // 关闭当前 relay
        generationRef.current = null;
        const snap = await snapshotApply(session.session_id); // 权威终态对账
        if (!isCurrentSession(session.session_id)) return; // 快照在途已切换/卸载：不落地（修复域 B2）
        if (snap !== null && snap.editing) { // 编辑锁内：不挂 relay，交给恢复态重读收口
          setEditRecovery({ active: true, status: null });
          scheduleEditPoll(session.session_id);
          return;
        }
        const ok = snap !== null && await attachRelay(session.session_id, session.agent_id, snap.cursor);
        if (!isCurrentSession(session.session_id)) return; // relay 在途已切换：陈旧收尾静默（修复域 B2）
        commitState({ ...stateRef.current, transport: ok ? "connected" : "offline" });
        if (!ok) scheduleReconnect(session.session_id);
      }
    } finally {
      stoppingRef.current = false;
    }
  }, [abortIfRequesting, attachRelay, commitState, isCurrentSession, provider, scheduleEditPoll, scheduleReconnect, setEditRecovery, snapshotApply]);

  const resume = useCallback(async (input: ResumeInput): Promise<AuthCallResult> => {
    return chatFace().resume(input);
  }, []);

  const answer = useCallback(async (input: AnswerInput): Promise<AuthCallResult> => {
    return chatFace().answer(input);
  }, []);

  const resetToDraft = useCallback(async (): Promise<boolean> => {
    const owner = ownerRef.current;
    if (owner !== null) {
      // 新建/放弃草稿前查 pending dispatch：无 dispatching/accepted/unknown 才清理（§6.2；
      // 编辑重发 dispatch 同在此列，编辑在途时收起到草稿被拦截）
      const result = await chatFace().pendingDispatches(owner.owner_type, owner.owner_id);
      const dispatches = Array.isArray(result.body?.dispatches)
        ? result.body.dispatches as PendingDispatchView[]
        : [];
      const blocked = dispatches.some(
        (item) => item.status === "dispatching" || item.status === "accepted" || item.status === "unknown",
      );
      if (blocked) return false;
      // P1-2：弃草稿前关已挂会话 relay（避免旧内核 SSE 持续推送）
      const session = sessionRef.current;
      if (session !== null) await chatFace().close({ sessionId: session.session_id });
      await window.uwork.attachments?.cleanupOwner(); // 避免删掉待核对发送的附件
    }
    cancelEditPoll();
    setEditRecovery(null);
    generationRef.current = null;
    applyOwner({ owner_type: "draft", owner_id: crypto.randomUUID() });
    applySession(null);
    commitState(emptyStreamState());
    monitorsRef.current = [];
    setMonitors([]);
    return true;
  }, [applyOwner, applySession, cancelEditPoll, commitState, setEditRecovery]);

  // 删除当前任务后的清场（T18 §14.6；Task 16 复审 P2-3 收口）：与 switchTo 同一套屏障序，
  // 但不做快照对账/重挂（会话已删除）；pending 查询省略的理由见接口注释。
  const releaseAfterDelete = useCallback(async (sessionId: string): Promise<void> => {
    abortIfRequesting();
    cancelEditPoll();
    setEditRecovery(null);
    const deadline = Date.now() + SWITCH_BARRIER_MS;
    while (provider.request.isRequesting && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    requestingRef.current = false;
    setIsRequesting(false);
    const session = sessionRef.current;
    if (session !== null && session.session_id === sessionId) {
      await chatFace().close({ sessionId }); // 关闭当前 relay（旧代际信封全丢）
    }
    generationRef.current = null;
    backoffRef.current = 0;
    if (reconnectTimerRef.current !== null) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    commitState(emptyStreamState());
    monitorsRef.current = [];
    setMonitors([]);
    applyOwner({ owner_type: "draft", owner_id: crypto.randomUUID() });
    applySession(null);
    await window.uwork.attachments?.cleanupOwner(); // 释放当前 owner 的附件引用
  }, [abortIfRequesting, applyOwner, applySession, cancelEditPoll, commitState, provider, setEditRecovery]);

  // —— 切账号/退出 clear（接线 Task 9 attachments.clearOwner 注释处）——
  const accountId = useAuthStore((session) => (session !== null ? session.accountId : null));
  const accountRef = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    const prev = accountRef.current;
    accountRef.current = accountId;
    if (prev === undefined || prev === accountId) return;
    void (async () => {
      if (disposedRef.current || (window as { uwork?: typeof window.uwork }).uwork === undefined) return;
      abortIfRequesting();
      cancelEditPoll();
      setEditRecovery(null);
      const session = sessionRef.current;
      if (session !== null) await chatFace().close({ sessionId: session.session_id });
      generationRef.current = null;
      commitState(emptyStreamState()); // 切账号/退出重复清空（§6.2；transport 复位 connected）
      monitorsRef.current = [];
      setMonitors([]);
      applyOwner({ owner_type: "draft", owner_id: crypto.randomUUID() });
      applySession(null);
      await window.uwork.attachments?.clearOwner();
    })();
  }, [accountId, abortIfRequesting, applyOwner, applySession, cancelEditPoll, commitState, provider, setEditRecovery]);

  // —— 卸载清场：关 relay、清退避/编辑重读定时器（桥可能在卸载竞态后已不可达，防御式判空）——
  useEffect(() => () => {
    disposedRef.current = true;
    if (reconnectTimerRef.current !== null) clearTimeout(reconnectTimerRef.current);
    cancelEditPoll();
    const session = sessionRef.current;
    const bridge = (window as { uwork?: typeof window.uwork }).uwork;
    if (session !== null && generationRef.current !== null && bridge !== undefined) {
      generationRef.current = null;
      void bridge.chat.close({ sessionId: session.session_id });
    }
  }, []);

  return {
    messages: stream.messages,
    setMessages,
    send,
    acceptedSend,
    resume,
    answer,
    roundTiming,
    stop,
    switchTo,
    resetToDraft,
    releaseAfterDelete,
    editAndResend,
    editRecovery,
    activeOwner,
    activeSession,
    isRequesting,
    transport: stream.transport, // 单一状态源（P2④）
    monitors,
    mergeMonitor,
    mergeMonitors,
  };
}
