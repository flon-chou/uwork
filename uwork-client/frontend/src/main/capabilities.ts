/**
 * 能力市场消费面 IPC（T-b03；US-CLI-35/36 UI；§3.17 云端直用＋§3.18 内核安装）。
 * renderer → preload → main：市场列表经 authedJsonDirect 直连云端（P-R3 口径），
 * 安装编排＝主进程流式下载制品入数据根 cache/browser-downloads/（§1.4）→
 * 内核 POST /v1/capabilities/install（三防校验与阶段机在内核，§3.3）；
 * 本地清单/卸载经内核票据端点。渲染层零 electron 导入（GUARDRAIL-14）。
 *
 * D10a：能力资产图标经主进程取数（GET /api/v1/capability-icons/{key} 需登录态，
 * 渲染层无令牌）→ 私有内存缓存的数据 URL；失败/未授权回退 null，由渲染层回退类型默认。
 */

import { createWriteStream, mkdirSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ipcMain } from "electron";
import { activeAccountId, authedJsonDirect, currentBearerToken, kernelTicketJson } from "./auth";
import { dataRoot } from "./paths";
import { projectReference } from "./chat-monitor-projection";

interface IpcResult {
  status: number;
  body: Record<string, unknown>;
}

/** 图标资产读取面上限（与服务端 512KB 一致；超限按失败回退）。 */
const ICON_MAX_BYTES = 512 * 1024;
/** 允许的图标类型（与服务端 png/jpg/svg 一致；SVG 活动内容已在写入面拒）。 */
const ICON_CONTENT_TYPES = new Set(["image/png", "image/jpeg", "image/svg+xml"]);
/** 私有缓存条目上限（进程内存；按账号隔离，不落盘）。 */
const ICON_CACHE_LIMIT = 64;
/** 图标键白名单字符集（服务端键＝icon-<短号>，品牌键＝skillhub/modelscope）。 */
const ICON_KEY_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** 私有图标缓存：账号＋键 → 数据 URL（进程内；账号切换互不串用）。 */
const iconCache = new Map<string, string>();

function serverOrigin(): string {
  return process.env.UWORK_SERVER_URL ?? "http://127.0.0.1:8080";
}

function cacheIcon(cacheKey: string, dataUrl: string): void {
  if (iconCache.size >= ICON_CACHE_LIMIT) {
    const oldest = iconCache.keys().next().value;
    if (oldest !== undefined) iconCache.delete(oldest);
  }
  iconCache.set(cacheKey, dataUrl);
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

  // 本机能力引用目录（§3.19）：只读安装/启用/策略/凭证可用性；不触发启停或 MCP 业务调用
  ipcMain.handle("capabilities:references", async (_e, input: unknown): Promise<IpcResult> => {
    if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
    const source = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
    const ownerType = source.owner_type;
    const ownerId = source.owner_id;
    if ((ownerType !== "draft" && ownerType !== "session") || typeof ownerId !== "string" || ownerId === "") {
      return { status: 422, body: { detail: "owner 参数非法" } };
    }
    const query = new URLSearchParams({ owner_type: ownerType, owner_id: ownerId });
    if (typeof source.space_id === "string" && source.space_id !== "") query.set("space_id", source.space_id);
    const result = await kernelTicketJson(`/v1/capabilities/references?${query}`);
    if (result.status !== 200) return { status: result.status, body: { detail: "能力目录读取失败" } };
    const rows = Array.isArray(result.body.capabilities) ? result.body.capabilities : [];
    return {
      status: 200,
      body: { capabilities: rows.map(projectReference).filter((item) => item !== null) },
    };
  });

  // C7：已安装详情（内核读本地安装目录；内容/凭证键态/组件，零凭证值）
  ipcMain.handle(
    "capabilities:detail",
    async (_e, capabilityId: string): Promise<IpcResult> => {
      if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
      return kernelTicketJson(
        `/v1/capabilities/${encodeURIComponent(capabilityId)}/detail`,
      );
    },
  );

  // T1-6：市场版本入口内容（§3.17 C2 消费面公开端点；内容为制品公开材料，零凭证值）
  ipcMain.handle(
    "capabilities:versionContent",
    async (_e, capabilityId: string, version: string): Promise<IpcResult> => {
      if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
      return authedJsonDirect(
        `/v1/capabilities/${encodeURIComponent(capabilityId)}` +
          `/versions/${encodeURIComponent(version)}/content`,
      );
    },
  );

  // 能力资产图标（D10a）：登录态读云端图标资产 → 数据 URL；失败回退 null（渲染层回退类型默认）
  ipcMain.handle("capabilities:iconDataUrl", async (_e, iconKey: string): Promise<string | null> => {
    const accountId = activeAccountId();
    if (accountId === null) return null;
    if (typeof iconKey !== "string" || !ICON_KEY_PATTERN.test(iconKey)) return null;
    const cacheKey = `${accountId}:${iconKey}`;
    const cached = iconCache.get(cacheKey);
    if (cached !== undefined) return cached;
    const token = await currentBearerToken();
    if (token === null) return null;
    try {
      const response = await fetch(
        `${serverOrigin()}/api/v1/capability-icons/${encodeURIComponent(iconKey)}`,
        { headers: { authorization: `Bearer ${token}` } });
      if (!response.ok) return null;
      const contentType = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
      if (!ICON_CONTENT_TYPES.has(contentType)) return null;
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.byteLength === 0 || bytes.byteLength > ICON_MAX_BYTES) return null;
      const dataUrl = `data:${contentType};base64,${bytes.toString("base64")}`;
      cacheIcon(cacheKey, dataUrl);
      return dataUrl;
    } catch {
      return null;  // 取图失败不抛：渲染层回退类型默认图标
    }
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
