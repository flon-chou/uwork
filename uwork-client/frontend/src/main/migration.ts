/**
 * 旧能力迁移 IPC（T-b09；US-CLI-48；§1.8）：经内核 §3.18 migration 端点；
 * 旧根只读在内核扫描面强制（范围红线负例在内核层）。
 */

import { ipcMain } from "electron";
import { activeAccountId, kernelTicketJson } from "./auth";

interface IpcResult {
  status: number;
  body: Record<string, unknown>;
}

export function registerMigrationIpc(): void {
  ipcMain.handle("migration:scan", async (): Promise<IpcResult> => {
    if (activeAccountId() === null) return {status: 401, body: {detail: "未登录"}};
    return kernelTicketJson("/v1/capabilities/migration/scan");
  });

  ipcMain.handle("migration:import", async (_e, ids: string[]): Promise<IpcResult> => {
    if (activeAccountId() === null) return {status: 401, body: {detail: "未登录"}};
    return kernelTicketJson("/v1/capabilities/migration/import", {ids});
  });
}
