// REQ-BILLING-09：模型选择器与「设置 → 模型」页同源展示相对消耗参考摘要；悬浮卡只给模型名、相对消耗参考与「仅供比较，实际按用量计费」，不展开平台价明细；缺失显示「价格未配置」（禁假值）。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelPriceHover, PriceDetail } from "../ModelPriceHover";
import type { AuthCallResult, ModelPriceView, PricingView } from "../../api";
import { formatPlatformPrice, formatReferenceMultiplier, usePricing } from "../../pricing";
import { publicKey } from "../../queries/keys";

const ok = (body: AuthCallResult["body"]): Promise<AuthCallResult> => Promise.resolve({ status: 200, body });

/** 桩数据：模型 A 平台价（含思考模式输出价、阶梯与忙闲时段、相对消耗参考 0.28）、模型 B 零价（真免费）、upcoming 一条。 */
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
        input_uncached_credits_per_mtok: "100",
        cache_read_credits_per_mtok: "10",
        cache_write_credits_per_mtok: "20",
        output_credits_per_mtok: "50",
        thinking_output_credits_per_mtok: "60",
        min_charge_credits: "0",
        reference_multiplier: 0.28,
        tiers: [
          {
            up_to_input_tokens: 1000,
            input_uncached_credits_per_mtok: "80",
            cache_read_credits_per_mtok: "8",
            cache_write_credits_per_mtok: "16",
            output_credits_per_mtok: "40",
            thinking_output_credits_per_mtok: "60",
          },
        ],
        time_bands: [
          {
            band_name: "idle",
            band_start: "00:00",
            band_end: "08:00",
            weekdays: [],
            input_uncached_credits_per_mtok: "50",
            cache_read_credits_per_mtok: "5",
            cache_write_credits_per_mtok: "10",
            output_credits_per_mtok: "25",
            thinking_output_credits_per_mtok: "60",
          },
        ],
      },
      {
        model_id: "model-b",
        provider: "p1",
        rate_version: 3,
        effective_from: "2026-11-01T00:00:00Z",
        effective_to: null,
        input_uncached_credits_per_mtok: "0",
        cache_read_credits_per_mtok: "0",
        cache_write_credits_per_mtok: "0",
        output_credits_per_mtok: "0",
        thinking_output_credits_per_mtok: null,
        min_charge_credits: "0",
        reference_multiplier: 0,
        tiers: [],
        time_bands: [],
      },
    ],
    upcoming: [
      {
        model_id: "model-a",
        rate_version: 4,
        effective_from: "2026-12-01T00:00:00Z",
        old_price: {
          input_uncached_credits_per_mtok: "100",
          cache_read_credits_per_mtok: "10",
          cache_write_credits_per_mtok: "20",
          output_credits_per_mtok: "50",
          thinking_output_credits_per_mtok: "60",
          min_charge_credits: "0",
        },
        new_price: {
          input_uncached_credits_per_mtok: "200",
          cache_read_credits_per_mtok: "20",
          cache_write_credits_per_mtok: "40",
          output_credits_per_mtok: "100",
          thinking_output_credits_per_mtok: "60",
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

describe("相对消耗参考同源同值（REQ-BILLING-09）", () => {
  it("悬浮卡与偏好页摘要一致显示相对消耗参考且无计费形态标记，按键可打开精简卡片", async () => {
    const user = userEvent.setup();
    stubPricing();
    withProviders(
      <div>
        <div data-testid="price-composer"><ModelPriceHover modelId="model-a" modelName="模型 A" /></div>
        <div data-testid="price-preference"><ModelPriceHover modelId="model-a" modelName="模型 A" /></div>
      </div>,
    );
    const hoverValue = (await within(screen.getByTestId("price-composer")).findByTestId("price-hover-model-a")).querySelector(".price-value");
    const columnValue = (await within(screen.getByTestId("price-preference")).findByTestId("price-hover-model-a")).querySelector(".price-value");
    expect(await within(screen.getByTestId("price-composer")).findByText("0.28×")).toBeInTheDocument();
    await waitFor(() => expect(columnValue).toHaveTextContent("0.28×"));
    expect(columnValue?.textContent).toBe(hoverValue?.textContent);
    expect(within(screen.getByTestId("price-composer")).queryByText("含阶梯/分时价")).toBeNull();
    expect(within(screen.getByTestId("price-composer")).queryByText(/积分\/百万 token/)).toBeNull();
    expect(screen.queryByText(/参考结构单价/)).not.toBeInTheDocument();

    const trigger = within(screen.getByTestId("price-composer")).getByRole("button", { name: "查看模型价格详情" });
    expect(trigger).toHaveClass("uw-price-trigger");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    trigger.focus();
    await user.keyboard("{Enter}");
    expect(await screen.findByText("仅供比较，实际按用量计费")).toBeInTheDocument();
    expect(screen.getByText("模型 A")).toBeInTheDocument();
    expect(screen.getByText("相对消耗参考")).toBeInTheDocument();
    expect(screen.queryByText(/积分\/百万 token/)).not.toBeInTheDocument();
    expect(screen.queryByText("阶梯价格")).not.toBeInTheDocument();
    expect(screen.queryByText(/忙闲时段价格/)).not.toBeInTheDocument();
    expect(screen.queryByText(/最低费/)).not.toBeInTheDocument();
  });

  it("模型平台价缺失时显示价格未配置，不填假值", async () => {
    stubPricing();
    withProviders(<div data-testid="price-missing"><ModelPriceHover modelId="model-zz" /></div>);
    expect(await screen.findByText("价格未配置")).toBeInTheDocument();
    withProviders(<PriceDetail modelId="model-zz" />);
    expect((await screen.findAllByText("价格未配置")).length).toBeGreaterThan(0);
  });

  it("悬浮卡只展示模型名、相对消耗参考与比较说明，不展开四维平台价、计费形态与原价/系数", async () => {
    stubPricing();
    withProviders(<PriceDetail modelId="model-a" modelName="模型 A" />);
    expect(await screen.findByText("模型 A")).toBeInTheDocument();
    expect(screen.getByText("0.28×")).toBeInTheDocument();
    expect(screen.getByText("相对消耗参考")).toBeInTheDocument();
    expect(screen.getByText("仅供比较，实际按用量计费")).toBeInTheDocument();
    expect(screen.queryByText(/积分\/百万 token/)).not.toBeInTheDocument();
    expect(screen.queryByText(/积分\/千/)).not.toBeInTheDocument();
    expect(screen.queryByText(/输入（缓存未命中）/)).not.toBeInTheDocument();
    expect(screen.queryByText(/缓存命中/)).not.toBeInTheDocument();
    expect(screen.queryByText(/最低费/)).not.toBeInTheDocument();
    expect(screen.queryByText(/思考模式输出/)).not.toBeInTheDocument();
    expect(screen.queryByText("阶梯价格")).not.toBeInTheDocument();
    expect(screen.queryByText(/忙闲时段价格/)).not.toBeInTheDocument();
    expect(screen.queryByText(/参考结构单价/)).not.toBeInTheDocument();
    expect(screen.queryByText(/供应商原价/)).not.toBeInTheDocument();
    expect(screen.queryByText(/模型系数/)).not.toBeInTheDocument();
  });

  it("相对消耗参考最多两位小数去尾零，极小非零值显示 <0.01×，null 显示价格未配置，有阶梯/分时价也不加轻标记", async () => {
    const base = makePricing().models[0] as ModelPriceView;
    const variant = (modelId: string, extra: Partial<ModelPriceView>): ModelPriceView => ({
      ...base,
      model_id: modelId,
      tiers: [],
      time_bands: [],
      thinking_output_credits_per_mtok: null,
      ...extra,
    });
    stubPricing({
      ...makePricing(),
      models: [
        variant("ref-decimal", { reference_multiplier: 0.2 }),
        variant("ref-string", { reference_multiplier: "0.18" }),
        variant("ref-tiny", { reference_multiplier: 0.002 }),
        variant("ref-null", { reference_multiplier: null }),
        variant("ref-thinking", { reference_multiplier: 0.5, thinking_output_credits_per_mtok: "60" }),
      ],
    });
    withProviders(
      <div>
        <div data-testid="ref-decimal"><ModelPriceHover modelId="ref-decimal" /></div>
        <div data-testid="ref-string"><ModelPriceHover modelId="ref-string" /></div>
        <div data-testid="ref-tiny"><ModelPriceHover modelId="ref-tiny" /></div>
        <div data-testid="ref-null"><ModelPriceHover modelId="ref-null" /></div>
        <div data-testid="ref-thinking"><ModelPriceHover modelId="ref-thinking" /></div>
        <div data-testid="detail-null"><PriceDetail modelId="ref-null" /></div>
      </div>,
    );
    expect(await within(screen.getByTestId("ref-decimal")).findByText("0.2×")).toBeInTheDocument();
    expect(within(screen.getByTestId("ref-decimal")).queryByText("含阶梯/分时价")).toBeNull();
    expect(await within(screen.getByTestId("ref-string")).findByText("0.18×")).toBeInTheDocument();
    expect(await within(screen.getByTestId("ref-tiny")).findByText("<0.01×")).toBeInTheDocument();
    expect(within(screen.getByTestId("ref-tiny")).queryByText("0×")).toBeNull();
    expect(await within(screen.getByTestId("ref-null")).findByText("价格未配置")).toBeInTheDocument();
    expect(within(screen.getByTestId("ref-null")).queryByText(/×/)).toBeNull();
    expect(await within(screen.getByTestId("ref-thinking")).findByText("0.5×")).toBeInTheDocument();
    expect(within(screen.getByTestId("ref-thinking")).queryByText("含阶梯/分时价")).toBeNull();
    expect(await within(screen.getByTestId("detail-null")).findByText("相对消耗参考")).toBeInTheDocument();
    expect(within(screen.getByTestId("detail-null")).getByText("价格未配置")).toBeInTheDocument();
  });

  it("零价属有效平台价（真免费），格式化最多四位小数并省略末尾零", async () => {
    stubPricing();
    withProviders(<div data-testid="price-zero"><ModelPriceHover modelId="model-b" /></div>);
    expect(await screen.findByText("0×")).toBeInTheDocument();
    expect(within(screen.getByTestId("price-zero")).queryByText("含阶梯/分时价")).toBeNull();
    expect(formatPlatformPrice(0.08755)).toBe("0.0876");
    expect(formatPlatformPrice("1.23000")).toBe("1.23");
    expect(formatPlatformPrice(0)).toBe("0");
    expect(formatPlatformPrice(null)).toBeNull();
    expect(formatPlatformPrice(undefined)).toBeNull();
    expect(formatPlatformPrice("invalid")).toBeNull();
    expect(formatReferenceMultiplier(0.28)).toBe("0.28");
    expect(formatReferenceMultiplier(0.2)).toBe("0.2");
    expect(formatReferenceMultiplier("0.1800")).toBe("0.18");
    expect(formatReferenceMultiplier(1)).toBe("1");
    expect(formatReferenceMultiplier(0.002)).toBe("<0.01");
    expect(formatReferenceMultiplier("0.004")).toBe("<0.01");
    expect(formatReferenceMultiplier(0)).toBe("0");
    expect(formatReferenceMultiplier(null)).toBeNull();
    expect(formatReferenceMultiplier(undefined)).toBeNull();
    expect(formatReferenceMultiplier("invalid")).toBeNull();
  });

  it("定价视图查询按公开接口拉取并带缓存", async () => {
    stubPricing();
    const wrapper = ({ children }: { children: React.ReactNode }) => {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      return (
        <QueryClientProvider client={queryClient}>
          <MemoryRouter>{children}</MemoryRouter>
        </QueryClientProvider>
      );
    };
    const { result } = renderHook(() => usePricing(), { wrapper });
    await waitFor(() => expect(result.current.data?.models).toHaveLength(2));
    expect(result.current.data?.models[0]?.input_uncached_credits_per_mtok).toBe("100");
    expect(result.current.data?.models[0]?.reference_multiplier).toBe(0.28);
    expect(publicKey("pricing")).toEqual(["public", "pricing"]);
  });
});
