import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppearanceGallery } from "../AppearanceGallery";
import { appearanceStore } from "../../appearanceStore";

afterEach(() => {
  vi.unstubAllGlobals();
  appearanceStore.set("system");
  appearanceStore.setFontSize("standard");
});

function stub(save?: ReturnType<typeof vi.fn>, saveFont?: ReturnType<typeof vi.fn>) {
  const setAppearance = save ?? vi.fn().mockResolvedValue({ selection: "dark", recovered: false });
  const setFontSize = saveFont ?? vi.fn().mockResolvedValue({ font_size: "large" });
  vi.stubGlobal("uwork", { settings: { setAppearance, setFontSize } });
  return { setAppearance, setFontSize };
}

describe("AppearanceGallery（US-CLI-70 主题库；六轮反馈基础三卡＋壁纸四卡＋字号）", () => {
  it("基础卡与壁纸卡即时生效并持久化", async () => {
    const { setAppearance } = stub();
    render(<AppearanceGallery />);
    expect(screen.getByRole("radio", { name: "浅色主题" })).toHaveAttribute("aria-checked", "false");
    await userEvent.click(screen.getByRole("radio", { name: "深色主题" }));
    expect(appearanceStore.get()).toBe("dark");
    expect(screen.getByRole("radio", { name: "深色主题" })).toHaveAttribute("aria-checked", "true");
    await waitFor(() => expect(setAppearance).toHaveBeenCalledWith("dark"));
    await userEvent.click(screen.getByRole("radio", { name: "林间晨雾主题" }));
    expect(appearanceStore.get()).toBe("forest-mist");
    await waitFor(() => expect(setAppearance).toHaveBeenCalledWith("forest-mist"));
  });

  it("点击浅色或深色卡即退出壁纸主题", async () => {
    stub();
    appearanceStore.set("sea-sunset");
    render(<AppearanceGallery />);
    await userEvent.click(screen.getByRole("radio", { name: "浅色主题" }));
    expect(appearanceStore.get()).toBe("light");
    expect(screen.getByRole("radio", { name: "浅色主题" })).toHaveAttribute("aria-checked", "true");
  });

  it("保存失败回滚到原选择并提示", async () => {
    stub(vi.fn().mockRejectedValue(new Error("磁盘写入失败")));
    render(<AppearanceGallery />);
    await userEvent.click(screen.getByRole("radio", { name: "深色主题" }));
    expect(appearanceStore.get()).toBe("system");
    expect(await screen.findByText("外观保存失败，请稍后重试")).toBeInTheDocument();
  });

  it("跟随系统为分裂预览卡：壁纸主题下可直接切回系统", async () => {
    stub();
    appearanceStore.set("night-galaxy");
    render(<AppearanceGallery />);
    expect(screen.getByRole("radio", { name: "暗夜星河主题" })).toHaveAttribute("aria-checked", "true");
    expect(document.querySelectorAll(".uw-appearance-thumb-half")).toHaveLength(2);
    await userEvent.click(screen.getByRole("radio", { name: "跟随系统主题" }));
    expect(appearanceStore.get()).toBe("system");
    expect(screen.getByRole("radio", { name: "跟随系统主题" })).toHaveAttribute("aria-checked", "true");
  });

  it("方向键在主题卡间移动且选中跟随焦点；Home/End 跳首尾（roving tabindex）", async () => {
    stub();
    appearanceStore.set("light");
    render(<AppearanceGallery />);
    const light = screen.getByRole("radio", { name: "浅色主题" });
    expect(light).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("radio", { name: "暗夜星河主题" })).toHaveAttribute("tabindex", "-1");
    light.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByRole("radio", { name: "深色主题" })).toHaveFocus();
    expect(appearanceStore.get()).toBe("dark");
    await userEvent.keyboard("{End}");
    expect(screen.getByRole("radio", { name: "暗夜星河主题" })).toHaveFocus();
    expect(appearanceStore.get()).toBe("night-galaxy");
    await userEvent.keyboard("{Home}");
    expect(screen.getByRole("radio", { name: "浅色主题" })).toHaveFocus();
  });

  it("跟随系统选中时系统卡呈选中态且为 roving 停靠点", () => {
    stub();
    appearanceStore.set("system");
    render(<AppearanceGallery />);
    expect(screen.getByRole("radio", { name: "跟随系统主题" })).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("radio", { name: "跟随系统主题" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("radio", { name: "浅色主题" })).toHaveAttribute("tabindex", "-1");
  });

  it("壁纸缩略图只承载注册表内置资产 URL，无远程地址", () => {
    stub();
    const { container } = render(<AppearanceGallery />);
    const walls = container.querySelectorAll<HTMLElement>(".uw-appearance-thumb-wallpaper");
    expect(walls).toHaveLength(4);
    for (const node of walls) {
      const style = node.getAttribute("style") ?? "";
      expect(style).toContain("url(");
      expect(/https?:\/\//.test(style)).toBe(false);
    }
  });

  it("主题卡缩略图带局部明度/主题作用域，画廊不提供 CSS 注入入口", () => {
    stub();
    const { container } = render(<AppearanceGallery />);
    expect(container.querySelector('[data-uw-brightness="dark"][data-uw-theme="dark"]'))
      .not.toBeNull();
    expect(container.querySelector('.uw-appearance-thumb-half[data-uw-brightness="light"]'))
      .not.toBeNull();
    for (const banned of ["自定义 CSS", "CSS 注入"]) {
      expect(screen.queryByText(new RegExp(banned))).toBeNull();
    }
  });

  it("字体大小三档即时生效并持久化；保存失败回滚", async () => {
    const { setFontSize } = stub();
    render(<AppearanceGallery />);
    expect(screen.getByRole("radio", { name: "标准" })).toBeChecked();
    // Segmented 隐藏 input 为 pointer-events:none，点击面在标签文本
    await userEvent.click(screen.getByText("大"));
    expect(appearanceStore.getFontSize()).toBe("large");
    expect(screen.getByRole("radio", { name: "大" })).toBeChecked();
    await waitFor(() => expect(setFontSize).toHaveBeenCalledWith("large"));

    stub(undefined, vi.fn().mockRejectedValue(new Error("磁盘写入失败")));
    await userEvent.click(screen.getByText("小"));
    expect(appearanceStore.getFontSize()).toBe("large");
    expect(await screen.findByText("字体大小保存失败，请稍后重试")).toBeInTheDocument();
  });
});