/**
 * 个人偏好 IPC 面：renderer → preload → main → 内核本地 /v1/personal-preference。
 *
 * 票据绑定活跃账号；无活跃账号 401、内核不可达 503，其余状态与返回体原样透传。
 * 主进程不缓存正文，账号切换后每次调用都按当前账号签票。
 */

import { ipcMain } from "electron";
import { activeAccountId, supervisor } from "./auth";

interface IpcResult {
  status: number;
  body: Record<string, unknown>;
}

interface PersonalPreferenceSavePayload {
  enabled: boolean;
  content: string;
}

/** 内核本地产品端点调用（票据通道；活跃账号运行时就位后可用）。 */
async function kernelPersonalPreferenceJson(
  path: string,
  init: { method: "GET" | "PUT"; body?: unknown },
): Promise<IpcResult> {
  const accountId = activeAccountId();
  if (accountId === null) return { status: 401, body: { detail: "未登录" } };
  let response: Response;
  try {
    response = await supervisor.request(path, {
      method: init.method,
      headers: {
        "content-type": "application/json",
        "x-uwork-kernel-ticket": supervisor.ticket(accountId),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    return { status: 503, body: { detail: "内核未启动或不可达" } };
  }
  let text: string;
  try {
    text = await response.text();
  } catch {
    return { status: 503, body: { detail: "内核未启动或不可达" } };
  }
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

function saveBodyOf(payload: unknown): Record<string, unknown> {
  if (typeof payload !== "object" || payload === null) return {};
  const input = payload as Record<string, unknown>;
  return { enabled: input.enabled, content: input.content };
}

export function registerPersonalPreferenceIpc(): void {
  ipcMain.handle("personalPreference:get", () =>
    kernelPersonalPreferenceJson("/v1/personal-preference", { method: "GET" }),
  );

  ipcMain.handle("personalPreference:save", (_e, payload: PersonalPreferenceSavePayload) =>
    kernelPersonalPreferenceJson("/v1/personal-preference", {
      method: "PUT",
      body: saveBodyOf(payload),
    }),
  );
}
