// T-d03（US-CLI-44 前端半边）：余额/批次卡组件测试——数据源 GET /api/v1/me/balance
// （契约登记 §5.9；经 preload 桥 billing.balance 透传，fetch 桩打在 window.uwork 上）。
// 断言口径：批次卡要素（来源/剩余/到期）、展示层整数积分向上取整、
// 体验批次徽标、用尽/到期后的新发送拦截引导与转化路径文案、历史会话可回看说明。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BillingPage } from "../billing/BillingPage";
import { authStore } from "../../authStore";
import type { AuthCallResult, BalanceView } from "../../api";

const ok = (body: AuthCallResult["body"]): Promise<AuthCallResult> => Promise.resolve({ status: 200, body });

function renderBilling(balance: BalanceView, route = "/billing?tab=usage", loggedIn = true) {
  // T-d01：余额查询登录态启用（游客只浏览套餐）
  authStore.set(loggedIn ? { accountId: "acct00000001", email: "a@b.c" } : null);
  vi.stubGlobal("uwork", {
    billing: {
      balance: () => ok(balance as unknown as AuthCallResult["body"]),
      // T-d05：Billing 页含价格表（usePricing 同源）；空定价即可
      pricing: () => ok({ rate_version: 1, base_model_id: "base", generated_at: "2026-11-01T00:00:00Z", models: [], upcoming: [] }),
      plans: () => Promise.resolve({ status: 200, body: [] as unknown as AuthCallResult["body"] }),
      createOrder: () => ok({}),
      getOrder: () => ok({}),
      subscription: () => Promise.resolve({ status: 404, body: { code: "SUBSCRIPTION_NOT_FOUND" } } as AuthCallResult),
      setAutoRenew: () => ok({}),
      cancelSubscription: () => ok({}),
      ledger: () => ok({ page: 0, size: 20, total: 0, items: [] }),
    },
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
    expect(await screen.findByText("当前余额")).toBeInTheDocument();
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
        {
          lot_id: "lot000000001",
          source: "trial",
          remaining: "999.1000",
          expires_at: "2026-12-23T00:00:00Z",
        },
      ],
    });
    // 数据就绪以批次卡出现为准（余额卡 loading 骨架也渲染同名标题，不能作就绪信号）
    const lotCard = await screen.findByTestId("lot-card-lot000000001");
    // 余额卡整数向上取整（999.1000 → 1000；账本精度不改，仅展示取整）——限定余额卡范围，
    // 批次卡同值不参与断言（两处各自取整展示）
    const balanceCard = screen.getByText("当前余额").closest(".ant-card") as HTMLElement;
    expect(within(balanceCard).getByText("1000")).toBeInTheDocument();
    // 批次卡：体验来源徽标 + 剩余（同样向上取整）
    expect(within(lotCard).getByText("体验套餐")).toBeInTheDocument();
    expect(within(lotCard).getByText(/剩余 1000 积分/)).toBeInTheDocument();
    // 到期日期展示（UTC ISO → 本地日期 YYYY-MM-DD）
    expect(within(lotCard).getByText(/2026-12-\d{2}/)).toBeInTheDocument();
  });

  it("批次临近到期展示提醒（按每批 expires_at，7 天内）", async () => {
    const soon = new Date(Date.now() + 3 * 24 * 3600 * 1000).toISOString();
    renderBalanceWithLot(soon);
    function renderBalanceWithLot(expiresAt: string) {
      renderBilling({
        account_id: "acct000000001",
        balance: "50.0000",
        lots: [
          { lot_id: "lot000000002", source: "first", remaining: "50.0000", expires_at: expiresAt },
        ],
      });
    }
    const lotCard = await screen.findByTestId("lot-card-lot000000002");
    expect(within(lotCard).getByText(/3 天后到期/)).toBeInTheDocument();
  });

  it("无期限批次不展示到期行（不编造到期值）", async () => {
    renderBilling({
      account_id: "acct000000001",
      balance: "50.0000",
      lots: [{ lot_id: "lot000000003", source: "first", remaining: "50.0000", expires_at: null }],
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
    // 转化路径明确：购买正式套餐入口
    expect(within(guide).getByRole("link", { name: /购买正式套餐/ })).toBeInTheDocument();
  });

  it("存在体验批次时展示体验套餐转化引导文案（转正式说明）", async () => {
    renderBilling({
      account_id: "acct00000001",
      balance: "120.0000",
      lots: [
        { lot_id: "lot000000004", source: "trial", remaining: "120.0000", expires_at: null },
      ],
    });
    const conversion = await screen.findByTestId("trial-conversion");
    expect(within(conversion).getByText(/体验套餐/)).toBeInTheDocument();
    expect(within(conversion).getByText(/转正式/)).toBeInTheDocument();
  });

  it("套餐页只保留我的套餐与套餐，不渲染价格表、精算器或空表头", async () => {
    renderBilling({ account_id: "acct00000001", balance: "50.0000", lots: [] }, "/billing?tab=plans");
    expect(await screen.findByText("我的套餐")).toBeInTheDocument();
    expect(screen.getAllByText("套餐").length).toBeGreaterThan(0);
    expect(screen.queryByText("价格表")).not.toBeInTheDocument();
    expect(screen.queryByTestId("pricing-calculator")).not.toBeInTheDocument();
    expect(screen.queryAllByRole("columnheader")).toHaveLength(0);
  });

  it("游客提示只引导登录查看余额、积分记录与订阅", async () => {
    renderBilling({ account_id: "acct00000001", balance: "50.0000", lots: [] }, "/billing?tab=plans", false);
    expect(await screen.findByText("登录后查看用量")).toBeInTheDocument();
    expect(screen.getByText("登录后可查看余额、积分记录与订阅。")).toBeInTheDocument();
    expect(screen.queryByText(/套餐与价格可公开浏览/)).not.toBeInTheDocument();
  });
});
