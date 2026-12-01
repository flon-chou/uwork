// US-CLI-70 主题库：外观页组件测试——大预览（当前主题外壳＋空态＋输入区）、
// 默认两卡＋跟随系统分段控件＋四张壁纸卡、即时持久化与失败回滚（画廊级细节
// 见 AppearanceGallery.test.tsx；主题解析与对比度见 theme/__tests__）。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Settings } from "../Settings";
import { appearanceStore } from "../../appearanceStore";
import { resolveAppearance } from "../../theme";
import type { AppearanceSelection } from "../../../../shared/appearance";

function stubSettingsBridge(initial: AppearanceSelection = "system") {
  let selection = initial;
  const setAppearance = vi.fn((next: string) => {
    selection = next as AppearanceSelection;
    return Promise.resolve({ selection });
  });
  vi.stubGlobal("uwork", {
    settings: {
      getAppearance: () => Promise.resolve({ selection }),
      setAppearance,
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
  return setAppearance;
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

describe("外观页（US-CLI-70 主题库）", () => {
  it("页面依次为大预览、默认外观区（两卡＋分段控件）、壁纸主题区（四卡）", async () => {
    stubSettingsBridge("system");
    renderSettings();
    expect(await screen.findByTestId("appearance-hero")).toBeInTheDocument();
    const mode = screen.getByTestId("appearance-mode");
    expect(mode).toContainElement(screen.getByRole("group", { name: "默认明度" }));
    expect(screen.getByText("默认外观")).toBeInTheDocument();
    expect(screen.getByText("壁纸主题")).toBeInTheDocument();
    for (const name of ["浅色主题", "深色主题", "林间晨雾主题", "海边落日主题", "山野清风主题", "暗夜星河主题"]) {
      expect(screen.getByRole("radio", { name })).toBeInTheDocument();
    }
    // 跟随系统分段控件存在（浅色/深色/跟随系统）
    expect(screen.getByText("跟随系统")).toBeInTheDocument();
  });

  it("点击壁纸主题立即应用并持久化", async () => {
    const setAppearance = stubSettingsBridge("system");
    renderSettings();
    await screen.findByTestId("appearance-hero");
    await userEvent.click(screen.getByRole("radio", { name: "暗夜星河主题" }));
    expect(appearanceStore.get()).toBe("night-galaxy");
    await waitFor(() => expect(setAppearance).toHaveBeenCalledWith("night-galaxy"));
  });

  it("壁纸主题下分段控件禁用并提示；点浅色卡退出壁纸主题", async () => {
    stubSettingsBridge("forest-mist");
    // 页面不回读设置（恢复在 App 启动链）：直接把 store 置为壁纸主题
    appearanceStore.set("forest-mist");
    renderSettings();
    await screen.findByTestId("appearance-hero");
    expect(screen.getByText("跟随系统仅适用于默认外观")).toBeInTheDocument();
    expect(document.querySelector(".ant-segmented-disabled")).not.toBeNull();
    await userEvent.click(screen.getByRole("radio", { name: "浅色主题" }));
    expect(appearanceStore.get()).toBe("light");
    expect(screen.queryByText("跟随系统仅适用于默认外观")).toBeNull();
  });

  it("保存失败回滚到原选择并提示", async () => {
    vi.stubGlobal("uwork", {
      settings: { setAppearance: vi.fn().mockRejectedValue(new Error("磁盘写入失败")) },
      updater: { status: () => Promise.resolve({ version: "0.1.0", channel: "stable" }), checkNow: () => Promise.resolve({ status: "up-to-date" }), download: () => Promise.resolve({ status: "no-pending" }), installConfirmed: () => Promise.resolve({ status: "no-pending" }), onEvent: () => () => {} },
    });
    renderSettings();
    await screen.findByTestId("appearance-hero");
    await userEvent.click(screen.getByRole("radio", { name: "深色主题" }));
    expect(appearanceStore.get()).toBe("system");
    expect(await screen.findByText("外观保存失败，请稍后重试")).toBeInTheDocument();
  });

  it("解析链：system 只落默认浅深，壁纸主题固定明度且带壁纸", () => {
    expect(resolveAppearance("system", true).themeId).toBe("dark");
    expect(resolveAppearance("system", false).wallpaper).toBeNull();
    const resolved = resolveAppearance("sea-sunset", true);
    expect(resolved.brightness).toBe("light");
    expect(resolved.wallpaper).toBeTruthy();
    expect(resolved.themeId).toBe("sea-sunset");
  });

  it("负例：页面无拟态玻璃/自定义 CSS/CSS 注入入口与远程壁纸", async () => {
    stubSettingsBridge();
    renderSettings();
    await screen.findByTestId("appearance-hero");
    for (const banned of ["玻璃", "自定义 CSS", "CSS 注入", "http://", "https://"]) {
      expect(screen.queryByText(new RegExp(banned, "i"))).not.toBeInTheDocument();
    }
  });

  it("源码断言：根唯一 XProvider，无第二套 ConfigProvider/XProvider", () => {
    // XProvider 实例化仅允许应用主门面 main.tsx（冒烟入口 chat-smoke 在扫描根之外）；
    // ConfigProvider 全渲染层禁用（XProvider 内部同时下发 antd theme/locale）
    const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return entry.name === "__tests__" ? [] : walk(full);
      return /\.tsx$/.test(entry.name) ? [full] : [];
    });
    const rootDir = path.resolve(process.cwd(), "src/renderer/src");
    const offenders = walk(rootDir).filter((file) => {
      const source = readFileSync(file, "utf8");
      if (source.includes("<XProvider") && !file.endsWith("main.tsx")) return true;
      return /<ConfigProvider[\s/>]/.test(source);
    });
    expect(offenders.map((file) => path.relative(rootDir, file)).join(", ")).toBe("");
  });
});
