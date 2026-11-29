import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceMetaFields } from "../WorkspaceMetaFields";

function StatefulFields({
  onIconChange,
  onColorChange,
}: {
  onIconChange: (value: string) => void;
  onColorChange: (value: string) => void;
}) {
  const [icon, setIcon] = useState("folder");
  const [color, setColor] = useState("teal");
  return (
    <WorkspaceMetaFields
      icon={icon}
      color={color}
      onIconChange={(value) => { onIconChange(value); setIcon(value); }}
      onColorChange={(value) => { onColorChange(value); setColor(value); }}
    />
  );
}

describe("WorkspaceMetaFields", () => {
  it("图标与颜色点击各回调一次并更新选中态", async () => {
    const onIconChange = vi.fn();
    const onColorChange = vi.fn();
    render(<StatefulFields onIconChange={onIconChange} onColorChange={onColorChange} />);
    await userEvent.click(screen.getByRole("radio", { name: "图标：文档" }));
    expect(onIconChange).toHaveBeenCalledTimes(1);
    expect(onIconChange).toHaveBeenCalledWith("doc");
    expect(screen.getByRole("radio", { name: "图标：文档" })).toHaveAttribute("aria-checked", "true");
    await userEvent.click(screen.getByRole("radio", { name: "颜色：印章红" }));
    expect(onColorChange).toHaveBeenCalledTimes(1);
    expect(onColorChange).toHaveBeenCalledWith("seal");
    expect(screen.getByRole("radio", { name: "颜色：印章红" })).toHaveAttribute("aria-checked", "true");
  });

  it("Tab 可达且 Enter 可选择", async () => {
    const onIconChange = vi.fn();
    render(<StatefulFields onIconChange={onIconChange} onColorChange={vi.fn()} />);
    await userEvent.tab();
    expect(screen.getByRole("radio", { name: "图标：文件夹" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(onIconChange).toHaveBeenCalledWith("folder");
  });
});

describe("WorkspaceMetaFields 键盘（T12A/A4）", () => {
  it("图标/颜色单选组支持方向键与 roving tabindex", async () => {
    const onIconChange = vi.fn();
    const onColorChange = vi.fn();
    render(
      <WorkspaceMetaFields
        icon={null}
        color={null}
        onIconChange={onIconChange}
        onColorChange={onColorChange}
      />,
    );
    const radios = screen.getAllByRole("radio", { name: /图标：/ });
    expect(radios[0]).toHaveAttribute("tabindex", "0");
    radios[0]!.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(radios[1]).toHaveFocus();
  });
});
