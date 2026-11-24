import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router";
import { PlanPurchaseFlow } from "../PlanPurchaseFlow";
import { authStore } from "../../authStore";

function renderFlow(createOrder = vi.fn(), getOrder = vi.fn()) {
  vi.stubGlobal("uwork", { billing: { createOrder, getOrder } });
  authStore.set({ accountId: "account-a", email: "a@example.com" });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter><PlanPurchaseFlow versionId="pv1" label="购买套餐" /></MemoryRouter></QueryClientProvider>);
  return { client, createOrder, getOrder };
}

const order = {
  id: "order1", order_type: "first", status: "created", amount: "10",
  out_trade_no: "trade1", code_url: "https://pay.example/qr",
};

afterEach(() => {
  vi.unstubAllGlobals();
  authStore.set(null);
});

describe("PlanPurchaseFlow", () => {
  it("唯一编排渠道、下单、二维码与订单轮询", async () => {
    const createOrder = vi.fn().mockResolvedValue({ status: 201, body: order });
    const getOrder = vi.fn().mockResolvedValue({ status: 200, body: { ...order, status: "paid" } });
    const { client } = renderFlow(createOrder, getOrder);
    for (const key of ["billing-balance", "me-subscription", "billing-plans", "me-ledger"]) {
      client.setQueryData([key], { status: 200, body: {} });
    }
    await userEvent.click(screen.getByRole("button", { name: "购买套餐" }));
    await userEvent.click(screen.getByRole("button", { name: /确\s*认\s*下\s*单/ }));
    await waitFor(() => expect(createOrder).toHaveBeenCalledWith({ plan_version_id: "pv1", channel: "wechat" }));
    expect(await screen.findByText("支付成功")).toBeInTheDocument();
    await waitFor(() => expect(getOrder).toHaveBeenCalledWith("order1"));
    await waitFor(() => expect(client.getQueryState(["billing-balance"])?.isInvalidated).toBe(true));
    expect(client.getQueryState(["me-subscription"])?.isInvalidated).toBe(true);
    expect(client.getQueryState(["billing-plans"])?.isInvalidated).toBe(true);
    expect(client.getQueryState(["me-ledger"])?.isInvalidated).toBe(true);
  });

  it("下单失败显示错误并允许重试，不伪装成功", async () => {
    const createOrder = vi.fn()
      .mockResolvedValueOnce({ status: 500, body: { detail: "下单失败" } })
      .mockResolvedValueOnce({ status: 201, body: order });
    const getOrder = vi.fn().mockResolvedValue({ status: 200, body: order });
    renderFlow(createOrder, getOrder);
    await userEvent.click(screen.getByRole("button", { name: "购买套餐" }));
    await userEvent.click(screen.getByRole("button", { name: /确\s*认\s*下\s*单/ }));
    expect(await screen.findByText("下单失败，请重试")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /重\s*试/ }));
    await waitFor(() => expect(createOrder).toHaveBeenCalledTimes(2));
  });
});
