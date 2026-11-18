/** 认证 IPC 面：renderer → preload → main → 内核 /v1/**（控制面单通道，架构 §2）。
 *
 * refresh 会话凭证只存进程内存（safeStorage 可用性检测就绪；持久化载体须
 * 先在软件设计 §1.3 登记文件位，阶段 2 账号面处理）——重启需重新登录。
 */

import { ipcMain, safeStorage } from "electron";
import { KernelSupervisor } from "./kernel";
import { dataRoot } from "./paths";

const supervisor = new KernelSupervisor();
let started: Promise<number> | null = null;

interface AuthSession {
  account_id: string;
  email: string;
  refresh_token: string;
}

const sessions = new Map<string, AuthSession>();

function ensureKernel(): Promise<number> {
  started ??= supervisor.start();
  return started;
}

async function kernelJson(path: string, body?: unknown): Promise<{
  status: number;
  body: Record<string, unknown>;
}> {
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

function rememberSession(body: Record<string, unknown>): void {
  const accountId = body.account_id;
  const refresh = body.refresh_token;
  if (typeof accountId === "string" && typeof refresh === "string") {
    sessions.set(accountId, {
      account_id: accountId,
      email: typeof body.email === "string" ? body.email : accountId,
      refresh_token: refresh,
    });
    if (safeStorage.isEncryptionAvailable()) {
      // safeStorage（OS 钥匙串）加密验证就绪；密文持久化载体待阶段 2 登记文件位
      void safeStorage.encryptString(refresh);
    }
  }
}

export function registerAuthIpc(): void {
  ipcMain.handle("auth:getAuthConfig", async () => kernelJson("/v1/public/auth-config"));

  ipcMain.handle("auth:requestCode", async (_e, email: string) =>
    kernelJson("/v1/auth/register/email/request-code", { email })
  );

  ipcMain.handle("auth:register", async (_e, payload: Record<string, string>) => {
    const result = await kernelJson("/v1/auth/register/email", payload);
    if (result.status === 200) rememberSession(result.body);
    return result;
  });

  ipcMain.handle("auth:login", async (_e, payload: Record<string, string>) => {
    const result = await kernelJson("/v1/auth/login/email", payload);
    if (result.status === 200) rememberSession(result.body);
    return result;
  });

  ipcMain.handle("auth:reset", async (_e, email: string) =>
    kernelJson("/v1/auth/password/reset", { email })
  );

  ipcMain.handle("auth:resetConfirm", async (_e, payload: Record<string, string>) =>
    kernelJson("/v1/auth/password/reset/confirm", payload)
  );

  ipcMain.handle("app:dataRoot", () => dataRoot());
}

export { supervisor };
