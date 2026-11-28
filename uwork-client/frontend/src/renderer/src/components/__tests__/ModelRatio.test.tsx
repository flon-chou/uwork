// T-d05（US-CLI-45 倍率与分时价展示）：模型选择器悬浮卡与偏好页列同源同值。
// 数据源 GET /api/v1/pricing（公开只读），套餐页不再承担价格表与精算器。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelRatioHover, RatioDetail } from "../ModelRatioHover";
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

describe("倍率同源同值（T-d05）", () => {
  it("悬浮卡与偏好页列倍率文本一致（同一 pricing 数据）", async () => {
    stubPricing();
    withProviders(
      <div>
        <div data-testid="ratio-composer"><ModelRatioHover modelId="model-a" /></div>
        <div data-testid="ratio-preference"><ModelRatioHover modelId="model-a" /></div>
      </div>,
    );
    const hoverValue = within(screen.getByTestId("ratio-composer")).getByTestId("ratio-hover-model-a").querySelector(".ratio-value");
    const columnValue = within(screen.getByTestId("ratio-preference")).getByTestId("ratio-hover-model-a").querySelector(".ratio-value");
    await waitFor(() => expect(hoverValue).toHaveTextContent("6.9×"));
    expect(columnValue).toHaveTextContent("6.9×");
    expect(columnValue?.textContent).toBe(hoverValue?.textContent);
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
      </div>,
    );
    expect(await within(screen.getByTestId("ratio-composer")).findByText("定价暂不可用")).toBeInTheDocument();
    expect(within(screen.getByTestId("ratio-preference")).getByText("定价暂不可用")).toBeInTheDocument();
  });

  it("倍率格式化：6.9 → 6.9×；1 → 1.0×；缺失值明确不可用", () => {
    expect(formatRatio(6.9)).toBe("6.9×");
    expect(formatRatio(1)).toBe("1.0×");
    expect(formatRatio(null)).toBe("定价暂不可用");
  });
});
