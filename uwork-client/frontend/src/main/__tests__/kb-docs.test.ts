import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  protocolHandlers: new Map<string, (request: { url: string }) => unknown>(),
  privilegedSchemes: [] as Array<Record<string, unknown>>,
  request: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(),
  showSaveDialog: vi.fn(),
  openPath: vi.fn<(target: string) => Promise<string>>(),
  tempRoot: "",
  logs: [] as Array<{
    level: string;
    logger: string;
    event: string;
    fields: Record<string, unknown>;
  }>,
}));

vi.mock("electron", () => ({
  app: {
    getPath: (name: string) => (name === "temp" ? mocks.tempRoot : "/tmp/uwork-test-downloads"),
  },
  BrowserWindow: class {},
  dialog: { showSaveDialog: mocks.showSaveDialog },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      mocks.handlers.set(channel, handler);
    },
  },
  protocol: {
    registerSchemesAsPrivileged: (schemes: Array<Record<string, unknown>>) => {
      mocks.privilegedSchemes.push(...schemes);
    },
    handle: (scheme: string, handler: (request: { url: string }) => unknown) => {
      mocks.protocolHandlers.set(scheme, handler);
    },
  },
  shell: { openPath: mocks.openPath },
}));

vi.mock("../auth", () => ({
  activeAccountId: () => "account-a",
  supervisor: {
    request: mocks.request,
    ticket: () => "ticket",
  },
}));

vi.mock("../logging", () => ({
  mainLog: (
    level: string,
    logger: string,
    event: string,
    fields: Record<string, unknown> = {},
  ) => {
    mocks.logs.push({ level, logger, event, fields });
  },
}));

import { registerKbIpc } from "../kb";
import { registerKbDocIpc } from "../kb-docs";
import { registerPreviewScheme, registerPreviewStream } from "../attachments";

function jsonResponse(status: number, body: Record<string, unknown> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function invoke(
  channel: string,
  ...args: unknown[]
): Promise<Record<string, unknown>> {
  const handler = mocks.handlers.get(channel);
  if (handler === undefined) throw new Error(`未注册 ${channel}`);
  return (await handler({}, ...args)) as Record<string, unknown>;
}

async function protocolFetch(url: string): Promise<Response> {
  const handler = mocks.protocolHandlers.get("uwork-preview");
  if (handler === undefined) throw new Error("未注册 uwork-preview 处理器");
  return (await handler({ url })) as Response;
}

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "uwork-kb-docs-test-"));
  tempDirs.push(dir);
  return dir;
}

beforeEach(() => {
  mocks.handlers.clear();
  mocks.protocolHandlers.clear();
  mocks.logs.length = 0;
  mocks.request.mockReset();
  mocks.showSaveDialog.mockReset();
  mocks.openPath.mockReset().mockResolvedValue("");
  mocks.tempRoot = tempDir();
  registerKbIpc();
  registerKbDocIpc();
  registerPreviewStream();
});

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe("uwork-preview（host kb）统一受限预览协议", () => {
  it("统一协议 app ready 前注册为 privileged scheme（标准/安全/fetch/跨源/流），不注册 uwork-kb-doc", () => {
    registerPreviewScheme();
    const scheme = mocks.privilegedSchemes.find((item) => item.scheme === "uwork-preview");
    expect(scheme).toBeDefined();
    expect(scheme?.privileges).toEqual({
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    });
    expect(mocks.privilegedSchemes.find((item) => item.scheme === "uwork-kb-doc")).toBeUndefined();
  });

  it("bind 会话到 kb_id+doc_id：篡改路径或会话一律拒绝", async () => {
    const issued = await invoke("kb:previewDoc", { kb_id: "kb-1", doc_id: "doc-1" });
    const url = String(issued.url);
    expect(url.startsWith("uwork-preview://kb/kb-1/doc-1?session=")).toBe(true);
    expect(typeof issued.expires_at).toBe("string");

    const tamperedDoc = await protocolFetch(url.replace("/doc-1?", "/doc-2?"));
    expect(tamperedDoc.status).toBe(403);
    const tamperedSession = await protocolFetch(url.replace(/session=[^&]+/, "session=bad"));
    expect(tamperedSession.status).toBe(403);
    const otherHost = await protocolFetch(url.replace("uwork-preview://kb/", "uwork-preview://other/"));
    expect(otherHost.status).toBe(403);
  });

  it("主进程只回原件字节与安全响应头（不再生成预览 HTML）", async () => {
    const bytes = new TextEncoder().encode("# 标题\n\n<script>alert(1)</script>");
    mocks.request.mockResolvedValue(
      new Response(bytes, {
        status: 200,
        headers: {
          "content-type": "text/markdown; charset=utf-8",
          "content-disposition": "inline; filename*=UTF-8''note.md",
        },
      }),
    );
    const issued = await invoke("kb:previewDoc", { kb_id: "kb-1", doc_id: "doc-1" });
    const fetched = await protocolFetch(String(issued.url));
    expect(fetched.status).toBe(200);
    expect(fetched.headers.get("content-type")).toBe("text/markdown");
    expect(fetched.headers.get("cache-control")).toBe("no-store");
    expect(fetched.headers.get("x-content-type-options")).toBe("nosniff");
    const body = new TextDecoder().decode(new Uint8Array(await fetched.arrayBuffer()));
    expect(body).toContain("<script>alert(1)</script>");
    expect(body).not.toContain("<html");
  });

  it("PDF 原件流式返回且带 nosniff；文字视图走 /text 返回 text/plain", async () => {
    const pdfBytes = new Uint8Array([37, 80, 68, 70, 45, 49]);
    mocks.request.mockImplementation(async (url, init) => {
      if (url.endsWith("/content")) {
        return new Response(pdfBytes, {
          status: 200,
          headers: {
            "content-type": "application/pdf",
            "content-length": String(pdfBytes.byteLength),
            "content-disposition": "inline; filename*=UTF-8''report.pdf",
          },
        });
      }
      if (url.endsWith("/text")) {
        expect(init?.method).toBe("GET");
        return jsonResponse(200, { text: "第一行 <script>x</script>", text_size: 23 });
      }
      return jsonResponse(404, { detail: { code: "KB_DOC_NOT_FOUND" } });
    });
    const issued = await invoke("kb:previewDoc", { kb_id: "kb-1", doc_id: "doc-1" });
    const fetched = await protocolFetch(String(issued.url));
    expect(fetched.status).toBe(200);
    expect(fetched.headers.get("content-type")).toBe("application/pdf");
    expect(fetched.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new Uint8Array(await fetched.arrayBuffer())).toEqual(pdfBytes);

    const textView = await protocolFetch(`${String(issued.url)}&view=text`);
    expect(textView.status).toBe(200);
    expect(textView.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(textView.headers.get("x-content-type-options")).toBe("nosniff");
    const body = await textView.text();
    expect(body).toBe("第一行 <script>x</script>");
  });

  it("文本视图不可用时显式拒绝且日志零正文", async () => {
    mocks.request.mockImplementation(async (url) => {
      if (url.endsWith("/content")) {
        return new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { "content-type": "application/zip" },
        });
      }
      if (url.endsWith("/text")) {
        return jsonResponse(404, {
          detail: { code: "KB_DOC_TEXT_UNAVAILABLE", message: "此格式暂不支持在线查看" },
        });
      }
      return jsonResponse(404, {});
    });
    const issued = await invoke("kb:previewDoc", { kb_id: "kb-1", doc_id: "doc-1" });
    const raw = await protocolFetch(String(issued.url));
    expect(raw.status).toBe(200);
    expect(raw.headers.get("content-type")).toBe("application/zip");
    const textView = await protocolFetch(`${String(issued.url)}&view=text`);
    expect(textView.status).toBe(404);
    expect(JSON.stringify(mocks.logs)).not.toContain("secret-doc-name");
    expect(JSON.stringify(mocks.logs)).not.toContain("doc-1-secret-body");
  });
});

describe("知识库文档主进程 IPC", () => {
  it("kb:update 只传 name（不接受 description）；createReadiness 只回布尔", async () => {
    mocks.request.mockImplementation(async (url, init) => {
      if (url === "/v1/kb/kb-1" && init?.method === "PATCH") {
        expect(init.body).toBe(JSON.stringify({ name: "新名" }));
        return jsonResponse(200, {
          kb_id: "kb-1",
          name: "新名",
          description: "自动简介",
          created_at: "2026-12-24T00:00:00Z",
        });
      }
      if (url === "/v1/model-defaults") {
        return jsonResponse(200, {
          version: 2,
          embedding_model: {
            model_id: "secret-embedding-model",
            label: "隐藏模型",
            source: "platform",
            available: true,
            dimensions: 1536,
          },
        });
      }
      return jsonResponse(404, {});
    });
    const updated = await invoke("kb:update", {
      kb_id: "kb-1",
      name: "新名",
      description: "手写简介",
    });
    expect(updated.status).toBe(200);
    expect(updated.body).toEqual({
      kb_id: "kb-1",
      name: "新名",
      description: "自动简介",
      created_at: "2026-12-24T00:00:00Z",
    });
    const readiness = await invoke("kb:createReadiness");
    expect(readiness).toEqual({ ready: true });
    expect(JSON.stringify(readiness)).not.toContain("secret-embedding-model");
  });

  it("createReadiness 读取失败时抛错，不把传输失败当成未就绪", async () => {
    mocks.request.mockResolvedValue(jsonResponse(503, { detail: "内核未启动或不可达" }));
    await expect(invoke("kb:createReadiness")).rejects.toThrow();
  });

  it("文档 JSON 通道代理内核端点", async () => {
    mocks.request.mockImplementation(async (url, init) => {
      if (url === "/v1/kb/kb-1/docs/doc-1" && init?.method === "DELETE") {
        return jsonResponse(200, { doc_id: "doc-1" });
      }
      if (url === "/v1/kb/kb-1/docs/doc-1/text") {
        return jsonResponse(200, { text: "正文", text_size: 6 });
      }
      if (url === "/v1/kb/kb-1/docs/doc-1/retry" && init?.method === "POST") {
        return jsonResponse(200, { doc_id: "doc-2", state: "processing" });
      }
      if (url === "/v1/kb/supported-content-types") {
        return jsonResponse(200, {
          media_types: ["text/markdown"],
          extensions: [".md"],
        });
      }
      return jsonResponse(404, {});
    });
    expect(await invoke("kb:removeDoc", { kb_id: "kb-1", doc_id: "doc-1" })).toEqual({
      status: 200,
      body: { doc_id: "doc-1" },
    });
    expect(await invoke("kb:docText", { kb_id: "kb-1", doc_id: "doc-1" })).toEqual({
      status: 200,
      body: { text: "正文", text_size: 6 },
    });
    expect(await invoke("kb:retryDoc", { kb_id: "kb-1", doc_id: "doc-1" })).toEqual({
      status: 200,
      body: { doc_id: "doc-2", state: "processing" },
    });
    expect(await invoke("kb:supportedTypes")).toEqual({
      status: 200,
      body: { media_types: ["text/markdown"], extensions: [".md"] },
    });
  });

  it("kb:download 经保存对话框流式写盘，落盘字节与原件一致且日志零正文零路径", async () => {
    const bytes = Buffer.from("下载原件字节-0123456789", "utf8");
    mocks.request.mockResolvedValue(
      new Response(bytes, {
        status: 200,
        headers: {
          "content-type": "text/markdown; charset=utf-8",
          "content-length": String(bytes.byteLength),
          "content-disposition": "attachment; filename*=UTF-8''%E6%8A%A5%E5%91%8A.md",
        },
      }),
    );
    const dir = tempDir();
    const target = path.join(dir, "保存结果.md");
    mocks.showSaveDialog.mockResolvedValue({ canceled: false, filePath: target });
    const result = await invoke("kb:download", { kb_id: "kb-1", doc_id: "doc-1" });
    expect(result).toEqual({ saved: true, path: target, canceled: false });
    expect(readFileSync(target).equals(bytes)).toBe(true);
    expect(mocks.showSaveDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultPath: expect.stringContaining("报告.md") as unknown,
      }),
    );
    const downloadLog = mocks.logs.find((item) => item.event === "kb.doc.download");
    expect(downloadLog?.fields).toMatchObject({
      kb_id: "kb-1",
      doc_id: "doc-1",
      content_type: "text/markdown",
      bytes: bytes.byteLength,
      result: "saved",
    });
    const serializedLogs = JSON.stringify(mocks.logs);
    expect(serializedLogs).not.toContain("报告.md");
    expect(serializedLogs).not.toContain(target);
    expect(serializedLogs).not.toContain("下载原件字节");
  });

  it("kb:download 取消时不落盘且不记失败", async () => {
    const bytes = Buffer.from("取消测试", "utf8");
    mocks.request.mockResolvedValue(
      new Response(bytes, {
        status: 200,
        headers: {
          "content-type": "text/plain",
          "content-disposition": "inline; filename*=UTF-8''a.txt",
        },
      }),
    );
    mocks.showSaveDialog.mockResolvedValue({ canceled: true, filePath: undefined });
    const dir = tempDir();
    const target = path.join(dir, "never.txt");
    const result = await invoke("kb:download", { kb_id: "kb-1", doc_id: "doc-1" });
    expect(result).toEqual({ saved: false, path: null, canceled: true });
    expect(existsSync(target)).toBe(false);
    const downloadLog = mocks.logs.find((item) => item.event === "kb.doc.download");
    expect(downloadLog?.fields).toMatchObject({ result: "canceled" });
  });

  it("kb:openDocExternally 临时副本文件名净化并清理过期副本", async () => {
    const openDir = path.join(mocks.tempRoot, "uwork-kb-open");
    mkdirSync(openDir, { recursive: true });
    const stale = path.join(openDir, "stale.pdf");
    const recent = path.join(openDir, "recent.pdf");
    writeFileSync(stale, "old");
    writeFileSync(recent, "new");
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000);
    utimesSync(stale, old, old);
    mocks.request.mockResolvedValue(
      new Response(Buffer.from("%PDF-1"), {
        status: 200,
        headers: {
          "content-type": "application/pdf",
          "content-disposition": "inline; filename*=UTF-8''..%2F..%2Freport%00%2Fevil.pdf",
        },
      }),
    );
    const result = await invoke("kb:openDocExternally", { kb_id: "kb-1", doc_id: "doc-1" });
    expect(result).toEqual({ status: 200, body: { ok: true } });
    const pushed = mocks.openPath.mock.calls[0]?.[0] ?? "";
    expect(path.dirname(pushed)).toBe(openDir);
    expect(path.basename(pushed).endsWith("-evil.pdf")).toBe(true);
    expect(existsSync(pushed)).toBe(true);
    const names = readdirSync(openDir).sort();
    expect(names).not.toContain("stale.pdf");
    expect(names).toContain("recent.pdf");
    expect(names.some((name) => name.endsWith("-evil.pdf"))).toBe(true);
  });

  it("kb:importDocs 只传 files（无 confirmed_disclosure），kb:disclosure 通道退役", async () => {
    mocks.request.mockResolvedValue(jsonResponse(200, { runs: [{ doc_id: "new-1", state: "processing" }] }));
    const result = await invoke(
      "kb:importDocs",
      "kb-1",
      [{ filename: "note.md", content: "aGVsbG8=" }],
    );
    expect(result.status).toBe(200);
    const [url, init] = mocks.request.mock.calls[0] ?? [];
    expect(url).toBe("/v1/kb/kb-1/import");
    expect(JSON.parse(String(init?.body))).toEqual({
      files: [{ filename: "note.md", content_b64: "aGVsbG8=" }],
    });
    expect(mocks.handlers.get("kb:disclosure")).toBeUndefined();
  });
});
