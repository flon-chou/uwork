import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BillingPage } from "../billing/BillingPage";
import { authStore } from "../../authStore";
import type { AuthCallResult } from "../../api";

const ok = (body: unknown): Promise<AuthCallResult> => Promise.resolve({ status: 200, body: body as AuthCallResult["body"] });

function renderPage(route = "/settings/billing") {
  authStore.set({ accountId: "acct-a", email: "a@example.com" });
  vi.stubGlobal("uwork", {
    billing: {
      balance: () => ok({ account_id: "acct-a", balance: 128.5, lots: [], source_groups: [] }),
      subscription: () => ok({ id: "sub-a", status: "active", plan_id: "plan-a", name: "个人月付", code: "personal", billing_cycle: "monthly", price: 19.9, currency: "CNY", credits_included: 2000, bonus_credits: 0, validity_days: 30, seat_count: null, period_start: "2026-11-01", period_end: "2026-12-01", auto_renew: true, revision: 1, plan_snapshot_id: "snap-a" }),
      plans: () => ok([]),
      pricing: () => ok({ rate_version: 1, generated_at: "2026-11-01T00:00:00Z", models: [], upcoming: [] }),
      ledger: () => ok({ page: 0, size: 20, total: 0, items: [] }),
      rounds: () => ok({ page: 0, size: 20, total: 0, items: [] }),
      orders: () => ok({ page: 0, size: 20, total: 0, items: [] }),
      createOrder: () => ok({}), getOrder: () => ok({}), setAutoRenew: () => ok({}), cancelSubscription: () => ok({}),
    },
    chat: { lookupSessions: () => Promise.resolve({ status: 200, body: { sessions: [] } }) },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[route]}><BillingPage /></MemoryRouter></QueryClientProvider>);
}

afterEach(() => { vi.unstubAllGlobals(); authStore.set(null); });

describe("计费页视图与深链", () => {
  it("默认与 tab=usage 均为积分概览，顶部套餐条与余额摘要存在", async () => {
    const first = renderPage();
    expect(await screen.findByTestId("my-subscription")).toBeInTheDocument();
    expect(await screen.findByTestId("balance-overview")).toBeInTheDocument();
    expect(screen.getByTestId("billing-summary-balance")).toBeInTheDocument();
    first.unmount();
    renderPage("/settings/billing?tab=usage");
    expect(await screen.findByTestId("balance-overview")).toBeInTheDocument();
  });

  it("view=usage 渲染结算轮用量分页，view=ledger 渲染账本筛选与分页", async () => {
    const usage = renderPage("/settings/billing?tab=usage&view=usage");
    expect(await screen.findByTestId("consumption-table")).toBeInTheDocument();
    usage.unmount();
    renderPage("/settings/billing?tab=usage&view=ledger");
    expect(await screen.findByTestId("ledger-table")).toBeInTheDocument();
  });

  it("tab=plans 明确打开套餐选择弹窗；非法 view 回落概览", async () => {
    const first = renderPage("/settings/billing?tab=plans");
    expect(await screen.findByTestId("plan-selection-modal")).toBeInTheDocument();
    first.unmount();
    renderPage("/settings/billing?tab=usage&view=unknown");
    expect(await screen.findByTestId("balance-overview")).toBeInTheDocument();
  });
});
