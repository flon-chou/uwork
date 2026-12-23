import type { BalanceView, LedgerView, PublicPlanView } from "./api";
import type { SubscriptionView } from "./subscription";

export interface UsageSummary {
  available: boolean;
  total: string | null;
  plan_credits: string | null;
  trial_credits: string | null;
  other_credits: string | null;
  refresh_at: string | null;
  expires_at: string | null;
  subscription_status: string | null;
}

function sum(values: Array<string | number>): string {
  const total = values.reduce<number>((acc, value) => acc + Number(value), 0);
  return Number.isFinite(total) ? String(Number(total.toFixed(4))) : "0";
}

/** 用量摘要（来源分组读扩展 balance 的同一快照；不按额外单购口径另算）。 */
export function buildUsageSummary(
  balance: BalanceView | null | undefined,
  subscription: SubscriptionView | null | undefined,
  _plans: PublicPlanView[] | null | undefined,
  ledger: LedgerView | null | undefined,
): UsageSummary {
  if (balance === null || balance === undefined || subscription === undefined
      || _plans === null || _plans === undefined || ledger === null || ledger === undefined) {
    return {
      available: false, total: null, plan_credits: null, trial_credits: null,
      other_credits: null, refresh_at: null, expires_at: null, subscription_status: null,
    };
  }
  const rawTotal = balance.balance;
  const total = typeof rawTotal === "number"
    ? String(rawTotal)
    : typeof rawTotal === "string" && rawTotal !== "" ? rawTotal : null;
  const groups = balance.source_groups;
  let planCredits: string | null = null;
  let trialCredits: string | null = null;
  let otherCredits: string | null = null;
  if (Array.isArray(groups)) {
    const remainingOf = (names: string[]) => sum(groups
      .filter((group) => names.includes(group.source_group))
      .map((group) => group.remaining));
    planCredits = remainingOf(["plan_purchase", "plan_bonus"]);
    trialCredits = remainingOf(["trial"]);
    otherCredits = remainingOf(["other"]);
  }
  return {
    available: true,
    total,
    plan_credits: planCredits,
    trial_credits: trialCredits,
    other_credits: otherCredits,
    refresh_at: subscription?.period_end ?? null,
    expires_at: subscription?.period_end ?? null,
    subscription_status: subscription?.status ?? null,
  };
}
