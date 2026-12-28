// 外观切换主进程 IPC：settings:setAppearance 持久化并同步 nativeTheme.themeSource，
// 保证 webview 的 prefers-color-scheme 与界面明度一致（US-CLI-70）。

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  nativeTheme: { themeSource: "system" as string },
  root: "",
}));

vi.mock("electron", () => ({
  app: { isPackaged: false },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      mocks.handlers.set(channel, handler);
    },
  },
  nativeTheme: mocks.nativeTheme,
}));

vi.mock("../auth", () => ({
  activeAccountId: () => null,
  authedJsonDirect: vi.fn(),
  currentBearerToken: () => Promise.resolve(null),
  supervisor: { request: vi.fn() },
}));

import { registerSettingsIpc } from "../settings-ipc";

async function invoke(channel: string, ...args: unknown[]): Promise<unknown> {
  const handler = mocks.handlers.get(channel);
  if (handler === undefined) throw new Error(`未注册 ${channel}`);
  return await Promise.resolve(handler({}, ...args));
}

beforeEach(() => {
  mocks.handlers.clear();
  mocks.nativeTheme.themeSource = "system";
  mocks.root = mkdtempSync(path.join(tmpdir(), "uwork-appearance-ipc-"));
  process.env.UWORK_DATA_ROOT = mocks.root;
  registerSettingsIpc();
});

afterEach(() => {
  delete process.env.UWORK_DATA_ROOT;
  rmSync(mocks.root, { recursive: true, force: true });
});

describe("settings:setAppearance（运行时外观同步）", () => {
  it("切换主题同步 nativeTheme.themeSource：固定明度按主题、system 跟随 OS", async () => {
    await invoke("settings:setAppearance", "dark");
    expect(mocks.nativeTheme.themeSource).toBe("dark");
    await invoke("settings:setAppearance", "light");
    expect(mocks.nativeTheme.themeSource).toBe("light");
    await invoke("settings:setAppearance", "forest-mist");
    expect(mocks.nativeTheme.themeSource).toBe("light");
    await invoke("settings:setAppearance", "night-galaxy");
    expect(mocks.nativeTheme.themeSource).toBe("dark");
    await invoke("settings:setAppearance", "system");
    expect(mocks.nativeTheme.themeSource).toBe("system");
  });

  it("非法选择拒绝且不改动原生明度轴", async () => {
    mocks.nativeTheme.themeSource = "light";
    await expect(invoke("settings:setAppearance", "neon")).rejects.toThrow("非法外观选择");
    expect(mocks.nativeTheme.themeSource).toBe("light");
  });
});
