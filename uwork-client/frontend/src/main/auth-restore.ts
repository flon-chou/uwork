import { errorNameOf } from "../shared/safe-error";

export interface PersistedAuthSession {
  account_id: string;
  email: string;
  display_name?: string;
  refresh_token: string;
}

export interface SessionRefreshDeps {
  request: (path: string, init: {
    method: string; headers: Record<string, string>; body: string;
  }) => Promise<{ status: number; body: Record<string, unknown> }>;
  saveSession: (session: PersistedAuthSession) => Promise<boolean>;
  clearSession: () => Promise<void>;
  ensureKernel: () => Promise<void>;
  establishRuntime: (input: {
    account_id: string; email: string; display_name?: string; access_token: string; expires_at: number;
  }) => Promise<void>;
  now: () => number;
  /** 记录已轮换真实会话于主进程内存；落盘失败/成功都以它作为最新 refresh 来源。 */
  rememberSession?: (session: PersistedAuthSession) => void;
}

export type RefreshOutcome =
  | {
    kind: "refreshed";
    access_token: string;
    refresh_token: string;
    display_name?: string;
    expires_at: number;
    session_persistence: "encrypted" | "memory_only";
  }
  | { kind: "unauthenticated" }
  | { kind: "unavailable"; detail: string }
  | { kind: "stale" };

export interface RestoreResult {
  account: { account_id: string; email: string; display_name?: string } | null;
  restore_status: "restored" | "logged_out" | "unavailable";
  detail?: string;
  /** 结构化失败码（设备身份等域错误）；renderer 按既有「错误码→文案」呈现并可重试。 */
  code?: string;
  session_persistence?: "encrypted" | "memory_only";
}

function failureOf(
  error: unknown,
  fallback: string,
): { detail: string; code?: string } {
  const source = typeof error === "object" && error !== null
    ? error as Record<string, unknown> : {};
  const detail = typeof source.detail === "string" ? source.detail : fallback;
  const code = typeof source.code === "string" ? source.code : undefined;
  return { detail, ...(code === undefined ? {} : { code }) };
}

function accessExpiry(body: Record<string, unknown>, now: number): number {
  return typeof body.expires_in === "number" && body.expires_in > 0
    ? now + body.expires_in * 1000
    : now + 14 * 60 * 1000;
}

export async function refreshPersistedSession(
  session: PersistedAuthSession,
  deps: SessionRefreshDeps,
  _generation: number,
  isCurrent: () => boolean,
): Promise<RefreshOutcome> {
  if (!isCurrent()) return { kind: "stale" };
  let response: { status: number; body: Record<string, unknown> };
  try {
    response = await deps.request("/v1/auth/refresh", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refresh_token: session.refresh_token }),
    });
  } catch {
    return isCurrent()
      ? { kind: "unavailable", detail: "网络或内核不可达，持久会话已保留" }
      : { kind: "stale" };
  }
  if (!isCurrent()) return { kind: "stale" };
  if (response.status === 401) {
    await deps.clearSession();
    return isCurrent() ? { kind: "unauthenticated" } : { kind: "stale" };
  }
  if (response.status !== 200) {
    return { kind: "unavailable", detail: `刷新失败（${response.status}），持久会话已保留` };
  }
  const accessToken = response.body.access_token;
  const refreshToken = response.body.refresh_token;
  if (typeof accessToken !== "string" || typeof refreshToken !== "string") {
    return { kind: "unavailable", detail: "刷新响应缺少令牌，持久会话已保留" };
  }
  const displayName =
    typeof response.body.display_name === "string" ? response.body.display_name : session.display_name;
  const rotated: PersistedAuthSession = {
    account_id: session.account_id,
    email: session.email,
    ...(displayName === undefined ? {} : { display_name: displayName }),
    refresh_token: refreshToken,
  };
  let persisted: boolean;
  try {
    persisted = await deps.saveSession(rotated);
  } catch (error) {
    // 服务端已轮换：落盘失败不得丢弃新 refresh_token 重放旧令牌，按 memory_only 留内存
    console.warn("凭证轮换：持久化失败，新令牌仅保留在内存 error=" + errorNameOf(error));
    persisted = false;
  }
  if (!isCurrent()) return { kind: "stale" };
  deps.rememberSession?.(rotated);
  return {
    kind: "refreshed",
    access_token: accessToken,
    refresh_token: refreshToken,
    display_name: displayName,
    expires_at: accessExpiry(response.body, deps.now()),
    session_persistence: persisted ? "encrypted" : "memory_only",
  };
}

export async function restoreAccount(
  session: PersistedAuthSession,
  deps: SessionRefreshDeps,
  generation: number,
  isCurrent: () => boolean,
): Promise<RestoreResult> {
  try {
    await deps.ensureKernel();
  } catch {
    return { account: null, restore_status: "unavailable", detail: "本地内核启动失败，持久会话已保留" };
  }
  const refreshed = await refreshPersistedSession(session, deps, generation, isCurrent);
  if (refreshed.kind === "unauthenticated") {
    return { account: null, restore_status: "logged_out" };
  }
  if (refreshed.kind === "unavailable") {
    return { account: null, restore_status: "unavailable", detail: refreshed.detail };
  }
  if (refreshed.kind === "stale") {
    return { account: null, restore_status: "unavailable", detail: "会话已切换，旧恢复结果已忽略" };
  }
  try {
    await deps.establishRuntime({
      account_id: session.account_id,
      email: session.email,
      display_name: refreshed.display_name ?? session.display_name,
      access_token: refreshed.access_token,
      expires_at: refreshed.expires_at,
    });
  } catch (error) {
    return {
      account: null,
      restore_status: "unavailable",
      ...failureOf(error, "账号运行时恢复失败，持久会话已保留"),
    };
  }
  if (!isCurrent()) {
    return { account: null, restore_status: "unavailable", detail: "会话已切换，旧恢复结果已忽略" };
  }
  return {
    account: {
      account_id: session.account_id,
      email: session.email,
      display_name: refreshed.display_name ?? session.display_name,
    },
    restore_status: "restored",
    session_persistence: refreshed.session_persistence,
  };
}
