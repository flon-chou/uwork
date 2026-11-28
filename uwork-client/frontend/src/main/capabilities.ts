/**
 * 能力市场消费面 IPC（T-b03；US-CLI-35/36 UI；§3.17 云端直用＋§3.18 内核安装）。
 * renderer → preload → main：市场列表经 authedJsonDirect 直连云端（P-R3 口径），
 * 安装编排＝主进程流式下载制品入数据根 cache/browser-downloads/（§1.4）→
 * 内核 POST /v1/capabilities/install（三防校验与阶段机在内核，§3.3）；
 * 本地清单/卸载经内核票据端点。渲染层零 electron 导入（GUARDRAIL-14）。
 */

import { createWriteStream, mkdirSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ipcMain } from "electron";
import { activeAccountId, authedJsonDirect, currentBearerToken, kernelTicketJson } from "./auth";
import { dataRoot } from "./paths";

interface IpcResult {
  status: number;
  body: Record<string, unknown>;
}

function serverOrigin(): string {
  return process.env.UWORK_SERVER_URL ?? "http://127.0.0.1:8080";
}

export function registerCapabilitiesIpc(): void {
  // 市场列表（§3.17 GET /api/v1/capabilities?kind=；仅 published 能力与其版本）
  ipcMain.handle("capabilities:market", async (_e, kind: string): Promise<IpcResult> => {
    if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
    return authedJsonDirect(`/v1/capabilities?kind=${encodeURIComponent(kind)}&size=100`);
  });

  // 本地安装清单（§3.18 GET /v1/capabilities；已装徽标数据源）
  ipcMain.handle("capabilities:installed", async (): Promise<IpcResult> => {
    if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
    return kernelTicketJson("/v1/capabilities");
  });

  // 安装编排：下载制品（流式落 cache/）→ 内核安装端点（三防＋阶段机）
  ipcMain.handle(
    "capabilities:install",
    async (
      _e,
      item: { capability_id: string; version: string; archive_sha256?: string | null },
    ): Promise<IpcResult> => {
      if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
      const token = await currentBearerToken();
      if (token === null) return { status: 401, body: { detail: "会话失效，请重新登录" } };
      const url =
        `${serverOrigin()}/api/v1/capabilities/${encodeURIComponent(item.capability_id)}` +
        `/versions/${encodeURIComponent(item.version)}/archive`;
      const response = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
      if (!response.ok || response.body === null) {
        return { status: response.status, body: { detail: "制品下载失败，请稍后重试" } };
      }
      const downloads = path.join(dataRoot(), "cache", "browser-downloads");
      mkdirSync(downloads, { recursive: true });
      const archivePath = path.join(downloads, `${item.capability_id}-${item.version}.zip`);
      await pipeline(
        Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
        createWriteStream(archivePath),
      );
      // H-2：平台签名随下载头透传，内核对制品 sha256 摘要验签（marketplace fail-closed）
      const signature = response.headers.get("x-uwork-signature");
      return kernelTicketJson("/v1/capabilities/install", {
        capability_id: item.capability_id,
        version: item.version,
        archive_path: archivePath,
        archive_sha256: item.archive_sha256 ?? null,
        origin: "marketplace",
        scope: "device",
        signature: signature ?? null,
      });
    },
  );

  // 启停（云端偏好单源；请求同时携带登录令牌供内核回写偏好）
  ipcMain.handle(
    "capabilities:setEnabled",
    async (_e, capabilityId: string, enabled: boolean): Promise<IpcResult> => {
      if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
      const token = await currentBearerToken();
      if (token === null) return { status: 401, body: { detail: "会话失效，请重新登录" } };
      return kernelTicketJson(
        `/v1/capabilities/${encodeURIComponent(capabilityId)}/${enabled ? "enable" : "disable"}`,
        {},
        { "x-uwork-cloud-token": token },
      );
    },
  );

  // 卸载（§3.18；界面二次确认在渲染层先行）
  ipcMain.handle(
    "capabilities:uninstall",
    async (_e, capabilityId: string): Promise<IpcResult> => {
      if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
      return kernelTicketJson(
        `/v1/capabilities/${encodeURIComponent(capabilityId)}/uninstall`, {},
      );
    },
  );
}
