// 附件整改 X 泳道：启动卡两入口直达真实面板；tab 栏开/关/切换与全屏/收起联动。

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { DockLauncher, DockTabBar } from "../DockLauncher";
import { AttachmentPanelProvider, useAttachmentPanel } from "../attachmentPanelStore";

function Probe() {
  const { tabs, activeTabId, dockHidden, fullscreen } = useAttachmentPanel();
  return (
    <div>
      <output data-testid="tabs">{tabs.map((tab) => tab.id).join(",") || "none"}</output>
      <output data-testid="active">{activeTabId ?? "none"}</output>
      <output data-testid="hidden">{String(dockHidden)}</output>
      <output data-testid="fullscreen">{String(fullscreen)}</output>
    </div>
  );
}

function renderDock() {
  render(
    <AttachmentPanelProvider>
      <DockTabBar />
      <DockLauncher />
      <Probe />
    </AttachmentPanelProvider>,
  );
}

/** 无启动卡场景：＋ 菜单项与启动卡同名时避免重复命中。 */
function renderTabBar() {
  render(
    <AttachmentPanelProvider>
      <DockTabBar />
      <Probe />
    </AttachmentPanelProvider>,
  );
}

describe("DockLauncher", () => {
  it("两启动卡：打开工作区文件 / 打开内置浏览器", () => {
    renderDock();
    expect(screen.getByRole("button", { name: "打开工作区文件" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "打开内置浏览器" })).toBeInTheDocument();
  });

  it("点击两卡分别开 files/browser tab", () => {
    renderDock();
    fireEvent.click(screen.getByRole("button", { name: "打开工作区文件" }));
    expect(screen.getByTestId("tabs").textContent).toBe("files");
    expect(screen.getByTestId("active").textContent).toBe("files");
    fireEvent.click(screen.getByRole("button", { name: "打开内置浏览器" }));
    expect(screen.getByTestId("tabs").textContent).toBe("files,browser");
    expect(screen.getByTestId("active").textContent).toBe("browser");
  });
});

describe("DockTabBar", () => {
  it("tab 标题展示并可切换激活", () => {
    renderDock();
    fireEvent.click(screen.getByRole("button", { name: "打开工作区文件" }));
    fireEvent.click(screen.getByRole("button", { name: "打开内置浏览器" }));
    expect(screen.getByRole("tab", { name: "工作区文件" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "内置浏览器" })).toHaveAttribute("aria-selected", "true");
    fireEvent.click(screen.getByRole("tab", { name: "工作区文件" }));
    expect(screen.getByTestId("active").textContent).toBe("files");
  });

  it("tab 关闭 × 移除面板；关最后一个回启动卡", () => {
    renderDock();
    fireEvent.click(screen.getByRole("button", { name: "打开工作区文件" }));
    fireEvent.click(screen.getByRole("button", { name: "关闭工作区文件" }));
    expect(screen.getByTestId("tabs").textContent).toBe("none");
    expect(screen.getByTestId("active").textContent).toBe("none");
  });

  it("＋ 菜单可再开面板；全屏切换与收起停靠区", () => {
    renderTabBar();
    fireEvent.click(screen.getByRole("button", { name: "打开面板" }));
    fireEvent.click(screen.getByText("打开内置浏览器"));
    expect(screen.getByTestId("tabs").textContent).toBe("browser");
    fireEvent.click(screen.getByRole("button", { name: "全屏" }));
    expect(screen.getByTestId("fullscreen").textContent).toBe("true");
    expect(screen.getByRole("button", { name: "退出全屏" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "退出全屏" }));
    expect(screen.getByTestId("fullscreen").textContent).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "收起工作面" }));
    expect(screen.getByTestId("hidden").textContent).toBe("true");
  });
});