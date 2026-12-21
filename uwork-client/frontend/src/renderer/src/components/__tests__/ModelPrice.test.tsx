// REQ-BILLING-09：模型选择器与偏好页同源展示平台价；只显示平台价，缺失显示「价格未配置」（禁假值）。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelPriceHover, PriceDetail } from "../ModelPriceHover";
import type { AuthCallResult, PricingView } from "../../api";
import { formatPlatformPrice, usePricing } from "../../pricing";
import { publicKey } from "../../queries/keys";

const ok = (body: AuthCallResult["body"]): Promise<AuthCallResult> => Promise.resolve({ status: 200, body });

/** 桩数据：模型 A 平台价（含思考模式输出价、阶梯与忙闲时段）、模型 B 零价（真免费）、upcoming 一条。 */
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
        input_uncached_credits_per_ktok: "0.1",
        cache_read_credits_per_ktok: "0.01",
        cache_write_credits_per_ktok: "0.02",
        output_credits_per_ktok: "0.05",
        thinking_output_credits_per_ktok: "0.06",
        min_charge_credits: "0",
        tiers: [
          {
            up_to_input_tokens: 1000,
            input_uncached_credits_per_ktok: "0.08",
            cache_read_credits_per_ktok: "0.008",
            cache_write_credits_per_ktok: "0.016",
            output_credits_per_ktok: "0.04",
            thinking_output_credits_per_ktok: "0.06",
          },
        ],
        time_bands: [
          {
            band_name: "idle",
            band_start: "00:00",
            band_end: "08:00",
            weekdays: [],
            input_uncached_credits_per_ktok: "0.05",
            cache_read_credits_per_ktok: "0.005",
            cache_write_credits_per_ktok: "0.01",
            output_credits_per_ktok: "0.025",
            thinking_output_credits_per_ktok: "0.06",
          },
        ],
      },
      {
        model_id: "model-b",
        provider: "p1",
        rate_version: 3,
        effective_from: "2026-11-01T00:00:00Z",
        effective_to: null,
        input_uncached_credits_per_ktok: "0",
        cache_read_credits_per_ktok: "0",
        cache_write_credits_per_ktok: "0",
        output_credits_per_ktok: "0",
        thinking_output_credits_per_ktok: null,
        min_charge_credits: "0",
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
          input_uncached_credits_per_ktok: "0.1",
          cache_read_credits_per_ktok: "0.01",
          cache_write_credits_per_ktok: "0.02",
          output_credits_per_ktok: "0.05",
          thinking_output_credits_per_ktok: "0.06",
          min_charge_credits: "0",
        },
        new_price: {
          input_uncached_credits_per_ktok: "0.2",
          cache_read_credits_per_ktok: "0.02",
          cache_write_credits_per_ktok: "0.04",
          output_credits_per_ktok: "0.1",
          thinking_output_credits_per_ktok: "0.06",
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

describe("平台价同源同值（REQ-BILLING-09）", () => {
  it("悬浮卡与偏好页平台价一致，语义按钮可通过键盘打开详情", async () => {
    const user = userEvent.setup();
    stubPricing();
    withProviders(
      <div>
        <div data-testid="price-composer"><ModelPriceHover modelId="model-a" /></div>
        <div data-testid="price-preference"><ModelPriceHover modelId="model-a" /></div>
      </div>,
    );
    const hoverValue = (await within(screen.getByTestId("price-composer")).findByTestId("price-hover-model-a")).querySelector(".price-value");
    const columnValue = (await within(screen.getByTestId("price-preference")).findByTestId("price-hover-model-a")).querySelector(".price-value");
    expect(await within(screen.getByTestId("price-composer")).findByText("输入 0.1 / 输出 0.05 积分/千 token")).toBeInTheDocument();
    await waitFor(() => expect(columnValue).toHaveTextContent("输入 0.1 / 输出 0.05 积分/千 token"));
    expect(columnValue?.textContent).toBe(hoverValue?.textContent);
    expect(screen.queryByText(/参考结构单价/)).not.toBeInTheDocument();

    const trigger = within(screen.getByTestId("price-composer")).getByRole("button", { name: "查看模型价格详情" });
    expect(trigger).toHaveClass("uw-price-trigger");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    await user.click(trigger);
    expect(await screen.findByText(/输入（缓存未命中） 0.1 \/ 输出 0.05/)).toBeInTheDocument();
  });

  it("模型平台价缺失时显示价格未配置，不填假值", async () => {
    stubPricing();
    withProviders(<div data-testid="price-missing"><ModelPriceHover modelId="model-zz" /></div>);
    expect(await screen.findByText("价格未配置")).toBeInTheDocument();
    withProviders(<PriceDetail modelId="model-zz" />);
    expect((await screen.findAllByText("价格未配置")).length).toBeGreaterThan(0);
  });

  it("平台价详情展示四维平台价、思考模式输出价、阶梯与忙闲时段价格，不显示原价/系数", async () => {
    stubPricing();
    const user = userEvent.setup();
    withProviders(<PriceDetail modelId="model-a" />);
    expect(await screen.findByText(/平台价/)).toBeInTheDocument();
    expect(screen.getByText(/缓存命中 0.01 \/ 缓存写入 0.02/)).toBeInTheDocument();
    expect(screen.getByText(/思考模式输出 0.06/)).toBeInTheDocument();
    expect(screen.queryByText(/参考结构单价/)).not.toBeInTheDocument();
    expect(screen.queryByText(/供应商原价/)).not.toBeInTheDocument();
    expect(screen.queryByText(/模型系数/)).not.toBeInTheDocument();

    await user.click(screen.getByText("阶梯价格"));
    expect(await screen.findByText(/输入长度上限 1000 tokens：输入 0.08 \/ 输出 0.04/)).toBeInTheDocument();
    await user.click(screen.getByText("忙闲时段价格（北京时间 UTC+8）"));
    expect(await screen.findByText(/idle 00:00–08:00 每日：输入 0.05 \/ 输出 0.025/)).toBeInTheDocument();
  });

  it("零价属有效平台价（真免费），格式化最多四位小数并省略末尾零", async () => {
    stubPricing();
    withProviders(<div data-testid="price-zero"><ModelPriceHover modelId="model-b" /></div>);
    expect(await screen.findByText("输入 0 / 输出 0 积分/千 token")).toBeInTheDocument();
    expect(formatPlatformPrice(0.08755)).toBe("0.0876");
    expect(formatPlatformPrice("1.23000")).toBe("1.23");
    expect(formatPlatformPrice(0)).toBe("0");
    expect(formatPlatformPrice(null)).toBeNull();
    expect(formatPlatformPrice(undefined)).toBeNull();
    expect(formatPlatformPrice("invalid")).toBeNull();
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
    expect(result.current.data?.models[0]?.input_uncached_credits_per_ktok).toBe("0.1");
    expect(publicKey("pricing")).toEqual(["public", "pricing"]);
  });
});
