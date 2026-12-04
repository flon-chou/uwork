// 内置浏览器面板：地址校验、导航按钮、webview 挂载属性与加载失败显式状态。

import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { BrowserPanel } from "../BrowserPanel";

interface WebviewStub extends HTMLElement {
  goBack: ReturnType<typeof vi.fn>;
  goForward: ReturnType<typeof vi.fn>;
  reload: ReturnType<typeof vi.fn>;
}

function webviews(): HTMLElement[] {
  return Array.from(document.querySelectorAll("webview"));
}

/** jsdom 不实现 webview：在真实元素上挂导航桩，组件经 ref 调用同名方法。 */
function stubWebview(view: HTMLElement): WebviewStub {
  const stub = view as WebviewStub;
  if (typeof stub.goBack !== "function") {
    stub.goBack = vi.fn();
    stub.goForward = vi.fn();
    stub.reload = vi.fn();
  }
  return stub;
}

function currentWebview(): WebviewStub {
  const views = webviews();
  expect(views.length).toBeGreaterThan(0);
  return stubWebview(views[views.length - 1] as HTMLElement);
}

async function typeAddress(user: ReturnType<typeof userEvent.setup>, address: string) {
  const input = screen.getByPlaceholderText(/输入网址/);
  await user.clear(input);
  await user.type(input, `${address}{enter}`);
}

function dispatchWebviewEvent(name: string, detail: Record<string, unknown> = {}) {
  const event = new Event(name);
  Object.assign(event, detail);
  act(() => {
    currentWebview().dispatchEvent(event);
  });
}

describe("BrowserPanel", () => {
  it("默认空态提示输入地址，不挂载 webview，导航按钮禁用", () => {
    render(<BrowserPanel />);
    expect(screen.getByText("输入网址开始浏览")).toBeInTheDocument();
    expect(webviews()).toHaveLength(0);
    expect(screen.getByRole("button", { name: "后退" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "刷新" })).toBeDisabled();
  });

  it("合法 http(s) 地址导航：webview 挂 uwork-browser 分区且不携带预加载", async () => {
    const user = userEvent.setup();
    render(<BrowserPanel />);
    await typeAddress(user, "https://example.com");
    const view = currentWebview();
    expect(view.getAttribute("partition")).toBe("uwork-browser");
    expect(view.getAttribute("src")).toBe("https://example.com/");
    expect(view.hasAttribute("preload")).toBe(false);
    expect(view.getAttribute("style")).toContain("flex: 1");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("非法地址显式报错且不导航（含已加载页面时保留原地址）", async () => {
    const user = userEvent.setup();
    render(<BrowserPanel />);
    await typeAddress(user, "https://example.com");
    await typeAddress(user, "javascript:alert(1)");
    expect(screen.getByRole("alert")).toHaveTextContent("仅支持 http/https 网址");
    expect(currentWebview().getAttribute("src")).toBe("https://example.com/");

    await typeAddress(user, "example.com");
    expect(screen.getByRole("alert")).toHaveTextContent("仅支持 http/https 网址");
    expect(webviews()).toHaveLength(1);
  });

  it("后退/前进/刷新按钮调用 webview 对应方法", async () => {
    const user = userEvent.setup();
    render(<BrowserPanel />);
    await typeAddress(user, "https://example.com");
    const view = currentWebview();
    await user.click(screen.getByRole("button", { name: "后退" }));
    await user.click(screen.getByRole("button", { name: "前进" }));
    await user.click(screen.getByRole("button", { name: "刷新" }));
    expect(view.goBack).toHaveBeenCalledTimes(1);
    expect(view.goForward).toHaveBeenCalledTimes(1);
    expect(view.reload).toHaveBeenCalledTimes(1);
  });

  it("主帧加载失败显式展示错误码与描述，重新加载时清除", async () => {
    const user = userEvent.setup();
    render(<BrowserPanel />);
    await typeAddress(user, "https://broken.example");
    dispatchWebviewEvent("did-fail-load", {
      errorCode: -105,
      errorDescription: "ERR_NAME_NOT_RESOLVED",
      validatedURL: "https://broken.example/",
      isMainFrame: true,
    });
    expect(screen.getByRole("alert")).toHaveTextContent("页面加载失败");
    expect(screen.getByRole("alert")).toHaveTextContent("ERR_NAME_NOT_RESOLVED");
    expect(screen.getByRole("alert")).toHaveTextContent("-105");

    dispatchWebviewEvent("did-start-loading");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("子帧加载失败不进入面板级错误状态", async () => {
    const user = userEvent.setup();
    render(<BrowserPanel />);
    await typeAddress(user, "https://example.com");
    dispatchWebviewEvent("did-fail-load", {
      errorCode: -3,
      errorDescription: "ERR_ABORTED",
      validatedURL: "https://ads.example/frame",
      isMainFrame: false,
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});