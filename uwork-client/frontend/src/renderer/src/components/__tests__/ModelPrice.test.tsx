// US-CLI-45：模型选择器与偏好页同源展示参考结构单价，悬浮详情保留四维单价与分时规则。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelPriceHover, PriceDetail } from "../ModelPriceHover";
import type { AuthCallResult, PricingView } from "../../api";
import { formatReferencePrice, usePricing } from "../../pricing";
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
  it("悬浮卡与偏好页参考价一致，语义按钮可通过键盘打开详情", async () => {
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
    expect(await within(screen.getByTestId("price-composer")).findByText("0.0875")).toBeInTheDocument();
    await waitFor(() => expect(columnValue).toHaveTextContent("0.0875"));
    expect(columnValue?.textContent).toBe(hoverValue?.textContent);

    const trigger = within(screen.getByTestId("price-composer")).getByRole("button", { name: "查看模型价格详情" });
    expect(trigger).toHaveClass("uw-price-trigger");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    const contentId = trigger.getAttribute("aria-controls");
    expect(contentId).toBeTruthy();
    await user.tab();
    expect(trigger).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById(contentId!)).toBeInTheDocument();
    expect((await screen.findByText(/参考结构单价/)).closest(".uw-price-detail")).not.toBeNull();
  });

  it("鼠标悬浮与点击均可打开价格详情", async () => {
    const user = userEvent.setup();
    stubPricing();
    withProviders(<ModelPriceHover modelId="model-a" />);
    const trigger = await screen.findByRole("button", { name: "查看模型价格详情" });
    await user.hover(trigger);
    expect(await screen.findByText(/参考结构单价/)).toBeInTheDocument();
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    await user.unhover(trigger);
    await waitFor(() => expect(trigger).toHaveAttribute("aria-expanded", "false"));
    await user.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(await screen.findByText(/参考结构单价/)).toBeInTheDocument();
  });

  it("键盘可进入默认收起的分时 Collapse，Escape 关闭详情并返还焦点", async () => {
    const user = userEvent.setup();
    stubPricing();
    withProviders(
      <>
        <ModelPriceHover modelId="model-a" />
        <button type="button">后续控件</button>
      </>,
    );
    const trigger = await screen.findByRole("button", { name: "查看模型价格详情" });
    await user.click(trigger);
    const collapseTrigger = await screen.findByRole("button", { name: "分时价格" });
    expect(collapseTrigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText(/00:00–08:00/)).not.toBeInTheDocument();

    await user.tab();
    expect(collapseTrigger).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(await screen.findByText(/00:00–08:00/)).toBeInTheDocument();
    expect(collapseTrigger).toHaveAttribute("aria-expanded", "true");
    await user.keyboard("{Escape}");
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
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

  it("定价临时失败时保留最近有效值，重试成功后更新", async () => {
    const cached = makePricing();
    cached.models[0]!.reference_price_credits_per_ktok = 0.25;
    let resolveRetry!: (result: AuthCallResult) => void;
    const retryResponse = new Promise<AuthCallResult>((resolve) => { resolveRetry = resolve; });
    const pricing = vi.fn<() => Promise<AuthCallResult>>()
      .mockResolvedValueOnce({ status: 503, body: { code: "PRICING_UNAVAILABLE" } })
      .mockImplementationOnce(() => retryResponse);
    vi.stubGlobal("uwork", { billing: { pricing } });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, retryDelay: 0 } },
    });
    queryClient.setQueryData(publicKey("pricing"), cached);
    const { result } = renderHook(() => usePricing(), {
      wrapper: ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
    });

    expect(result.current.data).toEqual(cached);
    await waitFor(() => expect(pricing).toHaveBeenCalledTimes(2));
    expect(result.current.data).toEqual(cached);
    expect(result.current.isError).toBe(false);
    await act(async () => {
      resolveRetry(await ok(makePricing() as unknown as AuthCallResult["body"]));
      await retryResponse;
    });
    await waitFor(() => expect(result.current.data?.models[0]?.reference_price_credits_per_ktok).toBe(0.0875));
    expect(result.current.isSuccess).toBe(true);
  });

  it("首次加载显示加载状态且不误报价格未配置", () => {
    const pricing = vi.fn<() => Promise<AuthCallResult>>(() => new Promise(() => {}));
    vi.stubGlobal("uwork", { billing: { pricing } });
    withProviders(<ModelPriceHover modelId="model-a" />);

    expect(screen.getByRole("status")).toHaveTextContent("价格加载中");
    expect(screen.queryByText("价格未配置")).not.toBeInTheDocument();
  });

  it("首次失败自动重试一次后显示原因并允许手动重试", async () => {
    const user = userEvent.setup();
    const pricing = vi.fn<() => Promise<AuthCallResult>>()
      .mockRejectedValueOnce(new Error("network down"))
      .mockRejectedValueOnce(new Error("network down"))
      .mockImplementationOnce(() => ok(makePricing() as unknown as AuthCallResult["body"]));
    vi.stubGlobal("uwork", { billing: { pricing } });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, retryDelay: 0 } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <ModelPriceHover modelId="model-a" />
      </QueryClientProvider>,
    );

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("价格加载失败");
    expect(alert).toHaveTextContent("网络或服务暂不可用，请稍后重试。");
    expect(pricing).toHaveBeenCalledTimes(2);
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("0.0875")).toBeInTheDocument();
    expect(pricing).toHaveBeenCalledTimes(3);
  });

  it("后台刷新最终失败时保留缓存并提示当前为最近有效值", async () => {
    const cached = makePricing();
    cached.models[0]!.reference_price_credits_per_ktok = 0.25;
    const pricing = vi.fn<() => Promise<AuthCallResult>>()
      .mockRejectedValue(new Error("network down"));
    vi.stubGlobal("uwork", { billing: { pricing } });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, retryDelay: 0 } },
    });
    queryClient.setQueryData(publicKey("pricing"), cached);
    render(
      <QueryClientProvider client={queryClient}>
        <ModelPriceHover modelId="model-a" />
      </QueryClientProvider>,
    );

    expect(screen.getByText("0.25")).toBeInTheDocument();
    await waitFor(() => expect(pricing).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/当前为最近有效值/)).toBeInTheDocument();
    expect(screen.getByText("0.25")).toBeInTheDocument();
    expect(screen.queryByText("价格未配置")).not.toBeInTheDocument();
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
    expect(screen.getAllByText(
      "参考价按固定3:1结构，仅作比较；实际消耗受缓存、思考token、上下文与分时规则影响",
    )).not.toHaveLength(0);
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
