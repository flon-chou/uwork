// 附件整改 R5：停靠区启动卡两卡切换内容（工作区/浏览器）。

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { DockLauncher } from "../DockLauncher";
import { AttachmentPanelProvider, useAttachmentPanel } from "../attachmentPanelStore";

function Probe() {
  const { dockContent, browser, workspace } = useAttachmentPanel();
  return (
    <div>
      <output data-testid="content">{dockContent}</output>
      <output data-testid="pages">{String(browser.pages.length)}</output>
      <output data-testid="files">{String(workspace.openFiles.length)}</output>
    </div>
  );
}

function renderLauncher() {
  render(
    <AttachmentPanelProvider>
      <DockLauncher />
      <Probe />
    </AttachmentPanelProvider>,
  );
}

describe("DockLauncher", () => {
  it("两启动卡：打开工作区文件 / 打开内置浏览器", () => {
    renderLauncher();
    expect(screen.getByRole("button", { name: "打开工作区文件" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "打开内置浏览器" })).toBeInTheDocument();
  });

  it("工作区卡切到工作区内容（无已开文件）", () => {
    renderLauncher();
    fireEvent.click(screen.getByRole("button", { name: "打开工作区文件" }));
    expect(screen.getByTestId("content").textContent).toBe("workspace");
    expect(screen.getByTestId("files").textContent).toBe("0");
  });

  it("浏览器卡切到浏览器并新建一个网页 tab", () => {
    renderLauncher();
    fireEvent.click(screen.getByRole("button", { name: "打开内置浏览器" }));
    expect(screen.getByTestId("content").textContent).toBe("browser");
    expect(screen.getByTestId("pages").textContent).toBe("1");
  });
});