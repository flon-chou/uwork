import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MySubscriptionCard } from "../MySubscriptionCard";
import { authStore } from "../../authStore";

const plans = [
  {
    plan_id: "p1", name: "个人月付", audience: "personal", status: "active", price: 10,
    currency: "CNY", billing_cycle: "monthly", credits_included: 50, bonus_credits: 0,
    validity_days: 30, seat_count: null, config_version: 1,
  },
  {
    plan_id: "p2", name: "个人进阶月付", audience: "personal", status: "active", price: 20,
    currency: "CNY", billing_cycle: "monthly", credits_included: 100, bonus_credits: 0,
    validity_days: 30, seat_count: null, config_version: 2,
  },
];

function renderCard(status: string | null, httpStatus = 200) {
  const order = {
    id: "o1", order_type: "first", status: "created", amount: "10",
    out_trade_no: "T1", code_url: "https://pay.example/qr",
  };
  const createOrder = vi.fn().mockResolvedValue({ status: 201, body: order });
  const getOrder = vi.fn().mockResolvedValue({ status: 200, body: order });
  vi.stubGlobal("uwork", { billing: {
    plans: () => Promise.resolve({ status: 200, body: plans }),
    subscription: () => Promise.resolve(status === null
      ? { status: 404, body: {} }
      : { status: httpStatus, body: {
        id: "s1", status, plan_snapshot_id: "snap-old", plan_id: "p1", code: "personal-plan-code",
        name: "个人快照套餐", billing_cycle: "monthly", price: 10, currency: "CNY",
        credits_included: 50, bonus_credits: 5, validity_days: 30, seat_count: null,
        period_start: "2026-11-01", period_end: "2026-12-01", auto_renew: true, revision: 1,
      } }),
    createOrder,
    getOrder,
  } });
  authStore.set({ accountId: "a", email: "a@example.com" });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter><MySubscriptionCard /></MemoryRouter></QueryClientProvider>);
  return { createOrder, getOrder };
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

  it("展示当前订阅商品要素，不暴露快照标识与代码", async () => {
    renderCard("active");
    expect(await screen.findByText("个人快照套餐")).toBeInTheDocument();
    expect(screen.queryByText("snap-old")).not.toBeInTheDocument();
    expect(screen.queryByText(/personal-plan-code/)).not.toBeInTheDocument();
    expect(screen.getByText("50（赠送 5）")).toBeInTheDocument();
    expect(screen.getByText("30 天")).toBeInTheDocument();
  });

  it("past_due 使用当前公开套餐恢复续订", async () => {
    const { createOrder } = renderCard("past_due");
    await userEvent.click(await screen.findByRole("button", { name: "恢复续订" }));
    await userEvent.click(screen.getByRole("button", { name: /确\s*认\s*下\s*单/ }));
    await waitFor(() => expect(createOrder).toHaveBeenCalledWith({
      plan_id: "p1", config_version: 1,
    }));
  });

  it("canceled 使用当前公开套餐重新购买", async () => {
    const { createOrder } = renderCard("canceled");
    await userEvent.click(await screen.findByRole("button", { name: "重新购买" }));
    await userEvent.click(screen.getByRole("button", { name: /确\s*认\s*下\s*单/ }));
    await waitFor(() => expect(createOrder).toHaveBeenCalledWith({
      plan_id: "p1", config_version: 1,
    }));
  });

  it("订阅 500 显示错误与重试，不伪装空态", async () => {
    renderCard("active", 500);
    expect(await screen.findByText("订阅读取失败")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /重\s*试/ })).toBeInTheDocument();
  });
});
