/** 会话 IPC：内核产品代理、官方 SSE 代际 relay 与 renderer 安全投影。

聊天窗口重设计 Task 10（设计 §4/§5.4/§6.3）：main 只代理内核产品端点
（唯一例外＝官方 /sessions/{id}/stream SSE relay），renderer 事件与快照
一律先过安全投影（chat-event-projection/chat-snapshot），原始工具输入、
绝对路径与凭据不过 IPC。
*/

import { ipcMain, BrowserWindow } from "electron";
import { closeCreatedNotifications, deliver } from "./notifications";
import { contentText, parseContentParts } from "../shared/chat-capabilities";
import { projectRoundRead } from "./chat-monitor-projection";
import { activeAccountId, kernelTicketJson, onActiveAccountChange, supervisor } from "./auth";
import { composeSidebar } from "./chat-sidebar";
import { SessionReadStore } from "./session-read-store";
import { SessionStatusChannel, terminalText } from "./session-status";
import {
  createAttachBuffer,
  createChatEnvelope,
  parseEventStream,
  type StreamEnvelope,
  type StreamEvent,
} from "./chat-stream";
import { createProjectionState, projectRendererEvent, type ProjectionState } from "./chat-event-projection";
import {
  createAttachedSubscriptions,
  parseTeamDetail,
  type TeamDetail,
} from "./chat-attached-subscriptions";
import { projectHistoryForRenderer, projectSnapshotForRenderer } from "./chat-snapshot";
import {
  cancelAllChatSubscriptions,
  chatSubscriptionRegistry,
  type CancelReason,
  type SubscriptionEntry,
} from "./chat-subscriptions";
// 外链白名单实现留在附件域（Task 9 落点）；chat:openExternal 注册自本文件发出
import { openExternalUrl } from "./attachments";

export interface ChatRuntime {
  activeAccountId: () => string | null;
  request: (path: string, init?: RequestInit) => Promise<Response>;
  ticket: (accountId: string) => string;
}

/** 停内核前断开全部内核长连接（退出/更新安装共用）；装配后有效。 */
let closeAllStreams: (() => Promise<void>) | null = null;

export function cancelAllChatStreams(): Promise<void> {
  return closeAllStreams?.() ?? Promise.resolve();
}

interface AccountOwnership {
  accountId: string;
  epoch: number;
}

interface StreamRuntime {
  entry: SubscriptionEntry;
  projection: ProjectionState;
  seq: number;
  ownership: AccountOwnership;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 权限档值域（2026-12-01 整改轮；software-design §8.4 末尾）：与内核 UI 三档一致。 */
const PERMISSION_MODES = new Set(["default", "accept_edits", "bypass"]);

function getWindow(id: number | null | undefined): BrowserWindow | null {
  if (id === null || id === undefined) return null;
  const win: BrowserWindow | null = BrowserWindow.fromId(id) ?? null;
  return win !== null && !win.isDestroyed() ? win : null;
}

function createKernelFetch(runtime: ChatRuntime) {
  return async (path: string, init?: RequestInit): Promise<Response> => {
    const accountId = runtime.activeAccountId();
    if (accountId === null) throw new Error("未登录");
    return runtime.request(path, {
      ...init,
      headers: {
        "content-type": "application/json",
        "x-uwork-kernel-ticket": runtime.ticket(accountId),
        ...(init?.headers ?? {}),
      },
    });
  };
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  const raw = await response.text();
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return { detail: raw };
  }
}

function readString(source: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    if (typeof source[key] === "string" && (source[key] as string).length > 0) {
      return source[key] as string;
    }
  }
  return undefined;
}

// —— 发送载荷校验（内核 SendCommand 同形状；main 先校验 client_message_id UUID）——

function parseSendInput(input: unknown): Record<string, unknown> | null {
  if (typeof input !== "object" || input === null) return null;
  const source = input as Record<string, unknown>;
  const clientMessageId = source.client_message_id;
  if (typeof clientMessageId !== "string" || !UUID_RE.test(clientMessageId)) return null;
  const ownerType = source.owner_type;
  if (ownerType !== "draft" && ownerType !== "session") return null;
  if (typeof source.owner_id !== "string" || source.owner_id === "") return null;
  const payload = source.payload;
  if (typeof payload !== "object" || payload === null) return null;
  const payloadRecord = payload as Record<string, unknown>;
  if (typeof payloadRecord.text !== "string" || payloadRecord.text === "") return null;
  if (typeof payloadRecord.model_id !== "string" || payloadRecord.model_id === "") return null;
  const parts = payloadRecord.content_parts === undefined ? undefined : parseContentParts(payloadRecord.content_parts);
  if (parts === null || (parts !== undefined && (contentText(parts) !== payloadRecord.text || !payloadRecord.text.trim()))) return null;
  const permissionMode = payloadRecord.permission_mode;
  if (permissionMode !== undefined && !PERMISSION_MODES.has(permissionMode as string)) return null;
  const clean: Record<string, unknown> = {
    client_message_id: clientMessageId,
    owner_type: ownerType,
    owner_id: source.owner_id,
    payload: {
      text: payloadRecord.text,
      ...(parts === undefined ? {} : { content_parts: parts }),
      model_id: payloadRecord.model_id,
      ...(permissionMode === undefined ? {} : { permission_mode: permissionMode }),
      ...(payloadRecord.space_id === undefined ? {} : { space_id: payloadRecord.space_id }),
      ...(Array.isArray(payloadRecord.attachment_ids)
        ? { attachment_ids: payloadRecord.attachment_ids.filter((id) => typeof id === "string") }
        : {}),
    },
  };
  return clean;
}

// —— 编辑重发载荷校验（内核 edit-and-resend 同形状；Task 15 端点，独立于 send）——

function parseBranchInput(input: unknown): {
  sessionId: string; messageId: string; branchRequestId: string;
} | null {
  if (typeof input !== "object" || input === null) return null;
  const source = input as Record<string, unknown>;
  const sessionId = readString(source, "sessionId", "session_id");
  const messageId = readString(source, "messageId", "message_id");
  const branchRequestId = readString(source, "branchRequestId", "branch_request_id");
  if (sessionId === undefined || messageId === undefined || branchRequestId === undefined) {
    return null;
  }
  if (!UUID_RE.test(branchRequestId)) return null;
  return { sessionId, messageId, branchRequestId };
}

function parseEditResendInput(input: unknown): Record<string, unknown> | null {
  if (typeof input !== "object" || input === null) return null;
  const source = input as Record<string, unknown>;
  const clientMessageId = source.client_message_id;
  if (typeof clientMessageId !== "string" || !UUID_RE.test(clientMessageId)) return null;
  const sessionId = readString(source, "session_id", "sessionId");
  const targetMessageId = readString(source, "target_message_id", "targetMessageId");
  if (sessionId === undefined || targetMessageId === undefined) return null;
  const payload = source.payload;
  if (typeof payload !== "object" || payload === null) return null;
  const payloadRecord = payload as Record<string, unknown>;
  if (typeof payloadRecord.text !== "string" || payloadRecord.text === "") return null;
  if (typeof payloadRecord.model_id !== "string" || payloadRecord.model_id === "") return null;
  const parts = payloadRecord.content_parts === undefined ? undefined : parseContentParts(payloadRecord.content_parts);
  if (parts === null || (parts !== undefined && (contentText(parts) !== payloadRecord.text || !payloadRecord.text.trim()))) return null;
  return {
    client_message_id: clientMessageId,
    session_id: sessionId,
    target_message_id: targetMessageId,
    payload: {
      text: payloadRecord.text,
      ...(parts === undefined ? {} : { content_parts: parts }),
      model_id: payloadRecord.model_id,
      ...(Array.isArray(payloadRecord.attachment_ids)
        ? { attachment_ids: payloadRecord.attachment_ids.filter((id) => typeof id === "string") }
        : {}),
    },
  };
}

/** 会话 IPC 装配：只代理内核产品端点＋官方 SSE relay。 */
export function registerChatIpc(
  resolveWindow: () => BrowserWindow | null,
  runtime: ChatRuntime = {
    activeAccountId,
    request: (path, init) => supervisor.request(path, init),
    ticket: (accountId) => supervisor.ticket(accountId),
  },
): void {
  const kernelFetch = createKernelFetch(runtime);
  const readStore = new SessionReadStore();
  interface StatusOwnership {
    accountId: string;
    epoch: number;
    channel: SessionStatusChannel;
  }
  let statusOwner: StatusOwnership | null = null;
  let statusEpoch = 0;
  let statusTransition: Promise<void> = Promise.resolve();
  let pendingStart: { accountId: string; epoch: number; promise: Promise<boolean> } | null = null;
  // chat 域账号所有权代际：活跃账号变化即递增并主动撤销账号作用域状态
  let ownedAccountId: string | null = runtime.activeAccountId();
  let ownedEpoch = 0;

  function closeOwnedNotifications(): void {
    // 系统通知由通知服务投递（§11.18.4），归属失效时统一关闭；
    // 点击回调另有 stillOwned 校验兜底。
    closeCreatedNotifications();
  }

  /**
   * 后台完成告知（US-CLI-57；§11.18.4）。
   *
   * 抑制条件是**真实窗口事实**：窗口可见、聚焦且正在显示该会话。
   * 隐藏/最小化/失焦的当前会话不算已查看，仍走系统通知。
   * 系统通知统一经通知服务投递（总开关、分类、免打扰与去重同链）。
   */
  function notifySession(notice: {
    session_id: string; agent_id: string; title: string;
    terminal: "completed" | "failed" | "interrupted" | "stopped" | "expired";
  }, stillOwned: () => boolean): void {
    const win = resolveWindow();
    if (win === null) return;
    const title = `${terminalText(notice.terminal)}：${notice.title || "未命名会话"}`;
    const showingThisSession = win.isVisible()
      && win.isFocused()
      && chatSubscriptionRegistry.activeSessionId() === notice.session_id;
    if (showingThisSession) {
      if (!stillOwned()) return;
      win.webContents.send("chat:session-notice", notice);
      return;
    }
    // 用户停止/中断不冒充完成或失败（不投递系统通知）
    if (notice.terminal !== "completed" && notice.terminal !== "failed" && notice.terminal !== "expired") {
      return;
    }
    deliver(runtime.activeAccountId(), {
      type: notice.terminal === "completed" ? "task_completed" : "task_failed",
      key: `session:${notice.session_id}:${notice.terminal}`,
      title,
      body: "点击打开会话",
      onClick: () => {
        // 点击是将来事件：只有创建时的账号归属仍有效才打开旧任务
        if (!stillOwned()) return;
        if (win.isDestroyed()) return;
        win.show();
        win.focus();
        win.webContents.send("chat:session-open", {
          session_id: notice.session_id,
          agent_id: notice.agent_id,
        });
      },
    });
  }

  function isCurrentOwner(epoch: number): boolean {
    const owner = statusOwner;
    return owner !== null && owner.epoch === epoch && runtime.activeAccountId() === owner.accountId;
  }

  /** 立即作废旧归属：旧流停止、旧回调/通知/种子/裁剪即刻 no-op（异步解绑由 transition 串行完成）。 */
  function invalidateStatusOwner(): number {
    statusEpoch += 1;
    const previous = statusOwner;
    statusOwner = null;
    previous?.channel.stop();
    closeOwnedNotifications();
    return statusEpoch;
  }

  function createStatusChannel(epoch: number, accountId: string): SessionStatusChannel {
    return new SessionStatusChannel({
      request: (path, init) => {
        if (!isCurrentOwner(epoch)) return Promise.reject(new Error("状态通道归属已变更"));
        return kernelFetch(path, init);
      },
      emit: (event) => {
        if (!isCurrentOwner(epoch)) return;
        if (event.type === "sessions_snapshot") readStore.seedFromSnapshot(accountId, event.sessions);
        else if (event.type === "session_removed") readStore.remove(accountId, event.session_id);
        resolveWindow()?.webContents.send("chat:session-status", event);
      },
      notify: (notice) => {
        if (!isCurrentOwner(epoch)) return;
        notifySession(notice, () => isCurrentOwner(epoch));
      },
      // 只有窗口真实可见且聚焦时，当前打开会话才视为「正在查看」；
      // 隐藏/最小化/失焦时不得把当前会话当作已查看而漏通知。
      activeSessionId: () => {
        const win = resolveWindow();
        if (win === null || !win.isVisible() || !win.isFocused()) return null;
        return chatSubscriptionRegistry.activeSessionId();
      },
    });
  }

  /** 启动/切换账号归属：先同步停旧流并作废旧生命周期，再等待旧写落盘后绑定新账号 store 并启动新流。 */
  function startStatusOwnership(accountId: string): Promise<boolean> {
    if (statusOwner !== null && statusOwner.accountId === accountId && pendingStart === null) {
      return Promise.resolve(isCurrentOwner(statusOwner.epoch));
    }
    if (pendingStart !== null && pendingStart.accountId === accountId
      && pendingStart.epoch === statusEpoch) {
      return pendingStart.promise;
    }
    const epoch = invalidateStatusOwner();
    const promise = statusTransition.catch(() => undefined).then(async (): Promise<boolean> => {
      if (epoch !== statusEpoch) return false;
      await readStore.flush();
      if (epoch !== statusEpoch) return false;
      if (runtime.activeAccountId() !== accountId) return false;
      readStore.bindAccount(accountId);
      if (epoch !== statusEpoch) return false;
      const channel = createStatusChannel(epoch, accountId);
      statusOwner = { accountId, epoch, channel };
      channel.start();
      return isCurrentOwner(epoch);
    });
    statusTransition = promise.then(() => undefined, () => undefined);
    const flight = { accountId, epoch, promise };
    pendingStart = flight;
    const release = (): void => {
      if (pendingStart === flight) pendingStart = null;
    };
    void promise.then(release, release);
    return promise;
  }

  /** 停止当前归属：作废旧流并等待落盘后清空已读内存；迟到旧账号 stop 在 handler 层 no-op。 */
  function stopStatusOwnership(): Promise<void> {
    invalidateStatusOwner();
    pendingStart = null;
    const epoch = statusEpoch;
    const promise = statusTransition.catch(() => undefined).then(async () => {
      if (epoch !== statusEpoch) return;
      await readStore.flush();
      if (epoch !== statusEpoch) return;
      readStore.bindAccount(null);
    });
    statusTransition = promise.then(() => undefined, () => undefined);
    return promise;
  }

  // 本页会话标题批量查询（§5.14.4）：只回当前账号本机存在项，不上云
  ipcMain.handle("chat:lookupSessions", async (_e, sessionIds: unknown) => {
    if (!Array.isArray(sessionIds) || sessionIds.length === 0 || sessionIds.length > 100
      || !sessionIds.every((item) => typeof item === "string" && item !== "" && item.length <= 64)) {
      return { status: 422, body: { detail: "session_ids 须为 1..100 个会话 ID" } };
    }
    const accountId = runtime.activeAccountId();
    if (accountId === null) return { status: 401, body: { detail: "未登录" } };
    return kernelTicketJson(
      "/v1/chat/sessions/lookup",
      { session_ids: sessionIds },
      {},
      accountId,
    );
  });

  ipcMain.handle("chat:startSessionStatus", async (_e, scope: unknown) => {
    const ownership = captureOwnership();
    if (ownership === null || typeof scope !== "string" || scope === ""
      || ownership.accountId !== scope || runtime.activeAccountId() !== scope) {
      return { ok: false };
    }
    const started = await startStatusOwnership(scope);
    if (!started || !isOwned(ownership) || runtime.activeAccountId() !== scope
      || statusOwner?.accountId !== scope) {
      return { ok: false };
    }
    return { ok: true };
  });

  ipcMain.handle("chat:stopSessionStatus", async (_e, scope: unknown) => {
    syncAccount();
    if (typeof scope !== "string" || scope === "") return { ok: false };
    const ownerAccount = statusOwner?.accountId ?? pendingStart?.accountId ?? null;
    if (ownerAccount !== null && ownerAccount !== scope) return { ok: false };
    if (ownerAccount === null && runtime.activeAccountId() !== null
      && runtime.activeAccountId() !== scope) {
      return { ok: false };
    }
    await stopStatusOwnership();
    // 等待落盘期间账号切换会撤销本次停止目标；ok 表示该账号状态通道已不再运行
    //（本次停止或切换撤销均成立），只有同账号又建立新归属时才不能宣称已停止。
    return { ok: statusOwner?.accountId !== scope && pendingStart?.accountId !== scope };
  });

  // 会话已读位置（§8.17.4/§11.17.9）：主进程按账号持久化，renderer 只读写当前账号作用域。
  ipcMain.handle("chat:getSessionRead", async (_e, scope: unknown) => {
    const ownership = captureOwnership();
    if (ownership === null || typeof scope !== "string" || scope === "" || runtime.activeAccountId() !== scope) {
      return { ok: false, read_positions: {} };
    }
    await statusTransition;
    const owner = statusOwner;
    if (!isOwned(ownership) || runtime.activeAccountId() !== scope || owner === null
      || owner.accountId !== scope || !isCurrentOwner(owner.epoch)) {
      return { ok: false, read_positions: {} };
    }
    const epoch = owner.epoch;
    // 种子/标记/裁剪均在同一提交链上：等待已入队提交完成后再返回，保证种子与首帧可见顺序
    await readStore.flush();
    if (!isOwned(ownership) || !isCurrentOwner(epoch) || statusOwner?.epoch !== epoch) {
      return { ok: false, read_positions: {} };
    }
    const positions = readStore.positions(scope);
    if (positions === null) return { ok: false, read_positions: {} };
    return { ok: true, read_positions: positions };
  });

  ipcMain.handle("chat:markSessionRead", async (
    _e, scope: unknown, sessionId: unknown, replyId: unknown,
  ) => {
    const ownership = captureOwnership();
    if (ownership === null || typeof scope !== "string" || scope === "" || runtime.activeAccountId() !== scope) {
      return { ok: false };
    }
    if (typeof sessionId !== "string" || sessionId === "" || sessionId.length > 512
      || typeof replyId !== "string" || replyId === "" || replyId.length > 512) {
      return { ok: false };
    }
    await statusTransition;
    const owner = statusOwner;
    if (!isOwned(ownership) || runtime.activeAccountId() !== scope || owner === null
      || owner.accountId !== scope) {
      return { ok: false };
    }
    const epoch = owner.epoch;
    const acked = await readStore.markRead(scope, sessionId, replyId);
    if (!isOwned(ownership) || !isCurrentOwner(epoch) || statusOwner?.epoch !== epoch) return { ok: false };
    return { ok: acked };
  });

  // —— SSE 代际 relay（注册表见 chat-subscriptions；generation 即 stream_id）——

  const attachBuffer = createAttachBuffer({
    onOverflow: (overflow) => {
      transportFail(overflow.streamId, "attach 缓冲溢出");
    },
  });
  const runtimes = new Map<string, StreamRuntime>();

  // 附属订阅（§11.17.12）：只读展示订阅，绑定当前焦点 Leader 代际；不碰焦点注册表/缓冲/重连
  let attachedWindowId: number | null = null;
  let attachedOwner: AccountOwnership | null = null;
  let attachedTeamSeq = 0;
  const attached = createAttachedSubscriptions({
    kernelFetch,
    send: (payload) => {
      if (attachedOwner === null || !isOwned(attachedOwner)) return;
      const win = getWindow(attachedWindowId) ?? resolveWindow();
      if (win !== null) win.webContents.send("chat:subagent-event", payload);
    },
  });

  function clearAttached(): void {
    attached.closeAll();
    attachedWindowId = null;
    attachedOwner = null;
    attachedTeamSeq += 1;
  }

  function isOwned(ownership: AccountOwnership): boolean {
    return ownedAccountId === ownership.accountId
      && ownedEpoch === ownership.epoch
      && runtime.activeAccountId() === ownership.accountId;
  }

  async function syncAttachedTeam(entry: SubscriptionEntry, ownership: AccountOwnership): Promise<void> {
    if (!isOwned(ownership)) return;
    const seq = ++attachedTeamSeq;
    try {
      const response = await kernelFetch(
        `/v1/chat/${encodeURIComponent(entry.sessionId)}/team`,
        { signal: entry.controller.signal },
      );
      if (!isOwned(ownership)) return;
      if (!response.ok) return;
      const body = await readJson(response);
      if (!isOwned(ownership)) return;
      // 迟到响应：所属焦点代际已结束/切换即丢弃，不串到新会话
      if (seq !== attachedTeamSeq || chatSubscriptionRegistry.currentEntry(entry.streamId) === null) return;
      const team: TeamDetail | null = parseTeamDetail(body.team);
      attachedWindowId = entry.windowId;
      attachedOwner = ownership;
      await attached.sync(team, entry.sessionId, entry.streamId);
    } catch {
      // 团队详情读取失败只影响右栏展示；不重连、不影响焦点订阅
    }
  }

  /** 账号变化即主动撤销：焦点订阅、附属订阅、状态通道与游标不等待下一次 chat IPC。 */
  function applyAccountOwnership(next: string | null): void {
    if (next === ownedAccountId) return;
    ownedAccountId = next;
    ownedEpoch += 1;
    void closeKernelStreams();
  }

  /** 断开全部内核长连接：焦点 SSE、附属订阅、会话状态流。 */
  function closeKernelStreams(): Promise<void> {
    cancelAllChatSubscriptions();
    clearAttached();
    return stopStatusOwnership();
  }

  closeAllStreams = closeKernelStreams;

  function syncAccount(): void {
    applyAccountOwnership(runtime.activeAccountId());
  }

  function captureOwnership(): AccountOwnership | null {
    syncAccount();
    if (ownedAccountId === null) return null;
    return { accountId: ownedAccountId, epoch: ownedEpoch };
  }

  // 鉴权生命周期（登录/恢复/登出）只读通知：主动收口账号作用域资源
  onActiveAccountChange(() => {
    syncAccount();
  });

  function runtimeOf(streamId: string): StreamRuntime | null {
    return runtimes.get(streamId) ?? null;
  }

  function windowOf(entry: SubscriptionEntry): BrowserWindow | null {
    const win = getWindow(entry.windowId) ?? resolveWindow();
    return win !== null && !win.isDestroyed() ? win : null;
  }

  function cleanupRuntime(streamId: string): void {
    attachBuffer.discard(streamId);
    runtimes.delete(streamId);
  }

  /** 归并事件：attach 前入缓冲，attach 后直通；旧代际不再投递。 */
  function emitEvent(entry: SubscriptionEntry, event: StreamEvent): void {
    const runtime = runtimeOf(entry.streamId);
    if (runtime === null || !isOwned(runtime.ownership)) return;
    const win = windowOf(entry);
    if (win === null) return;
    runtime.seq += 1;
    const envelope: StreamEnvelope = createChatEnvelope(
      entry.sessionId, entry.streamId, runtime.seq, event,
    );
    if (attachBuffer.accept(envelope)) win.webContents.send("chat:event", envelope);
  }

  /** 控制事件（作废）：不经 attach 缓冲，直接投递，供渲染层先于代际门处理。 */
  function emitControl(entry: SubscriptionEntry, event: StreamEvent): void {
    const runtime = runtimeOf(entry.streamId);
    const seq = (runtime?.seq ?? 0) + 1;
    if (runtime !== null) runtime.seq = seq;
    const win = windowOf(entry);
    if (win === null) return;
    win.webContents.send("chat:event", createChatEnvelope(
      entry.sessionId, entry.streamId, seq, event,
    ));
  }

  /** 作废/全量取消：发 CHAT_STREAM_SUPERSEDED 后清运行时（窗口销毁只清不发）。 */
  function notifier(entry: SubscriptionEntry, reason: CancelReason): void {
    if (reason !== "window") {
      emitControl(entry, {
        type: "CHAT_STREAM_SUPERSEDED",
        value: {
          session_id: entry.sessionId,
          stream_id: entry.streamId,
          generation: entry.generation,
          reason,
        },
      });
    }
    clearAttached();
    cleanupRuntime(entry.streamId);
  }
  chatSubscriptionRegistry.setCancelListener(notifier);

  /** 非主动断线/溢出：给 renderer 安全 TRANSPORT_ERROR 后回收代际（触发 snapshot 重连）。 */
  function transportFail(streamId: string, message: string): void {
    const runtime = runtimeOf(streamId);
    if (runtime !== null && !isOwned(runtime.ownership)) {
      cleanupRuntime(streamId);
      return;
    }
    const entry = chatSubscriptionRegistry.currentEntry(streamId);
    if (entry === null) {
      cleanupRuntime(streamId);
      return;
    }
    // 直接投递（不入 attach 缓冲）：缓冲溢出时经 buffer.accept 会递归触发溢出。
    emitControl(entry, { type: "TRANSPORT_ERROR", message });
    chatSubscriptionRegistry.drop(streamId);
    clearAttached();
    cleanupRuntime(streamId);
  }

  async function establish(
    entry: SubscriptionEntry,
    agentId: string,
    after: string | null,
    ownership: AccountOwnership,
  ): Promise<void> {
    if (!isOwned(ownership)) {
      entry.controller.abort();
      chatSubscriptionRegistry.drop(entry.streamId);
      cleanupRuntime(entry.streamId);
      return;
    }
    const query = new URLSearchParams({ agent_id: agentId });
    if (after !== null) query.set("after", after);
    let response: Response;
    try {
      response = await kernelFetch(
        `/sessions/${encodeURIComponent(entry.sessionId)}/stream?${query}`,
        { signal: entry.controller.signal },
      );
    } catch {
      if (!isOwned(ownership)) {
        cleanupRuntime(entry.streamId);
        return;
      }
      if (!chatSubscriptionRegistry.isCurrent(entry.streamId)) return; // 取消/作废：静默
      transportFail(entry.streamId, "连接中断");
      return;
    }
    // 乱序/放弃/账号切换：响应到达时已不是当前归属，丢弃且不动新代际。
    if (!isOwned(ownership)) {
      entry.controller.abort();
      chatSubscriptionRegistry.drop(entry.streamId);
      cleanupRuntime(entry.streamId);
      return;
    }
    if (!chatSubscriptionRegistry.isCurrent(entry.streamId)) {
      entry.controller.abort();
      return;
    }
    if (!response.ok || response.body === null) {
      transportFail(entry.streamId, "连接中断");
      return;
    }
    if (!chatSubscriptionRegistry.activate(entry.streamId)) {
      entry.controller.abort();
      return;
    }
    // 进入会话即重建附属订阅（失败/流意外结束不自动重连，靠重进会话或下次 team_updated）
    void syncAttachedTeam(entry, ownership);
    void consumeStream(entry, response.body, ownership);
  }

  async function consumeStream(
    entry: SubscriptionEntry,
    body: ReadableStream<Uint8Array>,
    ownership: AccountOwnership,
  ): Promise<void> {
    const runtime = runtimeOf(entry.streamId);
    if (runtime === null) return;
    const owned = (): boolean =>
      isOwned(ownership) && chatSubscriptionRegistry.isCurrent(entry.streamId);
    try {
      await parseEventStream(body, {
        onEvent: (event) => {
          if (!owned()) return;
          if (event.type === "TRANSPORT_ERROR") {
            transportFail(entry.streamId, typeof event.message === "string" ? event.message : "流事件解析失败");
            return;
          }
          for (const safe of projectRendererEvent(event, runtime.projection)) {
            if (!owned()) return;
            emitEvent(entry, safe);
            if (safe.type === "CUSTOM:chat_team_updated") void syncAttachedTeam(entry, ownership);
          }
        },
      });
      // 上游流结束：主动 abort（显式取消/作废）静默，其余一律按意外终止处理——
      // 已收 REPLY_END 也不代表订阅寿命结束（官方流跨轮保持），必须重连续订。
      if (!isOwned(ownership)) cleanupRuntime(entry.streamId);
      else if (!entry.controller.signal.aborted) transportFail(entry.streamId, "连接中断");
      else cleanupRuntime(entry.streamId);
    } catch {
      if (!isOwned(ownership)) cleanupRuntime(entry.streamId);
      else if (!entry.controller.signal.aborted) transportFail(entry.streamId, "连接中断");
      else cleanupRuntime(entry.streamId);
    }
  }

  ipcMain.handle("chat:open", (_e, input: unknown) => {
    const ownership = captureOwnership();
    if (ownership === null) return { ok: false, reason: "unauthorized" };
    const win = resolveWindow();
    if (win === null) return { ok: false };
    const source = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
    const sessionId = readString(source, "session_id");
    const agentId = readString(source, "agent_id");
    if (sessionId === undefined || agentId === undefined) return { ok: false };
    const after = typeof source.after === "string" || source.after === null ? source.after : null;
    const opened = chatSubscriptionRegistry.open(sessionId, win.id);
    if (opened.existing) {
      return {
        ok: true, stream_id: opened.entry.streamId,
        generation: opened.entry.generation, existing: true,
      };
    }
    runtimes.set(opened.entry.streamId, {
      entry: opened.entry,
      projection: createProjectionState(),
      seq: 0,
      ownership,
    });
    attachBuffer.open(opened.entry.streamId, sessionId);
    void establish(opened.entry, agentId, after, ownership); // 立即返回代际，上游后台建立
    return {
      ok: true, stream_id: opened.entry.streamId,
      generation: opened.entry.generation, existing: false,
    };
  });

  ipcMain.handle("chat:attachReady", (_e, streamId: unknown) => {
    syncAccount();
    if (typeof streamId !== "string") return { ok: false, result: "not_subscribed" };
    const entry = chatSubscriptionRegistry.currentEntry(streamId);
    const runtime = runtimeOf(streamId);
    if (entry === null || runtime === null || !isOwned(runtime.ownership)) {
      return { ok: false, result: "not_subscribed" };
    }
    chatSubscriptionRegistry.attach(streamId);
    const flushed = attachBuffer.attach(streamId);
    const win = windowOf(entry);
    if (win !== null) for (const envelope of flushed) win.webContents.send("chat:event", envelope);
    return { ok: true, count: flushed.length };
  });

  ipcMain.handle("chat:close", (_e, input: unknown) => {
    syncAccount();
    const record = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
    const sessionId = readString(record, "session_id");
    const streamId = readString(record, "stream_id");
    if (sessionId === undefined || streamId === undefined) {
      return { ok: false, result: "not_subscribed" };
    }
    const outcome = chatSubscriptionRegistry.close(sessionId, streamId);
    if (outcome.entry !== null) {
      clearAttached();
      cleanupRuntime(outcome.entry.streamId);
    }
    return { ok: true, result: outcome.result };
  });

  // —— 内核产品端点代理 ——

  const unauthorized = { status: 401, body: { detail: "未登录" } };
  const listUnauthorized = { status: 401, by_session: [], spaces: [], detail: "未登录" };

  ipcMain.handle("chat:send", async (_e, input: unknown) => {
    const ownership = captureOwnership();
    if (ownership === null) return unauthorized;
    const payload = parseSendInput(input);
    if (payload === null) {
      return { status: 422, body: { detail: "send 载荷需含 UUID client_message_id、owner 与 payload(text/model_id)" } };
    }
    try {
      const response = await kernelFetch("/v1/chat/send", {
        method: "POST", body: JSON.stringify(payload),
      });
      if (!isOwned(ownership)) return unauthorized;
      const body = await readJson(response);
      if (!isOwned(ownership)) return unauthorized;
      return { status: response.status, body };
    } catch (error) {
      if (!isOwned(ownership)) return unauthorized;
      return { status: 503, code: "CHAT_SEND_FAILED", detail: String(error), body: {} };
    }
  });

  ipcMain.handle("chat:snapshot", async (_e, sessionId: unknown) => {
    const ownership = captureOwnership();
    if (ownership === null) return unauthorized;
    if (typeof sessionId !== "string" || sessionId === "") {
      return { status: 422, body: { detail: "缺少 sessionId" } };
    }
    try {
      const response = await kernelFetch(`/v1/chat/${encodeURIComponent(sessionId)}/snapshot`);
      if (!isOwned(ownership)) return unauthorized;
      const body = await readJson(response);
      if (!isOwned(ownership)) return unauthorized;
      if (response.status !== 200) return { status: response.status, body }; // 错误不投影不回落
      const cursor = body.event_cursor;
      // 先取旧 last_known_cursor 放进响应，再把本次最新事件游标记为新的最后已知；
      // 渲染层用旧值做三分支选择（§11.17.5）。
      const lastKnown = chatSubscriptionRegistry.noteSnapshot(
        sessionId,
        typeof cursor === "string" || cursor === null ? cursor : undefined,
      );
      return {
        status: 200,
        body: projectSnapshotForRenderer({ ...body, last_known_cursor: lastKnown }),
      };
    } catch (error) {
      if (!isOwned(ownership)) return unauthorized;
      return { status: 503, body: { detail: String(error) } };
    }
  });

  ipcMain.handle("chat:team", async (_e, sessionId: unknown) => {
    const ownership = captureOwnership();
    if (ownership === null) return unauthorized;
    if (typeof sessionId !== "string" || sessionId === "") {
      return { status: 422, body: { detail: "缺少 sessionId" } };
    }
    try {
      const response = await kernelFetch(`/v1/chat/${encodeURIComponent(sessionId)}/team`);
      if (!isOwned(ownership)) return unauthorized;
      const body = await readJson(response);
      if (!isOwned(ownership)) return unauthorized;
      if (response.status !== 200) return { status: response.status, body };
      return { status: 200, body: { team: parseTeamDetail(body.team) } };
    } catch (error) {
      if (!isOwned(ownership)) return unauthorized;
      return { status: 503, body: { detail: String(error) } };
    }
  });

  ipcMain.handle("chat:history", async (_e, input: unknown) => {
    const ownership = captureOwnership();
    if (ownership === null) return unauthorized;
    const source = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
    const sessionId = readString(source, "sessionId", "session_id");
    if (sessionId === undefined) return { status: 422, body: { detail: "缺少 sessionId" } };
    const query = new URLSearchParams();
    const before = readString(source, "before");
    if (before !== undefined) query.set("before", before);
    if (typeof source.limit === "number" && Number.isFinite(source.limit) && source.limit > 0) {
      query.set("limit", String(Math.floor(source.limit)));
    }
    try {
      const response = await kernelFetch(
        `/v1/chat/${encodeURIComponent(sessionId)}/history?${query}`,
      );
      if (!isOwned(ownership)) return unauthorized;
      const body = await readJson(response);
      if (!isOwned(ownership)) return unauthorized;
      if (response.status !== 200) return { status: response.status, body };
      return { status: 200, body: projectHistoryForRenderer(body) };
    } catch (error) {
      if (!isOwned(ownership)) return unauthorized;
      return { status: 503, body: { detail: String(error) } };
    }
  });

  ipcMain.handle("chat:getRound", async (_e, sessionId: unknown, replyId: unknown) => {
    const ownership = captureOwnership();
    if (ownership === null) return unauthorized;
    if (typeof sessionId !== "string" || sessionId === "" || typeof replyId !== "string" || replyId === "") {
      return { status: 422, body: { detail: "缺少 sessionId 或 replyId" } };
    }
    try {
      const response = await kernelFetch(
        `/v1/chat/${encodeURIComponent(sessionId)}/rounds/${encodeURIComponent(replyId)}`,
      );
      if (!isOwned(ownership)) return unauthorized;
      const body = await readJson(response);
      if (!isOwned(ownership)) return unauthorized;
      return { status: response.status, body: response.ok ? projectRoundRead(body) : { detail: "轮记录读取失败" } };
    } catch (error) {
      if (!isOwned(ownership)) return unauthorized;
      return { status: 503, body: { detail: String(error) } };
    }
  });

  ipcMain.handle("chat:resume", async (_e, input: unknown) => {
    const ownership = captureOwnership();
    if (ownership === null) return unauthorized;
    const source = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
    const sessionId = readString(source, "session_id", "sessionId");
    const agentId = readString(source, "agent_id", "agentId");
    const replyId = readString(source, "reply_id", "replyId");
    if (sessionId === undefined || agentId === undefined || replyId === undefined
        || !Array.isArray(source.decisions)) {
      return { status: 422, body: { detail: "resume 载荷需含 session_id/agent_id/reply_id/decisions" } };
    }
    try {
      const response = await kernelFetch(`/v1/chat/${encodeURIComponent(sessionId)}/resume`, {
        method: "POST",
        body: JSON.stringify({
          agent_id: agentId, reply_id: replyId,
          decisions: source.decisions.filter((item) => typeof item === "object" && item !== null),
        }),
      });
      if (!isOwned(ownership)) return unauthorized;
      const body = await readJson(response);
      if (!isOwned(ownership)) return unauthorized;
      return { status: response.status, body };
    } catch (error) {
      if (!isOwned(ownership)) return unauthorized;
      return { status: 503, body: { detail: String(error) } };
    }
  });

  ipcMain.handle("chat:answer", async (_e, input: unknown) => {
    // AskUser 问答原子回投：载荷 agent_id/reply_id/results[{tool_call_id,answers}]
    const ownership = captureOwnership();
    if (ownership === null) return unauthorized;
    const source = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
    const sessionId = readString(source, "session_id", "sessionId");
    const agentId = readString(source, "agent_id", "agentId");
    const replyId = readString(source, "reply_id", "replyId");
    if (sessionId === undefined || agentId === undefined || replyId === undefined
        || !Array.isArray(source.results)
        || source.results.some((item) => typeof item !== "object" || item === null
          || typeof (item as Record<string, unknown>).tool_call_id !== "string"
          || !Array.isArray((item as Record<string, unknown>).answers))) {
      return { status: 422, body: { detail: "answer 载荷需含 session_id/agent_id/reply_id/results" } };
    }
    try {
      const response = await kernelFetch(`/v1/chat/${encodeURIComponent(sessionId)}/answer`, {
        method: "POST",
        body: JSON.stringify({
          agent_id: agentId, reply_id: replyId,
          results: source.results,
        }),
      });
      if (!isOwned(ownership)) return unauthorized;
      const body = await readJson(response);
      if (!isOwned(ownership)) return unauthorized;
      return { status: response.status, body };
    } catch (error) {
      if (!isOwned(ownership)) return unauthorized;
      return { status: 503, body: { detail: String(error) } };
    }
  });

  ipcMain.handle("chat:interrupt", async (_e, sessionId: unknown, agentId: unknown) => {
    const ownership = captureOwnership();
    if (ownership === null) return unauthorized;
    if (typeof sessionId !== "string" || sessionId === "" || typeof agentId !== "string" || agentId === "") {
      return { status: 422, body: { detail: "缺少 sessionId 或 agentId" } };
    }
    try {
      const response = await kernelFetch(`/v1/chat/${encodeURIComponent(sessionId)}/interrupt`, {
        method: "POST", body: JSON.stringify({ agent_id: agentId }),
      });
      if (!isOwned(ownership)) return unauthorized;
      const body = await readJson(response);
      if (!isOwned(ownership)) return unauthorized;
      return { status: response.status, body };
    } catch (error) {
      if (!isOwned(ownership)) return unauthorized;
      return { status: 503, body: { detail: String(error) } };
    }
  });

  ipcMain.handle("chat:reconcile", async (_e, clientMessageId: unknown) => {
    const ownership = captureOwnership();
    if (ownership === null) return unauthorized;
    if (typeof clientMessageId !== "string" || clientMessageId === "") {
      return { status: 422, body: { detail: "缺少 client_message_id" } };
    }
    try {
      const response = await kernelFetch(
        `/v1/chat/dispatches/${encodeURIComponent(clientMessageId)}/reconcile`,
        { method: "POST" },
      );
      if (!isOwned(ownership)) return unauthorized;
      const body = await readJson(response);
      if (!isOwned(ownership)) return unauthorized;
      return { status: response.status, body };
    } catch (error) {
      if (!isOwned(ownership)) return unauthorized;
      return { status: 503, body: { detail: String(error) } };
    }
  });

  ipcMain.handle("chat:getDispatch", async (_e, clientMessageId: unknown) => {
    const ownership = captureOwnership();
    if (ownership === null) return unauthorized;
    if (typeof clientMessageId !== "string" || clientMessageId === "") {
      return { status: 422, body: { detail: "缺少 client_message_id" } };
    }
    try {
      const response = await kernelFetch(
        `/v1/chat/dispatches/${encodeURIComponent(clientMessageId)}`,
      );
      if (!isOwned(ownership)) return unauthorized;
      const body = await readJson(response);
      if (!isOwned(ownership)) return unauthorized;
      return { status: response.status, body };
    } catch (error) {
      if (!isOwned(ownership)) return unauthorized;
      return { status: 503, body: { detail: String(error) } };
    }
  });

  ipcMain.handle("chat:pendingDispatches", async (_e, ownerType: unknown, ownerId: unknown) => {
    const ownership = captureOwnership();
    if (ownership === null) return unauthorized;
    if ((ownerType !== "draft" && ownerType !== "session") || typeof ownerId !== "string" || ownerId === "") {
      return { status: 422, body: { detail: "缺少 owner_type/owner_id" } };
    }
    try {
      const response = await kernelFetch(
        `/v1/chat/owners/${ownerType}/${encodeURIComponent(ownerId)}/dispatches/pending`,
      );
      if (!isOwned(ownership)) return unauthorized;
      const body = await readJson(response);
      if (!isOwned(ownership)) return unauthorized;
      return { status: response.status, body };
    } catch (error) {
      if (!isOwned(ownership)) return unauthorized;
      return { status: 503, body: { detail: String(error) } };
    }
  });

  // 编辑截断重发（Task 15 端点：POST /v1/chat/{sid}/messages/{mid}/edit-and-resend；
  // 200 DispatchRecord、409 冲突、422、502 原样透传，不投影 DispatchRecord 正文）
  ipcMain.handle("chat:branch", async (_e, input: unknown) => {
    const ownership = captureOwnership();
    if (ownership === null) return unauthorized;
    const payload = parseBranchInput(input);
    if (payload === null) {
      return {
        status: 422,
        body: { detail: "branch 载荷需含 sessionId、messageId 与 UUID branchRequestId" },
      };
    }
    try {
      const response = await kernelFetch(
        `/v1/chat/${encodeURIComponent(payload.sessionId)}/messages/${encodeURIComponent(payload.messageId)}/branch`,
        { method: "POST", body: JSON.stringify({ branch_request_id: payload.branchRequestId }) },
      );
      if (!isOwned(ownership)) return unauthorized;
      const body = await readJson(response);
      if (!isOwned(ownership)) return unauthorized;
      return { status: response.status, body };
    } catch (error) {
      if (!isOwned(ownership)) return unauthorized;
      return { status: 503, code: "CHAT_BRANCH_FAILED", detail: String(error), body: {} };
    }
  });

  ipcMain.handle("chat:editAndResend", async (_e, input: unknown) => {
    const ownership = captureOwnership();
    if (ownership === null) return unauthorized;
    const payload = parseEditResendInput(input);
    if (payload === null) {
      return {
        status: 422,
        body: { detail: "editAndResend 载荷需含 UUID client_message_id、session_id、target_message_id 与 payload(text/model_id)" },
      };
    }
    try {
      const sessionId = payload.session_id as string;
      const targetMessageId = payload.target_message_id as string;
      const response = await kernelFetch(
        `/v1/chat/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(targetMessageId)}/edit-and-resend`,
        { method: "POST", body: JSON.stringify(payload) },
      );
      if (!isOwned(ownership)) return unauthorized;
      const body = await readJson(response);
      if (!isOwned(ownership)) return unauthorized;
      return { status: response.status, body };
    } catch (error) {
      if (!isOwned(ownership)) return unauthorized;
      return { status: 503, code: "CHAT_EDIT_FAILED", detail: String(error), body: {} };
    }
  });

  ipcMain.handle("chat:setModel", async (_e, input: unknown) => {
    const ownership = captureOwnership();
    if (ownership === null) return unauthorized;
    const source = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
    const sessionId = readString(source, "session_id", "sessionId");
    const modelId = readString(source, "model_id", "modelId");
    if (sessionId === undefined || modelId === undefined) {
      return { status: 422, body: { detail: "setModel 载荷需含 session_id 与 model_id（不透传凭据配置）" } };
    }
    try {
      const response = await kernelFetch(`/v1/sessions/${encodeURIComponent(sessionId)}/model`, {
        method: "PATCH", body: JSON.stringify({ model_id: modelId }),
      });
      if (!isOwned(ownership)) return unauthorized;
      const body = await readJson(response);
      if (!isOwned(ownership)) return unauthorized;
      return { status: response.status, body };
    } catch (error) {
      if (!isOwned(ownership)) return unauthorized;
      return { status: 503, body: { detail: String(error) } };
    }
  });

  ipcMain.handle("chat:renameSession", async (_e, input: unknown) => {
    const ownership = captureOwnership();
    if (ownership === null) return unauthorized;
    const source = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
    const sessionId = readString(source, "session_id", "sessionId");
    const name = readString(source, "name");
    if (sessionId === undefined || name === undefined) {
      return { status: 422, body: { detail: "renameSession 载荷需含 sessionId 与非空 name" } };
    }
    try {
      const response = await kernelFetch(`/v1/sessions/${encodeURIComponent(sessionId)}/title`, {
        method: "PATCH", body: JSON.stringify({ name }),
      });
      if (!isOwned(ownership)) return unauthorized;
      const body = await readJson(response);
      if (!isOwned(ownership)) return unauthorized;
      return { status: response.status, body };
    } catch (error) {
      if (!isOwned(ownership)) return unauthorized;
      return { status: 503, body: { detail: String(error) } };
    }
  });

  ipcMain.handle("chat:setPermissionMode", async (_e, input: unknown) => {
    const ownership = captureOwnership();
    if (ownership === null) return unauthorized;
    const source = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
    const sessionId = readString(source, "session_id", "sessionId");
    const mode = readString(source, "permission_mode", "permissionMode");
    if (sessionId === undefined || mode === undefined) {
      return {
        status: 422,
        body: {
          detail: {
            code: "CHAT_PERMISSION_MODE_INVALID",
            message: "setPermissionMode 载荷需含 session_id 与 permission_mode",
          },
        },
      };
    }
    try {
      const response = await kernelFetch(`/v1/chat/${encodeURIComponent(sessionId)}/permission-mode`, {
        method: "PATCH", body: JSON.stringify({ permission_mode: mode }),
      });
      if (!isOwned(ownership)) return unauthorized;
      const body = await readJson(response);
      if (!isOwned(ownership)) return unauthorized;
      // 内核已按 detail={code,message} 结构化（409 运行中/422 值域/404 不存在/502 失败），原样透传
      return { status: response.status, body };
    } catch (error) {
      if (!isOwned(ownership)) return unauthorized;
      return {
        status: 503,
        body: { detail: { code: "CHAT_PERMISSION_MODE_FAILED", message: String(error) } },
      };
    }
  });

  ipcMain.handle("chat:listSessions", async () => {
    const ownership = captureOwnership();
    if (ownership === null) return listUnauthorized;
    try {
      const response = await kernelFetch("/v1/chat/sessions");
      if (!isOwned(ownership)) return listUnauthorized;
      const body = await readJson(response);
      if (!isOwned(ownership)) return listUnauthorized;
      if (!response.ok) throw new Error(`内核会话聚合不可用（${response.status}）`);
      const archived = Array.isArray(body.archived_session_ids) ? body.archived_session_ids : [];
      const view = composeSidebar(
        Array.isArray(body.lists_by_agent)
          ? body.lists_by_agent as Array<{ agent_id: string; items: unknown[] }>
          : [],
        Array.isArray(body.spaces) ? body.spaces as Array<Record<string, unknown>> : [],
        Array.isArray(body.bindings)
          ? body.bindings as Array<{ session_id: string; space_id: string }>
          : [],
        new Set(archived.filter((id): id is string => typeof id === "string")),
      );
      return { status: 200, ...view };
    } catch (error) {
      if (!isOwned(ownership)) return listUnauthorized;
      return { status: 503, by_session: [], spaces: [], detail: String(error) };
    }
  });

  // —— 外链白名单（自 attachments.ts 迁入 chat 域注册）——

  ipcMain.handle("chat:openExternal", (_e, url: unknown) => openExternalUrl(url));

  // —— 会话挂接知识库（US-CLI-206；§8.13；2026-12-25）：写官方会话配置字段 ——

  ipcMain.handle("chat:listKbs", async (_e, input: unknown) => {
    const ownership = captureOwnership();
    if (ownership === null) return unauthorized;
    const source = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
    const sessionId = readString(source, "session_id", "sessionId");
    if (sessionId === undefined) return { status: 422, body: { detail: "缺少会话标识" } };
    try {
      const response = await kernelFetch(
        `/v1/sessions/${encodeURIComponent(sessionId)}/knowledge-bases`,
      );
      if (!isOwned(ownership)) return unauthorized;
      const body = await readJson(response);
      if (!isOwned(ownership)) return unauthorized;
      return { status: response.status, body };
    } catch (error) {
      if (!isOwned(ownership)) return unauthorized;
      return { status: 503, body: { detail: String(error) } };
    }
  });

  ipcMain.handle("chat:setKbs", async (_e, input: unknown) => {
    const ownership = captureOwnership();
    if (ownership === null) return unauthorized;
    const source = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
    const sessionId = readString(source, "session_id", "sessionId");
    const kbIds = Array.isArray(source.kb_ids)
      ? source.kb_ids.filter((value): value is string => typeof value === "string")
      : null;
    if (sessionId === undefined || kbIds === null) {
      return { status: 422, body: { detail: "setKbs 载荷需含 session_id 与 kb_ids" } };
    }
    try {
      const response = await kernelFetch(
        `/v1/sessions/${encodeURIComponent(sessionId)}/knowledge-bases`,
        { method: "PUT", body: JSON.stringify({ kb_ids: kbIds }) },
      );
      if (!isOwned(ownership)) return unauthorized;
      const body = await readJson(response);
      if (!isOwned(ownership)) return unauthorized;
      return { status: response.status, body };
    } catch (error) {
      if (!isOwned(ownership)) return unauthorized;
      return { status: 503, body: { detail: String(error) } };
    }
  });
}
