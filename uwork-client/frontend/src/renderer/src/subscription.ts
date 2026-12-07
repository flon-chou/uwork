/** 个人订阅快照与升级差价（US-CLI-73）：差价按新套餐价与当前快照价折算。 */

import { parseTimestamp } from "./format/datetime";

export interface SubscriptionView {
  id: string;
  status: string;
  plan_snapshot_id: string;
  plan_id: string;
  code: string;
  name: string;
  billing_cycle: string;
  price: number;
  currency: string;
  credits_included: number;
  bonus_credits: number;
  validity_days: number | null;
  seat_count: number | null;
  period_start: string;
  period_end: string;
  auto_renew: boolean;
  revision: number;
}

const CYCLE_DAYS: Record<string, number> = { monthly: 30, yearly: 365 };

/** 周期天数（monthly=30、yearly=365；其他按 30 计——展示口径）。 */
export function cycleDays(billingCycle: string): number {
  return CYCLE_DAYS[billingCycle] ?? 30;
}

/** 剩余自然日（period_end − 今天；不足一日按一日计）。 */
export function remainingDays(periodEnd: string, now = new Date()): number {
  const end = parseTimestamp(periodEnd);
  if (end === null) return 1;
  const ms = end.getTime() - now.getTime();
  return Math.max(1, Math.ceil(ms / 86400000));
}

/** 升级差价（两位小数、四舍五入到分；§5.3 算例口径）。 */
export function upgradeDue(
  oldPrice: number,
  newPrice: number,
  daysLeft: number,
  totalDays: number,
): string {
  const due = ((Number(newPrice) - Number(oldPrice)) * daysLeft) / totalDays;
  return due.toFixed(2);
}
