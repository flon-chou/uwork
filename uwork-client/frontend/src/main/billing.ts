/**
 * 个人计费面 IPC（阶段 5 T-d03；§5.9 个人计费面端点）：renderer → preload → main → 云端。
 * 形制沿 org.ts（P-R3 直连 serverOrigin，不经内核；Bearer 经主进程统一续期）。
 * 渲染层零 electron 导入（GUARDRAIL-14）；IPC 返回体不含凭据。
 */

import { ipcMain } from "electron";
import { activeAccountId, anonJsonDirect, authedJsonDirect } from "./auth";

interface IpcResult {
  status: number;
  body: Record<string, unknown>;
}

export function registerBillingIpc(): void {
  // 余额＋有效批次摘要（US-CLI-43/44 余额卡数据源；GET /api/v1/me/balance 只读）
  ipcMain.handle("billing:balance", async (): Promise<IpcResult> => {
    if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
    return authedJsonDirect("/v1/me/balance");
  });

  // 公开定价（T-d05；GET /api/v1/pricing 免登录只读，含 upcoming 公告半边；三处展示同源）
  ipcMain.handle("billing:pricing", async (): Promise<IpcResult> =>
    anonJsonDirect("/v1/pricing"),
  );
}
