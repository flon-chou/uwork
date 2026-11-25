import type { BalanceView, LedgerView, PublicPlanView } from "./api";
import type { SubscriptionView } from "./subscription";

export interface UsageSummary {
  available: boolean;
  total: string | null;
  plan_credits: string | null;
  resource_pack: string | null;
  refresh_at: string | null;
  expires_at: string | null;
  subscription_status: string | null;
}

function sum(values: Array<string | number>): string {
  const total = values.reduce<number>((acc, value) => acc + Number(value), 0);
  return Number.isFinite(total) ? String(Number(total.toFixed(4))) : "0";
}

export function buildUsageSummary(
  balance: BalanceView | null | undefined,
  subscription: SubscriptionView | null | undefined,
  _plans: PublicPlanView[] | null | undefined,
  ledger: LedgerView | null | undefined,
): UsageSummary {
  if (balance === null || balance === undefined || subscription === undefined
      || _plans === null || _plans === undefined || ledger === null || ledger === undefined) {
    return {
      available: false, total: null, plan_credits: null, resource_pack: null,
      refresh_at: null, expires_at: null, subscription_status: null,
    };
  }
  const lots = Array.isArray(balance.lots) ? balance.lots : [];
  // 服务端 balance 为 BigDecimal 序列化的 JSON number（字符串仅兼容口径）；空串/缺失按不可用降级
  const rawTotal = balance.balance;
  const total = typeof rawTotal === "number"
    ? String(rawTotal)
    : typeof rawTotal === "string" && rawTotal !== "" ? rawTotal : null;
  const planLots = lots.filter((lot) => lot.plan_snapshot_id != null);
  const resourceLots = lots.filter((lot) => lot.plan_snapshot_id == null);
  const knownSources = new Set(["purchase", "first", "renewal", "upgrade", "trial", "bonus", "compensation", "transition"]);
  const resourceReliable = lots.every((lot) => knownSources.has(lot.source));
  return {
    available: true,
    total,
    plan_credits: planLots.length === 0 ? null : sum(planLots.map((lot) => lot.remaining)),
    resource_pack: resourceReliable
      ? sum(resourceLots.filter((lot) => lot.source === "purchase").map((lot) => lot.remaining))
      : null,
    refresh_at: subscription?.period_end ?? null,
    expires_at: subscription?.period_end ?? null,
    subscription_status: subscription?.status ?? null,
  };
}
