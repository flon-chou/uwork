/**
 * 组织数据 IPC 面（阶段 4 T13；整改 T11；P-10/P-R3）：renderer → preload → main → 云端组织端点。
 * 主进程直连 serverOrigin()（不经内核——内核代理白名单不含组织路径，运行时被票据中间件
 * 挡下 401/路由 404）；Bearer 经主进程统一续期（authedJsonDirect）。
 * 渲染层零 electron 导入（GUARDRAIL-14）；IPC 返回体不含凭据。
 */

import { ipcMain } from "electron";
import { activeAccountId, authedJsonDirect } from "./auth";

interface IpcResult {
  status: number;
  body: Record<string, unknown>;
}

export function registerOrgIpc(): void {
  // 归属与角色＋授权模型集摘要＋本人额度行（Q-1 /me/organization）
  ipcMain.handle("org:me", async (): Promise<IpcResult> => {
    if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
    return authedJsonDirect("/v1/me/organization");
  });

  // 组织详情（席位三数）
  ipcMain.handle("org:detail", async (_e, orgId: string): Promise<IpcResult> =>
    authedJsonDirect(`/v1/organizations/${encodeURIComponent(orgId)}`),
  );

  // 空间目录（增量同步 since 可选；archived/deleted 墓碑随行下发）
  ipcMain.handle(
    "org:spaces",
    async (_e, orgId: string, since?: string): Promise<IpcResult> => {
      const suffix = since ? `?since=${encodeURIComponent(since)}` : "";
      return authedJsonDirect(`/v1/organizations/${encodeURIComponent(orgId)}/spaces${suffix}`);
    },
  );

  // 创建空间（owner/admin）
  ipcMain.handle(
    "org:createSpace",
    async (_e, orgId: string, name: string): Promise<IpcResult> =>
      authedJsonDirect(`/v1/organizations/${encodeURIComponent(orgId)}/spaces`, {
        method: "POST",
        body: { name },
      }),
  );

  // 自助退出（owner 拒——服务端 ORG_OWNER_TRANSFER_REQUIRED）
  ipcMain.handle("org:leave", async (_e, orgId: string): Promise<IpcResult> =>
    authedJsonDirect(`/v1/organizations/${encodeURIComponent(orgId)}/leave`, { method: "POST", body: {} }),
  );
}
