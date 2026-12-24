// 计费页概览与套餐视图：余额/来源分组展示、体验/耗尽引导、套餐页不再含价格表。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BillingPage } from "../billing/BillingPage";
import { authStore } from "../../authStore";
import type { AuthCallResult, BalanceView } from "../../api";

const ok = (body: AuthCallResult["body"]): Promise<AuthCallResult> => Promise.resolve({ status: 200, body });

function renderBilling(balance: BalanceView, route = "/settings/billing?tab=usage") {
  authStore.set({ accountId: "acct00000001", email: "a@b.c" });
  vi.stubGlobal("uwork", {
    billing: {
      balance: () => ok(balance as unknown as AuthCallResult["body"]),
      pricing: () => ok({ rate_version: 1, generated_at: "2026-11-01T00:00:00Z", models: [], upcoming: [] }),
      plans: () => Promise.resolve({ status: 200, body: [] as unknown as AuthCallResult["body"] }),
      createOrder: () => ok({}),
      getOrder: () => ok({}),
      subscription: () => Promise.resolve({ status: 404, body: { code: "SUBSCRIPTION_NOT_FOUND" } } as AuthCallResult),
      setAutoRenew: () => ok({}),
      cancelSubscription: () => ok({}),
      ledger: () => ok({ page: 0, size: 20, total: 0, items: [] }),
      rounds: () => ok({ page: 0, size: 20, total: 0, items: [] }),
      orders: () => ok({ page: 0, size: 20, total: 0, items: [] }),
    },
    chat: { lookupSessions: () => Promise.resolve({ status: 200, body: { sessions: [] } }) },
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[route]}>
        <BillingPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  authStore.set(null);
});

describe("Billing 术语（T15/C6）", () => {
  it("用量页不再出现 Credits", async () => {
    renderBilling({ account_id: "acct00000001", balance: "10.0000", lots: [] });
    expect(await screen.findByText("总余额")).toBeInTheDocument();
    expect(screen.queryByText(/Credits/)).toBeNull();
    expect(screen.getAllByText(/积分/).length).toBeGreaterThan(0);
  });
});

describe("Billing 余额与批次卡（T-d03）", () => {
  it("渲染余额与体验批次卡：来源徽标、剩余积分整数向上取整、到期日期", async () => {
    renderBilling({
      account_id: "acct00000001",
      balance: "999.1000",
      lots: [
        { lot_id: "lot000000001", source: "trial", remaining: "999.1000", expires_at: "2026-12-23T00:00:00Z", amount: "1000", source_group: "trial" },
      ],
      source_groups: [{ source_group: "trial", amount: "1000", remaining: "999.1000", lot_count: 1 }],
    });
    const lotCard = await screen.findByTestId("lot-card-lot000000001");
    const summary = screen.getByTestId("billing-summary-balance");
    expect(within(summary).getByTestId("balance-precise")).toHaveTextContent("精确余额 999.1000");
    expect(within(summary).getByTestId("balance-total")).toHaveTextContent("1000");
    const overview = screen.getByTestId("balance-overview");
    expect(within(overview).getByTestId("source-group-trial")).toBeInTheDocument();
    expect(within(overview).getByTestId("lot-card-lot000000001")).toBeInTheDocument();
    expect(within(lotCard).getByText("体验套餐")).toBeInTheDocument();
    expect(within(lotCard).getByText(/剩余 1000 积分/)).toBeInTheDocument();
    expect(within(lotCard).getByText(/2026-12-\d{2}/)).toBeInTheDocument();
  });

  it("批次临近到期展示提醒（按每批 expires_at，7 天内）", async () => {
    const soon = new Date(Date.now() + 3 * 24 * 3600 * 1000).toISOString();
    renderBilling({
      account_id: "acct000000001",
      balance: "50.0000",
      lots: [{ lot_id: "lot000000002", source: "first", remaining: "50.0000", expires_at: soon, amount: "50" }],
    });
    const lotCard = await screen.findByTestId("lot-card-lot000000002");
    expect(within(lotCard).getByText(/3 天后到期/)).toBeInTheDocument();
  });

  it("无期限批次不展示到期行（不编造到期值）", async () => {
    renderBilling({
      account_id: "acct000000001",
      balance: "50.0000",
      lots: [{ lot_id: "lot000000003", source: "first", remaining: "50.0000", expires_at: null, amount: "50" }],
    });
    const lotCard = await screen.findByTestId("lot-card-lot000000003");
    expect(within(lotCard).queryByText(/到期/)).not.toBeInTheDocument();
  });

  it("余额为零（用尽/到期）：新发送拦截引导＋转化路径文案＋历史会话可回看说明", async () => {
    renderBilling({ account_id: "acct00000001", balance: "0.0000", lots: [] });
    const guide = await screen.findByTestId("exhausted-guide");
    expect(within(guide).getByText(/积分已用尽或已到期/)).toBeInTheDocument();
    expect(within(guide).getByText(/历史会话仍可完整回看/)).toBeInTheDocument();
    expect(within(guide).getByText(/发送新消息将被拦截/)).toBeInTheDocument();
    expect(within(guide).queryByRole("link")).not.toBeInTheDocument();
    expect(screen.queryByText("获取更多积分")).not.toBeInTheDocument();
  });

  it("存在体验批次时展示体验套餐转化引导文案（转正式说明）", async () => {
    renderBilling({
      account_id: "acct00000001",
      balance: "120.0000",
      lots: [{ lot_id: "lot000000004", source: "trial", remaining: "120.0000", expires_at: null, amount: "120" }],
    });
    const conversion = await screen.findByTestId("trial-conversion");
    expect(within(conversion).getByText(/体验套餐/)).toBeInTheDocument();
    expect(within(conversion).getByText(/转正式/)).toBeInTheDocument();
  });

  it("页面不渲染价格表或精算器；无单购积分/资源包文案", async () => {
    renderBilling({ account_id: "acct00000001", balance: "50.0000", lots: [] });
    expect(await screen.findByText("总余额")).toBeInTheDocument();
    expect(screen.queryByText("价格表")).not.toBeInTheDocument();
    expect(screen.queryByTestId("pricing-calculator")).not.toBeInTheDocument();
    expect(screen.queryByText(/资源包/)).not.toBeInTheDocument();
    expect(screen.getAllByTestId("balance-total")).toHaveLength(1);
  });
});
