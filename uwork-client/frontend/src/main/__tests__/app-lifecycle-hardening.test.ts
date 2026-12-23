import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { getPath: () => "/tmp", isPackaged: false, on: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
  Menu: { buildFromTemplate: vi.fn() },
  Tray: class {},
  dialog: { showMessageBox: vi.fn() },
  nativeImage: { createFromBuffer: vi.fn(() => ({ setTemplateImage: vi.fn() })) },
  ipcMain: { handle: vi.fn() },
}));
vi.mock("../settings", () => ({
  loadDeviceSettings: () => ({ settings: { tray: { close_action: "background" } } }),
}));
vi.mock("../paths", () => ({ dataRoot: () => "/tmp" }));
vi.mock("../auth", () => ({ activeAccountId: () => null }));
vi.mock("../tray-icon", () => ({ trayIconPng: () => Buffer.alloc(0) }));

import {
  probeLocalState,
  readOpenAtLogin,
  writeOpenAtLogin,
  type LoginItemHost,
} from "../app-lifecycle";

function host(overrides: Partial<LoginItemHost> = {}): LoginItemHost {
  const state: {
    openAtLogin: boolean;
    status: "not-registered" | "enabled" | "requires-approval" | "not-found";
  } = { openAtLogin: false, status: "not-registered" };
  return {
    isPackaged: () => true,
    platform: "darwin",
    getLoginItemSettings: () => state,
    setLoginItemSettings: (settings) => {
      state.openAtLogin = settings.openAtLogin;
      state.status = settings.openAtLogin ? "requires-approval" : "not-registered";
    },
    getPath: () => "/Applications/UWork.app",
    ...overrides,
  };
}

describe("开机启动以 OS 实际状态为准", () => {
  it("开发态不支持写入且不调用系统 API", () => {
    const set = vi.fn();
    const result = writeOpenAtLogin(host({ isPackaged: () => false, setLoginItemSettings: set }), true);
    expect(result).toEqual({ enabled: false, supported: false, requires_approval: false });
    expect(set).not.toHaveBeenCalled();
  });

  it("系统未确认时如实返回 requires_approval", () => {
    const result = writeOpenAtLogin(host(), true);
    expect(result.enabled).toBe(true);
    expect(result.supported).toBe(true);
    expect(result.requires_approval).toBe(true);
  });

  it("读取状态使用系统实际字段", () => {
    const actual = readOpenAtLogin(host({
      getLoginItemSettings: () => ({ openAtLogin: true, status: "requires-approval" }),
    }));
    expect(actual).toEqual({ enabled: true, supported: true, requires_approval: true });
  });
});

describe("退出/更新共用内核状态探测", () => {
  it("按计数识别运行/等待/封账，并把安装/KB 作业列为阻塞", async () => {
    const response = (body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));
    expect(await probeLocalState(response({ running: 1, waiting: 0, sealed: 0 })))
      .toMatchObject({ state: "running" });
    expect(await probeLocalState(response({ running: 0, waiting: 1, sealed: 0 })))
      .toMatchObject({ state: "waiting" });
    expect(await probeLocalState(response({ running: 0, waiting: 0, sealed: 1 })))
      .toMatchObject({ state: "sealed" });
    const blocked = await probeLocalState(response({
      running: 0, waiting: 0, sealed: 0,
      installs: [{ id: "op1", staging_path: "/tmp/x" }],
      kb_jobs: [{ kb_id: "kb1", status: "indexing" }],
    }));
    expect(blocked.state).toBe("idle");
    expect(blocked.blockers.join(" ")).toContain("安装");
    expect(blocked.blockers.join(" ")).toContain("知识库");
  });

  it("读失败返回 unknown，不冒充空闲", async () => {
    expect(await probeLocalState(vi.fn(async () => { throw new Error("down"); })))
      .toEqual({ state: "unknown", blockers: [] });
    expect(await probeLocalState(vi.fn(async () => new Response("{}", { status: 500 }))))
      .toEqual({ state: "unknown", blockers: [] });
  });
});
