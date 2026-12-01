// 修复域 D1 红测（fix-d1-2026-12）：主窗导航/开窗守卫纯逻辑。
// 缺陷：主窗 BrowserWindow 无 setWindowOpenHandler / will-navigate 守卫（预览窗有，见
// attachments.ts openHtmlPreviewWindow）——拖入文件整窗导航、target=_blank 开新窗均继承
// preload 全桥。本测试只钉纯逻辑（零 electron 导入），装配面在 main/index.ts。

import { describe, expect, it, vi } from "vitest";
import { installMainWindowGuards, isAppNavigationUrl } from "../navigation-guard";

const DEV_APP_URL = "http://localhost:5173/";
const PROD_APP_URL = "file:///opt/uwork/renderer/index.html";

describe("isAppNavigationUrl（D1 导航白名单）", () => {
  it("dev：同 origin 任意路径放行", () => {
    expect(isAppNavigationUrl("http://localhost:5173/chat", DEV_APP_URL)).toBe(true);
    expect(isAppNavigationUrl("http://localhost:5173/", DEV_APP_URL)).toBe(true);
    // AppErrorBoundary 的 window.location.assign("/chat") 在 dev 解析为同源路径
    expect(isAppNavigationUrl("http://localhost:5173/chat?x=1", DEV_APP_URL)).toBe(true);
  });

  it("dev：外源/异端口/异协议一律拒绝", () => {
    expect(isAppNavigationUrl("https://evil.example/x", DEV_APP_URL)).toBe(false);
    expect(isAppNavigationUrl("http://localhost:9999/", DEV_APP_URL)).toBe(false);
    expect(isAppNavigationUrl("file:///etc/passwd", DEV_APP_URL)).toBe(false);
    expect(isAppNavigationUrl("file:///opt/uwork/renderer/index.html", DEV_APP_URL)).toBe(false);
  });

  it("危险协议一律拒绝：javascript:/about:/data:（含 dev 与 prod 两种应用形态）", () => {
    for (const appUrl of [DEV_APP_URL, PROD_APP_URL]) {
      expect(isAppNavigationUrl("javascript:alert(1)", appUrl)).toBe(false);
      expect(isAppNavigationUrl("about:blank", appUrl)).toBe(false);
      expect(isAppNavigationUrl("data:text/html,<h1>x</h1>", appUrl)).toBe(false);
    }
  });

  it("prod：仅入口文件 URL 本身放行（query/hash 差异不算改文件），其他 file 路径拒绝", () => {
    expect(isAppNavigationUrl(PROD_APP_URL, PROD_APP_URL)).toBe(true);
    // 应用自身以 query 传明度种子（loadFile {query:{uwBrightness}}），不改变所加载文件
    expect(
      isAppNavigationUrl("file:///opt/uwork/renderer/index.html?uwBrightness=dark", PROD_APP_URL),
    ).toBe(true);
    expect(isAppNavigationUrl("file:///opt/uwork/renderer/other.html", PROD_APP_URL)).toBe(false);
    // AppErrorBoundary 的 assign("/chat") 在 prod 解析为 file:///chat——既有缺陷，守卫拒绝（观察项）
    expect(isAppNavigationUrl("file:///chat", PROD_APP_URL)).toBe(false);
    expect(isAppNavigationUrl("http://localhost:5173/", PROD_APP_URL)).toBe(false);
  });

  it("解析失败（空串/乱串）按拒绝处理", () => {
    expect(isAppNavigationUrl("", DEV_APP_URL)).toBe(false);
    expect(isAppNavigationUrl("not a url", DEV_APP_URL)).toBe(false);
  });
});

/** mock webContents：记录 setWindowOpenHandler 注册的回调与 on 注册的事件监听。 */
function makeWebContents() {
  const listeners = new Map<string, Array<(event: { preventDefault(): void }, url: string) => void>>();
  const wc = {
    setWindowOpenHandler: vi.fn(),
    on: vi.fn((event: string, listener: (event: { preventDefault(): void }, url: string) => void) => {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
    }),
  };
  return {
    wc,
    openHandler: () => wc.setWindowOpenHandler.mock.calls[0]?.[0] as (() => { action: string }) | undefined,
    navigate: (event: "will-navigate" | "will-redirect", url: string) => {
      const calls = listeners.get(event) ?? [];
      const results = calls.map((listener) => {
        const prevented = { prevented: false, preventDefault: () => { prevented.prevented = true; } };
        listener(prevented, url);
        return prevented.prevented;
      });
      return results;
    },
  };
}

describe("installMainWindowGuards（D1 装配纯逻辑）", () => {
  it("注册 setWindowOpenHandler 且回调一律 {action:'deny'}", () => {
    const { wc, openHandler } = makeWebContents();
    installMainWindowGuards(wc as never, DEV_APP_URL);
    expect(wc.setWindowOpenHandler).toHaveBeenCalledTimes(1);
    const handler = openHandler?.();
    expect(handler?.()).toEqual({ action: "deny" });
  });

  it("will-navigate：外源调用 preventDefault；同源不拦截", () => {
    const { wc, navigate } = makeWebContents();
    installMainWindowGuards(wc as never, DEV_APP_URL);
    expect(navigate("will-navigate", "https://evil.example/x")).toEqual([true]);
    expect(navigate("will-navigate", "javascript:alert(1)")).toEqual([true]);
    expect(navigate("will-navigate", "http://localhost:5173/chat")).toEqual([false]);
  });

  it("will-redirect：与 will-navigate 同口径拒绝外源、放行同源", () => {
    const { wc, navigate } = makeWebContents();
    installMainWindowGuards(wc as never, DEV_APP_URL);
    expect(navigate("will-redirect", "https://evil.example/x")).toEqual([true]);
    expect(navigate("will-redirect", "http://localhost:5173/chat")).toEqual([false]);
  });

  it("prod 形态：入口文件放行、其他路径拦截", () => {
    const { wc, navigate } = makeWebContents();
    installMainWindowGuards(wc as never, PROD_APP_URL);
    expect(navigate("will-navigate", PROD_APP_URL)).toEqual([false]);
    expect(navigate("will-navigate", "file:///opt/uwork/renderer/other.html")).toEqual([true]);
    expect(navigate("will-navigate", "file:///chat")).toEqual([true]);
  });
});
