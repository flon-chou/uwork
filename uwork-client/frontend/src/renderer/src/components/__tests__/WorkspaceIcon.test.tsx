import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { WorkspaceIcon } from "../WorkspaceIcon";

describe("WorkspaceIcon", () => {
  it("按编号渲染图标与 token 色板类", () => {
    const { container } = render(<WorkspaceIcon icon="doc" color="seal" />);
    expect(container.firstChild).toHaveClass("uw-ws-icon", "uw-ws-color-seal");
    expect(container.querySelector(".anticon-file-text")).not.toBeNull();
  });

  it("未知编号回落文件夹与青绿", () => {
    const { container } = render(<WorkspaceIcon icon="unknown" color="unknown" />);
    expect(container.firstChild).toHaveClass("uw-ws-icon", "uw-ws-color-teal");
    expect(container.querySelector(".anticon-folder")).not.toBeNull();
  });
});
