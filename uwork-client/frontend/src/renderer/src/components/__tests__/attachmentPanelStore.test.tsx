// 附件整改 R5：停靠区内容三态（启动卡/工作区/浏览器）、文件文档 tab 与网页 tab。

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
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
  const [spaceError, setSpaceError] = useState("none");
  return (
    <div>
      <output data-testid="content">{store.dockContent}</output>
      <output data-testid="files">
        {store.workspace.openFiles.map((file) => file.key).join(",") || "none"}
      </output>
      <output data-testid="active-file">{store.workspace.activeKey ?? "none"}</output>
      <output data-testid="pages">
        {store.browser.pages.map((page) => `${page.key}=${page.url}`).join(",") || "none"}
      </output>
      <output data-testid="active-page">{store.browser.activeKey ?? "none"}</output>
      <output data-testid="hidden">{String(store.dockHidden)}</output>
      <output data-testid="fullscreen">{String(store.fullscreen)}</output>
      <output data-testid="width">{String(store.width)}</output>
      <output data-testid="space">{store.spaceId ?? "none"}</output>
      <output data-testid="space-error">{spaceError}</output>
      <button onClick={() => store.openAttachmentTab(view())}>open-attachment</button>
      <button onClick={() => store.openAttachmentTab(view({ attachment_id: "att-2", name: "通知.pdf" }))}>
        open-attachment-2
      </button>
      <button onClick={() => { void store.openSpaceFileTab("材料/报告.txt").catch(() => {}); }}>
        open-space
      </button>
      <button onClick={() => {
        void store.openSpaceFileTab("材料/报告.txt")
          .catch((error: unknown) => setSpaceError(error instanceof Error ? error.message : "error"));
      }}>
        open-space-error
      </button>
      <button onClick={() => store.openBrowserPage()}>open-browser</button>
      <button onClick={() => store.openBrowserPage("https://example.com")}>open-browser-url</button>
      <button onClick={() => store.activateWorkspaceFile("attachment:att-1")}>activate-att-1</button>
      <button onClick={() => store.closeTab("workspace", "attachment:att-1")}>close-att-1</button>
      <button onClick={() => store.closeTab("workspace", "attachment:att-2")}>close-att-2</button>
      <button onClick={() => store.closeTab("browser", store.browser.activeKey ?? "")}>close-page</button>
      <button onClick={() => store.setDockContent("workspace")}>to-workspace</button>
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
    content: () => screen.getByTestId("content").textContent,
    files: () => screen.getByTestId("files").textContent,
    activeFile: () => screen.getByTestId("active-file").textContent,
    pages: () => screen.getByTestId("pages").textContent,
    activePage: () => screen.getByTestId("active-page").textContent,
    hidden: () => screen.getByTestId("hidden").textContent,
    fullscreen: () => screen.getByTestId("fullscreen").textContent,
    width: () => screen.getByTestId("width").textContent,
    space: () => screen.getByTestId("space").textContent,
    spaceError: () => screen.getByTestId("space-error").textContent,
    click: (name: string) => fireEvent.click(screen.getByRole("button", { name })),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("attachmentPanelStore 内容三态与文档 tab", () => {
  it("缺省＝启动卡，无文件与网页，未收起、未全屏", () => {
    const probe = renderProbe();
    expect(probe.content()).toBe("launcher");
    expect(probe.files()).toBe("none");
    expect(probe.pages()).toBe("none");
    expect(probe.hidden()).toBe("false");
    expect(probe.fullscreen()).toBe("false");
  });

  it("附件开文件 tab：激活并切到工作区；重复打开只激活不新增", () => {
    const probe = renderProbe();
    probe.click("open-attachment");
    expect(probe.content()).toBe("workspace");
    expect(probe.files()).toBe("attachment:att-1");
    expect(probe.activeFile()).toBe("attachment:att-1");
    probe.click("open-attachment-2");
    expect(probe.files()).toBe("attachment:att-1,attachment:att-2");
    expect(probe.activeFile()).toBe("attachment:att-2");
    probe.click("open-attachment");
    expect(probe.files()).toBe("attachment:att-1,attachment:att-2");
    expect(probe.activeFile()).toBe("attachment:att-1");
  });

  it("空间文件经桥登记后开 space tab；失败抛出错误不入 tab", async () => {
    const openSpaceFile = vi.fn().mockResolvedValue({
      status: 200,
      body: {
        attachment: {
          attachment_id: "att-space", name: "报告.txt", size: 12, mime: "text/plain", status: "ready",
        },
      },
    });
    vi.stubGlobal("uwork", { attachments: { openSpaceFile } });
    const probe = renderProbe();
    probe.click("set-space");
    probe.click("open-space");
    await waitFor(() => expect(probe.files()).toBe("space:材料/报告.txt"));
    expect(openSpaceFile).toHaveBeenCalledWith("space-1", "材料/报告.txt");
    expect(probe.activeFile()).toBe("space:材料/报告.txt");

    openSpaceFile.mockResolvedValueOnce({
      status: 422,
      body: { detail: { code: "SPACE_FILE_OUT_OF_SCOPE", message: "路径命中硬拒清单" } },
    });
    probe.click("open-space-error");
    await waitFor(() => expect(probe.spaceError()).toBe("路径命中硬拒清单"));
    expect(probe.files()).toBe("space:材料/报告.txt");
  });

  it("关闭文件 tab 激活相邻；关最后一个保留工作区空态", () => {
    const probe = renderProbe();
    probe.click("open-attachment");
    probe.click("open-attachment-2");
    probe.click("activate-att-1");
    probe.click("close-att-1");
    expect(probe.files()).toBe("attachment:att-2");
    expect(probe.activeFile()).toBe("attachment:att-2");
    probe.click("close-att-2");
    expect(probe.files()).toBe("none");
    expect(probe.activeFile()).toBe("none");
    expect(probe.content()).toBe("workspace");
  });

  it("网页 tab：新建/切页保留各自地址；关最后一个回启动卡", () => {
    const probe = renderProbe();
    probe.click("open-browser");
    expect(probe.content()).toBe("browser");
    expect(probe.pages()).toBe("page:1=");
    probe.click("open-browser-url");
    expect(probe.pages()).toBe("page:1=,page:2=https://example.com");
    expect(probe.activePage()).toBe("page:2");
    probe.click("close-page");
    expect(probe.pages()).toBe("page:1=");
    expect(probe.activePage()).toBe("page:1");
    probe.click("close-page");
    expect(probe.pages()).toBe("none");
    expect(probe.content()).toBe("launcher");
  });

  it("收起保留内容，展开恢复；收起同时退出全屏", () => {
    const probe = renderProbe();
    probe.click("open-attachment");
    probe.click("toggle-fullscreen");
    probe.click("toggle-hidden");
    expect(probe.hidden()).toBe("true");
    expect(probe.files()).toBe("attachment:att-1");
    expect(probe.fullscreen()).toBe("false");
    probe.click("toggle-hidden");
    expect(probe.hidden()).toBe("false");
    expect(probe.activeFile()).toBe("attachment:att-1");
  });

  it("打开内容时自动展开停靠区", () => {
    const probe = renderProbe();
    probe.click("toggle-hidden");
    probe.click("open-browser");
    expect(probe.hidden()).toBe("false");
  });

  it("back 回启动卡并清空文件与网页", () => {
    const probe = renderProbe();
    probe.click("open-attachment");
    probe.click("open-browser");
    probe.click("back");
    expect(probe.content()).toBe("launcher");
    expect(probe.files()).toBe("none");
    expect(probe.pages()).toBe("none");
  });

  it("宽度下限 420；空间标识可上报", () => {
    const probe = renderProbe();
    probe.click("narrow");
    expect(probe.width()).toBe(String(MIN_PANEL_WIDTH));
    probe.click("set-space");
    expect(probe.space()).toBe("space-1");
  });
});