/**
 * 能力市场消费面 IPC（T-b03；US-CLI-35/36 UI；§3.17 云端直用＋§3.18 内核安装）。
 * renderer → preload → main：市场列表经 authedJsonDirect 直连云端（P-R3 口径），
 * 安装编排＝主进程流式下载制品入数据根 cache/capability-downloads/（§1.4、§11.18.6）→
 * 内核 POST /v1/capabilities/install（三防校验与阶段机在内核，§3.3）；
 * 导入编排＝选择框＋传输暂存入 cache/import-staging/（零解析）→ 内核
 * import/preview 单源解析 → custom 端点（origin=custom、confirmed=true、method=import）；
 * 本地清单/卸载经内核票据端点。渲染层零 electron 导入（GUARDRAIL-14）。
 *
 * D10a：能力资产图标经主进程取数（GET /api/v1/capability-icons/{key} 需登录态，
 * 渲染层无令牌）→ 私有内存缓存的数据 URL；失败/未授权回退 null，由渲染层回退类型默认。
 */

import { copyFileSync, cpSync, createWriteStream, mkdirSync, statSync } from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { app, BrowserWindow, dialog, ipcMain } from "electron";
import { activeAccountId, authedJsonDirect, currentBearerToken, kernelTicketJson, supervisor } from "./auth";
import { capabilityDownloadsDir, dataRoot, importStagingDir } from "./paths";
import { reservePath, releasePath } from "./local-data";
import { deliverBackgroundEvent } from "./notifications";
import { projectReference } from "./chat-monitor-projection";
import { refreshManagedBinForAccount } from "./managed-bin";
import type { SlashCommand } from "../shared/chat-capabilities";
import { withTraceHeader } from "./trace";

interface IpcResult {
  status: number;
  body: Record<string, unknown>;
}

/** hooks 用户级 GET/PUT 票据通道（镜像 personal-preference；PUT 整份保存内核校验＋原子写）。 */
async function kernelHooksJson(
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

/** 命令目录安全投影白名单：仅 key/plugin/name/description/argument_hint/allowed_tools。 */
function projectCommand(value: unknown): SlashCommand | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const clean = (item: unknown, limit: number): string =>
    typeof item === "string" ? item.replace(/[\u0000-\u001f]/g, " ").slice(0, limit) : "";
  const key = clean(raw.key, 160);
  const plugin = clean(raw.plugin, 64);
  const name = clean(raw.name, 128);
  if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?:\S+$/.test(key) || plugin === "" || name === "") return null;
  const tools = Array.isArray(raw.allowed_tools)
    ? raw.allowed_tools.filter((item): item is string => typeof item === "string")
      .map((item) => item.replace(/[\u0000-\u001f]/g, " ").slice(0, 128)).slice(0, 32)
    : [];
  return {
    key, plugin, name,
    description: clean(raw.description, 200),
    argument_hint: clean(raw.argument_hint, 80),
    allowed_tools: tools,
  };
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

/**
 * 导入传输暂存（C1 解析单源归内核）：把用户选中的 zip/目录原样复制入
 * 数据根 cache/import-staging/，供内核预览与导入端点按 cache/ 白名单消费；
 * 主进程零解析零转换。源与模式不符、源目录包含数据根（复制会自我嵌套）、
 * 落点越出 cache/ 一律拒。
 */
export function stageIntoCache(
  source: string,
  mode: "zip" | "directory",
  root: string,
): string {
  const sourcePath = path.resolve(source);
  const rootPath = path.resolve(root);
  const info = statSync(sourcePath, { throwIfNoEntry: false });
  if (info === undefined) throw new Error("所选路径不存在或不可读，请重试");
  if (mode === "zip") {
    if (!info.isFile()) throw new Error("请选择 zip 文件");
    if (path.extname(sourcePath).toLowerCase() !== ".zip") {
      throw new Error("仅支持 zip 格式的能力包");
    }
  } else {
    if (!info.isDirectory()) throw new Error("请选择目录");
    const relative = path.relative(sourcePath, rootPath);
    if (relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))) {
      throw new Error("所选目录包含 UWork 数据目录，无法暂存；请另选目录");
    }
  }
  const cacheRoot = path.join(rootPath, "cache");
  const tokenDir = path.join(cacheRoot, "import-staging", randomBytes(6).toString("hex"));
  const staged = path.join(tokenDir, path.basename(sourcePath));
  const relative = path.relative(path.resolve(cacheRoot), staged);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("暂存落点越出数据根 cache/");
  }
  reservePath(tokenDir);
  try {
    mkdirSync(tokenDir, { recursive: true });
    if (mode === "zip") copyFileSync(sourcePath, staged);
    else cpSync(sourcePath, staged, { recursive: true });
  } catch (error) {
    releasePath(tokenDir);
    throw error;
  }
  return staged;
}

/** 短 ID 铸造字符集（与内核 `_new_capability_id` 同锚 `^[a-z2-7]{12}$`）。 */
const SHORT_ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
/** 凭证键名约束（§3.10；与内核/服务端生成面同锚）。 */
const CREDENTIAL_KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
/** 请求头名约束（RFC 7230 token；与内核 component_archive 提取面同锚）。 */
const HEADER_NAME_PATTERN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/;

/** 生成 12 字符短 ID（每字节取低 5 位，32 整除 256 无模偏）。 */
function newShortId(): string {
  return Array.from(randomBytes(12), (byte) => SHORT_ID_ALPHABET[byte & 31]).join("");
}

/** 请求头名→credential_key（§3.10 `^[A-Z][A-Z0-9_]{0,63}$`；与内核同锚）。 */
function credentialKeyOf(name: string): string {
  let key = name.toUpperCase().replace(/[^A-Z0-9_]/g, "_");
  if (!/^[A-Z]/.test(key)) key = `K_${key}`;
  return key.slice(0, 64);
}

interface ConnectorFormInput {
  display_name: string;
  mcp_type: "stdio" | "http";
  command: string;
  args: string[];
  url: string;
  env_keys: string[];
  header_keys: string[];
}

/** 连接器注册表单入参白名单校验（只认键名；凭证值与未知字段一律丢弃）。 */
function parseConnectorForm(input: unknown): ConnectorFormInput | string {
  const source = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  if (source.kind !== "connector") return "注册参数非法";
  const displayName = typeof source.display_name === "string" ? source.display_name.trim() : "";
  if (displayName === "" || [...displayName].length > 100) return "展示名称须为 1~100 字符";
  const mcpType = source.mcp_type;
  if (mcpType !== "stdio" && mcpType !== "http") return "MCP 类型须为 stdio 或 http";
  if (mcpType === "http") {
    const url = typeof source.url === "string" ? source.url.trim() : "";
    if (url === "" || url.length > 2048) return "请输入 http/https URL";
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return "URL 非法";
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "URL 须为 http/https";
    const envKeys = source.env_keys;
    if (envKeys !== undefined && (!Array.isArray(envKeys) || envKeys.length > 0)) {
      return "http 连接器不支持环境变量凭证键";
    }
    let headerKeys: string[] = [];
    if (source.header_keys !== undefined) {
      if (!Array.isArray(source.header_keys)
        || source.header_keys.some((item) => typeof item !== "string")) {
        return "请求头凭证键须为字符串数组";
      }
      headerKeys = (source.header_keys as string[])
        .map((item) => item.trim()).filter((item) => item !== "");
      if (headerKeys.length > 32) return "请求头凭证键过多";
      const seenNames = new Set<string>();
      const seenKeys = new Set<string>();
      for (const name of headerKeys) {
        if (!HEADER_NAME_PATTERN.test(name)) return `请求头名非法：${name}`;
        const normalized = name.toLowerCase(); // 请求头名大小写不敏感，重复会静默覆盖
        if (seenNames.has(normalized)) return `请求头名重复：${name}`;
        seenNames.add(normalized);
        const key = credentialKeyOf(name);
        if (seenKeys.has(key)) return `请求头凭证键冲突：${name}`;
        seenKeys.add(key);
      }
    }
    return {
      display_name: displayName, mcp_type: "http", command: "", args: [], url,
      env_keys: [], header_keys: headerKeys,
    };
  }
  const headerKeys = source.header_keys;
  if (headerKeys !== undefined && (!Array.isArray(headerKeys) || headerKeys.length > 0)) {
    return "stdio 连接器不支持请求头凭证键";
  }
  const command = typeof source.command === "string" ? source.command.trim() : "";
  if (command === "" || command.length > 512) return "请输入启动命令";
  let args: string[] = [];
  if (source.args !== undefined) {
    if (!Array.isArray(source.args) || source.args.some((item) => typeof item !== "string")) {
      return "参数须为字符串数组";
    }
    args = source.args as string[];
    if (args.length > 64 || args.some((item) => item.length > 1024)) return "参数过多或过长";
  }
  let envKeys: string[] = [];
  if (source.env_keys !== undefined) {
    if (!Array.isArray(source.env_keys) || source.env_keys.some((item) => typeof item !== "string")) {
      return "凭证键须为字符串数组";
    }
    envKeys = (source.env_keys as string[]).map((item) => item.trim()).filter((item) => item !== "");
    if (envKeys.length > 32) return "凭证键过多";
    const seen = new Set<string>();
    for (const key of envKeys) {
      if (!CREDENTIAL_KEY_PATTERN.test(key)) return `凭证键命名非法（须 ^[A-Z][A-Z0-9_]{0,63}$）：${key}`;
      if (seen.has(key)) return `凭证键重复：${key}`;
      seen.add(key);
    }
  }
  return {
    display_name: displayName, mcp_type: "stdio", command, args, url: "",
    env_keys: envKeys, header_keys: [],
  };
}

/** 自定义能力落盘统一调用（import/form 同源；confirmed 门禁不可绕）。 */
async function createCustomCapability(
  kind: "plugin" | "skill" | "connector",
  payload: Record<string, unknown>,
  method: "import" | "form",
  token: string,
): Promise<IpcResult> {
  return kernelTicketJson(
    "/v1/capabilities/custom",
    { kind, payload, origin: "custom", confirmed: true, method },
    { "x-uwork-cloud-token": token },
  );
}

export function registerCapabilitiesIpc(): void {
  // 市场列表（§3.17 GET /api/v1/capabilities?kind=；仅 published 能力与其版本）
  ipcMain.handle("capabilities:market", async (_e, kind: string): Promise<IpcResult> => {
    if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
    return authedJsonDirect(`/v1/capabilities?kind=${encodeURIComponent(kind)}&size=100`);
  });

  // 分类字典读面（§3.17 GET /api/v1/capability-categories?kind=；仅 published，零管理面字段）
  ipcMain.handle("capabilities:marketCategories", async (_e, kind: string): Promise<IpcResult> => {
    if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
    return authedJsonDirect(
      `/v1/capability-categories?kind=${encodeURIComponent(kind)}`);
  });

  // 本地安装清单（§3.18 GET /v1/capabilities；已装徽标数据源）
  ipcMain.handle("capabilities:installed", async (): Promise<IpcResult> => {
    if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
    return kernelTicketJson("/v1/capabilities");
  });

  // hooks 统一清单（§3.18/§3.20.8）：用户级＋插件双源，来源标注＋handler 明细＋skipped
  ipcMain.handle("capabilities:hooks", async (): Promise<IpcResult> => {
    if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
    return kernelTicketJson("/v1/capabilities/hooks");
  });

  // 用户级 hooks 读面（§3.18 GET /v1/capabilities/hooks/user）：配置＋state，缺失＝空态
  ipcMain.handle("capabilities:hooks-user", async (): Promise<IpcResult> => {
    if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
    return kernelHooksJson("/v1/capabilities/hooks/user", { method: "GET" });
  });

  // 用户级整份保存（§3.18 PUT /v1/capabilities/hooks/user）：内核校验＋原子写，失败透传错误码
  ipcMain.handle(
    "capabilities:hooks-user-save",
    async (_e, payload: unknown): Promise<IpcResult> => {
      if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
      const body = typeof payload === "object" && payload !== null ? payload : {};
      return kernelHooksJson("/v1/capabilities/hooks/user", { method: "PUT", body });
    },
  );

  // 插件 hooks 正文只读预览（§3.18 GET /v1/capabilities/{plugin_id}/hooks）
  ipcMain.handle(
    "capabilities:hooks-plugin-body",
    async (_e, pluginId: string): Promise<IpcResult> => {
      if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
      return kernelTicketJson(
        `/v1/capabilities/${encodeURIComponent(pluginId)}/hooks`,
      );
    },
  );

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
    const commands = Array.isArray(result.body.commands) ? result.body.commands : [];
    return {
      status: 200,
      body: {
        capabilities: rows.map(projectReference).filter((item) => item !== null),
        commands: commands.map(projectCommand).filter((item) => item !== null),
      },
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
        withTraceHeader({ headers: { authorization: `Bearer ${token}` } }));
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
      const response = await fetch(
        url,
        withTraceHeader({ headers: { authorization: `Bearer ${token}` } }),
      );
      if (!response.ok || response.body === null) {
        return { status: response.status, body: { detail: "制品下载失败，请稍后重试" } };
      }
      const accountId = activeAccountId();
      const downloads = capabilityDownloadsDir();
      mkdirSync(downloads, { recursive: true });
      const archivePath = path.join(downloads, `${item.capability_id}-${item.version}.zip`);
      reservePath(archivePath);
      try {
        await pipeline(
          Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
          createWriteStream(archivePath),
        );
        // H-2：平台签名随下载头透传，内核对制品 sha256 摘要验签（marketplace fail-closed）
        const signature = response.headers.get("x-uwork-signature");
        const result = await kernelTicketJson("/v1/capabilities/install", {
          capability_id: item.capability_id,
          version: item.version,
          archive_path: archivePath,
          archive_sha256: item.archive_sha256 ?? null,
          origin: "marketplace",
          scope: "device",
          signature: signature ?? null,
        });
        if (accountId !== null && activeAccountId() === accountId) {
          const ok = result.status >= 200 && result.status < 300;
          deliverBackgroundEvent(accountId, {
            type: "capability_update",
            key: `capability-op:${item.capability_id}:${item.version}:${ok ? "ok" : `fail-${result.status}`}`,
            title: ok ? "能力安装或更新完成" : "能力安装或更新失败",
            body: `${item.capability_id} ${item.version}`,
          });
          if (ok) await refreshManagedBinForAccount(accountId);
        }
        return result;
      } finally {
        releasePath(archivePath);
      }
    },
  );

  // 导入预览（§3.18 POST /v1/capabilities/import/preview）：主进程弹选择框→
  // 传输暂存入 cache/→内核解析单源出预览投影（零解析零转换，零制品正文）
  ipcMain.handle(
    "capabilities:importPreview",
    async (event, mode: unknown): Promise<IpcResult> => {
      if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
      if (mode !== "zip" && mode !== "directory") {
        return { status: 422, body: { detail: "导入选件模式非法" } };
      }
      const win = BrowserWindow.fromWebContents(event.sender);
      if (win === null) return { status: 409, body: { detail: "窗口不可用" } };
      const picked = await dialog.showOpenDialog(win, mode === "zip"
        ? {
            title: "选择能力包 zip",
            defaultPath: app.getPath("home"),
            properties: ["openFile"],
            filters: [{ name: "ZIP", extensions: ["zip"] }],
          }
        : {
            title: "选择能力目录",
            defaultPath: app.getPath("home"),
            properties: ["openDirectory"],
          });
      if (picked.canceled || picked.filePaths.length === 0) {
        return { status: 200, body: { canceled: true } };
      }
      let staged: string;
      try {
        staged = stageIntoCache(picked.filePaths[0] ?? "", mode, dataRoot());
      } catch (error) {
        return {
          status: 422,
          body: { detail: error instanceof Error ? error.message : "选件暂存失败，请重试" },
        };
      }
      const preview = await kernelTicketJson(
        "/v1/capabilities/import/preview", { archive_path: staged });
      if (preview.status !== 200) {
        releasePath(path.dirname(staged));
        return preview;
      }
      // archive_path 随预览回传：确认导入时原样作为 custom 端点载荷
      return { status: 200, body: { ...preview.body, archive_path: staged } };
    },
  );

  // 导入落盘（§3.18 POST /v1/capabilities/custom；origin=custom、confirmed=true、
  // method=import）：kind 取预览结果；落盘＝installed 不自动启用（启用走既有启停面）
  ipcMain.handle(
    "capabilities:import",
    async (_e, input: unknown): Promise<IpcResult> => {
      if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
      const token = await currentBearerToken();
      if (token === null) return { status: 401, body: { detail: "会话失效，请重新登录" } };
      const source = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
      const archivePath = source.archive_path;
      const kind = source.kind;
      if (typeof archivePath !== "string" || archivePath === ""
        || (kind !== "skill" && kind !== "connector" && kind !== "plugin")) {
        return { status: 422, body: { detail: "导入参数非法" } };
      }
      const resolvedArchive = path.resolve(archivePath);
      const stagingRoot = `${path.resolve(importStagingDir())}${path.sep}`;
      if (!resolvedArchive.startsWith(stagingRoot)) {
        return { status: 422, body: { detail: "导入暂存路径不在允许目录内" } };
      }
      const accountId = activeAccountId();
      const payload: Record<string, unknown> = { archive_path: archivePath };
      if (typeof source.display_name === "string" && source.display_name !== "") {
        payload.display_name = source.display_name;
      }
      try {
        const result = await createCustomCapability(kind, payload, "import", token);
        if (accountId !== null && activeAccountId() === accountId) {
          const ok = result.status >= 200 && result.status < 300;
          const capabilityId = typeof result.body.capability_id === "string"
            ? result.body.capability_id
            : path.basename(resolvedArchive);
          const version = typeof result.body.version === "string"
            ? result.body.version
            : "unknown";
          deliverBackgroundEvent(accountId, {
            type: "capability_update",
            key: `capability-op:${capabilityId}:${version}:${ok ? "ok" : `fail-${result.status}`}`,
            title: ok ? "能力导入完成" : "能力导入失败",
            body: `${capabilityId} ${version}`,
          });
          if (ok) await refreshManagedBinForAccount(accountId);
        }
        return result;
      } finally {
        releasePath(path.dirname(resolvedArchive));
      }
    },
  );

  // 连接器手动注册（§3.12.1/§3.18 custom form）：渲染层只提交展示字段与凭证键名；
  // 主进程生成短 ID 与 env_key_refs/headers_key_refs key_ref 映射（零凭证值），
  // connector.json 与 auth_type 推导由内核 _stage_form 单源生成
  ipcMain.handle(
    "capabilities:custom",
    async (_e, input: unknown): Promise<IpcResult> => {
      if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
      const token = await currentBearerToken();
      if (token === null) return { status: 401, body: { detail: "会话失效，请重新登录" } };
      const form = parseConnectorForm(input);
      if (typeof form === "string") return { status: 422, body: { detail: form } };
      const capabilityId = newShortId();
      const payload: Record<string, unknown> = {
        capability_id: capabilityId,
        display_name: form.display_name,
        mcp_type: form.mcp_type,
      };
      if (form.mcp_type === "stdio") {
        payload.command = form.command;
        if (form.args.length > 0) payload.args = form.args;
        if (form.env_keys.length > 0) {
          payload.env_key_refs = Object.fromEntries(
            form.env_keys.map((key) => [key, `uwork:connector:${capabilityId}:${key}`]),
          );
        }
      } else {
        payload.url = form.url;
        if (form.header_keys.length > 0) {
          payload.headers_key_refs = Object.fromEntries(
            form.header_keys.map((name) => [
              name, `uwork:connector:${capabilityId}:${credentialKeyOf(name)}`]),
          );
        }
      }
      return createCustomCapability("connector", payload, "form", token);
    },
  );

  // 启停（本机启停真源；当前空间 space_id 透传触发组织空间启用门）
  ipcMain.handle(
    "capabilities:setEnabled",
    async (_e, capabilityId: string, enabled: boolean, spaceId?: string | null): Promise<IpcResult> => {
      const accountId = activeAccountId();
      if (accountId === null) return { status: 401, body: { detail: "未登录" } };
      const token = await currentBearerToken();
      if (token === null) return { status: 401, body: { detail: "会话失效，请重新登录" } };
      const spaceQuery = typeof spaceId === "string" && spaceId !== ""
        ? `?space_id=${encodeURIComponent(spaceId)}`
        : "";
      const result = await kernelTicketJson(
        `/v1/capabilities/${encodeURIComponent(capabilityId)}/${enabled ? "enable" : "disable"}${spaceQuery}`,
        {},
        { "x-uwork-cloud-token": token },
      );
      if (result.status >= 200 && result.status < 300) {
        await refreshManagedBinForAccount(accountId);
      }
      return result;
    },
  );

  // 卸载（§3.18；界面二次确认在渲染层先行）
  ipcMain.handle(
    "capabilities:uninstall",
    async (_e, capabilityId: string): Promise<IpcResult> => {
      const accountId = activeAccountId();
      if (accountId === null) return { status: 401, body: { detail: "未登录" } };
      const result = await kernelTicketJson(
        `/v1/capabilities/${encodeURIComponent(capabilityId)}/uninstall`, {},
      );
      if (result.status >= 200 && result.status < 300) {
        await refreshManagedBinForAccount(accountId);
      }
      return result;
    },
  );

  // 孤儿组件清单（§3.9/§3.18）：device＋account 两域合并，逐项附 scope 供清理分组
  ipcMain.handle("capabilities:orphans", async (): Promise<IpcResult> => {
    if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
    const [device, account] = await Promise.all([
      kernelTicketJson("/v1/capabilities/orphans?scope=device"),
      kernelTicketJson("/v1/capabilities/orphans?scope=account"),
    ]);
    if (device.status !== 200 && account.status !== 200) {
      const failed = device.status !== 200 ? device : account;
      return { status: failed.status, body: { detail: "孤儿组件清单读取失败" } };
    }
    const withScope = (rows: unknown, scope: "device" | "account"): Record<string, unknown>[] =>
      (Array.isArray(rows) ? rows : []).flatMap((item) => (
        typeof item === "object" && item !== null && !Array.isArray(item)
          ? [{ ...(item as Record<string, unknown>), scope }]
          : []));
    return {
      status: 200,
      body: {
        orphans: [
          ...withScope(device.body.orphans, "device"),
          ...withScope(account.body.orphans, "account"),
        ],
      },
    };
  });

  // 孤儿清理（§3.9/§3.18：确认后按 scope 清理；执行前内核重扫非孤儿拒）
  ipcMain.handle("capabilities:cleanupOrphans", async (_e, input: unknown): Promise<IpcResult> => {
    if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
    const source = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
    const ids = Array.isArray(source.capability_ids)
      ? source.capability_ids.filter((item): item is string => typeof item === "string" && item !== "")
      : [];
    if (ids.length === 0) return { status: 422, body: { detail: "未选择孤儿组件" } };
    const scope = source.scope === "account" ? "account" : "device";
    return kernelTicketJson("/v1/capabilities/cleanup-orphans", {
      capability_ids: ids,
      confirmed: source.confirmed === true,
      scope,
    });
  });

  // 自定义能力回滚（§3.12.3/§3.18：以旧版内容产生新版本）
  ipcMain.handle(
    "capabilities:rollback",
    async (_e, capabilityId: string, version: string): Promise<IpcResult> => {
      const accountId = activeAccountId();
      if (accountId === null) return { status: 401, body: { detail: "未登录" } };
      if (typeof capabilityId !== "string" || capabilityId === ""
        || typeof version !== "string" || version === "") {
        return { status: 422, body: { detail: "回滚参数非法" } };
      }
      const result = await kernelTicketJson(
        `/v1/capabilities/${encodeURIComponent(capabilityId)}/rollback`,
        { version },
      );
      if (result.status >= 200 && result.status < 300) {
        await refreshManagedBinForAccount(accountId);
      }
      return result;
    },
  );
}
