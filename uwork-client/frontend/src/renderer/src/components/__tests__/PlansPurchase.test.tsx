// 套餐浏览与购买（US-CLI-203）：选择弹窗（真实商品/购前告知）、确认下单、二维码轮询与关闭保留提示。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App as AntdApp } from "antd";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BillingPage } from "../../pages/billing/BillingPage";
import { authStore } from "../../authStore";

const ok = (body: unknown) => Promise.resolve({ status: 200, body: body as Record<string, unknown> });

const PLANS = [{
  plan_id: "plan00000001", name: "个人月付", audience: "personal", status: "active",
  price: 19.9, currency: "CNY", billing_cycle: "monthly", credits_included: 2000,
  bonus_credits: 200, validity_days: 365, seat_count: null, config_version: 1,
}];

function stubBillingBridge(opts?: { orderStatus?: string }) {
  const order = {
    id: "ord000000001", order_type: "first", status: opts?.orderStatus ?? "paid",
    amount: "19.90", currency: "CNY", out_trade_no: "T123",
    code_url: "weixin://wxpay/bizpayurl?pr=test",
  };
  const createOrder = vi.fn().mockImplementation(() => ok({ ...order, status: "created" }));
  const getOrder = vi.fn().mockImplementation(() => ok({ ...order, status: opts?.orderStatus ?? "paid" }));
  vi.stubGlobal("uwork", {
    billing: {
      balance: () => ok({ account_id: "a", balance: "1.0000", lots: [], source_groups: [] }),
      pricing: () => ok({ rate_version: 1, generated_at: "2026-11-01T00:00:00Z", models: [], upcoming: [] }),
      plans: () => ok(PLANS),
      createOrder,
      getOrder,
      subscription: () => Promise.resolve({ status: 404, body: { code: "SUBSCRIPTION_NOT_FOUND" } }),
      setAutoRenew: () => ok({}), cancelSubscription: () => ok({}),
      ledger: () => ok({ page: 0, size: 20, total: 0, items: [] }),
      rounds: () => ok({ page: 0, size: 20, total: 0, items: [] }),
      orders: () => ok({ page: 0, size: 20, total: 0, items: [] }),
    },
    chat: { lookupSessions: () => Promise.resolve({ status: 200, body: { sessions: [] } }) },
  });
  authStore.set({ accountId: "acct00000001", email: "a@b.c" });
  return { createOrder, getOrder };
}

function renderBilling() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <AntdApp>
        <MemoryRouter initialEntries={["/settings/billing?tab=usage"]}>
          <BillingPage />
        </MemoryRouter>
      </AntdApp>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  authStore.set(null);
});

describe("套餐浏览与购买（US-CLI-203）", () => {
  it("套餐选择弹窗渲染真实商品价格/周期/含积分与购买须知", async () => {
    stubBillingBridge();
    renderBilling();
    await userEvent.click(await screen.findByRole("button", { name: "选择套餐" }));
    const modal = await screen.findByTestId("plan-selection-modal");
    await within(modal).findByTestId("plan-option-plan00000001");
    expect(modal).toHaveTextContent("19.90");
    expect(modal).toHaveTextContent("含 2,000 积分");
    const notice = within(modal).getByTestId("purchase-notice");
    expect(notice).toHaveTextContent(/积分不可兑换法定货币/);
    expect(notice).toHaveTextContent(/过期不补/);
    expect(notice).toHaveTextContent(/确认套餐与价格/);
  });

  it("选择套餐确认下单：二维码弹窗 → 轮询收敛 paid → 成功反馈", async () => {
    const user = userEvent.setup();
    const { createOrder, getOrder } = stubBillingBridge({ orderStatus: "paid" });
    renderBilling();
    await user.click(await screen.findByRole("button", { name: "选择套餐" }));
    const modal = await screen.findByTestId("plan-selection-modal");
    await user.click(await within(modal).findByTestId("plan-option-plan00000001"));
    await user.click(screen.getByRole("button", { name: /确\s*认\s*购\s*买/ }));
    await waitFor(() => expect(createOrder).toHaveBeenCalledWith({
      plan_id: "plan00000001", config_version: 1,
    }));
    const qr = await screen.findByTestId("payment-modal");
    expect(within(qr).getByText(/等待支付确认|支付成功/)).toBeInTheDocument();
    expect(await screen.findByTestId("payment-paid")).toBeInTheDocument();
    await waitFor(() => expect(getOrder).toHaveBeenCalled());
  });

  it("未支付关闭提示订单保留可稍后在购买记录继续支付", async () => {
    const user = userEvent.setup();
    stubBillingBridge({ orderStatus: "created" });
    renderBilling();
    await user.click(await screen.findByRole("button", { name: "选择套餐" }));
    const modal = await screen.findByTestId("plan-selection-modal");
    await user.click(await within(modal).findByTestId("plan-option-plan00000001"));
    await user.click(screen.getByRole("button", { name: /确\s*认\s*购\s*买/ }));
    await screen.findByTestId("payment-modal");
    await user.click(screen.getByTestId("payment-close"));
    expect(await screen.findByText(/稍后在购买记录中继续支付/)).toBeInTheDocument();
  });
});
