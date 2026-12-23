import { describe, expect, it } from "vitest";
import { buildUsageSummary } from "./billingUsage";
import type { BalanceView, LedgerView, PublicPlanView } from "./api";
import type { SubscriptionView } from "./subscription";

const balance: BalanceView = {
  account_id: "account-a", balance: "100",
  lots: [
    { lot_id: "l1", source: "purchase", remaining: "30", expires_at: "2027-01-01", plan_snapshot_id: null, source_group: "other" },
    { lot_id: "l2", source: "first", remaining: "50", expires_at: "2026-12-01", plan_snapshot_id: "snap-current", source_group: "plan_purchase" },
    { lot_id: "l3", source: "renewal", remaining: "20", expires_at: "2027-01-01", plan_snapshot_id: "snap-old", source_group: "plan_bonus" },
  ],
  source_groups: [
    { source_group: "plan_purchase", amount: "50", remaining: "50", lot_count: 1 },
    { source_group: "plan_bonus", amount: "20", remaining: "20", lot_count: 1 },
    { source_group: "trial", amount: "0", remaining: "0", lot_count: 0 },
    { source_group: "other", amount: "30", remaining: "30", lot_count: 1 },
  ],
};
const subscription: SubscriptionView = {
  id: "sub1", status: "active", plan_snapshot_id: "snap-current", plan_id: "p1",
  code: "personal-code", name: "个人套餐", billing_cycle: "monthly", price: 10, currency: "CNY",
  credits_included: 50, bonus_credits: 0, validity_days: 30, seat_count: null,
  period_start: "2026-11-01", period_end: "2026-12-01", auto_renew: true, revision: 1,
};
const plans: PublicPlanView[] = [{
  plan_id: "p1", name: "个人月付", audience: "personal", status: "active", price: 10,
  currency: "CNY", billing_cycle: "monthly", credits_included: 50, bonus_credits: 0,
  validity_days: 30, seat_count: null, config_version: 1,
}];
const ledger: LedgerView = { page: 0, size: 20, total: 0, items: [] };

describe("buildUsageSummary", () => {
  it("数据不可用时整体降级，不伪造分项", () => {
    expect(buildUsageSummary(null, subscription, plans, ledger)).toMatchObject({ available: false });
  });

  it("按扩展 balance 的来源分组汇总（套餐基础+赠送/体验/其他）", () => {
    const summary = buildUsageSummary(balance, subscription, plans, ledger);
    expect(summary).toMatchObject({
      available: true, total: "100", plan_credits: "70", trial_credits: "0", other_credits: "30",
      refresh_at: "2026-12-01", expires_at: "2026-12-01",
    });
  });

  it("没有当前订阅时仍统计来源分组", () => {
    const summary = buildUsageSummary(balance, null, plans, ledger);
    expect(summary).toMatchObject({
      available: true, plan_credits: "70", refresh_at: null, expires_at: null,
    });
  });

  it("缺少 source_groups 时不按批次猜测，分项为 null", () => {
    const summary = buildUsageSummary({ ...balance, source_groups: undefined }, subscription, plans, ledger);
    expect(summary.plan_credits).toBeNull();
    expect(summary.trial_credits).toBeNull();
    expect(summary.other_credits).toBeNull();
  });

  it("服务端 BigDecimal 数值形状（balance/remaining 为 number）同样可汇总", () => {
    const numeric: BalanceView = {
      account_id: "account-a", balance: 100, lots: [],
      source_groups: [
        { source_group: "plan_purchase", amount: 70, remaining: 70, lot_count: 1 },
        { source_group: "trial", amount: 30, remaining: 30, lot_count: 1 },
      ],
    };
    const summary = buildUsageSummary(numeric, subscription, plans, ledger);
    expect(summary).toMatchObject({
      available: true, total: "100", plan_credits: "70", trial_credits: "30", other_credits: "0",
    });
  });
});
