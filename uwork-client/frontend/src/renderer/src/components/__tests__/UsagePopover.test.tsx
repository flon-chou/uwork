import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UsagePopover } from "../UsagePopover";
import { authStore } from "../../authStore";

function renderUsage(balanceBody = {
  account_id: "a", balance: "100", lots: [
    { lot_id: "l1", source: "purchase", remaining: "30", expires_at: null, plan_snapshot_id: null },
    { lot_id: "l2", source: "first", remaining: "50", expires_at: "2026-12-01", plan_snapshot_id: "snap-current" },
    { lot_id: "l3", source: "renewal", remaining: "20", expires_at: "2027-01-01", plan_snapshot_id: "snap-old" },
  ],
}) {
  vi.stubGlobal("uwork", { billing: {
    balance: () => Promise.resolve({ status: 200, body: balanceBody }),
    subscription: () => Promise.resolve({ status: 200, body: {
      id: "s1", status: "active", plan_snapshot_id: "snap-current", plan_id: "p1",
      code: "personal-code", name: "个人套餐", billing_cycle: "monthly", price: 10, currency: "CNY",
      credits_included: 50, bonus_credits: 0, validity_days: 30, seat_count: null,
      period_start: "2026-11-01", period_end: "2026-12-01", auto_renew: true, revision: 1,
    } }),
    plans: () => Promise.resolve({ status: 200, body: [] }),
    ledger: () => Promise.resolve({ status: 200, body: { page: 0, size: 20, total: 0, items: [] } }),
  } });
  authStore.set({ accountId: "a", email: "a@example.com" });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter><UsagePopover /></MemoryRouter></QueryClientProvider>);
}

afterEach(() => {
  vi.unstubAllGlobals();
  authStore.set(null);
});

describe("UsagePopover", () => {
  it("触发钮是行尾速度计图标钮，不带文字", () => {
    renderUsage();
    const trigger = screen.getByRole("button", { name: "我的用量" });
    expect(trigger).toHaveClass("uw-foot-usage");
    expect(trigger.textContent).toBe("");
  });

  it("键盘可达，展示总额、套餐额度、资源包与详情入口", async () => {
    renderUsage();
    const trigger = screen.getByRole("button", { name: "我的用量" });
    expect(trigger.tabIndex).toBe(0);
    await userEvent.click(trigger);
    expect(await screen.findByText(/100/)).toBeInTheDocument();
    expect(await screen.findByText(/70/)).toBeInTheDocument();
    expect(await screen.findByText(/30/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "查看详情" })).toHaveAttribute("href", "/settings/billing");
  });

  it("资源包无法归因时不伪造 0", async () => {
    renderUsage({
      account_id: "a", balance: "30", lots: [{ lot_id: "l1", source: "unknown", remaining: "30", expires_at: null, plan_snapshot_id: null }],
    });
    await userEvent.click(screen.getByRole("button", { name: "我的用量" }));
    expect((await screen.findAllByText(/暂不可归因/)).length).toBeGreaterThan(0);
  });
});
