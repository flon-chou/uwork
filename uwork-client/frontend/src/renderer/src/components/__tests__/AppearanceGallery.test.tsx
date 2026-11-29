import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppearanceGallery } from "../AppearanceGallery";
import { appearanceStore } from "../../appearanceStore";

afterEach(() => {
  vi.unstubAllGlobals();
  appearanceStore.set("system");
});

describe("AppearanceGallery", () => {
  it("三档明度卡片即时生效并持久化", async () => {
    const setAppearance = vi.fn().mockResolvedValue({ mode: "dark" });
    vi.stubGlobal("uwork", { settings: { setAppearance } });
    render(<AppearanceGallery />);
    expect(screen.getByRole("radio", { name: "浅色外观" })).toHaveAttribute("aria-checked", "false");
    await userEvent.click(screen.getByRole("radio", { name: "深色外观" }));
    expect(appearanceStore.get()).toBe("dark");
    expect(screen.getByRole("radio", { name: "深色外观" })).toHaveAttribute("aria-checked", "true");
    await waitFor(() => expect(setAppearance).toHaveBeenCalledWith("dark"));
    await userEvent.click(screen.getByRole("radio", { name: "跟随系统外观" }));
    expect(appearanceStore.get()).toBe("system");
  });

  it("画廊不提供壁纸、主题包或自定义 CSS 入口", () => {
    vi.stubGlobal("uwork", { settings: { setAppearance: vi.fn() } });
    const { container } = render(<AppearanceGallery />);
    for (const banned of ["壁纸", "主题包", "自定义 CSS", "CSS 注入"]) {
      expect(screen.queryByText(new RegExp(banned))).toBeNull();
    }
    expect(container.querySelector("[style*='background-image']")).toBeNull();
  });
});

describe("AppearanceGallery 键盘（T12A/A4）", () => {
  it("支持方向键切换并保持 roving tabindex 单一停靠点", async () => {
    vi.stubGlobal("uwork", { settings: { setAppearance: vi.fn().mockResolvedValue({}) } });
    appearanceStore.set("light");
    render(<AppearanceGallery />);
    const light = screen.getByRole("radio", { name: "浅色外观" });
    expect(light).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("radio", { name: "跟随系统外观" })).toHaveAttribute("tabindex", "-1");
    light.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByRole("radio", { name: "深色外观" })).toHaveFocus();
    expect(appearanceStore.get()).toBe("dark");
    await userEvent.keyboard("{End}");
    expect(screen.getByRole("radio", { name: "跟随系统外观" })).toHaveFocus();
  });
});
