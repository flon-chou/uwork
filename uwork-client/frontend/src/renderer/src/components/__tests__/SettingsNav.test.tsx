import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { SettingsNav, settingsSections } from "../SettingsNav";

describe("SettingsNav", () => {
  it("渲染通用、模型与能力、数据与安全、账单四组与末位关于", () => {
    const { container } = render(
      <MemoryRouter initialEntries={["/settings/models"]}>
        <SettingsNav onBack={vi.fn()} />
      </MemoryRouter>,
    );
    expect(screen.getAllByTestId("settings-group-label").map((node) => node.textContent))
      .toEqual(["通用", "模型与能力", "数据与安全", "账单"]);
    for (const section of settingsSections) {
      expect(screen.getByRole("link", { name: section.label })).toBeInTheDocument();
    }
    expect(screen.getByRole("link", { name: "套餐明细" })).toHaveAttribute("href", "/settings/billing");
    expect(screen.getByRole("link", { name: "我的能力" })).toHaveAttribute("href", "/settings/capabilities");
    expect(screen.getByRole("link", { name: "Hooks" })).toHaveAttribute("href", "/settings/hooks");
    expect(screen.getByRole("link", { name: "专家" })).toHaveAttribute("href", "/settings/experts");
    expect(screen.getByRole("link", { name: "个人偏好" })).toHaveAttribute("href", "/settings/personal-preference");
    expect(screen.getByRole("link", { name: "归档" })).toHaveAttribute("href", "/settings/archive");
    expect(screen.getAllByRole("link").at(-1)).toHaveAccessibleName("关于");
    expect(screen.queryByRole("link", { name: "工作空间" })).toBeNull();
    expect(screen.getByRole("link", { name: "模型" })).toHaveClass("uw-nav-item-active");

    // 正典分组归属：通用（通用、外观、快捷键、通知）｜模型与能力（模型、我的能力、Hooks、专家、个人偏好、记忆）｜
    // 数据与安全（存储、本地数据、归档）｜账单（套餐明细）；关于末位独立
    const groups = [...container.querySelectorAll(".uw-settings-nav-group")].map((group) => ({
      label: group.querySelector("[data-testid='settings-group-label']")?.textContent,
      links: [...group.querySelectorAll("a")].map((link) => link.getAttribute("aria-label")),
    }));
    expect(groups).toEqual([
      { label: "通用", links: ["通用", "外观", "快捷键", "通知"] },
      { label: "模型与能力", links: ["模型", "我的能力", "Hooks", "专家", "个人偏好", "记忆"] },
      { label: "数据与安全", links: ["存储", "本地数据", "归档"] },
      { label: "账单", links: ["套餐明细"] },
    ]);
    expect(container.querySelector(".uw-settings-nav-tail a")).toHaveAttribute("aria-label", "关于");
  });

  it("导航描述与设置页职责一致", () => {
    expect(settingsSections.find((section) => section.id === "general")?.description).toBe("关闭行为、开机启动与对话展示");
    expect(settingsSections.find((section) => section.id === "models")?.description).toBe("自定义模型");
    expect(settingsSections.find((section) => section.id === "personal-preference")?.description)
      .toBe("设置所有对话默认遵循的回答风格与个人背景");
    expect(settingsSections.find((section) => section.id === "hooks")?.description)
      .toBe("查看与管理用户级与插件的钩子");
  });

  it("返回按钮调用 onBack", async () => {
    const onBack = vi.fn();
    render(<MemoryRouter><SettingsNav onBack={onBack} /></MemoryRouter>);
    await userEvent.click(screen.getByRole("button", { name: "返回应用" }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
