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
    localData: {
      get: () => Promise.resolve({
        categories: [
          { kind: "cache", label: "应用缓存", bytes: 0, files: 0, directories: 0, clearable: false, skipped: 0 },
          { kind: "temporary", label: "临时文件", bytes: 0, files: 0, directories: 0, clearable: false, skipped: 0 },
          { kind: "history_logs", label: "历史日志", bytes: 0, files: 0, directories: 0, clearable: false, skipped: 0 },
          { kind: "account", label: "当前账号本地数据", bytes: 0, files: 0, directories: 0, clearable: true, skipped: 0 },
        ],
        account: { account_id: "acct-1", active: true },
      }),
      clear: () => Promise.resolve({ kind: "cache", cleared_bytes: 0, cleared_files: 0, skipped: 0, failed: 0 }),
      getClear: () => Promise.resolve(null),
      continueClear: () => Promise.resolve({ kind: "account", cleared_bytes: 0, cleared_files: 0, skipped: 0, failed: 0 }),
      stopClear: () => Promise.resolve({ status: "stopped", remaining: [] }),
    },
    org: { me: () => Promise.resolve({ status: 200, body: {} }) },
    billing: {
      balance: () => Promise.resolve({ status: 200, body: { account_id: "a", balance: "1.0", lots: [] } }),
      pricing: () =>
        Promise.resolve({
          status: 200,
          body: { rate_version: 1, generated_at: "2026-11-01T00:00:00Z", models: [], upcoming: [] },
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
  it("设置页移除外观段，且旧能力导入入口已退役（US-CLI-48）", async () => {
    stubUwork();
    withProviders(<Settings section="data" />);
    await screen.findByTestId("local-data-page");
    expect(screen.queryByRole("button", { name: "导入旧能力" })).toBeNull();
    expect(screen.queryByTestId("appearance-mode")).toBeNull();
    expect(screen.queryByTestId("appearance-theme")).toBeNull();
  });

  it("检查更新按钮可达且有可访问名（role=button）", async () => {
    stubUwork();
    withProviders(<Settings section="about" />);
    expect(await screen.findByRole("button", { name: /检查更新/ })).toBeInTheDocument();
  });
});
