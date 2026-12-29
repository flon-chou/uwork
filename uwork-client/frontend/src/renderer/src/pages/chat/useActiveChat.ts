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
import { safeChecklistItems, type ChecklistItem } from "../../../../shared/chat-checklist";
import type { AuthCallResult, EditResendCommand, PendingDispatchView } from "../../api";
import { useAuthStore } from "../../authStore";
import { snapshotLifecycleOf } from "./fromHistory";
import { ipcSseFetch } from "./ipcSseFetch";
import { chooseResumeCursor } from "./resumeCursor";
/** chat 域新面取用（Task 10 起可选形；T12 收敛必选后移除）。缺桥即运行期显式失败，不回落。 */
type ChatBridge = typeof window.uwork["chat"];
type ChatFace = {
  snapshot: NonNullable<ChatBridge["snapshot"]>;
  resume: NonNullable<ChatBridge["resume"]>;
  answer: NonNullable<ChatBridge["answer"]>;
  pendingDispatches: NonNullable<ChatBridge["pendingDispatches"]>;
  getDispatch: NonNullable<ChatBridge["getDispatch"]>;
  reconcile: NonNullable<ChatBridge["reconcile"]>;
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
  applyStreamEnvelope, emptyStreamState, emptySubAgentHitl, localUserMessage, requestPlaceholder,
  UWorkChatProvider,
} from "./UWorkChatProvider";
import type {
  ChatBlock, ChatMessage, ChatSendBody, ChatSendInput, ChatStreamState, ChatTransport,
} from "./UWorkChatProvider";

/** 会话活动引用（agent_id 供 interrupt/resume 使用）。 */
export interface ActiveSessionRef {
  session_id: string;
  agent_id: string;
}

/** 快照/重连补读：轮记录（终态/供应商错误）回填消息终态卡（§8.16.2 快照重读）。
 * admission_rejected 以本地轮状态为准，避免官方 error 消息回落成通用失败。 */
export function attachMonitorProviderErrors(
  messages: MessageInfo<ChatMessage>[],
  rounds: MonitorRound[],
): MessageInfo<ChatMessage>[] {
  const byReply = new Map<string, MonitorRound>();
  for (const round of rounds) byReply.set(round.reply_id, round);
  if (byReply.size === 0) return messages;
  let changed = false;
  const next = messages.map((info) => {
    const message = info.message;
    const round = message.reply_id !== undefined ? byReply.get(message.reply_id) : undefined;
    if (round === undefined) return info;
    let nextMessage = message;
    if (round.run_state === "admission_rejected") {
      const stopReason = round.stop_reason ?? undefined;
      const terminal = nextMessage.terminal ?? { finished_reason: "error" };
      if (
        nextMessage.lifecycle !== "admission_rejected"
        || terminal.stop_reason !== stopReason
      ) {
        nextMessage = {
          ...nextMessage,
          lifecycle: "admission_rejected",
          terminal: {
            ...terminal,
            finished_reason: "error",
            ...(stopReason !== undefined ? { stop_reason: stopReason } : {}),
          },
        };
      }
    }
    const error = round.monitor?.provider_error;
    if (error !== undefined && nextMessage.lifecycle === "error"
        && nextMessage.terminal !== undefined && nextMessage.terminal.provider_error === undefined) {
      nextMessage = {
        ...nextMessage,
        provider_error: error,
        terminal: { ...nextMessage.terminal, provider_error: error },
      };
    }
    if (nextMessage === message) return info;
    changed = true;
    return { ...info, message: nextMessage };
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

/** AskUser 回答回投入参（renderer 自持形状，ADR-022）。 */
export interface AnswerInput {
  session_id: string;
  agent_id: string;
  reply_id: string;
  results: Array<{
    tool_call_id: string;
    answers: Array<{ question: string; selected: string[]; other?: string | null }>;
  }>;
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

export type SendStage = "queued" | "preparing" | "thinking";

/** unknown 发送显式核对结果（设计 §11.17.8：先核对再决定重试/编辑，不自动重发）。 */
export interface ReconcileUnknownResult {
  outcome: "accepted" | "failed" | "unknown" | "error";
  sessionId?: string;
  agentId?: string;
  code?: string;
}

export interface UseActiveChatApi {
  /** 消息列表（MessageInfo 形状；lifecycle 在消息体内，§5.2）。 */
  messages: MessageInfo<ChatMessage>[];
  setMessages: (
    next: MessageInfo<ChatMessage>[] | ((prev: MessageInfo<ChatMessage>[]) => MessageInfo<ChatMessage>[]),
  ) => void;
  send: (input: Omit<ChatSendInput, "client_message_id">) => string;
  /** 最近一次 send 的官方受理回执（dispatch status=accepted，含 client_message_id）：
   * 供发送后 5 秒未见开轮的可见阶段派生（输入清理已改为发送即清空，不再依赖本回执）。 */
  acceptedSend: { cmid: string; queueItemId?: string } | null;
  /** 发送受理 5 秒后未开轮时的可见阶段（裁定 7；阶段 5 推送增强）。 */
  sendStage: SendStage | null;
  resume: (input: ResumeInput) => Promise<AuthCallResult>;
  /** AskUser 问答原子回投（五轮反馈 §10.6）。 */
  answer: (input: AnswerInput) => Promise<AuthCallResult>;
  stop: () => Promise<void>;
  /** 外部会话切换（ChatWorkspace 路由参数效果调用；含切换屏障）。 */
  switchTo: (sessionId: string, agentId: string) => Promise<void>;
  /** 手动重连（自动重连用尽后的离线态入口；成功恢复、失败保持离线）。 */
  reconnectNow: () => Promise<void>;
  /** 只重读权威快照（权限/生命周期域收口）：不重建订阅、不清空视图。 */
  refreshSnapshot: () => Promise<void>;
  /** unknown 发送「核对」：确认受理则切会话收口，确认失败落孤儿码并露出重试/编辑。 */
  reconcileUnknown: (clientMessageId: string) => Promise<ReconcileUnknownResult>;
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
  /** 会话级执行清单（官方 state_updated 安全投影与快照同源；无清单为空数组）。 */
  checklist: ChecklistItem[];
  /** 子 Agent 镜像待决卡（独立于 Leader 消息；由 worker 身份回投）。 */
  subagentHitl: ChatStreamState["subagentHitl"];
  /** 团队变更信号序号（CUSTOM:chat_team_updated 递增；渲染层据此重读团队详情）。 */
  teamRevision: number;
}

/** 重连退避（§6.4）：1s/2s/5s，封顶 30s；自动重连总次数上限 5（§11.17.6）。 */
const RECONNECT_DELAYS_MS = [1000, 2000, 5000, 30000];
const MAX_AUTO_RECONNECT = 5;
/** 外部切换等待 isRequesting=false 的屏障上限。 */
const SWITCH_BARRIER_MS = 5000;
/** 编辑恢复重读周期（§9.1/§9.3）：unknown 收口只能靠持续重读 snapshot（T15 P2-4）。 */
export const EDIT_POLL_INTERVAL_MS = 2000;
/** 工具结果增量合并提交窗口（按一帧）：工具输出可达每秒数百帧，逐帧提交会让整棵消息树重渲染。 */
const RESULT_DELTA_COALESCE_MS = 16;

interface StreamGeneration {
  streamId: string;
  sessionId: string;
}

type AttachResult = "attached" | "failed" | "superseded" | "stale";

interface SnapshotApply {
  /** 按三分支选出的续订游标（§8.17.2）；editing 视图为 null。 */
  resumeCursor: string | null;
  eventCursor: string | null;
  roundStartCursor: string | null;
  lastKnownCursor: string | null;
  hasCurrentRound: boolean;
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
  round_start_cursor?: unknown;
  last_known_cursor?: unknown;
  latest_round?: unknown;
  lifecycle?: string;
  status?: unknown;
  current_round?: unknown;
  rounds?: MonitorRound[];
  checklist?: ChecklistItem[];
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
 * 官方助手消息不携带 client_message_id，同轮助手是否已落库按「该 cmid 用户消息之后存在
 * 助手消息」判定：官方已接管才丢弃助手占位，开轮前空档期保留占位与活动指示。 */
export function mergeSnapshotMessages(
  prev: MessageInfo<ChatMessage>[],
  official: MessageInfo<ChatMessage>[],
): MessageInfo<ChatMessage>[] {
  const officialKeys = new Set(
    official
      .filter((info) => info.message.client_message_id !== undefined)
      .map((info) => `${info.message.role}:${info.message.client_message_id}`),
  );
  // 同轮助手已落库证据：按官方消息顺序，记录其后出现过助手消息的用户 cmid。
  const turnHasAssistant = new Set<string>();
  let lastUserCmid: string | null = null;
  for (const info of official) {
    if (info.message.role === "user") {
      lastUserCmid = info.message.client_message_id ?? null;
    } else if (info.message.role === "assistant" && lastUserCmid !== null) {
      turnHasAssistant.add(lastUserCmid);
    }
  }
  const pending = prev.filter((info) => {
    const id = info.message.message_id;
    if (!id.startsWith("local_") && !id.startsWith("placeholder_")) return false;
    const cmid = info.message.client_message_id;
    if (cmid === undefined) return true;
    if (info.message.role === "user") return !officialKeys.has(`user:${cmid}`);
    return !turnHasAssistant.has(cmid) && !officialKeys.has(`assistant:${cmid}`);
  });
  // 官方快照可能滞后于已收口的问答结果：同消息同 call 的终态不得被旧 pending 回退。
  const previousById = new Map<string, MessageInfo<ChatMessage>>();
  for (const info of prev) {
    previousById.set(info.message.message_id, info);
    if (info.message.reply_id !== undefined) previousById.set(info.message.reply_id, info);
  }
  const TERMINAL_ASK = new Set(["answered", "error", "denied", "interrupted"]);
  // reply 级终态不被滞后快照回退（W7）：官方块仍按快照更新，lifecycle/terminal 保持已落定终态。
  const TERMINAL_LIFECYCLES = new Set([
    "completed", "interrupted", "stopped", "error", "admission_rejected", "expired",
  ]);
  const stableOfficial = official.map((info) => {
    const old = previousById.get(info.message.message_id)
      ?? (info.message.reply_id !== undefined ? previousById.get(info.message.reply_id) : undefined);
    if (old === undefined) return info;
    const keepTerminal = TERMINAL_LIFECYCLES.has(old.message.lifecycle)
      && !TERMINAL_LIFECYCLES.has(info.message.lifecycle);
    let changed = keepTerminal;
    const blocks = info.message.blocks.map((block) => {
      if (block.type !== "ask" || block.state !== "pending") return block;
      const previous = old.message.blocks.find((item) => (
        item.type === "ask" && item.tool_call_id === block.tool_call_id
      ));
      if (previous === undefined || previous.type !== "ask" || !TERMINAL_ASK.has(previous.state)) {
        return block;
      }
      changed = true;
      return previous;
    });
    if (!changed) return info;
    return {
      ...info,
      message: {
        ...info.message,
        blocks,
        ...(keepTerminal
          ? {
              lifecycle: old.message.lifecycle,
              ...(old.message.terminal !== undefined ? { terminal: old.message.terminal } : {}),
            }
          : {}),
      },
    };
  });
  return pending.length === 0 ? stableOfficial : [...stableOfficial, ...pending];
}

/** 快照 current_round/latest_round → 轮记录投影（计时单一来源，§8.17.1）。 */
/** main 已按白名单投影；此处只做形状收口，monitor 未经 schema_version 校验一律丢弃。 */
function monitorRoundOf(raw: unknown): MonitorRound | null {
  if (typeof raw !== "object" || raw === null) return null;
  const source = raw as Record<string, unknown>;
  const replyId = typeof source.reply_id === "string" ? source.reply_id : "";
  if (replyId === "") return null;
  const monitor = source.monitor;
  const shaped = typeof monitor === "object" && monitor !== null
    && (monitor as Record<string, unknown>).schema_version === 1;
  return {
    session_id: typeof source.session_id === "string" ? source.session_id : "",
    reply_id: replyId,
    local_version: typeof source.local_version === "number" ? source.local_version : 0,
    run_state: typeof source.run_state === "string"
      ? source.run_state
      : typeof source.state === "string" ? source.state : "terminal",
    finished_reason: typeof source.finished_reason === "string" ? source.finished_reason : "",
    stop_reason: typeof source.stop_reason === "string" ? source.stop_reason : null,
    worked_ms: typeof source.worked_ms === "number" ? source.worked_ms : 0,
    segment_started_at: typeof source.segment_started_at === "string" ? source.segment_started_at : null,
    terminal_at: typeof source.terminal_at === "string" ? source.terminal_at : null,
    monitor: shaped ? (monitor as MonitorRound["monitor"]) : null,
  };
}

/**
 * 轮记录归并（§5.2/§8.17.1）：按 local_version 整对象替换，但**已有真实结束时间
 * 不得被 null 覆盖**——reply 级终态事实是 footer 结束时间的唯一来源，迟到 pending
 * 或缺字段路径不得把已落定的终态回退为「未结束」。
 */
export function mergeMonitorRounds(prev: MonitorRound[], incoming: MonitorRound[]): MonitorRound[] {
  const byId = new Map(prev.map((item) => [item.reply_id, item]));
  for (const round of incoming) {
    const old = byId.get(round.reply_id);
    if (old !== undefined && round.local_version < old.local_version) continue;
    byId.set(round.reply_id, old !== undefined && round.terminal_at === null
      ? { ...round, terminal_at: old.terminal_at }
      : round);
  }
  return [...byId.values()];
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
  // 最近一次 send 的受理回执（dispatch 落库、轮必然执行）：供 5 秒未开轮可见阶段派生；
  // unknown/非 200 不回执。
  const [acceptedSend, setAcceptedSend] = useState<{ cmid: string; queueItemId?: string } | null>(null);
  const [sendStage, setSendStage] = useState<SendStage | null>(null);

  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const stateRef = useRef(stream);
  const requestingRef = useRef(false);
  const stoppingRef = useRef(false);
  const generationRef = useRef<StreamGeneration | null>(null);
  // 代际是否仍是主进程活跃订阅：断线/作废/取消后为 false（幂等早退只能看活跃订阅）。
  const generationLiveRef = useRef(false);
  // 建立期待交付：断线可能先于 chat:open 响应到达（generation 尚未写入），按此识别。
  const pendingAttachRef = useRef<{ sessionId: string; epoch: number } | null>(null);
  // 草稿→会话迁移在途目标（同步标记）：受理后同步写入会话态并导航，路由 effect 渲染时
  // activeSessionId 状态可能尚未提交，switchTo 据此识别「同一目标正在挂接」而幂等早退，
  // 不得把内部迁移误当外部切换去 abort 在途发送。
  const attachingSessionRef = useRef<{ sessionId: string; epoch: number } | null>(null);
  // 焦点纪元：焦点切换/收草稿/迁移/切账号/卸载递增；定时器与在途 IPC 均绑定它。
  const focusEpochRef = useRef(0);
  // 自动重连计数（0 起）：第 5 次失败后停止自动重连，只留手动入口。
  const autoReconnectAttemptsRef = useRef(0);
  const reconnectTimerRef = useRef<{ timer: number; sessionId: string; epoch: number } | null>(null);
  const currentCmidRef = useRef<string | null>(null);
  const ownerRef = useRef(activeOwner);
  /** 本次在途发送时的 owner；迟到受理只服务同一 owner，用户切走后不抢焦点。 */
  const sendOwnerRef = useRef<typeof activeOwner>(null);
  const sessionRef = useRef<ActiveSessionRef | null>(null);
  const lifecycleRef = useRef<string | null>(null);
  const scheduleReconnectRef = useRef<(sessionId: string, epoch: number) => void>(() => {});
  // 编辑恢复态（编辑流在途/重启恢复）：重读定时器与状态单一真源在 hook 内
  const [editRecovery, setEditRecoveryState] = useState<EditRecoveryState | null>(null);
  const [monitors, setMonitors] = useState<MonitorRound[]>([]);
  const monitorsRef = useRef<MonitorRound[]>([]);
  const [checklist, setChecklist] = useState<ChecklistItem[]>([]);
  // 合法实时清单更新按序号标记，防止同会话迟到旧快照覆盖已到达的进度。
  const checklistLiveSeqRef = useRef(0);
  const [teamRevision, setTeamRevision] = useState(0);
  const mergeMonitors = useCallback((rounds: MonitorRound[]): void => {
    const next = mergeMonitorRounds(monitorsRef.current, rounds);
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
  const editPollTimerRef = useRef<{ timer: number; sessionId: string; epoch: number } | null>(null);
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

  /** 当前会话复核：epoch＋焦点会话双判（§11.17.5）；卸载/切换后旧回调一律作废。 */
  const isCurrent = useCallback((sessionId: string, epoch: number): boolean => {
    return focusEpochRef.current === epoch && sessionRef.current?.session_id === sessionId;
  }, []);

  const clearReconnectTimer = useCallback((): void => {
    const slot = reconnectTimerRef.current;
    if (slot !== null) clearTimeout(slot.timer);
    reconnectTimerRef.current = null;
  }, []);

  const setMessages = useCallback((
    next: MessageInfo<ChatMessage>[] | ((prev: MessageInfo<ChatMessage>[]) => MessageInfo<ChatMessage>[]),
  ): void => {
    const resolved = typeof next === "function" ? next(stateRef.current.messages) : next;
    commitState({ ...stateRef.current, messages: resolved });
  }, [commitState]);

  const sendStageTimerRef = useRef<number | null>(null);
  const sendStageVisibleRef = useRef(false);
  const sendStageCmidRef = useRef<string | null>(null);
  const clearSendStage = useCallback((): void => {
    if (sendStageTimerRef.current !== null) clearTimeout(sendStageTimerRef.current);
    sendStageTimerRef.current = null;
    sendStageVisibleRef.current = false;
    sendStageCmidRef.current = null;
    setSendStage(null);
  }, []);

  const markDispatchFailed = useCallback((cmid: string, code: string): void => {
    setMessages((prev) => prev.map((info) => (
      info.message.client_message_id === cmid && info.message.role === "assistant"
        ? {
          ...info,
          status: "error",
          message: {
            ...info.message,
            lifecycle: "error",
            terminal: { finished_reason: "error", stop_reason: code },
          },
        }
        : info
    )));
  }, [setMessages]);

  const scheduleSendStage = useCallback((cmid: string, queueItemId?: string): void => {
    if (sendStageTimerRef.current !== null) clearTimeout(sendStageTimerRef.current);
    sendStageCmidRef.current = cmid;
    sendStageVisibleRef.current = false;
    setSendStage(null);
    sendStageTimerRef.current = window.setTimeout(() => {
      if (sendStageCmidRef.current !== cmid) return;
      sendStageVisibleRef.current = true;
      const assistant = stateRef.current.messages.find(
        (info) => info.message.role === "assistant" && info.message.client_message_id === cmid,
      );
      if (assistant === undefined || assistant.message.blocks.length > 0
          || ["completed", "interrupted", "stopped", "error", "admission_rejected"]
            .includes(assistant.message.lifecycle)) {
        clearSendStage();
        return;
      }
      setSendStage(assistant.message.reply_id !== undefined
        ? "thinking"
        : queueItemId !== undefined && queueItemId !== "" ? "queued" : "preparing");
      void chatFace().getDispatch(cmid).then((result) => {
        if (sendStageCmidRef.current !== cmid) return;
        const body = (result.body ?? {}) as Record<string, unknown>;
        const code = typeof body.error_code === "string" ? body.error_code : "";
        if (result.status === 200 && body.status === "failed"
            && (code === "CHAT_DISPATCH_ORPHANED" || code === "CHAT_DISPATCH_SETUP_FAILED")) {
          markDispatchFailed(cmid, code);
          clearSendStage();
        }
      }).catch(() => {});
    }, 5000);
  }, [clearSendStage, markDispatchFailed]);

  const settleCurrent = useCallback((
    status: MessageInfo<ChatMessage>["status"], error?: Error,
  ): void => {
    const cmid = currentCmidRef.current;
    clearSendStage();
    if (cmid === null) return;
    const code = typeof (error as unknown as { code?: unknown } | undefined)?.code === "string"
      ? (error as unknown as { code: string }).code : undefined;
    const detail = error !== undefined && error.message !== "" && error.message !== code
      ? error.message : undefined;
    setMessages((prev) => prev.map((info) => (
      info.message.client_message_id === cmid && info.status === "loading"
        ? {
          ...info,
          status,
          // S-1 附带最小修复：失败/中止占位落终态生命周期，解除输入区阻塞供重试。
          message: {
            ...info.message,
            lifecycle: status === "error" ? "error" : status === "abort" ? "interrupted" : info.message.lifecycle,
            ...(status === "error"
              ? {
                terminal: {
                  finished_reason: "error",
                  ...(code !== undefined ? { stop_reason: code } : {}),
                  ...(detail !== undefined ? { detail } : {}),
                },
              }
              : {}),
          },
        }
        : info
    )));
  }, [clearSendStage, setMessages]);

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
        settleCurrent(error.name === "AbortError" ? "abort" : "error", error);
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
    sessionId: string, agentId: string, after: string | null, epoch: number,
  ): Promise<AttachResult> => {
    pendingAttachRef.current = { sessionId, epoch };
    generationLiveRef.current = false;
    let open: Awaited<ReturnType<ChatFace["open"]>>;
    try {
      open = await chatFace().open({ session_id: sessionId, agent_id: agentId, after });
    } catch {
      pendingAttachRef.current = null;
      return "failed";
    }
    if (!open.ok || typeof open.stream_id !== "string") {
      pendingAttachRef.current = null;
      return "failed";
    }
    if (!isCurrent(sessionId, epoch)) {
      pendingAttachRef.current = null;
      // open 在途期间已切换/卸载：不写 generationRef、不 attachReady，
      // 关掉刚开的陈旧流（身份校验为会话＋代际，绝不动新代际）
      try {
        await chatFace().close({ session_id: sessionId, stream_id: open.stream_id });
      } catch { /* 陈旧收尾静默 */ }
      return "stale";
    }
    generationRef.current = { streamId: open.stream_id, sessionId };
    // 新 relay 代际：官方重放只补仍挂起的投影、不为已消失条目发删除，先清空旧待决集合再冲刷缓冲。
    if (stateRef.current.subagentHitl.permissions.length > 0
        || stateRef.current.subagentHitl.asks.length > 0) {
      commitState({ ...stateRef.current, subagentHitl: emptySubAgentHitl() });
    }
    let ready: { ok?: unknown; result?: unknown } | null = null;
    try {
      ready = await chatFace().attachReady(open.stream_id); // 冲刷 open~attachReady 缓冲
    } catch {
      pendingAttachRef.current = null;
      return "failed";
    }
    pendingAttachRef.current = null;
    if (ready?.ok === false && ready?.result === "not_subscribed") {
      // 代际在建立期被取消/作废：清当前代际，不重连（作废事件另行处理）
      if (generationRef.current?.streamId === open.stream_id) generationRef.current = null;
      generationLiveRef.current = false;
      return "superseded";
    }
    if (!isCurrent(sessionId, epoch)) return "stale";
    generationLiveRef.current = true;
    clearReconnectTimer(); // 建立期断线若已调度重连，成功 attach 后撤销
    return "attached";
  }, [clearReconnectTimer, commitState, isCurrent]);

  const snapshotApply = useCallback(async (
    sessionId: string, epoch: number,
  ): Promise<SnapshotApply | null> => {
    const checklistLiveSeq = checklistLiveSeqRef.current;
    const result = await chatFace().snapshot(sessionId);
    if (result.status !== 200) return null; // 失败形状不回落空数组
    if (!isCurrent(sessionId, epoch)) return null; // 快照在途已切换/卸载：陈旧快照不落地
    const body = result.body as SafeSnapshotLike;
    const eventCursor = typeof body.event_cursor === "string" ? body.event_cursor : null;
    const roundStartCursor = typeof body.round_start_cursor === "string"
      ? body.round_start_cursor
      : null;
    const lastKnownCursor = typeof body.last_known_cursor === "string"
      ? body.last_known_cursor
      : null;
    // 编辑锁内视图不含 messages：不落地、不清空当前视图，交给恢复态轮询收口（§9.3）
    if (body.editing === true) {
      return {
        resumeCursor: null,
        eventCursor,
        roundStartCursor,
        lastKnownCursor,
        hasCurrentRound: false,
        agentId: typeof body.agent_id === "string" ? body.agent_id : "",
        editing: true,
      };
    }
    const hasCurrentRound = typeof body.current_round === "object" && body.current_round !== null;
    const resumeCursor = chooseResumeCursor({
      hasCurrentRound,
      eventCursor,
      roundStartCursor,
      lastKnownCursor,
    });
    lifecycleRef.current = typeof body.lifecycle === "string" ? body.lifecycle : null;
    commitState({
      messages: mergeSnapshotMessages(stateRef.current.messages, snapshotMessagesOf(body)),
      transport: stateRef.current.transport,
      pendingByReply: {},
      subagentHitl: stateRef.current.subagentHitl,
    });
    if (checklistLiveSeqRef.current === checklistLiveSeq) {
      setChecklist(safeChecklistItems(body.checklist) ?? []);
    }
    // 计时单一来源：轮记录（snapshot rounds + 进行中/最近轮）统一进 monitors。
    const snapshotRounds = Array.isArray(body.rounds) ? body.rounds : [];
    const snapshotExtras = [body.current_round, body.latest_round]
      .map(monitorRoundOf)
      .filter((round): round is MonitorRound => round !== null);
    mergeMonitors([...snapshotRounds, ...snapshotExtras]);
    return {
      resumeCursor,
      eventCursor,
      roundStartCursor,
      lastKnownCursor,
      hasCurrentRound,
      agentId: typeof body.agent_id === "string" ? body.agent_id : "",
      editing: false,
    };
  }, [commitState, isCurrent, mergeMonitors]);

  /** 既有终态（重复停止返回既有终态，§6.4；admission_rejected 视为终态）。 */
  const isTerminalLifecycle = (lifecycle: string | null): boolean => {
    return lifecycle !== null
      && ["completed", "interrupted", "stopped", "error", "admission_rejected"].includes(lifecycle);
  };

  // —— 编辑截断重发与恢复态（设计 §9.1/§9.3；T15 P2-4：unknown 只能靠持续重读 snapshot 收口）——

  const cancelEditPoll = useCallback((): void => {
    const slot = editPollTimerRef.current;
    if (slot !== null) clearTimeout(slot.timer);
    editPollTimerRef.current = null;
  }, []);

  /** 统一 teardown：取消订阅（会话＋代际双匹配）、清代际、清定时器、退避归零。
   * 不 abort 发送请求（草稿迁移时在途发送必须继续）；调用方按需 abortIfRequesting。 */
  const teardownSubscription = useCallback(async (): Promise<void> => {
    // 迁移在途标记随统一 teardown 清空（epoch 已推进或被覆盖的挂接记录不得遗留）
    attachingSessionRef.current = null;
    const generation = generationRef.current;
    generationRef.current = null;
    clearReconnectTimer();
    cancelEditPoll();
    autoReconnectAttemptsRef.current = 0;
    generationLiveRef.current = false;
    if (generation === null) return;
    try {
      await chatFace().close({
        session_id: generation.sessionId,
        stream_id: generation.streamId,
      });
    } catch {
      // 显式取消的返回结果不转化为断线；主进程身份校验保证不动别人的代际。
    }
  }, [cancelEditPoll, clearReconnectTimer]);

  const pollEditRecoveryRef = useRef<(sessionId: string, epoch: number) => Promise<void>>(async () => {});

  const scheduleEditPoll = useCallback((sessionId: string, epoch: number): void => {
    if (!isCurrent(sessionId, epoch)) return;
    cancelEditPoll();
    editPollTimerRef.current = {
      timer: window.setTimeout(() => {
        if (!isCurrent(sessionId, epoch)) return;
        void pollEditRecoveryRef.current(sessionId, epoch);
      }, EDIT_POLL_INTERVAL_MS),
      sessionId,
      epoch,
    };
  }, [cancelEditPoll, isCurrent]);

  /** 快照稳定后应用视图并重挂 relay（accepted/unknown 收口共用）；编辑锁内或快照不可达返回 unstable。 */
  const applyStableAfterEdit = useCallback(async (
    sessionId: string, epoch: number,
  ): Promise<"applied" | "unstable" | "superseded"> => {
    if (!isCurrent(sessionId, epoch)) return "unstable";
    const snap = await snapshotApply(sessionId, epoch);
    if (snap === null || snap.editing) return "unstable"; // 不可达/编辑锁内：调用方继续恢复重读
    if (!isCurrent(sessionId, epoch)) return "unstable";
    const currentAgent = sessionRef.current?.agent_id ?? "";
    const agentId = currentAgent !== "" ? currentAgent : snap.agentId;
    const result = await attachRelay(sessionId, agentId, snap.resumeCursor, epoch);
    if (!isCurrent(sessionId, epoch)) return "unstable";
    if (result === "superseded" || result === "stale") return "superseded";
    const ok = result === "attached";
    commitState({ ...stateRef.current, transport: ok ? "connected" : "offline" });
    if (ok) {
      autoReconnectAttemptsRef.current = 0;
    } else {
      scheduleReconnectRef.current(sessionId, epoch);
    }
    return "applied";
  }, [attachRelay, commitState, isCurrent, snapshotApply]);

  const pollEditRecovery = useCallback(async (sessionId: string, epoch: number): Promise<void> => {
    if (!isCurrent(sessionId, epoch)) return;
    const result = await chatFace().snapshot(sessionId);
    if (!isCurrent(sessionId, epoch)) return;
    if (result.status !== 200) { scheduleEditPoll(sessionId, epoch); return; } // 暂时失败：继续重读
    const body = result.body as SafeSnapshotLike;
    if (body.editing === true) {
      // 仍在编辑锁内：只刷新恢复态（unknown→「正在核对」），不动 store（稳定旧视图）
      const edit = (typeof body.active_edit === "object" && body.active_edit !== null
        ? body.active_edit : {}) as { status?: unknown };
      setEditRecovery({
        active: true,
        status: typeof edit.status === "string" && edit.status !== "" ? edit.status : null,
      });
      scheduleEditPoll(sessionId, epoch);
      return;
    }
    // 编辑锁已释放：应用稳定快照（旧消息已消失、新回复附着）并重挂 relay
    const stable = await applyStableAfterEdit(sessionId, epoch);
    if (stable === "applied") {
      setEditRecovery(null);
      return;
    }
    if (stable === "superseded") return; // 代际已作废：不重连、不重读
    if (!isCurrent(sessionId, epoch)) return;
    scheduleEditPoll(sessionId, epoch);
  }, [applyStableAfterEdit, isCurrent, scheduleEditPoll, setEditRecovery]);
  pollEditRecoveryRef.current = pollEditRecovery;

  /** 编辑截断重发：确认时先关 relay＋abort（§9.1），随后乐观截断目标及其后消息并补本地
   * 用户行与助手占位（失败不回退，错误落在新消息）。 */
  const editAndResend = useCallback(async (input: EditResendInput): Promise<"accepted" | "pending" | "error"> => {
    const session = sessionRef.current;
    if (session === null || session.session_id !== input.sessionId) return "error";
    if (editRecoveryRef.current !== null) return "error"; // 已有编辑流在途：不并发重发
    const epoch = focusEpochRef.current + 1;
    focusEpochRef.current = epoch;
    abortIfRequesting();
    cancelEditPoll();
    await teardownSubscription(); // 统一收尾：取消订阅＋清代际＋清定时器＋退避归零
    if (!isCurrent(session.session_id, epoch)) return "error"; // 收尾在途已切换/卸载：陈旧续体作废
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
      subagentHitl: stateRef.current.subagentHitl,
    });
    const keptMonitors = monitorsRef.current.filter((round) => !droppedReplyIds.has(round.reply_id));
    monitorsRef.current = keptMonitors;
    setMonitors(keptMonitors);
    setEditRecovery({ active: true, status: null }); // 受理期横幅「正在恢复编辑」
    // 内核明确拒绝（前置校验失败、历史未被截断）：对账一次权威快照显示真实历史；
    // 编辑锁仍在或快照不可达则保持恢复态轮询。
    const recoverAfterEditFailure = async (): Promise<void> => {
      if (!isCurrent(session.session_id, epoch)) return;
      const stable = await applyStableAfterEdit(session.session_id, epoch);
      if (stable === "applied") {
        if (!isCurrent(session.session_id, epoch)) return;
        setEditRecovery(null);
        return;
      }
      if (stable === "superseded") return;
      if (!isCurrent(session.session_id, epoch)) return;
      scheduleEditPoll(session.session_id, epoch);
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
      if (!isCurrent(session.session_id, epoch)) return "accepted";
      const stable = await applyStableAfterEdit(session.session_id, epoch);
      if (stable === "applied") {
        setEditRecovery(null);
        return "accepted";
      }
      if (stable === "superseded") return "accepted";
      // 编辑锁仍在/快照暂不可达：进入恢复重读兜底（服务端屏障会先 reconcile 再返回稳定快照）
      if (!isCurrent(session.session_id, epoch)) return "accepted";
      scheduleEditPoll(session.session_id, epoch);
      return "pending";
    }
    // dispatching/unknown：保持截断视图进入恢复态（unknown 显示「正在核对」），等待快照屏障收口
    if (!isCurrent(session.session_id, epoch)) return "pending";
    setEditRecovery({ active: true, status: status === "" ? null : status });
    scheduleEditPoll(session.session_id, epoch);
    return "pending";
  }, [abortIfRequesting, applyStableAfterEdit, cancelEditPoll, commitState, isCurrent, scheduleEditPoll, setEditRecovery, teardownSubscription]);

  /** 意外终止后的对账重连：快照对账 → 三分支续订；显式取消/作废不进入。 */
  const runReconnect = useCallback(async (
    sessionId: string, epoch: number, manual: boolean,
  ): Promise<void> => {
    if (!isCurrent(sessionId, epoch)) return;
    commitState({ ...stateRef.current, transport: "reconnecting" });
    const snap = await snapshotApply(sessionId, epoch); // snapshot+cursor 对账屏障
    if (!isCurrent(sessionId, epoch)) return;
    if (snap === null) {
      if (manual) commitState({ ...stateRef.current, transport: "offline" });
      else scheduleReconnectRef.current(sessionId, epoch);
      return;
    }
    if (snap.editing) { // 编辑锁内：不挂 relay，交给恢复态重读收口
      setEditRecovery({ active: true, status: null });
      scheduleEditPoll(sessionId, epoch);
      return;
    }
    const agentId = sessionRef.current?.agent_id ?? snap.agentId;
    const result = await attachRelay(sessionId, agentId, snap.resumeCursor, epoch);
    if (!isCurrent(sessionId, epoch)) return;
    if (result === "superseded" || result === "stale") return; // 不重连、不对账
    if (result === "failed") {
      if (manual) commitState({ ...stateRef.current, transport: "offline" });
      else scheduleReconnectRef.current(sessionId, epoch);
      return;
    }
    autoReconnectAttemptsRef.current = 0;
    commitState({ ...stateRef.current, transport: "connected" });
  }, [attachRelay, commitState, isCurrent, scheduleEditPoll, setEditRecovery, snapshotApply]);

  /** 自动重连调度：最多 5 次；第 5 次失败后进入离线态并停止自动重连（手动入口保留）。 */
  const scheduleReconnect = useCallback((sessionId: string, epoch: number): void => {
    if (!isCurrent(sessionId, epoch)) return; // 焦点切换/卸载：不挂旧会话定时器
    if (autoReconnectAttemptsRef.current >= MAX_AUTO_RECONNECT) {
      clearReconnectTimer();
      if (isCurrent(sessionId, epoch)) commitState({ ...stateRef.current, transport: "offline" });
      return;
    }
    const delay = RECONNECT_DELAYS_MS[Math.min(
      autoReconnectAttemptsRef.current, RECONNECT_DELAYS_MS.length - 1,
    )];
    autoReconnectAttemptsRef.current += 1;
    clearReconnectTimer();
    reconnectTimerRef.current = {
      timer: window.setTimeout(() => {
        const slot = reconnectTimerRef.current;
        if (slot === null || slot.epoch !== epoch || slot.sessionId !== sessionId) return;
        reconnectTimerRef.current = null;
        void runReconnect(sessionId, epoch, false);
      }, delay),
      sessionId,
      epoch,
    };
    commitState({ ...stateRef.current, transport: "reconnecting" });
  }, [clearReconnectTimer, commitState, isCurrent, runReconnect]);
  scheduleReconnectRef.current = scheduleReconnect;

  /** 只重读权威快照：权限域/生命周期域刷新用，不触碰订阅生命周期。 */
  const refreshSnapshot = useCallback(async (): Promise<void> => {
    const session = sessionRef.current;
    if (session === null) return;
    await snapshotApply(session.session_id, focusEpochRef.current);
  }, [snapshotApply]);

  /** 手动重连：只从离线态发起；失败保持离线，不恢复自动重连。 */
  const reconnectNow = useCallback(async (): Promise<void> => {
    const session = sessionRef.current;
    if (session === null || stateRef.current.transport !== "offline") return;
    const epoch = focusEpochRef.current;
    clearReconnectTimer();
    autoReconnectAttemptsRef.current = 0;
    await runReconnect(session.session_id, epoch, true);
  }, [clearReconnectTimer, runReconnect]);

  // —— 草稿建会话迁移（ipcSseFetch attachSession 依赖）——
  const attachSessionImpl = useCallback(async (sessionId: string, agentId: string): Promise<void> => {
    const prev = sessionRef.current;
    if (prev?.session_id === sessionId && generationRef.current !== null
        && generationLiveRef.current) return; // 已有活跃会话不重复 open
    const expectedOwner = sendOwnerRef.current;
    const currentOwner = ownerRef.current;
    if (expectedOwner !== null) {
      if (currentOwner === null || currentOwner.owner_type !== expectedOwner.owner_type
          || currentOwner.owner_id !== expectedOwner.owner_id) {
        return; // 用户已切走/新建：迟到受理只登记发送结果，不抢焦点
      }
      sendOwnerRef.current = null;
    }
    const epoch = focusEpochRef.current + 1;
    focusEpochRef.current = epoch;
    try {
      await teardownSubscription(); // 迁移走统一 teardown（取消旧订阅＋清定时器/退避）
      if (focusEpochRef.current !== epoch) return;
      attachingSessionRef.current = { sessionId, epoch };
      applyOwner({ owner_type: "session", owner_id: sessionId });
      applySession({ session_id: sessionId, agent_id: agentId });
      // 受理身份转换即提交路由；快照/建流异步随后，失败只改连接态（不退回草稿）。
      navigateRef.current(`/chat/${sessionId}/${agentId}`, { replace: true });
      const snap = await snapshotApply(sessionId, epoch);
      if (!isCurrent(sessionId, epoch)) return;
      let result: AttachResult;
      if (snap === null) {
        // 新会话首次发送：历史为空；快照不可达时仍以 after=null 挂流，避免发送链悬挂。
        result = await attachRelay(sessionId, agentId, null, epoch);
      } else if (snap.editing) {
        setEditRecovery({ active: true, status: null });
        scheduleEditPoll(sessionId, epoch);
        return;
      } else {
        result = await attachRelay(sessionId, agentId, snap.resumeCursor, epoch);
      }
      if (!isCurrent(sessionId, epoch)) return;
      if (result === "attached") {
        autoReconnectAttemptsRef.current = 0;
        commitState({ ...stateRef.current, transport: "connected" });
      } else if (result === "failed") {
        commitState({ ...stateRef.current, transport: "offline" });
        scheduleReconnect(sessionId, epoch);
      }
    } finally {
      if (attachingSessionRef.current?.epoch === epoch) attachingSessionRef.current = null;
    }
  }, [applyOwner, applySession, attachRelay, commitState, isCurrent, scheduleEditPoll, scheduleReconnect, setEditRecovery, snapshotApply, teardownSubscription]);
  attachSessionRef.current = (sessionId, agentId) => attachSessionImpl(sessionId, agentId);
  // T12 api 收敛后 chat.send 只留内核载荷形；ipcSseFetch 入参运行期即 transformParams 产物
  sendBridgeRef.current = async (input) => {
    const result = await window.uwork.chat.send(input as Parameters<typeof window.uwork.chat.send>[0]);
    const body = (result.body ?? {}) as {
      status?: unknown; error_code?: unknown; queue_item_id?: unknown;
    };
    const cmid = typeof (input as { client_message_id?: unknown }).client_message_id === "string"
      ? (input as { client_message_id: string }).client_message_id : "";
    if (result.status === 200 && body.status === "accepted"
        && body.error_code !== "CHAT_RESULT_UNKNOWN" && cmid !== "") {
      const queueItemId = typeof body.queue_item_id === "string" ? body.queue_item_id : undefined;
      setAcceptedSend({ cmid, ...(queueItemId !== undefined ? { queueItemId } : {}) });
      scheduleSendStage(cmid, queueItemId);
    } else if (cmid !== "") {
      clearSendStage();
    }
    if (result.status !== 200) {
      const detail = (result.body ?? {}).detail;
      const structured = typeof detail === "object" && detail !== null
        ? detail as Record<string, unknown> : {};
      return {
        ...result,
        ...(typeof structured.code === "string" ? { code: structured.code } : {}),
        ...(typeof structured.message === "string" ? { detail: structured.message }
          : typeof detail === "string" ? { detail } : {}),
      };
    }
    return result;
  };

  // 工具结果增量先入队，由一帧定时器或随后的任何其它事件结算（保证事件顺序）
  const pendingDeltasRef = useRef<StreamEnvelope[]>([]);
  const deltaTimerRef = useRef<number | null>(null);
  const flushDeltas = useCallback((): void => {
    if (deltaTimerRef.current !== null) {
      window.clearTimeout(deltaTimerRef.current);
      deltaTimerRef.current = null;
    }
    const pending = pendingDeltasRef.current;
    if (pending.length === 0) return;
    pendingDeltasRef.current = [];
    let next = stateRef.current;
    for (const envelope of pending) next = applyStreamEnvelope(next, envelope);
    commitState(next);
  }, [commitState]);

  // —— 持久 relay 订阅（唯一；代际门→归并 store→终态等待器）——
  useEffect(() => {
    const off = chatFace().onStream((envelope: StreamEnvelope) => {
      const event = envelope.event;
      if (event.type !== "CUSTOM:chat_tool_result_delta") flushDeltas(); // 其它事件先结算挂起增量
      // 代际作废先于代际门处理：清定时器与退避，不重连、不对账、不显示断线、不清视图。
      if (event.type === "CHAT_STREAM_SUPERSEDED") {
        const value = (typeof event.value === "object" && event.value !== null
          ? event.value : {}) as Record<string, unknown>;
        const sessionId = typeof value.session_id === "string" ? value.session_id : envelope.session_id;
        const streamId = typeof value.stream_id === "string" ? value.stream_id : envelope.stream_id;
        const current = generationRef.current;
        if (current !== null && current.streamId === streamId && current.sessionId === sessionId) {
          focusEpochRef.current += 1; // 旧代际的异步回调全部作废
          generationRef.current = null;
          generationLiveRef.current = false;
          pendingAttachRef.current = null;
          attachingSessionRef.current = null;
          clearReconnectTimer();
          cancelEditPoll();
          autoReconnectAttemptsRef.current = 0;
          setEditRecovery(null);
        }
        return;
      }
      const generation = generationRef.current;
      // 断线先于代际门：建立期失败时 generation 尚未写入，按当前焦点会话识别。
      if (event.type === "TRANSPORT_ERROR") {
        if (generation !== null
            && (envelope.stream_id !== generation.streamId || envelope.session_id !== generation.sessionId)) {
          return;
        }
        if (generation === null) {
          const pending = pendingAttachRef.current;
          if (pending === null || pending.sessionId !== envelope.session_id
              || pending.epoch !== focusEpochRef.current) return;
        }
        generationLiveRef.current = false;
        commitState(applyStreamEnvelope(stateRef.current, envelope)); // 归并为 offline
        feedRef.current?.(envelope); // 发送等待器按断线解除
        scheduleReconnect(envelope.session_id, focusEpochRef.current);
        return;
      }
      // 旧代际（切换/重连/abort 后）全部丢弃（§6.3）
      if (generation === null || envelope.stream_id !== generation.streamId
          || envelope.session_id !== generation.sessionId) return;
      // 会话级执行清单：过代际门后写入，不进消息归并。
      if (event.type === "CUSTOM:chat_checklist_updated") {
        const tasks = safeChecklistItems(event.tasks);
        if (tasks !== null) {
          checklistLiveSeqRef.current += 1;
          setChecklist(tasks);
        }
        return;
      }
      if (event.type === "CUSTOM:chat_team_updated") {
        setTeamRevision((value) => value + 1);
        return;
      }
      if (event.type === "CUSTOM:chat_tool_result_delta") {
        pendingDeltasRef.current.push(envelope);
        if (deltaTimerRef.current === null) {
          deltaTimerRef.current = window.setTimeout(flushDeltas, RESULT_DELTA_COALESCE_MS);
        }
        return;
      }
      const epoch = focusEpochRef.current;
      if (event.type === "CUSTOM:chat_monitor_updated") {
        const round = event.value as MonitorRound | undefined;
        if (round !== undefined && typeof round.reply_id === "string") mergeMonitor(round);
      }
      if (event.type === "CUSTOM:chat_dispatch_started") {
        const value = typeof event.value === "object" && event.value !== null
          ? event.value as Record<string, unknown> : {};
        if (value.client_message_id === sendStageCmidRef.current && sendStageVisibleRef.current) {
          setSendStage("thinking");
        }
      }
      if (["TEXT_BLOCK_START", "THINKING_BLOCK_START", "TOOL_CALL_START"].includes(event.type)) {
        if (sendStageCmidRef.current !== null) clearSendStage();
      }
      if (["REPLY_END", "CUSTOM:chat_admission_rejected", "CUSTOM:chat_admission_unknown",
        "error", "ERROR"].includes(event.type)) {
        clearSendStage();
      }
      if (event.type === "REPLY_END" && typeof event.reply_id === "string") {
        // 终态补读目标轮：跨越监控事务与官方游标的提交时差（§8.16-6）。
        const replyId = event.reply_id;
        void chatFace().getRound(envelope.session_id, replyId).then((result) => {
          if (result.status !== 200 || !isCurrent(envelope.session_id, epoch)) return;
          const round = result.body as unknown as MonitorRound;
          if (typeof round.reply_id === "string" && typeof round.local_version === "number") mergeMonitor(round);
        }).catch(() => {});
      }
      const next = applyStreamEnvelope(stateRef.current, envelope);
      commitState(next); // 先归并 store
      feedRef.current?.(envelope); // 再解析 ipcSseFetch 终态等待器（只消费 REQUEST_COMPLETE）
    });
    return () => {
      flushDeltas();
      off();
    };
  }, [cancelEditPoll, clearReconnectTimer, clearSendStage, commitState, flushDeltas, isCurrent, mergeMonitor, scheduleReconnect, setEditRecovery]);

  // —— 发送（单活动槽：一次一个在途发送）——
  const send = useCallback((input: Omit<ChatSendInput, "client_message_id">): string => {
    if (requestingRef.current) return "";
    clearSendStage();
    const cmid = crypto.randomUUID(); // renderer 生成，main 校验（§5.1）
    currentCmidRef.current = cmid;
    sendOwnerRef.current = ownerRef.current;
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
  }, [clearSendStage, commitState, provider]);

  const switchTo = useCallback(async (sessionId: string, agentId: string): Promise<void> => {
    const sameSession = sessionRef.current?.session_id === sessionId;
    // 同会话已有「活跃」订阅：幂等分支，不重建、不清空视图（§11.17.2）；
    // offline/reconnecting 时 generationRef 可能仍指向已死代际，不得据此早退。
    if (sameSession && generationRef.current !== null && generationLiveRef.current) return;
    // 草稿迁移正在挂接同一目标会话：属内部迁移而非外部切换，不得 abort 在途发送；
    // 仅当挂接仍属当前焦点纪元时早退（已推进纪元的过期记录不得吞掉显式切换）。
    const attaching = attachingSessionRef.current;
    if (sameSession && attaching !== null && attaching.sessionId === sessionId
        && attaching.epoch === focusEpochRef.current) return;
    const epoch = focusEpochRef.current + 1;
    focusEpochRef.current = epoch;
    abortIfRequesting();
    setEditRecovery(null); // 切走即丢弃旧会话编辑恢复态（重读只服务当前会话）
    const deadline = Date.now() + SWITCH_BARRIER_MS;
    while (provider.request.isRequesting && Date.now() < deadline) {
      if (focusEpochRef.current !== epoch) return; // 更新的切换/卸载已开始
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    if (focusEpochRef.current !== epoch) return;
    requestingRef.current = false;
    setIsRequesting(false);
    // 切换顺序固定：close（旧）→ snapshot（新）→ open（新）；旧会话游标由主进程保留。
    await teardownSubscription();
    if (focusEpochRef.current !== epoch) return;
    if (!sameSession) {
      commitState(emptyStreamState());
      monitorsRef.current = [];
      setMonitors([]);
      setChecklist([]);
    }
    applyOwner({ owner_type: "session", owner_id: sessionId });
    applySession({ session_id: sessionId, agent_id: agentId });
    if (focusEpochRef.current !== epoch) return;
    const snap = await snapshotApply(sessionId, epoch);
    if (!isCurrent(sessionId, epoch)) return;
    if (snap === null) {
      commitState({ ...stateRef.current, transport: "offline" });
      scheduleReconnect(sessionId, epoch);
      return;
    }
    // 切入的会话正处于编辑锁内（重启恢复）：不落地快照、不挂 relay，进入恢复重读（§9.3）
    if (snap.editing) {
      setEditRecovery({ active: true, status: null });
      scheduleEditPoll(sessionId, epoch);
      return;
    }
    const effectiveAgent = agentId !== "" ? agentId : snap.agentId;
    const result = await attachRelay(sessionId, effectiveAgent, snap.resumeCursor, epoch);
    if (!isCurrent(sessionId, epoch)) return;
    if (result === "superseded" || result === "stale") return;
    const ok = result === "attached";
    if (ok) autoReconnectAttemptsRef.current = 0;
    commitState({ ...stateRef.current, transport: ok ? "connected" : "offline" });
    if (!ok) scheduleReconnect(sessionId, epoch);
  }, [abortIfRequesting, applyOwner, applySession, attachRelay, commitState, isCurrent, provider, scheduleEditPoll, scheduleReconnect, setEditRecovery, snapshotApply, teardownSubscription]);

  const reconcileUnknown = useCallback(async (
    clientMessageId: string,
  ): Promise<ReconcileUnknownResult> => {
    const result = await chatFace().reconcile(clientMessageId);
    if (result.status !== 200) return { outcome: "error" };
    const body = (result.body ?? {}) as Record<string, unknown>;
    const status = typeof body.status === "string" ? body.status : "";
    const sessionId = typeof body.session_id === "string" ? body.session_id : "";
    const agentId = typeof body.agent_id === "string" ? body.agent_id : "";
    if (status === "accepted") {
      if (sessionId !== "" && agentId !== "") {
        if (sessionRef.current?.session_id !== sessionId) {
          await switchTo(sessionId, agentId);
          navigateRef.current(`/chat/${sessionId}/${agentId}`, { replace: true });
        } else {
          await refreshSnapshot();
        }
      }
      return { outcome: "accepted", ...(sessionId ? { sessionId } : {}), ...(agentId ? { agentId } : {}) };
    }
    if (status === "failed") {
      const code = typeof body.error_code === "string" && body.error_code !== ""
        ? body.error_code : "CHAT_DISPATCH_ORPHANED";
      setMessages((prev) => prev.map((info) => (
        info.message.role === "assistant"
          && info.message.client_message_id === clientMessageId
          ? {
            ...info,
            status: "error",
            message: {
              ...info.message,
              lifecycle: "error",
              terminal: { finished_reason: "error", stop_reason: code },
            },
          }
          : info
      )));
      return { outcome: "failed", code };
    }
    return { outcome: "unknown" };
  }, [refreshSnapshot, setMessages, switchTo]);

  const stop = useCallback(async (): Promise<void> => {
    if (stoppingRef.current) return; // 并发去重
    if (requestingRef.current === false && isTerminalLifecycle(lifecycleRef.current)) return; // 重复停止返回既有终态
    stoppingRef.current = true;
    try {
      const session = sessionRef.current;
      if (session === null) return;
      const epoch = focusEpochRef.current + 1;
      focusEpochRef.current = epoch;
      abortIfRequesting(); // renderer 传输（只一次）
      await chatFace().interrupt(session.session_id, session.agent_id); // 内核 interrupt
      if (!isCurrent(session.session_id, epoch)) return;
      await teardownSubscription(); // 统一 teardown：取消订阅＋清代际＋清定时器＋退避归零
      if (!isCurrent(session.session_id, epoch)) return;
      const snap = await snapshotApply(session.session_id, epoch); // 权威终态对账
      if (!isCurrent(session.session_id, epoch)) return;
      if (snap === null) {
        commitState({ ...stateRef.current, transport: "offline" });
        scheduleReconnect(session.session_id, epoch);
        return;
      }
      if (snap.editing) { // 编辑锁内：不挂 relay，交给恢复态重读收口
        setEditRecovery({ active: true, status: null });
        scheduleEditPoll(session.session_id, epoch);
        return;
      }
      const result = await attachRelay(
        session.session_id, session.agent_id, snap.resumeCursor, epoch,
      );
      if (!isCurrent(session.session_id, epoch)) return;
      if (result === "superseded" || result === "stale") return;
      const ok = result === "attached";
      if (ok) autoReconnectAttemptsRef.current = 0;
      commitState({ ...stateRef.current, transport: ok ? "connected" : "offline" });
      if (!ok) scheduleReconnect(session.session_id, epoch);
    } finally {
      stoppingRef.current = false;
    }
  }, [abortIfRequesting, attachRelay, commitState, isCurrent, scheduleEditPoll, scheduleReconnect, setEditRecovery, snapshotApply, teardownSubscription]);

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
    }
    const epoch = focusEpochRef.current + 1;
    focusEpochRef.current = epoch;
    abortIfRequesting();
    setEditRecovery(null);
    await teardownSubscription(); // 统一 teardown：取消订阅＋清代际＋清定时器＋退避归零
    if (focusEpochRef.current !== epoch) return false;
    if (owner !== null) await window.uwork.attachments?.cleanupOwner(); // 避免删掉待核对发送的附件
    applyOwner({ owner_type: "draft", owner_id: crypto.randomUUID() });
    applySession(null);
    commitState(emptyStreamState());
    monitorsRef.current = [];
    setMonitors([]);
    setChecklist([]);
    return true;
  }, [abortIfRequesting, applyOwner, applySession, commitState, setEditRecovery, teardownSubscription]);

  // 删除当前任务后的清场（T18 §14.6；Task 16 复审 P2-3 收口）：与 switchTo 同一套屏障序，
  // 但不做快照对账/重挂（会话已删除）；pending 查询省略的理由见接口注释。
  const releaseAfterDelete = useCallback(async (sessionId: string): Promise<void> => {
    const epoch = focusEpochRef.current + 1;
    focusEpochRef.current = epoch;
    abortIfRequesting();
    setEditRecovery(null);
    const deadline = Date.now() + SWITCH_BARRIER_MS;
    while (provider.request.isRequesting && Date.now() < deadline) {
      if (focusEpochRef.current !== epoch) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    requestingRef.current = false;
    setIsRequesting(false);
    if (sessionRef.current?.session_id === sessionId) await teardownSubscription();
    if (focusEpochRef.current !== epoch) return;
    commitState(emptyStreamState());
    monitorsRef.current = [];
    setMonitors([]);
    setChecklist([]);
    applyOwner({ owner_type: "draft", owner_id: crypto.randomUUID() });
    applySession(null);
    await window.uwork.attachments?.cleanupOwner(); // 释放当前 owner 的附件引用
  }, [abortIfRequesting, applyOwner, applySession, commitState, provider, setEditRecovery, teardownSubscription]);

  // —— 切账号/退出 clear（统一 teardown：取消订阅、清代际、清定时器、退避归零）——
  const accountId = useAuthStore((session) => (session !== null ? session.accountId : null));
  const accountRef = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    const prev = accountRef.current;
    accountRef.current = accountId;
    if (prev === undefined || prev === accountId) return;
    void (async () => {
      const epoch = focusEpochRef.current + 1;
      focusEpochRef.current = epoch;
      if ((window as { uwork?: typeof window.uwork }).uwork === undefined) return;
      abortIfRequesting();
      setEditRecovery(null);
      await teardownSubscription();
      if (focusEpochRef.current !== epoch) return;
      commitState(emptyStreamState()); // 切账号/退出清空（§6.2；transport 复位 connected）
      monitorsRef.current = [];
      setMonitors([]);
      setChecklist([]);
      applyOwner({ owner_type: "draft", owner_id: crypto.randomUUID() });
      applySession(null);
      await window.uwork.attachments?.clearOwner();
    })();
  }, [accountId, abortIfRequesting, applyOwner, applySession, commitState, setEditRecovery, teardownSubscription]);

  // —— 卸载清场：epoch 递增使在途回调作废；关 relay、清重连/编辑重读定时器 ——
  useEffect(() => () => {
    focusEpochRef.current += 1;
    attachingSessionRef.current = null;
    clearReconnectTimer();
    cancelEditPoll();
    abortIfRequesting();
    const generation = generationRef.current;
    generationRef.current = null;
    const bridge = (window as { uwork?: typeof window.uwork }).uwork;
    if (generation !== null && bridge !== undefined) {
      void bridge.chat.close({
        session_id: generation.sessionId,
        stream_id: generation.streamId,
      });
    }
  }, [abortIfRequesting, cancelEditPoll, clearReconnectTimer]);

  return {
    messages: stream.messages,
    setMessages,
    send,
    acceptedSend,
    sendStage,
    resume,
    answer,
    stop,
    switchTo,
    reconcileUnknown,
    reconnectNow,
    refreshSnapshot,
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
    checklist,
    subagentHitl: stream.subagentHitl,
    teamRevision,
  };
}
