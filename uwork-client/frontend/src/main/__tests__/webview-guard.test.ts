// 内置浏览器面板：主进程 webview 挂载守卫（分区前缀、预加载/Node 面剥除、地址协议限制）。

import { describe, expect, it, vi } from "vitest";

const electron = vi.hoisted(() => {
  // vi.fn 调用历史会被运行时跨用例清空，装配注册另存普通 Map，用例读取不受重置影响
  const registered = new Map<string, (...args: unknown[]) => void>();
  const app = {
    setName: vi.fn(),
    setPath: vi.fn(),
    getPath: vi.fn(() => "/tmp/uwork-browser-test"),
    // 单实例竞争失败分支：import 时不进入 bootstrap，测试只驱动守卫纯逻辑
    requestSingleInstanceLock: vi.fn(() => false),
    quit: vi.fn(),
    exit: vi.fn(),
    on: vi.fn((name: string, listener: (...args: unknown[]) => void) => {
      registered.set(name, listener);
    }),
    whenReady: vi.fn(() => new Promise(() => {})),
    isPackaged: false,
  };
  return { app, registered };
});

vi.mock("electron", () => ({
  app: electron.app,
  BrowserWindow: class {},
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  nativeTheme: { shouldUseDarkColors: false, themeSource: "system" },
  protocol: { registerSchemesAsPrivileged: vi.fn(), handle: vi.fn() },
  net: { fetch: vi.fn() },
  shell: { openExternal: vi.fn() },
  session: {},
  dialog: {},
  crashReporter: { start: vi.fn(), getLastCrashReport: vi.fn(() => null) },
}));

import { guardWebviewAttach } from "../index";

/** 每次挂载请求：事件、可被守卫改写的 webPreferences、webview 参数三元组。 */
function makeAttachRequest(
  params: { partition?: string; src?: string },
  preferences: Record<string, unknown> = {},
) {
  const event = { preventDefault: vi.fn() };
  const webPreferences: Record<string, unknown> = {
    preload: "/tmp/evil-preload.js",
    nodeIntegration: true,
    contextIsolation: false,
    sandbox: false,
    ...preferences,
  };
  guardWebviewAttach(event, webPreferences, params);
  return { event, webPreferences };
}

describe("guardWebviewAttach（webview 挂载守卫）", () => {
  it("合法分区＋http(s) 地址放行，并剥除预加载与 Node 面", () => {
    const { event, webPreferences } = makeAttachRequest({
      partition: "uwork-browser",
      src: "https://example.com/page",
    });
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(webPreferences).not.toHaveProperty("preload");
    expect(webPreferences.nodeIntegration).toBe(false);
    expect(webPreferences.contextIsolation).toBe(true);
    expect(webPreferences.sandbox).toBe(true);
  });

  it("分区前缀语义：uwork-browser 派生分区（persist 后缀）同样放行", () => {
    const { event } = makeAttachRequest({
      partition: "uwork-browser:persist",
      src: "http://intranet.example/",
    });
    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it("非法分区一律拒绝挂载", () => {
    const partitions = [undefined, "", "persist:uwork-browser", "other-app"];
    for (const partition of partitions) {
      const { event } = makeAttachRequest({ partition, src: "https://example.com/" });
      expect(event.preventDefault).toHaveBeenCalledTimes(1);
    }
  });

  it("非 http(s) 地址拒绝挂载：javascript:/file:/data:/ftp:/乱串", () => {
    const srcs = [
      "javascript:alert(1)",
      "file:///etc/passwd",
      "data:text/html,<h1>x</h1>",
      "ftp://example.com/",
      "not a url",
    ];
    for (const src of srcs) {
      const { event } = makeAttachRequest({ partition: "uwork-browser", src });
      expect(event.preventDefault).toHaveBeenCalledTimes(1);
    }
  });

  it("src 缺省（面板空态未导航）允许先挂载，偏好面同样收口", () => {
    const { event, webPreferences } = makeAttachRequest({ partition: "uwork-browser" });
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(webPreferences).not.toHaveProperty("preload");
    expect(webPreferences.nodeIntegration).toBe(false);
    expect(webPreferences.contextIsolation).toBe(true);
    expect(webPreferences.sandbox).toBe(true);
  });
});

describe("守卫装配（app web-contents-created）", () => {
  it("每个新建 WebContents 都挂 will-attach-webview 守卫", () => {
    const listener = electron.registered.get("web-contents-created");
    expect(listener).toBeDefined();
    const contents = { on: vi.fn() };
    listener?.({}, contents);
    expect(contents.on).toHaveBeenCalledWith("will-attach-webview", guardWebviewAttach);
  });
});