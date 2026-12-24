import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { SettingsNav, settingsSections } from "../SettingsNav";

describe("SettingsNav", () => {
  it("渲染设置、功能、数据与安全三组与末位关于", () => {
    render(
      <MemoryRouter initialEntries={["/settings/models"]}>
        <SettingsNav onBack={vi.fn()} />
      </MemoryRouter>,
    );
    expect(screen.getAllByTestId("settings-group-label").map((node) => node.textContent))
      .toEqual(["设置", "功能", "数据与安全"]);
    for (const section of settingsSections) {
      expect(screen.getByRole("link", { name: section.label })).toBeInTheDocument();
    }
    expect(screen.getByRole("link", { name: "套餐与积分" })).toHaveAttribute("href", "/settings/billing");
    expect(screen.getByRole("link", { name: "我的能力" })).toHaveAttribute("href", "/settings/capabilities");
    expect(screen.getByRole("link", { name: "专家" })).toHaveAttribute("href", "/settings/experts");
    expect(screen.getByRole("link", { name: "归档" })).toHaveAttribute("href", "/settings/archive");
    expect(screen.getAllByRole("link").at(-1)).toHaveAccessibleName("关于");
    expect(screen.queryByRole("link", { name: "工作空间" })).toBeNull();
    expect(screen.getByRole("link", { name: "模型" })).toHaveClass("uw-nav-item-active");
  });

  it("导航描述与设置页职责一致", () => {
    expect(settingsSections.find((section) => section.id === "general")?.description).toBe("关闭行为与开机启动");
    expect(settingsSections.find((section) => section.id === "models")?.description).toBe("自定义模型");
  });

  it("返回按钮调用 onBack", async () => {
    const onBack = vi.fn();
    render(<MemoryRouter><SettingsNav onBack={onBack} /></MemoryRouter>);
    await userEvent.click(screen.getByRole("button", { name: "返回应用" }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
