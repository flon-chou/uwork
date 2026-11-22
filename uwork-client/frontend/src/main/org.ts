/**
 * 组织数据 IPC 面（阶段 4 T13；P-10）：renderer → preload → main → 云端组织端点。
 * 与登录链同通道（supervisor 控制面单通道）；Bearer 经主进程统一续期（authedJson）。
 * 渲染层零 electron 导入（GUARDRAIL-14）；IPC 返回体不含凭据。
 */

import { ipcMain } from "electron";
import { activeAccountId, authedJson } from "./auth";

interface IpcResult {
  status: number;
  body: Record<string, unknown>;
}

export function registerOrgIpc(): void {
  // 归属与角色＋授权模型集摘要＋本人额度行（Q-1 /me/organization）
  ipcMain.handle("org:me", async (): Promise<IpcResult> => {
    if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
    return authedJson("/v1/me/organization");
  });

  // 组织详情（席位三数）
  ipcMain.handle("org:detail", async (_e, orgId: string): Promise<IpcResult> =>
    authedJson(`/v1/organizations/${encodeURIComponent(orgId)}`),
  );

  // 空间目录（增量同步 since 可选；archived/deleted 墓碑随行下发）
  ipcMain.handle(
    "org:spaces",
    async (_e, orgId: string, since?: string): Promise<IpcResult> => {
      const suffix = since ? `?since=${encodeURIComponent(since)}` : "";
      return authedJson(`/v1/organizations/${encodeURIComponent(orgId)}/spaces${suffix}`);
    },
  );

  // 创建空间（owner/admin）
  ipcMain.handle(
    "org:createSpace",
    async (_e, orgId: string, name: string): Promise<IpcResult> =>
      authedJson(`/v1/organizations/${encodeURIComponent(orgId)}/spaces`, {
        method: "POST",
        body: { name },
      }),
  );

  // 自助退出（owner 拒——服务端 ORG_OWNER_TRANSFER_REQUIRED）
  ipcMain.handle("org:leave", async (_e, orgId: string): Promise<IpcResult> =>
    authedJson(`/v1/organizations/${encodeURIComponent(orgId)}/leave`, { method: "POST", body: {} }),
  );
}
