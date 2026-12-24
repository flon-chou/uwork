import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  protocolHandlers: new Map<string, (request: { url: string }) => unknown>(),
  privilegedSchemes: [] as Array<Record<string, unknown>>,
  request: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(),
  showSaveDialog: vi.fn(),
  logs: [] as Array<{
    level: string;
    logger: string;
    event: string;
    fields: Record<string, unknown>;
  }>,
}));

vi.mock("electron", () => ({
  app: { getPath: () => "/tmp/uwork-test-downloads" },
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
  shell: {},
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
import {
  registerKbDocIpc,
  registerKbDocScheme,
  registerKbDocStream,
} from "../kb-docs";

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
  const handler = mocks.protocolHandlers.get("uwork-kb-doc");
  if (handler === undefined) throw new Error("未注册 uwork-kb-doc 处理器");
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
  registerKbIpc();
  registerKbDocIpc();
  registerKbDocStream();
});

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe("uwork-kb-doc 受限预览协议", () => {
  it("app ready 前注册为 privileged scheme（标准/安全/fetch/流）", () => {
    registerKbDocScheme();
    const scheme = mocks.privilegedSchemes.find((item) => item.scheme === "uwork-kb-doc");
    expect(scheme).toBeDefined();
    expect(scheme?.privileges).toEqual({
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
    });
  });

  it("bind 会话到 kb_id+doc_id：篡改路径或会话一律拒绝", async () => {
    const issued = await invoke("kb:previewDoc", { kb_id: "kb-1", doc_id: "doc-1" });
    const url = String(issued.url);
    expect(url.startsWith("uwork-kb-doc://doc/kb-1/doc-1?session=")).toBe(true);
    expect(typeof issued.expires_at).toBe("string");

    const tamperedDoc = await protocolFetch(url.replace("/doc-1?", "/doc-2?"));
    expect(tamperedDoc.status).toBe(403);
    const tamperedSession = await protocolFetch(url.replace(/session=[^&]+/, "session=bad"));
    expect(tamperedSession.status).toBe(403);
    const otherHost = await protocolFetch(url.replace("uwork-kb-doc://doc/", "uwork-kb-doc://attachment/"));
    expect(otherHost.status).toBe(400);
  });

  it("Markdown 预览由 main 渲染为静态 HTML：CSP 禁脚本、nosniff、正文转义", async () => {
    mocks.request.mockResolvedValue(
      new Response("# 标题\n\n<script>alert(1)</script>\n\n- 列表", {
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
    expect(fetched.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(fetched.headers.get("content-security-policy")).toContain("script-src 'none'");
    expect(fetched.headers.get("x-content-type-options")).toBe("nosniff");
    const body = await fetched.text();
    expect(body).toContain("<h1");
    expect(body).toContain("标题");
    expect(body).not.toContain("<script");
    expect(body).toContain("&lt;script&gt;");
  });

  it("PDF 原件流式返回且带 nosniff；文本视图走 /text 并转义", async () => {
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
    expect(textView.headers.get("content-security-policy")).toContain("script-src 'none'");
    const body = await textView.text();
    expect(body).toContain("第一行");
    expect(body).not.toContain("<script>");
    expect(body).toContain("&lt;script&gt;");
  });

  it("不支持的格式且无文本视图时显式拒绝，不落正文日志", async () => {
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
    const denied = await protocolFetch(String(issued.url));
    expect(denied.status).toBe(404);
    expect(JSON.stringify(mocks.logs)).not.toContain("secret-doc-name");
    expect(JSON.stringify(mocks.logs)).not.toContain("doc-1-secret-body");
  });
});

describe("知识库文档主进程 IPC", () => {
  it("kb:update 走 PATCH 并透传用户可见字段；createReadiness 只回布尔", async () => {
    mocks.request.mockImplementation(async (url, init) => {
      if (url === "/v1/kb/kb-1" && init?.method === "PATCH") {
        expect(init.body).toBe(JSON.stringify({ name: "新名", description: "简介" }));
        return jsonResponse(200, {
          kb_id: "kb-1",
          name: "新名",
          description: "简介",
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
      description: "简介",
    });
    expect(updated.status).toBe(200);
    expect(updated.body).toEqual({
      kb_id: "kb-1",
      name: "新名",
      description: "简介",
      created_at: "2026-12-24T00:00:00Z",
    });
    const readiness = await invoke("kb:createReadiness");
    expect(readiness).toEqual({ ready: true });
    expect(JSON.stringify(readiness)).not.toContain("secret-embedding-model");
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

  it("kb:docContent 在主进程消费原件流，不回渲染层正文", async () => {
    const body = "SECRET-DOC-CONTENT";
    mocks.request.mockResolvedValue(
      new Response(body, {
        status: 200,
        headers: { "content-type": "text/plain; charset=utf-8" },
      }),
    );
    const result = await invoke("kb:docContent", { kb_id: "kb-1", doc_id: "doc-1" });
    expect(result).toEqual({ status: 200, body: { ok: true } });
    expect(JSON.stringify(result)).not.toContain(body);
    const contentLog = mocks.logs.find((item) => item.event === "kb.doc.content");
    expect(contentLog?.fields).toMatchObject({
      kb_id: "kb-1",
      doc_id: "doc-1",
      content_type: "text/plain",
      bytes: body.length,
      result: "consumed",
    });
    expect(JSON.stringify(mocks.logs)).not.toContain(body);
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
});
