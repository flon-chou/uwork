/**
 * 工作空间 IPC 面（阶段 5 T-a02；US-CLI-11/16）：renderer → preload → main →
 * 内核本地 /v1/spaces 端点（§8.13 登记；内核票据绑定活跃账号，§3.2 单运行时）。
 * 渲染层零 electron 导入（GUARDRAIL-14）；IPC 返回体不含凭据。
 */

import { ipcMain } from "electron";
import { activeAccountId, supervisor } from "./auth";

interface IpcResult {
  status: number;
  body: Record<string, unknown>;
}

/** 内核本地产品端点调用（票据通道；活跃账号运行时就位后可用）。 */
async function kernelSpaceJson(
  path: string,
  init?: { method?: string; body?: unknown },
): Promise<IpcResult> {
  const accountId = activeAccountId();
  if (accountId === null) return { status: 401, body: { detail: "未登录" } };
  const method =
    init?.body === undefined ? (init?.method ?? "GET") : (init?.method ?? "POST");
  let response: Response;
  try {
    response = await supervisor.request(path, {
      method,
      headers: {
        "content-type": "application/json",
        "x-uwork-kernel-ticket": supervisor.ticket(accountId),
      },
      body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    return { status: 503, body: { detail: "内核未启动或不可达" } };
  }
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

export function registerWorkspaceIpc(): void {
  // 空间列表（左侧两组数据面：kind 供「按会话/自定义空间」分组，§8.6）
  ipcMain.handle("workspace:list", () => kernelSpaceJson("/v1/spaces"));

  // 创建自定义空间（上限 20/活跃名唯一由内核校验，§8.2）
  ipcMain.handle("workspace:create", (_e, name: string) =>
    kernelSpaceJson("/v1/spaces", { method: "POST", body: { name } }),
  );

  // 重命名（含默认空间，§8.6 命名行）
  ipcMain.handle("workspace:rename", (_e, spaceId: string, name: string) =>
    kernelSpaceJson(`/v1/spaces/${encodeURIComponent(spaceId)}`, {
      method: "PATCH",
      body: { name },
    }),
  );

  // 默认空间转普通（§8.6 转换行）
  ipcMain.handle("workspace:convertDefault", (_e, spaceId: string) =>
    kernelSpaceJson(`/v1/spaces/${encodeURIComponent(spaceId)}`, {
      method: "PATCH",
      body: { convert_default: true },
    }),
  );

  // 归档（默认空间不可删只可归档，§8.6）
  ipcMain.handle("workspace:archive", (_e, spaceId: string) =>
    kernelSpaceJson(`/v1/spaces/${encodeURIComponent(spaceId)}`, {
      method: "PATCH",
      body: { archived: true },
    }),
  );
}
