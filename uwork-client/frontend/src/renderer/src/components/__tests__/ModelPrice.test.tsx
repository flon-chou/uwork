// US-CLI-45：模型选择器与偏好页同源展示参考结构单价，悬浮详情保留四维单价与分时规则。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelPriceHover, PriceDetail } from "../ModelPriceHover";
import type { AuthCallResult, PricingView } from "../../api";
import { formatReferencePrice } from "../../pricing";
import { publicKey } from "../../queries/keys";

const ok = (body: AuthCallResult["body"]): Promise<AuthCallResult> => Promise.resolve({ status: 200, body });

/** 桩数据：模型 A 参考价 0.0875（带分时规则）、模型 B 零价（无规则）、upcoming 一条。 */
function makePricing(): PricingView {
  return {
    rate_version: 3,
    generated_at: "2026-11-01T00:00:00Z",
    models: [
      {
        model_id: "model-a",
        provider: "p1",
        rate_version: 3,
        effective_from: "2026-11-01T00:00:00Z",
        effective_to: null,
        input_credits_per_ktok: "0.1",
        output_credits_per_ktok: "0.05",
        cache_read_credits_per_ktok: "0.01",
        cache_write_credits_per_ktok: "0.02",
        min_charge_credits: "0",
        cache_in_prompt_tokens: true,
        reference_price_credits_per_ktok: 0.0875,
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
        input_credits_per_ktok: "0",
        output_credits_per_ktok: "0",
        cache_read_credits_per_ktok: "0",
        cache_write_credits_per_ktok: "0",
        min_charge_credits: "0",
        cache_in_prompt_tokens: false,
        reference_price_credits_per_ktok: 0,
        time_bands: [],
      },
    ],
    upcoming: [
      {
        model_id: "model-a",
        rate_version: 4,
        effective_from: "2026-12-01T00:00:00Z",
        old_price: {
          input_credits_per_ktok: "0.1",
          output_credits_per_ktok: "0.05",
          cache_read_credits_per_ktok: "0.01",
          cache_write_credits_per_ktok: "0.02",
          min_charge_credits: "0",
        },
        new_price: {
          input_credits_per_ktok: "0.2",
          output_credits_per_ktok: "0.1",
          cache_read_credits_per_ktok: "0.02",
          cache_write_credits_per_ktok: "0.04",
          min_charge_credits: "0",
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

describe("参考价同源同值（US-CLI-45）", () => {
  it("悬浮卡与偏好页参考价一致，键盘聚焦可打开参考结构单价详情", async () => {
    const user = userEvent.setup();
    stubPricing();
    withProviders(
      <div>
        <div data-testid="price-composer"><ModelPriceHover modelId="model-a" /></div>
        <div data-testid="price-preference"><ModelPriceHover modelId="model-a" /></div>
      </div>,
    );
    const hoverValue = within(screen.getByTestId("price-composer")).getByTestId("price-hover-model-a").querySelector(".price-value");
    const columnValue = within(screen.getByTestId("price-preference")).getByTestId("price-hover-model-a").querySelector(".price-value");
    expect(await within(screen.getByTestId("price-composer")).findByText("0.0875")).toBeInTheDocument();
    await waitFor(() => expect(columnValue).toHaveTextContent("0.0875"));
    expect(columnValue?.textContent).toBe(hoverValue?.textContent);

    const trigger = within(screen.getByTestId("price-composer")).getByTestId("price-hover-model-a");
    expect(trigger).toHaveAttribute("tabindex", "0");
    await user.tab();
    expect(trigger).toHaveFocus();
    expect(await screen.findByText(/参考结构单价/)).toBeInTheDocument();
  });

  it("进入页面时重新校验定价并刷新缓存参考价", async () => {
    const cached = makePricing();
    cached.models[0]!.reference_price_credits_per_ktok = 0.25;
    const pricing = vi.fn(() => ok(makePricing() as unknown as AuthCallResult["body"]));
    vi.stubGlobal("uwork", { billing: { pricing } });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(publicKey("pricing"), cached);
    render(
      <QueryClientProvider client={queryClient}>
        <ModelPriceHover modelId="model-a" />
      </QueryClientProvider>,
    );

    expect(screen.getByText("0.25")).toBeInTheDocument();
    expect(await screen.findByText("0.0875")).toBeInTheDocument();
    expect(pricing).toHaveBeenCalledTimes(1);
  });

  it("参考价详情展示四维单价；分时折叠默认收起，展开后显示；无规则模型不显示时段条目", async () => {
    const user = userEvent.setup();
    stubPricing();
    withProviders(
      <div>
        <PriceDetail modelId="model-a" />
        <PriceDetail modelId="model-b" />
      </div>,
    );
    expect(await screen.findAllByText("输入 0.1 / 输出 0.05")).not.toHaveLength(0);
    expect(screen.getAllByText("缓存读 0.01 / 缓存写 0.02")).not.toHaveLength(0);
    expect(screen.getAllByText(/参考结构单价/)).not.toHaveLength(0);
    expect(screen.queryByText(/00:00/)).not.toBeInTheDocument();

    const panels = screen.getAllByText("分时价格");
    await user.click(panels[0]);
    expect(await screen.findByText(/00:00–08:00/)).toBeInTheDocument();
    expect(panels.length).toBe(1);
  });

  it("定价模型缺失时显示价格未配置", async () => {
    stubPricing({ rate_version: 1, generated_at: "2026-11-01T00:00:00Z", models: [] });
    withProviders(
      <div data-testid="price-composer"><ModelPriceHover modelId="model-zz" /></div>,
    );
    expect(await screen.findByText("价格未配置")).toBeInTheDocument();
  });

  it("模型参考价为空时详情显示价格未配置", async () => {
    const pricing = makePricing();
    pricing.models[0]!.reference_price_credits_per_ktok = null;
    stubPricing(pricing);
    withProviders(<PriceDetail modelId="model-a" />);
    expect(await screen.findByText("价格未配置")).toBeInTheDocument();
  });

  it("参考价格式化最多四位小数、省略末尾零并保留零价", () => {
    expect(formatReferencePrice(0.0875)).toBe("0.0875");
    expect(formatReferencePrice("1.23000")).toBe("1.23");
    expect(formatReferencePrice(1.23456)).toBe("1.2346");
    expect(formatReferencePrice(0)).toBe("0");
    expect(formatReferencePrice(null)).toBe("价格未配置");
    expect(formatReferencePrice(undefined)).toBe("价格未配置");
    expect(formatReferencePrice("invalid")).toBe("价格未配置");
  });
});
