import { focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router";
import { PlanPurchaseFlow } from "../PlanPurchaseFlow";
import { authStore } from "../../authStore";
import { accountKey, publicKey } from "../../queries/keys";

function renderFlow(
  createOrder = vi.fn(),
  getOrder = vi.fn(),
  props: {
    planId?: string;
    configVersion?: number;
    autoStart?: boolean;
    onAutoClose?: () => void;
    onConfigConflict?: () => void;
  } = {},
) {
  vi.stubGlobal("uwork", { billing: { createOrder, getOrder } });
  authStore.set({ accountId: "account-a", email: "a@example.com" });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <PlanPurchaseFlow
          planId={props.planId ?? "pln1"}
          configVersion={props.configVersion ?? 3}
          label="购买套餐"
          autoStart={props.autoStart}
          onAutoClose={props.onAutoClose}
          onConfigConflict={props.onConfigConflict}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { client, createOrder, getOrder };
}

const order = {
  id: "order1", order_type: "first", status: "created", amount: "10",
  out_trade_no: "trade1", code_url: "https://pay.example/qr",
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  focusManager.setFocused(undefined);
  authStore.set(null);
});

describe("PlanPurchaseFlow", () => {
  it("下单提交当前套餐与配置版本", async () => {
    const createOrder = vi.fn().mockResolvedValue({ status: 201, body: order });
    renderFlow(createOrder, vi.fn(), { planId: "pln1", configVersion: 3 });
    await userEvent.click(screen.getByRole("button", { name: "购买套餐" }));
    await userEvent.click(screen.getByRole("button", { name: /确\s*认\s*下\s*单/ }));
    await waitFor(() => expect(createOrder).toHaveBeenCalledWith({
      plan_id: "pln1", config_version: 3,
    }));
  });

  it("支付成功后轮询订单并刷新余额、订阅、套餐与明细", async () => {
    const createOrder = vi.fn().mockResolvedValue({ status: 201, body: order });
    const getOrder = vi.fn().mockResolvedValue({ status: 200, body: { ...order, status: "paid" } });
    const { client } = renderFlow(createOrder, getOrder);
    const keys = [
      accountKey("account-a", "balance"),
      accountKey("account-a", "subscription"),
      accountKey("account-a", "ledger", 0, 20),
      publicKey("plans"),
    ];
    for (const key of keys) client.setQueryData(key, { status: 200, body: {} });
    await userEvent.click(screen.getByRole("button", { name: "购买套餐" }));
    await userEvent.click(screen.getByRole("button", { name: /确\s*认\s*下\s*单/ }));
    expect(await screen.findByText("支付成功")).toBeInTheDocument();
    await waitFor(() => expect(getOrder).toHaveBeenCalledWith("order1"));
    await waitFor(() => expect(keys.every((key) => client.getQueryState(key)?.isInvalidated)).toBe(true));
  });

  it("页面失焦时继续轮询直到支付成功", async () => {
    vi.useFakeTimers();
    focusManager.setFocused(false);
    const createOrder = vi.fn().mockResolvedValue({ status: 201, body: order });
    const getOrder = vi.fn()
      .mockResolvedValueOnce({ status: 200, body: order })
      .mockResolvedValueOnce({ status: 200, body: { ...order, status: "paid" } });
    renderFlow(createOrder, getOrder);
    fireEvent.click(screen.getByRole("button", { name: "购买套餐" }));
    fireEvent.click(screen.getByRole("button", { name: /确\s*认\s*下\s*单/ }));
    await act(async () => {});
    expect(getOrder).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });
    expect(getOrder).toHaveBeenCalledTimes(2);
    expect(screen.getByText("支付成功")).toBeInTheDocument();
  });

  it("套餐配置冲突时失效化套餐并提示重新确认", async () => {
    const createOrder = vi.fn().mockResolvedValue({
      status: 409, body: { code: "PLAN_CONFIG_CHANGED" },
    });
    const { client } = renderFlow(createOrder, vi.fn());
    const key = publicKey("plans");
    client.setQueryData(key, { status: 200, body: [] });
    await userEvent.click(screen.getByRole("button", { name: "购买套餐" }));
    await userEvent.click(screen.getByRole("button", { name: /确\s*认\s*下\s*单/ }));
    expect(await screen.findByText("套餐配置已变更，请刷新后重试")).toBeInTheDocument();
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    expect(screen.queryByRole("button", { name: /重\s*试/ })).not.toBeInTheDocument();
    expect(screen.queryByTestId("payment-modal")).not.toBeInTheDocument();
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

  it("autoStart 下单失败显示可重试错误弹窗，重试成功后进入支付", async () => {
    const createOrder = vi.fn()
      .mockResolvedValueOnce({ status: 500, body: { detail: "下单失败" } })
      .mockResolvedValueOnce({ status: 201, body: order });
    const getOrder = vi.fn().mockResolvedValue({ status: 200, body: order });
    renderFlow(createOrder, getOrder, { autoStart: true });
    await waitFor(() => expect(createOrder).toHaveBeenCalledTimes(1));
    const dialog = await screen.findByRole("dialog", { name: "下单失败" });
    expect(within(dialog).getByText("下单失败，请重试")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: /重\s*试/ }));
    await waitFor(() => expect(createOrder).toHaveBeenCalledTimes(2));
    expect(await screen.findByTestId("payment-modal")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "下单失败" })).not.toBeInTheDocument();
  });

  it("autoStart 取消失败弹窗回调关闭并清空错误", async () => {
    const createOrder = vi.fn().mockResolvedValue({ status: 500, body: {} });
    const onAutoClose = vi.fn();
    renderFlow(createOrder, vi.fn(), { autoStart: true, onAutoClose });
    const dialog = await screen.findByRole("dialog", { name: "下单失败" });
    await userEvent.click(within(dialog).getByRole("button", { name: /取\s*消/ }));
    await waitFor(() => expect(onAutoClose).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog", { name: "下单失败" })).not.toBeInTheDocument();
  });

  it("autoStart 409 配置冲突走 onConfigConflict 交回选择弹窗，不重复弹错误窗", async () => {
    const createOrder = vi.fn().mockResolvedValue({
      status: 409, body: { code: "PLAN_CONFIG_CHANGED" },
    });
    const onConfigConflict = vi.fn();
    renderFlow(createOrder, vi.fn(), { autoStart: true, onConfigConflict });
    await waitFor(() => expect(onConfigConflict).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog", { name: "下单失败" })).not.toBeInTheDocument();
    expect(screen.queryByText("套餐配置已变更，请刷新后重试")).not.toBeInTheDocument();
    expect(screen.queryByTestId("payment-modal")).not.toBeInTheDocument();
  });
});
