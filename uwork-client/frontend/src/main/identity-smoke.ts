/**
 * 真实 Electron 身份链冒烟（T03；计划 `smoke:identity` 门）。
 *
 * 在 `--smoke-identity` 分支内、app ready 后执行：创建加载**实际 preload** 的
 * BrowserWindow，在页面上下文经 `window.uwork`（真实 preload 桥）调用已注册的
 * IPC——完整 renderer→preload→ipcRenderer.invoke→main 链，不直调 main 函数。
 *
 * 覆盖：restore（无持久会话→引导运行时）→ 注册（IPC 返回体剥凭据）→
 * 账号运行时切换（accounts/<id>/engine.db＋device.json 按账号映射）→
 * 组织链直连（org:me/org:leave/invite:registerInvited 全链服务端 ProblemDetail；整改 T11）→
 * 登出（清凭据回引导＋远端撤销确认）→ restore 不复活。
 *
 * 样本账号与凭据由测试环境注入（UWORK_SMOKE_SERVER_URL / UWORK_SMOKE_SERVER_LOG），
 * 不使用个人账号，不把凭据写进日志（只输出判定与路径形态）。
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { BrowserWindow, app } from "electron";
import { dataRoot } from "./paths";
import { supervisor } from "./auth";

const SERVER_URL = process.env.UWORK_SMOKE_SERVER_URL;
if (!SERVER_URL) {
  throw new Error("UWORK_SMOKE_SERVER_URL 未设置（真实 server 地址由测试环境注入）");
}
const SERVER_LOG = process.env.UWORK_SMOKE_SERVER_LOG;
if (!SERVER_LOG) {
  throw new Error("UWORK_SMOKE_SERVER_LOG 未设置（server 日志路径注入）");
}

interface IpcResult {
  status: number;
  body: Record<string, unknown>;
}

function assert(condition: boolean, what: string): void {
  if (!condition) throw new Error(`断言失败：${what}`);
}

/** 退出 IPC 不再等待内核冷启动，冒烟按最终态轮询而非在返回瞬间读取。 */
async function waitFor(condition: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return condition();
}

async function pageCall(win: BrowserWindow, expression: string): Promise<unknown> {
  // 在页面上下文经真实 preload 桥调用；结果 JSON 序列化回主进程
  const script = `(async () => {
    const r = await ${expression};
    return JSON.parse(JSON.stringify(r === undefined ? null : r));
  })()`;
  return win.webContents.executeJavaScript(script, true);
}

export async function runIdentitySmoke(): Promise<boolean> {
  assert(app.getName() === "uwork-client", "canonical 应用名为 uwork-client");
  assert(path.basename(app.getPath("userData")) === "uwork-client", "canonical userData 为 uwork-client");
  const win = new BrowserWindow({
    show: false,
    width: 800,
    height: 600,
    webPreferences: {
      preload: path.join(__dirname, "..", "preload", "index.js"),
      nodeIntegration: false,
      contextIsolation: true,
    },
  });
  await win.loadURL("data:text/html,<!doctype html><title>identity-smoke</title>");
  try {
    // 1. restore：无持久会话 → 引导运行时就位（共享根无 engine.db）
    const restore1 = (await pageCall(
      win,
      "window.uwork.auth.restore()",
    )) as { account: Record<string, string> | null; restore_status: string };
    assert(restore1.account === null, "无持久会话时 restore 返回空账号");
    assert(restore1.restore_status === "logged_out", "无持久会话恢复状态为 logged_out");
    assert(supervisor.account === null, "restore 后处于引导运行时");
    assert(!existsSync(path.join(dataRoot(), "engine.db")), "共享根无 engine.db");

    // 2. 注册（真实 server 经内核控制面；IPC 返回体剥凭据）
    const email = `smoke-id-${Date.now()}@example.com`;
    const password = "smoke-pass-phrase";
    await pageCall(win, `window.uwork.auth.requestCode(${JSON.stringify(email)})`);
    const code = await fetchVerificationCode();
    const registered = (await pageCall(
      win,
      `window.uwork.auth.register({ email: ${JSON.stringify(email)}, code: ${JSON.stringify(code)}, password: ${JSON.stringify(password)} })`,
    )) as IpcResult;
    assert(registered.status === 200, `注册成功（HTTP ${registered.status}）`);
    assert(
      !("access_token" in registered.body) && !("refresh_token" in registered.body),
      "IPC 返回体不含任何凭据字段（§3.2 renderer 边界）",
    );
    const accountId = String(registered.body.account_id ?? "");
    assert(accountId.length > 0, "返回账号展示 ID");
    const lastAccount = (await pageCall(win, "window.uwork.auth.getLastAccount()")) as { email: string | null };
    assert(lastAccount.email === email.toLowerCase(), "登录成功后记住规范化邮箱");

    // 3. 账号运行时：网关令牌密文、占位凭证与账号库就位
    assert(supervisor.account === accountId, "登录后切换为账号运行时");
    const { existsSync: tokenExists } = await import("node:fs");
    assert(tokenExists(path.join(app.getPath("userData"), "gateway-tokens", `${accountId}.enc`)),
      "账号专属网关令牌密文已落盘");
    const credentialScan = await pageCall(win,
      `window.uwork.chat.pendingDispatches("draft", "${email}")`);
    assert((credentialScan as { status: number }).status === 200, "聊天内核面可用（账号根 engine.db 就位）");
    assert(
      existsSync(path.join(dataRoot(), "accounts", accountId, "engine.db")),
      "账号根 engine.db 就位（§3.2）",
    );
    assert(!existsSync(path.join(dataRoot(), "engine.db")), "共享根仍无 engine.db");
    const deviceJson = path.join(dataRoot(), "device.json");
    assert(existsSync(deviceJson), "device.json 落数据根（设备级共享）");
    const raw = readFileSync(deviceJson, "utf-8");
    assert(!raw.includes("refresh_token") && !raw.includes("private"), "device.json 无凭据/私钥");
    const parsed = JSON.parse(raw) as { accounts: Record<string, { device_id: string }> };
    assert(
      typeof parsed.accounts?.[accountId]?.device_id === "string",
      "device.json 按账号索引登记云端设备",
    );

    // 4. 组织链直连（整改 T11；P-R3 不经内核）：org:me／org:leave／invite:registerInvited
    //    全链经 serverOrigin 直连真实 server。断言「服务端 ProblemDetail 带 code 字段」
    //    ——内核代理对非白名单路径只会给出 FastAPI 裸 404（{"detail":"Not Found"}），
    //    带 code 的 404 即「直连到达真实 server」的判别性证据。
    const orgMe = (await pageCall(win, "window.uwork.org.me()")) as IpcResult;
    assert(orgMe.status === 200, `org:me 直连 200（HTTP ${orgMe.status}）`);
    assert(
      !("organization" in orgMe.body),
      "无归属账号 org:me 空响应（§7.8 无归属空响应）",
    );
    const leaveMiss = (await pageCall(
      win,
      'window.uwork.org.leave("smoke-no-such-org")',
    )) as IpcResult;
    assert(leaveMiss.status === 404, `org:leave 寻址无命中 404（HTTP ${leaveMiss.status}）`);
    assert(
      leaveMiss.body.code === "ORG_NOT_FOUND",
      `org:leave 返回服务端 ORG_NOT_FOUND（实际 ${JSON.stringify(leaveMiss.body)}）`,
    );
    // 设密路径 IPC 回归（整改 T12 载体）：无效令牌→服务端 INVITATION_NOT_FOUND（全链到达）
    const inviteMiss = (await pageCall(
      win,
      'window.uwork.invite.registerInvited({ token: "smoke-no-such-token", password: "smoke-pass-phrase" })',
    )) as IpcResult;
    assert(
      inviteMiss.status === 404,
      `registerInvited 无效令牌 404（HTTP ${inviteMiss.status}）`,
    );
    assert(
      inviteMiss.body.code === "INVITATION_NOT_FOUND",
      `registerInvited 返回服务端 INVITATION_NOT_FOUND（实际 ${JSON.stringify(inviteMiss.body)}）`,
    );

    // 5. 登出：清凭据回引导；远端撤销经真实 server 确认
    const logout = (await pageCall(win, "window.uwork.auth.logout()")) as {
      logged_out: boolean;
      remote_confirmed: boolean;
    };
    assert(logout.logged_out === true, "登出完成");
    assert(!tokenExists(path.join(app.getPath("userData"), "gateway-tokens", `${accountId}.enc`)),
      "登出删除网关令牌密文");
    assert(await waitFor(() => supervisor.account === null, 65_000), "登出后回引导运行时");
    assert(logout.remote_confirmed === true, "远端撤销经真实 server 确认");

    // 6. restore 不复活旧会话
    const restore2 = (await pageCall(
      win,
      "window.uwork.auth.restore()",
    )) as { account: Record<string, string> | null; restore_status: string };
    assert(restore2.account === null, "登出后 restore 无会话（不复活）");
    assert(restore2.restore_status === "logged_out", "登出后恢复状态为 logged_out");
    return true;
  } finally {
    win.destroy();
    void app.exit;
  }
}

/** 从 server 日志回读验证码（DevLogMailSender；仅测试环境）。 */
async function fetchVerificationCode(): Promise<string> {
  for (let i = 0; i < 30; i++) {
    try {
      const text = readFileSync(SERVER_LOG as string, "utf-8");
      const matches = [...text.matchAll(/您的验证码是 (\d{6})/g)];
      if (matches.length > 0) return matches[matches.length - 1][1];
    } catch {
      // 日志尚未写入
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("server 日志未出现验证码");
}
