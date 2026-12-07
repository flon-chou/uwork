/** 会话订阅注册表（software-design §11.17；2026-12 会话运行时整改阶段 1）。
 *
 * 纯进程内状态，零 electron 依赖：按会话管理订阅、全局单调递增代际、
 * 显式取消三语义（未加载 / 未订阅 / 已取消）、身份校验注销、每会话游标。
 * 事件投影、attach 缓冲与上游 abort 由 chat.ts 承接；本模块只管身份与生命周期。
 */

export type CloseResult = "not_loaded" | "not_subscribed" | "cancelled";
export type CancelReason = "replaced" | "cancelled" | "window";

export interface SubscriptionEntry {
  streamId: string;
  generation: number;
  sessionId: string;
  windowId: number;
  status: "establishing" | "active";
  attached: boolean;
  controller: AbortController;
}

export interface OpenOutcome {
  entry: SubscriptionEntry;
  existing: boolean;
  replaced: SubscriptionEntry | null;
}

export interface CloseOutcome {
  result: CloseResult;
  entry: SubscriptionEntry | null;
}

type CancelListener = (entry: SubscriptionEntry, reason: CancelReason) => void;

export class ChatSubscriptionRegistry {
  private nextGeneration = 1;
  private readonly subscriptions = new Map<string, SubscriptionEntry>();
  private readonly activeBySession = new Map<string, string>();
  private activeGlobal: { sessionId: string; streamId: string } | null = null;
  private readonly cursorBySession = new Map<string, string | null>();
  private readonly lastCancelledBySession = new Map<string, string>();
  private readonly loadedSessions = new Set<string>();
  private cancelListener: CancelListener | null = null;

  /** 登记取消回调（chat.ts 负责发 CHAT_STREAM_SUPERSEDED 与清理运行时）。 */
  setCancelListener(listener: CancelListener | null): void {
    this.cancelListener = listener;
  }

  /** 当前打开的会话（后台告知决策：该会话不告知）。 */
  activeSessionId(): string | null {
    return this.activeGlobal?.sessionId ?? null;
  }

  /** 打开订阅；同会话已有活跃/建立中订阅走幂等分支返回既有代际。 */
  open(sessionId: string, windowId: number): OpenOutcome {
    this.loadedSessions.add(sessionId);
    const existingId = this.activeBySession.get(sessionId);
    if (existingId !== undefined) {
      const existing = this.subscriptions.get(existingId);
      if (existing !== undefined) return { entry: existing, existing: true, replaced: null };
    }

    let replaced: SubscriptionEntry | null = null;
    if (this.activeGlobal !== null && this.activeGlobal.sessionId !== sessionId) {
      const old = this.subscriptions.get(this.activeGlobal.streamId);
      if (old !== undefined) {
        this.remove(old, true);
        this.notify(old, "replaced");
        replaced = old;
      }
    }

    const generation = this.nextGeneration;
    this.nextGeneration += 1;
    const streamId = String(generation);
    const entry: SubscriptionEntry = {
      streamId,
      generation,
      sessionId,
      windowId,
      status: "establishing",
      attached: false,
      controller: new AbortController(),
    };
    this.subscriptions.set(streamId, entry);
    this.activeBySession.set(sessionId, streamId);
    this.activeGlobal = { sessionId, streamId };
    return { entry, existing: false, replaced };
  }

  /** 建立完成：只有仍是该会话当前代际才能转 active。 */
  activate(streamId: string): boolean {
    const entry = this.subscriptions.get(streamId);
    if (entry === undefined || this.activeBySession.get(entry.sessionId) !== streamId) {
      return false;
    }
    entry.status = "active";
    return true;
  }

  /** 当前代际复核（会话与代际双匹配）。 */
  isCurrent(streamId: string): boolean {
    const entry = this.subscriptions.get(streamId);
    return entry !== undefined && this.activeBySession.get(entry.sessionId) === streamId;
  }

  currentEntry(streamId: string): SubscriptionEntry | null {
    return this.isCurrent(streamId) ? this.subscriptions.get(streamId) ?? null : null;
  }

  /** attachReady：登记直通；代际不存在返回 false（被取消/作废）。 */
  attach(streamId: string): boolean {
    const entry = this.currentEntry(streamId);
    if (entry === null) return false;
    entry.attached = true;
    return true;
  }

  /** 显式取消：只有会话 ID 与代际同时匹配才执行；绝不动别人的代际。 */
  close(sessionId: string, streamId: string): CloseOutcome {
    if (!this.loadedSessions.has(sessionId)) {
      return { result: "not_loaded", entry: null };
    }
    if (this.activeBySession.get(sessionId) === streamId) {
      const entry = this.subscriptions.get(streamId) ?? null;
      if (entry !== null) this.remove(entry, true);
      return { result: "cancelled", entry };
    }
    if (this.lastCancelledBySession.get(sessionId) === streamId) {
      return { result: "cancelled", entry: null };
    }
    return { result: "not_subscribed", entry: null };
  }

  /** 上游意外终止：身份匹配才移除，不记录为主动取消。 */
  drop(streamId: string): SubscriptionEntry | null {
    const entry = this.currentEntry(streamId);
    if (entry === null) return null;
    this.remove(entry, false);
    return entry;
  }

  /** 全量取消（登出/账号切换）：逐条身份校验后移除并通知。 */
  cancelAll(reason: Exclude<CancelReason, "window">): SubscriptionEntry[] {
    const entries = [...this.subscriptions.values()];
    for (const entry of entries) {
      if (this.activeBySession.get(entry.sessionId) !== entry.streamId) continue;
      this.remove(entry, true);
      this.notify(entry, reason);
    }
    return entries;
  }

  /** 窗口销毁：只清该窗口的订阅，不发通知（窗口已不可达）。 */
  cancelForWindow(windowId: number): SubscriptionEntry[] {
    const entries = [...this.subscriptions.values()].filter(
      (entry) => entry.windowId === windowId,
    );
    for (const entry of entries) {
      if (this.activeBySession.get(entry.sessionId) !== entry.streamId) continue;
      this.remove(entry, true);
      this.notify(entry, "window");
    }
    return entries;
  }

  /** 快照代理写入：返回旧 last_known_cursor，再记录本次最新事件游标。 */
  noteSnapshot(sessionId: string, eventCursor: string | null | undefined): string | null {
    this.loadedSessions.add(sessionId);
    const previous = this.cursorBySession.get(sessionId) ?? null;
    if (typeof eventCursor === "string" || eventCursor === null) {
      this.cursorBySession.set(sessionId, eventCursor);
    }
    return previous;
  }

  getCursor(sessionId: string): string | null {
    return this.cursorBySession.get(sessionId) ?? null;
  }

  markLoaded(sessionId: string): void {
    this.loadedSessions.add(sessionId);
  }

  /** 账号切换/登出：静默取消全部并清空游标与会话认知（同一账号内不调用）。 */
  clearAccountState(): void {
    for (const entry of [...this.subscriptions.values()]) {
      if (this.activeBySession.get(entry.sessionId) !== entry.streamId) continue;
      this.remove(entry, true);
      this.notify(entry, "window");
    }
    this.cursorBySession.clear();
    this.lastCancelledBySession.clear();
    this.loadedSessions.clear();
  }

  /** 测试隔离：连监听器与代际计数器一起复位。 */
  reset(): void {
    for (const entry of [...this.subscriptions.values()]) entry.controller.abort();
    this.subscriptions.clear();
    this.activeBySession.clear();
    this.activeGlobal = null;
    this.cursorBySession.clear();
    this.lastCancelledBySession.clear();
    this.loadedSessions.clear();
    this.cancelListener = null;
    this.nextGeneration = 1;
  }

  private remove(entry: SubscriptionEntry, recordCancelled: boolean): void {
    this.subscriptions.delete(entry.streamId);
    if (this.activeBySession.get(entry.sessionId) === entry.streamId) {
      this.activeBySession.delete(entry.sessionId);
    }
    if (this.activeGlobal?.streamId === entry.streamId) this.activeGlobal = null;
    if (recordCancelled) this.lastCancelledBySession.set(entry.sessionId, entry.streamId);
    entry.controller.abort();
  }

  private notify(entry: SubscriptionEntry, reason: CancelReason): void {
    this.cancelListener?.(entry, reason);
  }
}

/** 应用级单例：chat.ts 装配，auth.ts 登出与 index.ts 窗口销毁共用。 */
export const chatSubscriptionRegistry = new ChatSubscriptionRegistry();

export function cancelAllChatSubscriptions(): void {
  chatSubscriptionRegistry.cancelAll("cancelled");
  chatSubscriptionRegistry.clearAccountState();
}

export function cancelChatSubscriptionsForWindow(windowId: number): void {
  chatSubscriptionRegistry.cancelForWindow(windowId);
}