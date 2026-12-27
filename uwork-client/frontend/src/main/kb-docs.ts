/**
 * 知识库文档操作主进程面（US-CLI-205/207；§8.13／§11.7／§11.18.2）：
 * renderer → preload → main → 内核本地 /v1/kb 文档端点族；原件字节流只在主进程
 * 消费（下载写盘、系统打开与统一 uwork-preview 受限预览协议 host kb），不生成预览 HTML。
 * 零正文：日志只记 kb_id／doc_id、内容类型、字节数与结果，不落文档名、正文与保存路径。
 */

import { createWriteStream, mkdirSync, readdirSync, statSync, unlinkSync } from "node:fs";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { app, dialog, ipcMain, shell } from "electron";
import { activeAccountId, supervisor } from "./auth";
import { issueKbPreviewSession } from "./attachments";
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

interface KernelInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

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
  const headers: Record<string, string> = { ...(init?.headers ?? {}) };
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

const KB_OPEN_TEMP_TTL_MS = 24 * 60 * 60 * 1000;
const KB_OPEN_MAX_NAME_CHARS = 120;

/** 临时副本文件名净化：仅取 basename、剥路径分隔与控制字符、保留扩展名并限长。 */
function sanitizeTempFilename(value: string): string {
  const base = path
    .basename(value)
    .replace(/[\\/\u0000-\u001f\u007f]/g, "_")
    .trim();
  if (base === "" || base === "." || base === "..") return "document";
  if (base.length <= KB_OPEN_MAX_NAME_CHARS) return base;
  const ext = path.extname(base).slice(0, 24);
  const stem = base.slice(0, KB_OPEN_MAX_NAME_CHARS - ext.length);
  return `${stem}${ext}`;
}

function purgeOldOpenTempFiles(dir: string): void {
  const cutoff = Date.now() - KB_OPEN_TEMP_TTL_MS;
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const target = path.join(dir, entry.name);
      try {
        if (statSync(target).mtimeMs < cutoff) unlinkSync(target);
      } catch {
        // 单项清理失败不影响打开
      }
    }
  } catch {
    // 目录不可读时跳过清理
  }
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
    const filename = sanitizeTempFilename(
      filenameFromDisposition(response.headers.get("content-disposition")),
    );
    const dir = path.join(app.getPath("temp"), "uwork-kb-open");
    mkdirSync(dir, { recursive: true });
    purgeOldOpenTempFiles(dir);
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
    return issueKbPreviewSession(ref.kbId, ref.docId);
  });
}
