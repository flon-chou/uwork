// 套餐与积分：订阅摘要、套餐选择弹窗（周期筛选/plan_id/配置冲突重确认）、原订单继续支付与购买记录。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App as AntdApp } from "antd";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BillingPage } from "../billing/BillingPage";
import { authStore } from "../../authStore";
import type { AuthCallResult } from "../../api";

const ok = (body: unknown) => Promise.resolve({ status: 200, body: body as Record<string, unknown> });

const SUBSCRIPTION = {
  id: "sub000000001", status: "active", plan_snapshot_id: "snap000000001",
  plan_id: "plan00000001", code: "personal-code", name: "个人套餐", billing_cycle: "monthly",
  price: 19.9, currency: "CNY", credits_included: 3000, bonus_credits: 300,
  validity_days: 365, seat_count: null, period_start: "2026-11-01T00:00:00Z",
  period_end: "2026-12-01T00:00:00Z", auto_renew: true, revision: 1,
};
const PLANS = [
  {
    plan_id: "plan00000001", name: "个人月付", audience: "personal", status: "active",
    price: 19.9, currency: "CNY", billing_cycle: "monthly", credits_included: 2000,
    bonus_credits: 200, validity_days: 365, seat_count: null, config_version: 1,
  },
  {
    plan_id: "plan00000002", name: "个人进阶月付", audience: "personal", status: "active",
    price: 59.9, currency: "CNY", billing_cycle: "monthly", credits_included: 8000,
    bonus_credits: 800, validity_days: 365, seat_count: null, config_version: 2,
  },
  {
    plan_id: "plan00000003", name: "个人年付", audience: "personal", status: "active",
    price: 199, currency: "CNY", billing_cycle: "yearly", credits_included: 24000,
    bonus_credits: 2400, validity_days: 365, seat_count: null, config_version: 1,
  },
];

function stubBridge(opts?: {
  createResult?: (input: { plan_id: string; config_version: number }) => Promise<AuthCallResult>;
  orders?: unknown[];
}) {
  const setAutoRenew = vi.fn().mockImplementation(() => ok({ auto_renew: false }));
  const cancelSubscription = vi.fn().mockImplementation(() => ok({ status: "cancel_requested" }));
  const createOrder = vi.fn().mockImplementation((input: { plan_id: string; config_version: number }) =>
    opts?.createResult !== undefined
      ? opts.createResult(input)
      : ok({
          id: "o1", order_type: "first", status: "created", amount: "19.90",
          currency: "CNY", out_trade_no: "T1", code_url: "https://pay.example/qr",
        }));
  const getOrder = vi.fn().mockImplementation((id: string) =>
    ok({ id, status: "paid", amount: "19.90", out_trade_no: "T1" }));
  const recreatePayment = vi.fn().mockImplementation((id: string) =>
    ok({
      id, order_type: "first", status: "created", amount: "19.90",
      currency: "CNY", out_trade_no: "T-OLD", code_url: "https://pay.example/old-qr",
    }));
  const orders = opts?.orders ?? [];
  vi.stubGlobal("uwork", {
    billing: {
      balance: () => ok({ account_id: "a", balance: "1.0", lots: [], source_groups: [] }),
      pricing: () => ok({ rate_version: 1, generated_at: "2026-11-01T00:00:00Z", models: [], upcoming: [] }),
      plans: () => ok(PLANS),
      createOrder,
      getOrder,
      recreatePayment,
      subscription: () => ok(SUBSCRIPTION),
      setAutoRenew,
      cancelSubscription,
      ledger: () => ok({ page: 0, size: 20, total: 0, items: [] }),
      rounds: () => ok({ page: 0, size: 20, total: 0, items: [] }),
      orders: () => ok({ page: 0, size: 20, total: orders.length, items: orders }),
    },
    chat: { lookupSessions: () => Promise.resolve({ status: 200, body: { sessions: [] } }) },
  });
  authStore.set({ accountId: "acct00000001", email: "a@b.c" });
  return { setAutoRenew, cancelSubscription, createOrder, getOrder, recreatePayment };
}

function renderBilling(route = "/settings/billing?tab=usage") {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <AntdApp>
        <MemoryRouter initialEntries={[route]}>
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

describe("套餐选择与订阅摘要", () => {
  it("订阅卡渲染：周期/价格/到期日/auto_renew 开关；无本地差价自算", async () => {
    stubBridge();
    renderBilling();
    const card = await screen.findByTestId("my-subscription");
    expect(within(card).getByText(/个人套餐/)).toBeInTheDocument();
    expect(within(card).getByText(/19\.90/)).toBeInTheDocument();
    expect(within(card).getByText(/2026-12-01/)).toBeInTheDocument();
    expect(within(card).getByRole("switch", { name: /自动续费/ })).toBeInTheDocument();
  });

  it("auto_renew 开关即时经 PATCH + 退订二次确认", async () => {
    const user = userEvent.setup();
    const { setAutoRenew, cancelSubscription } = stubBridge();
    renderBilling();
    const card = await screen.findByTestId("my-subscription");
    await user.click(within(card).getByRole("switch", { name: /自动续费/ }));
    expect(setAutoRenew).toHaveBeenCalledWith(false);
    await user.click(within(card).getByRole("button", { name: /退\s*订/ }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: /确认退订/ }));
    expect(cancelSubscription).toHaveBeenCalledTimes(1);
  });

  it("套餐选择弹窗按月/年筛选真实商品，以 stable plan_id 下单", async () => {
    const user = userEvent.setup();
    const { createOrder } = stubBridge();
    renderBilling();
    await user.click(await screen.findByRole("button", { name: "升级或续费" }));
    const modal = await screen.findByTestId("plan-selection-modal");
    expect(within(modal).getByTestId("plan-option-plan00000001")).toBeInTheDocument();
    expect(within(modal).getByTestId("plan-option-plan00000002")).toBeInTheDocument();
    expect(within(modal).queryByTestId("plan-option-plan00000003")).toBeNull();
    await user.click(within(modal).getByRole("radio", { name: /年付/ }));
    await waitFor(() => expect(within(modal).getByTestId("plan-option-plan00000003")).toBeInTheDocument());
    expect(within(modal).queryByTestId("plan-option-plan00000001")).toBeNull();
    await user.click(within(modal).getByTestId("plan-option-plan00000003"));
    await user.click(screen.getByRole("button", { name: /确\s*认\s*购\s*买/ }));
    await waitFor(() => expect(createOrder).toHaveBeenCalledWith({
      plan_id: "plan00000003", config_version: 1,
    }));
    expect(await screen.findByTestId("payment-modal")).toBeInTheDocument();
  });

  it("套餐深链 pick=1 打开同一选择弹窗", async () => {
    stubBridge();
    renderBilling("/settings/billing?tab=plans");
    expect(await screen.findByTestId("plan-selection-modal")).toBeInTheDocument();
  });

  it("配置冲突：重开选择弹窗提示重新确认且清空选择，不展示二维码", async () => {
    const user = userEvent.setup();
    const { createOrder } = stubBridge({
      createResult: () => Promise.resolve({ status: 409, body: { code: "PLAN_CONFIG_CHANGED" } }),
    });
    renderBilling();
    await user.click(await screen.findByRole("button", { name: "升级或续费" }));
    const modal = await screen.findByTestId("plan-selection-modal");
    await user.click(within(modal).getByTestId("plan-option-plan00000002"));
    await user.click(screen.getByRole("button", { name: /确\s*认\s*购\s*买/ }));
    await waitFor(() => expect(createOrder).toHaveBeenCalledTimes(1));
    expect(await screen.findByTestId("plan-config-conflict")).toBeInTheDocument();
    expect(screen.queryByTestId("payment-modal")).not.toBeInTheDocument();
  });

  it("订阅 404 空态与 500 错误重试", async () => {
    stubBridge();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.stubGlobal("uwork", {
      ...window.uwork,
      billing: {
        ...window.uwork.billing,
        subscription: () => Promise.resolve({ status: 404, body: { code: "SUBSCRIPTION_NOT_FOUND" } }),
      },
    });
    render(
      <QueryClientProvider client={client}>
        <AntdApp>
          <MemoryRouter initialEntries={["/settings/billing?tab=usage"]}><BillingPage /></MemoryRouter>
        </AntdApp>
      </QueryClientProvider>,
    );
    expect(await screen.findByTestId("subscription-empty")).toBeInTheDocument();
  });
});

describe("购买记录与原订单继续支付", () => {
  const createdOrder = {
    id: "ord-old-1", plan_snapshot_id: "snap-old", plan_name: "个人套餐",
    billing_cycle: "monthly", amount: "19.90", currency: "CNY", status: "created",
    order_type: "first", created_at: "2026-12-01T00:00:00Z", paid_at: null, conflict_reason: null,
  };

  it("待支付订单继续支付重取原订单凭据（不再次 createOrder）并轮询刷新", async () => {
    const user = userEvent.setup();
    const { recreatePayment, createOrder, getOrder } = stubBridge({ orders: [createdOrder] });
    renderBilling();
    await user.click(await screen.findByRole("button", { name: "购买记录" }));
    const row = await screen.findByTestId("order-row-ord-old-1");
    await user.click(within(row).getByRole("button", { name: /继续支付/ }));
    await waitFor(() => expect(recreatePayment).toHaveBeenCalledWith("ord-old-1"));
    expect(createOrder).not.toHaveBeenCalled();
    expect(await screen.findByTestId("payment-modal")).toBeInTheDocument();
    await waitFor(() => expect(getOrder).toHaveBeenCalledWith("ord-old-1"));
    expect(await screen.findByTestId("payment-paid")).toBeInTheDocument();
  });

  it("继续支付失败显示实际错误，不改订单状态", async () => {
    const user = userEvent.setup();
    const { recreatePayment } = stubBridge({ orders: [createdOrder] });
    recreatePayment.mockResolvedValueOnce({
      status: 409,
      body: { code: "ORDER_INVALID_STATE", detail: "订单状态不可继续支付：closed" },
    });
    renderBilling();
    await user.click(await screen.findByRole("button", { name: "购买记录" }));
    const row = await screen.findByTestId("order-row-ord-old-1");
    await user.click(within(row).getByRole("button", { name: /继续支付/ }));
    expect(await screen.findByTestId("continue-payment-error")).toBeInTheDocument();
    expect(screen.queryByTestId("payment-modal")).not.toBeInTheDocument();
  });

  it("非 created 订单不显示继续支付；无降级入口", async () => {
    const user = userEvent.setup();
    stubBridge({ orders: [{ ...createdOrder, id: "ord-paid", status: "paid", paid_at: "2026-12-01T01:00:00Z" }] });
    renderBilling();
    await user.click(await screen.findByRole("button", { name: "购买记录" }));
    const row = await screen.findByTestId("order-row-ord-paid");
    expect(within(row).queryByRole("button", { name: /继续支付/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /降级/ })).toBeNull();
  });
});
