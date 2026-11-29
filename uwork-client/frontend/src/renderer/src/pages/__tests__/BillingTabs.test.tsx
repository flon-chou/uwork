import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BillingPage } from "../billing/BillingPage";
import { authStore } from "../../authStore";
import type { AuthCallResult } from "../../api";

const ok = (body: unknown): Promise<AuthCallResult> => Promise.resolve({ status: 200, body: body as AuthCallResult["body"] });

function renderPage(subscriptionStatus: number, route = "/billing") {
  authStore.set({ accountId: "acct-a", email: "a@example.com" });
  vi.stubGlobal("uwork", { billing: {
    balance: () => ok({ account_id: "acct-a", balance: 128.5, lots: [] }),
    subscription: () => subscriptionStatus === 404
      ? Promise.resolve({ status: 404, body: { code: "SUBSCRIPTION_NOT_FOUND" } })
      : ok({ id: "sub-a", status: "active", plan_id: "plan-a", name: "个人月付", code: "personal", billing_cycle: "monthly", price: 19.9, currency: "CNY", credits_included: 2000, bonus_credits: 0, validity_days: 30, seat_count: null, period_start: "2026-11-01", period_end: "2026-12-01", auto_renew: true, revision: 1, plan_snapshot_id: "snap-a" }),
    plans: () => ok([]), pricing: () => ok({ rate_version: 1, generated_at: "2026-11-01T00:00:00Z", models: [], upcoming: [] }),
    ledger: () => ok({ page: 0, size: 20, total: 0, items: [] }),
    createOrder: () => ok({}), getOrder: () => ok({}), setAutoRenew: () => ok({}), cancelSubscription: () => ok({}),
  } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[route]}><BillingPage /></MemoryRouter></QueryClientProvider>);
}

afterEach(() => { vi.unstubAllGlobals(); authStore.set(null); });

describe("计费页签", () => {
  it("有订阅默认用量，无订阅默认套餐", async () => {
    const first = renderPage(200);
    expect(await screen.findByText("额度资源")).toBeInTheDocument();
    first.unmount();
    renderPage(404);
    expect(await screen.findByTestId("plans-section")).toBeInTheDocument();
  });

  it("游客只见套餐与登录引导，不读取订阅", async () => {
    authStore.set(null);
    const subscription = vi.fn(() => ok({}));
    vi.stubGlobal("uwork", { billing: { plans: () => ok([]), pricing: () => ok({ rate_version: 1, generated_at: "2026-11-01T00:00:00Z", models: [], upcoming: [] }), subscription, createOrder: () => ok({}), getOrder: () => ok({}) } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><MemoryRouter><BillingPage /></MemoryRouter></QueryClientProvider>);
    expect(await screen.findByText(/登录后查看/)).toBeInTheDocument();
    expect(screen.queryByText("额度资源")).toBeNull();
    expect(screen.queryByText("我的套餐")).toBeNull();
    expect(subscription).not.toHaveBeenCalled();
  });
});
