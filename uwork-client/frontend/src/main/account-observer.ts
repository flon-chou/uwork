/**
 * 主进程账号元数据观察器（US-CLI-57；§11.18.4）。
 *
 * 单一观察器：登录完成后启动，切号/退出/清除前停止；周期固定 60 秒，单飞请求，
 * 离线不快速重试；页面焦点恢复可触发同一次检查（受同一最小间隔约束）。
 * 只读既有接口（专家清单/版本检查、余额、订阅、公开定价），不发起模型调用、
 * 不自动同步或安装；首次快照只建变更基线，不把已到期窗口中的当前提醒当新事件重投。
 */

import {
  activeAccountId,
  anonJsonDirect,
  authedJsonDirect,
  kernelTicketJson,
  onActiveAccountChange,
} from "./auth";
import { deliver, markNotificationProcessed } from "./notifications";

export const OBSERVER_PERIOD_MS = 60_000;

type DirectFn = (
  path: string,
  init?: { method?: string; body?: unknown },
) => Promise<{ status: number; body: Record<string, unknown> }>;

type TicketFn = (
  path: string,
  body?: unknown,
  extraHeaders?: Record<string, string>,
  expectedAccountId?: string,
) => Promise<{ status: number; body: Record<string, unknown> }>;

export interface ObserverDeps {
  activeAccountId: () => string | null;
  authedJson: DirectFn;
  anonJson: DirectFn;
  kernelTicketJson: TicketFn;
}

let deps: ObserverDeps = {
  activeAccountId,
  authedJson: authedJsonDirect,
  anonJson: anonJsonDirect,
  kernelTicketJson,
};

/** 测试注入（返回恢复函数）；生产不调用。 */
export function setAccountObserverDeps(overrides: Partial<ObserverDeps>): () => void {
  const previous = deps;
  deps = { ...deps, ...overrides };
  return () => {
    deps = previous;
  };
}

let timer: ReturnType<typeof setInterval> | null = null;
let currentAccountId: string | null = null;
let inFlight: Promise<void> | null = null;
let lastAttemptAt = 0;
let subscribed = false;
const baselineDone = new Set<string>();
const lastPositiveBalance = new Map<string, number>();

function numberValue(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function localDateKey(now: Date): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function stopTimer(): void {
  if (timer !== null) {
    clearInterval(timer);
    timer = null;
  }
}

function syncAccountObserver(): void {
  const accountId = deps.activeAccountId();
  if (accountId === currentAccountId) return;
  stopTimer();
  currentAccountId = accountId;
  inFlight = null;
  lastAttemptAt = 0;
  if (accountId === null) return;
  timer = setInterval(() => {
    void runAccountObserverCheck(true);
  }, OBSERVER_PERIOD_MS);
  void runAccountObserverCheck(true);
}

/** 登录完成启动、切号/退出/清除前停止（订阅主进程活跃账号变化）。 */
export function startAccountObserver(): void {
  if (!subscribed) {
    subscribed = true;
    onActiveAccountChange(syncAccountObserver);
  }
  syncAccountObserver();
}

/** 停止当前账号观察器（切号/退出/清除前）；不解除账号变化订阅。 */
export function stopAccountObserver(): void {
  stopTimer();
  currentAccountId = null;
  inFlight = null;
  lastAttemptAt = 0;
}

/** 清除失败/停止后恢复观察（重新读取当前活跃账号）。 */
export function resumeAccountObserver(): void {
  const accountId = deps.activeAccountId();
  currentAccountId = null;
  syncAccountObserver();
  void accountId;
}

/** 页面焦点恢复触发的同一次检查（单飞；60 秒内不重复；离线失败按下一周期重试）。 */
export function triggerAccountObserverCheck(): Promise<void> {
  return runAccountObserverCheck(false);
}

function runAccountObserverCheck(force: boolean): Promise<void> {
  if (inFlight !== null) return inFlight;
  const accountId = currentAccountId;
  if (accountId === null) return Promise.resolve();
  const now = Date.now();
  if (!force && now - lastAttemptAt < OBSERVER_PERIOD_MS) return Promise.resolve();
  lastAttemptAt = now;
  const run = (async () => {
    try {
      await checkAccount(accountId);
    } catch {
      // 网络/读取失败：不快速重试，不改变业务状态
    } finally {
      if (currentAccountId === accountId) inFlight = null;
    }
  })();
  inFlight = run;
  return run;
}

function stillCurrent(accountId: string): boolean {
  return deps.activeAccountId() === accountId && currentAccountId === accountId;
}

function baselineOf(accountId: string, source: string): boolean {
  const key = `${accountId}:${source}`;
  if (baselineDone.has(key)) return false;
  baselineDone.add(key);
  return true;
}

async function checkBalance(accountId: string, now: Date): Promise<void> {
  const result = await deps.authedJson("/v1/me/balance");
  if (result.status !== 200 || !stillCurrent(accountId)) return;
  const balance = numberValue(result.body.balance);
  const first = baselineOf(accountId, "balance");
  const previousPositive = lastPositiveBalance.get(accountId);
  if (balance > 0) {
    lastPositiveBalance.set(accountId, balance);
  } else if (!first && previousPositive !== undefined && previousPositive > 0) {
    lastPositiveBalance.set(accountId, 0);
    deliver(accountId, {
      type: "billing",
      key: `billing:balance-zero:${localDateKey(now)}`,
      title: "积分余额已用尽",
      body: "当前账号可用积分已归零，可在设置中查看套餐与积分。",
    });
  }
  const lots = Array.isArray(result.body.lots) ? result.body.lots : [];
  for (const raw of lots) {
    if (typeof raw !== "object" || raw === null) continue;
    const lot = raw as Record<string, unknown>;
    const remaining = numberValue(lot.remaining);
    if (remaining <= 0) continue;
    const expiresRaw = lot.expires_at;
    if (typeof expiresRaw !== "string" || expiresRaw === "") continue;
    const expiresAt = Date.parse(expiresRaw);
    if (Number.isNaN(expiresAt)) continue;
    const days = (expiresAt - now.getTime()) / (24 * 60 * 60 * 1000);
    if (days <= 0) continue;
    const window = days <= 1 ? "1d" : days <= 7 ? "7d" : null;
    if (window === null) continue;
    const lotId = typeof lot.lot_id === "string" ? lot.lot_id : "unknown";
    deliver(accountId, {
      type: "billing",
      key: `billing:lot-expire:${lotId}:${window}:${expiresRaw}`,
      title: `积分即将到期（剩余 ${window === "1d" ? "1 天" : "7 天"}）`,
      body: `有 ${remaining} 积分将在 ${expiresRaw} 到期。`,
    });
  }
}

async function checkSubscription(accountId: string, now: Date): Promise<void> {
  const result = await deps.authedJson("/v1/me/subscription");
  if (!stillCurrent(accountId)) return;
  if (result.status === 404) {
    baselineOf(accountId, "subscription");
    return;
  }
  if (result.status !== 200) return;
  const body = result.body;
  const first = baselineOf(accountId, "subscription");
  const subscriptionId = typeof body.id === "string" ? body.id : "unknown";
  if (body.status === "past_due") {
    const periodKey = typeof body.period_end === "string" ? body.period_end : "unknown";
    const key = `billing:renewal-failed:${subscriptionId}:${periodKey}`;
    if (first) markNotificationProcessed(accountId, key);
    else {
      deliver(accountId, {
        type: "billing",
        key,
        title: "套餐续费失败",
        body: "当前订阅自动续费失败，请检查支付方式或重新购买以恢复权益。",
      });
    }
  }
  const periodEndRaw = body.period_end;
  if (typeof periodEndRaw === "string" && periodEndRaw !== "") {
    const periodEnd = Date.parse(periodEndRaw);
    if (!Number.isNaN(periodEnd)) {
      const days = (periodEnd - now.getTime()) / (24 * 60 * 60 * 1000);
      if (days > 0 && days <= 7) {
        const window = days <= 1 ? "1d" : "7d";
        deliver(accountId, {
          type: "billing",
          key: `billing:sub-expire:${subscriptionId}:${window}:${periodEndRaw}`,
          title: `套餐即将到期（剩余 ${window === "1d" ? "1 天" : "7 天"}）`,
          body: `当前套餐将在 ${periodEndRaw} 到期。`,
        });
      }
    }
  }
}

async function checkExperts(accountId: string): Promise<void> {
  const installed = await deps.kernelTicketJson("/v1/experts", undefined, {}, accountId);
  if (installed.status !== 200 || !stillCurrent(accountId)) return;
  const rows = Array.isArray(installed.body.experts) ? installed.body.experts : [];
  const names = new Map<string, string>();
  const pairs: { expert_id: string; definition_version: number }[] = [];
  for (const raw of rows) {
    if (typeof raw !== "object" || raw === null) continue;
    const row = raw as Record<string, unknown>;
    if (typeof row.expert_id !== "string" || row.expert_id === "") continue;
    names.set(row.expert_id, typeof row.name === "string" ? row.name : row.expert_id);
    pairs.push({
      expert_id: row.expert_id,
      definition_version: numberValue(row.definition_version),
    });
  }
  if (pairs.length === 0) {
    baselineOf(accountId, "experts");
    return;
  }
  const checked = await deps.kernelTicketJson(
    "/v1/experts/version-check",
    { pairs },
    {},
    accountId,
  );
  if (checked.status !== 200 || !stillCurrent(accountId)) return;
  const changes = Array.isArray(checked.body.changes) ? checked.body.changes : [];
  const first = baselineOf(accountId, "experts");
  for (const raw of changes) {
    if (typeof raw !== "object" || raw === null) continue;
    const change = raw as Record<string, unknown>;
    if (change.changed !== true) continue;
    const expertId = typeof change.expert_id === "string" ? change.expert_id : "";
    if (expertId === "") continue;
    const latest = numberValue(change.latest_version);
    const key = `expert-changed:${expertId}:${latest}`;
    if (first) {
      markNotificationProcessed(accountId, key);
      continue;
    }
    deliver(accountId, {
      type: "expert_changed",
      key,
      title: "专家定义已更新",
      body: `${names.get(expertId) ?? expertId} 有新版本可用，可在专家页更新。`,
    });
  }
}

async function checkPricing(accountId: string): Promise<void> {
  const result = await deps.anonJson("/v1/pricing");
  if (result.status !== 200 || !stillCurrent(accountId)) return;
  const first = baselineOf(accountId, "pricing");
  const rateVersion = result.body.rate_version;
  const upcoming = Array.isArray(result.body.upcoming) ? result.body.upcoming : [];
  const pending = upcoming
    .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null);
  if (first) {
    if (rateVersion !== undefined && rateVersion !== null) {
      markNotificationProcessed(accountId, `pricing:rate:${String(rateVersion)}`);
    }
    for (const entry of pending) {
      const modelId = typeof entry.model_id === "string" ? entry.model_id : "unknown";
      const entryVersion = entry.rate_version;
      const effectiveFrom = typeof entry.effective_from === "string" ? entry.effective_from : "";
      markNotificationProcessed(
        accountId,
        `pricing:upcoming:${modelId}:${String(entryVersion)}:${effectiveFrom}`,
      );
    }
    return;
  }
  for (const entry of pending) {
    const modelId = typeof entry.model_id === "string" ? entry.model_id : "unknown";
    const entryVersion = entry.rate_version;
    const effectiveFrom = typeof entry.effective_from === "string" ? entry.effective_from : "";
    deliver(accountId, {
      type: "billing",
      key: `pricing:upcoming:${modelId}:${String(entryVersion)}:${effectiveFrom}`,
      title: "模型价格变更公告",
      body: `${modelId} 的新价格版本即将生效。`,
    });
  }
  if (rateVersion !== undefined && rateVersion !== null) {
    deliver(accountId, {
      type: "billing",
      key: `pricing:rate:${String(rateVersion)}`,
      title: "价格版本已更新",
      body: "平台模型价格已更新，可在设置中查看最新价格。",
    });
  }
}

async function checkAccount(accountId: string): Promise<void> {
  const now = new Date();
  await checkBalance(accountId, now);
  if (!stillCurrent(accountId)) return;
  await checkSubscription(accountId, now);
  if (!stillCurrent(accountId)) return;
  await checkExperts(accountId);
  if (!stillCurrent(accountId)) return;
  await checkPricing(accountId);
}
