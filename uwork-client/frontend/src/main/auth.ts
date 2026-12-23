/**
 * 认证 IPC 面（T03；§3.2 底座整改计划）：renderer → preload → main → 内核 /v1/**
 * （控制面单通道，架构 §2）。
 *
 * 凭据边界：refresh 由本模块经 auth-session-store 加密持久化（access 仅内存）；
 * IPC 仅返回账号展示信息与就绪状态——renderer 拿不到 access/refresh/私钥/票据密钥。
 * 主进程统一续期单飞：并发遇到 access 到期只发一次 refresh，等待者共享结果；
 * 切号/退出使旧续期结果失效，迟到响应不复活旧账号；刷新响应丢失或落盘失败后
 * 不盲重放旧 refresh，明确重新登录恢复（§3.2）。
 * 刷新成功即轮换单一事务：持久化→更新内存 access→同步内核令牌（内核为轮换订阅方），
 * 推送失败降级待补推，不阻断云端调用。
 * 登录成功→本地指纹预检→设备幂等登记/绑定→停引导运行时→按活跃账号根装配账号运行时；设备失败立即终止。
 */

import {
  cancelHumanVerification,
  openHumanVerificationWindow,
  submitHumanVerificationToken,
} from "./human-verification";
import { ipcMain, safeStorage, app } from "electron";
import { readPendingClearFor, removeClearOperation } from "./local-data-record";
import { ensureDeviceRegistered } from "./device";
import { KernelSupervisor } from "./kernel";
import { dataRoot } from "./paths";
import { clearSession, invalidateSessionWrites, loadSession, saveSession } from "./auth-session-store";
import {
  decryptGatewayToken,
  encryptGatewayToken,
  issueGatewayToken,
  revokeGatewayToken,
} from "./gateway-token";
import { ensureGatewayCredential } from "./gateway-credential";
import { refreshPersistedSession, restoreAccount, type PersistedAuthSession, type RestoreResult } from "./auth-restore";
import { loadDeviceSettings, saveDeviceSettings } from "./settings";
import { performLogout, type LogoutResult } from "./logout-flow";
import { cancelAllChatSubscriptions } from "./chat-subscriptions";
import { errorNameOf } from "../shared/safe-error";
import { isAccountKey } from "../shared/safe-ids";
import { mainLog } from "./logging";
import { withTraceHeader } from "./trace";

function accountKeyField(accountId: string | null | undefined): Record<string, string> {
  return typeof accountId === "string" && isAccountKey(accountId)
    ? { account_key: accountId }
    : {};
}

const supervisor = new KernelSupervisor();
let started: Promise<number> | null = null;
// 引导运行时就绪标记与后台重启屏障：退出后内核重启不再阻塞 IPC 返回，
// 但登录页随后的认证配置请求仍会等待重启完成，避免打到正在退场的账号运行时。
let bootstrapReady = false;
let runtimeRestart: Promise<void> | null = null;
let logoutInFlight: LogoutFlight | null = null;
// 账号运行时启动窗口：supervisor.start(accountId) 内部会回调 onReady 链（凭证补推等），
// 该链中的 ensureKernel 豁免退出重启屏障（否则与排在其后的 runtimeRestart 互锁）；
// 普通 IPC 不在此窗口内，仍必须等待重启完成（M1）。
let accountStartInFlight = false;

// 本地数据清除边界（US-CLI-52；§11.18.6）：清除期间拒绝新登录/切号/恢复与相关凭据写入。
let dataClearBoundary: string | null = null;

export function beginLocalDataClearBoundary(accountId: string): void {
  dataClearBoundary = accountId;
}

export function endLocalDataClearBoundary(): void {
  dataClearBoundary = null;
}

function clearPendingError(detail: string): Error & {
  code: string;
  detail: string;
  status: number;
} {
  return Object.assign(new Error(detail), {
    code: "LOCAL_DATA_CLEAR_PENDING",
    detail,
    status: 409,
  });
}

/**
 * 账号清除前挂起认证域：进入清除边界、作废持久登录恢复与迟到写入、撤销内存会话。
 * 不恢复引导运行时；失败/继续仍受清除记录阻断。
 */
export async function suspendAccountForLocalClear(accountId: string): Promise<void> {
  beginLocalDataClearBoundary(accountId);
  cancelAllChatSubscriptions();
  invalidateSessionWrites();
  try {
    revokeGatewayToken(app.getPath("userData"), accountId);
  } catch {
    // 网关令牌删除失败由后续白名单删除计数
  }
  try {
    await clearSession();
  } catch {
    // 会话密文删除失败由后续白名单删除计数
  }
  resetRuntimeState();
}

/** 当前活跃账号展示信息（IPC 唯一出口；不含任何凭据）。 */
interface ActiveAccountInfo {
  account_id: string;
  email: string;
  display_name?: string;
  runtime: "bootstrap" | "account";
}

let active: ActiveAccountInfo | null = null;

// 只读生命周期监听：仅通知活跃账号变化，不参与鉴权状态或凭据读写
type ActiveAccountChangeListener = () => void;
const activeAccountChangeListeners = new Set<ActiveAccountChangeListener>();

/** 注册活跃账号生命周期变化监听（登录/恢复/登出）；返回取消函数。 */
export function onActiveAccountChange(listener: ActiveAccountChangeListener): () => void {
  activeAccountChangeListeners.add(listener);
  return () => {
    activeAccountChangeListeners.delete(listener);
  };
}

function notifyActiveAccountChange(): void {
  for (const listener of [...activeAccountChangeListeners]) {
    try {
      listener();
    } catch {
      // 监听方异常不影响鉴权生命周期
    }
  }
}

// —— 续期单飞（§3.2）——
interface SessionOwner {
  account_id: string;
  epoch: number;
}

interface AccessState {
  account_id: string;
  accessToken: string;
  expiresAt: number;
  epoch: number;
}

interface MemorySessionState {
  owner: SessionOwner;
  session: PersistedAuthSession;
}

interface RefreshFlight {
  owner: SessionOwner;
  promise: Promise<{ accessToken: string; epoch: number } | null>;
}

interface LogoutAttempt {
  owner: SessionOwner | null;
  epoch: number;
  clearedEpoch: number | null;
}

interface LogoutFlight {
  attempt: LogoutAttempt;
  promise: Promise<LogoutResult>;
}

let owner: SessionOwner | null = null;
let sessionEpoch = 0;
let access: AccessState | null = null;
// 当前会话最新真实 refresh 来源（登录/续期/恢复共享）；退出或切换会话即清空。
let memorySession: MemorySessionState | null = null;
let refreshInFlight: RefreshFlight | null = null;
interface RestoreFlight {
  epoch: number;
  promise: Promise<RestoreResult>;
}
let restoreInFlight: RestoreFlight | null = null;
const ACCESS_TTL_MS = 14 * 60 * 1000; // 服务端 15 分钟；提前 1 分钟进入续期窗口

function isOwner(target: SessionOwner | null | undefined): target is SessionOwner {
  return target != null && owner !== null
    && owner.account_id === target.account_id
    && owner.epoch === target.epoch;
}

function ownerOf(accountId: string): SessionOwner | null {
  return owner !== null && owner.account_id === accountId ? owner : null;
}

function readMemorySession(target: SessionOwner): PersistedAuthSession | null {
  return memorySession !== null
    && memorySession.owner.account_id === target.account_id
    && memorySession.owner.epoch === target.epoch
    && memorySession.session.account_id === target.account_id
    ? memorySession.session
    : null;
}

function rememberSessionFor(target: SessionOwner, session: PersistedAuthSession): void {
  if (isOwner(target) && session.account_id === target.account_id) {
    memorySession = { owner: target, session };
  }
}

async function persistSessionFor(
  target: SessionOwner,
  session: PersistedAuthSession,
): Promise<boolean> {
  if (!isOwner(target) || session.account_id !== target.account_id) return false;
  if (dataClearBoundary === session.account_id) return false;
  const pendingClear = readPendingClearFor(session.account_id);
  if (pendingClear !== null && pendingClear.status !== "stopped") return false;
  const persisted = await saveSession(session);
  return persisted && isOwner(target);
}

async function clearSessionFor(target: SessionOwner): Promise<void> {
  if (!isOwner(target)) return;
  await clearSession();
}

function invalidateWrites(): void {
  invalidateSessionWrites();
}

function resetRuntimeState(): number {
  sessionEpoch += 1;
  owner = null;
  active = null;
  access = null;
  memorySession = null;
  clearRefreshTimer();
  proactiveRetry = 0;
  kernelTokenDesired = null;
  refreshInFlight = null;
  invalidateWrites();
  notifyActiveAccountChange();
  return sessionEpoch;
}

function startLifecycle(accountId: string): SessionOwner {
  const epoch = resetRuntimeState();
  const next: SessionOwner = { account_id: accountId, epoch };
  owner = next;
  return next;
}

function claimLifecycle(accountId: string, epoch: number): SessionOwner | null {
  if (sessionEpoch !== epoch) return null;
  const next: SessionOwner = { account_id: accountId, epoch };
  owner = next;
  return next;
}

function beginLogoutAttempt(): LogoutAttempt {
  const previous = owner;
  sessionEpoch += 1;
  let nextOwner: SessionOwner | null = null;
  if (previous !== null) {
    nextOwner = { account_id: previous.account_id, epoch: sessionEpoch };
    owner = nextOwner;
    if (access !== null && access.account_id === previous.account_id
        && access.epoch === previous.epoch) {
      access = { ...access, epoch: nextOwner.epoch };
    }
    if (memorySession !== null && memorySession.owner.account_id === previous.account_id
        && memorySession.owner.epoch === previous.epoch) {
      memorySession = { owner: nextOwner, session: memorySession.session };
    }
  }
  refreshInFlight = null;
  invalidateWrites();
  return { owner: nextOwner, epoch: sessionEpoch, clearedEpoch: null };
}

function isLogoutOwned(attempt: LogoutAttempt): boolean {
  if (attempt.clearedEpoch !== null) {
    return sessionEpoch === attempt.clearedEpoch && owner === null;
  }
  if (sessionEpoch !== attempt.epoch) return false;
  return attempt.owner === null ? owner === null : isOwner(attempt.owner);
}

function ownerLostError(): Error & { detail: string } {
  return Object.assign(new Error("会话已切换，旧恢复结果已忽略"), {
    detail: "会话已切换，旧恢复结果已忽略",
  });
}

function assertOwner(target: SessionOwner): void {
  if (!isOwner(target)) throw ownerLostError();
}

// 内核不自行续期，主进程空闲时也必须主动刷新并推送令牌。
const PROACTIVE_REFRESH_AHEAD_MS = 60_000;
const PROACTIVE_REFRESH_RETRY_MS = 30_000;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let proactiveRetry = 0;

function clearRefreshTimer(): void {
  if (refreshTimer !== null) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
}

function armRefreshTimer(accountId: string, delay: number): void {
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    const currentOwner = ownerOf(accountId);
    if (currentOwner === null) return;
    void proactiveRefresh(currentOwner).catch((error) => {
      console.warn("凭证轮换：主动续期失败 error=" + errorNameOf(error));
    });
  }, delay);
  refreshTimer.unref?.();
}

function scheduleProactiveRefresh(target: SessionOwner, expiresAt: number): void {
  if (!isOwner(target)) return;
  clearRefreshTimer();
  proactiveRetry = 0;
  armRefreshTimer(target.account_id, Math.max(0, expiresAt - Date.now() - PROACTIVE_REFRESH_AHEAD_MS));
}

async function proactiveRefresh(target: SessionOwner): Promise<void> {
  if (!isOwner(target)) return;
  if (access === null || access.account_id !== target.account_id
      || access.epoch !== target.epoch) return;
  let token: string | null = null;
  try {
    token = await ensureAccessToken(target.account_id, { force: true });
  } catch (error) {
    console.warn("凭证轮换：主动续期异常，稍后重试 error=" + errorNameOf(error));
  }
  if (!isOwner(target)) return;
  if (token !== null) return; // 成功路径由 ensureAccessToken 重排下一次主动续期
  // 刷新失败（网络/服务暂不可用）：不清登录态，退避重试直到成功或登出/切号。
  proactiveRetry += 1;
  armRefreshTimer(target.account_id, Math.min(PROACTIVE_REFRESH_AHEAD_MS, PROACTIVE_REFRESH_RETRY_MS * proactiveRetry));
}

// —— 轮换事务：内核为订阅方 ——
// 内核令牌是登录时的快照；刷新后不同步则 15 分钟后内核云端调用全部 401
// （认证失效再被误报成权限冲突）。推送失败降级为待补推，由下一次取令牌
// 把内核收敛到最新令牌，不阻断本次调用。
let kernelTokenDesired: string | null = null;
let kernelTokenPush: Promise<void> | null = null;

async function drainKernelTokenPush(): Promise<void> {
  while (kernelTokenDesired !== null) {
    const next = kernelTokenDesired;
    try {
      await supervisor.pushAuthState({ loginToken: next });
    } catch (error) {
      console.warn("凭证轮换：内核令牌同步失败，待下次取令牌补推 error=" + errorNameOf(error));
      return;
    }
    if (kernelTokenDesired === next) kernelTokenDesired = null;
  }
}

/** 把内核令牌收敛到 token；在途推送共享同一循环，后续轮换由循环取最新值。 */
function syncKernelLoginToken(token: string): Promise<void> {
  kernelTokenDesired = token;
  kernelTokenPush ??= drainKernelTokenPush().finally(() => {
    kernelTokenPush = null;
  });
  return kernelTokenPush;
}

/** 待补推收敛：令牌已被新轮换或退出取代则作废，否则重试同步。 */
async function flushPendingKernelToken(target: SessionOwner): Promise<void> {
  const token = kernelTokenDesired;
  if (token === null) return;
  if (!isOwner(target) || access === null || access.account_id !== target.account_id
      || access.epoch !== target.epoch || access.accessToken !== token) {
    kernelTokenDesired = null;
    return;
  }
  await syncKernelLoginToken(token);
}

function accessValidFor(target: SessionOwner): boolean {
  return access !== null && access.account_id === target.account_id
    && access.epoch === target.epoch && Date.now() < access.expiresAt;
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

/** 主进程统一续期：单飞覆盖读源→旋转→落盘→推送全链，结果按账号+会话代际校验。 */
async function ensureAccessToken(
  accountId: string,
  options?: { force?: boolean },
): Promise<string | null> {
  const flightOwner = ownerOf(accountId);
  if (flightOwner === null) return null;
  if (!options?.force && accessValidFor(flightOwner)) {
    if (kernelTokenDesired !== null) await flushPendingKernelToken(flightOwner);
    if (!isOwner(flightOwner)) return null;
    if (accessValidFor(flightOwner)) return access!.accessToken;
  }
  const existing = refreshInFlight;
  if (existing !== null && existing.owner.account_id === flightOwner.account_id
      && existing.owner.epoch === flightOwner.epoch) {
    const shared = await existing.promise;
    if (!isOwner(flightOwner) || shared === null || shared.epoch !== flightOwner.epoch) {
      return null;
    }
    return shared.accessToken;
  }
  const flight: RefreshFlight = { owner: flightOwner, promise: Promise.resolve(null) };
  flight.promise = (async (): Promise<{ accessToken: string; epoch: number } | null> => {
    await ensureKernel();
    if (!isOwner(flightOwner)) return null;
    const source = readMemorySession(flightOwner) ?? await loadSession();
    if (!isOwner(flightOwner)) return null;
    if (source === null || source.account_id !== accountId) return null;
    const outcome = await refreshPersistedSession(source, {
      request: refreshRequest,
      saveSession: (session) => persistSessionFor(flightOwner, session),
      clearSession: () => clearSessionFor(flightOwner),
      ensureKernel,
      establishRuntime: async () => {},
      now: Date.now,
      rememberSession: (session) => rememberSessionFor(flightOwner, session),
    }, flightOwner.epoch, () => isOwner(flightOwner));
    if (outcome.kind !== "refreshed") {
      if (outcome.kind === "unauthenticated" && isOwner(flightOwner)) {
        memorySession = null;
        access = null;
      }
      return null;
    }
    if (!isOwner(flightOwner)) return null;
    const rotated: PersistedAuthSession = {
      account_id: accountId,
      email: source.email,
      ...(outcome.display_name === undefined ? {} : { display_name: outcome.display_name }),
      refresh_token: outcome.refresh_token,
    };
    rememberSessionFor(flightOwner, rotated);
    access = {
      account_id: accountId,
      accessToken: outcome.access_token,
      expiresAt: outcome.expires_at,
      epoch: flightOwner.epoch,
    };
    // 轮换＝全消费方同步：内核持登录时快照，不推送则 15min 后云端调用全 401
    await syncKernelLoginToken(outcome.access_token);
    if (!isOwner(flightOwner)) return null;
    const current = access;
    if (current === null || current.accessToken !== outcome.access_token
        || current.epoch !== flightOwner.epoch) {
      return null;
    }
    scheduleProactiveRefresh(flightOwner, outcome.expires_at);
    return { accessToken: outcome.access_token, epoch: flightOwner.epoch };
  })();
  refreshInFlight = flight;
  try {
    const result = await flight.promise;
    if (!isOwner(flightOwner) || result === null || result.epoch !== flightOwner.epoch) {
      return null;
    }
    return result.accessToken;
  } finally {
    if (refreshInFlight === flight) refreshInFlight = null;
  }
}

async function ensureKernel(): Promise<void> {
  // M1：退出重启屏障——普通 IPC 必须等待 runtimeRestart（stopLocked→引导运行时重启）
  // 完成后再发请求，避免打到正在退场的旧端口。仅账号运行时启动中的 onReady 调用链
  // 显式豁免（supervisor.start 内部回调会 await 本函数；等待排在其后的重启会互锁），
  // 不以 account 非空全局跳过等待。
  if (!accountStartInFlight && runtimeRestart !== null) await runtimeRestart;
  if (supervisor.account !== null || bootstrapReady) return;
  if (started === null) {
    started = supervisor.start(null)
      .then((port) => {
        bootstrapReady = true;
        return port;
      })
      .finally(() => {
        started = null;
      });
  }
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
  const response = await fetch(`${serverOrigin()}${upstreamPath}`, withTraceHeader({
    method,
    headers: {
      "content-type": "application/json",
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
    },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
  }));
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
  sessionOwner: SessionOwner,
): Promise<void> {
  assertOwner(sessionOwner);
  const root = app.getPath("userData");
  const previous = await decryptGatewayToken(root, accountId, async (value) =>
    (await safeStorage.decryptStringAsync(value)).result,
  );
  assertOwner(sessionOwner);
  let gatewayToken = previous?.token ?? null;
  if (gatewayToken === null) {
    const issued = await issueGatewayToken(
      accountId,
      serverOrigin(),
      loginToken,
      deviceId,
      (url, init) => fetch(url, withTraceHeader(init)),
      async () => {},
    );
    assertOwner(sessionOwner);
    gatewayToken = issued.token;
    await encryptGatewayToken(root, accountId, issued, (value) => safeStorage.encryptStringAsync(value));
  }
  assertOwner(sessionOwner);
  accountStartInFlight = true;
  try {
    await supervisor.start(accountId, { loginToken, gatewayToken });
    assertOwner(sessionOwner);
  } finally {
    accountStartInFlight = false;
  }
  bootstrapReady = false;
  assertOwner(sessionOwner);
  await supervisor.pushAuthState({ loginToken, gatewayToken });
  assertOwner(sessionOwner);
  // 新运行时已收本次登录/恢复令牌，旧待补推随之作废
  kernelTokenDesired = null;
  await ensureGatewayCredential(
    (url, init) => kernelTicketJson(
      url,
      init?.body === undefined ? undefined : JSON.parse(String(init.body)),
      {},
      accountId,  // B1：登录窗口内按本次登录账号强校，不随切号漂移
    ),
    serverOrigin(),
  );
  assertOwner(sessionOwner);
  active = { account_id: accountId, email, display_name: displayName, runtime: "account" };
  notifyActiveAccountChange();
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
  if (dataClearBoundary !== null) {
    throw clearPendingError("正在清除本地数据，暂不能登录或切换账号");
  }
  const pendingClear = readPendingClearFor(accountId);
  if (pendingClear !== null && pendingClear.status !== "stopped") {
    throw clearPendingError("该账号本地数据清除未完成，请先在恢复界面继续或停止清除");
  }
  const previousAccount = active?.account_id ?? null;
  const sessionOwner = startLifecycle(accountId);
  const email = normalizeEmail(emailHint) || normalizeEmail(body.email);
  const displayName = typeof body.display_name === "string" ? body.display_name : undefined;
  const accessToken = typeof body.access_token === "string" ? body.access_token : null;
  const loginSession: PersistedAuthSession = {
    account_id: accountId,
    email,
    ...(displayName === undefined ? {} : { display_name: displayName }),
    refresh_token: refreshToken,
  };
  let deviceId: string | null = null;
  if (accessToken !== null) {
    deviceId = (await ensureDeviceRegistered(supervisor, accountId, accessToken)).device_id;
    assertOwner(sessionOwner);
  }
  assertOwner(sessionOwner);
  const persisted = await persistSessionFor(sessionOwner, loginSession);
  assertOwner(sessionOwner);
  rememberSessionFor(sessionOwner, loginSession);
  if (email !== "") {
    saveDeviceSettings(dataRoot(), { auth: { last_account_email: email } });
  }
  access = {
    account_id: accountId,
    accessToken: accessToken ?? "",
    expiresAt: accessExpiry(body.expires_in),
    epoch: sessionOwner.epoch,
  };
  scheduleProactiveRefresh(sessionOwner, access.expiresAt);
  const loginToken = accessToken ?? await ensureAccessToken(accountId);
  assertOwner(sessionOwner);
  if (loginToken === null) throw new Error("无法建立账号运行时：登录态不可用");
  if (deviceId === null) {
    deviceId = (await ensureDeviceRegistered(supervisor, accountId, loginToken)).device_id;
    assertOwner(sessionOwner);
  }
  await establishAccountRuntime(
    accountId, loginToken, email, displayName, deviceId, sessionOwner,
  );
  assertOwner(sessionOwner);
  started = null;
  mainLog("INFO", "main", "auth.login", accountKeyField(accountId));
  if (previousAccount !== null && previousAccount !== accountId) {
    mainLog("INFO", "main", "auth.account_switch", {
      ...(isAccountKey(previousAccount) ? { from_account_key: previousAccount } : {}),
      ...(isAccountKey(accountId) ? { to_account_key: accountId } : {}),
    });
  }
  const remainingPending = readPendingClearFor(accountId);
  if (remainingPending !== null && remainingPending.status === "stopped") {
    removeClearOperation();
  }
  return persisted ? "encrypted" : "memory_only";
}

const AUTH_SERVER_TIMEOUT_MS = 4_000;

/** 认证登出直连 server（不经内核）：内核即将退场，不能把远端撤销绑在它身上。 */
function authServerRequest(path: string, init: RequestInit): Promise<Response> {
  return fetch(`${serverOrigin()}/api/v1${path.slice("/v1".length)}`, withTraceHeader({
    ...init,
    signal: AbortSignal.timeout(AUTH_SERVER_TIMEOUT_MS),
  }));
}

function currentRevocationToken(accountId: string): string | null {
  const currentOwner = ownerOf(accountId);
  return currentOwner !== null && accessValidFor(currentOwner)
    ? access!.accessToken
    : null;
}

/** 清内存态与账号专属网关令牌；文件删除失败不回滚已确认的本地登出。 */
function clearLocalAuthState(accountId: string | null): void {
  cancelAllChatSubscriptions();
  mainLog("INFO", "main", "auth.logout", accountKeyField(accountId));
  if (accountId !== null && accountId !== "") {
    try {
      revokeGatewayToken(app.getPath("userData"), accountId);
    } catch (error) {
      console.warn("退出登录：网关令牌缓存删除失败 error=" + errorNameOf(error));
    }
  }
  resetRuntimeState();
}

/** 后台回引导运行时：退出 IPC 不等待冷启动；随后的内核请求经 runtimeRestart 等待屏障。 */
function restartBootstrapRuntime(): void {
  if (runtimeRestart !== null) return;
  bootstrapReady = false;
  started = null;
  runtimeRestart = supervisor.start(null)
    .then(() => {
      bootstrapReady = true;
    })
    .catch((error) => {
      console.warn("退出登录：引导运行时重启失败 error=" + errorNameOf(error));
    })
    .finally(() => {
      runtimeRestart = null;
    });
}

async function refreshAccessTokenForLogout(refreshToken: string): Promise<string | null> {
  try {
    const response = await authServerRequest("/v1/auth/refresh", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refresh_token: refreshToken }),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { access_token?: unknown };
    return typeof body.access_token === "string" ? body.access_token : null;
  } catch {
    return null;
  }
}

async function revokeRemoteSession(accessToken: string): Promise<boolean> {
  try {
    const response = await authServerRequest("/v1/auth/logout", {
      method: "POST",
      headers: { authorization: `Bearer ${accessToken}` },
    });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * 退出：先删除本地持久会话，成功后立即清内存态并异步重启内核；
 * 远端撤销最多等待 800ms（令牌刷新与撤销均在后台完成），网络问题不再拖住页面跳转。
 * 同一时刻的重复退出共享一次执行结果。
 */
function logoutCurrent(): Promise<LogoutResult> {
  if (logoutInFlight !== null && isLogoutOwned(logoutInFlight.attempt)) {
    return logoutInFlight.promise;
  }
  const attempt = beginLogoutAttempt();
  let localCleared = false;
  const started = performLogout({
    loadSession: async () => {
      if (!isLogoutOwned(attempt)) return null;
      const currentOwner = attempt.owner;
      if (currentOwner !== null) {
        const memory = readMemorySession(currentOwner);
        if (memory !== null) return memory;
      }
      return loadSession();
    },
    currentAccountId: () => (isLogoutOwned(attempt) ? active?.account_id ?? null : null),
    accessTokenFor: (accountId) =>
      isLogoutOwned(attempt) ? currentRevocationToken(accountId) : null,
    clearPersistedSession: async () => {
      if (!isLogoutOwned(attempt)) return;
      await clearSession();
    },
    clearLocalState: (accountId) => {
      if (!isLogoutOwned(attempt)) return;
      clearLocalAuthState(accountId);
      localCleared = true;
      attempt.clearedEpoch = sessionEpoch;
    },
    restartRuntime: () => {
      if (!localCleared || attempt.clearedEpoch === null
          || sessionEpoch !== attempt.clearedEpoch) return;
      restartBootstrapRuntime();
    },
    refreshAccessToken: async (refreshToken) => {
      if (!isLogoutOwned(attempt)) return null;
      return refreshAccessTokenForLogout(refreshToken);
    },
    revokeRemote: async (accessToken) => {
      if (!isLogoutOwned(attempt)) return false;
      return revokeRemoteSession(accessToken);
    },
  });
  const flight: LogoutFlight = {
    attempt,
    promise: started.then((result) => {
      if (attempt.clearedEpoch === null || sessionEpoch !== attempt.clearedEpoch) {
        return { logged_out: false, remote_confirmed: false };
      }
      mainLog("INFO", "main", "auth.logout_result", {
        logged_out: result.logged_out,
        remote_confirmed: result.remote_confirmed,
      });
      return result;
    }),
  };
  logoutInFlight = flight;
  const clearFlight = (): void => {
    if (logoutInFlight === flight) logoutInFlight = null;
  };
  void flight.promise.then(clearFlight, clearFlight);
  return flight.promise;
}

/** 重启恢复：先启动内核再刷新；并发调用共享同一次恢复。 */
async function restoreSession(): Promise<RestoreResult> {
  if (dataClearBoundary !== null) {
    return { account: null, restore_status: "unavailable", detail: "正在清除本地数据，旧会话不可恢复" };
  }
  if (logoutInFlight !== null && isLogoutOwned(logoutInFlight.attempt)) {
    return logoutInFlight.attempt.clearedEpoch !== null
      ? { account: null, restore_status: "logged_out" }
      : { account: null, restore_status: "unavailable", detail: "正在退出登录，旧会话不可恢复" };
  }
  if (restoreInFlight !== null && restoreInFlight.epoch === sessionEpoch) {
    return restoreInFlight.promise;
  }
  const retained = owner !== null && memorySession !== null
    && memorySession.owner.account_id === owner.account_id
    && memorySession.owner.epoch === owner.epoch
    ? memorySession.session
    : null;
  const lifecycleEpoch = resetRuntimeState();
  const run = (async (): Promise<RestoreResult> => {
    const disk = retained === null ? await loadSession() : null;
    if (sessionEpoch !== lifecycleEpoch) {
      return { account: null, restore_status: "unavailable", detail: "会话已切换，旧恢复结果已忽略" };
    }
    const persisted = retained ?? disk;
    if (persisted === null) return { account: null, restore_status: "logged_out" };
    // 本地数据清除未完成时阻断自动恢复（§11.18.6）：不启动原账号，
    // 由登录前恢复面提供“继续清除 / 停止并保留剩余”。
    const pendingClear = readPendingClearFor(persisted.account_id);
    if (pendingClear !== null) {
      return {
        account: null,
        restore_status: "unavailable",
        code: "LOCAL_DATA_CLEAR_PENDING",
        detail: "本机有待完成的本地数据清除操作，该账号不会自动恢复",
      };
    }
    const restoreOwner = claimLifecycle(persisted.account_id, lifecycleEpoch);
    if (restoreOwner === null) {
      return { account: null, restore_status: "unavailable", detail: "会话已切换，旧恢复结果已忽略" };
    }
    if (retained !== null) {
      rememberSessionFor(restoreOwner, retained);
    }
    const isCurrent = () => isOwner(restoreOwner);
    const result = await restoreAccount(persisted, {
      request: refreshRequest,
      saveSession: (session) => persistSessionFor(restoreOwner, session),
      clearSession: () => clearSessionFor(restoreOwner),
      ensureKernel,
      establishRuntime: async (input) => {
        const device = await ensureDeviceRegistered(
          supervisor, input.account_id, input.access_token,
        );
        assertOwner(restoreOwner);
        await establishAccountRuntime(
          input.account_id,
          input.access_token,
          input.email,
          input.display_name,
          device.device_id,
          restoreOwner,
        );
        if (isCurrent()) {
          access = {
            account_id: input.account_id,
            accessToken: input.access_token,
            expiresAt: input.expires_at,
            epoch: restoreOwner.epoch,
          };
          scheduleProactiveRefresh(restoreOwner, input.expires_at);
        }
      },
      rememberSession: (session) => rememberSessionFor(restoreOwner, session),
      now: Date.now,
    }, restoreOwner.epoch, isCurrent);
    if (!isCurrent()) {
      return result.restore_status === "restored"
        ? { account: null, restore_status: "unavailable", detail: "会话已切换，旧恢复结果已忽略" }
        : result;
    }
    if (result.restore_status === "logged_out") {
      resetRuntimeState();
      return result;
    }
    if (result.restore_status === "restored" && result.account !== null) {
      active = { ...result.account, runtime: "account" };
      started = null;
      notifyActiveAccountChange();
      mainLog("INFO", "main", "auth.restore", {
        status: "restored",
        ...accountKeyField(result.account.account_id),
      });
    }
    return result;
  })();
  const flight: RestoreFlight = { epoch: lifecycleEpoch, promise: run };
  restoreInFlight = flight;
  try {
    return await run;
  } finally {
    if (restoreInFlight === flight) restoreInFlight = null;
  }
}

/** 设备身份失败投影：沿既有错误码→文案口径返回，登录页保留可重试表单。 */
function deviceFailureResult(error: unknown): { status: number; body: Record<string, unknown> } | null {
  if (!(error instanceof Error)) return null;
  const candidate = error as Error & {
    code?: unknown; detail?: unknown; status?: unknown; traceId?: unknown;
  };
  if (typeof candidate.code !== "string" || typeof candidate.detail !== "string") return null;
  return {
    status: typeof candidate.status === "number" ? candidate.status : 502,
    body: {
      code: candidate.code,
      message: candidate.detail,
      ...(typeof candidate.traceId === "string" ? { trace_id: candidate.traceId } : {}),
    },
  };
}

async function completeLogin(
  result: { status: number; body: Record<string, unknown> },
  emailHint: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  if (result.status !== 200) return accountView(result, "encrypted");
  try {
    return accountView(result, await establishSession(result.body, emailHint));
  } catch (error) {
    const failure = deviceFailureResult(error);
    if (failure !== null) return failure;
    throw error;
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
    if (dataClearBoundary !== null) {
      return { status: 409, body: { code: "LOCAL_DATA_CLEAR_PENDING", detail: "正在清除本地数据，暂不能登录或切换账号" } };
    }
    return completeLogin(await kernelJson("/v1/auth/register/email", payload), payload.email);
  });

  ipcMain.handle("auth:login", async (_e, payload: Record<string, string>) => {
    if (dataClearBoundary !== null) {
      return { status: 409, body: { code: "LOCAL_DATA_CLEAR_PENDING", detail: "正在清除本地数据，暂不能登录或切换账号" } };
    }
    return completeLogin(await kernelJson("/v1/auth/login/email", payload), payload.email);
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
 *
 * B1：``expectedAccountId`` 为载荷账号。``await ensureKernel()`` 之后、发起请求之前
 * **同步**复核内核运行时账号（其间无 await，端口/账号不会在检查与请求之间切换）；
 * 不一致即拒签（409），零跨账号写入——切号窗口内旧账号的载荷不会被签成新账号票据。
 * 签票主体必须具名：不再回退空字符串（``supervisor.account ?? active ?? ""``）。
 */
export async function kernelTicketJson(
  path: string,
  body?: unknown,
  extraHeaders: Record<string, string> = {},
  expectedAccountId?: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  await ensureKernel();
  const runtimeAccount = supervisor.account;
  const accountId = expectedAccountId ?? runtimeAccount ?? activeAccountId();
  if (accountId === null) {
    return { status: 401, body: { detail: "内核运行时未就绪（无账号主体），拒绝签票" } };
  }
  if (expectedAccountId !== undefined && runtimeAccount !== expectedAccountId) {
    return {
      status: 409,
      body: { detail: "内核运行时账号已切换，拒绝跨账号调用（本次载荷已放弃）" },
    };
  }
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
