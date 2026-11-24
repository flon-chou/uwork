import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MySubscriptionCard } from "../MySubscriptionCard";
import { authStore } from "../../authStore";

const plans = [{
  plan_id: "p1", code: "personal", audience: "personal", versions: [
    { plan_version_id: "pv1", version: 1, price: "10", currency: "CNY", billing_cycle: "monthly", credits_included: 50, validity_days: 30, seat_count: 1, limits: [] },
    { plan_version_id: "pv2", version: 2, price: "20", currency: "CNY", billing_cycle: "monthly", credits_included: 100, validity_days: 30, seat_count: 1, limits: [] },
  ],
}];

function renderCard(status: string | null, httpStatus = 200) {
  vi.stubGlobal("uwork", { billing: {
    plans: () => Promise.resolve({ status: 200, body: plans }),
    subscription: () => Promise.resolve(status === null
      ? { status: 404, body: {} }
      : { status: httpStatus, body: {
        id: "s1", status, plan_version_id: "pv1", billing_cycle: "monthly", price: "10",
        period_start: "2026-11-01", period_end: "2026-12-01", auto_renew: true, revision: 1,
      } }),
  } });
  authStore.set({ accountId: "a", email: "a@example.com" });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter><MySubscriptionCard /></MemoryRouter></QueryClientProvider>);
}

afterEach(() => {
  vi.unstubAllGlobals();
  authStore.set(null);
});

describe("MySubscriptionCard 四态", () => {
  it("无订阅显示购买引导", async () => {
    renderCard(null);
    expect(await screen.findByTestId("subscription-empty")).toBeInTheDocument();
  });

  it("active 显示升级差价入口", async () => {
    renderCard("active");
    expect(await screen.findByRole("button", { name: /升\s*级/ })).toBeInTheDocument();
  });

  it("past_due 显示恢复续订", async () => {
    renderCard("past_due");
    expect(await screen.findByRole("button", { name: "恢复续订" })).toBeInTheDocument();
  });

  it("canceled 显示重新购买", async () => {
    renderCard("canceled");
    expect(await screen.findByRole("button", { name: "重新购买" })).toBeInTheDocument();
  });

  it("订阅 500 显示错误与重试，不伪装空态", async () => {
    renderCard("active", 500);
    expect(await screen.findByText("订阅读取失败")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /重\s*试/ })).toBeInTheDocument();
  });
});
