/**
 * 邀请链主进程（阶段 4 T13；P-7/US-CLI-04）：uwork:// 自定义协议注册＋落地页唤起参数透传
 * （唤起参数仅 token、不携任何凭证）；一步建号（registerInvited）与已登录接受（accept）
 * 与登录链同通道；无客户端环境降级为下载引导由服务端落地页承载（T04）。
 */

import { app, ipcMain } from "electron";
import type { BrowserWindow } from "electron";
import { KernelSupervisor } from "./kernel";

const supervisor = new KernelSupervisor();
let started: Promise<number> | null = null;

async function ensureKernel(): Promise<number> {
  started ??= supervisor.start(null); // 引导运行时（一步建号前无账号态）
  return started;
}

interface IpcResult {
  status: number;
  body: Record<string, unknown>;
}

async function kernelJson(path: string, body?: unknown): Promise<IpcResult> {
  await ensureKernel();
  const response = await supervisor.request(path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed: Record<string, unknown> = {};
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = { detail: text };
    }
  }
  return { status: response.status, body: parsed };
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

/** 注册 uwork:// 协议与实例间唤起（落地页唤起第二实例→首实例接收 token）。 */
export function registerInviteProtocol(getMainWindow: () => BrowserWindow | null): void {
  if (process.defaultApp) {
    app.setAsDefaultProtocolClient("uwork", process.execPath, [process.argv[1] ?? "."]);
  } else {
    app.setAsDefaultProtocolClient("uwork");
  }
  app.on("open-url", (event, url) => {
    event.preventDefault();
    const token = tokenFromInviteUrl(url);
    if (token !== null) {
      dispatchInviteToken(token);
      const win = getMainWindow();
      if (win !== null && !win.isDestroyed()) {
        win.webContents.send("invite:token", token);
      }
    }
  });
  // Windows/Linux：第二实例命令行携带唤起 URL
  app.on("second-instance", (_e, argv) => {
    for (const arg of argv) {
      const token = tokenFromInviteUrl(arg);
      if (token !== null) {
        dispatchInviteToken(token);
        const win = getMainWindow();
        if (win !== null && !win.isDestroyed()) {
          win.webContents.send("invite:token", token);
        }
        break;
      }
    }
  });
  app.requestSingleInstanceLock();
}

export function registerInviteIpc(): void {
  // 一步建号（未注册被邀者；免验证码、不受开放注册开关限制——§7.4.2）
  // 会话令牌只落主进程会话链（与注册同型；IPC 返回体剥凭据）
  ipcMain.handle(
    "invite:registerInvited",
    async (_e, payload: { token: string; password: string }): Promise<IpcResult> =>
      kernelJson("/v1/auth/register/invited", {
        token: payload.token,
        password: payload.password,
      }),
  );

  // 已登录接受（邮箱不一致 INVITATION_EMAIL_MISMATCH 由服务端判定）
  ipcMain.handle("invite:accept", async (_e, token: string): Promise<IpcResult> => {
    const { authedJson } = await import("./auth");
    return authedJson(`/v1/invitations/${encodeURIComponent(token)}/accept`, { method: "POST", body: {} });
  });
}
