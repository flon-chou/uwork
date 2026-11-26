// T-d05（US-CLI-45 倍率与分时价展示）：三处（模型选择器悬浮卡 / 偏好页列 / Billing 价格表）
// 同源同值断言——数据源 GET /api/v1/pricing（公开只读含 upcoming，§5.7），
// 同一份 pricing 数据经同一 React Query 缓存渲染，倍率值三处必须一致。
// 覆盖：四维单价展开、分时折叠默认收起、无规则不显示时段条目、数据缺失「未知」禁假值、
// upcoming 公告条、精算器按四维单价估算。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelRatioHover, RatioDetail } from "../ModelRatioHover";
import { PricingTable } from "../PricingTable";
import { PricingCalculator } from "../PricingCalculator";
import { BillingPage } from "../../pages/billing/BillingPage";
import type { AuthCallResult, PricingView } from "../../api";
import { formatRatio } from "../../pricing";

const ok = (body: AuthCallResult["body"]): Promise<AuthCallResult> => Promise.resolve({ status: 200, body });

/** 桩数据：模型 A 倍率 6.9（带分时规则）、模型 B 倍率 1.0（无规则）、upcoming 一条。 */
function makePricing(): PricingView {
  return {
    rate_version: 3,
    base_model_id: "model-base",
    generated_at: "2026-11-01T00:00:00Z",
    models: [
      {
        model_id: "model-a",
        provider: "p1",
        rate_version: 3,
        effective_from: "2026-11-01T00:00:00Z",
        effective_to: null,
        input_credits_per_ktok: "2.1",
        output_credits_per_ktok: "8.4",
        cache_read_credits_per_ktok: "0.21",
        cache_write_credits_per_ktok: "0.42",
        min_charge_credits: "0.1",
        cache_in_prompt_tokens: true,
        ratio: 6.9,
        time_bands: [
          {
            id: "band-1",
            band_start: "00:00",
            band_end: "08:00",
            weekdays: [0, 1, 2, 3, 4, 5, 6],
            pricing_mode: "multiplier",
            multiplier: 0.5,
            input_credits_per_ktok: null,
            output_credits_per_ktok: null,
            cache_read_credits_per_ktok: null,
            cache_write_credits_per_ktok: null,
            rate_version: 3,
            effective_from: "2026-11-01T00:00:00Z",
            effective_to: null,
          },
        ],
      },
      {
        model_id: "model-b",
        provider: "p1",
        rate_version: 3,
        effective_from: "2026-11-01T00:00:00Z",
        effective_to: null,
        input_credits_per_ktok: "0.21",
        output_credits_per_ktok: "0.84",
        cache_read_credits_per_ktok: "0.021",
        cache_write_credits_per_ktok: "0.042",
        min_charge_credits: "0.05",
        cache_in_prompt_tokens: false,
        ratio: 1.0,
        time_bands: [],
      },
    ],
    upcoming: [
      {
        model_id: "model-a",
        rate_version: 4,
        effective_from: "2026-12-01T00:00:00Z",
        old_price: {
          input_credits_per_ktok: "2.1",
          output_credits_per_ktok: "8.4",
          cache_read_credits_per_ktok: "0.21",
          cache_write_credits_per_ktok: "0.42",
          min_charge_credits: "0.1",
        },
        new_price: {
          input_credits_per_ktok: "2.5",
          output_credits_per_ktok: "9.0",
          cache_read_credits_per_ktok: "0.25",
          cache_write_credits_per_ktok: "0.5",
          min_charge_credits: "0.1",
        },
      },
    ],
  };
}

function stubPricing(pricing: PricingView = makePricing(), balanceBody?: AuthCallResult["body"]) {
  vi.stubGlobal("uwork", {
    billing: {
      pricing: () => ok(pricing as unknown as AuthCallResult["body"]),
      plans: () => Promise.resolve({ status: 200, body: [] as unknown as AuthCallResult["body"] }),
      createOrder: () => ok({}),
      getOrder: () => ok({}),
      subscription: () => Promise.resolve({ status: 404, body: { code: "SUBSCRIPTION_NOT_FOUND" } }),
      setAutoRenew: () => ok({}),
      cancelSubscription: () => ok({}),
      ledger: () => ok({ page: 0, size: 20, total: 0, items: [] }),
      balance: () =>
        ok(balanceBody ?? { account_id: "a", balance: "1.0000", lots: [] }),
    },
  });
}

function withProviders(ui: React.ReactElement, route = "/") {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[route]}>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("倍率三处同源同值（T-d05）", () => {
  it("悬浮卡、偏好页列、价格表三处倍率文本一致（同一 pricing 数据）", async () => {
    stubPricing();
    withProviders(
      <div>
        <div data-testid="ratio-composer"><ModelRatioHover modelId="model-a" /></div>
        <div data-testid="ratio-preference"><ModelRatioHover modelId="model-a" /></div>
        <PricingTable />
      </div>,
    );
    // 等价格表数据行出现（三处都已渲染完成）
    const row = await screen.findByTestId("price-row-model-a");
    const hoverValue = within(screen.getByTestId("ratio-composer")).getByTestId("ratio-hover-model-a").querySelector(".ratio-value");
    const columnValue = within(screen.getByTestId("ratio-preference")).getByTestId("ratio-hover-model-a").querySelector(".ratio-value");
    const tableValue = row.querySelector(".ratio-value");
    expect(hoverValue?.textContent).toBe("6.9×");
    expect(columnValue?.textContent).toBe("6.9×");
    expect(tableValue?.textContent).toBe("6.9×");
    // 三处值完全一致
    expect(columnValue?.textContent).toBe(hoverValue?.textContent);
    expect(tableValue?.textContent).toBe(hoverValue?.textContent);
  });

  it("倍率详情展开四维单价；分时折叠默认收起，展开后显示；无规则模型不显示时段条目", async () => {
    const user = userEvent.setup();
    stubPricing();
    withProviders(
      <div>
        <RatioDetail modelId="model-a" />
        <RatioDetail modelId="model-b" />
      </div>,
    );
    // 四维单价直接展示（findBy 等待 pricing 数据就绪；一行合并文本断言）
    expect(await screen.findAllByText("输入 2.1 / 输出 8.4")).not.toHaveLength(0);
    expect(screen.getAllByText("缓存读 0.21 / 缓存写 0.42")).not.toHaveLength(0);
    // 分时折叠默认收起：时段规则文案不可见
    expect(screen.queryByText(/00:00/)).not.toBeInTheDocument();
    // 展开模型 A 的分时面板
    const panels = screen.getAllByText("分时价格");
    await user.click(panels[0]);
    expect(await screen.findByText(/00:00–08:00/)).toBeInTheDocument();
    // 模型 B（无规则）不渲染分时折叠面板
    expect(panels.length).toBe(1);
  });

  it("数据缺失显示「未知」，禁止假值（pricing 无该模型 / ratio 为 null）", async () => {
    stubPricing();
    withProviders(
      <div>
        <div data-testid="ratio-composer"><ModelRatioHover modelId="model-zz" /></div>
        <div data-testid="ratio-preference"><ModelRatioHover modelId="model-zz" /></div>
        <PricingTable />
      </div>,
    );
    expect(await within(screen.getByTestId("ratio-composer")).findByText("定价暂不可用")).toBeInTheDocument();
    expect(within(screen.getByTestId("ratio-preference")).getByText("定价暂不可用")).toBeInTheDocument();
  });

  it("价格表展示 upcoming 公告条（新旧四维价对照）", async () => {
    stubPricing();
    withProviders(<PricingTable />);
    const announce = await screen.findByTestId("pricing-announce");
    expect(within(announce).getByText(/2026-12-01/)).toBeInTheDocument();
    expect(within(announce).getByText(/2.1/)).toBeInTheDocument();
    expect(within(announce).getByText(/2.5/)).toBeInTheDocument();
  });

  it("无 upcoming 时价格表无公告条", async () => {
    const noUpcoming = makePricing();
    noUpcoming.upcoming = [];
    stubPricing(noUpcoming);
    withProviders(<PricingTable />);
    await screen.findByTestId("price-row-model-a");
    expect(screen.queryByTestId("pricing-announce")).not.toBeInTheDocument();
  });

  it("线上缺省形态（响应无 upcoming 字段，Q-8）时公告条不渲染且不崩", async () => {
    const bare = makePricing();
    delete (bare as Partial<PricingView>).upcoming;
    stubPricing(bare);
    withProviders(<PricingTable />);
    await screen.findByTestId("price-row-model-a");
    expect(screen.queryByTestId("pricing-announce")).not.toBeInTheDocument();
  });

  it("精算器按四维单价估算积分（输入/输出/缓存读/缓存写）", async () => {
    const user = userEvent.setup();
    render(<PricingCalculator models={makePricing().models} />);
    // 选择模型 A（默认第一个），输入四维 token 数
    await user.type(screen.getByLabelText("输入 token"), "1000");
    await user.type(screen.getByLabelText("输出 token"), "1000");
    await user.type(screen.getByLabelText("缓存读 token"), "1000");
    await user.type(screen.getByLabelText("缓存写 token"), "1000");
    // 2.1 + 8.4 + 0.21 + 0.42 = 11.13 → 展示层向上取整 12
    expect(await screen.findByTestId("calc-result")).toHaveTextContent("12");
  });

  it("Billing 页含价格表与精算器入口", async () => {
    stubPricing();
    withProviders(<BillingPage />, "/billing?tab=plans");
    expect(await screen.findByTestId("price-row-model-a")).toBeInTheDocument();
    expect(screen.getByTestId("pricing-calculator")).toBeInTheDocument();
  });

  it("倍率格式化：6.9 → 6.9×；1 → 1.0×；缺失值明确不可用", () => {
    expect(formatRatio(6.9)).toBe("6.9×");
    expect(formatRatio(1)).toBe("1.0×");
    expect(formatRatio(null)).toBe("定价暂不可用");
  });
});
