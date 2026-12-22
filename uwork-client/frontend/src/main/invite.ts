/**
 * 邀请链主进程（阶段 4 T13；整改 T11/T13；P-7/US-CLI-04）：uwork:// 自定义协议注册＋
 * 落地页唤起参数透传（唤起参数仅 token、不携任何凭证）；一步建号（registerInvited）与
 * 已登录接受（accept）经主进程直连云端（P-R3 不经内核，见 auth.directJson）；
 * 无客户端环境降级为下载引导由服务端落地页承载（T04）。
 */

import { app, ipcMain } from "electron";
import type { BrowserWindow } from "electron";
import { anonJsonDirect, authedJsonDirect } from "./auth";
import { mainLog } from "./logging";

interface IpcResult {
  status: number;
  body: Record<string, unknown>;
}

/** 从唤起 URL 提取 token（仅 uwork://invite?token=…；其余参数忽略——不携凭证）。 */
export function tokenFromInviteUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "uwork:" || parsed.host !== "invite") {
      return null;
    }
    const token = parsed.searchParams.get("token");
    return token && token.length > 0 ? token : null;
  } catch {
    return null;
  }
}

/** 协议唤起→渲染层通知（登录页/组织页监听 invite:token 事件导航至设密/接受页）。 */
const inviteListeners = new Set<(token: string) => void>();

export function onInviteToken(listener: (token: string) => void): () => void {
  inviteListeners.add(listener);
  return () => inviteListeners.delete(listener);
}

function dispatchInviteToken(token: string): void {
  for (const listener of inviteListeners) {
    listener(token);
  }
}

// 冷启动缓冲（整改 T13/F-17）：macOS 协议冷启动 open-url 先于窗口就绪派发——token 先入
// 主进程缓冲，窗口就绪后补投；窗口加载完成与渲染层挂载间的竞态由 preload 缓冲兜底
// （preload/index.ts earlyTokens，订阅即补发）。
let pendingToken: string | null = null;
let windowGetter: (() => BrowserWindow | null) | null = null;

function sendInviteToken(token: string): void {
  dispatchInviteToken(token);
  const win = windowGetter?.() ?? null;
  if (win !== null && !win.isDestroyed()) {
    win.webContents.send("invite:token", token);
    return;
  }
  pendingToken = token; // 窗口未就绪：缓冲待补投
}

/** 主窗口就绪后接管唤起 token 补投（index.ts 在 loadURL 完成后调用）。 */
export function attachInviteWindow(getWin: () => BrowserWindow | null): void {
  windowGetter = getWin;
  if (pendingToken === null) return;
  const token = pendingToken;
  pendingToken = null;
  sendInviteToken(token);
}

/**
 * uwork:// 协议与实例间唤起监听（整改 T13/F-17）：必须先于 app.whenReady() 注册——
 * macOS 冷启动 open-url 在 ready 之前派发，晚注册即丢 token。
 */
export function registerInviteProtocol(): void {
  if (process.defaultApp) {
    app.setAsDefaultProtocolClient("uwork", process.execPath, [process.argv[1] ?? "."]);
  } else {
    app.setAsDefaultProtocolClient("uwork");
  }
  app.on("open-url", (event, url) => {
    event.preventDefault();
    const token = tokenFromInviteUrl(url);
    mainLog("INFO", "main", "invite.protocol_open", {
      source: "open-url",
      has_token: token !== null,
    });
    if (token !== null) {
      sendInviteToken(token);
    }
  });
  // Windows/Linux：第二实例命令行携带唤起 URL
  app.on("second-instance", (_e, argv) => {
    let hasToken = false;
    for (const arg of argv) {
      const token = tokenFromInviteUrl(arg);
      if (token !== null) {
        hasToken = true;
        sendInviteToken(token);
        break;
      }
    }
    if (argv.some((arg) => arg.startsWith("uwork:"))) {
      mainLog("INFO", "main", "invite.protocol_open", {
        source: "second-instance",
        has_token: hasToken,
      });
    }
  });
}

export function registerInviteIpc(): void {
  // 一步建号（未注册被邀者；免验证码、不受开放注册开关限制——§7.4.2）
  // 会话令牌只落主进程会话链（与注册同型；IPC 返回体剥凭据）
  ipcMain.handle(
    "invite:registerInvited",
    async (_e, payload: { token: string; password: string }): Promise<IpcResult> =>
      // 一步建号无会话态：匿名直连（P-R3 不经内核，路径由 directJson 映射 /api/v1/**）
      anonJsonDirect("/v1/auth/register/invited", {
        body: { token: payload.token, password: payload.password },
      }),
  );

  // 已登录接受（邮箱不一致 INVITATION_EMAIL_MISMATCH 由服务端判定）
  ipcMain.handle("invite:accept", async (_e, token: string): Promise<IpcResult> =>
    authedJsonDirect(`/v1/invitations/${encodeURIComponent(token)}/accept`, {
      method: "POST",
      body: {},
    }),
  );
}
