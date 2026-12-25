/**
 * 知识库文档操作主进程面（US-CLI-205；§8.13／§11.7／§11.18.2）：
 * renderer → preload → main → 内核本地 /v1/kb 文档端点族；原件字节流只在主进程
 * 消费（下载写盘与 uwork-kb-doc 受限预览协议），不进渲染层内存。
 * 零正文：日志只记 kb_id／doc_id、内容类型、字节数与结果，不落文档名、正文与保存路径。
 */

import { randomUUID } from "node:crypto";
import { createWriteStream, mkdirSync } from "node:fs";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { app, dialog, ipcMain, protocol, shell } from "electron";
import { activeAccountId, supervisor } from "./auth";
import {
  generatedPreviewResponse,
  languageOf,
  renderMarkdownHtml,
  renderTextHtml,
} from "./attachments";
import { mainLog } from "./logging";
import { errorNameOf } from "../shared/safe-error";

interface IpcResult {
  status: number;
  body: Record<string, unknown>;
}

interface DocRef {
  kbId: string;
  docId: string;
}

interface KbDocPreviewSession {
  kbId: string;
  docId: string;
  expiresAt: number;
}

interface KernelInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

const KB_DOC_PREVIEW_TTL_MS = 5 * 60 * 1000;
const INLINE_IMAGE_MEDIA = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/bmp",
]);

const kbDocSessions = new Map<string, KbDocPreviewSession>();

function docRefOf(payload: unknown): DocRef | null {
  if (typeof payload !== "object" || payload === null) return null;
  const record = payload as Record<string, unknown>;
  const kbId = record.kb_id;
  const docId = record.doc_id;
  if (typeof kbId !== "string" || kbId.length === 0) return null;
  if (typeof docId !== "string" || docId.length === 0) return null;
  return { kbId, docId };
}

function baseMime(value: string | null): string {
  return (value ?? "application/octet-stream").split(";")[0].trim().toLowerCase();
}

function detailMessage(
  body: Record<string, unknown>,
  fallback = "操作失败，请稍后重试",
): string {
  const detail = body.detail;
  if (typeof detail === "string" && detail.length > 0) return detail;
  if (typeof detail === "object" && detail !== null) {
    const message = (detail as Record<string, unknown>).message;
    if (typeof message === "string" && message.length > 0) return message;
  }
  return fallback;
}

function reasonOfStatus(status: number): string {
  if (status === 401 || status === 403) return "denied";
  if (status === 404) return "not_found";
  if (status >= 500) return "service_unavailable";
  return "rejected";
}

function logKbDoc(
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
  if (fields.contentType !== undefined) safe.content_type = baseMime(fields.contentType);
  if (fields.bytes !== undefined) safe.bytes = fields.bytes;
  if (fields.result !== undefined) safe.result = fields.result;
  if (fields.errorClass !== undefined) safe.error_class = fields.errorClass;
  if (fields.reason !== undefined) safe.reason = fields.reason;
  mainLog(level, "main", event, safe);
}

async function kernelFetch(kernelPath: string, init?: KernelInit): Promise<Response> {
  const accountId = activeAccountId();
  if (accountId === null) {
    return new Response(JSON.stringify({ detail: "未登录" }), {
      status: 401,
      headers: { "content-type": "application/json" },
    });
  }
  try {
    return await supervisor.request(kernelPath, {
      method: init?.method ?? "GET",
      headers: {
        ...(init?.headers ?? {}),
        "x-uwork-kernel-ticket": supervisor.ticket(accountId),
      },
      ...(init?.body === undefined ? {} : { body: init.body }),
    });
  } catch {
    return new Response(JSON.stringify({ detail: "内核未启动或不可达" }), {
      status: 503,
      headers: { "content-type": "application/json" },
    });
  }
}

async function readJsonBody(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text();
  if (text.length === 0) return {};
  try {
    const parsed = JSON.parse(text) as unknown;
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : { detail: text };
  } catch {
    return { detail: text };
  }
}

async function kernelJson(kernelPath: string, init?: KernelInit): Promise<IpcResult> {
  const headers: Record<string, string> = {
    ...(init?.headers ?? {}),
  };
  if (init?.body !== undefined) headers["content-type"] = "application/json";
  const response = await kernelFetch(kernelPath, { ...init, headers });
  const body = await readJsonBody(response);
  return { status: response.status, body };
}

function kbBasePath(kbId: string): string {
  return `/v1/kb/${encodeURIComponent(kbId)}`;
}

function docPath(kbId: string, docId: string): string {
  return `${kbBasePath(kbId)}/docs/${encodeURIComponent(docId)}`;
}

function filenameFromDisposition(value: string | null): string {
  if (value === null || value.length === 0) return "document";
  const star = /filename\*=UTF-8''([^;]+)/i.exec(value);
  if (star !== null) {
    try {
      const decoded = decodeURIComponent(star[1].trim());
      if (decoded.length > 0) return decoded;
    } catch {
      // 非法编码回落普通 filename
    }
  }
  const plain = /filename="?([^";]+)"?/i.exec(value);
  if (plain !== null && plain[1].trim().length > 0) return plain[1].trim();
  return "document";
}

function contentLengthOf(response: Response): number | undefined {
  const raw = response.headers.get("content-length");
  if (raw === null) return undefined;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function safeId(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 256 &&
    value !== "." &&
    value !== ".." &&
    !/[\\/\u0000-\u001f]/.test(value)
  );
}

function previewUrlOf(kbId: string, docId: string, sessionId: string): string {
  return `uwork-kb-doc://doc/${encodeURIComponent(kbId)}/${encodeURIComponent(
    docId,
  )}?session=${encodeURIComponent(sessionId)}`;
}

function purgeExpiredSessions(now: number): void {
  for (const [sid, session] of kbDocSessions) {
    if (session.expiresAt <= now) kbDocSessions.delete(sid);
  }
}

function kbDocDeny(status: number): Response {
  return new Response(status === 404 ? "not found" : "denied", {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; script-src 'none'",
    },
  });
}

interface ParsedKbDocUrl {
  kbId: string;
  docId: string;
  sessionId: string;
  view: "content" | "text";
}

function parseKbDocUrl(rawUrl: string): ParsedKbDocUrl | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "uwork-kb-doc:" || parsed.host !== "doc") return null;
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
  if (!safeId(kbId) || !safeId(docId)) return null;
  const sessionId = parsed.searchParams.get("session") ?? "";
  if (sessionId.length === 0) return null;
  const view = parsed.searchParams.get("view") ?? "";
  if (view !== "" && view !== "text") return null;
  return { kbId, docId, sessionId, view: view === "text" ? "text" : "content" };
}

async function serveKbDocText(kbId: string, docId: string): Promise<Response> {
  const result = await kernelJson(`${docPath(kbId, docId)}/text`);
  if (result.status !== 200) {
    logKbDoc("WARN", "kb.doc.preview", {
      kbId,
      docId,
      errorClass: "KernelResponse",
      reason: reasonOfStatus(result.status),
      result: "text_unavailable",
    });
    return kbDocDeny(result.status === 404 ? 404 : 502);
  }
  const text = typeof result.body.text === "string" ? result.body.text : "";
  const textSize =
    typeof result.body.text_size === "number"
      ? result.body.text_size
      : Buffer.byteLength(text, "utf8");
  logKbDoc("INFO", "kb.doc.preview", {
    kbId,
    docId,
    contentType: "text/plain",
    bytes: textSize,
    result: "text_view",
  });
  return generatedPreviewResponse(renderTextHtml("document", text, null));
}

/** 解析 Range 头（仅 bytes 单区间）；解析不了返回 null（按整块返回）。 */
function rangeOf(headers: Headers | undefined): { start: number; end: number } | null {
  const raw = headers?.get("range") ?? "";
  const match = /^bytes=(\d*)-(\d*)$/.exec(raw.trim());
  if (match === null) return null;
  const start = match[1] === "" ? 0 : Number.parseInt(match[1], 10);
  const end = match[2] === "" ? Number.NaN : Number.parseInt(match[2], 10);
  if (!Number.isInteger(start) || start < 0) return null;
  return { start, end: Number.isInteger(end) && end >= start ? end : Number.NaN };
}

async function serveKbDocContent(
  kbId: string,
  docId: string,
  requestHeaders?: Headers,
): Promise<Response> {
  const response = await kernelFetch(`${docPath(kbId, docId)}/content`);
  const contentType = baseMime(response.headers.get("content-type"));
  if (response.status !== 200 || response.body === null) {
    await response.body?.cancel().catch(() => undefined);
    logKbDoc("WARN", "kb.doc.preview", {
      kbId,
      docId,
      contentType,
      errorClass: "KernelResponse",
      reason: reasonOfStatus(response.status),
      result: "denied",
    });
    return kbDocDeny(response.status === 404 ? 404 : response.status === 401 ? 403 : 502);
  }
  const filename = filenameFromDisposition(response.headers.get("content-disposition"));
  if (contentType === "application/pdf" || INLINE_IMAGE_MEDIA.has(contentType)) {
    // 与附件预览通道（uwork-preview:）同款响应形态：分块流、不带 content-length 与
    // content-disposition。Chromium 的 PDF 内置查看器只认这一形态——定长或带
    // attachment 处置头时，应用内只会出空壳（探针：同形态在独立窗口可正常渲染）。
    const headers: Record<string, string> = {
      "content-type": contentType,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    };
    const bytes = contentLengthOf(response);
    logKbDoc("INFO", "kb.doc.preview", {
      kbId,
      docId,
      contentType,
      ...(bytes === undefined ? {} : { bytes }),
      result: "streamed",
    });
    return new Response(response.body, { status: 200, headers });
  }
  if (contentType.startsWith("text/")) {
    const text = await response.text();
    logKbDoc("INFO", "kb.doc.preview", {
      kbId,
      docId,
      contentType,
      bytes: Buffer.byteLength(text, "utf8"),
      result: "rendered",
    });
    const html =
      contentType === "text/markdown"
        ? await renderMarkdownHtml(filename, text)
        : renderTextHtml(filename, text, languageOf(filename, contentType));
    return generatedPreviewResponse(html);
  }
  await response.body.cancel().catch(() => undefined);
  const textResult = await kernelJson(`${docPath(kbId, docId)}/text`);
  if (textResult.status === 200 && typeof textResult.body.text === "string") {
    const text = textResult.body.text;
    logKbDoc("INFO", "kb.doc.preview", {
      kbId,
      docId,
      contentType: "text/plain",
      bytes: Buffer.byteLength(text, "utf8"),
      result: "text_view",
    });
    return generatedPreviewResponse(renderTextHtml(filename, text, null));
  }
  logKbDoc("WARN", "kb.doc.preview", {
    kbId,
    docId,
    contentType,
    result: "denied",
    reason: "unsupported_type",
  });
  return kbDocDeny(404);
}

/** 请求 URL 的路径段（不含查询串，会话标识等敏感值不入日志）。 */
function pathOf(rawUrl: string): string {
  try {
    return new URL(rawUrl).pathname;
  } catch {
    return "";
  }
}

function handleKbDocRequest(request: { url: string; headers?: Headers }): Response | Promise<Response> {
  const parsed = parseKbDocUrl(request.url);
  if (parsed === null) {
    // URL 形状非法也要留痕：PDF 查看器二次取文档可能带不同变体，拦下时无痕会难查。
    logKbDoc("WARN", "kb.doc.preview", {
      kbId: "",
      docId: "",
      result: "denied",
      reason: `url_invalid ${pathOf(request.url)}`,
    });
    return kbDocDeny(400);
  }
  const session = kbDocSessions.get(parsed.sessionId);
  const now = Date.now();
  if (
    session === undefined ||
    session.kbId !== parsed.kbId ||
    session.docId !== parsed.docId
  ) {
    logKbDoc("WARN", "kb.doc.preview", {
      kbId: parsed.kbId,
      docId: parsed.docId,
      result: "denied",
      reason: "session_invalid",
    });
    return kbDocDeny(403);
  }
  if (session.expiresAt <= now) {
    kbDocSessions.delete(parsed.sessionId);
    logKbDoc("WARN", "kb.doc.preview", {
      kbId: parsed.kbId,
      docId: parsed.docId,
      result: "denied",
      reason: "session_expired",
    });
    return kbDocDeny(403);
  }
  // 按访问续期：PDF 查看器会分多次取流，固定到期时间会让长文档看到一半变成 403。
  session.expiresAt = now + KB_DOC_PREVIEW_TTL_MS;
  if (parsed.view === "text") return serveKbDocText(parsed.kbId, parsed.docId);
  return serveKbDocContent(parsed.kbId, parsed.docId, request.headers);
}

let kbDocSchemeRegistered = false;

/** app ready 前调用：uwork-kb-doc 注册为 privileged scheme（与 uwork-preview 同口径）。 */
export function registerKbDocScheme(): void {
  if (kbDocSchemeRegistered) return;
  kbDocSchemeRegistered = true;
  protocol.registerSchemesAsPrivileged([
    {
      scheme: "uwork-kb-doc",
      privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
    },
  ]);
}

/** app ready 后调用：挂接 uwork-kb-doc 受限预览流处理器。 */
export function registerKbDocStream(): void {
  protocol.handle("uwork-kb-doc", (request) => handleKbDocRequest(request));
}

async function downloadDocument(payload: unknown): Promise<Record<string, unknown>> {
  const ref = docRefOf(payload);
  if (ref === null) {
    return { saved: false, path: null, canceled: false, detail: "参数不完整" };
  }
  const response = await kernelFetch(`${docPath(ref.kbId, ref.docId)}/content`);
  const contentType = baseMime(response.headers.get("content-type"));
  if (response.status !== 200 || response.body === null) {
    const body = await readJsonBody(response);
    logKbDoc("WARN", "kb.doc.download", {
      kbId: ref.kbId,
      docId: ref.docId,
      contentType,
      errorClass: "KernelResponse",
      reason: reasonOfStatus(response.status),
      result: "failed",
    });
    return {
      saved: false,
      path: null,
      canceled: false,
      detail: detailMessage(body, "下载失败，请稍后重试"),
    };
  }
  const filename = filenameFromDisposition(response.headers.get("content-disposition"));
  let picked: { canceled: boolean; filePath?: string };
  try {
    picked = await dialog.showSaveDialog({
      title: "保存文档",
      defaultPath: path.join(app.getPath("downloads"), filename),
    });
  } catch (error) {
    await response.body.cancel().catch(() => undefined);
    logKbDoc("WARN", "kb.doc.download", {
      kbId: ref.kbId,
      docId: ref.docId,
      contentType,
      errorClass: errorNameOf(error),
      reason: "dialog_failed",
      result: "failed",
    });
    return { saved: false, path: null, canceled: false, detail: "保存失败，请重试" };
  }
  if (picked.canceled || picked.filePath === undefined || picked.filePath.length === 0) {
    await response.body.cancel().catch(() => undefined);
    logKbDoc("INFO", "kb.doc.download", {
      kbId: ref.kbId,
      docId: ref.docId,
      contentType,
      result: "canceled",
    });
    return { saved: false, path: null, canceled: true };
  }
  let bytes = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length;
      callback(null, chunk);
    },
  });
  try {
    const nodeBody = Readable.fromWeb(
      response.body as unknown as Parameters<typeof Readable.fromWeb>[0],
    );
    await pipeline(nodeBody, counter, createWriteStream(picked.filePath));
    logKbDoc("INFO", "kb.doc.download", {
      kbId: ref.kbId,
      docId: ref.docId,
      contentType,
      bytes,
      result: "saved",
    });
    return { saved: true, path: picked.filePath, canceled: false };
  } catch (error) {
    logKbDoc("WARN", "kb.doc.download", {
      kbId: ref.kbId,
      docId: ref.docId,
      contentType,
      errorClass: errorNameOf(error),
      reason: "write_failed",
      result: "failed",
    });
    return { saved: false, path: null, canceled: false, detail: "保存失败，请重试" };
  }
}

export function registerKbDocIpc(): void {
  ipcMain.handle("kb:removeDoc", async (_e, payload: unknown) => {
    const ref = docRefOf(payload);
    if (ref === null) return { status: 422, body: { detail: "参数不完整" } };
    return kernelJson(docPath(ref.kbId, ref.docId), { method: "DELETE" });
  });

  ipcMain.handle("kb:docText", async (_e, payload: unknown) => {
    const ref = docRefOf(payload);
    if (ref === null) return { status: 422, body: { detail: "参数不完整" } };
    return kernelJson(`${docPath(ref.kbId, ref.docId)}/text`);
  });

  ipcMain.handle("kb:retryDoc", async (_e, payload: unknown) => {
    const ref = docRefOf(payload);
    if (ref === null) return { status: 422, body: { detail: "参数不完整" } };
    return kernelJson(`${docPath(ref.kbId, ref.docId)}/retry`, { method: "POST" });
  });

  ipcMain.handle("kb:supportedTypes", async () =>
    kernelJson("/v1/kb/supported-content-types"),
  );

  ipcMain.handle("kb:download", (_e, payload: unknown) => downloadDocument(payload));

  ipcMain.handle("kb:openDocExternally", async (_e, payload: unknown) => {
    const ref = docRefOf(payload);
    if (ref === null) throw new Error("参数不完整");
    const response = await kernelFetch(`${docPath(ref.kbId, ref.docId)}/content`);
    if (response.status !== 200 || response.body === null) {
      await response.body?.cancel().catch(() => undefined);
      logKbDoc("WARN", "kb.doc.open_external", {
        kbId: ref.kbId,
        docId: ref.docId,
        reason: reasonOfStatus(response.status),
        result: "failed",
      });
      return { status: 502, body: { detail: "读取原件失败，请稍后重试" } };
    }
    // 原件按原文件名落一份临时副本再交系统默认应用打开（PDF 用系统阅读器看原始排版）；
    // 字节只在本机，不进渲染层内存。
    const filename = filenameFromDisposition(response.headers.get("content-disposition"));
    const dir = path.join(app.getPath("temp"), "uwork-kb-open");
    mkdirSync(dir, { recursive: true });
    const target = path.join(dir, `${Date.now()}-${filename}`);
    await pipeline(
      Readable.fromWeb(response.body as import("node:stream/web").ReadableStream),
      createWriteStream(target),
    );
    const failure = await shell.openPath(target);
    logKbDoc(failure === "" ? "INFO" : "WARN", "kb.doc.open_external", {
      kbId: ref.kbId,
      docId: ref.docId,
      ...(failure === "" ? {} : { reason: "open_failed" }),
      result: failure === "" ? "opened" : "failed",
    });
    return failure === ""
      ? { status: 200, body: { ok: true } }
      : { status: 500, body: { detail: "无法打开文件，请稍后重试" } };
  });

  ipcMain.handle("kb:previewDoc", (_e, payload: unknown) => {
    const ref = docRefOf(payload);
    if (ref === null) throw new Error("参数不完整");
    const now = Date.now();
    purgeExpiredSessions(now);
    const sessionId = randomUUID();
    const expiresAt = now + KB_DOC_PREVIEW_TTL_MS;
    kbDocSessions.set(sessionId, {
      kbId: ref.kbId,
      docId: ref.docId,
      expiresAt,
    });
    logKbDoc("INFO", "kb.doc.preview_session", {
      kbId: ref.kbId,
      docId: ref.docId,
      result: "issued",
    });
    return {
      url: previewUrlOf(ref.kbId, ref.docId, sessionId),
      expires_at: new Date(expiresAt).toISOString(),
    };
  });
}
