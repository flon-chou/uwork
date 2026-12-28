/**
 * 附件 IPC 面（聊天窗口重设计 Task 9；设计 §13/§4）：
 * renderer → preload（限定区 drop/paste 短暂解析路径）→ main（realpath+lstat 归一、
 * 单次 grant、uwork-preview 协议、系统打开）→ 内核本地附件产品端点（Task 7 契约）。
 *
 * 安全不变量（§13）：
 * - 路径/real_path/nonce/file_identity 不出 main；renderer 只收 attachment_id 与安全元数据。
 * - nonce 由 main 生成高熵随机值，仅在单次操作内存中（issue→consume 后即弃），不落盘、不进 IPC 返回体。
 * - uwork-preview URL 只含 attachment_id+preview_session_id；协议处理器经内核 preview/resolve
 *   校验 grant/文件身份，预览会话关闭即撤销（main 侧 revoke，内核侧随 TTL/owner 清理失效）。
 * - preview_network 绑定父预览会话与规范化目标 URL；DNS 解析后拒绝 loopback/private/link-local，
 *   实际连接固定使用已校验 IP，重定向逐跳重验；单次抓取 ≤ 校准后上限（与内核
 *   attachment_tool.ATTACHMENT_OUTPUT_LIMIT_BYTES 同值语义，1 MiB，不开放配置面）。
 */

import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { copyFile, lstat, realpath } from "node:fs/promises";
import { lookup as dnsLookup } from "node:dns/promises";
import { hostname } from "node:os";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { Readable } from "node:stream";
import { app, BrowserWindow, clipboard, dialog, ipcMain, protocol, shell } from "electron";
import type { IpcMainInvokeEvent } from "electron";
import { activeAccountId, supervisor } from "./auth";
import { registerAttachmentResetter } from "./attachment-state";
import { mainLog } from "./logging";

interface IpcResult {
  status: number;
  body: Record<string, unknown>;
}

interface OwnerRef {
  owner_type: "draft" | "session";
  owner_id: string;
}

type WindowGetter = () => BrowserWindow | null;

/** 预览联网单次抓取上限：与内核校准常量对齐（1 MiB；read_attachment 同源语义）。 */
const PREVIEW_NETWORK_MAX_BYTES = 1024 * 1024;
const PREVIEW_NETWORK_MAX_REDIRECTS = 5;
// —— 内核本地产品端点通道（票据绑定活跃账号；与 workspace/auth 同形）——

async function kernelJson(
  kernelPath: string,
  init?: { method?: string; body?: unknown },
): Promise<IpcResult> {
  const accountId = activeAccountId();
  if (accountId === null) return { status: 401, body: { detail: "未登录" } };
  const method = init?.method ?? "GET";
  let response: Response;
  try {
    response = await supervisor.request(kernelPath, {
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

function detailCode(body: Record<string, unknown>): string | undefined {
  const detail = body.detail;
  if (typeof detail === "object" && detail !== null) {
    const code = (detail as Record<string, unknown>).code;
    if (typeof code === "string") return code;
  }
  if (typeof body.code === "string") return body.code;
  return undefined;
}

// —— 安全投影：attachment 行 → attachment_id + 安全元数据（owner 可选）——

function safeAttachment(raw: Record<string, unknown>): Record<string, unknown> | null {
  const attachmentId = raw.attachment_id;
  if (typeof attachmentId !== "string" || attachmentId.length === 0) return null;
  const ownerType = typeof raw.owner_type === "string" ? raw.owner_type : null;
  const ownerId = typeof raw.owner_id === "string" ? raw.owner_id : null;
  return {
    attachment_id: attachmentId,
    name: typeof raw.name === "string" ? raw.name : "",
    size: typeof raw.size === "number" ? raw.size : 0,
    mime: typeof raw.mime === "string" ? raw.mime : "",
    status: typeof raw.status === "string" ? raw.status : "",
    ...(ownerType !== null && ownerId !== null
      ? { owner: { owner_type: ownerType, owner_id: ownerId } }
      : {}),
  };
}

function safeAttachments(raw: unknown): Record<string, unknown>[] {
  const list = Array.isArray(raw) ? raw : [];
  return list
    .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
    .map((item) => safeAttachment(item))
    .filter((item): item is Record<string, unknown> => item !== null);
}

function attachmentBodyOf(res: IpcResult): IpcResult {
  if (res.status !== 200) return res;
  const raw = (res.body.attachment ?? res.body) as Record<string, unknown>;
  const safe = safeAttachment(raw);
  return safe === null ? res : { status: res.status, body: { attachment: safe } };
}

// —— owner 状态（会话切换先 clear 再设；切账号/退出 clear）——

let currentOwner: OwnerRef | null = null;
/** 草稿 owner（合成区工作持有者）：owner 清理只针对草稿。 */
let draftOwner: OwnerRef | null = null;

function resolveOwner(explicit?: Partial<OwnerRef>): OwnerRef | null {
  if (
    explicit &&
    (explicit.owner_type === "draft" || explicit.owner_type === "session") &&
    typeof explicit.owner_id === "string" &&
    explicit.owner_id.length > 0
  ) {
    return { owner_type: explicit.owner_type, owner_id: explicit.owner_id };
  }
  return currentOwner;
}

// —— 预览会话登记（main 侧授权面；关闭即 revoke）——

interface PreviewSession {
  attachmentId: string;
  /** preview_network 单次抓取缓存：hash(url) → 限上 body（内容经 uwork-preview 通道返回，不直连 renderer）。 */
  network: Map<string, { mime: string; bytes: Buffer }>;
}

const previewSessions = new Map<string, PreviewSession>();

function revokePreviewSession(previewSessionId: string): void {
  const session = previewSessions.get(previewSessionId);
  if (session === undefined) return;
  previewSessions.delete(previewSessionId);
  session.network.clear();
}

function revokeAllPreviewSessions(): void {
  for (const sid of [...previewSessions.keys()]) revokePreviewSession(sid);
}

// —— 变更广播（attachments.onChanged）——

let getWindow: WindowGetter = () => null;

function notifyChanged(registered: unknown[] = []): void {
  const win = getWindow();
  if (win !== null && !win.isDestroyed()) {
    // attachments＝本次新登记的安全元数据：渲染层据此加入选中附件（覆盖按钮与 drop/paste 两条入口）
    win.webContents.send("attachments:changed", { owner: currentOwner, attachments: registered });
  }
}

// —— 单次 grant：main 生成高熵 nonce（仅本次操作内存）→ issue → 原子 consume ——

interface GrantRequest {
  operation: "preview" | "system_open" | "preview_network" | "edit";
  preview_session_id?: string;
  target_url?: string;
}

interface GrantOutcome {
  ok: boolean;
  status: number;
  code?: string;
  body: Record<string, unknown>;
  /** 成功签发并消费的凭据（仅 main 内部复用：edit 内容通道读取/写回同一授权）。 */
  grantId?: string;
  nonce?: string;
}

async function runGrant(attachmentId: string, request: GrantRequest): Promise<GrantOutcome> {
  // 高熵 nonce：randomBytes 级，只在本函数作用域存活（issue→consume 后即弃）
  const nonce = randomBytes(32).toString("base64");
  const encoded = encodeURIComponent(attachmentId);
  const issued = await kernelJson(`/v1/chat/attachments/${encoded}/grants`, {
    method: "POST",
    body: {
      operation: request.operation,
      nonce,
      ...(request.preview_session_id === undefined ? {} : { preview_session_id: request.preview_session_id }),
      ...(request.target_url === undefined ? {} : { target_url: request.target_url }),
    },
  });
  if (issued.status !== 200) {
    return { ok: false, status: issued.status, code: detailCode(issued.body), body: issued.body };
  }
  const grantId = typeof issued.body.grant_id === "string" ? issued.body.grant_id : null;
  if (grantId === null) {
    return { ok: false, status: 502, code: "ATTACHMENT_GRANT_REPLAY", body: { detail: "grant 签发响应缺失 grant_id" } };
  }
  const consumed = await kernelJson(`/v1/chat/attachments/${encoded}/grants/consume`, {
    method: "POST",
    body: {
      grant_id: grantId,
      nonce,
      ...(request.target_url === undefined ? {} : { target_url: request.target_url }),
    },
  });
  if (consumed.status !== 200) {
    return { ok: false, status: consumed.status, code: detailCode(consumed.body), body: consumed.body };
  }
  return { ok: true, status: 200, body: consumed.body, grantId, nonce };
}

// —— 路径归一与登记（main realpath+lstat；目录/symlink→目录提示 directory_detected）——

/**
 * 稳定设备标识（登记载荷 device_id；进程内解析一次并缓存）：
 * 内核文件身份＝canonical path+device_id+inode+size/mtime_ns（设计 §4/§13.1），
 * device_id 由客户端提供、跨会话/重启不变——macOS 取 IOPlatformUUID，
 * Windows 取 MachineGuid，Linux 取 machine-id；全部不可得时兜底 hostname
 * （不承诺硬件级稳定，仅保证登记可进行）。只进内核登记载荷，不出 main。
 */
let stableDeviceIdPromise: Promise<string> | null = null;

function execFileText(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, (error, stdout) => (error !== null ? reject(error) : resolve(String(stdout))));
  });
}

async function readOrCreateStableDeviceId(): Promise<string> {
  if (process.platform === "darwin") {
    try {
      const out = await execFileText("ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"]);
      const matched = out.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/);
      if (matched !== null) return matched[1];
    } catch {
      // 落到通用兜底
    }
  } else if (process.platform === "win32") {
    try {
      const out = await execFileText("reg", [
        "query",
        "HKLM\\SOFTWARE\\Microsoft\\Cryptography",
        "/v",
        "MachineGuid",
      ]);
      const matched = out.match(/MachineGuid\s+REG_SZ\s+(\S+)/);
      if (matched !== null) return matched[1];
    } catch {
      // 落到通用兜底
    }
  } else {
    for (const file of ["/etc/machine-id", "/var/lib/dbus/machine-id"]) {
      try {
        const value = readFileSync(file, "utf8").trim();
        if (value.length > 0) return value;
      } catch {
        // 试下一个来源
      }
    }
  }
  return hostname();
}

function stableDeviceId(): Promise<string> {
  stableDeviceIdPromise ??= readOrCreateStableDeviceId().catch((error: unknown) => {
    stableDeviceIdPromise = null; // 失败不缓存负结果，下次登记重试解析
    throw error;
  });
  return stableDeviceIdPromise;
}

interface RegisterOutcome {
  attachment?: Record<string, unknown>;
  directory?: string;
  error?: IpcResult;
}

async function registerPath(owner: OwnerRef, rawPath: unknown): Promise<RegisterOutcome> {
  if (typeof rawPath !== "string" || rawPath.trim().length === 0) {
    return { error: { status: 422, body: { detail: "空路径不注册附件" } } };
  }
  let realPath: string;
  try {
    realPath = await realpath(rawPath);
  } catch {
    return { error: { status: 422, body: { detail: "文件不存在或不可读" } } };
  }
  let stat: Awaited<ReturnType<typeof lstat>>;
  try {
    stat = await lstat(realPath);
  } catch {
    return { error: { status: 422, body: { detail: "文件不存在或不可读" } } };
  }
  if (stat.isDirectory()) {
    // directory_detected：引导绑定空间（US-CLI-12），不逐文件拷贝
    return { directory: path.basename(realPath) };
  }
  // 内核 RegisterRequest 契约（Task 7/T20 归一）：path+device_id；real_path 不作为请求字段
  const registered = await kernelJson("/v1/chat/attachments", {
    method: "POST",
    body: {
      owner_type: owner.owner_type,
      owner_id: owner.owner_id,
      path: realPath,
      device_id: await stableDeviceId(),
    },
  });
  if (registered.status !== 200) {
    return { error: registered };
  }
  if (registered.body.directory_detected === true) {
    // 内核侧兜底：竞态目录（main 与内核 canonicalize 之间变化）以 200+directory_detected
    // 应答，按目录引导绑定空间（US-CLI-12）
    return { directory: path.basename(realPath) };
  }
  const raw = (registered.body.attachment ?? registered.body) as Record<string, unknown>;
  const safe = safeAttachment(raw);
  if (safe === null) return { error: { status: 502, body: { detail: "附件登记响应缺失 attachment_id" } } };
  return { attachment: safe };
}

async function addPathsBody(paths: unknown[]): Promise<IpcResult> {
  const owner = resolveOwner();
  if (owner === null) return { status: 409, body: { detail: "未设置附件 owner" } };
  const sanitized = paths.filter(
    (p): p is string => typeof p === "string" && p.trim().length > 0,
  );
  if (sanitized.length === 0) return { status: 422, body: { detail: "空路径不注册附件" } };
  const attachments: Record<string, unknown>[] = [];
  const directories: string[] = [];
  let lastError: IpcResult | null = null;
  for (const p of sanitized) {
    const outcome = await registerPath(owner, p);
    if (outcome.attachment !== undefined) attachments.push(outcome.attachment);
    else if (outcome.directory !== undefined) directories.push(outcome.directory);
    else lastError = outcome.error ?? null;
  }
  if (attachments.length > 0) notifyChanged(attachments);
  if (attachments.length === 0 && directories.length === 0 && lastError !== null) {
    return { status: lastError.status, body: { canceled: false, attachments, directories, ...lastError.body } };
  }
  return { status: 200, body: { canceled: false, attachments, directories } };
}

async function pickAttachments(event: IpcMainInvokeEvent): Promise<IpcResult> {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win === null) return { status: 409, body: { detail: "窗口不可用" } };
  const picked = await dialog.showOpenDialog(win, {
    title: "添加附件",
    defaultPath: app.getPath("home"),
    properties: ["openFile", "multiSelections"],
  });
  if (picked.canceled || picked.filePaths.length === 0) {
    return { status: 200, body: { canceled: true, attachments: [], directories: [] } };
  }
  return await addPathsBody(picked.filePaths);
}

// —— 列表/校验/移除/清理（只代理内核产品端点＋安全投影）——

async function listAttachments(explicit?: Partial<OwnerRef>): Promise<IpcResult> {
  const owner = resolveOwner(explicit);
  if (owner === null) return { status: 409, body: { detail: "未设置附件 owner" } };
  const res = await kernelJson(
    `/v1/chat/owners/${encodeURIComponent(owner.owner_type)}/${encodeURIComponent(owner.owner_id)}/attachments`,
  );
  if (res.status !== 200) return res;
  return { status: res.status, body: { attachments: safeAttachments(res.body.attachments) } };
}

async function validateOne(attachmentId: unknown): Promise<IpcResult> {
  if (typeof attachmentId !== "string" || attachmentId.length === 0) {
    return { status: 422, body: { detail: "缺少 attachment_id" } };
  }
  const res = await kernelJson(`/v1/chat/attachments/${encodeURIComponent(attachmentId)}/validate`, {
    method: "POST",
    body: {},
  });
  return attachmentBodyOf(res);
}

/** 附件载荷防御投影：attachment/attachments 字段一律过安全投影后再出 IPC
 * （防 Task 7 内核实现一旦在移除/清理返回体带回 real_path 等字段即破线）。 */
function projectAttachmentPayload(res: IpcResult): IpcResult {
  if (res.status !== 200) return res;
  // 内核直接返回附件行（顶层含 attachment_id）时整体投影
  if (typeof res.body.attachment_id === "string") {
    const safe = safeAttachment(res.body);
    return { status: res.status, body: safe === null ? {} : { attachment: safe } };
  }
  const next: Record<string, unknown> = { ...res.body };
  if (Array.isArray(next.attachments)) next.attachments = safeAttachments(next.attachments);
  if (typeof next.attachment === "object" && next.attachment !== null) {
    next.attachment = safeAttachment(next.attachment as Record<string, unknown>) ?? {};
  }
  return { status: res.status, body: next };
}

async function removeOne(attachmentId: unknown): Promise<IpcResult> {
  if (typeof attachmentId !== "string" || attachmentId.length === 0) {
    return { status: 422, body: { detail: "缺少 attachment_id" } };
  }
  const res = await kernelJson(`/v1/chat/attachments/${encodeURIComponent(attachmentId)}`, {
    method: "DELETE",
  });
  if (res.status === 200 || res.status === 204) notifyChanged();
  return projectAttachmentPayload(res);
}

async function cleanupOwner(): Promise<IpcResult> {
  // 清理目标＝草稿 owner：会话附件属对话内容（模型仍要读、界面仍要显示），
  // 不随合成区收尾清理消失。草稿→会话绑定后附件行已迁到会话 owner，
  // 此时清理草稿为空操作——不会误删刚随消息发送的附件登记行。
  const owner = draftOwner;
  if (owner === null) return { status: 409, body: { detail: "未设置附件 owner" } };
  const res = await kernelJson(
    `/v1/chat/owners/${encodeURIComponent(owner.owner_type)}/${encodeURIComponent(owner.owner_id)}/attachments`,
    { method: "DELETE" },
  );
  // owner 清理同时撤销 main 侧预览授权（内核侧 grant 随清理/TTL 失效）
  revokeAllPreviewSessions();
  if (res.status === 200 || res.status === 204) notifyChanged();
  return projectAttachmentPayload(res);
}

// —— 工作区文件面板（§13.7/§13.9）：绑定空间根内逐层列目录＋点击登记为当前 owner 附件 ——

async function listSpaceFiles(spaceId: unknown, relPath: unknown): Promise<IpcResult> {
  if (typeof spaceId !== "string" || spaceId.length === 0) {
    return { status: 422, body: { detail: "缺少 space_id" } };
  }
  if (typeof relPath !== "string") {
    return { status: 422, body: { detail: "缺少相对路径" } };
  }
  const query = new URLSearchParams({ path: relPath });
  return await kernelJson(
    `/v1/spaces/${encodeURIComponent(spaceId)}/files?${query.toString()}`,
  );
}

/** 空间文件登记：renderer 只给 space_id＋rel_path，内核解根后复用既有登记编排；
 * 返回体经安全投影（real_path 不出内核/main），登记成功广播清单变更。 */
async function openSpaceFile(spaceId: unknown, relPath: unknown): Promise<IpcResult> {
  if (typeof spaceId !== "string" || spaceId.length === 0) {
    return { status: 422, body: { detail: "缺少 space_id" } };
  }
  if (typeof relPath !== "string" || relPath.length === 0) {
    return { status: 422, body: { detail: "缺少相对路径" } };
  }
  const owner = resolveOwner();
  if (owner === null) return { status: 409, body: { detail: "未设置附件 owner" } };
  const res = await kernelJson("/v1/chat/attachments/space-file", {
    method: "POST",
    body: {
      owner_type: owner.owner_type,
      owner_id: owner.owner_id,
      space_id: spaceId,
      rel_path: relPath,
    },
  });
  const projected = attachmentBodyOf(res);
  // 广播只走安全投影：attachmentBodyOf 在投影失败时原样透传，原始字段（real_path 等）不得外发。
  // 预览打开只刷新列表、不携带新登记载荷——带载荷会被聊天页当作“选中附件”并入发送框。
  const safe = safeAttachment((projected.body.attachment ?? {}) as Record<string, unknown>);
  if (projected.status === 200 && safe !== null) notifyChanged();
  return projected;
}

// —— 预览与系统打开：上传即同意（无询问），身份校验后 issue+consume 单次 grant ——

type PreviewKind = "image" | "text" | "markdown" | "pdf" | "html" | "other";

function previewKindOf(mime: string): PreviewKind {
  if (mime.startsWith("image/")) return "image";
  if (mime === "application/pdf") return "pdf";
  if (mime === "text/html" || mime === "application/xhtml+xml") return "html";
  if (mime === "text/markdown" || mime === "text/x-markdown") return "markdown";
  if (mime.startsWith("text/")) return "text";
  return "other";
}

function previewUrlOf(attachmentId: string, previewSessionId: string): string {
  return `uwork-preview://attachment/${encodeURIComponent(attachmentId)}?session=${encodeURIComponent(previewSessionId)}`;
}

async function openPreview(attachmentId: string, mime: string): Promise<IpcResult> {
  const kind = previewKindOf(mime);
  // 统一预览：所有已登记附件都签发受限预览会话，按类型由渲染层统一组件渲染
  // main 生成 preview_session_id（crypto.randomUUID 级）；issue+consume 后内核同一行写入
  const previewSessionId = randomUUID();
  const outcome = await runGrant(attachmentId, {
    operation: "preview",
    preview_session_id: previewSessionId,
  });
  if (!outcome.ok) {
    return { status: outcome.status, body: { ok: false, code: outcome.code, detail: "预览授权失败" } };
  }
  previewSessions.set(previewSessionId, { attachmentId, network: new Map() });
  // 全类型同口径：一律返回 preview_url，由渲染层统一预览组件经 fetch 消费
  return {
    status: 200,
    body: {
      ok: true,
      preview_kind: kind,
      preview_session_id: previewSessionId,
      preview_url: previewUrlOf(attachmentId, previewSessionId),
    },
  };
}

async function checkBeforeSensitiveOp(attachmentId: unknown): Promise<
  { kind: "ok"; attachmentId: string; mime: string } | { kind: "result"; result: IpcResult }
> {
  if (typeof attachmentId !== "string" || attachmentId.length === 0) {
    return { kind: "result", result: { status: 422, body: { detail: "缺少 attachment_id" } } };
  }
  const checked = await validateOne(attachmentId);
  if (checked.status !== 200) return { kind: "result", result: checked };
  const attachment = (checked.body.attachment ?? {}) as Record<string, unknown>;
  const status = typeof attachment.status === "string" ? attachment.status : "";
  const mime = typeof attachment.mime === "string" ? attachment.mime : "";
  if (status === "denied") {
    return {
      kind: "result",
      result: {
        status: 403,
        body: { detail: { code: "ATTACHMENT_DENIED", message: "路径策略硬拒绝，不可确认放行" } },
      },
    };
  }
  return { kind: "ok", attachmentId, mime };
}

async function preview(attachmentId: unknown): Promise<IpcResult> {
  const checked = await checkBeforeSensitiveOp(attachmentId);
  if (checked.kind === "result") return checked.result;
  return await openPreview(checked.attachmentId, checked.mime);
}

// —— 系统打开/在访达中显示：身份校验后 consume exact path grant → 取内核 real_path ——

type SystemTargetOutcome =
  | { kind: "ok"; exactPath: string }
  | { kind: "result"; result: IpcResult };

async function resolveSystemTarget(attachmentId: unknown): Promise<SystemTargetOutcome> {
  const checked = await checkBeforeSensitiveOp(attachmentId);
  if (checked.kind === "result") return checked;
  const id = checked.attachmentId;
  // 内核契约（T20 归一）：system_open grant 必须 issue→consume（exact path 在消费前定），
  // system-open/resolve 只校验 consumed 行并返回 main 专用 exact path（不重复消费）
  const outcome = await runGrant(id, { operation: "system_open" });
  if (!outcome.ok) {
    return { kind: "result", result: { status: outcome.status, body: { ok: false, code: outcome.code, detail: "系统打开授权失败" } } };
  }
  const encoded = encodeURIComponent(id);
  const resolved = await kernelJson(`/v1/chat/attachments/${encoded}/system-open/resolve`, {
    method: "POST",
  });
  if (resolved.status !== 200) {
    return {
      kind: "result",
      result: { status: resolved.status, body: { ok: false, code: detailCode(resolved.body), detail: "系统打开授权失败" } },
    };
  }
  const exactPath = resolved.body.real_path;
  if (typeof exactPath !== "string" || exactPath.length === 0) {
    return { kind: "result", result: { status: 502, body: { ok: false, detail: "系统打开响应缺失路径" } } };
  }
  return { kind: "ok", exactPath };
}

/** 工作空间草稿导入桥（§3.12.4）：解析已登记附件（含目录）exact path；路径不出 main。 */
export async function resolveAttachmentPath(
  attachmentId: unknown,
): Promise<SystemTargetOutcome> {
  return await resolveSystemTarget(attachmentId);
}

async function systemOpen(attachmentId: unknown): Promise<IpcResult> {
  const target = await resolveSystemTarget(attachmentId);
  if (target.kind === "result") return target.result;
  await shell.openPath(target.exactPath);
  return { status: 200, body: { ok: true } };
}

/** 在访达中显示复用 system_open 授权（同一 exact path 单次 grant，不新增操作值域）。 */
async function showInFolder(attachmentId: unknown): Promise<IpcResult> {
  const target = await resolveSystemTarget(attachmentId);
  if (target.kind === "result") return target.result;
  shell.showItemInFolder(target.exactPath);
  return { status: 200, body: { ok: true } };
}

/** 复制原件路径：复用 system_open 授权解析 exact path 后写系统剪贴板，路径不出 main。 */
async function copyPath(attachmentId: unknown): Promise<IpcResult> {
  const target = await resolveSystemTarget(attachmentId);
  if (target.kind === "result") return target.result;
  clipboard.writeText(target.exactPath);
  return { status: 200, body: { ok: true } };
}

function openTerminalAt(directory: string): void {
  const child = process.platform === "darwin"
    ? spawn("open", ["-a", "Terminal", directory], { detached: true, stdio: "ignore" })
    : process.platform === "win32"
      ? spawn("cmd.exe", ["/K"], { cwd: directory, detached: true, stdio: "ignore" })
      : spawn("x-terminal-emulator", [], { cwd: directory, detached: true, stdio: "ignore" });
  child.on("error", () => undefined);
  child.unref();
}

/** 在终端中打开文件所在目录（复用 system_open 授权；路径不出 main）。 */
async function openInTerminal(attachmentId: unknown): Promise<IpcResult> {
  const target = await resolveSystemTarget(attachmentId);
  if (target.kind === "result") return target.result;
  openTerminalAt(path.dirname(target.exactPath));
  return { status: 200, body: { ok: true } };
}

/** 下载附件原件：经既有 system_open 授权解析原件路径，由 main 保存对话框写盘（流式语义同 KB 下载）。 */
async function downloadAttachment(attachmentId: unknown): Promise<Record<string, unknown>> {
  const checked = await checkBeforeSensitiveOp(attachmentId);
  if (checked.kind === "result") {
    const detail = checked.result.body.detail;
    return {
      saved: false,
      path: null,
      canceled: false,
      detail: typeof detail === "string" ? detail : "下载失败，请稍后重试",
    };
  }
  const validated = await validateOne(checked.attachmentId);
  const attachment = (validated.body.attachment ?? {}) as Record<string, unknown>;
  const filename = typeof attachment.name === "string" && attachment.name.length > 0
    ? path.basename(attachment.name)
    : "attachment";
  const target = await resolveSystemTarget(checked.attachmentId);
  if (target.kind === "result") {
    const detail = target.result.body.detail;
    return {
      saved: false,
      path: null,
      canceled: false,
      detail: typeof detail === "string" ? detail : "下载失败，请稍后重试",
    };
  }
  let picked: { canceled: boolean; filePath?: string };
  try {
    picked = await dialog.showSaveDialog({
      title: "保存文件",
      defaultPath: path.join(app.getPath("downloads"), filename),
    });
  } catch {
    return { saved: false, path: null, canceled: false, detail: "保存失败，请重试" };
  }
  if (picked.canceled || picked.filePath === undefined || picked.filePath.length === 0) {
    return { saved: false, path: null, canceled: true };
  }
  try {
    await copyFile(target.exactPath, picked.filePath);
    return { saved: true, path: picked.filePath, canceled: false };
  } catch {
    return { saved: false, path: null, canceled: false, detail: "保存失败，请重试" };
  }
}

// —— 编辑内容通道（§13.8）：正文进 renderer 的唯一受控开口；edit grant 由 main 持有 ——

interface EditGrant {
  grantId: string;
  nonce: string;
}

const editGrants = new Map<string, EditGrant>();

async function editContent(attachmentId: unknown): Promise<IpcResult> {
  if (typeof attachmentId !== "string" || attachmentId.length === 0) {
    return { status: 422, body: { detail: "缺少 attachment_id" } };
  }
  const outcome = await runGrant(attachmentId, { operation: "edit" });
  if (!outcome.ok || outcome.grantId === undefined || outcome.nonce === undefined) {
    return { status: outcome.status, body: { ok: false, code: outcome.code, detail: "编辑授权失败" } };
  }
  const query = new URLSearchParams({ grant_id: outcome.grantId, nonce: outcome.nonce });
  const res = await kernelJson(
    `/v1/chat/attachments/${encodeURIComponent(attachmentId)}/content?${query.toString()}`,
  );
  if (res.status !== 200) return res;
  const content = typeof res.body.content === "string" ? res.body.content : null;
  const fileIdentity = typeof res.body.file_identity === "string" ? res.body.file_identity : null;
  if (content === null || fileIdentity === null) {
    return { status: 502, body: { detail: "编辑内容响应不完整" } };
  }
  // 已消费的 edit 授权留在 main（不随 IPC 出进程），供保存写回同一授权
  editGrants.set(attachmentId, { grantId: outcome.grantId, nonce: outcome.nonce });
  return {
    status: 200,
    body: {
      content,
      mime: typeof res.body.mime === "string" ? res.body.mime : "",
      size: typeof res.body.size === "number" ? res.body.size : 0,
      file_identity: fileIdentity,
    },
  };
}

async function saveContent(
  attachmentId: unknown,
  content: unknown,
  baseIdentity: unknown,
): Promise<IpcResult> {
  if (typeof attachmentId !== "string" || attachmentId.length === 0) {
    return { status: 422, body: { detail: "缺少 attachment_id" } };
  }
  if (typeof content !== "string") {
    return { status: 422, body: { detail: "缺少编辑内容" } };
  }
  if (typeof baseIdentity !== "string" || baseIdentity.length === 0) {
    return { status: 422, body: { detail: "缺少文件身份基线" } };
  }
  const grant = editGrants.get(attachmentId);
  if (grant === undefined) {
    return { status: 409, body: { detail: "编辑授权已失效，请重新进入编辑" } };
  }
  const res = await kernelJson(`/v1/chat/attachments/${encodeURIComponent(attachmentId)}/content`, {
    method: "PUT",
    body: { grant_id: grant.grantId, nonce: grant.nonce, content, base_identity: baseIdentity },
  });
  if (res.status === 200) {
    editGrants.delete(attachmentId); // 写回后本次编辑使命结束，再编辑重新签发
    return {
      status: 200,
      body: {
        ok: true,
        size: typeof res.body.size === "number" ? res.body.size : 0,
        file_identity: typeof res.body.file_identity === "string" ? res.body.file_identity : "",
      },
    };
  }
  return {
    status: res.status,
    body: {
      ok: false,
      ...(detailCode(res.body) !== undefined ? { code: detailCode(res.body) } : {}),
      detail: res.body.detail ?? "保存失败",
    },
  };
}

// —— preview_network：URL 白名单/规范化/DNS 私网拒绝 → 单次授权 → 固定 IP 受限抓取 ——

function parseIPv4Octets(address: string): number[] | null {
  const parts = address.split(".").map((p) => Number.parseInt(p, 10));
  if (
    parts.length !== 4 ||
    parts.some((p) => Number.isNaN(p) || !Number.isInteger(p) || p < 0 || p > 255)
  ) {
    return null;
  }
  return parts;
}

function isPrivateIPv4(address: string): boolean {
  const parts = parseIPv4Octets(address);
  if (parts === null) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true; // unspecified/私网/loopback
  if (a === 169 && b === 254) return true; // link-local
  if (a === 172 && b >= 16 && b <= 31) return true; // 私网
  if (a === 192 && b === 168) return true; // 私网
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 共享地址
  if (a >= 224) return true; // 组播 224/4、保留 240/4、受限广播 255.255.255.255
  return false;
}

/** 把 IPv6 文本解析为 8 个 16 位组（支持 :: 压缩与末 32 位点分 IPv4 嵌入）；非法返回 null。 */
function parseIPv6Groups(address: string): number[] | null {
  const lower = address.toLowerCase();
  if (lower.length === 0 || lower.includes("%")) return null; // zone id 不接受
  const halves = lower.split("::");
  if (halves.length > 2) return null; // :: 至多一次
  const headGroups = halves[0] === "" ? [] : halves[0].split(":");
  const tailGroups = halves.length === 2 ? (halves[1] === "" ? [] : halves[1].split(":")) : [];
  const combined = [...headGroups, ...tailGroups];
  if (combined.length === 0) {
    return halves.length === 2 ? [] : null; // "::"＝全零；无压缩空串＝非法
  }
  // 点分 IPv4 只允许出现在最末一段，且其后不得再有 :: 压缩
  const dottedIndex = combined.findIndex((g) => g.includes("."));
  if (dottedIndex !== -1) {
    if (dottedIndex !== combined.length - 1) return null;
    if (dottedIndex < headGroups.length && halves.length === 2) return null;
  }

  const expand = (groups: string[]): number[] | null => {
    const out: number[] = [];
    for (const g of groups) {
      if (g.includes(".")) {
        const v4 = parseIPv4Octets(g);
        if (v4 === null) return null;
        out.push(((v4[0] << 8) | v4[1]) >>> 0, ((v4[2] << 8) | v4[3]) >>> 0);
        continue;
      }
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
      out.push(Number.parseInt(g, 16));
    }
    return out;
  };
  // 末段点分 IPv4 属于 head（无 :: 压缩尾部时）或 tail
  const head = expand(headGroups);
  const tail = expand(tailGroups);
  if (head === null || tail === null) return null;
  const total = head.length + tail.length;
  if (halves.length === 2) {
    if (total > 7) return null; // :: 至少压缩一组
    return [...head, ...Array<number>(8 - total).fill(0), ...tail];
  }
  if (total !== 8) return null;
  return [...head, ...tail];
}

/**
 * IPv6 私网/受限判定：按解析后的 128 位数值判，杜绝文本形态绕过——
 * IPv4-mapped（::ffff:0:0/96）与 IPv4-compatible（deprecated，::0:0/96）取末 32 位
 * 按 IPv4 规则判（::ffff:7f00:1／::127.0.0.1 等 hex/点分形态一律视同内嵌 IPv4）。
 */
function isPrivateIPv6(address: string): boolean {
  const groups = parseIPv6Groups(address);
  if (groups === null) return true; // 解析失败按拒绝（保守）
  if (groups.every((g) => g === 0)) return true; // ::/128 unspecified
  if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return true; // ::1
  if (groups.slice(0, 5).every((g) => g === 0) && (groups[5] === 0xffff || groups[5] === 0)) {
    // IPv4-mapped / IPv4-compatible：末 32 位按 IPv4 判
    const hi = groups[6];
    const lo = groups[7];
    const v4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    return isPrivateIPv4(v4);
  }
  if ((groups[0] & 0xff00) === 0xff00) return true; // ff00::/8 组播
  if ((groups[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((groups[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
  return false;
}

function isPrivateAddress(address: string): boolean {
  return address.includes(":") ? isPrivateIPv6(address) : isPrivateIPv4(address);
}

interface NetworkTargetCheck {
  normalized: string;
  address: string;
  family: number;
}

async function validatePreviewNetworkTarget(
  rawUrl: string,
): Promise<NetworkTargetCheck | { error: string }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { error: "URL 无法解析" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { error: "仅允许 http/https 目标" };
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return { error: "不允许携带凭据的 URL" };
  }
  // 规范化：去 fragment、host 小写、去默认端口（URL 解析已归一大小写与默认端口）
  parsed.hash = "";
  const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
  // 字面量 IP 快速拒绝（不经过 DNS）
  const literalV4 = hostname.match(/^\d+\.\d+\.\d+\.\d+$/);
  if (literalV4 !== null) {
    if (isPrivateIPv4(hostname)) return { error: "目标命中 loopback/私网/link-local" };
    return { normalized: parsed.toString(), address: hostname, family: 4 };
  }
  if (hostname.includes(":")) {
    if (isPrivateIPv6(hostname)) return { error: "目标命中 loopback/私网/link-local" };
    return { normalized: parsed.toString(), address: hostname, family: 6 };
  }
  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await dnsLookup(hostname, { all: true });
  } catch {
    return { error: "目标主机无法解析" };
  }
  if (addresses.length === 0) return { error: "目标主机无法解析" };
  for (const entry of addresses) {
    if (isPrivateAddress(entry.address)) return { error: "目标命中 loopback/私网/link-local" };
  }
  return { normalized: parsed.toString(), address: addresses[0].address, family: addresses[0].family };
}

interface FetchedBytes {
  ok: true;
  mime: string;
  bytes: Buffer;
}

/**
 * 单次受限抓取：实际连接固定使用已校验 IP（lookup 覆写），重定向逐跳重验，
 * 读满上限即断（不缓冲超限内容）。
 */
function fetchCapped(
  target: NetworkTargetCheck,
  redirectsLeft: number,
): Promise<FetchedBytes | { ok: false; error: string }> {
  const parsed = new URL(target.normalized);
  const mod = parsed.protocol === "https:" ? https : http;
  const pinnedLookup: http.RequestOptions["lookup"] = ((_hostname: string, _options: unknown, callback: unknown) => {
    (callback as (err: null, address: string, family: number) => void)(null, target.address, target.family);
  }) as http.RequestOptions["lookup"];
  return new Promise((resolve) => {
    const req = mod.request(
      parsed,
      { lookup: pinnedLookup, headers: { accept: "*/*" }, timeout: 15000 },
      (res) => {
        const status = res.statusCode ?? 0;
        if ([301, 302, 303, 307, 308].includes(status)) {
          res.resume();
          const location = res.headers.location;
          if (typeof location !== "string" || redirectsLeft <= 0) {
            resolve({ ok: false, error: "重定向无效或超限" });
            return;
          }
          void (async () => {
            const hopUrl = new URL(location, parsed).toString();
            const hop = await validatePreviewNetworkTarget(hopUrl);
            if ("error" in hop) {
              resolve({ ok: false, error: hop.error });
              return;
            }
            resolve(await fetchCapped(hop, redirectsLeft - 1));
          })();
          return;
        }
        if (status !== 200) {
          res.resume();
          resolve({ ok: false, error: `目标返回 HTTP ${status}` });
          return;
        }
        const mime = String(res.headers["content-type"] ?? "application/octet-stream").split(";")[0].trim();
        const chunks: Buffer[] = [];
        let total = 0;
        let overLimit = false;
        res.on("data", (chunk: Buffer) => {
          if (overLimit) return;
          total += chunk.length;
          if (total > PREVIEW_NETWORK_MAX_BYTES) {
            overLimit = true;
            req.destroy();
            resolve({ ok: false, error: "超过单次抓取上限" });
            return;
          }
          chunks.push(Buffer.from(chunk));
        });
        res.on("end", () => {
          if (!overLimit) resolve({ ok: true, mime, bytes: Buffer.concat(chunks) });
        });
        res.on("error", () => {
          if (!overLimit) resolve({ ok: false, error: "响应读取失败" });
        });
      },
    );
    req.on("error", () => resolve({ ok: false, error: "连接失败" }));
    req.on("timeout", () => {
      req.destroy();
      resolve({ ok: false, error: "连接超时" });
    });
    req.end();
  });
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

async function grantPreviewNetwork(previewSessionId: unknown, rawUrl: unknown): Promise<IpcResult> {
  if (typeof previewSessionId !== "string") {
    return {
      status: 403,
      body: { detail: { code: "ATTACHMENT_NETWORK_DENIED", message: "预览会话无效" } },
    };
  }
  const session = previewSessions.get(previewSessionId);
  if (session === undefined) {
    return {
      status: 403,
      body: { detail: { code: "ATTACHMENT_NETWORK_DENIED", message: "预览会话无效" } },
    };
  }
  if (typeof rawUrl !== "string" || rawUrl.length === 0) {
    return {
      status: 422,
      body: { detail: { code: "ATTACHMENT_NETWORK_DENIED", message: "缺少目标 URL" } },
    };
  }
  const checked = await validatePreviewNetworkTarget(rawUrl);
  if ("error" in checked) {
    return {
      status: 403,
      body: { detail: { code: "ATTACHMENT_NETWORK_DENIED", message: checked.error } },
    };
  }
  const outcome = await runGrant(session.attachmentId, {
    operation: "preview_network",
    preview_session_id: previewSessionId,
    target_url: checked.normalized,
  });
  if (!outcome.ok) {
    return {
      status: outcome.status,
      body: { ok: false, code: outcome.code ?? "ATTACHMENT_NETWORK_DENIED", detail: "预览联网授权失败" },
    };
  }
  const fetched = await fetchCapped(checked, PREVIEW_NETWORK_MAX_REDIRECTS);
  if (!fetched.ok) {
    return {
      status: 502,
      body: { detail: { code: "ATTACHMENT_NETWORK_DENIED", message: fetched.error } },
    };
  }
  // 内容不直连 renderer：经 uwork-preview 通道（同会话绑定）受限返回
  const hash = sha256Hex(checked.normalized).slice(0, 16);
  session.network.set(hash, { mime: fetched.mime, bytes: fetched.bytes });
  return {
    status: 200,
    body: {
      ok: true,
      proxy_url: `${previewUrlOf(session.attachmentId, previewSessionId)}&net=${hash}`,
    },
  };
}

// —— uwork-preview 协议（privileged 注册须先于 app ready；流处理器在 ready 后挂接）——

let previewSchemeRegistered = false;

/** app ready 前调用：uwork-preview 注册为 privileged scheme（standard/secure/supportFetchAPI/corsEnabled/stream）。
 * corsEnabled 不可省：渲染层从 http://localhost（dev）或 file://（生产）fetch 该自定义协议，
 * 缺此项 Chromium 按 CORS 直接拒绝，请求到不了主进程处理器。 */
export function registerPreviewScheme(): void {
  if (previewSchemeRegistered) return;
  previewSchemeRegistered = true;
  protocol.registerSchemesAsPrivileged([
    {
      scheme: "uwork-preview",
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
      },
    },
  ]);
}

const PREVIEW_ACCESS_HEADERS: Record<string, string> = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "access-control-allow-origin": "*",
};

function previewDeny(status: number): Response {
  return new Response("denied", {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      ...PREVIEW_ACCESS_HEADERS,
    },
  });
}

// —— 统一预览 host=kb（US-CLI-207；§11.7；2026-12-25 与附件同模块收敛） ——

interface KbDocPreviewSession {
  kbId: string;
  docId: string;
  expiresAt: number;
}

const KB_DOC_PREVIEW_TTL_MS = 5 * 60 * 1000;
const kbDocSessions = new Map<string, KbDocPreviewSession>();

function kbDocPath(kbId: string, docId: string): string {
  return `/v1/kb/${encodeURIComponent(kbId)}/docs/${encodeURIComponent(docId)}`;
}

function kbSafeId(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 256 &&
    value !== "." &&
    value !== ".." &&
    !/[\\/\u0000-\u001f]/.test(value)
  );
}

function kbBaseMime(value: string | null): string {
  return (value ?? "application/octet-stream").split(";")[0].trim().toLowerCase();
}

function kbReasonOfStatus(status: number): string {
  if (status === 401 || status === 403) return "denied";
  if (status === 404) return "not_found";
  if (status >= 500) return "service_unavailable";
  return "rejected";
}

function kbLogPreview(
  level: "INFO" | "WARN" | "ERROR",
  event: string,
  fields: {
    kbId: string;
    docId: string;
    contentType?: string;
    bytes?: number;
    result?: string;
    errorClass?: string;
    reason?: string;
  },
): void {
  const safe: Record<string, string | number | boolean> = {
    kb_id: fields.kbId,
    doc_id: fields.docId,
  };
  if (fields.contentType !== undefined) safe.content_type = kbBaseMime(fields.contentType);
  if (fields.bytes !== undefined) safe.bytes = fields.bytes;
  if (fields.result !== undefined) safe.result = fields.result;
  if (fields.errorClass !== undefined) safe.error_class = fields.errorClass;
  if (fields.reason !== undefined) safe.reason = fields.reason;
  mainLog(level, "main", event, safe);
}

async function kbRawFetch(kernelPath: string): Promise<Response> {
  const accountId = activeAccountId();
  if (accountId === null) {
    return new Response(JSON.stringify({ detail: "未登录" }), {
      status: 401,
      headers: { "content-type": "application/json" },
    });
  }
  try {
    return await supervisor.request(kernelPath, {
      method: "GET",
      headers: { "x-uwork-kernel-ticket": supervisor.ticket(accountId) },
    });
  } catch {
    return new Response(JSON.stringify({ detail: "内核未启动或不可达" }), {
      status: 503,
      headers: { "content-type": "application/json" },
    });
  }
}

function purgeExpiredKbSessions(now: number): void {
  for (const [sid, session] of kbDocSessions) {
    if (session.expiresAt <= now) kbDocSessions.delete(sid);
  }
}

function kbPreviewUrlOf(kbId: string, docId: string, sessionId: string): string {
  return `uwork-preview://kb/${encodeURIComponent(kbId)}/${encodeURIComponent(
    docId,
  )}?session=${encodeURIComponent(sessionId)}`;
}

/** 签发知识库文档预览会话（单次五分钟、按访问续期；统一由本模块持有）。 */
export function issueKbPreviewSession(
  kbId: string,
  docId: string,
): { url: string; expires_at: string } {
  const now = Date.now();
  purgeExpiredKbSessions(now);
  const sessionId = randomUUID();
  const expiresAt = now + KB_DOC_PREVIEW_TTL_MS;
  kbDocSessions.set(sessionId, { kbId, docId, expiresAt });
  kbLogPreview("INFO", "kb.doc.preview_session", { kbId, docId, result: "issued" });
  return {
    url: kbPreviewUrlOf(kbId, docId, sessionId),
    expires_at: new Date(expiresAt).toISOString(),
  };
}

function kbPreviewHeaders(contentType: string): Record<string, string> {
  return {
    "content-type": contentType,
    ...PREVIEW_ACCESS_HEADERS,
  };
}

function kbPreviewDeny(status: number): Response {
  return new Response(status === 404 ? "not found" : "denied", {
    status,
    headers: kbPreviewHeaders("text/plain; charset=utf-8"),
  });
}

interface ParsedKbPreviewUrl {
  kbId: string;
  docId: string;
  sessionId: string;
  view: "content" | "text";
}

function parseKbPreviewUrl(rawUrl: string): ParsedKbPreviewUrl | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "uwork-preview:" || parsed.host !== "kb") return null;
  const segments = parsed.pathname.split("/").filter((part) => part.length > 0);
  if (segments.length !== 2) return null;
  let kbId: string;
  let docId: string;
  try {
    kbId = decodeURIComponent(segments[0]);
    docId = decodeURIComponent(segments[1]);
  } catch {
    return null;
  }
  if (!kbSafeId(kbId) || !kbSafeId(docId)) return null;
  const sessionId = parsed.searchParams.get("session") ?? "";
  if (sessionId.length === 0) return null;
  const view = parsed.searchParams.get("view") ?? "";
  if (view !== "" && view !== "text") return null;
  return { kbId, docId, sessionId, view: view === "text" ? "text" : "content" };
}

async function serveKbDocText(kbId: string, docId: string): Promise<Response> {
  const result = await kernelJson(`${kbDocPath(kbId, docId)}/text`);
  if (result.status !== 200) {
    kbLogPreview("WARN", "kb.doc.preview", {
      kbId,
      docId,
      errorClass: "KernelResponse",
      reason: kbReasonOfStatus(result.status),
      result: "text_unavailable",
    });
    return kbPreviewDeny(result.status === 404 ? 404 : 502);
  }
  const text = typeof result.body.text === "string" ? result.body.text : "";
  const textSize =
    typeof result.body.text_size === "number"
      ? result.body.text_size
      : Buffer.byteLength(text, "utf8");
  kbLogPreview("INFO", "kb.doc.preview", {
    kbId,
    docId,
    contentType: "text/plain",
    bytes: textSize,
    result: "text_view",
  });
  return new Response(text, {
    headers: kbPreviewHeaders("text/plain; charset=utf-8"),
  });
}

async function serveKbDocContent(kbId: string, docId: string): Promise<Response> {
  const response = await kbRawFetch(`${kbDocPath(kbId, docId)}/content`);
  const contentType = kbBaseMime(response.headers.get("content-type"));
  if (response.status !== 200 || response.body === null) {
    await response.body?.cancel().catch(() => undefined);
    kbLogPreview("WARN", "kb.doc.preview", {
      kbId,
      docId,
      contentType,
      errorClass: "KernelResponse",
      reason: kbReasonOfStatus(response.status),
      result: "denied",
    });
    return kbPreviewDeny(
      response.status === 404 ? 404 : response.status === 401 ? 403 : 502,
    );
  }
  const rawLength = response.headers.get("content-length");
  const parsedLength = rawLength === null ? Number.NaN : Number.parseInt(rawLength, 10);
  const bytes = Number.isFinite(parsedLength) && parsedLength >= 0 ? parsedLength : undefined;
  kbLogPreview("INFO", "kb.doc.preview", {
    kbId,
    docId,
    contentType,
    ...(bytes === undefined ? {} : { bytes }),
    result: "streamed",
  });
  return new Response(response.body, {
    status: 200,
    headers: kbPreviewHeaders(contentType),
  });
}

function kbPathOf(rawUrl: string): string {
  try {
    return new URL(rawUrl).pathname;
  } catch {
    return "";
  }
}

/** 统一 uwork-preview 协议 host=kb：校验预览会话绑定并按访问续期，只服务已签发对象。 */
function handleKbPreviewRequest(request: { url: string }): Response | Promise<Response> {
  const parsed = parseKbPreviewUrl(request.url);
  if (parsed === null) {
    kbLogPreview("WARN", "kb.doc.preview", {
      kbId: "",
      docId: "",
      result: "denied",
      reason: `url_invalid ${kbPathOf(request.url)}`,
    });
    return kbPreviewDeny(400);
  }
  const session = kbDocSessions.get(parsed.sessionId);
  const now = Date.now();
  if (
    session === undefined ||
    session.kbId !== parsed.kbId ||
    session.docId !== parsed.docId
  ) {
    kbLogPreview("WARN", "kb.doc.preview", {
      kbId: parsed.kbId,
      docId: parsed.docId,
      result: "denied",
      reason: "session_invalid",
    });
    return kbPreviewDeny(403);
  }
  if (session.expiresAt <= now) {
    kbDocSessions.delete(parsed.sessionId);
    kbLogPreview("WARN", "kb.doc.preview", {
      kbId: parsed.kbId,
      docId: parsed.docId,
      result: "denied",
      reason: "session_expired",
    });
    return kbPreviewDeny(403);
  }
  session.expiresAt = now + KB_DOC_PREVIEW_TTL_MS;
  if (parsed.view === "text") return serveKbDocText(parsed.kbId, parsed.docId);
  return serveKbDocContent(parsed.kbId, parsed.docId);
}

async function handlePreviewRequest(request: { url: string; headers?: Headers }): Promise<Response> {
  let parsed: URL;
  try {
    parsed = new URL(request.url);
  } catch {
    return previewDeny(400);
  }
  if (parsed.protocol !== "uwork-preview:") return previewDeny(403);
  if (parsed.host === "kb") return handleKbPreviewRequest(request);
  if (parsed.host !== "attachment") return previewDeny(403);
  let attachmentId: string;
  try {
    attachmentId = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  } catch {
    return previewDeny(400);
  }
  const previewSessionId = parsed.searchParams.get("session") ?? "";
  const netHash = parsed.searchParams.get("net");
  const session = previewSessions.get(previewSessionId);
  // 会话关闭即撤销（main 侧 revoke）；跨附件复用 session 亦拒绝
  if (session === undefined || session.attachmentId !== attachmentId || attachmentId.length === 0) {
    return previewDeny(403);
  }
  if (netHash !== null) {
    const cached = session.network.get(netHash);
    if (cached === undefined) return previewDeny(404);
    return new Response(new Uint8Array(cached.bytes), {
      headers: {
        "content-type": cached.mime,
        ...PREVIEW_ACCESS_HEADERS,
      },
    });
  }
  // 内核 preview/resolve：校验 grant 行/文件身份/策略（不重复消费）
  const resolved = await kernelJson(
    `/v1/chat/attachments/${encodeURIComponent(attachmentId)}/preview/resolve`,
    { method: "POST", body: { preview_session_id: previewSessionId } },
  );
  if (resolved.status !== 200) return previewDeny(resolved.status === 409 ? 403 : 404);
  const filePath = resolved.body.real_path;
  if (typeof filePath !== "string" || filePath.length === 0) return previewDeny(403);
  let stat: Awaited<ReturnType<typeof lstat>>;
  try {
    stat = await lstat(filePath);
  } catch {
    return previewDeny(404);
  }
  if (stat.isDirectory()) return previewDeny(403);
  const mime = typeof resolved.body.mime === "string" ? resolved.body.mime : "application/octet-stream";
  // 统一预览主进程只回原件字节＋必要响应头；渲染、消毒与回落全部在渲染层完成
  const headers: Record<string, string> = {
    "content-type": mime,
    ...PREVIEW_ACCESS_HEADERS,
  };
  const stream = Readable.toWeb(createReadStream(filePath)) as unknown as ReadableStream;
  return new Response(stream, { headers });
}

/** app ready 后调用：挂接 uwork-preview 流处理器。 */
export function registerPreviewStream(): void {
  protocol.handle("uwork-preview", (request) => handlePreviewRequest(request));
}

// —— 外链白名单（chat:openExternal；显式点击统一入口，Task 10 消费）——

export async function openExternalUrl(rawUrl: unknown): Promise<IpcResult> {
  if (typeof rawUrl !== "string" || rawUrl.length === 0) {
    return { status: 422, body: { detail: "缺少 URL" } };
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { status: 422, body: { detail: "URL 无法解析" } };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:" && parsed.protocol !== "mailto:") {
    return { status: 422, body: { detail: "仅允许 http/https/mailto 外链" } };
  }
  await shell.openExternal(rawUrl);
  return { status: 200, body: { ok: true } };
}

// —— IPC 挂接 ——

export function registerAttachmentIpc(getWin: WindowGetter = () => null): void {
  getWindow = getWin;

  // owner 生命周期：会话切换先 clear 再设（main 内部先 clear 撤在途预览授权，再设新 owner）；
  // 切账号/退出的 clear 与 owner 清理由 Task 11 useActiveChat 接线调用（本任务只提供 IPC 面）
  ipcMain.handle("attachments:setOwner", (_e, owner: unknown) => {
    const candidate = owner as Partial<OwnerRef> | null;
    const validOwner =
      candidate !== null &&
      typeof candidate === "object" &&
      (candidate.owner_type === "draft" || candidate.owner_type === "session")
        ? { owner_type: candidate.owner_type, owner_id: candidate.owner_id }
        : null;
    if (
      validOwner === null ||
      typeof validOwner.owner_id !== "string" ||
      validOwner.owner_id.length === 0
    ) {
      return { status: 422, body: { detail: "owner 形状非法" } };
    }
    clearOwnerLocked();
    currentOwner = { owner_type: validOwner.owner_type, owner_id: validOwner.owner_id };
    // 草稿 owner 单独留档：草稿→会话迁移后 currentOwner 变会话，
    // 合成区收尾清理仍按草稿 owner 解析目标（不误删会话附件）。
    if (validOwner.owner_type === "draft") {
      draftOwner = { owner_type: "draft", owner_id: validOwner.owner_id };
    }
    notifyChanged(); // owner 迁移后渲染层按新 owner 同步（清单归新 owner 持有）
    return { status: 200, body: { ok: true, owner: currentOwner } };
  });
  ipcMain.handle("attachments:clearOwner", () => {
    clearOwnerLocked();
    draftOwner = null; // 切账号/退出：草稿 owner 一并作废
    return { status: 200, body: { ok: true } };
  });

  ipcMain.handle("attachments:pick", (event: IpcMainInvokeEvent) => pickAttachments(event));
  // preload 限定区 drop/paste 专用：只收路径数组，不做路径策略判定（策略在 main/内核）
  ipcMain.handle("attachments:addPaths", (_e, paths: unknown) =>
    addPathsBody(Array.isArray(paths) ? paths : []),
  );

  ipcMain.handle("attachments:list", (_e, owner?: Partial<OwnerRef>) => listAttachments(owner));
  ipcMain.handle("attachments:listSpaceFiles", (_e, spaceId: unknown, relPath: unknown) =>
    listSpaceFiles(spaceId, relPath),
  );
  ipcMain.handle("attachments:openSpaceFile", (_e, spaceId: unknown, relPath: unknown) =>
    openSpaceFile(spaceId, relPath),
  );
  ipcMain.handle("attachments:validate", (_e, attachmentId: unknown) => validateOne(attachmentId));
  ipcMain.handle("attachments:remove", (_e, attachmentId: unknown) => removeOne(attachmentId));
  ipcMain.handle("attachments:cleanupOwner", () => cleanupOwner());

  ipcMain.handle("attachments:preview", (_e, attachmentId: unknown) => preview(attachmentId));
  // 预览面板关闭通道：renderer 关面板/切附件即删会话表项（授权面失效）
  ipcMain.handle("attachments:closePreview", (_e, sid: unknown) => {
    if (typeof sid !== "string" || sid.length === 0) {
      return { status: 422, body: { detail: "缺少 preview_session_id" } };
    }
    revokePreviewSession(sid); // 未知 sid 幂等成功，不泄露存在性
    return { status: 200, body: { ok: true } };
  });
  ipcMain.handle("attachments:openSystem", (_e, attachmentId: unknown) => systemOpen(attachmentId));
  ipcMain.handle("attachments:download", (_e, attachmentId: unknown) => downloadAttachment(attachmentId));
  ipcMain.handle("attachments:showInFolder", (_e, attachmentId: unknown) => showInFolder(attachmentId));
  ipcMain.handle("attachments:copyPath", (_e, attachmentId: unknown) => copyPath(attachmentId));
  ipcMain.handle("attachments:openInTerminal", (_e, attachmentId: unknown) => openInTerminal(attachmentId));
  ipcMain.handle("attachments:editContent", (_e, attachmentId: unknown) => editContent(attachmentId));
  ipcMain.handle(
    "attachments:saveContent",
    (_e, attachmentId: unknown, content: unknown, baseIdentity: unknown) =>
      saveContent(attachmentId, content, baseIdentity),
  );
  ipcMain.handle("attachments:grantPreviewNetwork", (_e, sid: unknown, url: unknown) =>
    grantPreviewNetwork(sid, url),
  );

  // 外链白名单 chat:openExternal 注册已迁入 main/chat.ts（Task 10）；
  // openExternalUrl 实现保留在本文件供其复用，此处不再二次注册。
}

function clearOwnerLocked(): void {
  currentOwner = null;
  revokeAllPreviewSessions();
  kbDocSessions.clear();
  editGrants.clear(); // 编辑授权随 owner 切换作废（不跨 owner 复用）
}

registerAttachmentResetter(() => {
  clearOwnerLocked();
  draftOwner = null;
});
