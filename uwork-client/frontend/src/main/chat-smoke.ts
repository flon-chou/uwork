import { createServer, type Server } from "node:http";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { BrowserWindow, ipcMain } from "electron";
import { KernelSupervisor } from "./kernel";
import { registerChatIpc } from "./chat";
import { registerAttachmentIpc } from "./attachments";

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
      price: null, slider_bounds: null, level_labels: {}, has_official_card: true,
    }],
  }));
  ipcMain.handle("settings:getLastModel", () => ({ model_id: MODEL }));
  ipcMain.handle("settings:setLastModel", () => ({ ok: true }));
  ipcMain.handle("settings:getLastPermissionMode", () => ({ permission_mode: "accept_edits" }));
  ipcMain.handle("settings:setLastPermissionMode", () => ({ ok: true }));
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
    registerAttachmentIpc(() => win);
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
    const smokeShotDir = path.resolve(__dirname, "../../../../docs/test-evidence");
    mkdirSync(smokeShotDir, { recursive: true });
    try {
      await waitFor(win, `document.querySelector('[contenteditable="true"]')`);
    // 修正轮 3：U6 空态左对齐断言＋浅/深新建任务页截图。
    const alignDraft = await win.webContents.executeJavaScript(
      `getComputedStyle(document.querySelector('[contenteditable="true"]')).textAlign`, true) as string;
    assert(alignDraft === "left", `词槽内容面未左对齐：${alignDraft}`);
    writeFileSync(path.join(smokeShotDir, "fix3-draft-light.png"), (await win.webContents.capturePage()).toPNG());
    await win.webContents.executeJavaScript(`document.documentElement.setAttribute("data-uw-brightness", "dark")`, true);
    await new Promise((resolve) => setTimeout(resolve, 300));
    writeFileSync(path.join(smokeShotDir, "fix3-draft-dark.png"), (await win.webContents.capturePage()).toPNG());
    await win.webContents.executeJavaScript(`document.documentElement.setAttribute("data-uw-brightness", "light")`, true);
    await new Promise((resolve) => setTimeout(resolve, 300));
    // 修正轮 4（U7）：空态整簇垂直居中断言＋浅/深×高/矮窗截图；矮窗退顶对齐可滚不裁切。
    const tallBounds = win.getBounds();
    const centerOf = (r: { top: number; height: number }) => r.top + r.height / 2;
    const tallRects = await win.webContents.executeJavaScript(`(() => {
      const stack = document.querySelector(".uw-chat-empty-stack").getBoundingClientRect();
      const body = document.querySelector(".uw-chat-body-empty").getBoundingClientRect();
      return { stack: { top: stack.top, height: stack.height },
               body: { top: body.top, height: body.height } };
    })()`, true) as { stack: { top: number; height: number }; body: { top: number; height: number } };
    assert(Math.abs(centerOf(tallRects.stack) - centerOf(tallRects.body)) <= 24,
      `空态整簇未垂直居中：${JSON.stringify(tallRects)}`);
    writeFileSync(path.join(smokeShotDir, "fix4-draft-light-tall.png"), (await win.webContents.capturePage()).toPNG());
    await win.webContents.executeJavaScript(`document.documentElement.setAttribute("data-uw-brightness", "dark")`, true);
    await new Promise((resolve) => setTimeout(resolve, 300));
    writeFileSync(path.join(smokeShotDir, "fix4-draft-dark-tall.png"), (await win.webContents.capturePage()).toPNG());
    win.setSize(1100, 320);
    await new Promise((resolve) => setTimeout(resolve, 400));
    const shortRects = await win.webContents.executeJavaScript(`(() => {
      const body = document.querySelector(".uw-chat-body-empty");
      const stack = document.querySelector(".uw-chat-empty-stack").getBoundingClientRect();
      const b = body.getBoundingClientRect();
      body.scrollTop = body.scrollHeight;
      const send = document.querySelector(".uw-composer-send").getBoundingClientRect();
      return { stackTop: stack.top, bodyTop: b.top, bodyBottom: b.bottom,
               scrollable: body.scrollHeight > body.clientHeight,
               send: { top: send.top, bottom: send.bottom } };
    })()`, true) as { stackTop: number; bodyTop: number; bodyBottom: number; scrollable: boolean; send: { top: number; bottom: number } };
    assert(shortRects.stackTop >= shortRects.bodyTop - 1, `矮窗未退顶对齐：${JSON.stringify(shortRects)}`);
    assert(shortRects.scrollable, `矮窗不可滚动：${JSON.stringify(shortRects)}`);
    assert(shortRects.send.bottom <= shortRects.bodyBottom + 1 && shortRects.send.top >= shortRects.bodyTop - 1,
      `矮窗发送钮被裁切：${JSON.stringify(shortRects)}`);
    writeFileSync(path.join(smokeShotDir, "fix4-draft-dark-short.png"), (await win.webContents.capturePage()).toPNG());
    await win.webContents.executeJavaScript(`document.documentElement.setAttribute("data-uw-brightness", "light")`, true);
    await new Promise((resolve) => setTimeout(resolve, 300));
    writeFileSync(path.join(smokeShotDir, "fix4-draft-light-short.png"), (await win.webContents.capturePage()).toPNG());
    win.setBounds(tallBounds);
    await new Promise((resolve) => setTimeout(resolve, 400));
    console.log(`SMOKE_DBG u7_tall=${JSON.stringify(tallRects)} u7_short=${JSON.stringify(shortRects)}`);
    } catch (error) {
      const diagnostics = await win.webContents.executeJavaScript(`({ text: document.body.innerText, html: document.body.innerHTML.slice(0, 2000) })`, true);
      throw new Error(`${String(error)}；窗口诊断=${JSON.stringify(diagnostics)}；控制台=${consoleErrors.join("；")}`);
    }
    // —— Task 20 Step 3：经真实 IPC 契约驱动单次 send→open/attach→流式安全投影 ——
    const driver = await win.webContents.executeJavaScript(`(async () => {
      const send = await window.uwork.chat.send({
        client_message_id: crypto.randomUUID(),
        owner_type: "draft",
        owner_id: "smoke-draft-1",
        payload: { text: "请读取冒烟样本并给出结论", model_id: "smoke-model" },
      });
      if (send.status !== 200) return { step: "send", status: send.status, body: send.body };
      const record = send.body;
      const open = await window.uwork.chat.open({ session_id: record.session_id, agent_id: record.agent_id });
      if (!open.ok || typeof open.stream_id !== "string") return { step: "open", record };
      await window.uwork.chat.attachReady(open.stream_id);
      const deadline = Date.now() + 30000;
      while (Date.now() < deadline) {
        const done = (window.__chatSmokeEvents ?? []).some((item) => item.type === "REPLY_END" && item.finished_reason === "completed");
        if (done) break;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      return { step: "round", record, stream_id: open.stream_id };
    })()`, true) as {
      step: string; status?: number; record?: { status?: string; session_id?: string; agent_id?: string };
    };
    assert(driver.step === "round" && driver.record !== undefined, `冒烟驱动失败：${JSON.stringify(driver).slice(0, 400)}`);
    const record = driver.record as { status?: string; session_id?: string; agent_id?: string };
    assert(record.status === "accepted" && typeof record.session_id === "string", "单次 send 未受理");
    const envelopes = await win.webContents.executeJavaScript(`window.__chatSmokeEvents`, true) as Array<{
      type?: string; delta?: string; finished_reason?: string;
    }>;
    assert(
      envelopes.some((item) => item.type === "TEXT_BLOCK_DELTA" && (item.delta ?? "").includes("真实内核工具帧渲染通过")),
      "流式文本增量未达（安全投影后）",
    );
    assert(
      envelopes.some((item) => item.type === "REPLY_END" && item.finished_reason === "completed"),
      "REPLY_END completed 未达",
    );
    assert(!JSON.stringify(envelopes).includes(readTarget), "流事件泄露原始文件路径");
    const sessionId = record.session_id as string;
    const snapshot = await win.webContents.executeJavaScript(
      `window.uwork.chat.snapshot(${JSON.stringify(sessionId)})`, true,
    ) as { status: number; body: { messages?: unknown[] } };
    assert(snapshot.status === 200, `快照聚合读失败（${snapshot.status}）`);
    assert(Array.isArray(snapshot.body.messages) && snapshot.body.messages.length >= 2, "快照缺用户/回复消息");
    // 附件链路：经内核产品端点登记→IPC 桥 owner/list 读回（登记契约 path+device_id）
    const ticketHeaders = { "content-type": "application/json", "x-uwork-kernel-ticket": supervisor.ticket(ACCOUNT) };
    const attachRegistered = await supervisor.request("/v1/chat/attachments", {
      method: "POST",
      headers: ticketHeaders,
      body: JSON.stringify({ owner_type: "session", owner_id: sessionId, path: readTarget, device_id: "smokedev00001" }),
    });
    assert(attachRegistered.ok, `附件登记失败（${attachRegistered.status}）`);
    const attachBody = await attachRegistered.clone().json() as { attachment?: { attachment_id?: string; status?: string } };
    const attachmentId = attachBody.attachment?.attachment_id;
    assert(typeof attachmentId === "string" && attachmentId.length > 0, "附件登记缺 attachment_id");
    const validated = await supervisor.request(`/v1/chat/attachments/${attachmentId}/validate`, {
      method: "POST",
      headers: ticketHeaders,
      body: "{}",
    });
    assert(validated.ok, `附件校验失败（${validated.status}）`);
    // owner 语义走 IPC 桥（attachments:setOwner），owner 读回经内核产品端点
    // （attachments:list IPC 依赖生产账号装配，冒烟隔离账号不在其内）
    const ownerSet = await win.webContents.executeJavaScript(
      `window.uwork.attachments.setOwner({ owner_type: "session", owner_id: ${JSON.stringify(sessionId)} })`,
      true,
    ) as { status: number };
    assert(ownerSet.status === 200, `附件 owner 设置失败（${ownerSet.status}）`);
    const ownerListed = await supervisor.request(
      `/v1/chat/owners/session/${sessionId}/attachments`, { headers: ticketHeaders },
    );
    assert(ownerListed.ok, `附件 owner 读回失败（${ownerListed.status}）`);
    const ownerBody = await ownerListed.clone().json() as { attachments?: unknown[] };
    const listedCount = Array.isArray(ownerBody.attachments) ? ownerBody.attachments.length : 0;
    assert(listedCount >= 1, "附件 owner 读回为空");
    // 修正轮 2：导航到已受理会话路由，取证会话态布局（U2/U5）与面板投影。
    await win.loadFile(path.join(__dirname, "..", "chat-smoke", "index.html"), {
      search: `sessionId=${sessionId}&agentId=${record.agent_id as string}`,
    });
    await waitFor(win, `document.querySelector(".uw-chat-title")
      && document.querySelectorAll(".ant-bubble").length >= 2`);
    // 修正轮 3：D10 会话态（输入框居底、上方有空间）rect 断言＋浮层截图。
    await win.webContents.executeJavaScript(`(() => {
      const el = document.querySelector('[contenteditable="true"]');
      el.focus();
      el.textContent = "/";
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      el.dispatchEvent(new InputEvent("input", { bubbles: true }));
    })()`, true);
    await waitFor(win, `document.querySelector(".uw-cap-layer")`);
    await new Promise((resolve) => setTimeout(resolve, 400));
    const rects = await win.webContents.executeJavaScript(`(() => {
      const shell = document.querySelector(".uw-composer-shell").getBoundingClientRect();
      const pop = document.querySelector(".uw-cap-popover").getBoundingClientRect();
      return { shell: { top: shell.top, width: shell.width },
               pop: { bottom: pop.bottom, width: pop.width } };
    })()`, true) as { shell: { top: number; width: number }; pop: { bottom: number; width: number } };
    assert(rects.pop.bottom <= rects.shell.top + 1, `浮层未位于输入卡上方：${JSON.stringify(rects)}`);
    assert(Math.abs(rects.pop.width - rects.shell.width) <= 2, `浮层宽度不随输入卡：${JSON.stringify(rects)}`);
    writeFileSync(path.join(smokeShotDir, "fix3-layer-session.png"), (await win.webContents.capturePage()).toPNG());
    console.log(`SMOKE_DBG rects=${JSON.stringify(rects)} shots=${smokeShotDir}`);
    await win.webContents.executeJavaScript(`(() => {
      const el = document.querySelector('[contenteditable="true"]');
      el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      el.textContent = "";
      el.dispatchEvent(new InputEvent("input", { bubbles: true }));
    })()`, true);
    console.log(`SMOKE_DBG kernel_rounds=${JSON.stringify((snapshot.body as { rounds?: unknown[] }).rounds ?? null)}`);
    const rendered = await win.webContents.executeJavaScript(`({
      crashed: document.body.innerText.includes("界面暂时无法显示") || document.body.innerText.includes("对话暂时无法显示"),
      route: document.querySelector(".uw-chat-title")?.textContent,
    })`, true) as { crashed: boolean; route: string | null };
    assert(!rendered.crashed, "对话页触发错误边界");
    const pageText = await win.webContents.executeJavaScript(`document.body.innerText`, true) as string;
    assert(!pageText.includes(readTarget), "渲染层泄露原始文件路径");
    assert(!JSON.stringify(snapshot).includes(readTarget), "快照投影泄露原始文件路径");
    assert(consoleErrors.length === 0, `窗口控制台错误：${consoleErrors.join("；")}`);
    const image = await win.webContents.capturePage();
    const reportDir = path.resolve(__dirname, "../../../../docs/reports/assets/client-ui-systematic-remediation-2026-11");
    mkdirSync(reportDir, { recursive: true });
    writeFileSync(path.join(reportDir, "electron-chat-smoke.png"), image.toPNG());
    writeFileSync(path.join(reportDir, "electron-chat-smoke.json"), `${JSON.stringify({
      account_runtime: "isolated",
      kernel: "real",
      preload_ipc: "real",
      upstream: "simulated-openai-compatible",
      single_send: { status: record.status, session_adopted: typeof record.session_id === "string" },
      stream_events: envelopes.length,
      snapshot_messages: Array.isArray(snapshot.body.messages) ? snapshot.body.messages.length : 0,
      attachments: { attachment_id: attachmentId, owner_listed: listedCount },
      projection_safe: {
        stream: !JSON.stringify(envelopes).includes(readTarget),
        page: !pageText.includes(readTarget),
        snapshot: !JSON.stringify(snapshot).includes(readTarget),
      },
      console_errors: consoleErrors,
      screenshot: "electron-chat-smoke.png",
    }, null, 2)}\n`);
    console.log(`SMOKE_PASS chat send=accepted snapshot=${snapshot.status} attach=${listedCount} events=${envelopes.length} projection_safe=true route=${rendered.route ?? "会话已建立"}`);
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
