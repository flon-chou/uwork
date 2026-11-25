import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { SettingsNav, settingsSections } from "../SettingsNav";

describe("SettingsNav", () => {
  it("渲染偏好、工作空间与应用三组、六个链接及选中态", () => {
    render(
      <MemoryRouter initialEntries={["/settings/models"]}>
        <SettingsNav onBack={vi.fn()} />
      </MemoryRouter>,
    );
    expect(screen.getByText("偏好")).toBeInTheDocument();
    expect(screen.getByText("工作空间", { selector: ".uw-settings-nav-group-label" })).toBeInTheDocument();
    expect(screen.getByText("应用")).toBeInTheDocument();
    for (const section of settingsSections) {
      expect(screen.getByRole("link", { name: section.label })).toBeInTheDocument();
    }
    expect(screen.getByRole("link", { name: "模型" })).toHaveClass("uw-nav-item-active");
  });

  it("返回按钮调用 onBack", async () => {
    const onBack = vi.fn();
    render(<MemoryRouter><SettingsNav onBack={onBack} /></MemoryRouter>);
    await userEvent.click(screen.getByRole("button", { name: "返回应用" }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
