// 套餐浏览与购买：当前套餐、购前告知、plan_id/config_version 下单、二维码与订单轮询。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BillingPage } from "../../pages/billing/BillingPage";
import { authStore } from "../../authStore";

const ok = (body: unknown) => Promise.resolve({ status: 200, body: body as Record<string, unknown> });

const PLANS = [
  {
    plan_id: "plan00000001",
    name: "个人月付",
    audience: "personal",
    status: "active",
    price: 19.9,
    currency: "CNY",
    billing_cycle: "monthly",
    credits_included: 2000,
    bonus_credits: 200,
    validity_days: 365,
    seat_count: null,
    config_version: 1,
  },
];

function stubBillingBridge(opts?: {
  orderStatus?: string;
  loggedIn?: boolean;
}) {
  const order = {
    id: "ord000000001",
    order_type: "first",
    status: opts?.orderStatus ?? "paid",
    amount: "19.90",
    out_trade_no: "T123",
    code_url: "weixin://wxpay/bizpayurl?pr=test",
  };
  const createOrder = vi.fn().mockImplementation(() => ok({ ...order, status: "created" }));
  const getOrder = vi.fn().mockImplementation(() => ok({ ...order, status: opts?.orderStatus ?? "paid" }));
  vi.stubGlobal("uwork", {
    billing: {
      balance: () => ok({ account_id: "a", balance: "1.0000", lots: [] }),
      pricing: () =>
        ok({ rate_version: 1, base_model_id: "b", generated_at: "2026-11-01T00:00:00Z", models: [], upcoming: [] }),
      plans: () => ok(PLANS),
      createOrder,
      getOrder,
    },
  });
  authStore.set(opts?.loggedIn === false ? null : { accountId: "acct00000001", email: "a@b.c" });
  return { createOrder, getOrder };
}

function renderBilling() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <BillingPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  authStore.set(null);
});

describe("套餐浏览与购买（T-d01 前端半边）", () => {
  it("套餐卡渲染：当前套餐/价格/周期/含积分（公开接口数据）", async () => {
    stubBillingBridge();
    renderBilling();
    const card = await screen.findByTestId("plan-card-plan00000001");
    expect(within(card).getByText(/19\.90/)).toBeInTheDocument();
    expect(within(card).getByText(/月付/)).toBeInTheDocument();
    expect(within(card).getByText(/2,000/)).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: /购\s*买/ })).toBeInTheDocument();
  });

  it("购前告知文案：积分不可兑换法币、过期不补", async () => {
    stubBillingBridge();
    renderBilling();
    const notice = await screen.findByTestId("purchase-notice");
    expect(within(notice).getByText(/积分不可兑换法定货币/)).toBeInTheDocument();
    expect(within(notice).getByText(/过期不补/)).toBeInTheDocument();
    expect(within(notice).getByText(/确认套餐与价格/)).toBeInTheDocument();
  });

  it("下单：确认套餐 → 二维码弹窗 → 订单轮询收敛 paid → 成功反馈", async () => {
    const user = userEvent.setup();
    const { createOrder, getOrder } = stubBillingBridge({ orderStatus: "paid" });
    renderBilling();
    const card = await screen.findByTestId("plan-card-plan00000001");
    await user.click(within(card).getByRole("button", { name: /购\s*买/ }));
    await user.click(await screen.findByRole("button", { name: /确\s*认\s*下\s*单/ }));
    expect(createOrder).toHaveBeenCalledWith({
      plan_id: "plan00000001", config_version: 1,
    });
    // 二维码弹窗出现（code_url 呈现；轮询桩立即终态——paid 直接呈现）
    const modal = await screen.findByTestId("payment-modal");
    expect(within(modal).getByText(/等待支付确认|支付成功/)).toBeInTheDocument();
    // 轮询收敛 paid（getOrder 被调用）→ 成功反馈
    expect(await screen.findByTestId("payment-paid")).toBeInTheDocument();
    expect(getOrder).toHaveBeenCalled();
  });

  it("未支付关闭：提示订单保留可稍后继续支付", async () => {
    const user = userEvent.setup();
    stubBillingBridge({ orderStatus: "created" });
    renderBilling();
    const card = await screen.findByTestId("plan-card-plan00000001");
    await user.click(within(card).getByRole("button", { name: /购\s*买/ }));
    await user.click(await screen.findByRole("button", { name: /确\s*认\s*下\s*单/ }));
    const modal = await screen.findByTestId("payment-modal");
    expect(modal).toBeInTheDocument();
    // 关闭按钮在 Modal footer（门户渲染，与内容区不同层级）
    await user.click(screen.getByTestId("payment-close"));
    expect((await screen.findAllByText(/订单保留，可稍后在套餐页继续支付/)).length).toBeGreaterThan(0);
  });

  it("游客可浏览：未登录显示套餐与「登录后购买」引导（购买不发起下单）", async () => {
    const user = userEvent.setup();
    const { createOrder } = stubBillingBridge({ loggedIn: false });
    renderBilling();
    const card = await screen.findByTestId("plan-card-plan00000001");
    // 游客可见价格要素，但按钮是登录引导
    await user.click(within(card).getByRole("button", { name: /登录后购\s*买/ }));
    expect(createOrder).not.toHaveBeenCalled();
  });
});
