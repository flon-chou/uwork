import { describe, expect, it } from "vitest";
import { buildUsageSummary } from "./billingUsage";
import type { BalanceView, LedgerView, PublicPlanView } from "./api";
import type { SubscriptionView } from "./subscription";

const balance: BalanceView = {
  account_id: "account-a", balance: "80",
  lots: [
    { lot_id: "l1", source: "purchase", remaining: "30", expires_at: "2027-01-01" },
    { lot_id: "l2", source: "first", remaining: "50", expires_at: "2026-12-01", plan_version_id: "pv1" },
  ],
};
const subscription: SubscriptionView = {
  id: "sub1", status: "active", plan_version_id: "pv1", billing_cycle: "monthly",
  price: "10", period_start: "2026-11-01", period_end: "2026-12-01", auto_renew: true, revision: 1,
};
const plans: PublicPlanView[] = [{
  plan_id: "p1", code: "personal", audience: "personal",
  versions: [{ plan_version_id: "pv1", version: 1, price: "10", currency: "CNY", billing_cycle: "monthly", credits_included: 50, validity_days: 30, seat_count: 1, limits: [] }],
}];
const ledger: LedgerView = { page: 0, size: 20, total: 0, items: [] };

describe("buildUsageSummary", () => {
  it("数据不可用时整体降级，不伪造分项", () => {
    expect(buildUsageSummary(null, subscription, plans, ledger)).toMatchObject({ available: false });
  });

  it("只归因可验证的套餐批次与资源包", () => {
    const summary = buildUsageSummary(balance, subscription, plans, ledger);
    expect(summary).toMatchObject({
      available: true, total: "80", plan_credits: "50", resource_pack: "30",
      refresh_at: "2026-12-01", expires_at: "2026-12-01",
    });
  });

  it("套餐批次无法关联时套餐额度为 null", () => {
    const summary = buildUsageSummary({
      ...balance,
      lots: balance.lots.map(({ plan_version_id: _ignored, ...lot }) => lot),
    }, subscription, plans, ledger);
    expect(summary.plan_credits).toBeNull();
    expect(summary.resource_pack).toBe("30");
  });

  it("未知来源不伪造资源包数值", () => {
    const summary = buildUsageSummary({
      ...balance, lots: [{ lot_id: "l3", source: "unknown", remaining: "30", expires_at: null }],
    }, subscription, plans, ledger);
    expect(summary.resource_pack).toBeNull();
  });

  it("服务端 BigDecimal 数值形状（balance/remaining 为 number）同样可归因", () => {
    const numeric: BalanceView = {
      account_id: "account-a", balance: 80,
      lots: [
        { lot_id: "l1", source: "purchase", remaining: 30, expires_at: null },
        { lot_id: "l2", source: "first", remaining: 50, expires_at: "2026-12-01", plan_version_id: "pv1" },
      ],
    };
    const summary = buildUsageSummary(numeric, subscription, plans, ledger);
    expect(summary).toMatchObject({
      available: true, total: "80", plan_credits: "50", resource_pack: "30",
    });
  });
});
