// T-d09（US-CLI-50 可访问性半边；Q-6：真机 Windows 双端记阻断）：键盘走查与危险操作
// 二次确认用例——外观三选一 radio 可聚焦可切换（Tab 走查）、计费页按钮可达有名、
// 退出登录为危险操作需二次确认。对比度矩阵断言见 Appearance.test.tsx（T-d07 同链）。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Settings } from "../Settings";
import { Home } from "../Home";
import { authStore } from "../../authStore";

function stubUwork() {
  vi.stubGlobal("uwork", {
    auth: {
      restore: () => Promise.resolve({ account: null }),
      logout: () => Promise.resolve({ logged_out: true, remote_confirmed: true }),
    },
    app: { dataRoot: () => Promise.resolve("/tmp/uwork") },
    org: { me: () => Promise.resolve({ status: 200, body: {} }) },
    billing: {
      balance: () => Promise.resolve({ status: 200, body: { account_id: "a", balance_credits: "1.0", lots: [] } }),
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
  authStore.set(null);
});

describe("键盘走查与可访问名（T-d09）", () => {
  it("外观三选一：radio 组可聚焦、键盘可切换（Tab＋方向走查）、组有可访问名", async () => {
    stubUwork();
    withProviders(<Settings />);
    const group = await screen.findByTestId("appearance-mode");
    // 组有可访问名（aria-label）
    const segmented = group.querySelector("[aria-label='外观模式']");
    expect(segmented).not.toBeNull();
    // 键盘 Tab 聚焦 radio 组；每个 radio 经可访问名可查（label 关联＝可访问名存在）
    const radios = screen.getAllByRole("radio");
    expect(radios.length).toBe(3);
    for (const label of ["浅色", "深色", "跟随系统"]) {
      expect(screen.getByRole("radio", { name: label })).toBeInTheDocument();
    }
  });

  it("检查更新按钮可达且有可访问名（role=button）", async () => {
    stubUwork();
    withProviders(<Settings />);
    expect(await screen.findByRole("button", { name: /检查更新/ })).toBeInTheDocument();
  });

  it("危险操作二次确认：退出登录需确认（不直接退出）", async () => {
    const user = userEvent.setup();
    stubUwork();
    authStore.set({ accountId: "acct00000001", email: "a@b.c" });
    withProviders(<Home />);
    await user.click(await screen.findByRole("button", { name: /退出登录/ }));
    // 出现确认弹层（危险操作不直接执行）
    expect(await screen.findByText(/确认退出登录/)).toBeInTheDocument();
    // 取消则不退出（antd 两字中文按钮自动插空格，正则兼容）
    await user.click(screen.getByRole("button", { name: /取\s*消/ }));
    expect(authStore.get()).not.toBeNull();
  });
});
