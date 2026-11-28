import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { SettingsNav, settingsSections } from "../SettingsNav";

describe("SettingsNav", () => {
  it("渲染偏好、集成、工作空间与应用四组八项", () => {
    render(
      <MemoryRouter initialEntries={["/settings/models"]}>
        <SettingsNav onBack={vi.fn()} />
      </MemoryRouter>,
    );
    expect(screen.getAllByTestId("settings-group-label").map((node) => node.textContent))
      .toEqual(["偏好", "集成", "工作空间", "应用"]);
    for (const section of settingsSections) {
      expect(screen.getByRole("link", { name: section.label })).toBeInTheDocument();
    }
    expect(screen.getByRole("link", { name: "我的能力" })).toHaveAttribute("href", "/settings/capabilities");
    expect(screen.getByRole("link", { name: "专家" })).toHaveAttribute("href", "/settings/experts");
    expect(screen.getByRole("link", { name: "归档" })).toHaveAttribute("href", "/settings/archive");
    expect(screen.queryByRole("link", { name: "工作空间" })).toBeNull();
    expect(screen.getByRole("link", { name: "模型" })).toHaveClass("uw-nav-item-active");
  });

  it("返回按钮调用 onBack", async () => {
    const onBack = vi.fn();
    render(<MemoryRouter><SettingsNav onBack={onBack} /></MemoryRouter>);
    await userEvent.click(screen.getByRole("button", { name: "返回应用" }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
