import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { BrowserWindow, ipcMain } from "electron";
import { KernelSupervisor } from "./kernel";
import { registerChatIpc } from "./chat";

const ACCOUNT = "smokeacctabc";
const MODEL = "smoke-model";

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

async function jsonBody(request: NodeJS.ReadableStream): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
}

function sendJson(response: import("node:http").ServerResponse, body: unknown, status = 200): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

function structuredArgs(schema: Record<string, unknown>): string {
  const properties = (schema.properties ?? {}) as Record<string, { type?: string }>;
  return JSON.stringify(Object.fromEntries(Object.entries(properties).map(([key, value]) => [
    key,
    value.type === "integer" || value.type === "number" ? 1 : value.type === "boolean" ? true : "冒烟标题",
  ])));
}

function completionChunk(delta: Record<string, unknown>, finishReason: string | null = null): string {
  const choice: Record<string, unknown> = { index: 0, delta };
  if (finishReason !== null) choice.finish_reason = finishReason;
  return `data: ${JSON.stringify({ id: "chatcmpl-smoke", object: "chat.completion.chunk", created: 0, model: MODEL, choices: [choice] })}\n\n`;
}

async function fakeUpstream(readTarget: string): Promise<Server> {
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (request.method === "GET" && url.pathname === "/api/v1/models") {
        sendJson(response, [{ model_id: MODEL, label: "冒烟模型", model_class: "openai_chat", status: "active", is_available: true }]);
        return;
      }
      if (url.pathname === "/api/v1/me/organization") {
        sendJson(response, { code: "ORG_NOT_FOUND" }, 404);
        return;
      }
      if (url.pathname === "/api/v1/me/capability-preferences") {
        sendJson(response, { defaults: {}, overrides: {} });
        return;
      }
      if (url.pathname === "/api/v1/diagnostics/events") {
        sendJson(response, {});
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/v1/billing/rounds") {
        const body = await jsonBody(request);
        sendJson(response, { reply_id: String(body.reply_id), model_id: MODEL, rules_version: 1, rate_version: 1 });
        return;
      }
      if (request.method === "POST" && /^\/api\/v1\/billing\/rounds\/[^/]+\/checkpoint$/.test(url.pathname)) {
        sendJson(response, { should_stop: false });
        return;
      }
      if (request.method === "POST" && /^\/api\/v1\/billing\/rounds\/[^/]+\/close$/.test(url.pathname)) {
        sendJson(response, {});
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/v1/model-gateway/v1/chat/completions") {
        const body = await jsonBody(request);
        const messages = Array.isArray(body.messages) ? body.messages as Array<{ role?: string }> : [];
        const tools = Array.isArray(body.tools) ? body.tools as Array<{ function?: { name?: string; parameters?: Record<string, unknown> } }> : [];
        const structured = tools.length === 1 && tools[0].function?.name === "generate_structured_output";
        response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
        if (structured) {
          response.write(completionChunk({ tool_calls: [{ index: 0, id: "call-title", type: "function", function: {
            name: "generate_structured_output",
            arguments: structuredArgs(tools[0].function?.parameters ?? {}),
          } }] }));
        } else if (!messages.some((message) => message.role === "tool")) {
          response.write(completionChunk({ tool_calls: [{ index: 0, id: "call-read", type: "function", function: {
            name: "Read",
            arguments: JSON.stringify({ file_path: readTarget }),
          } }] }));
        } else {
          response.write(completionChunk({ role: "assistant", content: "真实内核工具帧渲染通过" }));
        }
        response.write(completionChunk({}, "stop"));
        response.end("data: [DONE]\n\n");
        return;
      }
      sendJson(response, { code: "NOT_FOUND" }, 404);
    } catch (error) {
      sendJson(response, { code: "SMOKE_UPSTREAM_ERROR", message: String(error) }, 500);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return server;
}

function serverOrigin(server: Server): string {
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("仿真上游未监听端口");
  return `http://127.0.0.1:${address.port}`;
}

function registerSmokeQueries(): void {
  ipcMain.handle("settings:models", () => ({
    overlay_available: true,
    models: [{
      model_id: MODEL, model_class: "openai_chat", label: "冒烟模型", status: "active",
      context_size: 128000, output_size: 8192, supports_thinking: false, thinking_forced: false,
      budget_only: false, is_available: true, unavailable_reason: null, display_group: "冒烟",
      sort_order: 0, default_level: "off", default_window_tokens: 102400, level_map: {},
      thinking_ineffective_risk: false, price: null, slider_bounds: null, level_labels: {}, has_official_card: true,
    }],
  }));
  ipcMain.handle("settings:getLastModel", () => ({ model_id: MODEL }));
  ipcMain.handle("settings:setLastModel", () => ({ ok: true }));
  ipcMain.handle("workspace:list", () => ({ status: 200, body: { spaces: [] } }));
  ipcMain.handle("org:me", () => ({ status: 200, body: { organization: null } }));
  ipcMain.handle("billing:pricing", () => ({ status: 200, body: { models: [], upcoming: [] } }));
  ipcMain.handle("billing:ledger", () => ({ status: 200, body: { page: 0, size: 20, total: 0, items: [] } }));
}

async function waitFor(win: BrowserWindow, expression: string, timeout = 30000): Promise<void> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await win.webContents.executeJavaScript(`Boolean(${expression})`, true)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`聊天冒烟等待超时：${expression}`);
}

export async function runChatSmoke(): Promise<boolean> {
  const workdir = mkdtempSync(path.join(tmpdir(), "uwork-chat-smoke-"));
  const readTarget = path.join(workdir, "smoke-note.txt");
  writeFileSync(readTarget, "真实内核工具帧冒烟样本", "utf8");
  const upstream = await fakeUpstream(readTarget);
  const origin = serverOrigin(upstream);
  const previousDataRoot = process.env.UWORK_DATA_ROOT;
  const previousServerUrl = process.env.UWORK_SERVER_URL;
  process.env.UWORK_DATA_ROOT = workdir;
  process.env.UWORK_SERVER_URL = origin;
  const supervisor = new KernelSupervisor();
  let win: BrowserWindow | null = null;
  const consoleErrors: string[] = [];
  try {
    await supervisor.start(ACCOUNT, { loginToken: "smoke-login-token", gatewayToken: "smoke-gateway-token" });
    const headers = { "content-type": "application/json", "x-uwork-kernel-ticket": supervisor.ticket(ACCOUNT) };
    const device = await supervisor.request("/v1/device/identity", {
      method: "POST",
      headers,
      body: JSON.stringify({ account_id: ACCOUNT, device_id: "smokedev00001", public_key_fingerprint: "ab".repeat(32) }),
    });
    assert(device.ok, `隔离设备登记失败（${device.status}）`);
    registerSmokeQueries();
    registerChatIpc(() => win, {
      activeAccountId: () => ACCOUNT,
      request: async (url, init) => {
        const response = await supervisor.request(url, init);
        if (!response.ok) console.error(`SMOKE_HTTP ${init?.method ?? "GET"} ${url} ${response.status} ${await response.clone().text()}`);
        return response;
      },
      ticket: (accountId) => supervisor.ticket(accountId),
    });
    win = new BrowserWindow({
      show: true,
      width: 1280,
      height: 900,
      webPreferences: {
        preload: path.join(__dirname, "..", "preload", "index.js"),
        nodeIntegration: false,
        contextIsolation: true,
      },
    });
    win.webContents.on("console-message", (event) => {
      if (event.level === "error") consoleErrors.push(event.message);
    });
    await win.loadFile(path.join(__dirname, "..", "chat-smoke", "index.html"));
    try {
      await waitFor(win, `document.querySelector("textarea") && !document.querySelector("textarea").disabled`);
    } catch (error) {
      const diagnostics = await win.webContents.executeJavaScript(`({ text: document.body.innerText, html: document.body.innerHTML.slice(0, 2000) })`, true);
      throw new Error(`${String(error)}；窗口诊断=${JSON.stringify(diagnostics)}；控制台=${consoleErrors.join("；")}`);
    }
    await win.webContents.executeJavaScript(`(() => {
      const textarea = document.querySelector("textarea");
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(textarea, "请读取冒烟样本并给出结论");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
      textarea.focus();
    })()`, true);
    win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Enter" });
    win.webContents.sendInputEvent({ type: "keyUp", keyCode: "Enter" });
    try {
      await waitFor(win, `document.body.innerText.includes("真实内核工具帧渲染通过")`);
    } catch (error) {
      const diagnostics = await win.webContents.executeJavaScript(`({ text: document.body.innerText, events: window.__chatSmokeEvents })`, true);
      throw new Error(`${String(error)}；窗口诊断=${JSON.stringify(diagnostics)}；控制台=${consoleErrors.join("；")}`);
    }
    const rendered = await win.webContents.executeJavaScript(`({
      tool: document.body.innerText.includes("Read"),
      final: document.body.innerText.includes("真实内核工具帧渲染通过"),
      crashed: document.body.innerText.includes("界面暂时无法显示") || document.body.innerText.includes("对话暂时无法显示"),
      route: document.querySelector(".uw-chat-title")?.textContent,
    })`, true) as { tool: boolean; final: boolean; crashed: boolean; route: string | null };
    assert(rendered.tool, "真实工具调用未渲染");
    assert(rendered.final, "真实最终文本未渲染");
    assert(!rendered.crashed, "对话页触发错误边界");
    assert(consoleErrors.length === 0, `窗口控制台错误：${consoleErrors.join("；")}`);
    const image = await win.webContents.capturePage();
    const reportDir = path.resolve(__dirname, "../../../../docs/reports/assets/client-ui-systematic-remediation-2026-11");
    writeFileSync(path.join(reportDir, "electron-chat-smoke.png"), image.toPNG());
    writeFileSync(path.join(reportDir, "electron-chat-smoke.json"), `${JSON.stringify({
      account_runtime: "isolated",
      kernel: "real",
      preload_ipc: "real",
      upstream: "simulated-openai-compatible",
      rendered,
      console_errors: consoleErrors,
      screenshot: "electron-chat-smoke.png",
    }, null, 2)}\n`);
    console.log(`SMOKE_PASS chat tool=${rendered.tool} final=${rendered.final} route=${rendered.route ?? "会话已建立"}`);
    return true;
  } finally {
    win?.destroy();
    await supervisor.stop();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
    if (previousDataRoot === undefined) delete process.env.UWORK_DATA_ROOT;
    else process.env.UWORK_DATA_ROOT = previousDataRoot;
    if (previousServerUrl === undefined) delete process.env.UWORK_SERVER_URL;
    else process.env.UWORK_SERVER_URL = previousServerUrl;
    rmSync(workdir, { recursive: true, force: true });
  }
}
