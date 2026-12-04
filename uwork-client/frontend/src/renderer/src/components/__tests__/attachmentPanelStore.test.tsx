// 附件整改 X 泳道：停靠区多 tab 状态（开/关/切换/状态保留）与全屏/收起。

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  AttachmentPanelProvider, MIN_PANEL_WIDTH, useAttachmentPanel,
} from "../attachmentPanelStore";
import type { AttachmentView } from "../../api";

const view = (overrides: Partial<AttachmentView> = {}): AttachmentView => ({
  attachment_id: "att-1", name: "纪要.docx", size: 2048, mime: "text/markdown", status: "ready",
  ...overrides,
});

function Probe() {
  const store = useAttachmentPanel();
  return (
    <div>
      <output data-testid="tabs">{store.tabs.map((tab) => tab.id).join(",") || "none"}</output>
      <output data-testid="active">{store.activeTabId ?? "none"}</output>
      <output data-testid="hidden">{String(store.dockHidden)}</output>
      <output data-testid="fullscreen">{String(store.fullscreen)}</output>
      <output data-testid="width">{String(store.width)}</output>
      <output data-testid="space">{store.spaceId ?? "none"}</output>
      <button onClick={() => store.openAttachment(view())}>open-attachment</button>
      <button onClick={() => store.openAttachment(view({ attachment_id: "att-2", name: "通知.pdf" }))}>
        open-attachment-2
      </button>
      <button onClick={store.openFiles}>open-files</button>
      <button onClick={store.openBrowser}>open-browser</button>
      <button onClick={() => store.activateTab("files")}>activate-files</button>
      <button onClick={() => store.closeTab("files")}>close-files</button>
      <button onClick={() => store.closeTab("preview:att-1")}>close-att-1</button>
      <button onClick={store.backToLauncher}>back</button>
      <button onClick={() => store.setDockHidden(!store.dockHidden)}>toggle-hidden</button>
      <button onClick={() => store.setFullscreen(!store.fullscreen)}>toggle-fullscreen</button>
      <button onClick={() => store.setWidth(300)}>narrow</button>
      <button onClick={() => store.setSpaceId("space-1")}>set-space</button>
    </div>
  );
}

function renderProbe() {
  render(
    <AttachmentPanelProvider>
      <Probe />
    </AttachmentPanelProvider>,
  );
  return {
    tabs: () => screen.getByTestId("tabs").textContent,
    active: () => screen.getByTestId("active").textContent,
    hidden: () => screen.getByTestId("hidden").textContent,
    fullscreen: () => screen.getByTestId("fullscreen").textContent,
    width: () => screen.getByTestId("width").textContent,
    space: () => screen.getByTestId("space").textContent,
    click: (name: string) => fireEvent.click(screen.getByRole("button", { name })),
  };
}

describe("attachmentPanelStore 多 tab 三态", () => {
  it("缺省无 tab＝启动卡态，未收起、未全屏", () => {
    const probe = renderProbe();
    expect(probe.tabs()).toBe("none");
    expect(probe.active()).toBe("none");
    expect(probe.hidden()).toBe("false");
    expect(probe.fullscreen()).toBe("false");
  });

  it("打开文件/浏览器各开单例 tab 并激活", () => {
    const probe = renderProbe();
    probe.click("open-files");
    expect(probe.tabs()).toBe("files");
    expect(probe.active()).toBe("files");
    probe.click("open-browser");
    expect(probe.tabs()).toBe("files,browser");
    expect(probe.active()).toBe("browser");
    // 单例：再次打开不新增 tab，只激活
    probe.click("open-files");
    expect(probe.tabs()).toBe("files,browser");
    expect(probe.active()).toBe("files");
  });

  it("附件按 attachment_id 各开 tab；重复打开只激活", () => {
    const probe = renderProbe();
    probe.click("open-attachment");
    probe.click("open-files");
    expect(probe.tabs()).toBe("preview:att-1,files");
    probe.click("open-attachment");
    expect(probe.tabs()).toBe("preview:att-1,files");
    expect(probe.active()).toBe("preview:att-1");
    probe.click("open-attachment-2");
    expect(probe.tabs()).toBe("preview:att-1,files,preview:att-2");
    expect(probe.active()).toBe("preview:att-2");
  });

  it("关闭当前 tab 激活相邻；关最后一个回启动卡", () => {
    const probe = renderProbe();
    probe.click("open-files");
    probe.click("open-browser");
    probe.click("activate-files");
    probe.click("close-files");
    expect(probe.tabs()).toBe("browser");
    expect(probe.active()).toBe("browser");
    probe.click("close-files"); // 已关闭：无副作用
    expect(probe.tabs()).toBe("browser");
    // 关闭非激活 tab 不影响激活
    probe.click("open-files");
    probe.click("activate-files");
    probe.click("close-att-1"); // 未打开：无副作用
    expect(probe.tabs()).toBe("browser,files");
    expect(probe.active()).toBe("files");
  });

  it("关最后一个 tab 回启动卡；back 清空全部 tab", () => {
    const probe = renderProbe();
    probe.click("open-files");
    probe.click("close-files");
    expect(probe.tabs()).toBe("none");
    expect(probe.active()).toBe("none");
    probe.click("open-attachment");
    probe.click("open-browser");
    probe.click("back");
    expect(probe.tabs()).toBe("none");
    expect(probe.active()).toBe("none");
  });

  it("收起保留 tab，展开恢复；收起同时退出全屏", () => {
    const probe = renderProbe();
    probe.click("open-files");
    probe.click("toggle-fullscreen");
    probe.click("toggle-hidden");
    expect(probe.hidden()).toBe("true");
    expect(probe.tabs()).toBe("files");
    expect(probe.fullscreen()).toBe("false");
    probe.click("toggle-hidden");
    expect(probe.hidden()).toBe("false");
    expect(probe.active()).toBe("files");
  });

  it("打开面板时自动展开停靠区", () => {
    const probe = renderProbe();
    probe.click("toggle-hidden");
    probe.click("open-browser");
    expect(probe.hidden()).toBe("false");
  });

  it("宽度下限 420；空间标识可上报", () => {
    const probe = renderProbe();
    probe.click("narrow");
    expect(probe.width()).toBe(String(MIN_PANEL_WIDTH));
    probe.click("set-space");
    expect(probe.space()).toBe("space-1");
  });
});