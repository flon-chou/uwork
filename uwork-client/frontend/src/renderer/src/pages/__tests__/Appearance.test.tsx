// T-d07（US-CLI-70）：外观设置组件测试（批次 3 将随主题库页面重写）——
// 选择即时生效（无需重启）、跟随系统解析 OS 偏好（prefers-color-scheme）、
// 根唯一 XProvider token 单源、对比度守护在 theme-solids.test.ts；
// 过渡期负例断言旧画廊无壁纸/拟态玻璃/自定义 CSS 注入入口。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Settings } from "../Settings";
import { appearanceStore } from "../../appearanceStore";
import { resolveAppearance, themeForAppearance } from "../../theme";
import type { AppearanceSelection } from "../../../../shared/appearance";

function stubSettingsBridge(initial: AppearanceSelection = "system") {
  let selection = initial;
  vi.stubGlobal("uwork", {
    settings: {
      getAppearance: () => Promise.resolve({ selection }),
      setAppearance: (next: string) => {
        selection = next as AppearanceSelection;
        return Promise.resolve({ selection });
      },
    },
    // T-d08：Settings 页含更新段（只读状态桩）
    updater: {
      status: () => Promise.resolve({ version: "0.1.0", channel: "stable" }),
      checkNow: () => Promise.resolve({ status: "up-to-date" }),
      download: () => Promise.resolve({ status: "rejected", reason: "无更新源" }),
      installConfirmed: () => Promise.resolve({ status: "no-pending" }),
      onEvent: () => () => {},
    },
  });
}

function renderSettings() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <Settings section="appearance" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  appearanceStore.set("system");
});

describe("外观设置（T-d07）", () => {
  it("外观页显示三选一且不再提供皮肤入口", async () => {
    stubSettingsBridge("system");
    renderSettings();
    expect(await screen.findByTestId("appearance-mode")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "浅色外观" })).toBeInTheDocument();
    expect(screen.queryByTestId("appearance-theme")).toBeNull();
    expect(screen.queryByRole("button", { name: "导入旧能力" })).toBeNull();
  });

  it("store 只保存 selection 并即时更新，不恢复第二套外观状态", () => {
    appearanceStore.set("dark");
    expect(appearanceStore.get()).toBe("dark");
    appearanceStore.set("forest-mist");
    expect(appearanceStore.get()).toBe("forest-mist");
    appearanceStore.set("light");
    expect(appearanceStore.get()).toBe("light");
  });

  it("跟随系统解析 OS 偏好（prefers-color-scheme），壁纸主题忽略 OS", () => {
    expect(resolveAppearance("system", true).brightness).toBe("dark");
    expect(resolveAppearance("system", false).brightness).toBe("light");
    expect(resolveAppearance("dark", false).brightness).toBe("dark");
    expect(resolveAppearance("light", true).brightness).toBe("light");
    expect(resolveAppearance("sea-sunset", true).brightness).toBe("light");
    expect(resolveAppearance("night-galaxy", false).brightness).toBe("dark");
  });

  it("负例：旧画廊无壁纸/拟态玻璃/自定义 CSS 注入入口", async () => {
    stubSettingsBridge();
    renderSettings();
    await screen.findByTestId("appearance-mode");
    for (const banned of ["玻璃", "自定义 CSS", "CSS 注入"]) {
      expect(screen.queryByText(new RegExp(banned))).not.toBeInTheDocument();
    }
  });

  it("token 单源：主题算法由解析结果驱动（dark→darkAlgorithm）", () => {
    const light = themeForAppearance(resolveAppearance("light", false));
    const dark = themeForAppearance(resolveAppearance("dark", false));
    expect(dark.algorithm).not.toEqual(light.algorithm);
  });
});
