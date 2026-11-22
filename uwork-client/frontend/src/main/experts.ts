/**
 * 专家域 IPC（T-b08；US-CLI-30/31/32 客户端半边；§4.9 端点直用）。
 * 市场列表经 authedJsonDirect 直连云端；安装/卸载/清单/版本探测经内核票据
 * 端点（§4.9 内核本地端点）。人设正文永不落渲染层（detail 只在内核内存）。
 */

import { ipcMain } from "electron";
import { activeAccountId, authedJsonDirect, kernelTicketJson } from "./auth";

interface IpcResult {
  status: number;
  body: Record<string, unknown>;
}

export function registerExpertsIpc(): void {
  // 专家市场列表（§4.9 GET /api/v1/experts；元数据分页）
  ipcMain.handle("experts:market", async (): Promise<IpcResult> => {
    if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
    return authedJsonDirect("/v1/experts?size=100");
  });

  // 本地安装清单（含授权三态——「缺授权」徽标数据源）
  ipcMain.handle("experts:installed", async (): Promise<IpcResult> => {
    if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
    return kernelTicketJson("/v1/experts");
  });

  // 安装（schema+绑定落库＋绑定补装＋授权三态；人设仅内存）
  ipcMain.handle("experts:install", async (_e, expertId: string): Promise<IpcResult> => {
    if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
    return kernelTicketJson(`/v1/experts/${encodeURIComponent(expertId)}/install`, {});
  });

  // 卸载（disabled 留 schema/绑定）与 purge（界面二次确认在渲染层）
  ipcMain.handle(
    "experts:uninstall",
    async (_e, expertId: string, purge: boolean): Promise<IpcResult> => {
      if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
      const suffix = purge ? "purge" : "uninstall";
      return kernelTicketJson(
        `/v1/experts/${encodeURIComponent(expertId)}/${suffix}`, {});
    },
  );

  // 版本探测（>60s 批量轻校验；变更提示「专家定义已更新」下一轮生效）
  ipcMain.handle(
    "experts:versionCheck",
    async (_e, pairs: {expert_id: string; definition_version: number}[]): Promise<IpcResult> => {
      if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
      return kernelTicketJson("/v1/experts/version-check", {pairs});
    },
  );
}
