import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MySubscriptionCard } from "../MySubscriptionCard";
import { authStore } from "../../authStore";

function renderCard(status: string | null, httpStatus = 200) {
  const setAutoRenew = vi.fn().mockResolvedValue({ status: 200, body: { auto_renew: false } });
  const cancelSubscription = vi.fn().mockResolvedValue({ status: 200, body: {} });
  vi.stubGlobal("uwork", { billing: {
    subscription: () => Promise.resolve(status === null
      ? { status: 404, body: {} }
      : { status: httpStatus, body: {
        id: "s1", status, plan_snapshot_id: "snap-old", plan_id: "p1", code: "personal-plan-code",
        name: "个人快照套餐", billing_cycle: "monthly", price: 10, currency: "CNY",
        credits_included: 50, bonus_credits: 5, validity_days: 30, seat_count: null,
        period_start: "2026-11-01", period_end: "2026-12-01", auto_renew: true, revision: 1,
      } }),
    setAutoRenew,
    cancelSubscription,
  } });
  authStore.set({ accountId: "a", email: "a@example.com" });
  const onChoosePlan = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter><MySubscriptionCard onChoosePlan={onChoosePlan} /></MemoryRouter>
    </QueryClientProvider>,
  );
  return { onChoosePlan, setAutoRenew, cancelSubscription };
}

afterEach(() => {
  vi.unstubAllGlobals();
  authStore.set(null);
});

describe("MySubscriptionCard 四态", () => {
  it("无订阅显示购买引导与选择入口", async () => {
    const { onChoosePlan } = renderCard(null);
    expect(await screen.findByTestId("subscription-empty")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "选择套餐" }));
    expect(onChoosePlan).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "购买记录" })).toBeInTheDocument();
  });

  it("active 显示升级或续费入口并打开同一选择弹窗，不本地自算差价", async () => {
    const { onChoosePlan } = renderCard("active");
    expect(await screen.findByRole("button", { name: "升级或续费" })).toBeInTheDocument();
    expect(screen.queryByTestId("upgrade-detail")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "升级或续费" }));
    expect(onChoosePlan).toHaveBeenCalledTimes(1);
  });

  it("展示当前订阅商品要素，不暴露快照标识与代码", async () => {
    renderCard("active");
    expect(await screen.findByText("个人快照套餐")).toBeInTheDocument();
    expect(screen.queryByText("snap-old")).not.toBeInTheDocument();
    expect(screen.queryByText(/personal-plan-code/)).not.toBeInTheDocument();
    expect(screen.getByText("50（赠送 5）")).toBeInTheDocument();
    expect(screen.getByText("30 天")).toBeInTheDocument();
  });

  it("past_due 与 canceled 动作打开套餐选择弹窗（不按价格猜续费商品）", async () => {
    const past = renderCard("past_due");
    await userEvent.click(await screen.findByRole("button", { name: "恢复续订" }));
    expect(past.onChoosePlan).toHaveBeenCalledTimes(1);
    past.onChoosePlan.mockClear();
    const canceled = renderCard("canceled");
    await userEvent.click(await screen.findByRole("button", { name: "重新购买" }));
    expect(canceled.onChoosePlan).toHaveBeenCalledTimes(1);
  });

  it("订阅 500 显示错误与重试，不伪装空态", async () => {
    renderCard("active", 500);
    expect(await screen.findByText("订阅读取失败")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /重\s*试/ })).toBeInTheDocument();
  });
});
