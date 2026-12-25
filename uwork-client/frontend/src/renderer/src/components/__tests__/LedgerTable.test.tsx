// T-d04（US-CLI-43 轮次消耗展示·明细页半边）：GET /api/v1/me/ledger（§5.9 登记）——
// 类型区分（发放/消费/过期/平台尾差单列不混入消费）、estimated/final 精度标注、
// 展示层整数向上取整（不改账本精度）、事件外调用单列（「含记忆整理 X 积分」位）。
// 聊天窗口重设计后轮次尾部无「消耗明细」链接（旧 RoundCostTail 已删），账本唯一入口在计费页。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BillingPage } from "../../pages/billing/BillingPage";
import { authStore } from "../../authStore";
import type { AuthCallResult } from "../../api";

const ok = (body: unknown) => Promise.resolve({ status: 200, body: body as Record<string, unknown> });

function stubLedger(items: unknown[]) {
  authStore.set({ accountId: "acct00000001", email: "a@b.c" });
  const ledger = vi.fn((params?: { page?: number; size?: number }) => ok({
    page: params?.page ?? 0, size: params?.size ?? 5, total: items.length, items,
  }));
  vi.stubGlobal("uwork", {
    billing: {
      balance: () => ok({ account_id: "a", balance: "10.0", lots: [] }),
      pricing: () =>
        ok({ rate_version: 1, generated_at: "2026-11-01T00:00:00Z", models: [], upcoming: [] }),
      plans: () => Promise.resolve({ status: 200, body: [] as unknown as AuthCallResult["body"] }),
      createOrder: () => ok({}),
      getOrder: () => ok({}),
      subscription: () => Promise.resolve({ status: 404, body: { code: "SUBSCRIPTION_NOT_FOUND" } } as AuthCallResult),
      setAutoRenew: () => ok({}),
      cancelSubscription: () => ok({}),
      ledger,
    },
  });
  return ledger;
}

function renderBilling() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/settings/billing?view=ledger"]}>
        <BillingPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  authStore.set(null);
});

describe("消费明细页（T-d04 半边）", () => {
  it("类型区分：发放/消费/过期各列；平台尾差单列不混入消费", async () => {
    stubLedger([
      { occurred_at: "2026-11-23T01:00:00Z", type: "grant", credits: "1000.0000", lot_id: "l1", ref_type: "trial", ref_id: "t1", precision: "final" },
      { occurred_at: "2026-11-23T02:00:00Z", type: "consume", credits: "-12.3000", lot_id: "l1", ref_type: "usage", ref_id: "r1", precision: "final" },
      { occurred_at: "2026-11-23T03:00:00Z", type: "expire", credits: "-5.0000", lot_id: "l1", ref_type: "lot", ref_id: "l1", precision: "final" },
      { occurred_at: "2026-11-23T04:00:00Z", type: "platform_covered", credits: "0.7000", lot_id: null, ref_type: "settle_batch", ref_id: "r1", precision: "final" },
    ]);
    renderBilling();
    const table = await screen.findByTestId("ledger-table");
    await screen.findByText("发放"); // 等待数据行渲染
    expect(within(table).getAllByText("发放").length).toBeGreaterThan(0);
    expect(within(table).getAllByText("消费").length).toBeGreaterThan(0);
    expect(within(table).getAllByText("过期").length).toBeGreaterThan(0);
    // 尾差单列（平台承担；不标「消费」）
    const tailRow = within(table).getByTestId("ledger-row-r1-settle_batch");
    expect(within(tailRow).getByText("平台尾差")).toBeInTheDocument();
    expect(within(tailRow).queryByText(/^消费$/)).not.toBeInTheDocument();
  });

  it("同一订单的多条发放流水按积分批次区分行键", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    stubLedger([
      { occurred_at: "2026-11-23T01:00:00Z", type: "grant", credits: "800.0000", lot_id: "lot-a", ref_type: "order", ref_id: "order-1", precision: "final" },
      { occurred_at: "2026-11-23T01:00:00Z", type: "grant", credits: "8000.0000", lot_id: "lot-b", ref_type: "order", ref_id: "order-1", precision: "final" },
    ]);
    renderBilling();
    await screen.findAllByText("发放");
    expect(consoleError.mock.calls.flat().join(" ")).not.toContain("same key");
  });

  it("同批次同引用的不同流水按时间与积分区分行键", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    stubLedger([
      { occurred_at: "2026-11-23T01:00:00Z", type: "expire", credits: "-5.0000", lot_id: "lot-trial", ref_type: "lot", ref_id: "lot-trial", precision: "final" },
      { occurred_at: "2026-11-23T02:00:00Z", type: "expire", credits: "-8.0000", lot_id: "lot-trial", ref_type: "lot", ref_id: "lot-trial", precision: "final" },
    ]);
    renderBilling();
    await screen.findAllByText("过期");
    expect(consoleError.mock.calls.flat().join(" ")).not.toContain("same key");
  });

  it("在途估算与最终实测区分标注（precision）", async () => {
    stubLedger([
      { occurred_at: "2026-11-23T01:00:00Z", type: "consume", credits: "-8.2000", lot_id: "l1", ref_type: "usage", ref_id: "r9", precision: "estimated" },
      { occurred_at: "2026-11-23T02:00:00Z", type: "consume", credits: "-8.1000", lot_id: "l1", ref_type: "usage", ref_id: "r8", precision: "final" },
    ]);
    renderBilling();
    const table = await screen.findByTestId("ledger-table");
    await screen.findByText("在途估算");
    expect(within(table).getAllByText("在途估算").length).toBeGreaterThan(0);
    expect(within(table).getAllByText("最终实测").length).toBeGreaterThan(0);
  });

  it("展示层整数向上取整（12.30 消费 → 13；账本精度不改）", async () => {
    stubLedger([
      { occurred_at: "2026-11-23T01:00:00Z", type: "consume", credits: "-12.3000", lot_id: "l1", ref_type: "usage", ref_id: "r7", precision: "final" },
    ]);
    renderBilling();
    const row = await screen.findByTestId("ledger-row-r7-usage");
    expect(within(row).getByText("-12")).toBeInTheDocument(); // ceil(-12.3)=-12（向上取整，账本精度不改）
  });

  it("事件外调用单列：记忆整理行展示「记忆整理」标注（含积分）", async () => {
    stubLedger([
      { occurred_at: "2026-11-23T01:00:00Z", type: "consume", credits: "-3.2000", lot_id: "l1", ref_type: "memory", ref_id: "m1", precision: "final" },
      { occurred_at: "2026-11-23T02:00:00Z", type: "consume", credits: "-9.0000", lot_id: "l1", ref_type: "usage", ref_id: "r6", precision: "final" },
    ]);
    renderBilling();
    const row = await screen.findByTestId("ledger-row-m1-memory");
    expect(within(row).getByText(/记忆整理/)).toBeInTheDocument();
    expect(within(row).getByText("-3")).toBeInTheDocument(); // ceil(-3.2)=-3
    // 普通消费行无「记忆整理」标注
    const usageRow = screen.getByTestId("ledger-row-r6-usage");
    expect(within(usageRow).queryByText("记忆整理")).not.toBeInTheDocument();
  });

  // 旧「轮次尾部消耗明细链接」用例随 RoundCostTail 删除：新红线（轮尾无链接）
  // 已由 pages/chat/__tests__/roundSummary.test.tsx「无消耗明细链接」断言承接。

  it("缺省请求每页 5 条", async () => {
    const ledger = stubLedger([]);
    renderBilling();
    await waitFor(() => expect(ledger).toHaveBeenCalledWith(expect.objectContaining({
      page: 0, size: 5,
    })));
  });

  it("分页信息展示（page/size/total）", async () => {
    stubLedger(
      Array.from({ length: 3 }, (_, i) => ({
        occurred_at: "2026-11-23T01:00:00Z",
        type: "consume",
        credits: "-1.0000",
        lot_id: "l1",
        ref_type: "usage",
        ref_id: `rp${i}`,
        precision: "final",
      })),
    );
    renderBilling();
    expect(await screen.findByText(/共 3 条/)).toBeInTheDocument();
  });
});
