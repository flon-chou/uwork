import { describe, expect, it } from "vitest";
import { buildUsageSummary } from "./billingUsage";
import type { BalanceView, LedgerView, PublicPlanView } from "./api";
import type { SubscriptionView } from "./subscription";

const balance: BalanceView = {
  account_id: "account-a", balance: "100",
  lots: [
    { lot_id: "l1", source: "purchase", remaining: "30", expires_at: "2027-01-01", plan_snapshot_id: null },
    { lot_id: "l2", source: "first", remaining: "50", expires_at: "2026-12-01", plan_snapshot_id: "snap-current" },
    { lot_id: "l3", source: "renewal", remaining: "20", expires_at: "2027-01-01", plan_snapshot_id: "snap-old" },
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

  it("统计当前与历史快照的有效套餐批次", () => {
    const summary = buildUsageSummary(balance, subscription, plans, ledger);
    expect(summary).toMatchObject({
      available: true, total: "100", plan_credits: "70", resource_pack: "30",
      refresh_at: "2026-12-01", expires_at: "2026-12-01",
    });
  });

  it("没有当前订阅时仍统计快照批次", () => {
    const summary = buildUsageSummary(balance, null, plans, ledger);
    expect(summary).toMatchObject({
      available: true, plan_credits: "70", refresh_at: null, expires_at: null,
    });
  });

  it("套餐批次无法关联时套餐额度为 null", () => {
    const summary = buildUsageSummary({
      ...balance,
      lots: balance.lots.map(({ plan_snapshot_id: _ignored, ...lot }) => lot),
    }, subscription, plans, ledger);
    expect(summary.plan_credits).toBeNull();
    expect(summary.resource_pack).toBe("30");
  });

  it("套餐快照批次不重复计为资源包", () => {
    const summary = buildUsageSummary({
      account_id: "account-a",
      balance: "30",
      lots: [{ lot_id: "l1", source: "purchase", remaining: "30", expires_at: null, plan_snapshot_id: "snap-current" }],
    }, subscription, plans, ledger);
    expect(summary.plan_credits).toBe("30");
    expect(summary.resource_pack).toBe("0");
  });

  it("未知来源不伪造资源包数值", () => {
    const summary = buildUsageSummary({
      ...balance, lots: [{ lot_id: "l3", source: "unknown", remaining: "30", expires_at: null }],
    }, subscription, plans, ledger);
    expect(summary.resource_pack).toBeNull();
  });

  it("服务端 BigDecimal 数值形状（balance/remaining 为 number）同样可归因", () => {
    const numeric: BalanceView = {
      account_id: "account-a", balance: 100,
      lots: [
        { lot_id: "l1", source: "purchase", remaining: 30, expires_at: null, plan_snapshot_id: null },
        { lot_id: "l2", source: "first", remaining: 50, expires_at: "2026-12-01", plan_snapshot_id: "snap-current" },
        { lot_id: "l3", source: "renewal", remaining: 20, expires_at: null, plan_snapshot_id: "snap-old" },
      ],
    };
    const summary = buildUsageSummary(numeric, subscription, plans, ledger);
    expect(summary).toMatchObject({
      available: true, total: "100", plan_credits: "70", resource_pack: "30",
    });
  });
});
