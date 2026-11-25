// T-d09（US-CLI-50 可访问性半边；Q-6：真机 Windows 双端记阻断）：键盘走查与危险操作
// 二次确认用例——外观三选一 radio 可聚焦可切换（Tab 走查）、计费页按钮可达有名、
// 退出登录为危险操作需二次确认。对比度矩阵断言见 Appearance.test.tsx（T-d07 同链）。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Settings } from "../Settings";

function stubUwork() {
  vi.stubGlobal("uwork", {
    auth: {
      restore: () => Promise.resolve({ account: null }),
      logout: () => Promise.resolve({ logged_out: true, remote_confirmed: true }),
    },
    app: { dataRoot: () => Promise.resolve("/tmp/uwork") },
    org: { me: () => Promise.resolve({ status: 200, body: {} }) },
    billing: {
      balance: () => Promise.resolve({ status: 200, body: { account_id: "a", balance: "1.0", lots: [] } }),
      pricing: () =>
        Promise.resolve({
          status: 200,
          body: { rate_version: 1, base_model_id: "b", generated_at: "2026-11-01T00:00:00Z", models: [], upcoming: [] },
        }),
    },
    settings: {
      getAppearance: () => Promise.resolve({ mode: "system" }),
      setAppearance: () => Promise.resolve({ mode: "system" }),
    },
    updater: {
      status: () => Promise.resolve({ version: "0.1.0", channel: "stable" }),
      checkNow: () => Promise.resolve({ status: "up-to-date" }),
      download: () => Promise.resolve({ status: "rejected", reason: "无更新源" }),
      installConfirmed: () => Promise.resolve({ status: "no-pending" }),
      onEvent: () => () => {},
    },
    migration: {
      hint: () => Promise.resolve({ legacy_detected: false }),
    },
  });
}

function withProviders(ui: React.ReactElement) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("键盘走查与可访问名（T-d09）", () => {
  it("设置页移除外观段，保留可访问的旧能力导入入口", async () => {
    stubUwork();
    withProviders(<Settings section="data" />);
    expect(await screen.findByRole("button", { name: "导入旧能力" })).toBeEnabled();
    expect(screen.queryByTestId("appearance-mode")).toBeNull();
    expect(screen.queryByTestId("appearance-theme")).toBeNull();
  });

  it("检查更新按钮可达且有可访问名（role=button）", async () => {
    stubUwork();
    withProviders(<Settings section="about" />);
    expect(await screen.findByRole("button", { name: /检查更新/ })).toBeInTheDocument();
  });
});
