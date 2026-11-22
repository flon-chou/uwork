// T-d07（US-CLI-70）：外观设置三选一组件测试——light/dark/system 三选一即时生效（无需重启）、
// 跟随系统解析 OS 偏好（prefers-color-scheme）、ConfigProvider token 单源、两主题对比度取色
// 矩阵 ≥4.5（WCAG AA）；负例断言设置面无壁纸/拟态玻璃/自定义 CSS 注入入口。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Settings } from "../Settings";
import { appearanceStore, effectiveAppearance } from "../../appearanceStore";
import {
  APPEARANCE_TOKEN_MATRIX,
  contrastRatio,
  resolveAppearanceMode,
  themeForAppearance,
} from "../../theme";

function stubSettingsBridge(initialMode: "light" | "dark" | "system" = "system") {
  let mode = initialMode;
  vi.stubGlobal("uwork", {
    settings: {
      getAppearance: () => Promise.resolve({ mode }),
      setAppearance: (next: string) => {
        mode = next as typeof mode;
        return Promise.resolve({ mode });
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
        <Settings />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  appearanceStore.set("system");
});

describe("外观设置三选一（T-d07）", () => {
  it("三选一 Segmented 渲染且即时切换生效（store 更新＝即时，无需重启）", async () => {
    const user = userEvent.setup();
    stubSettingsBridge("system");
    renderSettings();
    const group = await screen.findByTestId("appearance-mode");
    expect(group).toBeInTheDocument();
    expect(appearanceStore.get()).toBe("system");
    await user.click(screen.getByText("深色"));
    expect(appearanceStore.get()).toBe("dark");
    await user.click(screen.getByText("浅色"));
    expect(appearanceStore.get()).toBe("light");
    await user.click(screen.getByText("跟随系统"));
    expect(appearanceStore.get()).toBe("system");
  });

  it("切换持久化（经 settings.setAppearance IPC 落 settings.device.json）", async () => {
    const user = userEvent.setup();
    const setAppearance = vi.fn().mockResolvedValue({ mode: "dark" });
    vi.stubGlobal("uwork", {
      settings: {
        getAppearance: () => Promise.resolve({ mode: "system" }),
        setAppearance,
      },
      updater: {
        status: () => Promise.resolve({ version: "0.1.0", channel: "stable" }),
        checkNow: () => Promise.resolve({ status: "up-to-date" }),
        download: () => Promise.resolve({ status: "rejected", reason: "无更新源" }),
        installConfirmed: () => Promise.resolve({ status: "no-pending" }),
        onEvent: () => () => {},
      },
    });
    renderSettings();
    await screen.findByTestId("appearance-mode");
    await user.click(screen.getByText("深色"));
    expect(setAppearance).toHaveBeenCalledWith("dark");
  });

  it("跟随系统解析 OS 偏好（prefers-color-scheme）", () => {
    expect(resolveAppearanceMode("system", true)).toBe("dark");
    expect(resolveAppearanceMode("system", false)).toBe("light");
    expect(resolveAppearanceMode("dark", false)).toBe("dark");
    expect(resolveAppearanceMode("light", true)).toBe("light");
  });

  it("负例：设置面无壁纸/拟态玻璃/自定义 CSS 注入入口", async () => {
    stubSettingsBridge();
    renderSettings();
    await screen.findByTestId("appearance-mode");
    for (const banned of ["壁纸", "玻璃", "自定义 CSS", "CSS 注入"]) {
      expect(screen.queryByText(new RegExp(banned))).not.toBeInTheDocument();
    }
  });

  it("两主题取色矩阵对比度 ≥4.5（正文/次级文本 vs 容器背景）", () => {
    for (const appearance of ["light", "dark"] as const) {
      const matrix = APPEARANCE_TOKEN_MATRIX[appearance];
      const pairs: Array<[string, string, string]> = [
        ["正文/容器背景", matrix.colorText, matrix.colorBgContainer],
        ["次级文本/容器背景", matrix.colorTextSecondary, matrix.colorBgContainer],
        ["正文/页面背景", matrix.colorText, matrix.colorBgLayout],
      ];
      for (const [label, fg, bg] of pairs) {
        const ratio = contrastRatio(fg, bg);
        expect(ratio, `${appearance} 主题 ${label} 对比度 ${ratio}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("token 单源：主题算法由 token 矩阵驱动（dark→darkAlgorithm）", () => {
    const light = themeForAppearance("light");
    const dark = themeForAppearance("dark");
    expect(dark.algorithm).not.toEqual(light.algorithm);
    expect(effectiveAppearance("light")).toBe("light");
  });
});
