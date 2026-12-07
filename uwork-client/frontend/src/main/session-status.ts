/**
 * 会话状态通道（设计 §8.17.4/§11.17.9）：主进程唯一订阅内核 SSE。
 *
 * - 长驻、账号级，不随焦点切换；断开后独立重连（不占焦点订阅 5 次预算、不出胶囊）。
 * - 首帧/重连首帧 `sessions_snapshot` 重置基线；增量按 `status_revision` 单调合并。
 * - 后台完成告知在主进程决策：当前打开会话不告知；去重键 `(session_id, reply_id)`。
 */

import { createParser } from "eventsource-parser";
import {
  projectSessionStatusEvent,
  type SessionNotice,
  type SessionStatusEvent,
  type SessionStatusItem,
  type SessionTerminalState,
} from "../shared/session-status";

const RECONNECT_DELAYS_MS = [1000, 2000, 5000, 30000];

export interface SessionStatusDeps {
  /** 带内核票据的请求；调用方负责账号切换后的重新绑定。 */
  request: (path: string, init?: RequestInit) => Promise<Response>;
  /** 安全投影后的状态事件 → renderer。 */
  emit: (event: SessionStatusEvent) => void;
  /** 后台完成告知（主进程决定应用内或系统通知）。 */
  notify: (notice: SessionNotice) => void;
  /** 当前打开的会话；该会话的终态不告知。 */
  activeSessionId: () => string | null;
  delaysMs?: number[];
}

const TERMINAL_TEXT: Record<SessionTerminalState, string> = {
  completed: "已完成",
  failed: "失败",
  interrupted: "已中断",
  stopped: "已停止",
  expired: "已过期",
};

export function terminalText(state: SessionTerminalState): string {
  return TERMINAL_TEXT[state];
}

export class SessionStatusChannel {
  private readonly deps: SessionStatusDeps;
  private readonly items = new Map<string, SessionStatusItem>();
  private readonly notified = new Set<string>();
  private controller: AbortController | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private generation = 0;
  private attempt = 0;
  private running = false;

  constructor(deps: SessionStatusDeps) {
    this.deps = deps;
  }

  /** 账号绑定：同一账号重复调用幂等；切换账号先停旧连接再开新连接。 */
  start(): void {
    this.stop();
    this.running = true;
    void this.connect(++this.generation);
  }

  stop(): void {
    this.running = false;
    this.generation += 1;
    this.controller?.abort();
    this.controller = null;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.attempt = 0;
    this.items.clear();
    this.notified.clear();
  }

  private async connect(generation: number): Promise<void> {
    if (!this.running || generation !== this.generation) return;
    const controller = new AbortController();
    this.controller = controller;
    let response: Response;
    try {
      response = await this.deps.request("/v1/chat/sessions/stream", {
        signal: controller.signal,
        headers: { accept: "text/event-stream" },
      });
    } catch {
      this.schedule(generation);
      return;
    }
    if (!this.running || generation !== this.generation) return;
    if (!response.ok || response.body === null) {
      this.schedule(generation);
      return;
    }
    try {
      await this.consume(response.body, generation);
    } catch {
      // 流异常终止：与正常 EOF 同一重连路径（显式 stop 由 generation 门静默）。
    }
    this.schedule(generation);
  }

  private async consume(body: ReadableStream<Uint8Array>, generation: number): Promise<void> {
    const parser = createParser({
      onEvent: (message) => {
        if (!this.running || generation !== this.generation) return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(message.data);
        } catch {
          return;
        }
        const event = projectSessionStatusEvent(parsed);
        if (event === null) return;
        if (this.accept(event)) this.deps.emit(event);
      },
    });
    const reader = body.getReader();
    const decoder = new TextDecoder("utf-8");
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parser.feed(decoder.decode(value, { stream: true }));
    }
    parser.feed(decoder.decode());
  }

  /** 合并成功返回 true；重复修订/未知标题事件返回 false（不透传 renderer）。 */
  private accept(event: SessionStatusEvent): boolean {
    if (event.type === "sessions_snapshot") {
      const current = new Map(event.sessions.map((item) => [item.session_id, item]));
      for (const item of event.sessions) {
        const previous = this.items.get(item.session_id);
        if (previous !== undefined) this.maybeNotify(previous, item);
      }
      this.items.clear();
      for (const [sessionId, item] of current) this.items.set(sessionId, item);
      this.attempt = 0;
      return true;
    }
    if (event.type === "session_status") {
      const previous = this.items.get(event.session.session_id);
      if (previous !== undefined
        && event.session.status_revision <= previous.status_revision) return false;
      if (previous !== undefined) this.maybeNotify(previous, event.session);
      this.items.set(event.session.session_id, event.session);
      return true;
    }
    const previous = this.items.get(event.session_id);
    if (previous !== undefined && event.status_revision <= previous.status_revision) return false;
    if (event.type === "session_title_changed") {
      if (previous === undefined) return false;
      this.items.set(event.session_id, {
        ...previous,
        title: event.title,
        status_revision: event.status_revision,
        updated_at: event.updated_at,
      });
      return true;
    }
    this.items.delete(event.session_id);
    return true;
  }

  private maybeNotify(previous: SessionStatusItem, current: SessionStatusItem): void {
    const replyId = current.unread_position;
    if (replyId === null || replyId === previous.unread_position) return;
    const key = `${current.session_id}\u001f${replyId}`;
    if (this.notified.has(key)) return;
    this.notified.add(key);
    if (this.deps.activeSessionId() === current.session_id) return;
    this.deps.notify({
      session_id: current.session_id,
      agent_id: current.agent_id,
      title: current.title,
      terminal: current.last_terminal_state ?? "completed",
    });
  }

  private schedule(generation: number): void {
    if (!this.running || generation !== this.generation) return;
    const delays = this.deps.delaysMs ?? RECONNECT_DELAYS_MS;
    const delay = delays[Math.min(this.attempt, delays.length - 1)];
    this.attempt += 1;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.connect(generation);
    }, delay);
  }
}