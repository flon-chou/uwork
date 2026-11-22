/**
 * 会话工作台 IPC 面（阶段 5 T-a07；US-CLI-53）：renderer → preload → main →
 * 内核官方 SSE 流（/sessions/{id}/stream）＋产品打断端点（§8.13）。
 *
 * SSE 通道：主进程持流（票据鉴权），逐事件转发渲染层（chat:event）；
 * 打断成功后追加合成终态事件（kind=interrupted）——渲染层「已打断」终态行
 * 与按钮态据此驱动。渲染层零 electron 导入（GUARDRAIL-14）。
 */

import { ipcMain, BrowserWindow } from "electron";
import { activeAccountId, supervisor } from "./auth";

export interface ChatEventView {
  kind: string;
  payload?: Record<string, unknown>;
}

interface StreamState {
  controller: AbortController;
  windowId: number | null;
}

const openStreams = new Map<string, StreamState>();

function getWindow(id: number | null): BrowserWindow | null {
  if (id === null) return null;
  const win: BrowserWindow | null = BrowserWindow.fromId(id) ?? null;
  return win !== null && !win.isDestroyed() ? win : null;
}

async function kernelFetch(path: string, init?: RequestInit): Promise<Response> {
  const accountId = activeAccountId();
  if (accountId === null) throw new Error("未登录");
  return supervisor.request(path, {
    ...init,
    headers: {
      "content-type": "application/json",
      "x-uwork-kernel-ticket": supervisor.ticket(accountId),
      ...(init?.headers ?? {}),
    },
  });
}

/** 打开官方 SSE 流并转发（同会话重复打开＝先关旧流再开新流）。 */
async function openStream(
  win: BrowserWindow,
  sessionKey: string,
  sessionId: string,
  agentId: string,
): Promise<void> {
  closeStream(sessionKey);
  const controller = new AbortController();
  openStreams.set(sessionKey, { controller, windowId: win.id });
  try {
    const response = await kernelFetch(
      `/sessions/${encodeURIComponent(sessionId)}/stream?agent_id=${encodeURIComponent(agentId)}`,
      { signal: controller.signal },
    );
    if (response.body === null) return;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index = buffer.indexOf("\n");
      while (index >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        index = buffer.indexOf("\n");
        if (!line.startsWith("data:")) continue;
        const text = line.slice(5).trim();
        if (!text || text === "[DONE]") continue;
        try {
          win.webContents.send("chat:event", {
            sessionKey,
            event: JSON.parse(text),
          });
        } catch {
          // 非 JSON 事件体原样透传
          win.webContents.send("chat:event", { sessionKey, event: { kind: text } });
        }
      }
    }
  } catch {
    // 流被关闭（打断/切页）：静默结束
  } finally {
    if (openStreams.get(sessionKey)?.controller === controller) {
      openStreams.delete(sessionKey);
    }
  }
}

function closeStream(sessionKey: string): void {
  const state = openStreams.get(sessionKey);
  if (state !== undefined) {
    state.controller.abort();
    openStreams.delete(sessionKey);
  }
}

export function registerChatIpc(resolveWindow: () => BrowserWindow | null): void {
  // 打开/关闭 SSE 通道
  ipcMain.handle(
    "chat:open",
    async (_e, sessionId: string, agentId: string): Promise<{ ok: boolean }> => {
      const win = resolveWindow();
      if (win === null) return { ok: false };
      await openStream(win, sessionId, sessionId, agentId);
      return { ok: true };
    },
  );
  ipcMain.handle("chat:close", (_e, sessionId: string) => {
    closeStream(sessionId);
    return { ok: true };
  });

  // 发送一轮（官方 /chat/；返回受理态）
  ipcMain.handle(
    "chat:send",
    async (
      _e,
      sessionId: string,
      agentId: string,
      text: string,
    ): Promise<{ status: number; body: Record<string, unknown> }> => {
      const response = await kernelFetch("/chat/", {
        method: "POST",
        body: JSON.stringify({
          agent_id: agentId,
          session_id: sessionId,
          input: { name: "user", role: "user", content: [{ type: "text", text }] },
        }),
      });
      const raw = await response.text();
      let body: Record<string, unknown> = {};
      if (raw) {
        try {
          body = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          body = { detail: raw };
        }
      }
      return { status: response.status, body };
    },
  );

  // 打断当前轮（§8.13：透传官方停止端点＋interrupted 收尾）
  ipcMain.handle(
    "chat:interrupt",
    async (
      _e,
      sessionId: string,
      agentId: string,
    ): Promise<{ status: number; body: Record<string, unknown> }> => {
      const response = await kernelFetch(
        `/v1/chat/${encodeURIComponent(sessionId)}/interrupt`,
        { method: "POST", body: JSON.stringify({ agent_id: agentId }) },
      );
      const raw = await response.text();
      let body: Record<string, unknown> = {};
      if (raw) {
        try {
          body = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          body = { detail: raw };
        }
      }
      // SSE「已打断」终态行：打断受理即合成终态事件（竞态由 reply_id 幂等兜底）
      if (response.status === 200) {
        const win = resolveWindow();
        win?.webContents.send("chat:event", {
          sessionKey: sessionId,
          event: {
            kind: "uwork.interrupted",
            payload: { session_id: sessionId, settled: body.settled === true },
          },
        });
      }
      return { status: response.status, body };
    },
  );
}
