// T-d02 前端半边（US-CLI-73 个人订阅生命周期）：「我的套餐」卡——版本/周期/auto_renew
// 开关/到期（GET /api/v1/me/subscription）；升级差价明细（P-6：(新−旧)×剩余天数/周期天数）；
// 退订＝权益保留至 period_end；无降级入口（界面不提供降级操作——负例断言）。
// 端点契约对齐 MeBillingController（2026-11-23 云端泳道并入）。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Billing } from "../Billing";
import { authStore } from "../../authStore";
import { upgradeDue } from "../../subscription";
import type { AuthCallResult } from "../../api";

const ok = (body: unknown) => Promise.resolve({ status: 200, body: body as Record<string, unknown> });

const SUBSCRIPTION = {
  id: "sub000000001",
  status: "active",
  plan_version_id: "pv0000000001",
  billing_cycle: "monthly",
  price: "19.90",
  period_start: "2026-11-01T00:00:00Z",
  period_end: "2026-12-01T00:00:00Z",
  auto_renew: true,
  revision: 1,
};

function stubBridge(opts?: { subscriptionStatus?: number; subscription?: unknown; orderStatus?: string }) {
  const setAutoRenew = vi.fn().mockImplementation((_enabled: boolean) => ok({ auto_renew: false }));
  const cancelSubscription = vi.fn().mockImplementation(() =>
    ok({ status: "cancel_requested", note: "权益保留至当前周期结束" }),
  );
  const orderStatus = opts?.orderStatus ?? "paid";
  const createOrder = vi.fn().mockImplementation(() =>
    ok({
      id: "o1",
      order_type: "upgrade",
      status: "created",
      amount: "13.33",
      out_trade_no: "T1",
      code_url: "weixin://wxpay/bizpayurl?pr=upgrade",
    }),
  );
  const getOrder = vi.fn().mockImplementation(() =>
    ok({ id: "o1", status: orderStatus, amount: "13.33", out_trade_no: "T1" }),
  );
  vi.stubGlobal("uwork", {
    billing: {
      balance: () => ok({ account_id: "a", balance: "1.0", lots: [] }),
      pricing: () =>
        ok({ rate_version: 1, base_model_id: "b", generated_at: "2026-11-01T00:00:00Z", models: [], upcoming: [] }),
      plans: () =>
        ok([
          {
            plan_id: "p1",
            code: "personal-monthly",
            audience: "personal",
            versions: [
              {
                plan_version_id: "pv0000000001",
                version: 1,
                price: "19.90",
                currency: "CNY",
                billing_cycle: "monthly",
                credits_included: 2000,
                bonus_credits: 200,
                validity_days: 365,
                seat_count: null,
                limits: [],
              },
              {
                plan_version_id: "pv0000000002",
                version: 2,
                price: "59.90",
                currency: "CNY",
                billing_cycle: "monthly",
                credits_included: 8000,
                bonus_credits: 800,
                validity_days: 365,
                seat_count: null,
                limits: [],
              },
            ],
          },
        ]),
      createOrder,
      getOrder,
      subscription: () =>
        opts?.subscriptionStatus !== undefined && opts.subscriptionStatus !== 200
          ? Promise.resolve({ status: opts.subscriptionStatus, body: { code: "SUBSCRIPTION_NOT_FOUND" } })
          : ok(opts?.subscription ?? SUBSCRIPTION),
      setAutoRenew,
      cancelSubscription,
    },
  });
  authStore.set({ accountId: "acct00000001", email: "a@b.c" });
  return { setAutoRenew, cancelSubscription, createOrder, getOrder };
}

function renderBilling() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <Billing />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  authStore.set(null);
});

describe("我的套餐卡（T-d02 前端半边）", () => {
  it("订阅卡渲染：周期/价格/到期日/auto_renew 开关", async () => {
    stubBridge();
    renderBilling();
    const card = await screen.findByTestId("my-subscription");
    expect(within(card).getByText(/月付/)).toBeInTheDocument();
    expect(within(card).getByText(/19\.90/)).toBeInTheDocument();
    expect(within(card).getByText(/2026-12-01/)).toBeInTheDocument();
    expect(within(card).getByRole("switch", { name: /自动续费/ })).toBeInTheDocument();
  });

  it("auto_renew 开关切换经 PATCH 端点（即时落库）", async () => {
    const user = userEvent.setup();
    const { setAutoRenew } = stubBridge();
    renderBilling();
    const card = await screen.findByTestId("my-subscription");
    await user.click(within(card).getByRole("switch", { name: /自动续费/ }));
    expect(setAutoRenew).toHaveBeenCalledWith(false);
  });

  it("退订二次确认后经 cancel 端点（权益保留至 period_end 文案）", async () => {
    const user = userEvent.setup();
    const { cancelSubscription } = stubBridge();
    renderBilling();
    const card = await screen.findByTestId("my-subscription");
    await user.click(within(card).getByRole("button", { name: /退\s*订/ }));
    expect(await screen.findByText(/确认退订/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /确\s*定/ }));
    expect(cancelSubscription).toHaveBeenCalledTimes(1);
    expect(await screen.findAllByText(/权益保留至当前周期结束/)).not.toHaveLength(0);
  });

  it("空态（404 SUBSCRIPTION_NOT_FOUND）：暂无订阅＋购买引导", async () => {
    stubBridge({ subscriptionStatus: 404 });
    renderBilling();
    const empty = await screen.findByTestId("subscription-empty");
    expect(within(empty).getByText(/暂无订阅/)).toBeInTheDocument();
    expect(within(empty).getByText(/购买套餐/)).toBeInTheDocument();
  });

  it("升级差价明细（P-6：(新−旧)×剩余天数/周期天数）", () => {
    // 示例：旧 ¥19.90/月、新 ¥59.90/月、剩余 10/30 天 → (59.90−19.90)×10/30 = 13.33
    expect(upgradeDue("19.90", "59.90", 10, 30)).toBe("13.33");
    // §5.3 算例：¥100 → ¥300、剩余 20/30 天 → 133.33
    expect(upgradeDue("100", "300", 20, 30)).toBe("133.33");
  });

  it("升级入口有差价明细弹层（展示折算与立即生效说明）", async () => {
    const user = userEvent.setup();
    stubBridge();
    renderBilling();
    const card = await screen.findByTestId("my-subscription");
    await user.click(within(card).getByRole("button", { name: /升\s*级/ }));
    const detail = await screen.findByTestId("upgrade-detail");
    expect(within(detail).getByText(/差价/)).toBeInTheDocument();
    expect(within(detail).getByText(/支付回调后立即生效/)).toBeInTheDocument();
  });

  it("M-3 升级支付闭环：下单带渠道与目标版本 → 二维码弹窗 → 轮询收敛 paid", async () => {
    const user = userEvent.setup();
    const { createOrder, getOrder } = stubBridge();
    renderBilling();
    const card = await screen.findByTestId("my-subscription");
    await user.click(within(card).getByRole("button", { name: /升\s*级/ }));
    await user.click(await screen.findByRole("button", { name: /确\s*认\s*下\s*单/ }));
    // 下单不丢 code_url：直接进支付二维码弹窗（与套餐购买同一 PaymentQrModal）
    expect(createOrder).toHaveBeenCalledWith({
      plan_version_id: "pv0000000002",
      channel: "wechat",
    });
    const modal = await screen.findByTestId("payment-modal");
    expect(within(modal).getByText(/等待支付确认|支付成功/)).toBeInTheDocument();
    // 轮询收敛 paid → 成功反馈
    expect(await screen.findByTestId("payment-paid")).toBeInTheDocument();
    expect(getOrder).toHaveBeenCalledWith("o1");
  });

  it("M-3 升级下单失败：如实提示未产生扣款，不弹支付二维码", async () => {
    const user = userEvent.setup();
    stubBridge();
    renderBilling();
    const card = await screen.findByTestId("my-subscription");
    vi.stubGlobal("uwork", {
      ...window.uwork,
      billing: {
        ...window.uwork.billing,
        createOrder: () => Promise.resolve({ status: 429, body: { detail: "请求过于频繁" } }),
      },
    });
    await user.click(within(card).getByRole("button", { name: /升\s*级/ }));
    await user.click(await screen.findByRole("button", { name: /确\s*认\s*下\s*单/ }));
    expect(await screen.findByText(/下单失败/)).toBeInTheDocument();
    expect(screen.queryByTestId("payment-modal")).not.toBeInTheDocument();
  });

  it("负例：界面无降级入口（无「降级」操作按钮；引导＝关闭自动续费到期重购）", async () => {
    stubBridge();
    renderBilling();
    await screen.findByTestId("my-subscription");
    // 不存在任何「降级」按钮（§5.3：不提供降级变更入口）
    const downgradeButtons = screen
      .queryAllByRole("button")
      .filter((b) => /降级/.test(b.textContent ?? ""));
    expect(downgradeButtons).toHaveLength(0);
  });
});
