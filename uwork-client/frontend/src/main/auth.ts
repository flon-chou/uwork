/**
 * 认证 IPC 面（T03；§3.2 底座整改计划）：renderer → preload → main → 内核 /v1/**
 * （控制面单通道，架构 §2）。
 *
 * 凭据边界：refresh 由本模块经 auth-session-store 加密持久化（access 仅内存）；
 * IPC 仅返回账号展示信息与就绪状态——renderer 拿不到 access/refresh/私钥/票据密钥。
 * 主进程统一续期单飞：并发遇到 access 到期只发一次 refresh，等待者共享结果；
 * 切号/退出使旧续期结果失效，迟到响应不复活旧账号；刷新响应丢失或落盘失败后
 * 不盲重放旧 refresh，明确重新登录恢复（§3.2）。
 * 登录成功→本地指纹预检→设备幂等登记/绑定→停引导运行时→按活跃账号根装配账号运行时；设备失败立即终止。
 */

import {
  cancelHumanVerification,
  openHumanVerificationWindow,
  submitHumanVerificationToken,
} from "./human-verification";
import { ipcMain, safeStorage, app } from "electron";
import { readFileSync } from "node:fs";
import path from "node:path";
import { ensureDeviceRegistered } from "./device";
import { KernelSupervisor } from "./kernel";
import { dataRoot } from "./paths";
import { clearSession, loadSession, saveSession } from "./auth-session-store";
import {
  decryptGatewayToken,
  encryptGatewayToken,
  issueGatewayToken,
  revokeGatewayToken,
} from "./gateway-token";
import { ensureGatewayCredential } from "./gateway-credential";
import { refreshPersistedSession, restoreAccount, type RestoreResult } from "./auth-restore";
import { loadDeviceSettings, saveDeviceSettings } from "./settings";

const supervisor = new KernelSupervisor();
let started: Promise<number> | null = null;

/** 当前活跃账号展示信息（IPC 唯一出口；不含任何凭据）。 */
interface ActiveAccountInfo {
  account_id: string;
  email: string;
  display_name?: string;
  runtime: "bootstrap" | "account";
}

let active: ActiveAccountInfo | null = null;

// —— 续期单飞（§3.2）——
interface AccessState {
  accessToken: string;
  expiresAt: number;
  generation: number;
}

let access: AccessState | null = null;
let refreshInFlight: Promise<{ accessToken: string; generation: number } | null> | null =
  null;
let refreshAccountId: string | null = null;
let restoreInFlight: Promise<RestoreResult> | null = null;
const ACCESS_TTL_MS = 14 * 60 * 1000; // 服务端 15 分钟；提前 1 分钟进入续期窗口

function accessValid(): boolean {
  return access !== null && Date.now() < access.expiresAt;
}

async function refreshRequest(
  path: string,
  init: { method: string; headers: Record<string, string>; body: string },
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await supervisor.request(path, init);
  const text = await response.text();
  try {
    return { status: response.status, body: text ? JSON.parse(text) as Record<string, unknown> : {} };
  } catch {
    return { status: response.status, body: { detail: text } };
  }
}

/** 主进程统一续期：同一会话并发只发一次 refresh，等待者共享结果。 */
async function ensureAccessToken(accountId: string): Promise<string | null> {
  if (access !== null && access.generation === generationOf(accountId) && accessValid()) {
    return access.accessToken;
  }
  await ensureKernel();
  const persisted = await loadSession();
  if (persisted === null || persisted.account_id !== accountId) return null;
  if (refreshInFlight !== null && refreshAccountId === accountId) {
    return (await refreshInFlight)?.accessToken ?? null;
  }
  const generation = generationOf(accountId);
  refreshAccountId = accountId;
  refreshInFlight = (async () => {
    const outcome = await refreshPersistedSession(persisted, {
      request: refreshRequest,
      saveSession,
      clearSession,
      ensureKernel,
      establishRuntime: async () => {},
      now: Date.now,
    }, generation, () => generationOf(accountId) === generation);
    if (outcome.kind !== "refreshed") return null;
    access = {
      accessToken: outcome.access_token,
      expiresAt: outcome.expires_at,
      generation,
    };
    return { accessToken: outcome.access_token, generation };
  })();
  try {
    return (await refreshInFlight)?.accessToken ?? null;
  } finally {
    refreshInFlight = null;
    refreshAccountId = null;
  }
}

// 会话代际：切号/退出即失效旧续期结果与内存 access（迟到响应不复活旧账号）
const generations = new Map<string, number>();

function generationOf(accountId: string): number {
  return generations.get(accountId) ?? 0;
}

function bumpGeneration(accountId: string): void {
  generations.set(accountId, (generations.get(accountId) ?? 0) + 1);
  if (access !== null && access.generation !== generationOf(accountId)) {
    access = null;
  }
}

async function ensureKernel(): Promise<void> {
  if (supervisor.account !== null) return; // 账号运行时已就位（§3.2 单运行时）
  started ??= supervisor.start(null); // 引导运行时（登录成功后切账号运行时）
  await started;
}

/** 登录态 JSON 调用（Bearer 经主进程统一续期；认证引导面走内核代理——组织/邀请域用
 * authedJsonDirect 直连，见 P-R3）。 */
export async function authedJson(
  path: string,
  init?: { method?: string; body?: unknown },
): Promise<{ status: number; body: Record<string, unknown> }> {
  const accountId = active?.account_id ?? null;
  if (accountId === null) {
    return { status: 401, body: { detail: "未登录" } };
  }
  const token = await ensureAccessToken(accountId);
  if (token === null) {
    return { status: 401, body: { detail: "会话失效，请重新登录" } };
  }
  await ensureKernel();
  const method = init?.body === undefined ? (init?.method ?? "GET") : (init?.method ?? "POST");
  const response = await supervisor.request(path, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
  });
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

/** 当前活跃账号 ID（无登录为 null；组织域 IPC 鉴别会话态用）。 */
export function activeAccountId(): string | null {
  return active?.account_id ?? null;
}

/** 云端 server 直连基址（human-verification.ts 同口径：UWORK_SERVER_URL 注入）。 */
function serverOrigin(): string {
  return process.env.UWORK_SERVER_URL ?? "http://127.0.0.1:8080";
}

/**
 * 直连 JSON 调用基座（整改 T11；P-R3）：不经内核，直连 serverOrigin()。
 * 路径按内核代理同口径映射（/v1/** → server /api/v1/**，proxy.py:34）；
 * authed=true 时复用主进程统一续期换 Bearer；返回体形状与 authedJson 一致。
 */
async function directJson(
  path: string,
  authed: boolean,
  init?: { method?: string; body?: unknown },
): Promise<{ status: number; body: Record<string, unknown> }> {
  let token: string | null = null;
  if (authed) {
    const accountId = active?.account_id ?? null;
    if (accountId === null) {
      return { status: 401, body: { detail: "未登录" } };
    }
    token = await ensureAccessToken(accountId);
    if (token === null) {
      return { status: 401, body: { detail: "会话失效，请重新登录" } };
    }
  }
  const method = init?.body === undefined ? (init?.method ?? "GET") : (init?.method ?? "POST");
  const upstreamPath = `/api/v1${path.slice("/v1".length)}`;
  const response = await fetch(`${serverOrigin()}${upstreamPath}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
    },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
  });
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

/** 登录态直连 JSON（P-R3：组织域等不经内核；Bearer 复用 ensureAccessToken）。 */
export function authedJsonDirect(
  path: string,
  init?: { method?: string; body?: unknown },
): Promise<{ status: number; body: Record<string, unknown> }> {
  return directJson(path, true, init);
}

/** 匿名直连 JSON（P-R3：一步建号等无会话调用不经内核）。 */
export function anonJsonDirect(
  path: string,
  init?: { method?: string; body?: unknown },
): Promise<{ status: number; body: Record<string, unknown> }> {
  return directJson(path, false, init);
}

async function kernelJson(path: string, body?: unknown): Promise<{
  status: number;
  body: Record<string, unknown>;
}> {
  await ensureKernel();
  const response = await supervisor.request(path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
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

function readDeviceId(accountId: string): string {
  try {
    const raw = JSON.parse(readFileSync(path.join(dataRoot(), "device.json"), "utf8")) as {
      accounts?: Record<string, { device_id?: string }>;
    };
    return raw.accounts?.[accountId]?.device_id ?? accountId;
  } catch {
    return accountId;
  }
}

function accessExpiry(expiresIn: unknown): number {
  return typeof expiresIn === "number" && expiresIn > 0
    ? Date.now() + expiresIn * 1000
    : Date.now() + ACCESS_TTL_MS;
}

async function establishAccountRuntime(
  accountId: string,
  loginToken: string,
  email: string,
  displayName: string | undefined,
  deviceId: string,
): Promise<void> {
  const root = app.getPath("userData");
  const previous = await decryptGatewayToken(root, accountId, async (value) =>
    (await safeStorage.decryptStringAsync(value)).result,
  );
  let gatewayToken = previous?.token ?? null;
  if (gatewayToken === null) {
    const issued = await issueGatewayToken(
      accountId, serverOrigin(), loginToken, deviceId, fetch, async () => {},
    );
    gatewayToken = issued.token;
    await encryptGatewayToken(root, accountId, issued, (value) => safeStorage.encryptStringAsync(value));
  }
  await supervisor.start(accountId, { loginToken, gatewayToken });
  await supervisor.pushAuthState({ loginToken, gatewayToken });
  const credentialId = await ensureGatewayCredential(
    (url, init) => kernelTicketJson(url, init?.body === undefined ? undefined : JSON.parse(String(init.body))),
    serverOrigin(),
  );
  active = { account_id: accountId, email, display_name: displayName, runtime: "account" };
  return;
}

/**
 * 登录会话建立：本地指纹预检与设备幂等登记/绑定（§7.14/§3.2）→
 * 停引导运行时→按活跃账号根装配账号运行时。设备登记失败立即终止账号运行时建立，
 * 不保存会话、不签发网关令牌。
 */
function normalizeEmail(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export async function establishSession(
  body: Record<string, unknown>,
  emailHint?: string,
): Promise<"encrypted" | "memory_only"> {
  const accountId = body.account_id;
  const refreshToken = body.refresh_token;
  if (typeof accountId !== "string" || typeof refreshToken !== "string") {
    throw new Error("登录响应缺少账号或刷新令牌");
  }
  bumpGeneration(accountId);
  const email = normalizeEmail(emailHint) || normalizeEmail(body.email);
  const displayName = typeof body.display_name === "string" ? body.display_name : undefined;
  const accessToken = typeof body.access_token === "string" ? body.access_token : null;
  let deviceId: string | null = null;
  if (accessToken !== null) {
    deviceId = (await ensureDeviceRegistered(supervisor, accountId, accessToken)).device_id;
  }
  const persisted = await saveSession({
    account_id: accountId,
    email,
    ...(displayName === undefined ? {} : { display_name: displayName }),
    refresh_token: refreshToken,
  });
  if (email !== "") {
    saveDeviceSettings(dataRoot(), { auth: { last_account_email: email } });
  }
  access = {
    accessToken: accessToken ?? "",
    expiresAt: accessExpiry(body.expires_in),
    generation: generationOf(accountId),
  };
  const loginToken = accessToken ?? await ensureAccessToken(accountId);
  if (loginToken === null) throw new Error("无法建立账号运行时：登录态不可用");
  deviceId ??= (await ensureDeviceRegistered(supervisor, accountId, loginToken)).device_id;
  await establishAccountRuntime(accountId, loginToken, email, displayName, deviceId);
  started = null;
  return persisted ? "encrypted" : "memory_only";
}

/** 退出：先取远端撤销所需令牌（T14 接棒修复：原实现先清会话再 ensureAccessToken，
 * loadSession 恒 null→无凭据调用→服务端 500，远端撤销恒失败）；再使本地不可再执行并清凭据，
 * 后远端撤销；网络不可达时如实返回未确认。 */
async function logoutCurrent(): Promise<{ logged_out: boolean; remote_confirmed: boolean }> {
  const persisted = await loadSession();
  const accountId = persisted?.account_id ?? "";
  let revocationToken: string | null = null;
  if (persisted !== null && access !== null
      && access.generation === generationOf(accountId) && accessValid()) {
    revocationToken = access.accessToken;
  }
  bumpGeneration(accountId);
  if (persisted !== null && revocationToken === null) {
    try {
      const response = await supervisor.request("/v1/auth/refresh", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ refresh_token: persisted.refresh_token }),
      });
      if (response.status === 200) {
        const body = (await response.json()) as { access_token: string };
        revocationToken = body.access_token;
      }
    } catch {
      revocationToken = null;
    }
  }
  if (accountId !== "") revokeGatewayToken(app.getPath("userData"), accountId);
  await clearSession();
  access = null;
  active = null;
  let remoteConfirmed = false;
  if (persisted !== null) {
    try {
      const response = await supervisor.request("/v1/auth/logout", {
        method: "POST",
        headers: revocationToken === null ? {} : { authorization: `Bearer ${revocationToken}` },
      });
      remoteConfirmed = response.status === 200;
    } catch {
      remoteConfirmed = false;
    }
  }
  await supervisor.start(null); // 回引导运行时（本地已不可再执行官方业务）
  return { logged_out: true, remote_confirmed: remoteConfirmed };
}

/** 重启恢复：先启动内核再刷新；并发调用共享同一次恢复。 */
async function restoreSession(): Promise<RestoreResult> {
  if (restoreInFlight !== null) return restoreInFlight;
  const run = (async (): Promise<RestoreResult> => {
    const persisted = await loadSession();
    if (persisted === null) return { account: null, restore_status: "logged_out" };
    const generation = generationOf(persisted.account_id);
    const isCurrent = () => generationOf(persisted.account_id) === generation;
    const result = await restoreAccount(persisted, {
      request: refreshRequest,
      saveSession,
      clearSession,
      ensureKernel,
      establishRuntime: async (input) => {
        await establishAccountRuntime(
          input.account_id,
          input.access_token,
          input.email,
          input.display_name,
          readDeviceId(input.account_id),
        );
        if (isCurrent()) {
          access = {
            accessToken: input.access_token, expiresAt: input.expires_at, generation,
          };
        }
      },
      now: Date.now,
    }, generation, isCurrent);
    if (result.restore_status === "restored" && result.account !== null) {
      active = { ...result.account, runtime: "account" };
      started = null;
    }
    return result;
  })();
  restoreInFlight = run;
  try {
    return await run;
  } finally {
    if (restoreInFlight === run) restoreInFlight = null;
  }
}

export function registerAuthIpc(): void {
  ipcMain.handle("auth:getAuthConfig", async () => kernelJson("/v1/public/auth-config"));

  // T12 受控窗口回传：只进匹配的待处理请求（无 pending＝回传不入队）
  ipcMain.on("auth:humanVerificationSubmit", (_e, token: string) => {
    submitHumanVerificationToken(token);
  });
  ipcMain.on("auth:humanVerificationCancel", () => {
    cancelHumanVerification();
  });

  ipcMain.handle(
    "auth:requestCode",
    async (_e, email: string, humanVerificationToken?: string) => {
      let token = humanVerificationToken;
      const config = await kernelJson("/v1/public/auth-config");
      const form = (config.body?.registration as Record<string, unknown> | undefined)?.[
        "human_verification"
      ];
      if (form === "turnstile" && !token) {
        // 配置启用且无证明：打开受控验证窗口（所属栈托管页；file 页面不承载）
        const fromWindow = await openHumanVerificationWindow();
        token = fromWindow ?? undefined;
      }
      if (!token && form === "turnstile") {
        return { status: 400, body: { detail: "人机验证取消" } };
      }
      return kernelJson("/v1/auth/register/email/request-code", {
        email,
        human_verification_token: token ?? undefined,
      });
    },
  );

  ipcMain.handle("auth:register", async (_e, payload: Record<string, string>) => {
    const result = await kernelJson("/v1/auth/register/email", payload);
    const persistence = result.status === 200
      ? await establishSession(result.body, payload.email)
      : "encrypted";
    return accountView(result, persistence);
  });

  ipcMain.handle("auth:login", async (_e, payload: Record<string, string>) => {
    const result = await kernelJson("/v1/auth/login/email", payload);
    const persistence = result.status === 200
      ? await establishSession(result.body, payload.email)
      : "encrypted";
    return accountView(result, persistence);
  });

  ipcMain.handle("auth:restore", async () => restoreSession());
  ipcMain.handle("auth:getLastAccount", async () => ({
    email: loadDeviceSettings(dataRoot()).settings.auth?.last_account_email ?? null,
  }));

  ipcMain.handle("auth:logout", async () => logoutCurrent());

  ipcMain.handle("auth:reset", async (_e, email: string) =>
    kernelJson("/v1/auth/password/reset", { email })
  );

  ipcMain.handle("auth:resetConfirm", async (_e, payload: Record<string, string>) =>
    kernelJson("/v1/auth/password/reset/confirm", payload)
  );

  ipcMain.handle("app:dataRoot", () => dataRoot());
}

/** 登录/注册响应投影：剥除全部凭据字段，仅保留账号展示信息＋就绪状态（§3.2 IPC 边界）。 */
function accountView(
  result: { status: number; body: Record<string, unknown> },
  persistence: "encrypted" | "memory_only",
): {
  status: number;
  body: Record<string, unknown>;
} {
  if (result.status !== 200) return result;
  const { account_id, email, display_name } = result.body;
  return {
    status: result.status,
    body: {
      account_id,
      email: typeof email === "string" ? email : "",
      ...(typeof display_name === "string" ? { display_name } : {}),
      runtime: "account",
      session_persistence: persistence,
    },
  };
}

export { supervisor };
export async function encryptionAvailable(): Promise<boolean> {
  return safeStorage.isAsyncEncryptionAvailable();
}

/**
 * 票据鉴权内核 JSON 调用（T-b03；泳道 b 能力安装域 §3.18 端点消费面）。
 * 产品 /v1/** 面须带内核票据（identity 票据中间件）；账号运行时就位后以
 * 活跃账号签发。返回体与 kernelJson 同型。
 */
export async function kernelTicketJson(
  path: string,
  body?: unknown,
  extraHeaders: Record<string, string> = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  await ensureKernel();
  const accountId = supervisor.account ?? activeAccountId() ?? "";
  const response = await supervisor.request(path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      "content-type": "application/json",
      "x-uwork-kernel-ticket": supervisor.ticket(accountId),
      ...extraHeaders,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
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

/** 当前活跃账号 Bearer（T-b03 制品流式下载用；仅主进程内使用，不出 IPC）。 */
export async function currentBearerToken(): Promise<string | null> {
  const accountId = active?.account_id ?? null;
  if (accountId === null) return null;
  return ensureAccessToken(accountId);
}
