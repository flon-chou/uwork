import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authStore } from "../../authStore";
import { useByokProviders, useCustomModels } from "../customModels";

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

describe("自定义模型查询边界", () => {
  beforeEach(() => authStore.set({ accountId: "account-a", email: "a@example.com" }));
  afterEach(() => {
    authStore.set(null);
    vi.unstubAllGlobals();
  });

  it("内核目录不可达时返回明确错误而非 undefined", async () => {
    vi.stubGlobal("uwork", {
      customModels: { list: vi.fn(async () => ({ status: 404, body: { detail: "not found" } })) },
    });
    const { result } = renderHook(() => useCustomModels(), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error?.message).toBe("自定义模型目录暂不可达");
  });

  it("目录响应缺少列表字段时返回明确错误", async () => {
    vi.stubGlobal("uwork", {
      customModels: { list: vi.fn(async () => ({ status: 200, body: {} })) },
    });
    const { result } = renderHook(() => useCustomModels(), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error?.message).toBe("自定义模型目录暂不可达");
  });

  it("供应商预设不可达时自动重试，耗尽后返回明确错误", async () => {
    const providers = vi.fn(async () => ({ status: 404, body: { detail: "not found" } }));
    vi.stubGlobal("uwork", {
      customModels: { providers },
    });
    const { result } = renderHook(() => useByokProviders(), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isError).toBe(true), { timeout: 5000 });
    expect(providers).toHaveBeenCalledTimes(3);
    expect(result.current.error?.message).toBe("供应商预设读取失败");
  });

  it("正常响应返回账号级列表数据", async () => {
    vi.stubGlobal("uwork", {
      customModels: {
        list: vi.fn(async () => ({ status: 200, body: { custom_models: [] } })),
        providers: vi.fn(async () => ({ status: 200, body: { providers: [] } })),
      },
    });
    const custom = renderHook(() => useCustomModels(), { wrapper: wrapper() });
    const providers = renderHook(() => useByokProviders(), { wrapper: wrapper() });
    await waitFor(() => expect(custom.result.current.data).toEqual([]));
    await waitFor(() => expect(providers.result.current.data).toEqual([]));
  });
});
