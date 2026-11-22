import { app, BrowserWindow } from "electron";
import path from "node:path";
import { registerAuthIpc } from "./auth";
import { KernelSupervisor } from "./kernel";

const smokeKernel = process.argv.includes("--smoke-kernel");
const smokeIdentity = process.argv.includes("--smoke-identity");

async function runSmoke(): Promise<void> {
  const supervisor = new KernelSupervisor();
  // T03：官方业务面冒烟须账号运行时形态（票据绑定主体账号；合法 base32 键）
  const smokeAccount = "smokeacctabc";
  const port = await supervisor.start(smokeAccount);
  const headers = { "x-uwork-kernel-ticket": supervisor.ticket(smokeAccount) };
  try {
    const base = `http://127.0.0.1:${port}`;
    const health = await fetch(`${base}/health`, { headers });
    const healthBody = (await health.json()) as { status: string; version: string };
    if (!health.ok || healthBody.status !== "ok") {
      throw new Error(`health 异常: ${JSON.stringify(healthBody)}`);
    }
    const agent = await fetch(`${base}/agent/`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ name: "smoke-agent", model: "dashscope/qwen-plus" }),
    });
    const agentId = ((await agent.json()) as { agent_id: string }).agent_id;
    const session = await fetch(`${base}/sessions/`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ name: "smoke-session", agent_id: agentId }),
    });
    const sessionId = ((await session.json()) as { session_id: string }).session_id;
    const stream = await fetch(
      `${base}/sessions/${sessionId}/stream?agent_id=${agentId}`,
      { headers }
    );
    const contentType = stream.headers.get("content-type") ?? "";
    if (!stream.ok || !contentType.startsWith("text/event-stream")) {
      throw new Error(`SSE 通道异常: ${stream.status} ${contentType}`);
    }
    console.log(`SMOKE_PASS agentscope=${healthBody.version}`);
  } finally {
    await supervisor.stop();
  }
}

void app.whenReady().then(async () => {
  if (smokeKernel) {
    try {
      await runSmoke();
      app.exit(0);
    } catch (err) {
      console.error("SMOKE_FAIL", err);
      app.exit(1);
    }
    return;
  }
  if (smokeIdentity) {
    // T03 身份冒烟：复用同一应用、真实 preload 与 IPC；场景脚本见 tests/identity-smoke.ts
    registerAuthIpc();
    // 整改 T11：组织链直连冒烟段需要组织域与邀请链 IPC 同面注册
    const { registerOrgIpc } = await import("./org");
    const { registerInviteIpc } = await import("./invite");
    registerOrgIpc();
    registerInviteIpc();
    try {
      const { runIdentitySmoke } = await import("./identity-smoke");
      const passed = await runIdentitySmoke();
      console.log(passed ? "SMOKE_PASS identity" : "SMOKE_FAIL identity");
      app.exit(passed ? 0 : 1);
    } catch (err) {
      console.error("SMOKE_FAIL identity", err);
      app.exit(1);
    }
    return;
  }
  registerAuthIpc();
  // 阶段 4 T13：组织域 IPC＋邀请链（uwork:// 协议唤起透传仅 token）
  const { registerOrgIpc } = await import("./org");
  const { registerInviteIpc, registerInviteProtocol } = await import("./invite");
  registerOrgIpc();
  registerInviteIpc();
  const win = new BrowserWindow({
    width: 1024,
    height: 700,
    webPreferences: { preload: path.join(__dirname, "..", "preload", "index.js") },
  });
  const rendererUrl = process.env.ELECTRON_RENDERER_URL;
  if (rendererUrl) {
    await win.loadURL(rendererUrl);
  } else {
    await win.loadFile(path.join(__dirname, "..", "renderer", "index.html"));
  }
  win.webContents.on(
    "console-message",
    (_event, _level, message, line, sourceId) => {
      console.log(`[renderer] ${message} (${sourceId}:${line})`);
    }
  );
  registerInviteProtocol(() => (win.isDestroyed() ? null : win));
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
