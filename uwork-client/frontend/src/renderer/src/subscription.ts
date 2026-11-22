/**
 * 个人订阅视图与升级差价（T-d02；US-CLI-73）：契约对齐 MeBillingController
 * （GET /api/v1/me/subscription 等，2026-11-23 登记）。差价公式＝P-6：
 * 差价 = (新版本价 − 旧版本价) × 剩余天数 / 周期总天数（仅适用升级，无降级退补）。
 */

export interface SubscriptionView {
  id: string;
  status: string;
  plan_version_id: string;
  billing_cycle: string;
  price: string;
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
  const ms = Date.parse(periodEnd) - now.getTime();
  return Math.max(1, Math.ceil(ms / 86400000));
}

/** 升级差价（两位小数、四舍五入到分；§5.3 算例口径）。 */
export function upgradeDue(
  oldPrice: string,
  newPrice: string,
  daysLeft: number,
  totalDays: number,
): string {
  const due = ((Number(newPrice) - Number(oldPrice)) * daysLeft) / totalDays;
  return due.toFixed(2);
}
